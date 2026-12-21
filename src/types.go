package main

import (
	"math"
	"regexp"
	"sync"
	"time"
)

const (
	appVersion     = "0.34"
	appTitle       = "DBO Viewer 3D V" + appVersion
	defaultRoot    = "C:\\"
	preferenceDir  = "DBO Viewer 3D"
	preferenceFile = "settings.json"
)

// ---------------------------------------------------------------------------
// Catalog / archive model (JSON contract used by web/app.js)
// ---------------------------------------------------------------------------

type asset struct {
	ID     int    `json:"id"`
	Name   string `json:"name"`
	Path   string `json:"path"`
	Group  string `json:"group"`
	Size   int64  `json:"size"`
	Source string `json:"source"`

	file   string
	offset int64
	effect *effectLocation
}

type playerShape struct {
	Scale  [3]float32   `json:"scale"`
	Offset [3]float32   `json:"offset"`
	Bones  [][2]float32 `json:"bones"`
}

type fieldAsset struct {
	number int
	asset  *asset
}

type catalog struct {
	Root         string                 `json:"root"`
	Entries      []*asset               `json:"entries"`
	Data         []*asset               `json:"data,omitempty"`
	Warnings     []string               `json:"warnings,omitempty"`
	Packs        int                    `json:"packs"`
	PlayerShapes map[string]playerShape `json:"playerShapes,omitempty"`

	Fields          map[string][]*asset `json:"-"`
	fieldProperties map[string]map[int]int
	textures        map[string][]*asset
	all             []*asset
}

type preferences struct {
	Root     string `json:"root"`
	Language string `json:"language,omitempty"`
}

type diagnostics struct {
	mu      sync.Mutex
	started time.Time
	entries []string
	dropped int
}

// ---------------------------------------------------------------------------
// EFF effect model. Field names and JSON tags mirror the embedded frontend.
// ---------------------------------------------------------------------------

type effectKey struct {
	Time   float32    `json:"time"`
	Spread float32    `json:"spread,omitempty"`
	Value  [4]float32 `json:"value"`
	Bias   [4]float32 `json:"bias"`
}

type effectEmitter struct {
	Seed          uint32       `json:"seed"`
	Maximum       uint32       `json:"maximum"`
	Force         [3]float32   `json:"force"`
	Origin        [3]float32   `json:"origin"`
	Volume        [3]float32   `json:"volume"`
	Gap           float32      `json:"gap"`
	GapBias       float32      `json:"gapBias"`
	Count         int32        `json:"count"`
	CountBias     int32        `json:"countBias"`
	Speed         float32      `json:"speed"`
	SpeedBias     float32      `json:"speedBias"`
	Age           float32      `json:"age"`
	AgeBias       float32      `json:"ageBias"`
	Direction     [3]float32   `json:"direction"`
	DirectionBias [3]float32   `json:"directionBias"`
	Shape         uint32       `json:"shape,omitempty"`
	Radius        float32      `json:"radius,omitempty"`
	RadiusBias    float32      `json:"radiusBias,omitempty"`
	Height        float32      `json:"height,omitempty"`
	RadialSpeed   bool         `json:"radialSpeed,omitempty"`
	DirectionTurn float32      `json:"directionTurn,omitempty"`
	Positions     [][3]float32 `json:"positions,omitempty"`
	Directions    [][3]float32 `json:"directions,omitempty"`
	SubSystem     string       `json:"subSystem,omitempty"`
}

type effectTexture struct {
	Name string  `json:"name"`
	Time float32 `json:"time"`
	Bias float32 `json:"bias"`
}

type effectMotion struct {
	Offset   [3]float32    `json:"offset"`
	Rotation [3]float32    `json:"rotation"`
	Loop     bool          `json:"loop"`
	Turn     bool          `json:"turn"`
	Points   []effectPoint `json:"points"`
}

type effectPoint struct {
	Position [3]float32 `json:"position"`
	Rotation [4]float32 `json:"rotation"`
	Time     float32    `json:"time"`
}

type effectLightning struct {
	Amplitude float32 `json:"amplitude"`
	Roughness float32 `json:"roughness"`
	Interval  float32 `json:"interval"`
}

type effectLineEmitter struct {
	Age          float32     `json:"age"`
	Maximum      int32       `json:"maximum"`
	Count        int32       `json:"count"`
	Gap          float32     `json:"gap"`
	Radius       float32     `json:"radius"`
	Bias         float32     `json:"bias"`
	TargetRadius float32     `json:"targetRadius"`
	Width        float32     `json:"width"`
	Length       float32     `json:"length"`
	Velocity     float32     `json:"velocity"`
	Shake        float32     `json:"shake"`
	Move         bool        `json:"move"`
	Depth        bool        `json:"depth"`
	Billboard    bool        `json:"billboard"`
	Sphere       *[3]float32 `json:"sphere,omitempty"`
}

type effectPost struct {
	FullScreen bool    `json:"fullScreen"`
	Loops      int32   `json:"loops"`
	Vertices   int32   `json:"vertices"`
	Radius     float32 `json:"radius"`
}

type effectTrail struct {
	Life       float32    `json:"life"`
	Length     float32    `json:"length"`
	Width      float32    `json:"width"`
	Texture    string     `json:"texture"`
	Gap        float32    `json:"gap"`
	Splines    int32      `json:"splines"`
	Edges      int32      `json:"edges"`
	Blend      [2]uint32  `json:"blend"`
	StartColor [4]float32 `json:"startColor"`
	EndColor   [4]float32 `json:"endColor"`
	Offset     [3]float32 `json:"offset"`
}

