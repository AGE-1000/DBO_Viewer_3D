package main

import (
	"encoding/binary"
	"math"
	"os"
	"path/filepath"
	"testing"
)

func TestIndexAndReadEffectLibrary(t *testing.T) {
	var b []byte
	b = append(b, []byte("effect")...)
	b = binary.LittleEndian.AppendUint32(b, 104)
	b = binary.LittleEndian.AppendUint32(b, 0) // splines
	b = binary.LittleEndian.AppendUint32(b, 1) // effects
	// effect name
	b = binary.LittleEndian.AppendUint32(b, 5)
	b = append(b, []byte("Fire\x00")...)
	layersStart := len(b)
	// one layer
	b = binary.LittleEndian.AppendUint32(b, 1) // layer count
	b = binary.LittleEndian.AppendUint32(b, 4) // kind immediate
	b = binary.LittleEndian.AppendUint32(b, 5)
	b = append(b, []byte("Main\x00")...)
	// base
	b = binary.LittleEndian.AppendUint32(b, 1<<1) // flags: color curve on immediate
	b = binary.LittleEndian.AppendUint32(b, 0)    // sub
	b = binary.LittleEndian.AppendUint32(b, 0)    // loop
	b = binary.LittleEndian.AppendUint32(b, 0)    // start
	b = binary.LittleEndian.AppendUint32(b, 1)    // lifetime
	b = binary.LittleEndian.AppendUint32(b, 0)    // no motion
	b = binary.LittleEndian.AppendUint32(b, 0)    // base skip
	b = binary.LittleEndian.AppendUint32(b, 0)    // blend0
	b = binary.LittleEndian.AppendUint32(b, 0)    // blend1
	for i := 0; i < 3; i++ {
		b = binary.LittleEndian.AppendUint32(b, 0)
	}
	for i := 0; i < 3; i++ {
		b = binary.LittleEndian.AppendUint32(b, 0)
	}
	b = binary.LittleEndian.AppendUint32(b, 0) // ground
	b = binary.LittleEndian.AppendUint32(b, 0) // groundY
	b = binary.LittleEndian.AppendUint32(b, 0) // version>17 skip
	b = binary.LittleEndian.AppendUint32(b, 0) // version>100 skip
	// immediate
	b = binary.LittleEndian.AppendUint32(b, 7)
	b = append(b, []byte("fx.tga\x00")...)
	for i := 1; i <= 16; i++ {
		b = binary.LittleEndian.AppendUint32(b, math.Float32bits(float32(i)*0.1))
	}
	b = append(b, make([]byte, 0x30)...) // kind 4 fixed skip
	// Sounds are four fixed 128-byte NUL-padded buffers.
	b = append(b, []byte("snd\x00")...)
	b = append(b, make([]byte, 0x80-4)...)
	for i := 1; i < 4; i++ {
		b = append(b, make([]byte, 0x80)...)
	}
	b = append(b, make([]byte, 0x14)...) // trailing fixed fields
	b = append(b, make([]byte, 4)...)    // version > 19
	b = append(b, make([]byte, 4)...)    // version > 23
	b = append(b, make([]byte, 8)...)    // final fixed fields

	dir := t.TempDir()
	name := filepath.Join(dir, "lib.eff")
	if err := os.WriteFile(name, b, 0o600); err != nil {
		t.Fatal(err)
	}
	source := &asset{Name: "lib.eff", Path: "effect/lib.eff", Group: "effect-library", Size: int64(len(b)), Source: "plik", file: name}
	effects, err := indexEffectLibrary(source)
	if err != nil {
		t.Fatalf("indexEffectLibrary: %v", err)
	}
	if len(effects) != 1 || effects[0].Name != "Fire" || effects[0].Path != "effect/lib.eff#Fire" || effects[0].offset != int64(layersStart) {
		t.Fatalf("unexpected effects: %+v", effects)
	}
	res, err := readEffectAsset(effects[0])
	if err != nil {
		t.Fatalf("readEffectAsset: %v", err)
	}
	if len(res.layers) != 1 || res.layers[0].Kind != 4 || res.layers[0].Texture != "fx.tga" || len(res.sounds) != 1 || res.sounds[0] != "snd" {
		t.Fatalf("unexpected decoded effect: %+v", res)
	}
	keys := res.layers[0].Curves["color"]
	if len(keys) != 2 || keys[0].Time != 0 || keys[1].Time != 1 ||
		math.Abs(float64(keys[0].Value[0]-0.1)) > 1e-6 || math.Abs(float64(keys[0].Bias[0]-0.5)) > 1e-6 ||
		math.Abs(float64(keys[1].Value[0]-0.9)) > 1e-6 || math.Abs(float64(keys[1].Bias[0]-1.3)) > 1e-6 {
		t.Fatalf("unexpected curve keys: %+v", keys)
	}

	if _, err := readEffectAsset(&asset{Name: "plain", Path: "plain.dff", Size: int64(len(b)), file: name}); err == nil {
		t.Fatal("expected error for non-effect asset")
	}
}

