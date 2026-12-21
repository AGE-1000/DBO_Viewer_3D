package main

import (
	"bytes"
	"crypto/cipher"
	"crypto/des"
	"crypto/md5"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	pathpkg "path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"
)

// virtualPath normalizes a path below the virtual "root/" prefix.
func virtualPath(raw string) (string, bool) {
	p := strings.ReplaceAll(raw, "\\", "/")
	if strings.HasPrefix(p, "./") {
		p = p[2:]
	}
	p = pathpkg.Clean(p)
	if !utf8.ValidString(p) || !strings.Contains(p, "/") || p == "" || p[0] == '/' || strings.Contains(p, ":") {
		return "", false
	}
	if p == ".." || strings.HasPrefix(p, "../") {
		return "", false
	}
	for _, r := range p {
		if r < 0x20 || r == 0x7f {
			return "", false
		}
	}
	return p, true
}

// extensions classifies an archive or loose filename into a UI group.
func extensions(path string) string {
	l := strings.ToLower(path)
	parts := strings.Split(l, "/")
	ext := ""
	name := l
	if slash := strings.LastIndexByte(name, '/'); slash >= 0 {
		name = name[slash+1:]
	}
	if dot := strings.LastIndexByte(name, '.'); dot >= 0 {
		ext = name[dot:]
	}
	first := ""
	if len(parts) > 0 {
		first = parts[0]
	}
	switch ext {
	case ".anm":
		return "animation"
	case ".bmp", ".dds", ".jpg", ".jpeg", ".png", ".tga":
		return "texture"
	case ".dfi", ".dff":
		if ext == ".dfi" {
			return ""
		}
		switch first {
		case "effect", "effects":
			return "effects"
		case "item":
			return "items"
		}
		switch {
		case strings.HasPrefix(l, "character/mesh_pc/"), strings.HasPrefix(l, "character/pc/"), strings.HasPrefix(l, "character/dboc_pc/"):
			return "players"
		case strings.Contains(l, "/mesh_mob/"), strings.Contains(l, "/mesh_monster/"), strings.Contains(l, "/dboc_mob/"), strings.Contains(l, "/mob/"):
			return "mobs"
		case strings.Contains(l, "/mesh_npc/"), strings.Contains(l, "/dboc_npc/"), strings.Contains(l, "/npc/"):
			return "npcs"
		case strings.Contains(l, "/mesh_vehicle"), strings.Contains(l, "/dboc_mounts/"), strings.Contains(l, "/vehicle/"):
			return "vehicles"
		case first == "character":
			return "characters"
		case first == "object", first == "world":
			return "objects"
		default:
			return "other"
		}
	case ".eff":
		if first == "effect" || first == "effects" {
			return "effect-library"
		}
	case ".uva":
		if first == "effect" || first == "effects" || first == "object" {
			return "uv-animation"
		}
	case ".rdf":
		if l == "property/characterproperty.rdf" {
			return "character-profile"
		}
		stem := assetStem(l)
		if stem == "table_npc_data" || stem == "table_mob_data" || stem == "table_world_data" || stem == "table_item_data" || spawnRegex.MatchString(stem) {
			return "data"
		}
	case ".xml":
		if l == "script/defaultitemlist.xml" {
			return "data"
		}
	case ".gwp", ".wld", ".bspw", ".bsp":
		// World maps are recognized below only when the first segment is "world".
	}
	if first == "world" {
		if ext == ".gwp" || ext == ".wld" || ext == ".bspw" || ext == ".bsp" {
			return "map"
		}
		base := pathpkg.Base(l)
		if fieldRegex.MatchString(base) {
			return "field"
		}
		if fieldPropRegex.MatchString(base) {
			return "field-property"
		}
	}
	return ""
}

func desKey(seed string) []byte {
	key := make([]byte, 8)
	for i := 0; i < len(seed); i++ {
		key[i%8] ^= seed[i]
	}
	return key
}

// indexBytes reproduces the legacy single-DES ECB index obfuscation.
func indexBytes(data []byte, seed string) []byte {
	key := desKey(seed)
	block, err := des.NewCipher(key)
	if err != nil {
		return nil
	}
	out := append([]byte(nil), data...)
	for off := 0; off+8 <= len(out); off += 8 {
		block.Decrypt(out[off:off+8], out[off:off+8])
	}
	return out
}

