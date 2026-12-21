package main

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
)

func newEffectReader(data []byte, version uint32, splines map[string][]effectPoint) *effectReader {
	return &effectReader{data: data, version: version, splines: splines, full: true}
}

func (r *effectReader) fail(msg string) {
	if r.readErr == nil {
		r.readErr = fmt.Errorf("%s (0x%X)", msg, r.pos)
	}
}

func (r *effectReader) take(n int) []byte {
	if r.readErr != nil {
		return nil
	}
	if n < 0 || r.pos < 0 || r.pos+n > len(r.data) {
		r.fail("niekompletna sekcja EFF")
		return nil
	}
	b := r.data[r.pos : r.pos+n]
	r.pos += n
	return b
}

func (r *effectReader) u32() uint32 {
	b := r.take(4)
	if b == nil {
		return 0
	}
	return binary.LittleEndian.Uint32(b)
}

func (r *effectReader) f() float32 {
	return math.Float32frombits(r.u32())
}

func (r *effectReader) v3() [3]float32 {
	return [3]float32{r.f(), r.f(), r.f()}
}

func (r *effectReader) v4() [4]float32 {
	return [4]float32{r.f(), r.f(), r.f(), r.f()}
}

func (r *effectReader) tint() [4]float32 {
	raw := r.take(4)
	if len(raw) != 4 {
		return [4]float32{}
	}
	return [4]float32{
		float32(raw[0]) / 255,
		float32(raw[1]) / 255,
		float32(raw[2]) / 255,
		float32(raw[3]) / 255,
	}
}

func (r *effectReader) n(limit uint32) uint32 {
	v := r.u32()
	if r.readErr != nil {
		return 0
	}
	if v > limit {
		r.fail("liczba wpisów EFF poza zakresem")
		return 0
	}
	return v
}

func effectString(raw []byte) string {
	if i := bytes.IndexByte(raw, 0); i >= 0 {
		raw = raw[:i]
	}
	return strings.TrimSpace(strings.ToValidUTF8(string(raw), "\uFFFD"))
}

func (r *effectReader) str() string {
	n := r.n(512)
	if n == 0 || r.readErr != nil {
		return ""
	}
	raw := r.take(int(n))
	if raw == nil || len(raw) == 0 {
		return ""
	}
	if raw[len(raw)-1] != 0 {
		r.fail("nieprawidłowa nazwa w EFF")
		return ""
	}
	return effectString(raw)
}

func appendEffectKey(layer *effectLayer, name string, key effectKey) {
	if layer.Curves == nil {
		layer.Curves = map[string][]effectKey{}
	}
	layer.Curves[name] = append(layer.Curves[name], key)
}

// curve reads four vectors of `dim` floats and records the two endpoint keys.
func (r *effectReader) curve(layer *effectLayer, name string, dim int) {
	if !r.full {
		r.take(16 * dim)
		return
	}
	startValue := [4]float32{}
	startBias := [4]float32{}
	endValue := [4]float32{}
	endBias := [4]float32{}
	for i := 0; i < dim; i++ {
		startValue[i] = r.f()
	}
	for i := 0; i < dim; i++ {
		startBias[i] = r.f()
	}
	for i := 0; i < dim; i++ {
		endValue[i] = r.f()
	}
	for i := 0; i < dim; i++ {
		endBias[i] = r.f()
	}
	appendEffectKey(layer, name, effectKey{Time: 0, Value: startValue, Bias: startBias})
	appendEffectKey(layer, name, effectKey{Time: 1, Value: endValue, Bias: endBias})
}

func (r *effectReader) multi(layer *effectLayer, name string, dim int) {
	count := int(r.n(4096))
	for i := 0; i < count && r.readErr == nil; i++ {
		key := effectKey{Time: r.f(), Spread: r.f()}
		for j := 0; j < dim; j++ {
			key.Value[j] = r.f()
		}
		for j := 0; j < dim; j++ {
			key.Bias[j] = r.f()
		}
		appendEffectKey(layer, name, key)
	}
}

