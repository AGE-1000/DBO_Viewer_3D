/*
 * types.h - C-compatible layout mirror for DBO Viewer 3D V0.34 (amd64).
 *
 * The viewer is implemented in Go using go-webview2.  This header mirrors the
 * Go data structures and constants used by the HTTP JSON API and the file
 * parsers so that C/C++ code can inspect records and field offsets without
 * translating the Go source.
 *
 * Conventions:
 *   - dbo_string is the Go string header {data pointer, length}; it is NOT
 *     NUL-terminated as a rule.
 *   - dbo_slice is the Go slice header {data pointer, len, cap}.
 *   - Go maps are represented as an opaque pointer.
 *   - Go int / uintptr are 64-bit on the amd64 target and mapped to int64_t /
 *     uint64_t here.
 *   - All multi-byte integers and floats in the files parsed by the viewer are
 *     little-endian.
 *   - Fields with JSON tags are part of the HTTP API contract used by the
 *     embedded web frontend.  Internal fields (asset.file, asset.offset,
 *     effectLocation, ...) are intentionally unexported in Go.
 */
#ifndef DBO_VIEWER_3D_TYPES_H
#define DBO_VIEWER_3D_TYPES_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DBO_VERSION_STRING "0.34"
#define DBO_TITLE_STRING   "DBO Viewer 3D V0.34"
#define DBO_WEBVIEW_PROFILE_DIR "WebView2"

/* ------------------------------------------------------------------------- */
/* Go runtime ABI helpers                                                    */
/* ------------------------------------------------------------------------- */

typedef struct dbo_string {
    const char *ptr;      /* offset 0  */
    int64_t     len;      /* offset 8  */
} dbo_string;             /* size 16   */

typedef struct dbo_slice {
    void   *ptr;          /* offset 0  */
    int64_t len;          /* offset 8  */
    int64_t cap;          /* offset 16 */
} dbo_slice;              /* size 24   */

/* ------------------------------------------------------------------------- */
/* Catalog objects (JSON returned by POST /api/scan and GET /api/preferences) */
/* ------------------------------------------------------------------------- */

typedef struct dbo_asset {
    int64_t    id;            /* +0x00  json:"id"      assigned after sorting */
    dbo_string name;          /* +0x08  json:"name"    basename / effect name  */
    dbo_string path;          /* +0x18  json:"path"    virtual path            */
    dbo_string group;         /* +0x28  json:"group"   classification         */
    int64_t    size;          /* +0x38  json:"size"                            */
    dbo_string source;        /* +0x40  json:"source"  "plik" or "<base>.pak" */
    dbo_string file;          /* +0x50  internal: backing file on disk         */
    int64_t    offset;        /* +0x60  internal: byte offset inside file      */
    void      *effect;        /* +0x68  internal: *dbo_effect_location or NULL */
} dbo_asset;                  /* size 112 */

typedef struct dbo_field_asset {
    int64_t   number;         /* +0  field number parsed from wfif<N>[.dat] */
    dbo_asset *asset;         /* +8                                           */
} dbo_field_asset;            /* size 16 */

typedef struct dbo_preferences {
    dbo_string root;          /* +0x00 json:"root"     last scanned folder   */
    dbo_string language;      /* +0x10 json:"language,omitempty" ("pl"/"en") */
} dbo_preferences;            /* size 32 */

typedef struct dbo_player_shape {
    float    scale[3];        /* +0x00  each validated to [0.2, 1.5]        */
    float    offset[3];       /* +0x0c  each validated to [-2, 2]           */
    dbo_slice bones;          /* +0x18  [] [2]float32, each in [0.1, 3.0]   */
} dbo_player_shape;           /* size 48 */

/* ------------------------------------------------------------------------- */
/* EFF effects (JSON returned by GET /api/asset/{id} for effect entries)      */
/* ------------------------------------------------------------------------- */

/* effectKey.flags values in serialized records are represented below. */
typedef struct dbo_effect_key {
    float time;               /* +0x00 */
    float spread;             /* +0x04 */
    float value[4];           /* +0x08 */
    float bias[4];            /* +0x18 */
} dbo_effect_key;             /* size 40 */

