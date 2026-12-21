package main

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	pathpkg "path"
	"sort"
	"strconv"
	"strings"
	"time"
)

// readTerrainDimensions reads the fixed GWP header fields used by the preview.
func readTerrainDimensions(data []byte) (terrainConfig, error) {
	var cfg terrainConfig
	if len(data) < 74 {
		return cfg, errors.New("niekompletna konfiguracja świata GWP")
	}
	head := data[:10]
	if i := bytes.IndexByte(head, 0); i >= 0 {
		head = head[:i]
	}
	version := string(head)
	if version != "1.1" && version != "1.4" {
		return cfg, fmt.Errorf("nieobsługiwana wersja konfiguracji świata GWP: %q", version)
	}
	cfg.legacy = version == "1.1"
	cfg.tileSize = binary.LittleEndian.Uint32(data[0x0e:])
	cfg.tiles = binary.LittleEndian.Uint32(data[0x12:])
	cfg.sectorSize = binary.LittleEndian.Uint32(data[0x1a:])
	cfg.fieldSize = binary.LittleEndian.Uint32(data[0x2e:])
	cfg.fieldsAcross = binary.LittleEndian.Uint32(data[0x32:])
	cfg.halfSize = binary.LittleEndian.Uint32(data[0x3e:])
	if cfg.tiles < 2 || cfg.tiles > 128 || cfg.tileSize < 1 || cfg.tileSize > 256 ||
		cfg.sectorSize != cfg.tileSize*cfg.tiles ||
		cfg.fieldSize != cfg.sectorSize*2 ||
		cfg.fieldsAcross < 1 || cfg.fieldsAcross > 512 ||
		cfg.halfSize*2 != cfg.fieldSize*cfg.fieldsAcross {
		return cfg, errors.New("nieprawidłowe wymiary terenu GWP")
	}
	return cfg, nil
}

func validTerrainNameByte(c byte) bool {
	return c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '_' || c == '-' || c == '.'
}

// readTerrainName decodes either a fixed 32-byte NUL-padded string (legacy
// 1.1) or a uint32-length-prefixed string (1.4). It returns the new offset.
func readTerrainName(data []byte, off int, legacy bool) (string, int) {
	if off < 0 || off > len(data) {
		return "", off
	}
	n := 32
	start := off
	if !legacy {
		if off+4 > len(data) {
			return "", off
		}
		n = int(binary.LittleEndian.Uint32(data[off:]))
		start = off + 4
	}
	if n < 1 || n > 128 || start+n > len(data) {
		return "", off
	}
	raw := data[start : start+n]
	if legacy {
		if i := bytes.IndexByte(raw, 0); i >= 0 {
			raw = raw[:i]
		}
	}
	if len(raw) == 0 {
		return "", off
	}
	for _, c := range raw {
		if !validTerrainNameByte(c) {
			return "", off
		}
	}
	return string(raw), start + n
}

func f32(data []byte, off int) float32 {
	return math.Float32frombits(binary.LittleEndian.Uint32(data[off:]))
}

func finiteIn(v float32, limit float64) bool {
	f := float64(v)
	return !math.IsNaN(f) && f >= -limit && f <= limit
}