func (r *effectReader) base(layer *effectLayer) {
	layer.Flags = r.u32()
	layer.Sub = r.u32() != 0
	layer.Loop = r.u32() != 0
	layer.Start = r.f()
	layer.Lifetime = r.f()
	if r.u32() == 0x10000000 {
		// The motion-track name is a fixed 260-byte NUL-padded buffer.
		name := effectString(r.take(0x104))
		motion := &effectMotion{}
		motion.Loop = r.u32() != 0
		motion.Turn = r.u32() != 0
		motion.Offset = r.v3()
		motion.Rotation = r.v3()
		r.take(4)
		if r.full {
			motion.Points = r.splines[strings.ToLower(name)]
			layer.Track = motion
		}
	}
	if layer.Flags&(1<<26) != 0 {
		layer.Fade = r.f()
		r.take(0x108)
	}
	if layer.Flags&(1<<24) != 0 {
		r.take(4)
		layer.TextureLoop = r.u32() != 0
		count := int(r.n(4096))
		for i := 0; i < count && r.readErr == nil; i++ {
			t := effectTexture{Name: "", Time: r.f(), Bias: r.f()}
			t.Name = r.str()
			if r.full {
				layer.Textures = append(layer.Textures, t)
			}
		}
	}
	r.take(4)
	layer.Blend[0] = r.u32()
	layer.Blend[1] = r.u32()
	layer.Position = r.v3()
	layer.Rotation = r.v3()
	layer.Ground = r.u32() != 0
	layer.GroundY = r.f()
	if r.version > 17 {
		r.take(4)
	}
	if r.version > 100 {
		r.take(4)
	}
}

func (r *effectReader) trail(layer *effectLayer) {
	if !r.full {
		r.take(0x138)
	} else {
		t := &effectTrail{}
		t.Life = r.f()
		t.Length = r.f()
		t.Width = r.f()
		t.Texture = effectString(r.take(0x104))
		t.Gap = r.f()
		t.Splines = int32(r.u32())
		t.Edges = int32(r.u32())
		t.Blend[0] = r.u32()
		t.Blend[1] = r.u32()
		t.StartColor = r.tint()
		t.EndColor = r.tint()
		t.Offset = r.v3()
		layer.Trail = t
	}
	if r.version < 103 {
		if r.version > 101 {
			r.take(4)
		}
	} else {
		r.take(0x134)
	}
}