// crisisIndex reproduces the MD5-derived 3DES CBC decoder used by "Crisis" PAK indexes.
func crisisIndex(data []byte) []byte {
	if len(data)%8 != 0 {
		return nil
	}
	const seed = "MsyHoGCURfELu34EbiebGxu8WaBmcSlxRHZBVxS"
	base := md5.Sum([]byte(seed))
	var k1, k2 [64]byte
	for i := range k1 {
		k1[i] = 0x36
		k2[i] = 0x5c
		if i < len(base) {
			k1[i] ^= base[i]
			k2[i] ^= base[i]
		}
	}
	d1 := md5.Sum(k1[:])
	d2 := md5.Sum(k2[:])
	var key [24]byte
	copy(key[:16], d1[:])
	copy(key[16:], d2[:8])
	block, err := des.NewTripleDESCipher(key[:])
	if err != nil {
		return nil
	}
	out := make([]byte, len(data))
	iv := []byte("MsyHoGCU")
	cipher.NewCBCDecrypter(block, iv).CryptBlocks(out, data)
	if len(out) == 0 {
		return nil
	}
	pad := int(out[len(out)-1])
	if pad < 1 || pad > 8 || pad > len(out) {
		return nil
	}
	for _, v := range out[len(out)-pad:] {
		if int(v) != pad {
			return nil
		}
	}
	return out[:len(out)-pad]
}

type indexLayout struct {
	offset     int
	stride     int
	pathOffset int
}

var indexLayouts = []indexLayout{
	{offset: 0, stride: 140, pathOffset: 132},
	{offset: 4, stride: 140, pathOffset: 132},
	{offset: 0, stride: 137, pathOffset: 129},
	{offset: 4, stride: 137, pathOffset: 129},
}

type parsedIndex struct {
	assets         []*asset
	decoder        string
	stride         int
	headerOffset   int
	records        int
	dataFiles      int
	numberBase     int
	missingVolumes map[int]int
}

type indexDecoder struct {
	name string
	fn   func([]byte) []byte
}