func TestEffectReaderBounds(t *testing.T) {
	r := newEffectReader([]byte{1, 2, 3}, 104, nil)
	if got := r.take(4); got != nil {
		t.Fatalf("take beyond end returned %v", got)
	}
	if r.readErr == nil || r.pos != 0 {
		t.Fatalf("expected readErr and unchanged pos, got %v pos=%d", r.readErr, r.pos)
	}
	r = newEffectReader([]byte{2, 0, 0, 0}, 104, nil)
	if n := r.n(1); n != 0 || r.readErr == nil {
		t.Fatalf("n over limit should fail, got %d err=%v", n, r.readErr)
	}
}

func TestKind7LayerKeepsPostTexture(t *testing.T) {
	var b []byte
	b = append(b, []byte("effect")...)
	b = binary.LittleEndian.AppendUint32(b, 104)
	b = binary.LittleEndian.AppendUint32(b, 0) // splines
	b = binary.LittleEndian.AppendUint32(b, 1) // effects
	b = binary.LittleEndian.AppendUint32(b, 5)
	b = append(b, []byte("Post\x00")...)
	// one kind-7 layer
	b = binary.LittleEndian.AppendUint32(b, 1)
	b = binary.LittleEndian.AppendUint32(b, 7)
	b = binary.LittleEndian.AppendUint32(b, 7)
	b = append(b, []byte("PostFx\x00")...)
	// base: no motion, fade, or texture list
	b = binary.LittleEndian.AppendUint32(b, 0) // flags
	b = binary.LittleEndian.AppendUint32(b, 0) // sub
	b = binary.LittleEndian.AppendUint32(b, 0) // loop
	b = binary.LittleEndian.AppendUint32(b, 0) // start
	b = binary.LittleEndian.AppendUint32(b, 1) // lifetime
	b = binary.LittleEndian.AppendUint32(b, 0) // no motion
	b = binary.LittleEndian.AppendUint32(b, 0) // base skip
	b = binary.LittleEndian.AppendUint32(b, 0) // blend0
	b = binary.LittleEndian.AppendUint32(b, 0) // blend1
	for i := 0; i < 6; i++ {
		b = binary.LittleEndian.AppendUint32(b, 0) // position/rotation
	}
	b = binary.LittleEndian.AppendUint32(b, 0) // ground
	b = binary.LittleEndian.AppendUint32(b, 0) // groundY
	b = binary.LittleEndian.AppendUint32(b, 0) // version > 17
	b = binary.LittleEndian.AppendUint32(b, 0) // version > 100
	// kind 7
	b = binary.LittleEndian.AppendUint32(b, 9)
	b = append(b, []byte("grad.dds\x00")...)
	b = binary.LittleEndian.AppendUint32(b, 1) // fullscreen
	b = binary.LittleEndian.AppendUint32(b, 2) // loops
	b = binary.LittleEndian.AppendUint32(b, 16)
	b = binary.LittleEndian.AppendUint32(b, math.Float32bits(512))
	// four empty sound buffers and the trailing fixed fields
	b = append(b, make([]byte, 4*0x80)...)
	b = append(b, make([]byte, 0x14+4+4+8)...)

	dir := t.TempDir()
	name := filepath.Join(dir, "post.eff")
	if err := os.WriteFile(name, b, 0o600); err != nil {
		t.Fatal(err)
	}
	source := &asset{Name: "post.eff", Path: "effect/post.eff", Group: "effect-library", Size: int64(len(b)), Source: "plik", file: name}
	effects, err := indexEffectLibrary(source)
	if err != nil {
		t.Fatal(err)
	}
	res, err := readEffectAsset(effects[0])
	if err != nil {
		t.Fatal(err)
	}
	if len(res.layers) != 1 || res.layers[0].Kind != 7 || res.layers[0].Texture != "grad.dds" || res.layers[0].Post == nil {
		t.Fatalf("unexpected kind-7 layer: %+v", res.layers)
	}
}