func (r *effectReader) particle(layer *effectLayer) {
	e := &effectEmitter{}
	e.Shape = r.u32()
	r.take(4)
	e.SubSystem = r.str()
	layer.Texture = r.str()
	e.Seed = r.u32()
	e.Maximum = r.u32()
	r.take(8)
	e.Force = r.v3()
	e.Origin = r.v3()
	e.Volume = r.v3()
	e.Gap = r.f()
	e.GapBias = r.f()
	r.take(8)
	e.Count = int32(r.u32())
	e.CountBias = int32(r.u32())
	e.Speed = r.f()
	e.SpeedBias = r.f()
	e.Age = r.f()
	e.AgeBias = r.f()
	e.Direction = r.v3()
	e.DirectionBias = r.v3()
	layer.Size[0] = r.f()
	layer.Size[1] = r.f()
	layer.Size[2] = 1
	layer.Tint = r.tint()
	layer.Spin = r.f()
	v1 := r.v4()
	v2 := r.v4()
	layer.UV = [4]float32{v1[0], v1[1], v2[2], v2[3]}
	r.take(8)
	if layer.Flags&(1<<1) != 0 {
		r.curve(layer, "color", 4)
	}
	if layer.Flags&(1<<2) != 0 {
		if !r.full {
			r.take(40)
		} else {
			r.curve(layer, "uv0", 2)
			r.curve(layer, "uv1", 2)
		}
	}
	if layer.Flags&(1<<3) != 0 {
		r.curve(layer, "rotation", 1)
	}
	if layer.Flags&(1<<4) != 0 {
		r.curve(layer, "size", 2)
	}
	if layer.Flags&(1<<6) != 0 {
		r.take(0x74)
	}
	if layer.Flags&(1<<25) != 0 {
		r.take(16)
	}
	if layer.Flags&(1<<7) != 0 {
		r.take(12)
	}
	if layer.Flags&(1<<8) != 0 {
		r.take(20)
	}
	if layer.Flags&(1<<9) != 0 {
		r.multi(layer, "color", 4)
	}
	if layer.Flags&(1<<10) != 0 {
		count := int(r.n(4096))
		for i := 0; i < count && r.readErr == nil; i++ {
			time := r.f()
			spread := r.f()
			var v0, b0, v1, b1 [4]float32
			for j := 0; j < 2; j++ {
				v0[j] = r.f()
			}
			for j := 0; j < 2; j++ {
				b0[j] = r.f()
			}
			for j := 0; j < 2; j++ {
				v1[j] = r.f()
			}
			for j := 0; j < 2; j++ {
				b1[j] = r.f()
			}
			if r.full {
				appendEffectKey(layer, "uv0", effectKey{Time: time, Spread: spread, Value: v0, Bias: b0})
				appendEffectKey(layer, "uv1", effectKey{Time: time, Spread: spread, Value: v1, Bias: b1})
			}
		}
	}
	if layer.Flags&(1<<12) != 0 {
		r.multi(layer, "size", 2)
	}
	switch e.Shape {
	case 0x10000:
		e.RadialSpeed = r.u32() != 0
		n := int(r.n(4096))
		if !r.full {
			r.take(4)
		} else {
			e.Positions = make([][3]float32, n)
			e.Directions = make([][3]float32, n)
			for i := 0; i < n; i++ {
				e.Positions[i] = r.v3()
			}
			for i := 0; i < n; i++ {
				e.Directions[i] = r.v3()
			}
		}
	case 0x20000, 0x30000:
		e.Radius = r.f()
		e.RadiusBias = r.f()
		if e.Shape == 0x20000 {
			e.Height = r.f()
		}
		e.RadialSpeed = r.u32() != 0
		if e.Shape == 0x20000 {
			e.DirectionTurn = r.f()
		}
	}
	if r.version > 5 && layer.Flags&(1<<14) != 0 {
		r.trail(layer)
	}
	if r.version > 6 && layer.Flags&(1<<23) != 0 {
		r.take(4)
		layer.Depth = true
	}
	if r.full {
		layer.Emitter = e
	}
}

func (r *effectReader) mesh(layer *effectLayer) {
	layer.Model = r.str()
	layer.Animation = r.str()
	layer.UVA = r.str()
	layer.Size = r.v3()
	layer.Tint = r.tint()
	layer.Turn = r.v3()
	layer.Depth = r.u32() != 0
	if layer.Flags&(1<<1) != 0 {
		r.curve(layer, "color", 4)
	}
	if layer.Flags&(1<<3) != 0 {
		r.curve(layer, "rotation", 3)
	}
	if layer.Flags&(1<<4) != 0 {
		r.curve(layer, "size", 3)
		r.take(4)
	}
	if layer.Flags&(1<<9) != 0 {
		r.multi(layer, "color", 4)
	}
	if layer.Flags&(1<<12) != 0 {
		r.multi(layer, "size", 3)
	}
	if layer.Flags&(1<<13) != 0 {
		r.multi(layer, "rotation", 3)
	}
	if r.version > 4 && layer.Flags&(1<<30) != 0 {
		r.take(8)
	}
	if r.version > 5 && layer.Flags&(1<<14) != 0 {
		r.trail(layer)
	}
}

