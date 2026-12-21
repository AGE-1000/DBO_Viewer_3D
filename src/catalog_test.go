package main

import (
	"bytes"
	"crypto/cipher"
	"crypto/des"
	"crypto/md5"
	"encoding/binary"
	"testing"
)

func TestVirtualPath(t *testing.T) {
	good := map[string]string{
		"root/world\\map.dff":    "root/world/map.dff",
		"./root/obj/a.dff":       "root/obj/a.dff",
		"root/tex//sub/../a.dds": "root/tex/a.dds",
	}
	for in, want := range good {
		if got, ok := virtualPath(in); !ok || got != want {
			t.Errorf("virtualPath(%q)=(%q,%v), want (%q,true)", in, got, ok, want)
		}
	}
	for _, in := range []string{"root", "/root/a.dds", "root/../a.dds", "root/..", "root/a:b.dds", "root/a\x00.dds", "root/\xff.dds"} {
		if got, ok := virtualPath(in); ok {
			t.Errorf("virtualPath(%q)=(%q,true), want rejected", in, got)
		}
	}
}

func TestExtensions(t *testing.T) {
	cases := map[string]string{
		"cursor/26.ani":                       "",
		"character/mesh_pc/a_hch.anm":         "animation",
		"texture/ntlwe/sky/cloud.dds":         "texture",
		"character/pc/goku.dff":               "players",
		"character/mesh_mob/mob.dff":          "mobs",
		"character/dboc_npc/npc.dff":          "npcs",
		"character/mesh_vehicle/vehicle.dff":  "vehicles",
		"character/other/char.dff":            "characters",
		"object/thing.dff":                    "objects",
		"effect/fire.eff":                     "effect-library",
		"effects/fire.eff":                    "effect-library",
		"texture/fire.eff":                    "",
		"object/thing.uva":                    "uv-animation",
		"property/characterproperty.rdf":      "character-profile",
		"table/table_npc_data.rdf":            "data",
		"script/defaultitemlist.xml":          "data",
		"world/dbo_main_world_02/wfif3.dat":   "field",
		"world/dbo_main_world_02/wfpf12":      "field-property",
		"world/dbo_main_world_02/terrain.gwp": "map",
		"world/dbo_main_world_02/arena.bsp":   "map",
		"world/maps/foo.wld":                  "map",
		"texture/foobar.bspw":                 "", // no world prefix and not wfif/wfpf
	}
	for p, want := range cases {
		if got := extensions(p); got != want {
			t.Errorf("extensions(%q)=%q, want %q", p, got, want)
		}
	}
	// World fallback also applies to unknown extensions with wfif/wfpf basenames.
	if got := extensions("world/w/wfif7"); got != "field" {
		t.Errorf("world fallback field = %q", got)
	}
}

