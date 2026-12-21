package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func putF32(b []byte, off int, v float32) {
	binary.LittleEndian.PutUint32(b[off:], math.Float32bits(v))
}

func TestReadTerrainDimensions(t *testing.T) {
	data := make([]byte, 80)
	copy(data, []byte("1.4\x00"))
	binary.LittleEndian.PutUint32(data[0x0e:], 4)  // tileSize
	binary.LittleEndian.PutUint32(data[0x12:], 2)  // tiles
	binary.LittleEndian.PutUint32(data[0x1a:], 8)  // sectorSize
	binary.LittleEndian.PutUint32(data[0x2e:], 16) // fieldSize
	binary.LittleEndian.PutUint32(data[0x32:], 2)  // fieldsAcross
	binary.LittleEndian.PutUint32(data[0x3e:], 16) // halfSize
	cfg, err := readTerrainDimensions(data)
	if err != nil {
		t.Fatalf("readTerrainDimensions: %v", err)
	}
	if cfg.legacy || cfg.tileSize != 4 || cfg.tiles != 2 || cfg.sectorSize != 8 || cfg.fieldSize != 16 || cfg.fieldsAcross != 2 || cfg.halfSize != 16 {
		t.Fatalf("unexpected cfg: %+v", cfg)
	}
	copy(data, []byte("1.1\x00"))
	cfg, err = readTerrainDimensions(data)
	if err != nil || !cfg.legacy {
		t.Fatalf("legacy cfg=%+v err=%v", cfg, err)
	}
	copy(data, []byte("1.9\x00"))
	if _, err := readTerrainDimensions(data); err == nil {
		t.Fatal("expected unsupported version error")
	}
	binary.LittleEndian.PutUint32(data[0x1a:], 9)
	copy(data, []byte("1.4\x00"))
	if _, err := readTerrainDimensions(data); err == nil {
		t.Fatal("expected invalid dimensions error")
	}
}

func TestReadTerrainName(t *testing.T) {
	legacy := make([]byte, 32)
	copy(legacy, "TEX_A\000garbage")
	if name, next := readTerrainName(legacy, 0, true); name != "TEX_A" || next != 32 {
		t.Fatalf("legacy name=%q next=%d", name, next)
	}
	modern := make([]byte, 8)
	binary.LittleEndian.PutUint32(modern, 4)
	copy(modern[4:], "Tex1")
	if name, next := readTerrainName(modern, 0, false); name != "Tex1" || next != 8 {
		t.Fatalf("modern name=%q next=%d", name, next)
	}
	modern[4] = 0
	if name, _ := readTerrainName(modern, 0, false); name != "" {
		t.Fatalf("invalid name accepted: %q", name)
	}
}

func TestTerrainUV(t *testing.T) {
	buf := make([]byte, 0x68)
	putF32(buf, 0x40, 2)
	putF32(buf, 0x44, 0)
	putF32(buf, 0x50, 0)
	putF32(buf, 0x54, 2)
	putF32(buf, 0x60, 3)
	putF32(buf, 0x64, 4)
	uv := readTerrainUV(buf)
	if uv != (terrainUV{2, 0, 0, 2, 3, 4}) {
		t.Fatalf("uv=%v", uv)
	}
	// Singular matrix falls back to the first float as scale.
	putF32(buf, 0, 8)
	putF32(buf, 0x40, 8)
	putF32(buf, 0x54, 0)
	uv = readTerrainUV(buf)
	if uv != (terrainUV{8, 0, 0, 8, 0, 0}) {
		t.Fatalf("fallback uv=%v", uv)
	}
}

func TestDDSTextureDecode(t *testing.T) {
	data := make([]byte, 136)
	copy(data[:4], "DDS ")
	binary.LittleEndian.PutUint32(data[4:], 124)
	binary.LittleEndian.PutUint32(data[0x0c:], 4)
	binary.LittleEndian.PutUint32(data[0x10:], 4)
	binary.LittleEndian.PutUint32(data[0x50:], 4)
	copy(data[0x54:0x58], "DXT1")
	binary.LittleEndian.PutUint32(data[0x1c:], 1)
	binary.LittleEndian.PutUint16(data[0x80:], 0xF800) // red 565
	binary.LittleEndian.PutUint16(data[0x82:], 0x001F) // blue 565
	binary.LittleEndian.PutUint32(data[0x84:], 0)      // all pixels use c0
	tex := decodeTerrainDDS(data)
	if tex == nil || len(tex.mips) < 1 || tex.mips[0].width != 4 || tex.mips[0].height != 4 {
		t.Fatalf("DXT1 texture=%+v", tex)
	}
	px := tex.mips[0].rgb[0]
	if math.Abs(float64(px[0]-1)) > 1e-5 || math.Abs(float64(px[1])) > 1e-5 || math.Abs(float64(px[2])) > 1e-5 {
		t.Fatalf("DXT1 red pixel=%v", px)
	}
	// Index 1 uses colour 1.
	binary.LittleEndian.PutUint32(data[0x84:], 0xFFFFFFFF)
	binary.LittleEndian.PutUint32(data[0x84:], 0x00000001) // pixel 0 index1
	tex = decodeTerrainDDS(data)
	px = tex.mips[0].rgb[0]
	if px[2] < 0.99 || px[0] > 0.01 {
		t.Fatalf("DXT1 blue pixel=%v", px)
	}
}