typedef struct dbo_effect_point {
    float position[3];        /* +0x00 */
    float rotation[4];        /* +0x0c */
    float time;               /* +0x1c */
} dbo_effect_point;           /* size 32 */

typedef struct dbo_effect_texture {
    dbo_string name;          /* +0x00 */
    float      time;          /* +0x10 */
    float      bias;          /* +0x14 */
} dbo_effect_texture;         /* size 24 */

typedef struct dbo_effect_motion {
    float    offset[3];       /* +0x00 */
    float    rotation[3];     /* +0x0c */
    uint8_t  loop;            /* +0x18 */
    uint8_t  turn;            /* +0x19 */
    /* 6 bytes padding */
    dbo_slice points;         /* +0x20 []dbo_effect_point (from spline table) */
} dbo_effect_motion;          /* size 56 */

typedef struct dbo_effect_emitter {
    uint32_t seed;            /* +0x00 */
    uint32_t maximum;         /* +0x04 */
    float    force[3];        /* +0x08 */
    float    origin[3];       /* +0x14 */
    float    volume[3];       /* +0x20 */
    float    gap;             /* +0x2c */
    float    gap_bias;        /* +0x30 */
    int32_t  count;           /* +0x34 */
    int32_t  count_bias;      /* +0x38 */
    float    speed;           /* +0x3c */
    float    speed_bias;      /* +0x40 */
    float    age;             /* +0x44 */
    float    age_bias;        /* +0x48 */
    float    direction[3];    /* +0x4c */
    float    direction_bias[3]; /* +0x58 */
    uint32_t shape;           /* +0x64 (0x10000/0x20000/0x30000 special) */
    float    radius;          /* +0x68 */
    float    radius_bias;     /* +0x6c */
    float    height;          /* +0x70 */
    uint8_t  radial_speed;    /* +0x74 */
    /* 3 bytes padding */
    float    direction_turn;  /* +0x78 */
    /* 4 bytes padding */
    dbo_slice positions;      /* +0x80 [][3]float32 */
    dbo_slice directions;     /* +0x98 [][3]float32 */
    dbo_string sub_system;    /* +0xb0 */
} dbo_effect_emitter;         /* size 192 */

typedef struct dbo_effect_line_emitter {
    float    age;             /* +0x00 */
    int32_t  maximum;         /* +0x04 */
    int32_t  count;           /* +0x08 */
    float    gap;             /* +0x0c */
    float    radius;          /* +0x10 */
    float    bias;            /* +0x14 */
    float    target_radius;   /* +0x18 */
    float    width;           /* +0x1c */
    float    length;          /* +0x20 */
    float    velocity;        /* +0x24 */
    float    shake;           /* +0x28 */
    uint8_t  move;            /* +0x2c */
    uint8_t  depth;           /* +0x2d */
    uint8_t  billboard;       /* +0x2e */
    uint8_t  field_0x2f;      /* +0x2f (decoded, not exposed in JSON) */
    float   *sphere;          /* +0x30 optional [3]float32 */
} dbo_effect_line_emitter;    /* size 56 */

typedef struct dbo_effect_post {
    uint8_t full_screen;      /* +0x00 */
    /* 3 bytes padding */
    int32_t loops;            /* +0x04 */
    int32_t vertices;         /* +0x08 */
    float   radius;           /* +0x0c */
} dbo_effect_post;            /* size 16 */

typedef struct dbo_effect_lightning {
    float amplitude;          /* +0x00 */
    float roughness;          /* +0x04 */
    float interval;           /* +0x08 */
} dbo_effect_lightning;       /* size 12 */

typedef struct dbo_effect_trail {
    float      life;          /* +0x00 */
    float      length;        /* +0x04 */
    float      width;         /* +0x08 */
    /* 4 bytes padding (Go string alignment) */
    dbo_string texture;       /* +0x10 */
    float      gap;           /* +0x20 */
    int32_t    splines;       /* +0x24 */
    int32_t    edges;         /* +0x28 */
    uint32_t   blend[2];      /* +0x2c */
    float      start_color[4];/* +0x34 */
    float      end_color[4];  /* +0x44 */
    float      offset[3];     /* +0x54 */
} dbo_effect_trail;           /* size 96 */

