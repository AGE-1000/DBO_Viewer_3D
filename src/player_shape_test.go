package main

import (
	"encoding/binary"
	"math"
	"testing"
)

func TestReadPlayerShapes(t *testing.T) {
	data := []byte{2, 0, 0, 0}
	data = append(data, []byte("./devdata/Character/\x00")...)
	data = append(data, make([]byte, 96)...)
	// The profile prefix must precede the matching character mesh inside the
	// 64-byte look-behind window and be NUL-terminated.
	data = append(data, []byte("A_HFI_M_CH\x00")...)
	data = append(data, make([]byte, 7)...)
	data = append(data, []byte("A_HCH_H_M.dff\x00.\\CHARACTER\\")...)

	const count = 50
	rec := make([]byte, count*20+0x24)
	put := func(off int, v uint32) { binary.LittleEndian.PutUint32(rec[off:], v) }
	f32 := func(off int, v float32) { put(off, math.Float32bits(v)) }
	put(0, 1)
	put(4, 1)
	put(8, count)
	for i := 0; i < 3; i++ {
		f32(0x0c+i*4, 0.01)
	}
	for i := 0; i < count; i++ {
		f32(0x18+i*20, 1.1+float32(i)*0.01)
		f32(0x18+i*20+4, 1.2)
	}
	for i := 0; i < 3; i++ {
		f32(count*20+0x18+i*4, 0.65)
	}
	data = append(data, rec...)

	shapes := readPlayerShapes(data)
	shape, ok := shapes["a_hch_h_m"]
	if !ok || len(shape.Bones) != count {
		t.Fatalf("missing shape a_hch_h_m: %+v", shapes)
	}
	if shape.Scale != [3]float32{0.65, 0.65, 0.65} || shape.Offset != [3]float32{0.01, 0.01, 0.01} {
		t.Fatalf("unexpected scale/offset: %+v", shape)
	}
	if math.Abs(float64(shape.Bones[0][0]-1.1)) > 1e-6 || math.Abs(float64(shape.Bones[0][1]-1.2)) > 1e-6 {
		t.Fatalf("unexpected first bone: %v", shape.Bones[0])
	}
}