func parseIndex(data []byte, source string, volumes map[int]string) (*parsedIndex, error) {
	if len(data) < 0x89 {
		return nil, errors.New("za krótki indeks")
	}
	desData := func() []byte { return indexBytes(data, "jhssugi") }
	var once []byte
	onceDecoded := func() []byte {
		if once == nil {
			once = desData()
		}
		return once
	}
	decoders := []indexDecoder{
		{name: "jawny", fn: func(b []byte) []byte { return b }},
		{name: "Crisis", fn: crisisIndex},
		{name: "Taiwan", fn: func(_ []byte) []byte {
			d := onceDecoded()
			if len(d) < 0x90 || int(d[0]) >= 8 {
				return nil
			}
			off := int(d[0])
			if off >= len(d) || (len(d)-off-1)%140 != 0 {
				return nil
			}
			return d[off+1:]
		}},
		{name: "DBO 0.59", fn: func(_ []byte) []byte {
			d := onceDecoded()
			rem := len(d) % 140
			if rem >= 9 {
				return nil
			}
			end := len(d) - rem
			for _, v := range d[end:] {
				if v != 0 {
					return nil
				}
			}
			return d[:end]
		}},
		{name: "DES standardowy", fn: func(b []byte) []byte {
			return indexBytes(b, "FFCF4403F048FFC683C30883FB1072E1SDFDF4D")
		}},
		{name: "DES alternatywny", fn: func(b []byte) []byte {
			return indexBytes(b, "NZYGLTAJF69IS2ARV6RPMC55PELLH8UYNJ39RY8")
		}},
	}

	bestCount := 0
	var best *parsedIndex
	for _, dec := range decoders {
		decoded := dec.fn(data)
		if len(decoded) <= 0x88 {
			continue
		}
		for _, layout := range indexLayouts {
			if len(decoded) <= layout.offset {
				continue
			}
			records := (len(decoded) - layout.offset) / layout.stride
			if records < 1 {
				continue
			}
			sample := records
			if sample > 100 {
				sample = 100
			}
			valid := 0
			for i := 0; i < sample; i++ {
				entry := decoded[layout.offset+i*layout.stride:]
				raw := entry[1:129]
				if cut := bytes.IndexByte(raw, 0); cut >= 0 {
					raw = raw[:cut]
				}
				if p, ok := virtualPath(string(raw)); ok && p != "" {
					valid++
				}
			}
			threshold := (sample*9 + 9) / 10
			if valid <= bestCount || valid < threshold {
				continue
			}
			// Materialize this candidate.
			res := &parsedIndex{
				decoder: dec.name, stride: layout.stride, headerOffset: layout.offset,
				numberBase: len(volumes), dataFiles: len(volumes), missingVolumes: map[int]int{},
			}
			for i := 0; i < records; i++ {
				entry := decoded[layout.offset+i*layout.stride:]
				raw := entry[1:129]
				if cut := bytes.IndexByte(raw, 0); cut >= 0 {
					raw = raw[:cut]
				}
				path, ok := virtualPath(string(raw))
				if !ok {
					continue
				}
				group := extensions(path)
				if group == "" {
					continue
				}
				fileOffset := binary.LittleEndian.Uint32(entry[layout.pathOffset:])
				size := binary.LittleEndian.Uint32(entry[layout.pathOffset+4:])
				id := uint64(entry[0])
				if layout.stride == 140 {
					id |= uint64(entry[129]) << 8
				}
				if size == 0 {
					continue
				}
				vol, ok := volumes[int(id)]
				if !ok {
					res.missingVolumes[int(id)]++
					continue
				}
				res.assets = append(res.assets, &asset{
					Path: path, Group: group, Size: int64(size), Source: source,
					file: vol, offset: int64(fileOffset),
				})
			}
			res.records = records
			bestCount = valid
			best = res
			if bestCount > 89 {
				break
			}
		}
		if bestCount > 89 {
			break
		}
	}
	if best == nil || bestCount == 0 {
		return nil, errors.New("nieznany format indeksu PAK")
	}
	return best, nil
}

func assetStem(path string) string {
	s := pathpkg.Base(strings.ReplaceAll(path, "\\", "/"))
	s = strings.ToLower(s)
	if dot := strings.LastIndexByte(s, '.'); dot >= 0 {
		s = s[:dot]
	}
	return s
}

// packVolumes maps numeric PAK volume suffixes (hex or decimal) to file paths.
func packVolumes(files map[string]string, base, prefix string) map[int]string {
	// First pass: strip the index base, validate hex suffixes and remember
	// whether any volume suffix uses lowercase a-f (switching parsing to hex).
	staged := make(map[string]string)
	for name, full := range files {
		if !strings.HasSuffix(name, ".pak") || !strings.HasPrefix(name, base) {
			continue
		}
		rest := name[:len(name)-4][len(base):]
		if rest == "" {
			continue
		}
		if _, err := strconv.ParseUint(rest, 16, 16); err != nil {
			continue
		}
		staged[rest] = full
	}
	useHex := false
	for k := range staged {
		if strings.ContainsAny(k, "abcdef") {
			useHex = true
			break
		}
	}
	// Second pass: volume files are matched by their own prefix, which can
	// differ from the index base (e.g. index tan.pak with terrain*.pak).
	out := make(map[int]string)
	for name, full := range files {
		if !strings.HasSuffix(name, ".pak") || !strings.HasPrefix(name, prefix) {
			continue
		}
		rest := name[:len(name)-4][len(prefix):]
		if rest == "" {
			continue
		}
		baseNum := 10
		if useHex {
			baseNum = 16
		}
		u, err := strconv.ParseUint(rest, baseNum, 16)
		if err == nil {
			out[int(u)] = full
		}
	}
	return out
}

var packDirectoryPairs = [][2]string{
	{"obj", "obj"}, {"tex", "tex"}, {"ter", "ter"}, {"tan", "terrain"}, {"terrain", "terrain"},
	{"gui", "gui"}, {"tbl", "tbl"}, {"scr", "scr"}, {"prop", "prop"},
}