typedef struct dbo_effect_layer {
    uint32_t          kind;        /* +0x000 */
    /* 4 bytes padding */
    dbo_string        name;        /* +0x008 */
    uint32_t          flags;       /* +0x018 */
    uint8_t           sub;         /* +0x01c */
    uint8_t           loop;        /* +0x01d */
    /* 2 bytes padding */
    float             start;       /* +0x020 */
    float             lifetime;    /* +0x024 */
    float             position[3]; /* +0x028 */
    float             rotation[3]; /* +0x034 */
    uint32_t          blend[2];    /* +0x040 */
    uint8_t           ground;      /* +0x048 */
    /* 3 bytes padding */
    float             ground_y;    /* +0x04c */
    float             fade;        /* +0x050 */
    /* 4 bytes padding */
    dbo_effect_motion *track;      /* +0x058 */
    dbo_string        texture;     /* +0x060 */
    dbo_slice         textures;    /* +0x070 []dbo_effect_texture */
    uint8_t           texture_loop;/* +0x088 */
    /* 7 bytes padding */
    dbo_string        model;       /* +0x090 */
    dbo_string        animation;   /* +0x0a0 */
    dbo_string        uva;         /* +0x0b0 */
    void             *emitter;    /* +0x0c0 *dbo_effect_emitter */
    void             *line;       /* +0x0c8 *dbo_effect_line_emitter */
    void             *post;       /* +0x0d0 *dbo_effect_post */
    void             *lightning;  /* +0x0d8 *dbo_effect_lightning */
    void             *trail;      /* +0x0e0 *dbo_effect_trail */
    float             size[3];     /* +0x0e8 */
    float             tint[4];     /* +0x0f4 */
    float             turn[3];     /* +0x104 */
    float             uv[4];       /* +0x110 */
    float             spin;        /* +0x120 */
    uint8_t           depth;       /* +0x124 */
    /* 3 bytes padding */
    float             speed;       /* +0x128 */
    float             scroll[3];   /* +0x12c */
    float             scroll_limit;/* +0x138 */
    /* 4 bytes padding */
    void             *curves;      /* +0x140 map[string][]dbo_effect_key */
} dbo_effect_layer;                /* size 328 */

typedef struct dbo_effect_location {
    uint32_t version;         /* +0x00 */
    /* 4 bytes padding */
    void    *splines;         /* +0x08 map[string][]dbo_effect_point */
} dbo_effect_location;        /* size 16 */

/* ------------------------------------------------------------------------- */
/* Terrain structures (logical layout used by the viewer) */
/* ------------------------------------------------------------------------- */

typedef struct dbo_terrain_dimensions {
    uint8_t  legacy;          /* version "1.1" instead of "1.4" */
    uint32_t tile_size;       /* GWP +0x0e: 1..256 */
    uint32_t tiles;           /* GWP +0x12: 2..128 */
    uint32_t sector_size;     /* GWP +0x1a: tile_size * tiles */
    uint32_t field_size;      /* GWP +0x2e: sector_size * 2 */
    uint32_t fields_across;   /* GWP +0x32: 1..512 */
    uint32_t half_size;       /* GWP +0x3e: field_size * fields_across / 2 */
} dbo_terrain_dimensions;

typedef struct dbo_terrain_rgb {
    float r, g, b;            /* linear light in mip data; sRGB bytes on disk */
} dbo_terrain_rgb;            /* size 12 */

typedef struct dbo_terrain_mip {
    int64_t       width;      /* Go int (amd64) */
    int64_t       height;
    dbo_terrain_rgb *rgb;     /* dbo_slice data for []terrainRGB */
    int64_t       length;
    int64_t       capacity;
} dbo_terrain_mip;            /* size 40 */

typedef struct dbo_terrain_texture {
    dbo_slice mips;           /* []dbo_terrain_mip */
} dbo_terrain_texture;        /* size 24 */