// readOverviewSector parses one GWP sector and checks its anchored coordinates.
// It returns the sector, the offset after its object block, and validity.
func readOverviewSector(data []byte, off int, x, z float32, tileSize, tiles int, legacy bool) (terrainSector, int, bool) {
	var sec terrainSector
	name, p := readTerrainName(data, off, legacy)
	if name == "" || p+0x85 > len(data) {
		return sec, off, false
	}
	sec.texture = name
	sec.transform = readTerrainUV(data[p : p+0x85])
	p += 0x85
	sec.legacy = legacy
	for i := 0; i < 5; i++ {
		if p+4 > len(data) {
			return sec, off, false
		}
		exists := binary.LittleEndian.Uint32(data[p:])
		p += 4
		if exists > 1 {
			return sec, off, false
		}
		if exists == 0 {
			continue
		}
		lname, q := readTerrainName(data, p, legacy)
		if lname == "" || q+4 > len(data) {
			return sec, off, false
		}
		p = q
		hasMask := binary.LittleEndian.Uint32(data[p:])
		p += 4
		if hasMask > 1 {
			return sec, off, false
		}
		var mask []byte
		if hasMask == 1 {
			if legacy {
				if p+32 > len(data) {
					return sec, off, false
				}
				p += 32
			}
			maskSize := tiles * tiles
			if maskSize <= 0 || p+maskSize > len(data) {
				return sec, off, false
			}
			mask = data[p : p+maskSize]
			p += maskSize
		}
		// Every existing layer has a 133-byte UV block, even when its mask is
		// absent or all zero; inactive layers are not kept in the sector model.
		if p+0x85 > len(data) {
			return sec, off, false
		}
		uv := readTerrainUV(data[p : p+0x85])
		p += 0x85
		if mask != nil && bytes.Count(mask, []byte{0}) < len(mask) {
			sec.layers[i] = terrainLayer{name: lname, mask: mask, uv: uv}
		}
	}

	count := (tiles + 1) * (tiles + 1)
	var heightOff, colorOff int
	var next int
	if legacy {
		if p+count*12+count*4+4 > len(data) {
			return sec, off, false
		}
		if f32(data, p) != x || f32(data, p+8) != z {
			return sec, off, false
		}
		heightOff = p + 4
		colorOff = p + count*12
		next = colorOff + count*4
	} else {
		if p+0x0c+count*4+count*4+4 > len(data) {
			return sec, off, false
		}
		if f32(data, p) != x || f32(data, p+8) != z {
			return sec, off, false
		}
		heightOff = p + 0x0c
		colorOff = heightOff + count*4
		next = colorOff + count*4
	}
	heights := make([]float32, count)
	for i := 0; i < count; i++ {
		var h float32
		if legacy {
			h = f32(data, heightOff+i*12)
			if f32(data, p+i*12) != x-float32(i%tiles)*float32(tileSize) ||
				f32(data, p+i*12+8) != z+float32(i/tiles)*float32(tileSize) {
				return sec, off, false
			}
		} else {
			h = f32(data, heightOff+i*4)
		}
		if !finiteIn(h, 50000) {
			return sec, off, false
		}
		heights[i] = h
	}
	objects := int(binary.LittleEndian.Uint32(data[next:]))
	if objects > 20000 {
		return sec, off, false
	}
	sec.x, sec.z = x, z
	sec.heights = heights
	sec.colors = data[colorOff : colorOff+count*4]
	sec.objects = objects
	sec.next = next + 4
	return sec, next + 4, true
}

// terrainOverviewRecord scans one field's GWP payload for its four sectors.
// Each emitted sector is (sector flag byte | optional 0x80), uint32 object
// count, 9x9 heights, 9x9 RGB tints, and optionally a baked tileSize² RGB tile.
func terrainOverviewRecord(dst []byte, field int, data []byte, tileSize int, cfg terrainConfig, resolve func(string) *terrainTexture) []byte {
	across := int(cfg.fieldsAcross)
	if across <= 0 {
		return dst
	}
	col, row := field%across, field/across
	left := col*int(cfg.fieldSize) - int(cfg.halfSize)
	top := row*int(cfg.fieldSize) - int(cfg.halfSize)
	tiles := int(cfg.tiles)
	limit := len(data) - ((tiles+1)*(tiles+1)*8 + 0xae)
	if limit < 0 {
		return dst
	}
	scan := 0
	for s := 0; s < 4; s++ {
		x := float32(left + (s%2+1)*int(cfg.sectorSize))
		z := float32(top + (s/2)*int(cfg.sectorSize))
		for scan <= limit {
			sec, next, ok := readOverviewSector(data, scan, x, z, int(cfg.tileSize), tiles, cfg.legacy)
			if !ok {
				scan++
				continue
			}
			isNTL := strings.EqualFold(sec.texture, "NTL")
			layersNonEmpty := false
			for i := range sec.layers {
				if sec.layers[i].name != "" {
					layersNonEmpty = true
				}
			}
			skip := isNTL && !layersNonEmpty && sec.objects == 0
			if !skip {
				flag := byte(s)
				if isNTL && !layersNonEmpty {
					flag |= 0x80
				}
				dst = appendOverviewSector(dst, flag, &sec, tiles, tileSize, resolve)
				scan = next
			}
			break
		}
	}
	return dst
}