// scanCatalog walks a client folder and builds the catalog served by the API.
func scanCatalog(root string, diag *diagnostics) *catalog {
	info, err := os.Stat(root)
	if err != nil || !info.IsDir() {
		return nil
	}
	rootAbs := filepath.Clean(root)
	cat := &catalog{
		Root:            root,
		PlayerShapes:    map[string]playerShape{},
		Fields:          map[string][]*asset{},
		fieldProperties: map[string]map[int]int{},
		textures:        map[string][]*asset{},
	}
	packDirs := map[string]map[string]string{}
	var loose []*asset

	walkErr := filepath.WalkDir(rootAbs, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if diag != nil {
				diag.add("Pominięta ścieżka %q: %s", path, diagnosticError(err))
			}
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if path == rootAbs {
			return nil
		}
		if d.IsDir() {
			if strings.HasPrefix(d.Name(), ".") {
				return fs.SkipDir
			}
			return nil
		}
		if !d.Type().IsRegular() {
			return nil
		}
		if strings.HasSuffix(strings.ToLower(d.Name()), ".pak") {
			dir := filepath.Dir(path)
			if packDirs[dir] == nil {
				packDirs[dir] = map[string]string{}
			}
			packDirs[dir][d.Name()] = path
			return nil
		}
		rel, err := filepath.Rel(rootAbs, path)
		if err != nil {
			return nil
		}
		rel = strings.ReplaceAll(rel, "\\", "/")
		vp, ok := virtualPath("root/" + rel)
		if !ok {
			if diag != nil {
				diag.add("Pominięta ścieżka %q: nieprawidłowa nazwa wirtualna", rel)
			}
			return nil
		}
		vp = strings.TrimPrefix(vp, "root/")
		group := extensions(vp)
		if group == "" {
			return nil
		}
		var size int64
		if fi, err := d.Info(); err == nil {
			size = fi.Size()
		}
		loose = append(loose, &asset{Path: vp, Group: group, Size: size, Source: "plik", file: path})
		return nil
	})
	if walkErr != nil {
		return nil
	}

	packOrders := make([]string, 0, len(packDirs))
	for dir := range packDirs {
		packOrders = append(packOrders, dir)
	}
	// Pack directories are visited by path length first, then bytewise, which
	// keeps the root "pack" directory ahead of nested localization packs.
	sort.SliceStable(packOrders, func(i, j int) bool {
		li, lj := len(packOrders[i]), len(packOrders[j])
		if li != lj {
			return li < lj
		}
		return packOrders[i] < packOrders[j]
	})

	byPath := make(map[string]*asset)
	var ordered []*asset
	addOrdered := func(a *asset) {
		key := strings.ToLower(a.Path)
		if prev, ok := byPath[key]; ok {
			*prev = *a
			return
		}
		byPath[key] = a
		ordered = append(ordered, a)
	}
	for _, a := range loose {
		addOrdered(a)
	}

	for _, dir := range packOrders {
		files := packDirs[dir]
		recognized := false
		dirRel, _ := filepath.Rel(rootAbs, dir)
		dirRel = strings.ReplaceAll(dirRel, "\\", "/")
		for _, pair := range packDirectoryPairs {
			base, prefix := pair[0], pair[1]
			idxPath, ok := files[base+".pak"]
			if !ok {
				continue
			}
			recognized = true
			idxRel, _ := filepath.Rel(rootAbs, idxPath)
			idxRel = strings.ReplaceAll(idxRel, "\\", "/")
			volumes := packVolumes(files, base, prefix)
			if len(volumes) == 0 {
				msg := idxRel + ": brak plików danych z numerem w tym folderze"
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
				continue
			}
			st, err := os.Stat(idxPath)
			if err != nil || st.Size() > 128<<20 {
				msg := idxRel + ": rozmiar lub dostęp do indeksu"
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
				continue
			}
			data, err := os.ReadFile(idxPath)
			if err != nil {
				msg := idxRel + ": " + diagnosticError(err)
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
				continue
			}
			res, err := parseIndex(data, base+".pak", volumes)
			if err != nil {
				msg := idxRel + ": " + err.Error()
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
				continue
			}
			cat.Packs++
			if diag != nil {
				diag.add("%s (%d B): %s, rekord %d B, przesunięcie nagłówka %d B, rekordy %d, zasoby %d, pliki danych %d, podstawa numeracji %d",
					idxRel, len(data), res.decoder, res.stride, res.headerOffset, res.records, len(res.assets), res.dataFiles, res.numberBase)
			}
			if len(res.missingVolumes) > 0 {
				ids := make([]int, 0, len(res.missingVolumes))
				total := 0
				for id, n := range res.missingVolumes {
					ids = append(ids, id)
					total += n
				}
				sort.Ints(ids)
				msg := fmt.Sprintf("%s: pominięto %d zasobów. Brak plików danych o numerach %v", idxRel, total, ids)
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
			}
			for _, a := range res.assets {
				addOrdered(a)
			}
		}
		if !recognized {
			names := make([]string, 0, len(files))
			for n := range files {
				names = append(names, n)
			}
			sort.Strings(names)
			if diag != nil {
				diag.add("Folder %q: brak rozpoznanego indeksu. Pliki PAK (%d): %s", dirRel, len(names), strings.Join(names, ", "))
			}
		}
	}

	// Final asset order (and therefore IDs) is case-insensitive path order.
	sort.SliceStable(ordered, func(i, j int) bool {
		return strings.ToLower(ordered[i].Path) < strings.ToLower(ordered[j].Path)
	})

	effectNames := map[string]bool{}
	for _, a := range ordered {
		lowerPath := strings.ToLower(a.Path)
		if a.Group == "effect-library" {
			name := pathpkg.Base(a.Path)
			if strings.HasSuffix(name, " - copy.eff") {
				alt := strings.Replace(name, " - copy.eff", ".eff", 1)
				dir := pathpkg.Dir(a.Path)
				key := strings.ToLower(pathpkg.Join(dir, alt))
				if _, ok := byPath[key]; ok {
					continue
				}
			}
			effects, err := indexEffectLibrary(a)
			if err != nil {
				msg := fmt.Sprintf("%s: odczytano %d wpisów EFF · %v", a.Path, len(effects), err)
				cat.Warnings = append(cat.Warnings, msg)
				if diag != nil {
					diag.add("%s", msg)
				}
			} else if diag != nil {
				diag.add("%s: %d efektów EFF", a.Path, len(effects))
			}
			for _, eff := range effects {
				key := strings.ToLower(eff.Name)
				if effectNames[key] {
					continue
				}
				effectNames[key] = true
				eff.ID = len(cat.all)
				cat.all = append(cat.all, eff)
				cat.Entries = append(cat.Entries, eff)
			}
			continue
		}
		a.ID = len(cat.all)
		a.Name = pathpkg.Base(a.Path)
		if a.Group == "items" {
			if m := questRegex.FindStringSubmatch(strings.ToLower(a.Name)); m != nil {
				a.Group = "quest"
				if len(m) > 1 && m[1] == "009" {
					a.Name = "Baby Goku (92009) · " + a.Name
				}
			}
		}
		if a.Group == "map" && strings.HasSuffix(strings.ToLower(a.Path), ".gwp") {
			parts := strings.Split(a.Path, "/")
			if len(parts) >= 2 {
				a.Name = parts[1]
				if strings.EqualFold(a.Name, "dbo_main_world_02") {
					a.Name = "Papaya Island"
				}
			}
		}
		cat.all = append(cat.all, a)
		switch a.Group {
		case "data", "animation", "uv-animation":
			cat.Data = append(cat.Data, a)
		case "field":
			parts := strings.Split(a.Path, "/")
			if len(parts) >= 2 {
				cat.Fields[parts[1]] = append(cat.Fields[parts[1]], a)
			}
		case "texture":
			stem := assetStem(a.Path)
			cat.textures[stem] = append(cat.textures[stem], a)
		case "field-property":
			parts := strings.Split(a.Path, "/")
			if len(parts) >= 2 {
				if m := fieldPropRegex.FindStringSubmatch(pathpkg.Base(a.Path)); len(m) >= 2 {
					if n, err := strconv.Atoi(m[1]); err == nil {
						if cat.fieldProperties[parts[1]] == nil {
							cat.fieldProperties[parts[1]] = map[int]int{}
						}
						cat.fieldProperties[parts[1]][n] = a.ID
					}
				}
			}
		case "character-profile":
			if data, err := a.read(); err == nil {
				shapes := readPlayerShapes(data)
				cat.PlayerShapes = shapes
				if len(shapes) > 0 && diag != nil {
					diag.add("Proporcje młodych postaci: %d profili z %s", len(shapes), a.Path)
				}
			}
		default:
			cat.Entries = append(cat.Entries, a)
		}
		_ = lowerPath
	}
	return cat
}

