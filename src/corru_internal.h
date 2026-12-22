#ifndef CORRU_INTERNAL_H
#define CORRU_INTERNAL_H

#define _GNU_SOURCE
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

#include <libavcodec/avcodec.h>
#include <libavcodec/packet.h>
#include <libavformat/avformat.h>
#include <libavutil/dict.h>
#include <libavutil/frame.h>
#include <libavutil/opt.h>
#include <libavutil/pixfmt.h>
#include <libavutil/samplefmt.h>
#include <libswresample/swresample.h>
#include <libswscale/swscale.h>

#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif

#define CTX_TABLE_CAP 128
#define TIMING_TABLE_CAP 64
#define CORRU_MAX_SEGMENTS 256
#define CORRU_MAX_SEG_FIELDS 64
#define CORRU_MAX_MOSH_CUTS 16
#define ECHO_MAX_BYTES (16u * 1024u * 1024u)
#define AUDIO_RING_CAP 4096u
#define AUDIO_STUTTER_CAP 8192u
#define AUDIO_FB_CAP 2048u
#define AUDIO_STEREO_CAP 512u
#define AUDIO_REV_CAP 16384u
#define AUDIO_MAX_CH 16u

/* -------------------------------------------------------------------------- */
/* X-Macro Field Table                                                        */
/* -------------------------------------------------------------------------- */