func appendOverviewSector(dst []byte, flag byte, sec *terrainSector, tiles, tileSize int, resolve func(string) *terrainTexture) []byte {
	dst = append(dst, flag)
	dst = binary.LittleEndian.AppendUint32(dst, uint32(sec.objects))
	n := tiles + 1
	for oy := 0; oy < 9; oy++ {
		sy := oy * tiles / 8
		for ox := 0; ox < 9; ox++ {
			sx := ox * tiles / 8
			idx := sy*n + sx
			dst = binary.LittleEndian.AppendUint32(dst, math.Float32bits(sec.heights[idx]))
		}
	}
	for oy := 0; oy < 9; oy++ {
		sy := oy * tiles / 8
		for ox := 0; ox < 9; ox++ {
			sx := ox * tiles / 8
			idx := sy*n + sx
			ci := idx * 4
			if ci+3 <= len(sec.colors) {
				dst = append(dst, sec.colors[ci], sec.colors[ci+1], sec.colors[ci+2])
			} else {
				dst = append(dst, 0, 0, 0)
			}
		}
	}
	if flag&0x80 != 0 {
		dst = append(dst, make([]byte, tileSize*tileSize*3)...)
	} else {
		dst = bakeTerrainTile(dst, tileSize, sec, tiles, resolve)
	}
	return dst
}

func fieldNumber(path string) (int, bool) {
	base := pathpkg.Base(strings.ReplaceAll(strings.ToLower(path), "\\", "/"))
	base = strings.TrimSuffix(base, ".dat")
	if !strings.HasPrefix(base, "wfif") {
		return 0, false
	}
	n, err := strconv.Atoi(strings.TrimPrefix(base, "wfif"))
	if err != nil {
		return 0, false
	}
	return n, true
}

func parseTileSizeFromConfig(cfg terrainConfig, nFields int) int {
	tile := 32
	if nFields > 1024 {
		tile = 8
	} else if nFields > 256 {
		tile = 16
	}
	return tile
}

