package main

import (
	"bytes"
	"encoding/binary"
	"math"
)

// readPlayerShapes extracts the five young-character proportion profiles from
// property/characterproperty.rdf. The file is a concatenation of DFF property
// blocks, so the parser scans for profile prefixes and fixed record signatures.
func readPlayerShapes(data []byte) map[string]playerShape {
	shapes := map[string]playerShape{}
	if len(data) < 25 {
		return shapes
	}
	if !(bytes.EqualFold(data[:4], []byte("1.0")) || data[0] == 2) {
		return shapes
	}
	if !bytes.EqualFold(data[4:25], []byte("./devdata/Character/\x00")) {
		return shapes
	}
	matches := characterRegex.FindAllIndex(data, -1)
	for i, match := range matches {
		start, end := match[0], match[1]
		sectionEnd := len(data)
		if i+1 < len(matches) {
			sectionEnd = matches[i+1][0]
		}
		windowStart := start - 64
		if windowStart < 0 {
			windowStart = 0
		}
		window := data[windowStart:start]
		for _, profile := range shapeProfiles {
			if start+len(profile.file) > len(data) || !bytes.EqualFold(data[start:start+len(profile.file)], []byte(profile.file)) {
				continue
			}
			marker := append([]byte(profile.prefix), 0)
			if bytes.Index(window, marker) < 0 {
				continue
			}
			if end > sectionEnd {
				continue
			}
			if shape, ok := readPlayerShapeRecord(data[end:sectionEnd], profile.count); ok {
				shapes[profile.key] = shape
			}
		}
	}
	return shapes
}

func float32At(data []byte, off int) float32 {
	return math.Float32frombits(binary.LittleEndian.Uint32(data[off:]))
}

// readPlayerShapeRecord validates a signature (1, 1, boneCount), three scale
// values, boneCount (width, height) pairs and three trailing offset values.
func readPlayerShapeRecord(data []byte, count int) (playerShape, bool) {
	var shape playerShape
	if count <= 0 {
		return shape, false
	}
	start := len(data) - count*20 - 0xe4
	if start < 0 {
		start = 0
	}
	for off := start; off+count*20+0x24 <= len(data); off++ {
		if binary.LittleEndian.Uint32(data[off:]) != 1 ||
			binary.LittleEndian.Uint32(data[off+4:]) != 1 ||
			int(binary.LittleEndian.Uint32(data[off+8:])) != count {
			continue
		}
		valid := true
		for i := 0; i < 3; i++ {
			// The record stores offsets before the bone array and scales after it.
			shape.Offset[i] = float32At(data, off+0x0c+i*4)
			shape.Scale[i] = float32At(data, off+count*20+0x18+i*4)
			if math.IsNaN(float64(shape.Scale[i])) || shape.Scale[i] < 0.2 || shape.Scale[i] > 1.5 ||
				math.IsNaN(float64(shape.Offset[i])) || shape.Offset[i] < -2 || shape.Offset[i] > 2 {
				valid = false
			}
		}
		if !valid {
			continue
		}
		bones := make([][2]float32, count)
		for i := 0; i < count; i++ {
			a := float32At(data, off+0x18+i*20)
			b := float32At(data, off+0x18+i*20+4)
			if math.IsNaN(float64(a)) || a < 0.1 || a > 3.0 || math.IsNaN(float64(b)) || b < 0.1 || b > 3.0 {
				valid = false
				break
			}
			bones[i] = [2]float32{a, b}
		}
		if valid {
			shape.Bones = bones
			return shape, true
		}
	}
	return shape, false
}