#define CORRU_DOUBLE_FIELDS(X) \
    X(intensity,      "CORRU_INTENSITY",      1.0,  0.0, 4.0) \
    X(chroma_shift,   "CORRU_CHROMA_SHIFT",   0.0,  0.0, 2.0) \
    X(luma_quant,     "CORRU_LUMA_QUANT",     0.0,  0.0, 1.0) \
    X(color_matrix,   "CORRU_COLOR_MATRIX",   0.0,  0.0, 2.0) \
    X(slice_jitter,   "CORRU_SLICE_JITTER",   0.0,  0.0, 2.0) \
    X(temporal_echo,  "CORRU_TEMPORAL_ECHO",  0.0,  0.0, 1.0) \
    X(bitplane_rot,   "CORRU_BITPLANE_ROT",   0.0,  0.0, 1.0) \
    X(block_scramble, "CORRU_BLOCK_SCRAMBLE", 0.0,  0.0, 1.0) \
    X(scanline_tear,  "CORRU_SCANLINE_TEAR",  0.0,  0.0, 1.0) \
    X(frame_chaos,    "CORRU_FRAME_CHAOS",    0.0,  0.0, 1.0) \
    X(header_pts,     "CORRU_HEADER_PTS",     0.0,  0.0, 1.0) \
    X(header_meta,    "CORRU_HEADER_META",    0.0,  0.0, 1.0) \
    X(audio_drift,    "CORRU_AUDIO_DRIFT",    0.0,  0.0, 2.0) \
    X(audio_crush,    "CORRU_AUDIO_CRUSH",    0.0,  0.0, 1.0) \
    X(audio_stutter,  "CORRU_AUDIO_STUTTER",  0.0,  0.0, 1.0) \
    X(audio_feedback, "CORRU_AUDIO_FEEDBACK", 0.0,  0.0, 1.0) \
    X(audio_fold,     "CORRU_AUDIO_FOLD",     0.0,  0.0, 1.0) \
    X(audio_stereo,   "CORRU_AUDIO_STEREO",   0.0,  0.0, 1.0) \
    X(audio_pitch,    "CORRU_AUDIO_PITCH",    0.0,  0.0, 1.0) \
    X(packet_nibble,  "CORRU_PACKET_NIBBLE",  0.0,  0.0, 1.0) \
    X(chroma_swap,    "CORRU_CHROMA_SWAP",    0.0,  0.0, 1.0) \
    X(feedback_trail, "CORRU_FEEDBACK_TRAIL", 0.0,  0.0, 1.0) \
    X(edge_ring,      "CORRU_EDGE_RING",      0.0,  0.0, 1.0) \
    X(pixel_melt,     "CORRU_PIXEL_MELT",     0.0,  0.0, 1.0) \
    X(interlace_hell, "CORRU_INTERLACE_HELL", 0.0,  0.0, 1.0) \
    X(audio_robot,    "CORRU_AUDIO_ROBOT",    0.0,  0.0, 1.0) \
    X(audio_reverse,  "CORRU_AUDIO_REVERSE",  0.0,  0.0, 1.0) \
    X(audio_clip,     "CORRU_AUDIO_CLIP",     0.0,  0.0, 1.0) \
    X(demux_rot,      "CORRU_DEMUX_ROT",      0.0,  0.0, 1.0) \
    X(decode_skip,    "CORRU_DECODE_SKIP",    0.0,  0.0, 1.0) \
    X(nal_smash,      "CORRU_NAL_SMASH",      0.0,  0.0, 1.0) \
    X(ref_desync,     "CORRU_REF_DESYNC",     0.0,  0.0, 1.0) \
    X(bitstream_chop, "CORRU_BITSTREAM_CHOP", 0.0,  0.0, 1.0) \
    X(mem_poison,     "CORRU_MEM_POISON",     0.0,  0.0, 1.0) \
    X(datamosh,         "CORRU_DATAMOSH",         0.0,  0.0, 1.0) \
    X(audio_volume,     "CORRU_AUDIO_VOLUME",     1.0,  0.0, 2.0) \
    X(audio_pan,        "CORRU_AUDIO_PAN",        0.0, -1.0, 1.0) \
    X(audio_reverb,     "CORRU_AUDIO_REVERB",     0.0,  0.0, 1.0) \
    X(audio_delay,      "CORRU_AUDIO_DELAY",      0.0,  0.0, 1.0) \
    X(audio_lowpass,    "CORRU_AUDIO_LOWPASS",    0.0,  0.0, 1.0) \
    X(audio_highpass,   "CORRU_AUDIO_HIGHPASS",   0.0,  0.0, 1.0) \
    X(audio_bass,       "CORRU_AUDIO_BASS",       0.0, -1.0, 1.0) \
    X(audio_treble,     "CORRU_AUDIO_TREBLE",     0.0, -1.0, 1.0) \
    X(audio_compressor, "CORRU_AUDIO_COMPRESSOR", 0.0,  0.0, 1.0) \
    X(audio_chorus,     "CORRU_AUDIO_CHORUS",     0.0,  0.0, 1.0) \
    X(audio_tremolo,    "CORRU_AUDIO_TREMOLO",    0.0,  0.0, 1.0) \
    X(video_brightness, "CORRU_VIDEO_BRIGHTNESS", 0.0, -1.0, 1.0) \
    X(video_contrast,   "CORRU_VIDEO_CONTRAST",   1.0,  0.0, 2.0) \
    X(video_saturation, "CORRU_VIDEO_SATURATION", 1.0,  0.0, 2.0) \
    X(video_blur,       "CORRU_VIDEO_BLUR",       0.0,  0.0, 1.0) \
    X(video_grayscale,  "CORRU_VIDEO_GRAYSCALE",  0.0,  0.0, 1.0) \
    X(mosh_cut,         "CORRU_MOSH_CUT",        -1.0, -1.0, 86400.0)

/* -------------------------------------------------------------------------- */
/* Configuration & State Types                                                */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint64_t seed;
#define CORRU_DECL_FIELD(name, env_name, def_val, lo, hi) double name;
    CORRU_DOUBLE_FIELDS(CORRU_DECL_FIELD)
#undef CORRU_DECL_FIELD
    int verbose;
} CorruConfig;

typedef struct {
    size_t offset;
    double val_start;
    double val_end;
} CorruSegField;

typedef struct {
    double start_sec;
    double end_sec;
    double inv_dur;
    int is_none;
    int ease_mode;
    int has_ramp;
    int has_intensity;
    CorruConfig cfg;
    CorruSegField overrides[CORRU_MAX_SEG_FIELDS];
    int num_overrides;
} CorruSegment;