func TestDDSRGBDecode(t *testing.T) {
	data := make([]byte, 0x80+16)
	copy(data[:4], "DDS ")
	binary.LittleEndian.PutUint32(data[4:], 124)
	binary.LittleEndian.PutUint32(data[8:], 8) // pitch present? bit 3 -> use pitch field
	binary.LittleEndian.PutUint32(data[0x0c:], 2)
	binary.LittleEndian.PutUint32(data[0x10:], 2)
	binary.LittleEndian.PutUint32(data[0x14:], 8)
	binary.LittleEndian.PutUint32(data[0x50:], 0)
	binary.LittleEndian.PutUint32(data[0x58:], 32)
	binary.LittleEndian.PutUint32(data[0x5c:], 0x00ff0000)
	binary.LittleEndian.PutUint32(data[0x60:], 0x0000ff00)
	binary.LittleEndian.PutUint32(data[0x64:], 0x000000ff)
	binary.LittleEndian.PutUint32(data[0x68:], 0xff000000)
	for i := 0; i < 4; i++ {
		binary.LittleEndian.PutUint32(data[0x80+i*4:], 0x00ff8000) // R=255,G=128,B=0
	}
	tex := decodeTerrainDDSRGB(data, 2, 2)
	if tex == nil || tex.mips[0].width != 2 || tex.mips[0].height != 2 {
		t.Fatalf("RGB DDS texture=%+v", tex)
	}
	p := tex.mips[0].rgb[0]
	if math.Abs(float64(p[0]-1)) > 1e-5 || math.Abs(float64(p[1]-srgbToLinear[128])) > 1e-5 || p[2] != 0 {
		t.Fatalf("RGB sample=%v", p)
	}
}

func TestMakeTerrainTextureMips(t *testing.T) {
	tex := makeTerrainTexture(128, 128, func(x, y int) [3]byte { return [3]byte{200, 100, 50} })
	if len(tex.mips) != 7 {
		t.Fatalf("mips=%d, want 7", len(tex.mips))
	}
	want := []int{64, 32, 16, 8, 4, 2, 1}
	for i, m := range tex.mips {
		if m.width != want[i] || m.height != want[i] || len(m.rgb) != want[i]*want[i] {
			t.Fatalf("mip %d = %dx%d len=%d", i, m.width, m.height, len(m.rgb))
		}
	}
	for i := 1; i < len(tex.mips); i++ {
		for ch := 0; ch < 3; ch++ {
			if math.Abs(float64(tex.mips[i].rgb[0][ch]-tex.mips[0].rgb[0][ch])) > 1e-5 {
				t.Fatalf("constant source mip differs at %d ch%d", i, ch)
			}
		}
	}
}

func TestMaskAtAndBake(t *testing.T) {
	mask := []byte{0, 255, 255, 0}
	if a := maskAt(0.25, 0.25, mask, 2); a != 0 {
		t.Fatalf("mask tl=%v", a)
	}
	if a := maskAt(0.75, 0.25, mask, 2); math.Abs(float64(a-1)) > 1e-6 {
		t.Fatalf("mask tr=%v", a)
	}
	sec := &terrainSector{
		texture: "missing",
		layers:  [5]terrainLayer{{name: "sand", mask: []byte{255, 255, 255, 255}}},
	}
	resolve := func(name string) *terrainTexture {
		if name == "sand" {
			return &terrainTexture{mips: []terrainMip{{width: 1, height: 1, rgb: []terrainRGB{{1, 0, 0}}}}}
		}
		return nil
	}
	out := bakeTerrainTile(nil, 4, sec, 2, resolve)
	if len(out) != 4*4*3 {
		t.Fatalf("bake len=%d", len(out))
	}
	for i := 0; i < 4*4; i++ {
		if out[i*3] != 255 || out[i*3+1] != 0 || out[i*3+2] != 0 {
			t.Fatalf("bake pixel %d = %v", i, out[i*3:i*3+3])
		}
	}
}