func TestIndexBytesAndParseIndex(t *testing.T) {
	plain := make([]byte, 100*140)
	for i := 0; i < 100; i++ {
		entry := plain[i*140:]
		entry[0] = 0
		p := []byte("world/maps/file" + string(rune('A'+i%26)) + ".dff")
		copy(entry[1:129], p)
		binary.LittleEndian.PutUint32(entry[132:], uint32(0x200+i*16))
		binary.LittleEndian.PutUint32(entry[136:], uint32(16+i))
	}
	volumes := map[int]string{0: "vol0.pak"}
	res, err := parseIndex(plain, "obj.pak", volumes)
	if err != nil {
		t.Fatalf("parseIndex plain: %v", err)
	}
	if res.decoder != "jawny" || res.stride != 140 || res.headerOffset != 0 || len(res.assets) != 100 {
		t.Fatalf("unexpected result: %+v", res)
	}
	if res.assets[0].Path != "world/maps/fileA.dff" || res.assets[0].Group != "objects" || res.assets[0].offset != 0x200 || res.assets[0].Size != 16 {
		t.Fatalf("unexpected first asset: %+v", res.assets[0])
	}
	if res.assets[0].Source != "obj.pak" || res.assets[0].file != "vol0.pak" {
		t.Fatalf("bad source/file: %+v", res.assets[0])
	}

	// DES standardowy path: encrypt every block with the legacy derived key.
	key := desKey("FFCF4403F048FFC683C30883FB1072E1SDFDF4D")
	block, err := des.NewCipher(key)
	if err != nil {
		t.Fatal(err)
	}
	enc := append([]byte(nil), plain...)
	for off := 0; off < len(enc); off += 8 {
		block.Encrypt(enc[off:off+8], enc[off:off+8])
	}
	// The default seed decryption must fail or be rejected; use a second layout-less test.
	res2, err := parseIndex(enc, "tex.pak", volumes)
	if err != nil {
		t.Fatalf("parseIndex DES standard: %v", err)
	}
	if res2.decoder != "DES standardowy" {
		t.Fatalf("decoder=%q, want DES standardowy", res2.decoder)
	}

	if bytes.Equal(indexBytes(plain, "wrongseed"), plain) {
		t.Fatal("indexBytes with wrong seed unexpectedly equals plain")
	}
}

func TestPackVolumes(t *testing.T) {
	files := map[string]string{
		"obj.pak":    "C:/p/obj.pak",
		"obj0.pak":   "C:/p/obj0.pak",
		"obj1.pak":   "C:/p/obj1.pak",
		"obja.pak":   "C:/p/obja.pak",
		"other2.pak": "C:/p/other2.pak",
		"objx.pak":   "C:/p/objx.pak",
	}
	got := packVolumes(files, "obj", "obj")
	if len(got) != 3 || got[0] != "C:/p/obj0.pak" || got[1] != "C:/p/obj1.pak" || got[10] != "C:/p/obja.pak" {
		t.Fatalf("packVolumes(hex)=%v", got)
	}
	files2 := map[string]string{"tex.pak": "t.pak", "tex0.pak": "t0", "tex2.pak": "t2"}
	got2 := packVolumes(files2, "tex", "tex")
	if len(got2) != 2 || got2[0] != "t0" || got2[2] != "t2" {
		t.Fatalf("packVolumes(dec)=%v", got2)
	}
	files3 := map[string]string{"tan.pak": "i", "terrain0.pak": "v0", "terrain12.pak": "v12", "terrain.pak": "skip"}
	got3 := packVolumes(files3, "tan", "terrain")
	if len(got3) != 2 || got3[0] != "v0" || got3[12] != "v12" {
		t.Fatalf("packVolumes(prefix)=%v", got3)
	}
}

func TestFindTextureScoring(t *testing.T) {
	a := &asset{Path: "world/w/map.gwp"}
	c1 := &asset{Path: "texture/other/grass.dds"}
	c2 := &asset{Path: "texture/ntlwe/grass.dds"}
	cat := &catalog{textures: map[string][]*asset{"grass": {c1, c2}}}
	if got := cat.findTexture(a, "grass"); got != c2 {
		t.Fatalf("findTexture gwp returned %+v, want ntlwe candidate", got)
	}
	// Extension match (+8) is based on the requested texture name, not the map.
	c3 := &asset{Path: "texture/ntlwe/foo.tga"}
	c4 := &asset{Path: "texture/ntlwe/foo.dds"}
	cat2 := &catalog{textures: map[string][]*asset{"foo": {c3, c4}}}
	if got := cat2.findTexture(&asset{Path: "world/w/world.gwp"}, "foo.dds"); got != c4 {
		t.Fatalf("findTexture ext match returned %+v, want .dds candidate", got)
	}
	// BSP requests prefer texture/ntlwe/<bsp dir>/ and fall back to indoor.
	bsp := &asset{Path: "world/maps/foo.bsp"}
	b1 := &asset{Path: "texture/ntlwe/indoor/wall.dds"}
	b2 := &asset{Path: "texture/ntlwe/indoor/maps/wall.dds"}
	cat3 := &catalog{textures: map[string][]*asset{"wall": {b1, b2}}}
	if got := cat3.findTexture(bsp, "wall.dds"); got != b2 {
		t.Fatalf("findTexture bsp returned %+v, want maps candidate", got)
	}
	cat4 := &catalog{textures: map[string][]*asset{"wall": {b1}}}
	if got := cat4.findTexture(bsp, "wall.dds"); got != b1 {
		t.Fatalf("findTexture indoor fallback returned %+v", got)
	}
}