func (a *asset) read() ([]byte, error) {
	if a.Size < 1 || a.Size > 100<<20 {
		return nil, errors.New("rozmiar pliku poza zakresem podglądu")
	}
	f, err := os.Open(a.file)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if a.offset < 0 || st.Size() < a.offset || st.Size()-a.offset < a.Size {
		return nil, errors.New("indeks wskazuje poza plik danych PAK")
	}
	sr := io.NewSectionReader(f, a.offset, a.Size)
	return io.ReadAll(sr)
}

func (c *catalog) findTexture(requested *asset, texture string) *asset {
	candidates := c.textures[assetStem(texture)]
	if len(candidates) == 0 {
		return nil
	}
	reqLower := strings.ToLower(requested.Path)
	texLower := strings.ToLower(texture)
	if strings.HasPrefix(texLower, "sky/") && strings.HasPrefix(reqLower, "world/") {
		for _, cand := range candidates {
			dir := pathpkg.Dir(strings.ToLower(cand.Path))
			if dir == "texture/ntlwe/sky" || dir == "texture/sky" {
				return cand
			}
		}
		return nil
	}
	bspPrefix := ""
	if strings.HasSuffix(reqLower, ".bsp") {
		bspPrefix = "texture/ntlwe/indoor/" + pathpkg.Base(pathpkg.Dir(reqLower)) + "/"
	}
	var best *asset
	bestScore := -1
	parts := strings.Split(reqLower, "/")
	dirPart := ""
	if len(parts) > 0 {
		dirPart = "/" + parts[0] + "/"
	}
	texExt := pathpkg.Ext(texLower)
	for _, cand := range candidates {
		lower := strings.ToLower(cand.Path)
		score := 0
		if pathpkg.Dir(lower) == pathpkg.Dir(reqLower) {
			score += 12
		}
		if strings.Contains(lower, dirPart) {
			score += 5
		}
		if strings.HasSuffix(lower, ".dds") {
			score += 2
		}
		if pathpkg.Ext(lower) == texExt {
			score += 8
		}
		if strings.HasPrefix(reqLower, "world/") && (strings.Contains(lower, "/tile/") || strings.Contains(lower, "/ntlwe/")) {
			score += 5
		}
		if strings.HasSuffix(reqLower, ".gwp") {
			dir := pathpkg.Dir(lower)
			if dir == "texture/ntlwe" || dir == "texture/tile" {
				score += 6
			}
		}
		if bspPrefix != "" {
			if strings.HasPrefix(lower, bspPrefix) {
				score += 20
			} else if pathpkg.Dir(lower) == "texture/ntlwe/indoor" {
				score += 12
			}
		}
		if score > bestScore {
			bestScore = score
			best = cand
		}
	}
	return best
}

func (c *catalog) findBspLightMap(requested *asset, texture string) *asset {
	lower := strings.ToLower(requested.Path)
	if !strings.HasPrefix(lower, "world/") || !strings.HasSuffix(lower, ".bsp") {
		return nil
	}
	prefix := "texture/ntlwe/indoor/" + pathpkg.Base(pathpkg.Dir(lower)) + "/bsplm"
	stem := assetStem(texture)
	if before, after, ok := strings.Cut(stem, "_"); ok && after != "" && strings.Trim(after, "0123456789") == "" {
		_ = before
		for _, key := range []string{stem, "ntl_" + after} {
			for _, cand := range c.textures[key] {
				if strings.EqualFold(pathpkg.Dir(strings.ToLower(cand.Path)), prefix) {
					return cand
				}
			}
		}
		return nil
	}
	for _, cand := range c.textures[stem] {
		if strings.EqualFold(pathpkg.Dir(strings.ToLower(cand.Path)), prefix) {
			return cand
		}
	}
	return nil
}