/* ------------------------------------------------------------------------- */
/* Win32 folder picker (BROWSEINFOW layout, 64 bytes on amd64)                */
/* ------------------------------------------------------------------------- */

typedef struct dbo_browse_info {
    uint64_t owner;           /* +0x00 hwndOwner */
    uint64_t root;            /* +0x08 pidlRoot */
    uint16_t *display_name;   /* +0x10 pszDisplayName */
    uint16_t *title;          /* +0x18 lpszTitle */
    uint32_t flags;           /* +0x20 */
    /* 4 bytes padding */
    uint64_t callback;        /* +0x28 pfnCallback */
    uint64_t param;           /* +0x30 lParam */
    int32_t  icon;            /* +0x38 iImage */
    /* 4 bytes padding */
} dbo_browse_info;            /* size 64 */

/* ------------------------------------------------------------------------- */
/* Constants used by the viewer and its file formats                        */
/* ------------------------------------------------------------------------- */

/* PAK index layouts: entry file offset relative to entry start, entry stride,
 * and offset of the u32 fileOffset/size pair inside the entry.               */
enum {
    DBO_PAK_LAYOUT_140_OFF0  = 0, /* headerOffset=0, stride=140, pathOff=132 */
    DBO_PAK_LAYOUT_140_OFF4  = 1, /* headerOffset=4, stride=140, pathOff=132 */
    DBO_PAK_LAYOUT_137_OFF0  = 2, /* headerOffset=0, stride=137, pathOff=129 */
    DBO_PAK_LAYOUT_137_OFF4  = 3  /* headerOffset=4, stride=137, pathOff=129 */
};

/* Decoder names accepted by parseIndex (order of attempts). */
enum {
    DBO_INDEX_PLAIN        = 0, /* "jawny" */
    DBO_INDEX_CRISIS       = 1, /* "Crisis" (3DES-CBC, MD5-derived key) */
    DBO_INDEX_TAIWAN       = 2, /* "Taiwan" (DES seed "jhssugi") */
    DBO_INDEX_DBO059       = 3, /* "DBO 0.59" (DES seed "jhssugi") */
    DBO_INDEX_DES_STANDARD = 4, /* "DES standardowy" */
    DBO_INDEX_DES_ALTERNATE= 5  /* "DES alternatywny" */
};

/* EFF layer kinds. */
enum {
    DBO_EFFECT_PARTICLE  = 1,
    DBO_EFFECT_MESH      = 2,
    DBO_EFFECT_IMMEDIATE3 = 3, /* particle-like immediate modes 3..6 */
    DBO_EFFECT_POST      = 7,
    DBO_EFFECT_IMMEDIATE9 = 9
};

/* EFF base/layer flags used by the decoder. */
#define DBO_EFF_FLAG_COLOR_CURVE       (1u << 1)
#define DBO_EFF_FLAG_UV_CURVE          (1u << 2)
#define DBO_EFF_FLAG_ROTATION_CURVE    (1u << 3)
#define DBO_EFF_FLAG_SIZE_CURVE        (1u << 4)
#define DBO_EFF_FLAG_TEXTURE_LIST      (1u << 24)
#define DBO_EFF_FLAG_FADE              (1u << 26)
#define DBO_EFF_FLAG_MOTION_TRACK      (1u << 28)

/* EFF reader limits. */
enum {
    DBO_EFF_MAX_NAME          = 512,
    DBO_EFF_MAX_KEYS          = 4096,
    DBO_EFF_MAX_TEXTURES      = 4096,
    DBO_EFF_MAX_EMITTER_POINTS = 4096,
    DBO_EFF_MAX_LAYERS        = 8192,
    DBO_EFF_MAX_SPLINES       = 10000,
    DBO_EFF_MAX_SPLINE_N1     = 10000,
    DBO_EFF_MAX_SPLINE_N2     = 10000,
    DBO_EFF_MAX_SPLINE_POINTS = 100000,
    DBO_EFF_MAX_EFFECTS       = 40000,
    DBO_EFF_MIN_VERSION       = 2,
    DBO_EFF_MAX_VERSION       = 104
};