func TestFindBspLightMap(t *testing.T) {
	bsp := &asset{Path: "world/maps/foo.bsp"}
	l1 := &asset{Path: "texture/ntlwe/indoor/maps/bsplm/wall_1.dds"}
	cat := &catalog{textures: map[string][]*asset{"wall_1": {l1}}}
	if got := cat.findBspLightMap(bsp, "wall_1.tga"); got != l1 {
		t.Fatalf("findBspLightMap direct=%+v", got)
	}
	l2 := &asset{Path: "texture/ntlwe/indoor/maps/bsplm/ntl_1.dds"}
	cat2 := &catalog{textures: map[string][]*asset{"ntl_1": {l2}}}
	if got := cat2.findBspLightMap(bsp, "wall_1.dds"); got != l2 {
		t.Fatalf("findBspLightMap alternate=%+v", got)
	}
	other := &asset{Path: "texture/ntlwe/indoor/other/bsplm/wall_1.dds"}
	cat3 := &catalog{textures: map[string][]*asset{"wall_1": {other}}}
	if got := cat3.findBspLightMap(bsp, "wall_1"); got != nil {
		t.Fatalf("findBspLightMap should reject wrong dir, got %+v", got)
	}
}

func encryptCrisis(plain []byte) []byte {
	const seed = "MsyHoGCURfELu34EbiebGxu8WaBmcSlxRHZBVxS"
	base := md5.Sum([]byte(seed))
	var k1, k2 [64]byte
	for i := range k1 {
		k1[i], k2[i] = 0x36, 0x5c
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
	block, _ := des.NewTripleDESCipher(key[:])
	pad := 8 - len(plain)%8
	in := append(append([]byte(nil), plain...), bytes.Repeat([]byte{byte(pad)}, pad)...)
	out := make([]byte, len(in))
	cipher.NewCBCEncrypter(block, []byte("MsyHoGCU")).CryptBlocks(out, in)
	return out
}

func TestCrisisIndexDecode(t *testing.T) {
	plain := make([]byte, 100*140)
	for i := 0; i < 100; i++ {
		entry := plain[i*140:]
		p := []byte("world/w/f" + string(rune('a'+i%26)) + ".dff")
		copy(entry[1:129], p)
		binary.LittleEndian.PutUint32(entry[132:], uint32(i*16))
		binary.LittleEndian.PutUint32(entry[136:], 16)
	}
	enc := encryptCrisis(plain)
	got := crisisIndex(enc)
	if !bytes.Equal(got, plain) {
		t.Fatalf("crisisIndex roundtrip mismatch: len=%d want %d", len(got), len(plain))
	}
	res, err := parseIndex(enc, "obj.pak", map[int]string{0: "obj0.pak"})
	if err != nil {
		t.Fatalf("parseIndex crisis: %v", err)
	}
	if res.decoder != "Crisis" || len(res.assets) != 100 {
		t.Fatalf("crisis decode: decoder=%q assets=%d", res.decoder, len(res.assets))
	}
	// Corrupt padding must be rejected.
	bad := append([]byte(nil), enc...)
	bad[len(bad)-1] ^= 0xff
	if got := crisisIndex(bad); got != nil {
		t.Fatalf("crisisIndex accepted bad padding, got len %d", len(got))
	}
}
