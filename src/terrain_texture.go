package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"math"
	"strings"
)

func readTerrainUV(data []byte) terrainUV {
	var uv terrainUV
	if len(data) >= 0x68 {
		uv[0] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x40:]))
		uv[1] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x44:]))
		uv[2] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x50:]))
		uv[3] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x54:]))
		det := uv[3]*uv[0] - uv[2]*uv[1]
		if math.Abs(float64(det)) > 0.0001 {
			uv[4] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x60:]))
			uv[5] = math.Float32frombits(binary.LittleEndian.Uint32(data[0x64:]))
			valid := true
			for i, v := range uv {
				limit := float32(4096)
				if i < 4 {
					limit = 64
				}
				if math.IsNaN(float64(v)) || v < -limit || v > limit {
					valid = false
				}
			}
			if valid {
				return uv
			}
		}
	}
	scale := float32(1)
	if len(data) >= 4 {
		scale = math.Float32frombits(binary.LittleEndian.Uint32(data[0:]))
		if scale < 0 {
			scale = -scale
		}
	}
	if scale < 1 || scale > 64 {
		scale = 1
	}
	return terrainUV{scale, 0, 0, scale, 0, 0}
}

// makeTerrainTexture builds a power-of-two mip chain (base capped at 64x64)
// from an sRGB byte sampler. Averaging happens in linear-light space.
func makeTerrainTexture(width, height int, sample func(x, y int) [3]byte) *terrainTexture {
	if width < 1 || height < 1 {
		return nil
	}
	outW, outH := width, height
	if outW > 64 {
		outW = 64
	}
	if outH > 64 {
		outH = 64
	}
	pixels := make([]terrainRGB, outW*outH)
	for y := 0; y < outH; y++ {
		for x := 0; x < outW; x++ {
			x0 := x * width / outW
			x1 := (x + 1) * width / outW
			y0 := y * height / outH
			y1 := (y + 1) * height / outH
			stepX := (x1 - x0 + 3) / 4
			if stepX < 1 {
				stepX = 1
			}
			stepY := (y1 - y0 + 3) / 4
			if stepY < 1 {
				stepY = 1
			}
			var r, g, b, n float32
			for sy := y0 + stepY/2; sy < y1; sy += stepY {
				for sx := x0 + stepX/2; sx < x1; sx += stepX {
					px := sample(sx, sy)
					r += srgbToLinear[px[0]]
					g += srgbToLinear[px[1]]
					b += srgbToLinear[px[2]]
					n++
				}
			}
			if n == 0 {
				px := sample(x0, y0)
				r, g, b, n = srgbToLinear[px[0]], srgbToLinear[px[1]], srgbToLinear[px[2]], 1
			}
			pixels[y*outW+x] = terrainRGB{r / n, g / n, b / n}
		}
	}
	tex := &terrainTexture{}
	tex.mips = append(tex.mips, terrainMip{width: outW, height: outH, rgb: pixels})
	prevW, prevH, prev := outW, outH, pixels
	for prevW >= 2 || prevH >= 2 {
		w, h := prevW/2, prevH/2
		if w < 2 {
			w = 1
		}
		if h < 2 {
			h = 1
		}
		next := make([]terrainRGB, w*h)
		for y := 0; y < h; y++ {
			y0 := prevH * y / h
			y1 := prevH * (y + 1) / h
			for x := 0; x < w; x++ {
				x0 := prevW * x / w
				x1 := prevW * (x + 1) / w
				var sum terrainRGB
				count := float32((x1 - x0) * (y1 - y0))
				for sy := y0; sy < y1; sy++ {
					for sx := x0; sx < x1; sx++ {
						p := prev[sy*prevW+sx]
						sum[0] += p[0]
						sum[1] += p[1]
						sum[2] += p[2]
					}
				}
				next[y*w+x] = terrainRGB{sum[0] / count, sum[1] / count, sum[2] / count}
			}
		}
		tex.mips = append(tex.mips, terrainMip{width: w, height: h, rgb: next})
		prevW, prevH, prev = w, h, next
	}
	return tex
}

func decodeTerrainTexture(data []byte) *terrainTexture {
	if len(data) > 0x7f && bytes.Equal(data[:4], []byte("DDS ")) {
		return decodeTerrainDDS(data)
	}
	cfg, _, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > 1<<24 {
		return nil
	}
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return nil
	}
	bounds := img.Bounds()
	return makeTerrainTexture(bounds.Dx(), bounds.Dy(), func(x, y int) [3]byte {
		r, g, b, _ := img.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
		return [3]byte{byte(r >> 8), byte(g >> 8), byte(b >> 8)}
	})
}