func (r *effectReader) immediate(layer *effectLayer) {
	layer.Texture = r.str()
	if layer.Flags&(1<<1) != 0 {
		r.curve(layer, "color", 4)
	}
	if layer.Flags&(1<<4) != 0 {
		r.curve(layer, "size", 3)
		r.take(4)
	}
	if layer.Flags&(1<<9) != 0 {
		r.multi(layer, "color", 4)
	}
	if layer.Flags&(1<<12) != 0 {
		r.multi(layer, "size", 3)
	}
	if r.version > 4 && layer.Flags&(1<<30) != 0 {
		r.take(8)
	}
	switch layer.Kind {
	case 3:
		layer.Speed = r.f()
		layer.Size = r.v3()
		layer.Tint = r.tint()
		r.take(0x104)
	case 4:
		r.take(0x30)
	case 5:
		layer.Tint = r.tint()
		layer.Size = r.v3()
		l := &effectLightning{Amplitude: r.f(), Roughness: r.f(), Interval: r.f()}
		if r.full {
			layer.Lightning = l
		}
	case 6:
		r.take(8)
		layer.Size = r.v3()
		scale := r.f()
		for i := range layer.Size {
			layer.Size[i] *= scale
		}
		layer.GroundY = 0.02
		layer.Tint = [4]float32{1, 1, 1, 1}
		if r.version > 7 {
			layer.GroundY = r.f()
			layer.Tint = r.tint()
		}
		r.curve(layer, "rotation", 1)
		layer.Scroll = r.v3()
		layer.Speed = r.f()
		layer.ScrollLimit = r.f()
	case 9:
		l := &effectLineEmitter{}
		l.Age = r.f()
		l.Maximum = int32(r.u32())
		l.Count = int32(r.u32())
		l.Gap = r.f()
		l.Radius = r.f()
		l.Bias = r.f()
		l.TargetRadius = r.f()
		l.Width = r.f()
		l.Length = r.f()
		l.Velocity = r.f()
		hasShake := r.u32() != 0
		shake := r.f()
		if hasShake {
			l.Shake = shake
		}
		l.Move = r.u32() != 0
		l.Depth = r.u32() != 0
		l.Billboard = r.u32() != 0
		if r.full {
			layer.Line = l
		}
		if r.version == 3 {
			sphere := r.v3()
			if layer.Flags&0x30000 != 0 {
				l.Sphere = &sphere
			}
			r.take(0x38)
		} else {
			if layer.Flags&0x30000 != 0 {
				sphere := r.v3()
				l.Sphere = &sphere
			}
			if layer.Flags&(1<<3) != 0 {
				r.take(0x30)
			}
			if layer.Flags&(1<<13) != 0 {
				n := int(r.n(4096))
				r.take(n * 32)
			}
		}
	}
}

func (r *effectReader) readLayers() []effectLayer {
	layerCount := int(r.n(8192))
	var layers []effectLayer
	for i := 0; i < layerCount && r.readErr == nil; i++ {
		var layer effectLayer
		layer.Kind = r.u32()
		layer.Name = r.str()
		r.base(&layer)
		if layer.Kind < 3 {
			switch layer.Kind {
			case 1:
				r.particle(&layer)
			case 2:
				r.mesh(&layer)
			default:
				r.fail(fmt.Sprintf("nieznany typ warstwy EFF %d", layer.Kind))
			}
		} else if layer.Kind == 7 {
			layer.Texture = r.str()
			post := &effectPost{}
			post.FullScreen = r.u32() != 0
			post.Loops = int32(r.u32())
			post.Vertices = int32(r.u32())
			post.Radius = r.f()
			if r.full {
				layer.Post = post
			}
			if layer.Flags&(1<<1) != 0 {
				r.curve(&layer, "color", 4)
			}
			if layer.Flags&(1<<9) != 0 {
				r.take(0xc)
				r.multi(&layer, "color", 4)
			}
		} else if layer.Kind == 9 || (layer.Kind >= 3 && layer.Kind <= 6) {
			r.immediate(&layer)
		} else {
			r.fail(fmt.Sprintf("nieznany typ warstwy EFF %d", layer.Kind))
		}
		if r.readErr != nil {
			break
		}
		if r.full {
			for name := range layer.Curves {
				keys := layer.Curves[name]
				sort.SliceStable(keys, func(i, j int) bool { return keys[i].Time < keys[j].Time })
				layer.Curves[name] = keys
			}
			layers = append(layers, layer)
		}
	}
	// Four fixed 128-byte NUL-padded sound-name buffers follow the layers.
	for i := 0; i < 4; i++ {
		raw := r.take(0x80)
		if r.full && raw != nil {
			if s := effectString(raw); s != "" {
				r.sounds = append(r.sounds, s)
			}
		}
	}
	r.take(0x14)
	if r.version > 19 {
		r.take(4)
	}
	if r.version > 23 {
		r.take(4)
	}
	r.take(8)
	return layers
}