func buildLegacySector(x, z float32, tileSize, tiles int) []byte {
	count := (tiles + 1) * (tiles + 1)
	buf := make([]byte, 0)
	name := make([]byte, 32)
	copy(name, "tex")
	buf = append(buf, name...)
	uv := make([]byte, 0x85)
	putF32(uv, 0x40, 2)
	putF32(uv, 0x54, 2)
	putF32(uv, 0x60, 3)
	putF32(uv, 0x64, 4)
	buf = append(buf, uv...)
	buf = append(buf, make([]byte, 5*4)...) // no layers
	base := len(buf)
	buf = append(buf, make([]byte, count*12+count*4+4)...)
	for i := 0; i < count; i++ {
		off := base + i*12
		putF32(buf, off, x-float32(i%tiles)*float32(tileSize))
		putF32(buf, off+4, float32(i))
		putF32(buf, off+8, z+float32(i/tiles)*float32(tileSize))
	}
	for i := 0; i < count; i++ {
		off := base + count*12 + i*4
		buf[off], buf[off+1], buf[off+2], buf[off+3] = byte(i), 20, 30, 255
	}
	// objects = 0 already
	return buf
}

func TestTerrainOverviewRecord(t *testing.T) {
	cfg := terrainConfig{legacy: true, tileSize: 4, tiles: 2, sectorSize: 8, fieldSize: 16, fieldsAcross: 2, halfSize: 16}
	sec := buildLegacySector(-8, -16, 4, 2)
	data := make([]byte, len(sec)+300)
	copy(data, sec)
	record := terrainOverviewRecord(nil, 0, data, 4, cfg, func(string) *terrainTexture { return nil })
	const wantLen = 5 + 81*4 + 81*3 + 4*4*3
	if len(record) != wantLen {
		t.Fatalf("record len=%d want %d", len(record), wantLen)
	}
	if record[0] != 0 || binary.LittleEndian.Uint32(record[1:]) != 0 {
		t.Fatalf("flag/objects = %d/%d", record[0], binary.LittleEndian.Uint32(record[1:]))
	}
	// 9x9 grid point (ox=8, oy=0) samples source (sx=2, sy=0) -> index 2, height 2.
	h := math.Float32frombits(binary.LittleEndian.Uint32(record[5+(0*9+8)*4:]))
	if h != 2 {
		t.Fatalf("height(8,0)=%v, want 2", h)
	}
	tint := record[5+81*4 : 5+81*4+3]
	if tint[0] != 0 || tint[1] != 20 || tint[2] != 30 {
		t.Fatalf("tint=%v", tint)
	}
	// Tile is present and starts with the fallback palette colour bytes.
	tile := record[5+81*7:]
	if len(tile) != 4*4*3 {
		t.Fatalf("tile len=%d", len(tile))
	}
	if tile[0] != 0x84 || tile[1] != 0x97 || tile[2] != 0x4f {
		t.Fatalf("fallback tile pixel=%v", tile[:3])
	}

	// A mismatching field must produce no records.
	if none := terrainOverviewRecord(nil, 3, data, 4, cfg, func(string) *terrainTexture { return nil }); len(none) != 0 {
		t.Fatalf("expected no records for mismatched field, got %d", len(none))
	}
}