func decodeTerrainDDS(data []byte) *terrainTexture {
	if len(data) < 0x80 || !bytes.Equal(data[:4], []byte("DDS ")) || binary.LittleEndian.Uint32(data[4:]) != 124 {
		return nil
	}
	h := int(binary.LittleEndian.Uint32(data[0x0c:]))
	w := int(binary.LittleEndian.Uint32(data[0x10:]))
	if w == 0 || h == 0 || w > 16384 || h > 16384 || w*h > 16<<20 {
		return nil
	}
	if len(data) < 0x50 || binary.LittleEndian.Uint32(data[0x50:])&4 == 0 {
		return decodeTerrainDDSRGB(data, w, h)
	}
	if len(data) < 0x58 {
		return nil
	}
	fourCC := string(data[0x54:0x58])
	headerSize := 0x80
	if fourCC == "DX10" {
		if len(data) < 0x94 {
			return nil
		}
		switch binary.LittleEndian.Uint32(data[0x80:]) {
		case 71, 72:
			fourCC = "DXT1"
		case 74, 75:
			fourCC = "DXT3"
		case 77, 78:
			fourCC = "DXT5"
		default:
			return nil
		}
		headerSize = 0x94
	}
	blockBytes := 0
	switch fourCC {
	case "DXT1":
		blockBytes = 8
	case "DXT2", "DXT3", "DXT4", "DXT5":
		blockBytes = 16
	default:
		return nil
	}
	mipCount := int(binary.LittleEndian.Uint32(data[0x1c:]))
	if mipCount < 1 {
		mipCount = 1
	}
	cw, ch := w, h
	if len(data) < headerSize+((cw+3)/4)*((ch+3)/4)*blockBytes {
		return nil
	}
	offset := headerSize
	for level := 1; level < mipCount; level++ {
		if maxInt(cw, ch) <= 64 {
			break
		}
		curSize := ((cw + 3) / 4) * ((ch + 3) / 4) * blockBytes
		nw := cw / 2
		if nw < 1 {
			nw = 1
		}
		nh := ch / 2
		if nh < 1 {
			nh = 1
		}
		nextSize := ((nw + 3) / 4) * ((nh + 3) / 4) * blockBytes
		if len(data) < offset+curSize+nextSize {
			break
		}
		offset += curSize
		cw, ch = nw, nh
	}
	blocksWide := (cw + 3) / 4
	base := data
	isDXT1 := blockBytes == 8
	return makeTerrainTexture(cw, ch, func(x, y int) [3]byte {
		block := offset + ((y/4)*blocksWide+(x/4))*blockBytes
		c0off, c1off, bitsOff := block, block+2, block+4
		if !isDXT1 {
			c0off, c1off, bitsOff = block+8, block+10, block+12
		}
		if bitsOff+4 > len(base) {
			return [3]byte{}
		}
		c0 := binary.LittleEndian.Uint16(base[c0off:])
		c1 := binary.LittleEndian.Uint16(base[c1off:])
		bits := binary.LittleEndian.Uint32(base[bitsOff:])
		idx := (bits >> (2 * ((y%4)*4 + (x % 4)))) & 3
		col0 := rgb565(c0)
		col1 := rgb565(c1)
		var out [3]byte
		switch {
		case idx == 0:
			out = col0
		case idx == 1:
			out = col1
		case isDXT1 && c0 <= c1 && idx == 3:
			out = [3]byte{}
		case isDXT1 && c0 <= c1:
			for i := 0; i < 3; i++ {
				out[i] = byte((int(col0[i]) + int(col1[i]) + 1) / 2)
			}
		case idx == 2:
			for i := 0; i < 3; i++ {
				out[i] = byte((2*int(col0[i]) + int(col1[i]) + 1) / 3)
			}
		default:
			for i := 0; i < 3; i++ {
				out[i] = byte((int(col0[i]) + 2*int(col1[i]) + 1) / 3)
			}
		}
		return out
	})
}

func rgb565(v uint16) [3]byte {
	r := (v >> 11) & 0x1f
	g := (v >> 5) & 0x3f
	b := v & 0x1f
	return [3]byte{byte((int(r)*255 + 15) / 31), byte((int(g)*255 + 31) / 63), byte((int(b)*255 + 15) / 31)}
}