/* Terrain viewer limits / overview record layout. */
#define DBO_TERRAIN_OVERVIEW_SIDE          9
#define DBO_TERRAIN_OVERVIEW_SAMPLES       81
#define DBO_TERRAIN_OVERVIEW_HEADER_BYTES  5
#define DBO_TERRAIN_OVERVIEW_HEIGHTS_BYTES 324 /* 81 * 4 */
#define DBO_TERRAIN_OVERVIEW_TINTS_BYTES   243 /* 81 * 3 */
#define DBO_TERRAIN_OVERVIEW_SURFACE_OFF   572 /* 5 + 81*4 + 81*3 */
#define DBO_TERRAIN_OVERVIEW_OBJECT_ONLY   0x80
#define DBO_TERRAIN_MAX_ATLAS_DEFAULT      4096
#define DBO_MAX_ASSET_BYTES                (100 * 1024 * 1024)
#define DBO_MAX_INDEX_BYTES                (128 * 1024 * 1024)

/* Status/error strings produced by the HTTP API. */
#define DBO_ERR_404 "404 page not found"

#if defined(__cplusplus) && __cplusplus >= 201103L
#define DBO_STATIC_ASSERT(cond, msg) static_assert(cond, msg)
#elif defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
#define DBO_STATIC_ASSERT(cond, msg) _Static_assert(cond, msg)
#else
#define DBO_STATIC_ASSERT(cond, msg)
#endif

/* Layout assertions for the primitives and the most important public records. */
DBO_STATIC_ASSERT(sizeof(dbo_string) == 16, "Go string header must be 16 bytes");
DBO_STATIC_ASSERT(sizeof(dbo_slice) == 24, "Go slice header must be 24 bytes");
DBO_STATIC_ASSERT(sizeof(dbo_asset) == 112, "asset layout changed");
DBO_STATIC_ASSERT(offsetof(dbo_asset, name) == 0x08, "asset.Name offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, path) == 0x18, "asset.Path offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, group) == 0x28, "asset.Group offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, size) == 0x38, "asset.Size offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, source) == 0x40, "asset.Source offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, file) == 0x50, "asset.file offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, offset) == 0x60, "asset.offset offset");
DBO_STATIC_ASSERT(offsetof(dbo_asset, effect) == 0x68, "asset.effect offset");
DBO_STATIC_ASSERT(sizeof(dbo_effect_key) == 40, "effectKey size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_point) == 32, "effectPoint size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_texture) == 24, "effectTexture size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_motion) == 56, "effectMotion size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_emitter) == 192, "effectEmitter size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_line_emitter) == 56, "effectLineEmitter size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_post) == 16, "effectPost size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_lightning) == 12, "effectLightning size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_trail) == 96, "effectTrail size");
DBO_STATIC_ASSERT(sizeof(dbo_effect_layer) == 328, "effectLayer size");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, flags) == 0x18, "layer.Flags offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, fade) == 0x50, "layer.Fade offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, track) == 0x58, "layer.Track offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, texture) == 0x60, "layer.Texture offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, textures) == 0x70, "layer.Textures offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, emitter) == 0xc0, "layer.Emitter offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, size) == 0xe8, "layer.Size offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, tint) == 0xf4, "layer.Tint offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, spin) == 0x120, "layer.Spin offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, depth) == 0x124, "layer.Depth offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, speed) == 0x128, "layer.Speed offset");
DBO_STATIC_ASSERT(offsetof(dbo_effect_layer, curves) == 0x140, "layer.Curves offset");
DBO_STATIC_ASSERT(sizeof(dbo_player_shape) == 48, "playerShape size");
DBO_STATIC_ASSERT(sizeof(dbo_preferences) == 32, "preferences size");
DBO_STATIC_ASSERT(sizeof(dbo_terrain_mip) == 40, "terrainMip layout");
DBO_STATIC_ASSERT(sizeof(dbo_terrain_texture) == 24, "terrainTexture layout");
DBO_STATIC_ASSERT(sizeof(dbo_browse_info) == 64, "browseInfo layout");

#ifdef __cplusplus
}
#endif

#endif /* DBO_VIEWER_3D_TYPES_H */