// indexEffectLibrary parses one EFF library and returns its individual effects
// as virtual assets. It never modifies the source library.
func indexEffectLibrary(source *asset) ([]*asset, error) {
	data, err := source.read()
	if err != nil {
		return nil, err
	}
	r := newEffectReader(data, 0, nil)
	if !strings.EqualFold(string(r.take(6)), "effect") {
		return nil, errors.New("nieprawidłowy nagłówek biblioteki EFF")
	}
	r.version = r.u32()
	if r.readErr != nil {
		return nil, r.readErr
	}
	if r.version < 2 || r.version > 104 {
		return nil, fmt.Errorf("nieobsługiwana wersja EFF: %d", r.version)
	}
	splineCount := int(r.n(10000))
	splines := map[string][]effectPoint{}
	for i := 0; i < splineCount && r.readErr == nil; i++ {
		name := strings.ToLower(r.str())
		r.take(12)
		n1 := int(r.n(10000))
		n2 := int(r.n(10000))
		r.take(32)
		if n1 < 4 || (n1-4)*n2 > 99999 {
			r.fail("nieprawidłowe wymiary ścieżki EFF")
			break
		}
		count := (n1-4)*n2 + 1
		need := n1*28 + count*32
		if len(r.data)-r.pos < need {
			r.fail("niekompletna sekcja EFF")
			break
		}
		r.take(n1 * 28)
		points := make([]effectPoint, count)
		for j := 0; j < count; j++ {
			points[j].Position = r.v3()
			points[j].Rotation = r.v4()
			points[j].Time = r.f()
		}
		splines[name] = points
	}
	r.splines = splines
	fxCount := int(r.n(40000))
	out := make([]*asset, 0)
	for i := 0; i < fxCount && r.readErr == nil; i++ {
		name := r.str()
		start := r.pos
		_ = r.readLayers()
		if r.readErr != nil {
			break
		}
		if name == "" {
			continue
		}
		effect := &effectLocation{version: r.version, splines: splines}
		out = append(out, &asset{
			Name: name, Path: source.Path + "#" + name, Group: "effects",
			Size: int64(r.pos - start), Source: source.Source, file: source.file,
			offset: source.offset + int64(start), effect: effect,
		})
	}
	if r.readErr != nil {
		return out, r.readErr
	}
	if r.pos != len(r.data) {
		return out, errors.New("dodatkowe dane po ostatniej bibliotece EFF")
	}
	sort.SliceStable(out, func(i, j int) bool {
		return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name)
	})
	return out, nil
}

// readEffectAsset decodes the layers and sound list for an effect entry.
func readEffectAsset(effect *asset) (*effectLibraryResult, error) {
	if effect.effect == nil {
		return nil, errors.New("wpis nie jest efektem EFF")
	}
	data, err := effect.read()
	if err != nil {
		return nil, err
	}
	r := newEffectReader(data, effect.effect.version, effect.effect.splines)
	layers := r.readLayers()
	if r.readErr != nil {
		return nil, r.readErr
	}
	if r.pos != len(data) {
		return nil, errors.New("niekompletne dane efektu EFF")
	}
	return &effectLibraryResult{layers: layers, sounds: r.sounds}, nil
}