func decodeTerrainDDSRGB(data []byte, w, h int) *terrainTexture {
	if len(data) < 0x58 {
		return nil
	}
	bits := binary.LittleEndian.Uint32(data[0x58:])
	if bits != 16 && bits != 24 && bits != 32 {
		return nil
	}
	bpp := int(bits / 8)
	pitch := bpp * w
	if binary.LittleEndian.Uint32(data[8:])&8 != 0 {
		pitch = int(binary.LittleEndian.Uint32(data[0x14:]))
	}
	remaining := len(data) - 0x80
	if pitch < bpp*w || remaining < pitch*h {
		return nil
	}
	var masks, shifts, maxVals [3]uint32
	for i := 0; i < 3; i++ {
		masks[i] = binary.LittleEndian.Uint32(data[0x5c+i*4:])
		shifts[i] = trailingZeros32(masks[i])
		maxVals[i] = masks[i] >> shifts[i]
	}
	return makeTerrainTexture(w, h, func(x, y int) [3]byte {
		off := 0x80 + y*pitch + x*bpp
		var pixel uint32
		switch bpp {
		case 1:
			pixel = uint32(data[off])
		case 2:
			pixel = uint32(binary.LittleEndian.Uint16(data[off:]))
		case 3:
			pixel = uint32(data[off]) | uint32(data[off+1])<<8 | uint32(data[off+2])<<16
		case 4:
			pixel = binary.LittleEndian.Uint32(data[off:])
		}
		var out [3]byte
		for i := 0; i < 3; i++ {
			if masks[i] != 0 && maxVals[i] != 0 {
				out[i] = byte(((pixel & masks[i]) >> shifts[i]) * 255 / maxVals[i])
			}
		}
		return out
	})
}

func trailingZeros32(v uint32) uint32 {
	if v == 0 {
		return 32
	}
	var n uint32
	for v&1 == 0 {
		n++
		v >>= 1
	}
	return n
}

func wrapMod(a, m int) int {
	r := a % m
	if r < 0 {
		r += m
	}
	return r
}

// terrainMip.sample performs bilinear filtering with wrap-around. u and v are
// tile-space coordinates in [0,1].
func (m terrainMip) sample(u, v float32) terrainRGB {
	if len(m.rgb) == 0 || m.width <= 0 || m.height <= 0 {
		return terrainRGB{}
	}
	px := (u-float32(math.Floor(float64(u))))*float32(m.width) - 0.5
	py := (v-float32(math.Floor(float64(v))))*float32(m.height) - 0.5
	x0 := int(math.Floor(float64(px)))
	y0 := int(math.Floor(float64(py)))
	fx := px - float32(x0)
	fy := py - float32(y0)
	x1 := wrapMod(x0+1, m.width)
	y1 := wrapMod(y0+1, m.height)
	x0 = wrapMod(x0, m.width)
	y0 = wrapMod(y0, m.height)
	at := func(x, y int) terrainRGB { return m.rgb[y*m.width+x] }
	c00, c10, c01, c11 := at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y1)
	var out terrainRGB
	for i := 0; i < 3; i++ {
		top := c00[i] + (c10[i]-c00[i])*fx
		bottom := c01[i] + (c11[i]-c01[i])*fx
		out[i] = top + (bottom-top)*fy
	}
	return out
}

// approximateTerrainColor is the fallback palette when a terrain texture is
// missing or failed to decode.
func approximateTerrainColor(name string) [3]byte {
	l := strings.ToLower(name)
	switch {
	case strings.Contains(l, "grass"), strings.Contains(l, "beach"):
		return [3]byte{0xc2, 0xaa, 0x7b}
	case strings.Contains(l, "sand"):
		return [3]byte{0x96, 0x80, 0x63}
	case strings.Contains(l, "snow"), strings.Contains(l, "ice"):
		return [3]byte{0xcf, 0xdc, 0xe3}
	case strings.Contains(l, "rock"), strings.Contains(l, "stone"):
		return [3]byte{0x83, 0x7e, 0x75}
	case strings.Contains(l, "coral"):
		return [3]byte{0x85, 0x81, 0x6f}
	default:
		return [3]byte{0x84, 0x97, 0x4f}
	}
}