type effectLayer struct {
	Kind        uint32                 `json:"kind"`
	Name        string                 `json:"name"`
	Flags       uint32                 `json:"flags"`
	Sub         bool                   `json:"sub,omitempty"`
	Loop        bool                   `json:"loop"`
	Start       float32                `json:"start"`
	Lifetime    float32                `json:"lifetime"`
	Position    [3]float32             `json:"position"`
	Rotation    [3]float32             `json:"rotation"`
	Blend       [2]uint32              `json:"blend"`
	Ground      bool                   `json:"ground,omitempty"`
	GroundY     float32                `json:"groundY,omitempty"`
	Fade        float32                `json:"fade,omitempty"`
	Track       *effectMotion          `json:"track,omitempty"`
	Texture     string                 `json:"texture,omitempty"`
	Textures    []effectTexture        `json:"textures,omitempty"`
	TextureLoop bool                   `json:"textureLoop,omitempty"`
	Model       string                 `json:"model,omitempty"`
	Animation   string                 `json:"animation,omitempty"`
	UVA         string                 `json:"uva,omitempty"`
	Emitter     *effectEmitter         `json:"emitter,omitempty"`
	Line        *effectLineEmitter     `json:"line,omitempty"`
	Post        *effectPost            `json:"post,omitempty"`
	Lightning   *effectLightning       `json:"lightning,omitempty"`
	Trail       *effectTrail           `json:"trail,omitempty"`
	Size        [3]float32             `json:"size"`
	Tint        [4]float32             `json:"tint"`
	Turn        [3]float32             `json:"turn"`
	UV          [4]float32             `json:"uv"`
	Spin        float32                `json:"spin,omitempty"`
	Depth       bool                   `json:"depth,omitempty"`
	Speed       float32                `json:"speed,omitempty"`
	Scroll      [3]float32             `json:"scroll"`
	ScrollLimit float32                `json:"scrollLimit,omitempty"`
	Curves      map[string][]effectKey `json:"curves,omitempty"`
}

type effectLocation struct {
	version uint32
	splines map[string][]effectPoint
}

type effectLibraryResult struct {
	layers []effectLayer
	sounds []string
}

// effectReader is the cursor used while decoding EFF streams.
type effectReader struct {
	data    []byte
	pos     int
	version uint32
	splines map[string][]effectPoint
	full    bool
	sounds  []string
	readErr error
}

// ---------------------------------------------------------------------------
// Terrain overview / texture model
// ---------------------------------------------------------------------------

type terrainConfig struct {
	legacy       bool
	tileSize     uint32
	tiles        uint32
	sectorSize   uint32
	fieldSize    uint32
	fieldsAcross uint32
	halfSize     uint32
}

type terrainUV [6]float32

type terrainLayer struct {
	name string
	mask []byte
	uv   terrainUV
}

type terrainSector struct {
	texture   string
	transform terrainUV
	layers    [5]terrainLayer
	heights   []float32
	colors    []byte
	objects   int
	x, z      float32
	legacy    bool
	next      int
}

type terrainRGB [3]float32

type terrainMip struct {
	width  int
	height int
	rgb    []terrainRGB
}

type terrainPaint struct {
	terrainMip
	mask []byte
	uv   terrainUV
}

type terrainTexture struct {
	mips []terrainMip
}

// ---------------------------------------------------------------------------
// Windows folder picker structure and static extraction profiles
// ---------------------------------------------------------------------------

type browseInfo struct {
	owner       uintptr
	root        uintptr
	displayName *uint16
	title       *uint16
	flags       uint32
	callback    uintptr
	param       uintptr
	icon        int32
}

type shapeProfile struct {
	prefix string
	file   string
	key    string
	count  int
}

var shapeProfiles = []shapeProfile{
	{prefix: "A_HFI_M_CH", file: "A_HCH_H_M.dff", key: "a_hch_h_m", count: 50},
	{prefix: "A_HFI_F_CH", file: "A_HCH_H_F.dff", key: "a_hch_h_f", count: 52},
	{prefix: "A_NFI_CH", file: "A_NCH_N_O_S1.dff", key: "a_nch_n_o_s1", count: 54},
	{prefix: "A_MMI_F_CH", file: "A_MCH_M_F.dff", key: "a_mch_m_f", count: 57},
	{prefix: "A_MMI_M_CH", file: "A_MAJ_M_M.dff", key: "a_mch_m_m", count: 50},
}

// Package-level regular expressions used for catalog classification.
var (
	fieldRegex     = regexp.MustCompile(`^wfif[0-9]+(?:\.dat)?$`)
	fieldPropRegex = regexp.MustCompile(`^wfpf([0-9]+)(?:\.dat)?$`)
	spawnRegex     = regexp.MustCompile(`^(?:spawn_(?:npc|mob)_|[0-9]+_(?:npc|mob)_spawn_data)`)
	questRegex     = regexp.MustCompile(`^a_qst_([0-9]{3})(?:[_.-]|$)`)
	characterRegex = regexp.MustCompile(`(?i)[a-z0-9_]+\.dff\x00\.\\character\\`)
)

var (
	srgbToLinear [256]float32
	linearToSRGB [4096]byte
)

func init() {
	for i := range srgbToLinear {
		v := float64(i) / 255.0
		if v > 0.04045 {
			srgbToLinear[i] = float32(math.Pow((v+0.055)/1.055, 2.4))
		} else {
			srgbToLinear[i] = float32(v / 12.92)
		}
	}
	for i := range linearToSRGB {
		v := float64(i) / 4095.0
		if v > 0.0031308 {
			v = math.Pow(v, 1.0/2.4)*1.055 - 0.055
		} else {
			v *= 12.92
		}
		linearToSRGB[i] = byte(math.Round(v * 255.0))
	}
}