// serveTerrainOverview streams an NDJSON terrain preview for one map asset.
func serveTerrainOverview(w http.ResponseWriter, r *http.Request, current *catalog, mapAsset *asset, diag *diagnostics) {
	if mapAsset == nil || mapAsset.Group != "map" || !strings.HasSuffix(strings.ToLower(mapAsset.Path), ".gwp") {
		http.Error(w, "404 page not found", 404)
		return
	}
	data, err := mapAsset.read()
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	cfg, err := readTerrainDimensions(data)
	if err != nil {
		if diag != nil {
			diag.add("Przegląd terenu: %s", err)
		}
		http.Error(w, err.Error(), 500)
		return
	}
	parts := strings.Split(strings.ToLower(mapAsset.Path), "/")
	if len(parts) < 2 {
		http.Error(w, "404 page not found", 404)
		return
	}
	world := parts[1]
	across := int(cfg.fieldsAcross)
	byNumber := map[int]*asset{}
	for _, fa := range current.Fields[world] {
		if fa == nil {
			continue
		}
		n, ok := fieldNumber(fa.Path)
		if ok && n >= 0 && n < across*across {
			byNumber[n] = fa
		}
	}
	order := make([]fieldAsset, 0, len(byNumber))
	for n, fa := range byNumber {
		order = append(order, fieldAsset{number: n, asset: fa})
	}
	// Fields are processed in source-file order, then by source offset; this
	// keeps reads sequential for packed fields and matches lexical wfif order.
	sort.Slice(order, func(i, j int) bool {
		ai, aj := order[i].asset, order[j].asset
		if ai.file != aj.file {
			return ai.file < aj.file
		}
		return ai.offset < aj.offset
	})
	nFields := len(order)

	maxAtlas := 4096
	if raw := r.URL.Query().Get("maxAtlas"); raw != "" {
		if v, err := strconv.Atoi(raw); err == nil && v != 0 {
			maxAtlas = v
		}
	}
	if maxAtlas > 4096 {
		maxAtlas = 4096
	}
	if maxAtlas < 2048 {
		maxAtlas = 2048
	}
	tileSize := parseTileSizeFromConfig(cfg, nFields)
	for tileSize > 0 && nFields*4 > (maxAtlas/tileSize)*(maxAtlas/tileSize) {
		tileSize /= 2
	}
	if tileSize <= 0 {
		tileSize = 1
	}

	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("X-DBO-Field-Count", strconv.Itoa(nFields))
	w.Header().Set("X-DBO-Terrain-Tile", strconv.Itoa(tileSize))
	flusher, _ := w.(http.Flusher)
	enc := json.NewEncoder(w)

	textureCache := map[string]*terrainTexture{}
	var unresolved []string
	textureFailures := 0
	resolve := func(name string) *terrainTexture {
		if name == "" || strings.EqualFold(name, "NTL") {
			return nil
		}
		stem := assetStem(name)
		if tex, ok := textureCache[stem]; ok {
			return tex
		}
		texAsset := current.findTexture(mapAsset, name)
		if texAsset == nil {
			textureFailures++
			if len(unresolved) < 10 {
				unresolved = append(unresolved, name)
			}
			textureCache[stem] = nil
			return nil
		}
		raw, err := texAsset.read()
		if err != nil {
			textureFailures++
			if len(unresolved) < 10 {
				unresolved = append(unresolved, name)
			}
			textureCache[stem] = nil
			return nil
		}
		tex := decodeTerrainTexture(raw)
		if tex == nil {
			textureFailures++
			if len(unresolved) < 10 {
				unresolved = append(unresolved, name)
			}
		}
		textureCache[stem] = tex
		return tex
	}

	done, failed := 0, 0
	emitted := 0
	bytesRead := 0
	progressStarted := false
	start := time.Now()
	for i := range order {
		select {
		case <-r.Context().Done():
			return
		default:
		}
		fa := &order[i]
		fieldData, err := fa.asset.read()
		if err != nil {
			failed++
			if diag != nil {
				diag.add("Teren %s: %s", fa.asset.Path, diagnosticError(err))
			}
		} else {
			bytesRead += len(fieldData)
			record := terrainOverviewRecord(make([]byte, 0, 4*(572+tileSize*tileSize*3)), fa.number, fieldData, tileSize, cfg, resolve)
			// Empty terrain records are omitted; only fields that contain at
			// least one drawable sector produce a data line.
			if len(record) > 0 {
				if err := enc.Encode(struct {
					Field int    `json:"field"`
					Data  []byte `json:"data"`
				}{Field: fa.number, Data: record}); err != nil {
					return
				}
				emitted++
			}
		}
		done++
		// Before 12 non-empty records have been emitted, progress is reported
		// every 64 fields. On large maps one additional progress line is sent
		// at the field that crosses that threshold, then reporting returns to
		// every 64 fields.
		justSwitched := false
		if !progressStarted && emitted > 11 && nFields > 256 {
			progressStarted = true
			justSwitched = true
		}
		if justSwitched || done&0x3f == 0 {
			if err := enc.Encode(map[string]int{"done": done}); err != nil {
				return
			}
			if flusher != nil {
				flusher.Flush()
			}
		}
	}
	if err := enc.Encode(map[string]int{"done": done, "failed": failed}); err != nil {
		return
	}
	if flusher != nil {
		flusher.Flush()
	}
	if diag != nil {
		if textureFailures > 0 {
			diag.add("Tekstury terenu %s: brak lub nieobsługiwany format (%d): %s", world, textureFailures, strings.Join(unresolved, ", "))
		}
		diag.add("Przegląd terenu %s: pola z geometrią %d/%d, odczytano %.1f MiB, błędy wejścia %d, czas %s",
			world, emitted, nFields, float64(bytesRead)/(1024*1024), failed, time.Since(start).Round(time.Millisecond))
	}
}