typedef struct {
    double t_sec;
    double bloom;
    int bloom_done;
} MoshCut;

typedef struct {
    const char *name;
    const char *env_name;
    size_t offset;
    double def_val;
    double lo;
    double hi;
} CorruFieldMeta;

/* -------------------------------------------------------------------------- */
/* Inline Math & Utility Helpers                                              */
/* -------------------------------------------------------------------------- */

static inline double clamp_d(double v, double lo, double hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline uint8_t clamp_u8(int v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return (uint8_t)v;
}

static inline float clamp_f(float v, float lo, float hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static inline uint64_t xorshift64(uint64_t *state) {
    uint64_t x = *state;
    if (x == 0) x = 0x9e3779b97f4a7c15ULL;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    *state = x;
    return x * 0x2545F4914F6CDD1DULL;
}

static inline uint32_t rng_bound_u32(uint64_t *state, uint32_t bound) {
    uint64_t r = xorshift64(state);
    return (uint32_t)(((uint64_t)(uint32_t)(r >> 32) * (uint64_t)bound) >> 32);
}

static inline double fast_corru_eff(double raw, double intensity) {
    double x = clamp_d(raw * intensity, 0.0, 1.0);
    if (x <= 0.0) return 0.0;
    return x * (0.13 + 0.87 * sqrt(x));
}

static inline float fast_tanhf(float x) {
    if (x <= -3.0f) return -1.0f;
    if (x >= 3.0f) return 1.0f;
    float x2 = x * x;
    return x * (27.0f + x2) / (27.0f + 9.0f * x2);
}

static inline float fast_sinf(float x) {
    const float inv_2pi = 0.15915494309189535f;
    float t = x * inv_2pi;
    t -= floorf(t + 0.5f);
    float y = 16.0f * t * (0.5f - fabsf(t));
    return y + 0.225f * (y * fabsf(y) - y);
}

static inline float fast_cosf(float x) {
    return fast_sinf(x + 1.5707963267948966f);
}

void corru_rotate_row(uint8_t *row, int w, int shift, uint8_t *tmp, int tmp_cap);

/* -------------------------------------------------------------------------- */
/* Shared Config Globals & API (corru_config.c)                               */
/* -------------------------------------------------------------------------- */

extern CorruConfig g_cfg;
extern MoshCut g_mosh_cuts[CORRU_MAX_MOSH_CUTS];
extern int g_num_mosh_cuts;

extern _Atomic double g_cur_video_sec;
extern _Atomic double g_cur_audio_sec;
extern _Atomic int g_cur_audio_sample_rate;
extern atomic_int g_video_pts_seen;

void corru_init_config(void);
const CorruConfig *corru_active_cfg(double t_sec);
double corru_pts_to_sec(int64_t pts, AVRational tb);
double corru_update_video_time(int64_t pts, AVRational tb);
double corru_update_audio_time(int nb_samples, int sample_rate);

/* -------------------------------------------------------------------------- */
/* Shared DSP API (corru_dsp.c)                                               */
/* -------------------------------------------------------------------------- */

void corru_dsp_init(uint64_t seed);
void corru_dsp_set_audio_rng(uint64_t seed);

int video_hooks_enabled(const CorruConfig *cfg);
int audio_hooks_enabled(const CorruConfig *cfg);
int is_supported_8bit_pixfmt(int pix_fmt);
void get_plane_dims(int pix_fmt, int width, int height, int plane,
                    int stride, int *out_w, int *out_h);

void apply_mem_poison_planes(uint8_t *const planes[], const int strides[],
                             int width, int height, int pix_fmt,
                             double strength, uint64_t *rng);

void corru_apply_video_planes(const CorruConfig *cfg,
                              uint8_t *const planes[], const int strides[],
                              int width, int height, int pix_fmt,
                              uint64_t frame_id);

void corru_apply_audio_buffers(const CorruConfig *cfg,
                               uint8_t *const *out, int nb_samples,
                               enum AVSampleFormat fmt, int channels);

#endif /* CORRU_INTERNAL_H */