// paintFor selects a mip level matching the tile-space footprint.
func paintFor(name string, mask []byte, tex *terrainTexture, tileSize int, uv terrainUV) terrainPaint {
	if tex == nil || len(tex.mips) == 0 {
		c := approximateTerrainColor(name)
		return terrainPaint{
			terrainMip: terrainMip{width: 1, height: 1, rgb: []terrainRGB{{srgbToLinear[c[0]], srgbToLinear[c[1]], srgbToLinear[c[2]]}}},
			mask:       mask,
			uv:         uv,
		}
	}
	m0 := tex.mips[0]
	fx := math.Hypot(float64(m0.width)*float64(uv[0]), float64(m0.height)*float64(uv[1]))
	fy := math.Hypot(float64(m0.width)*float64(uv[2]), float64(m0.height)*float64(uv[3]))
	lod := math.Max(fx, fy) / float64(tileSize)
	if lod < 1 {
		lod = 1
	}
	level := int(math.Log2(lod))
	if level < 0 {
		level = 0
	}
	if level >= len(tex.mips) {
		level = len(tex.mips) - 1
	}
	return terrainPaint{terrainMip: tex.mips[level], mask: mask, uv: uv}
}

// sample applies the sector/layer UV transform before sampling the selected
// mip level.
func (p terrainPaint) sample(u, v float32) terrainRGB {
	tu := p.uv[0]*u + p.uv[2]*v + p.uv[4]
	tv := p.uv[1]*u + p.uv[3]*v + p.uv[5]
	return p.terrainMip.sample(tu, tv)
}

// maskAt bilinearly samples a tiles×tiles GWP layer mask with edge clamping.
func maskAt(u, v float32, mask []byte, size int) float32 {
	if len(mask) == 0 || size <= 0 || len(mask) < size*size {
		return 0
	}
	px := u*float32(size) - 0.5
	py := v*float32(size) - 0.5
	x0 := int(math.Floor(float64(px)))
	y0 := int(math.Floor(float64(py)))
	fx := px - float32(x0)
	fy := py - float32(y0)
	x1, y1 := x0+1, y0+1
	if x0 < 0 {
		x0 = 0
	}
	if y0 < 0 {
		y0 = 0
	}
	if x1 >= size {
		x1 = size - 1
	}
	if y1 >= size {
		y1 = size - 1
	}
	a := float32(mask[y0*size+x0])*(1-fx) + float32(mask[y0*size+x1])*fx
	b := float32(mask[y1*size+x0])*(1-fx) + float32(mask[y1*size+x1])*fx
	return (a*(1-fy) + b*fy) / 255
}

// bakeTerrainTile renders one overview texture tile: the base material is
// sampled in linear light, then the five layer masks blend their materials in.
func bakeTerrainTile(dst []byte, tileSize int, sector *terrainSector, tiles int, resolve func(string) *terrainTexture) []byte {
	base := paintFor(sector.texture, nil, resolve(sector.texture), tileSize, sector.transform)
	var overlays []terrainPaint
	for i := range sector.layers {
		l := &sector.layers[i]
		if l.name == "" {
			continue
		}
		tex := resolve(l.name)
		if tex == nil {
			continue
		}
		overlays = append(overlays, paintFor(l.name, l.mask, tex, tileSize, l.uv))
	}
	for y := 0; y < tileSize; y++ {
		v := (float32(y) + 0.5) / float32(tileSize)
		for x := 0; x < tileSize; x++ {
			u := (float32(x) + 0.5) / float32(tileSize)
			color := base.sample(u, v)
			for i := range overlays {
				alpha := maskAt(u, v, overlays[i].mask, tiles)
				if alpha <= 0 {
					continue
				}
				c := overlays[i].sample(u, v)
				for ch := 0; ch < 3; ch++ {
					color[ch] += (c[ch] - color[ch]) * alpha
				}
			}
			for ch := 0; ch < 3; ch++ {
				// The original conversion stays in float32 and truncates after
				// adding 0.5; using float64 math.Round differs at half steps.
				val := color[ch]
				if val < 0 {
					val = 0
				} else if val > 1 {
					val = 1
				}
				idx := int(val*4095 + 0.5)
				if idx < 0 || idx > 4095 {
					idx = 0
				}
				dst = append(dst, linearToSRGB[idx])
			}
		}
	}
	return dst
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}

var errTerrainTexture = errors.New("nie udało się zdekodować tekstury terenu")