func TestServeTerrainOverview(t *testing.T) {
	dir := t.TempDir()
	header := make([]byte, 74)
	copy(header, []byte("1.1\x00"))
	binary.LittleEndian.PutUint32(header[0x0e:], 4)
	binary.LittleEndian.PutUint32(header[0x12:], 2)
	binary.LittleEndian.PutUint32(header[0x1a:], 8)
	binary.LittleEndian.PutUint32(header[0x2e:], 16)
	binary.LittleEndian.PutUint32(header[0x32:], 2)
	binary.LittleEndian.PutUint32(header[0x3e:], 16)
	mapFile := filepath.Join(dir, "world.gwp")
	if err := os.WriteFile(mapFile, header, 0o600); err != nil {
		t.Fatal(err)
	}
	sec := buildLegacySector(-8, -16, 4, 2)
	fieldData := make([]byte, len(sec)+300)
	copy(fieldData, sec)
	fieldFile := filepath.Join(dir, "wfif0")
	if err := os.WriteFile(fieldFile, fieldData, 0o600); err != nil {
		t.Fatal(err)
	}
	mapAsset := &asset{Name: "map", Path: "world/world/map.gwp", Group: "map", Size: int64(len(header)), Source: "plik", file: mapFile}
	field := &asset{Name: "wfif0", Path: "world/world/wfif0", Group: "field", Size: int64(len(fieldData)), Source: "plik", file: fieldFile}
	cat := &catalog{
		Fields:          map[string][]*asset{"world": {field}},
		fieldProperties: map[string]map[int]int{},
		textures:        map[string][]*asset{},
		all:             []*asset{mapAsset, field},
	}
	req := httptest.NewRequest("GET", "/api/overview/0?maxAtlas=4096", nil)
	rec := httptest.NewRecorder()
	serveTerrainOverview(rec, req, cat, mapAsset, nil)
	if rec.Code != 200 {
		t.Fatalf("status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-DBO-Field-Count") != "1" || rec.Header().Get("X-DBO-Terrain-Tile") != "32" {
		t.Fatalf("headers: %v", rec.Header())
	}
	if rec.Header().Get("Content-Type") != "application/x-ndjson" {
		t.Fatalf("content-type=%q", rec.Header().Get("Content-Type"))
	}
	lines := bytes.Split(bytes.TrimSpace(rec.Body.Bytes()), []byte{'\n'})
	if len(lines) != 2 {
		t.Fatalf("ndjson lines=%d: %s", len(lines), rec.Body.String())
	}
	var first struct {
		Field int    `json:"field"`
		Data  string `json:"data"`
	}
	if err := json.Unmarshal(lines[0], &first); err != nil {
		t.Fatal(err)
	}
	raw, err := base64.StdEncoding.DecodeString(first.Data)
	if err != nil {
		t.Fatal(err)
	}
	const wantLen = 5 + 81*7 + 32*32*3
	if first.Field != 0 || len(raw) != wantLen || raw[0] != 0 {
		t.Fatalf("first record field=%d len=%d flag=%d", first.Field, len(raw), raw[0])
	}
	var progress struct {
		Done   int `json:"done"`
		Failed int `json:"failed"`
	}
	if err := json.Unmarshal(lines[1], &progress); err != nil {
		t.Fatal(err)
	}
	if progress.Done != 1 || progress.Failed != 0 {
		t.Fatalf("progress=%+v", progress)
	}
}

func TestOverviewSectorInactiveLayerStillHasUVBlock(t *testing.T) {
	// Layer exists with hasMask=0. The format still consumes its 133-byte UV
	// block before the next layer / height data; ensure alignment is preserved.
	buf := make([]byte, 0)
	name := make([]byte, 32)
	copy(name, "tex")
	buf = append(buf, name...)
	uv := make([]byte, 0x85)
	putF32(uv, 0x40, 2)
	putF32(uv, 0x54, 2)
	buf = append(buf, uv...)
	buf = binary.LittleEndian.AppendUint32(buf, 1) // layer 0 exists
	layerName := make([]byte, 32)
	copy(layerName, "layer0")
	buf = append(buf, layerName...)
	buf = binary.LittleEndian.AppendUint32(buf, 0) // hasMask = 0
	buf = append(buf, make([]byte, 0x85)...)       // mandatory UV block
	for i := 1; i < 5; i++ {
		buf = binary.LittleEndian.AppendUint32(buf, 0) // layers 1..4 absent
	}
	base := len(buf)
	count := 9
	buf = append(buf, make([]byte, count*12+count*4+4)...)
	x, z := float32(-8), float32(-16)
	for i := 0; i < count; i++ {
		off := base + i*12
		putF32(buf, off, x-float32(i%2)*4)
		putF32(buf, off+4, float32(i))
		putF32(buf, off+8, z+float32(i/2)*4)
	}
	sec, next, ok := readOverviewSector(buf, 0, x, z, 4, 2, true)
	if !ok {
		t.Fatal("sector rejected after inactive layer UV block")
	}
	if next != len(buf) {
		t.Fatalf("next=%d, want %d", next, len(buf))
	}
	if sec.layers[0].name != "" {
		t.Fatalf("inactive layer should not be stored: %+v", sec.layers[0])
	}
	if len(sec.heights) != count || sec.heights[2] != 2 {
		t.Fatalf("heights=%v", sec.heights)
	}
}

func TestTerrainPaintUVTransform(t *testing.T) {
	tex := &terrainTexture{mips: []terrainMip{{
		width:  2,
		height: 2,
		rgb: []terrainRGB{
			{0.1, 0.2, 0.3},
			{0.8, 0.1, 0.2},
			{0.2, 0.7, 0.1},
			{0.9, 0.9, 0.9},
		},
	}}}
	// UV translation must be applied before sampling the mip.
	p := paintFor("tex", nil, tex, 32, terrainUV{1, 0, 0, 1, 0.25, 0.25})
	got := p.sample(0.125, 0.375)
	want := tex.mips[0].sample(0.375, 0.625)
	for ch := 0; ch < 3; ch++ {
		if math.Abs(float64(got[ch]-want[ch])) > 1e-6 {
			t.Fatalf("transformed sample=%v want=%v", got, want)
		}
	}
	if got == tex.mips[0].sample(0.125, 0.375) {
		t.Fatalf("UV translation had no effect: %v", got)
	}
}
