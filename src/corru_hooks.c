#define _GNU_SOURCE
#include <dlfcn.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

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

#define CTX_TABLE_CAP 64
#define CORRU_MAX_SEGMENTS 32
#define CORRU_MAX_SEG_FIELDS 48
#define CORRU_MAX_MOSH_CUTS 16
#define ECHO_MAX_BYTES (16u * 1024u * 1024u)
#define AUDIO_RING_CAP 4096u
#define AUDIO_STUTTER_CAP 8192u
#define AUDIO_FB_CAP 2048u
#define AUDIO_STEREO_CAP 512u
#define AUDIO_REV_CAP 16384u
#define AUDIO_MAX_CH 16u

/* -------------------------------------------------------------------------- */
/* Configuration & Runtime State                                              */
/* -------------------------------------------------------------------------- */

typedef struct {
    uint64_t seed;
    double intensity;
    double chroma_shift;
    double luma_quant;
    double color_matrix;
    double slice_jitter;
    double temporal_echo;
    double bitplane_rot;
    double block_scramble;
    double scanline_tear;
    double frame_chaos;
    double header_pts;
    double header_meta;
    double audio_drift;
    double audio_crush;
    double audio_stutter;
    double audio_feedback;
    double audio_fold;
    double audio_stereo;
    double audio_pitch;
    double packet_nibble;
    double chroma_swap;
    double feedback_trail;
    double edge_ring;
    double pixel_melt;
    double interlace_hell;
    double audio_robot;
    double audio_reverse;
    double audio_clip;
    double demux_rot;
    double decode_skip;
    double nal_smash;
    double ref_desync;
    double bitstream_chop;
    double mem_poison;
    double datamosh;
    double mosh_cut;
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
    int is_none;
    int ease_mode;
    CorruConfig cfg;
    CorruSegField overrides[CORRU_MAX_SEG_FIELDS];
    int num_overrides;
} CorruSegment;

typedef struct {
    struct SwsContext *ctx;
    int dst_w;
    int dst_h;
    int dst_fmt;
} SwsTracked;

typedef struct {
    struct SwrContext *ctx;
    enum AVSampleFormat out_fmt;
    int out_channels;
    int out_rate;
} SwrTracked;

static CorruConfig g_cfg = {
    .seed = 0x434f525255ULL,
    .intensity = 1.0,
    .chroma_shift = 0.0,
    .luma_quant = 0.0,
    .color_matrix = 0.0,
    .slice_jitter = 0.0,
    .temporal_echo = 0.0,
    .bitplane_rot = 0.0,
    .block_scramble = 0.0,
    .scanline_tear = 0.0,
    .frame_chaos = 0.0,
    .header_pts = 0.0,
    .header_meta = 0.0,
    .audio_drift = 0.0,
    .audio_crush = 0.0,
    .audio_stutter = 0.0,
    .audio_feedback = 0.0,
    .audio_fold = 0.0,
    .audio_stereo = 0.0,
    .audio_pitch = 0.0,
    .packet_nibble = 0.0,
    .chroma_swap = 0.0,
    .feedback_trail = 0.0,
    .edge_ring = 0.0,
    .pixel_melt = 0.0,
    .interlace_hell = 0.0,
    .audio_robot = 0.0,
    .audio_reverse = 0.0,
    .audio_clip = 0.0,
    .demux_rot = 0.0,
    .decode_skip = 0.0,
    .nal_smash = 0.0,
    .ref_desync = 0.0,
    .bitstream_chop = 0.0,
    .mem_poison = 0.0,
    .datamosh = 0.0,
    .mosh_cut = -1.0,
    .verbose = 0,
};

typedef struct {
    double t_sec;
    double bloom;
    int bloom_done;
} MoshCut;

static CorruSegment g_segments[CORRU_MAX_SEGMENTS];
static int g_num_segments = 0;

static MoshCut g_mosh_cuts[CORRU_MAX_MOSH_CUTS];
static int g_num_mosh_cuts = 0;

static _Atomic double g_cur_video_sec = 0.0;
static _Atomic double g_cur_audio_sec = 0.0;
static atomic_uint_fast64_t g_audio_samples_total = 0;
static atomic_uint_fast64_t g_video_frames_fallback = 0;
static atomic_int g_video_pts_seen = 0;

/* Ref-desync cached P-frame payload (protected by g_ref_mutex) */
static pthread_mutex_t g_ref_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_ref_pframe_buf = NULL;
static size_t g_ref_pframe_size = 0;
static size_t g_ref_pframe_cap = 0;
static uint64_t g_ref_rng = 0x726566646573796eULL;

/* Datamosh cached P-frame payloads and keyframe/bloom state */
typedef struct {
    pthread_mutex_t mutex;
    int seen_key;
    uint8_t *pframe_buf;
    size_t pframe_size;
    size_t pframe_cap;
    int bloom_rem;
    int cut_bloom_done;
} DatamoshState;

static DatamoshState g_dm_in = {
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .seen_key = 0,
    .pframe_buf = NULL,
    .pframe_size = 0,
    .pframe_cap = 0,
    .bloom_rem = 0,
    .cut_bloom_done = 0,
};

static DatamoshState g_dm_out = {
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .seen_key = 0,
    .pframe_buf = NULL,
    .pframe_size = 0,
    .pframe_cap = 0,
    .bloom_rem = 0,
    .cut_bloom_done = 0,
};

static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;

/* Real FFmpeg function pointers resolved via dlsym(RTLD_NEXT, ...) */
static int (*real_sws_scale)(struct SwsContext *c, const uint8_t *const srcSlice[],
                             const int srcStride[], int srcSliceY, int srcSliceH,
                             uint8_t *const dst[], const int dstStride[]) = NULL;

static int (*real_sws_setColorspaceDetails)(struct SwsContext *c, const int inv_table[4],
                                            int srcRange, const int table[4],
                                            int dstRange, int brightness,
                                            int contrast, int saturation) = NULL;

static struct SwsContext *(*real_sws_getContext)(int srcW, int srcH, enum AVPixelFormat srcFormat,
                                                 int dstW, int dstH, enum AVPixelFormat dstFormat,
                                                 int flags, SwsFilter *srcFilter,
                                                 SwsFilter *dstFilter, const double *param) = NULL;

static struct SwsContext *(*real_sws_getCachedContext)(struct SwsContext *context, int srcW, int srcH,
                                                       enum AVPixelFormat srcFormat, int dstW, int dstH,
                                                       enum AVPixelFormat dstFormat, int flags,
                                                       SwsFilter *srcFilter, SwsFilter *dstFilter,
                                                       const double *param) = NULL;

static void (*real_sws_freeContext)(struct SwsContext *swsContext) = NULL;
static void (*real_sws_free_context)(struct SwsContext **ctx) = NULL;

static int (*real_swr_convert)(struct SwrContext *s, uint8_t *const *out, int out_count,
                               const uint8_t *const *in, int in_count) = NULL;

static int (*real_swr_convert_frame)(struct SwrContext *swr, AVFrame *output,
                                     const AVFrame *input) = NULL;

static int (*real_swr_alloc_set_opts2)(struct SwrContext **ps,
                                       const AVChannelLayout *out_ch_layout,
                                       enum AVSampleFormat out_sample_fmt, int out_sample_rate,
                                       const AVChannelLayout *in_ch_layout,
                                       enum AVSampleFormat in_sample_fmt, int in_sample_rate,
                                       int log_offset, void *log_ctx) = NULL;

static void (*real_swr_free)(struct SwrContext **s) = NULL;

static int (*real_avcodec_send_frame)(AVCodecContext *avctx, const AVFrame *frame) = NULL;
static int (*real_avcodec_receive_packet)(AVCodecContext *avctx, AVPacket *avpkt) = NULL;
static int (*real_avcodec_receive_frame)(AVCodecContext *avctx, AVFrame *frame) = NULL;
static int (*real_avformat_write_header)(AVFormatContext *s, AVDictionary **options) = NULL;
static int (*real_av_read_frame)(AVFormatContext *s, AVPacket *pkt) = NULL;

/* Optional libavutil helpers resolved via dlsym(RTLD_DEFAULT, ...) */
static int (*fn_av_opt_get_int)(void *obj, const char *name, int search_flags, int64_t *out_val) = NULL;
static int (*fn_av_opt_get_pixel_fmt)(void *obj, const char *name, int search_flags, enum AVPixelFormat *out_fmt) = NULL;
static int (*fn_av_opt_get_sample_fmt)(void *obj, const char *name, int search_flags, enum AVSampleFormat *out_fmt) = NULL;
static int (*fn_av_frame_is_writable)(AVFrame *frame) = NULL;
static int (*fn_av_frame_make_writable)(AVFrame *frame) = NULL;
static AVFrame *(*fn_av_frame_clone)(const AVFrame *src) = NULL;
static int (*fn_av_frame_ref)(AVFrame *dst, const AVFrame *src) = NULL;
static void (*fn_av_frame_unref)(AVFrame *frame) = NULL;
static void (*fn_av_frame_free)(AVFrame **frame) = NULL;
static int (*fn_av_packet_make_writable)(AVPacket *pkt) = NULL;
static int (*fn_av_grow_packet)(AVPacket *pkt, int grow_by) = NULL;
static int (*fn_av_dict_set)(AVDictionary **pm, const char *key, const char *value, int flags) = NULL;

/* Context tracking tables */
static pthread_mutex_t g_ctx_mutex = PTHREAD_MUTEX_INITIALIZER;
static SwsTracked g_sws_table[CTX_TABLE_CAP];
static SwrTracked g_swr_table[CTX_TABLE_CAP];

/* Pipeline stage coordination to avoid double-processing */
static atomic_int g_sws_active = 0;
static atomic_int g_swr_active = 0;
static atomic_uint_fast64_t g_frame_seq = 0;
static atomic_uint_fast64_t g_pkt_seq = 0;
static atomic_uint_fast64_t g_demux_pkt_seq = 0;

/* Temporal echo state (protected by g_echo_mutex) */
static pthread_mutex_t g_echo_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_echo_buf = NULL;
static size_t g_echo_cap = 0;
static size_t g_echo_valid_len = 0;

/* Feedback trail state (protected by g_trail_mutex) */
static pthread_mutex_t g_trail_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_trail_buf = NULL;
static size_t g_trail_cap = 0;
static size_t g_trail_valid_len = 0;

/* Interlace hell state (protected by g_interlace_mutex) */
static pthread_mutex_t g_interlace_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_interlace_buf = NULL;
static size_t g_interlace_cap = 0;
static size_t g_interlace_valid_len = 0;

/* Audio DSP state (protected by g_audio_mutex) */
static pthread_mutex_t g_audio_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint64_t g_audio_rng = 0x434f525255ULL;
static float g_audio_ring[AUDIO_RING_CAP];
static size_t g_audio_ring_pos = 0;
static double g_audio_phase = 0.0;
static float g_audio_hold[AUDIO_MAX_CH];
static int g_audio_hold_pos = 0;

/* Pitch / varispeed state */
static float g_pitch_buf[AUDIO_MAX_CH][AUDIO_RING_CAP];
static size_t g_pitch_write = 0;
static double g_pitch_lag = 1.0;
static double g_pitch_lfo = 0.0;
static double g_pitch_noise = 0.0;
static int g_pitch_noise_cnt = 0;

/* Granular stutter state */
static float g_stutter_buf[AUDIO_MAX_CH][AUDIO_STUTTER_CAP];
static size_t g_stutter_write = 0;
static int g_stutter_mode = 0;
static int g_stutter_rem = 0;
static int g_stutter_grain_len = 512;
static int g_stutter_grain_pos = 0;
static size_t g_stutter_origin = 0;
static int g_stutter_cooldown = 0;

/* Comb feedback state */
static float g_fb_buf[AUDIO_MAX_CH][AUDIO_FB_CAP];
static size_t g_fb_pos = 0;

/* Stereo skew / phase wobble state */
static float g_stereo_buf[AUDIO_MAX_CH][AUDIO_STEREO_CAP];
static size_t g_stereo_pos = 0;
static double g_stereo_phase = 0.0;

/* Robot ring-mod state */
static double g_robot_phase = 0.0;

/* Reverse tape & ping-pong state */
static float g_rev_buf[AUDIO_MAX_CH][AUDIO_REV_CAP];
static size_t g_rev_write = 0;
static int g_rev_rem = 0;
static int g_rev_len = 0;
static int g_rev_pos = 0;
static size_t g_rev_origin = 0;
static int g_rev_cooldown = 0;

/* Sub-harmonic rectifier state */
static int g_clip_prev_pos[AUDIO_MAX_CH];
static float g_clip_sub_sign[AUDIO_MAX_CH];

/* Frame chaos state (protected by g_chaos_mutex) */
static pthread_mutex_t g_chaos_mutex = PTHREAD_MUTEX_INITIALIZER;
static AVCodecContext *g_chaos_avctx = NULL;
static AVFrame *g_chaos_frozen = NULL;
static int g_chaos_freeze_rem = 0;
static uint64_t g_chaos_rng = 0x517cc1b727220a95ULL;

/* Decode skip state (protected by g_decode_mutex) */
static pthread_mutex_t g_decode_mutex = PTHREAD_MUTEX_INITIALIZER;
static AVCodecContext *g_decode_avctx = NULL;
static AVFrame *g_decode_frozen = NULL;
static int g_decode_freeze_rem = 0;
static uint64_t g_decode_rng = 0x9e3779b97f4a7c15ULL;

/* Packet/frame timing state (protected by g_timing_mutex) */
#define TIMING_TABLE_CAP 16
typedef struct {
    AVCodecContext *avctx;
    int64_t prev_dts;
    int64_t prev_frame_pts;
    uint64_t pkt_count;
} TimingTracked;

static pthread_mutex_t g_timing_mutex = PTHREAD_MUTEX_INITIALIZER;
static TimingTracked g_timing_table[TIMING_TABLE_CAP];

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

static double clamp_d(double v, double lo, double hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static uint8_t clamp_u8(int v) {
    if (v < 0) return 0;
    if (v > 255) return 255;
    return (uint8_t)v;
}

static float clamp_f(float v, float lo, float hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
}

static double env_double(const char *name, double def, double lo, double hi) {
    const char *s = getenv(name);
    if (!s || !*s) return def;
    char *end = NULL;
    double v = strtod(s, &end);
    if (end == s) return def;
    return clamp_d(v, lo, hi);
}

static uint64_t env_u64(const char *name, uint64_t def) {
    const char *s = getenv(name);
    if (!s || !*s) return def;
    char *end = NULL;
    uint64_t v = strtoull(s, &end, 0);
    if (end == s) return def;
    return v;
}

static uint64_t xorshift64(uint64_t *state) {
    uint64_t x = *state;
    if (x == 0) x = 0x9e3779b97f4a7c15ULL;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    *state = x;
    return x * 0x2545F4914F6CDD1DULL;
}

static double corru_eff(double raw, double intensity) {
    double x = clamp_d(raw * intensity, 0.0, 1.0);
    if (x <= 0.0) return 0.0;
    return pow(x, 1.45);
}

typedef struct {
    const char *name;
    size_t offset;
    double lo;
    double hi;
} CorruFieldMeta;

static const CorruFieldMeta g_corru_fields[] = {
    {"intensity", offsetof(CorruConfig, intensity), 0.0, 4.0},
    {"chroma_shift", offsetof(CorruConfig, chroma_shift), 0.0, 2.0},
    {"luma_quant", offsetof(CorruConfig, luma_quant), 0.0, 1.0},
    {"color_matrix", offsetof(CorruConfig, color_matrix), 0.0, 2.0},
    {"slice_jitter", offsetof(CorruConfig, slice_jitter), 0.0, 2.0},
    {"temporal_echo", offsetof(CorruConfig, temporal_echo), 0.0, 1.0},
    {"bitplane_rot", offsetof(CorruConfig, bitplane_rot), 0.0, 1.0},
    {"block_scramble", offsetof(CorruConfig, block_scramble), 0.0, 1.0},
    {"scanline_tear", offsetof(CorruConfig, scanline_tear), 0.0, 1.0},
    {"frame_chaos", offsetof(CorruConfig, frame_chaos), 0.0, 1.0},
    {"header_pts", offsetof(CorruConfig, header_pts), 0.0, 1.0},
    {"header_meta", offsetof(CorruConfig, header_meta), 0.0, 1.0},
    {"audio_drift", offsetof(CorruConfig, audio_drift), 0.0, 2.0},
    {"audio_crush", offsetof(CorruConfig, audio_crush), 0.0, 1.0},
    {"audio_stutter", offsetof(CorruConfig, audio_stutter), 0.0, 1.0},
    {"audio_feedback", offsetof(CorruConfig, audio_feedback), 0.0, 1.0},
    {"audio_fold", offsetof(CorruConfig, audio_fold), 0.0, 1.0},
    {"audio_stereo", offsetof(CorruConfig, audio_stereo), 0.0, 1.0},
    {"audio_pitch", offsetof(CorruConfig, audio_pitch), 0.0, 1.0},
    {"packet_nibble", offsetof(CorruConfig, packet_nibble), 0.0, 1.0},
    {"chroma_swap", offsetof(CorruConfig, chroma_swap), 0.0, 1.0},
    {"feedback_trail", offsetof(CorruConfig, feedback_trail), 0.0, 1.0},
    {"edge_ring", offsetof(CorruConfig, edge_ring), 0.0, 1.0},
    {"pixel_melt", offsetof(CorruConfig, pixel_melt), 0.0, 1.0},
    {"interlace_hell", offsetof(CorruConfig, interlace_hell), 0.0, 1.0},
    {"audio_robot", offsetof(CorruConfig, audio_robot), 0.0, 1.0},
    {"audio_reverse", offsetof(CorruConfig, audio_reverse), 0.0, 1.0},
    {"audio_clip", offsetof(CorruConfig, audio_clip), 0.0, 1.0},
    {"demux_rot", offsetof(CorruConfig, demux_rot), 0.0, 1.0},
    {"decode_skip", offsetof(CorruConfig, decode_skip), 0.0, 1.0},
    {"nal_smash", offsetof(CorruConfig, nal_smash), 0.0, 1.0},
    {"ref_desync", offsetof(CorruConfig, ref_desync), 0.0, 1.0},
    {"bitstream_chop", offsetof(CorruConfig, bitstream_chop), 0.0, 1.0},
    {"mem_poison", offsetof(CorruConfig, mem_poison), 0.0, 1.0},
    {"datamosh", offsetof(CorruConfig, datamosh), 0.0, 1.0},
    {"mosh_cut", offsetof(CorruConfig, mosh_cut), -1.0, 86400.0},
};

static const CorruFieldMeta *corru_find_field(const char *key) {
    if (!key) return NULL;
    for (size_t i = 0; i < sizeof(g_corru_fields) / sizeof(g_corru_fields[0]); i++) {
        if (strcmp(key, g_corru_fields[i].name) == 0) {
            return &g_corru_fields[i];
        }
    }
    return NULL;
}

static void corru_parse_segments(const char *env_str) {
    g_num_segments = 0;
    if (!env_str || !*env_str) return;
    char *copy = strdup(env_str);
    if (!copy) return;

    char *save_seg = NULL;
    for (char *tok = strtok_r(copy, ";", &save_seg);
         tok != NULL && g_num_segments < CORRU_MAX_SEGMENTS;
         tok = strtok_r(NULL, ";", &save_seg)) {
        while (*tok == ' ' || *tok == '\t') tok++;
        if (!*tok) continue;
        char *colon = strchr(tok, ':');
        if (!colon) continue;
        *colon = '\0';
        char *spec = colon + 1;

        char *dash = strchr(tok, '-');
        if (!dash) continue;
        *dash = '\0';
        char *end1 = NULL, *end2 = NULL;
        double start_s = strtod(tok, &end1);
        double end_s = strtod(dash + 1, &end2);
        if (end1 == tok || end2 == dash + 1 || end_s <= start_s) continue;

        CorruSegment *seg = &g_segments[g_num_segments++];
        memset(seg, 0, sizeof(*seg));
        seg->start_sec = start_s;
        seg->end_sec = end_s;
        seg->cfg.seed = g_cfg.seed;
        seg->cfg.mosh_cut = g_cfg.mosh_cut;
        seg->cfg.verbose = g_cfg.verbose;

        while (*spec == ' ' || *spec == '\t') spec++;
        if (strcmp(spec, "none") == 0) {
            seg->is_none = 1;
            seg->cfg.intensity = 0.0;
        } else {
            seg->is_none = 0;
            seg->cfg.intensity = g_cfg.intensity;
            char *save_kv = NULL;
            for (char *kv = strtok_r(spec, ",", &save_kv);
                 kv != NULL;
                 kv = strtok_r(NULL, ",", &save_kv)) {
                while (*kv == ' ' || *kv == '\t') kv++;
                char *eq = strchr(kv, '=');
                if (!eq) continue;
                *eq = '\0';
                char *val_str = eq + 1;
                while (*val_str == ' ' || *val_str == '\t') val_str++;
                if (strcmp(kv, "ease") == 0) {
                    if (strcmp(val_str, "ease_in") == 0) seg->ease_mode = 1;
                    else if (strcmp(val_str, "ease_out") == 0) seg->ease_mode = 2;
                    else if (strcmp(val_str, "hold") == 0) seg->ease_mode = 3;
                    else seg->ease_mode = 0;
                    continue;
                }
                char *tilde = strchr(val_str, '~');
                double v_start = 0.0, v_end = 0.0;
                int valid = 0;
                if (tilde) {
                    *tilde = '\0';
                    char *end_a = NULL, *end_b = NULL;
                    v_start = strtod(val_str, &end_a);
                    v_end = strtod(tilde + 1, &end_b);
                    if (end_a != val_str && end_b != tilde + 1) {
                        valid = 1;
                    }
                } else {
                    char *end_v = NULL;
                    v_start = strtod(val_str, &end_v);
                    if (end_v != val_str) {
                        v_end = v_start;
                        valid = 1;
                    }
                }
                if (!valid) continue;

                if (strcmp(kv, "seed") == 0) {
                    seg->cfg.seed = (uint64_t)v_start;
                    continue;
                }
                const CorruFieldMeta *f = corru_find_field(kv);
                if (!f) continue;

                v_start = clamp_d(v_start, f->lo, f->hi);
                v_end = clamp_d(v_end, f->lo, f->hi);
                double *base_ptr = (double *)((char *)&seg->cfg + f->offset);
                *base_ptr = v_start;

                if (seg->num_overrides < CORRU_MAX_SEG_FIELDS) {
                    CorruSegField *ov = &seg->overrides[seg->num_overrides++];
                    ov->offset = f->offset;
                    ov->val_start = v_start;
                    ov->val_end = v_end;
                }
            }
        }
    }
    free(copy);
}

static void corru_parse_mosh_cuts(const char *env_str) {
    g_num_mosh_cuts = 0;
    if (!env_str || !*env_str) return;
    char *copy = strdup(env_str);
    if (!copy) return;

    char *save_tok = NULL;
    for (char *tok = strtok_r(copy, ",", &save_tok);
         tok != NULL && g_num_mosh_cuts < CORRU_MAX_MOSH_CUTS;
         tok = strtok_r(NULL, ",", &save_tok)) {
        while (*tok == ' ' || *tok == '\t') tok++;
        if (!*tok) continue;
        char *colon = strchr(tok, ':');
        double t_sec = -1.0;
        double bloom = 0.75;
        if (colon) {
            *colon = '\0';
            char *end_t = NULL;
            t_sec = strtod(tok, &end_t);
            if (end_t == tok) continue;
            char *end_b = NULL;
            double b = strtod(colon + 1, &end_b);
            if (end_b != colon + 1) {
                bloom = clamp_d(b, 0.0, 1.0);
            }
        } else {
            char *end_t = NULL;
            t_sec = strtod(tok, &end_t);
            if (end_t == tok) continue;
        }
        if (t_sec < 0.0 || t_sec > 86400.0) continue;
        MoshCut *cut = &g_mosh_cuts[g_num_mosh_cuts++];
        cut->t_sec = t_sec;
        cut->bloom = bloom;
        cut->bloom_done = 0;
    }
    free(copy);
}

static CorruConfig corru_active_cfg(double t_sec) {
    for (int i = 0; i < g_num_segments; i++) {
        const CorruSegment *seg = &g_segments[i];
        if (t_sec >= seg->start_sec && t_sec < seg->end_sec) {
            CorruConfig out = seg->cfg;
            if (!seg->is_none && seg->num_overrides > 0) {
                double u = (seg->end_sec > seg->start_sec)
                    ? clamp_d((t_sec - seg->start_sec) / (seg->end_sec - seg->start_sec), 0.0, 1.0)
                    : 0.0;
                if (seg->ease_mode == 1) {
                    u = u * u;
                } else if (seg->ease_mode == 2) {
                    u = 1.0 - (1.0 - u) * (1.0 - u);
                } else if (seg->ease_mode == 3) {
                    u = (u >= 0.9999) ? 1.0 : 0.0;
                }
                for (int j = 0; j < seg->num_overrides; j++) {
                    const CorruSegField *ov = &seg->overrides[j];
                    double *ptr = (double *)((char *)&out + ov->offset);
                    *ptr = ov->val_start + (ov->val_end - ov->val_start) * u;
                }
            }
            return out;
        }
    }
    return g_cfg;
}

static double corru_update_video_time(int64_t pts, AVRational tb) {
    if (pts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
        double t = (double)pts * (double)tb.num / (double)tb.den;
        if (t >= 0.0) {
            atomic_store(&g_video_pts_seen, 1);
            atomic_store(&g_cur_video_sec, t);
            return t;
        }
    }
    if (!atomic_load(&g_video_pts_seen)) {
        uint64_t n = atomic_fetch_add(&g_video_frames_fallback, 1);
        double t = (double)n / 30.0;
        atomic_store(&g_cur_video_sec, t);
        return t;
    }
    return atomic_load(&g_cur_video_sec);
}

static double corru_update_audio_time(int nb_samples, int sample_rate) {
    int sr = (sample_rate > 0) ? sample_rate : 48000;
    uint64_t prev = atomic_fetch_add(&g_audio_samples_total, (uint64_t)(nb_samples > 0 ? nb_samples : 0));
    double t = (double)prev / (double)sr;
    atomic_store(&g_cur_audio_sec, t);
    return t;
}

static void corru_init_impl(void) {
    g_cfg.seed = env_u64("CORRU_SEED", 0x434f525255ULL);
    g_cfg.intensity = env_double("CORRU_INTENSITY", 1.0, 0.0, 4.0);
    g_cfg.chroma_shift = env_double("CORRU_CHROMA_SHIFT", 0.0, 0.0, 2.0);
    g_cfg.luma_quant = env_double("CORRU_LUMA_QUANT", 0.0, 0.0, 1.0);
    g_cfg.color_matrix = env_double("CORRU_COLOR_MATRIX", 0.0, 0.0, 2.0);
    g_cfg.slice_jitter = env_double("CORRU_SLICE_JITTER", 0.0, 0.0, 2.0);
    g_cfg.temporal_echo = env_double("CORRU_TEMPORAL_ECHO", 0.0, 0.0, 1.0);
    g_cfg.bitplane_rot = env_double("CORRU_BITPLANE_ROT", 0.0, 0.0, 1.0);
    g_cfg.block_scramble = env_double("CORRU_BLOCK_SCRAMBLE", 0.0, 0.0, 1.0);
    g_cfg.scanline_tear = env_double("CORRU_SCANLINE_TEAR", 0.0, 0.0, 1.0);
    g_cfg.frame_chaos = env_double("CORRU_FRAME_CHAOS", 0.0, 0.0, 1.0);
    g_cfg.header_pts = env_double("CORRU_HEADER_PTS", 0.0, 0.0, 1.0);
    g_cfg.header_meta = env_double("CORRU_HEADER_META", 0.0, 0.0, 1.0);
    g_cfg.audio_drift = env_double("CORRU_AUDIO_DRIFT", 0.0, 0.0, 2.0);
    g_cfg.audio_crush = env_double("CORRU_AUDIO_CRUSH", 0.0, 0.0, 1.0);
    g_cfg.audio_stutter = env_double("CORRU_AUDIO_STUTTER", 0.0, 0.0, 1.0);
    g_cfg.audio_feedback = env_double("CORRU_AUDIO_FEEDBACK", 0.0, 0.0, 1.0);
    g_cfg.audio_fold = env_double("CORRU_AUDIO_FOLD", 0.0, 0.0, 1.0);
    g_cfg.audio_stereo = env_double("CORRU_AUDIO_STEREO", 0.0, 0.0, 1.0);
    g_cfg.audio_pitch = env_double("CORRU_AUDIO_PITCH", 0.0, 0.0, 1.0);
    g_cfg.packet_nibble = env_double("CORRU_PACKET_NIBBLE", 0.0, 0.0, 1.0);
    g_cfg.chroma_swap = env_double("CORRU_CHROMA_SWAP", 0.0, 0.0, 1.0);
    g_cfg.feedback_trail = env_double("CORRU_FEEDBACK_TRAIL", 0.0, 0.0, 1.0);
    g_cfg.edge_ring = env_double("CORRU_EDGE_RING", 0.0, 0.0, 1.0);
    g_cfg.pixel_melt = env_double("CORRU_PIXEL_MELT", 0.0, 0.0, 1.0);
    g_cfg.interlace_hell = env_double("CORRU_INTERLACE_HELL", 0.0, 0.0, 1.0);
    g_cfg.audio_robot = env_double("CORRU_AUDIO_ROBOT", 0.0, 0.0, 1.0);
    g_cfg.audio_reverse = env_double("CORRU_AUDIO_REVERSE", 0.0, 0.0, 1.0);
    g_cfg.audio_clip = env_double("CORRU_AUDIO_CLIP", 0.0, 0.0, 1.0);
    g_cfg.demux_rot = env_double("CORRU_DEMUX_ROT", 0.0, 0.0, 1.0);
    g_cfg.decode_skip = env_double("CORRU_DECODE_SKIP", 0.0, 0.0, 1.0);
    g_cfg.nal_smash = env_double("CORRU_NAL_SMASH", 0.0, 0.0, 1.0);
    g_cfg.ref_desync = env_double("CORRU_REF_DESYNC", 0.0, 0.0, 1.0);
    g_cfg.bitstream_chop = env_double("CORRU_BITSTREAM_CHOP", 0.0, 0.0, 1.0);
    g_cfg.mem_poison = env_double("CORRU_MEM_POISON", 0.0, 0.0, 1.0);
    g_cfg.datamosh = env_double("CORRU_DATAMOSH", 0.0, 0.0, 1.0);
    g_cfg.mosh_cut = env_double("CORRU_MOSH_CUT", -1.0, -1.0, 86400.0);
    g_cfg.verbose = (int)env_u64("CORRU_VERBOSE", 0);
    corru_parse_segments(getenv("CORRU_SEGMENTS"));
    corru_parse_mosh_cuts(getenv("CORRU_MOSH_CUTS"));
    g_audio_rng = g_cfg.seed ^ 0x9e3779b97f4a7c15ULL;
    if (g_audio_rng == 0) g_audio_rng = 0x434f525255ULL;
    g_chaos_rng = g_cfg.seed ^ 0x517cc1b727220a95ULL;
    if (g_chaos_rng == 0) g_chaos_rng = 0x434f525255ULL;
    g_decode_rng = g_cfg.seed ^ 0x9e3779b97f4a7c15ULL;
    if (g_decode_rng == 0) g_decode_rng = 0x434f525255ULL;
    g_ref_rng = g_cfg.seed ^ 0x726566646573796eULL;
    if (g_ref_rng == 0) g_ref_rng = 0x434f525255ULL;
    for (size_t i = 0; i < AUDIO_MAX_CH; i++) {
        g_clip_sub_sign[i] = 1.0f;
    }

    for (int i = 0; i < TIMING_TABLE_CAP; i++) {
        g_timing_table[i].prev_dts = AV_NOPTS_VALUE;
        g_timing_table[i].prev_frame_pts = AV_NOPTS_VALUE;
    }

    real_sws_scale = dlsym(RTLD_NEXT, "sws_scale");
    real_sws_setColorspaceDetails = dlsym(RTLD_NEXT, "sws_setColorspaceDetails");
    real_sws_getContext = dlsym(RTLD_NEXT, "sws_getContext");
    real_sws_getCachedContext = dlsym(RTLD_NEXT, "sws_getCachedContext");
    real_sws_freeContext = dlsym(RTLD_NEXT, "sws_freeContext");
    real_sws_free_context = dlsym(RTLD_NEXT, "sws_free_context");

    real_swr_convert = dlsym(RTLD_NEXT, "swr_convert");
    real_swr_convert_frame = dlsym(RTLD_NEXT, "swr_convert_frame");
    real_swr_alloc_set_opts2 = dlsym(RTLD_NEXT, "swr_alloc_set_opts2");
    real_swr_free = dlsym(RTLD_NEXT, "swr_free");

    real_avcodec_send_frame = dlsym(RTLD_NEXT, "avcodec_send_frame");
    real_avcodec_receive_packet = dlsym(RTLD_NEXT, "avcodec_receive_packet");
    real_avcodec_receive_frame = dlsym(RTLD_NEXT, "avcodec_receive_frame");
    real_avformat_write_header = dlsym(RTLD_NEXT, "avformat_write_header");
    real_av_read_frame = dlsym(RTLD_NEXT, "av_read_frame");

    fn_av_opt_get_int = dlsym(RTLD_DEFAULT, "av_opt_get_int");
    fn_av_opt_get_pixel_fmt = dlsym(RTLD_DEFAULT, "av_opt_get_pixel_fmt");
    fn_av_opt_get_sample_fmt = dlsym(RTLD_DEFAULT, "av_opt_get_sample_fmt");
    fn_av_frame_is_writable = dlsym(RTLD_DEFAULT, "av_frame_is_writable");
    fn_av_frame_make_writable = dlsym(RTLD_DEFAULT, "av_frame_make_writable");
    fn_av_frame_clone = dlsym(RTLD_DEFAULT, "av_frame_clone");
    fn_av_frame_ref = dlsym(RTLD_DEFAULT, "av_frame_ref");
    fn_av_frame_unref = dlsym(RTLD_DEFAULT, "av_frame_unref");
    fn_av_frame_free = dlsym(RTLD_DEFAULT, "av_frame_free");
    fn_av_packet_make_writable = dlsym(RTLD_DEFAULT, "av_packet_make_writable");
    fn_av_grow_packet = dlsym(RTLD_DEFAULT, "av_grow_packet");
    fn_av_dict_set = dlsym(RTLD_DEFAULT, "av_dict_set");

    if (g_cfg.verbose) {
        fprintf(stderr,
                "[corru] init seed=0x%llx intensity=%.2f chroma=%.2f luma=%.2f "
                "cmatrix=%.2f jitter=%.2f echo=%.2f bprot=%.2f blkscr=%.2f tear=%.2f "
                "fchaos=%.2f hpts=%.2f hmeta=%.2f audio=%.2f acrush=%.2f "
                "astutter=%.2f afb=%.2f afold=%.2f astereo=%.2f apitch=%.2f pkt=%.2f "
                "cswap=%.2f ftrail=%.2f ering=%.2f pmelt=%.2f ihell=%.2f "
                "arobot=%.2f arev=%.2f aclip=%.2f drot=%.2f dskip=%.2f\n",
                (unsigned long long)g_cfg.seed, g_cfg.intensity,
                g_cfg.chroma_shift, g_cfg.luma_quant, g_cfg.color_matrix,
                g_cfg.slice_jitter, g_cfg.temporal_echo, g_cfg.bitplane_rot,
                g_cfg.block_scramble, g_cfg.scanline_tear, g_cfg.frame_chaos,
                g_cfg.header_pts, g_cfg.header_meta, g_cfg.audio_drift,
                g_cfg.audio_crush, g_cfg.audio_stutter,
                g_cfg.audio_feedback, g_cfg.audio_fold, g_cfg.audio_stereo,
                g_cfg.audio_pitch, g_cfg.packet_nibble,
                g_cfg.chroma_swap, g_cfg.feedback_trail, g_cfg.edge_ring,
                g_cfg.pixel_melt, g_cfg.interlace_hell, g_cfg.audio_robot,
                g_cfg.audio_reverse, g_cfg.audio_clip, g_cfg.demux_rot,
                g_cfg.decode_skip);
    }
}

static inline void corru_ensure_init(void) {
    pthread_once(&g_init_once, corru_init_impl);
}

/* -------------------------------------------------------------------------- */
/* Context Tracking                                                           */
/* -------------------------------------------------------------------------- */

static void track_sws(struct SwsContext *ctx, int dst_w, int dst_h, int dst_fmt) {
    if (!ctx) return;
    pthread_mutex_lock(&g_ctx_mutex);
    int free_idx = -1;
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_sws_table[i].ctx == ctx) {
            g_sws_table[i].dst_w = dst_w;
            g_sws_table[i].dst_h = dst_h;
            g_sws_table[i].dst_fmt = dst_fmt;
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
        if (free_idx < 0 && g_sws_table[i].ctx == NULL) {
            free_idx = i;
        }
    }
    if (free_idx >= 0) {
        g_sws_table[free_idx].ctx = ctx;
        g_sws_table[free_idx].dst_w = dst_w;
        g_sws_table[free_idx].dst_h = dst_h;
        g_sws_table[free_idx].dst_fmt = dst_fmt;
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static void untrack_sws(struct SwsContext *ctx) {
    if (!ctx) return;
    pthread_mutex_lock(&g_ctx_mutex);
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_sws_table[i].ctx == ctx) {
            g_sws_table[i].ctx = NULL;
            break;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static int lookup_sws(struct SwsContext *ctx, int *dst_w, int *dst_h, int *dst_fmt) {
    if (!ctx) return 0;
    pthread_mutex_lock(&g_ctx_mutex);
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_sws_table[i].ctx == ctx) {
            *dst_w = g_sws_table[i].dst_w;
            *dst_h = g_sws_table[i].dst_h;
            *dst_fmt = g_sws_table[i].dst_fmt;
            pthread_mutex_unlock(&g_ctx_mutex);
            return 1;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);

    if (fn_av_opt_get_int && fn_av_opt_get_pixel_fmt) {
        int64_t w = 0, h = 0;
        enum AVPixelFormat fmt = AV_PIX_FMT_NONE;
        if (fn_av_opt_get_int(ctx, "dstw", 0, &w) == 0 &&
            fn_av_opt_get_int(ctx, "dsth", 0, &h) == 0 &&
            fn_av_opt_get_pixel_fmt(ctx, "dst_format", 0, &fmt) == 0 &&
            w > 0 && h > 0) {
            *dst_w = (int)w;
            *dst_h = (int)h;
            *dst_fmt = (int)fmt;
            track_sws(ctx, *dst_w, *dst_h, *dst_fmt);
            return 1;
        }
    }
    return 0;
}

static void track_swr(struct SwrContext *ctx, enum AVSampleFormat fmt, int channels, int rate) {
    if (!ctx) return;
    pthread_mutex_lock(&g_ctx_mutex);
    int free_idx = -1;
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_swr_table[i].ctx == ctx) {
            g_swr_table[i].out_fmt = fmt;
            g_swr_table[i].out_channels = channels;
            g_swr_table[i].out_rate = rate;
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
        if (free_idx < 0 && g_swr_table[i].ctx == NULL) {
            free_idx = i;
        }
    }
    if (free_idx >= 0) {
        g_swr_table[free_idx].ctx = ctx;
        g_swr_table[free_idx].out_fmt = fmt;
        g_swr_table[free_idx].out_channels = channels;
        g_swr_table[free_idx].out_rate = rate;
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static void untrack_swr(struct SwrContext *ctx) {
    if (!ctx) return;
    pthread_mutex_lock(&g_ctx_mutex);
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_swr_table[i].ctx == ctx) {
            g_swr_table[i].ctx = NULL;
            break;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static int lookup_swr(struct SwrContext *ctx, enum AVSampleFormat *fmt, int *channels, int *out_rate) {
    if (!ctx) return 0;
    pthread_mutex_lock(&g_ctx_mutex);
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_swr_table[i].ctx == ctx) {
            *fmt = g_swr_table[i].out_fmt;
            *channels = g_swr_table[i].out_channels;
            if (out_rate) *out_rate = g_swr_table[i].out_rate > 0 ? g_swr_table[i].out_rate : 48000;
            pthread_mutex_unlock(&g_ctx_mutex);
            return 1;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);

    if (fn_av_opt_get_sample_fmt && fn_av_opt_get_int) {
        enum AVSampleFormat sfmt = AV_SAMPLE_FMT_NONE;
        int64_t ch = 0;
        int64_t osr = 48000;
        if (fn_av_opt_get_sample_fmt(ctx, "osf", 0, &sfmt) == 0 &&
            fn_av_opt_get_int(ctx, "och", 0, &ch) == 0 &&
            sfmt != AV_SAMPLE_FMT_NONE && ch > 0) {
            if (fn_av_opt_get_int(ctx, "osr", 0, &osr) != 0 || osr <= 0) osr = 48000;
            *fmt = sfmt;
            *channels = (int)ch;
            if (out_rate) *out_rate = (int)osr;
            track_swr(ctx, sfmt, (int)ch, (int)osr);
            return 1;
        }
    }
    return 0;
}

static TimingTracked *get_timing_slot(AVCodecContext *avctx) {
    if (!avctx) return NULL;
    int free_idx = -1;
    for (int i = 0; i < TIMING_TABLE_CAP; i++) {
        if (g_timing_table[i].avctx == avctx) {
            return &g_timing_table[i];
        }
        if (free_idx < 0 && g_timing_table[i].avctx == NULL) {
            free_idx = i;
        }
    }
    if (free_idx < 0) free_idx = 0;
    g_timing_table[free_idx].avctx = avctx;
    g_timing_table[free_idx].prev_dts = AV_NOPTS_VALUE;
    g_timing_table[free_idx].prev_frame_pts = AV_NOPTS_VALUE;
    g_timing_table[free_idx].pkt_count = 0;
    return &g_timing_table[free_idx];
}

static int video_hooks_enabled(const CorruConfig *cfg) {
    if (!cfg || cfg->intensity <= 0.0) return 0;
    return cfg->chroma_shift > 0.0 || cfg->luma_quant > 0.0 ||
           cfg->slice_jitter > 0.0 || cfg->temporal_echo > 0.0 ||
           cfg->bitplane_rot > 0.0 || cfg->block_scramble > 0.0 ||
           cfg->scanline_tear > 0.0 || cfg->chroma_swap > 0.0 ||
           cfg->feedback_trail > 0.0 || cfg->edge_ring > 0.0 ||
           cfg->pixel_melt > 0.0 || cfg->interlace_hell > 0.0 ||
           cfg->mem_poison > 0.0;
}

/* -------------------------------------------------------------------------- */
/* Video Effects                                                              */
/* -------------------------------------------------------------------------- */

static int is_supported_8bit_pixfmt(int pix_fmt) {
    switch (pix_fmt) {
    case AV_PIX_FMT_NONE:
    case AV_PIX_FMT_YUV420P:
    case AV_PIX_FMT_YUVJ420P:
    case AV_PIX_FMT_YUV422P:
    case AV_PIX_FMT_YUVJ422P:
    case AV_PIX_FMT_YUV444P:
    case AV_PIX_FMT_YUVJ444P:
    case AV_PIX_FMT_NV12:
    case AV_PIX_FMT_NV21:
    case AV_PIX_FMT_GRAY8:
    case AV_PIX_FMT_RGB24:
    case AV_PIX_FMT_BGR24:
    case AV_PIX_FMT_RGBA:
    case AV_PIX_FMT_BGRA:
    case AV_PIX_FMT_ARGB:
    case AV_PIX_FMT_ABGR:
        return 1;
    default:
        return 0;
    }
}

static void get_plane_dims(int pix_fmt, int width, int height, int plane,
                           int stride, int *out_w, int *out_h) {
    if (plane == 0) {
        int bpp = 1;
        if (pix_fmt == AV_PIX_FMT_RGB24 || pix_fmt == AV_PIX_FMT_BGR24) bpp = 3;
        else if (pix_fmt == AV_PIX_FMT_RGBA || pix_fmt == AV_PIX_FMT_BGRA ||
                 pix_fmt == AV_PIX_FMT_ARGB || pix_fmt == AV_PIX_FMT_ABGR) bpp = 4;
        int w = (width > 0) ? width * bpp : stride;
        if (w > stride) w = stride;
        *out_w = w;
        *out_h = height;
        return;
    }

    /* Chroma planes (plane 1 or 2) */
    switch (pix_fmt) {
    case AV_PIX_FMT_YUV420P:
    case AV_PIX_FMT_YUVJ420P:
        *out_w = (width > 0) ? (width + 1) / 2 : stride;
        *out_h = (height + 1) / 2;
        break;
    case AV_PIX_FMT_YUV422P:
    case AV_PIX_FMT_YUVJ422P:
        *out_w = (width > 0) ? (width + 1) / 2 : stride;
        *out_h = height;
        break;
    case AV_PIX_FMT_YUV444P:
    case AV_PIX_FMT_YUVJ444P:
        *out_w = (width > 0) ? width : stride;
        *out_h = height;
        break;
    case AV_PIX_FMT_NV12:
    case AV_PIX_FMT_NV21:
        if (plane == 1) {
            *out_w = (width > 0) ? width : stride;
            *out_h = (height + 1) / 2;
        } else {
            *out_w = 0;
            *out_h = 0;
        }
        break;
    case AV_PIX_FMT_NONE:
        /* Conservative lower bound when format is unknown */
        *out_w = stride;
        *out_h = height / 2;
        break;
    default:
        *out_w = 0;
        *out_h = 0;
        break;
    }
    if (*out_w > stride) *out_w = stride;
}

static void apply_slice_jitter_plane(uint8_t *plane, int stride, int w, int h,
                                     double strength, uint64_t *rng) {
    if (!plane || w < 16 || h < 4 || stride < w || strength <= 0.0) return;
    int max_shift = (int)ceil(strength * 18.0);
    if (max_shift > w / 4) max_shift = w / 4;
    if (max_shift < 1) return;

    int band_h = 4 + (int)(xorshift64(rng) % 16);
    int cur_shift = 0;

    for (int y = 0; y < h; y++) {
        if (y % band_h == 0) {
            band_h = 4 + (int)(xorshift64(rng) % 20);
            uint64_t r = xorshift64(rng);
            if ((r % 1000u) < (uint64_t)(strength * 550.0)) {
                int mag = 1 + (int)(xorshift64(rng) % (uint64_t)max_shift);
                cur_shift = ((r >> 8) & 1u) ? mag : -mag;
            } else {
                cur_shift = 0;
            }
        }
        if (cur_shift == 0) continue;

        uint8_t *row = plane + (size_t)y * (size_t)stride;
        if (cur_shift > 0) {
            int s = cur_shift;
            memmove(row + s, row, (size_t)(w - s));
        } else {
            int s = -cur_shift;
            memmove(row, row + s, (size_t)(w - s));
        }
    }
}

static void apply_luma_quant_plane(uint8_t *plane, int stride, int w, int h,
                                   double strength, uint64_t *rng) {
    if (!plane || w <= 0 || h <= 0 || stride < w || strength <= 0.0) return;

    int shift_bits = 1 + (int)floor(strength * 4.5);
    if (shift_bits < 1) shift_bits = 1;
    if (shift_bits > 5) shift_bits = 5;
    uint8_t mask = (uint8_t)(0xFFu << shift_bits);
    int half_step = 1 << (shift_bits - 1);
    int dither_amp = (int)(strength * 8.0);
    double mix = clamp_d(strength * 0.95, 0.0, 1.0);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            int val = row[x];
            int q = (val & mask) + half_step;
            if (dither_amp > 0) {
                int n = (int)(xorshift64(rng) % (uint64_t)(2 * dither_amp + 1)) - dither_amp;
                q += n;
            }
            int blended = (int)((1.0 - mix) * val + mix * q);
            row[x] = clamp_u8(blended);
        }
    }
}

static void apply_chroma_shift_plane(uint8_t *plane, int stride, int w, int h,
                                     double strength, int dir, uint64_t frame_id,
                                     uint64_t *rng) {
    if (!plane || w < 8 || h < 2 || stride < w || strength <= 0.0) return;

    int dx = (int)lrint(strength * 14.0) * dir;
    if (dx > w / 4) dx = w / 4;
    if (dx < -w / 4) dx = -w / 4;

    double gain = 1.0 + dir * 0.22 * strength * sin((double)frame_id * 0.09);
    int bias = (int)lrint(dir * 14.0 * strength * cos((double)frame_id * 0.05));
    uint64_t jit_prob = (uint64_t)(strength * 1000.0);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        int row_dx = dx;
        if ((xorshift64(rng) % 1000u) < jit_prob) {
            row_dx += (int)((xorshift64(rng) % 3u)) - 1;
        }
        if (row_dx > 0 && row_dx < w) {
            memmove(row + row_dx, row, (size_t)(w - row_dx));
        } else if (row_dx < 0 && -row_dx < w) {
            int s = -row_dx;
            memmove(row, row + s, (size_t)(w - s));
        }

        for (int x = 0; x < w; x++) {
            int c = (int)row[x] - 128;
            int out = (int)(c * gain) + 128 + bias;
            row[x] = clamp_u8(out);
        }
    }
}

static void apply_temporal_echo_plane(uint8_t *plane, int stride, int w, int h,
                                      double strength) {
    if (!plane || w <= 0 || h <= 0 || stride < w) return;

    size_t needed = (size_t)w * (size_t)h;
    if (needed == 0 || needed > ECHO_MAX_BYTES) return;

    double alpha = clamp_d(strength * 0.72, 0.0, 0.78);
    double inv_alpha = 1.0 - alpha;

    pthread_mutex_lock(&g_echo_mutex);
    if (needed > g_echo_cap) {
        uint8_t *nb = realloc(g_echo_buf, needed);
        if (!nb) {
            pthread_mutex_unlock(&g_echo_mutex);
            return;
        }
        g_echo_buf = nb;
        g_echo_cap = needed;
        g_echo_valid_len = 0;
    }

    if (g_echo_valid_len == needed) {
        for (int y = 0; y < h; y++) {
            uint8_t *row = plane + (size_t)y * (size_t)stride;
            uint8_t *erow = g_echo_buf + (size_t)y * (size_t)w;
            for (int x = 0; x < w; x++) {
                int sx = (x > 1) ? x - 2 : x;
                int v = (int)(inv_alpha * row[x] + alpha * erow[sx]);
                uint8_t cv = clamp_u8(v);
                row[x] = cv;
                erow[x] = cv;
            }
        }
    } else {
        for (int y = 0; y < h; y++) {
            memcpy(g_echo_buf + (size_t)y * (size_t)w,
                   plane + (size_t)y * (size_t)stride, (size_t)w);
        }
        g_echo_valid_len = needed;
    }
    pthread_mutex_unlock(&g_echo_mutex);
}

static void apply_bitplane_rot_plane(uint8_t *plane, int stride, int w, int h,
                                     double strength, uint64_t frame_id,
                                     uint64_t *rng) {
    if (!plane || w <= 0 || h <= 0 || stride < w || strength <= 0.0) return;

    int solar_thresh = 256 - (int)(strength * 180.0);
    if (solar_thresh < 64) solar_thresh = 64;
    uint8_t solar_xor = (uint8_t)(0x80u | ((frame_id & 1u) ? 0x40u : 0x20u));
    uint8_t rot_masks[4] = {0x15u, 0x2Au, 0x0Fu, 0x33u};
    uint8_t keep_mask = (strength > 0.7) ? 0xF3u : 0xFFu;
    int band_h = 6 + (int)(xorshift64(rng) % 18);
    int band_mode = 0;
    uint8_t band_mask = 0;
    uint32_t pix_prob = (uint32_t)(strength * 180.0);

    for (int y = 0; y < h; y++) {
        if (y % band_h == 0) {
            band_h = 4 + (int)(xorshift64(rng) % 24);
            uint64_t r = xorshift64(rng);
            if ((r % 1000u) < (uint64_t)(strength * 650.0)) {
                band_mode = 1 + (int)((r >> 8) % 2u);
                band_mask = rot_masks[(r >> 16) & 3u];
            } else {
                band_mode = 0;
                band_mask = 0;
            }
        }

        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            uint8_t v = row[x];
            if (v >= solar_thresh) {
                v ^= solar_xor;
            }
            if (band_mode == 1) {
                v = (uint8_t)((v & keep_mask) ^ band_mask);
            } else if (band_mode == 2 && ((x + y) & 3) == 0) {
                v ^= (uint8_t)(band_mask << 1);
            }
            if (pix_prob > 0 && (xorshift64(rng) % 1000u) < pix_prob) {
                v ^= (uint8_t)(1u << (xorshift64(rng) % 7u));
            }
            row[x] = v;
        }
    }
}

static void apply_block_scramble_plane(uint8_t *plane, int stride, int w, int h,
                                       double strength, int max_bs,
                                       uint64_t *rng) {
    if (!plane || w < 32 || h < 32 || stride < w) return;

    int bs = (strength > 0.45 && max_bs >= 16) ? 16 : 8;
    if (bs > max_bs) bs = max_bs;
    if (bs < 8) bs = 8;

    int cols = w / bs;
    int rows = h / bs;
    if (cols < 2 || rows < 2) return;

    double f_swaps = strength * (double)(cols * rows) * 0.28;
    int n_swaps = (int)f_swaps;
    double frac = f_swaps - (double)n_swaps;
    if ((double)(xorshift64(rng) % 1000u) / 1000.0 < frac) n_swaps++;
    if (n_swaps > 512) n_swaps = 512;

    uint8_t tmp[16];
    for (int i = 0; i < n_swaps; i++) {
        int bx1 = (int)(xorshift64(rng) % (uint64_t)cols);
        int by1 = (int)(xorshift64(rng) % (uint64_t)rows);
        int dx = (int)(xorshift64(rng) % 9u) - 4;
        int dy = (int)(xorshift64(rng) % 7u) - 3;
        int bx2 = bx1 + dx;
        int by2 = by1 + dy;
        if (bx2 < 0) bx2 = 0;
        if (bx2 >= cols) bx2 = cols - 1;
        if (by2 < 0) by2 = 0;
        if (by2 >= rows) by2 = rows - 1;
        if (bx1 == bx2 && by1 == by2) continue;

        uint8_t *p1 = plane + (size_t)(by1 * bs) * (size_t)stride + (size_t)(bx1 * bs);
        uint8_t *p2 = plane + (size_t)(by2 * bs) * (size_t)stride + (size_t)(bx2 * bs);
        for (int r = 0; r < bs; r++) {
            memcpy(tmp, p1 + (size_t)r * (size_t)stride, (size_t)bs);
            memcpy(p1 + (size_t)r * (size_t)stride, p2 + (size_t)r * (size_t)stride, (size_t)bs);
            memcpy(p2 + (size_t)r * (size_t)stride, tmp, (size_t)bs);
        }
    }
}

static void apply_scanline_tear_plane(uint8_t *plane, int stride, int w, int h,
                                      double strength, uint64_t frame_id,
                                      uint64_t *rng) {
    if (!plane || w < 16 || h < 8 || stride < w) return;

    int max_shift = w / 3;
    if (max_shift > 256) max_shift = 256;
    if (max_shift < 2) return;

    double phase = (double)frame_id * 0.41 + (double)(xorshift64(rng) % 100u) * 0.015;
    double freq = 0.035 + strength * 0.11;
    double amp = strength * 32.0;
    int tear_row_mod = 13 + (int)(xorshift64(rng) % 19u);
    int tear_active = 0;
    int tear_shift = 0;

    uint8_t tmp[256];
    for (int y = 0; y < h; y++) {
        if (y % tear_row_mod == 0) {
            uint64_t r = xorshift64(rng);
            if ((r % 1000u) < (uint64_t)(strength * 450.0)) {
                tear_active = 2 + (int)(r % 6u);
                int mag = 1 + (int)((r >> 8) % (uint64_t)max_shift);
                tear_shift = ((r >> 16) & 1u) ? mag : -mag;
            }
        }

        int shift = (int)(sin((double)y * freq + phase) * amp);
        if (tear_active > 0) {
            shift += tear_shift;
            tear_active--;
        }
        if (shift > max_shift) shift = max_shift;
        if (shift < -max_shift) shift = -max_shift;
        if (shift == 0) continue;

        uint8_t *row = plane + (size_t)y * (size_t)stride;
        if (shift > 0) {
            int s = shift;
            memcpy(tmp, row + w - s, (size_t)s);
            memmove(row + s, row, (size_t)(w - s));
            memcpy(row, tmp, (size_t)s);
        } else {
            int s = -shift;
            memcpy(tmp, row, (size_t)s);
            memmove(row, row + s, (size_t)(w - s));
            memcpy(row + w - s, tmp, (size_t)s);
        }
    }
}

static void apply_chroma_swap_uv(uint8_t *u_plane, int u_stride, int uw, int uh,
                                 uint8_t *v_plane, int v_stride, int vw, int vh,
                                 const uint8_t *y_plane, int y_stride, int yw, int yh,
                                 double strength, uint64_t frame_id) {
    if (!u_plane || !v_plane || uw <= 0 || uh <= 0 || vw <= 0 || vh <= 0) return;
    int w = (uw < vw) ? uw : vw;
    int h = (uh < vh) ? uh : vh;
    if (u_stride < w || v_stride < w) return;

    double angle = strength * 2.4 + (double)(frame_id % 360u) * 0.02 * strength;
    double ca = cos(angle);
    double sa = sin(angle);
    double swap_mix = (strength > 0.35) ? clamp_d((strength - 0.35) / 0.65, 0.0, 1.0) : 0.0;
    double luma_bleed = (strength > 0.25 && y_plane && yw > 0 && yh > 0 && y_stride >= yw)
                            ? (strength - 0.25) * 0.70
                            : 0.0;

    for (int y = 0; y < h; y++) {
        uint8_t *ur = u_plane + (size_t)y * (size_t)u_stride;
        uint8_t *vr = v_plane + (size_t)y * (size_t)v_stride;
        const uint8_t *yr = NULL;
        if (luma_bleed > 0.0) {
            int sy = (y * yh) / h;
            if (sy >= yh) sy = yh - 1;
            yr = y_plane + (size_t)sy * (size_t)y_stride;
        }
        for (int x = 0; x < w; x++) {
            double u = (double)ur[x] - 128.0;
            double v = (double)vr[x] - 128.0;

            double u_rot = u * ca - v * sa;
            double v_rot = u * sa + v * ca;

            if (swap_mix > 0.0) {
                double u_inv = -v_rot;
                double v_inv = -u_rot;
                u_rot = u_rot * (1.0 - swap_mix) + u_inv * swap_mix;
                v_rot = v_rot * (1.0 - swap_mix) + v_inv * swap_mix;
            }

            if (yr) {
                int sx = (x * yw) / w;
                if (sx >= yw) sx = yw - 1;
                double ln = (double)yr[sx] - 128.0;
                u_rot += ln * luma_bleed * ca;
                v_rot -= ln * luma_bleed * sa;
            }

            ur[x] = clamp_u8((int)lrint(128.0 + u_rot));
            vr[x] = clamp_u8((int)lrint(128.0 + v_rot));
        }
    }
}

static void apply_chroma_swap_nv(uint8_t *uv_plane, int uv_stride, int uvw, int uvh,
                                 const uint8_t *y_plane, int y_stride, int yw, int yh,
                                 double strength, uint64_t frame_id) {
    if (!uv_plane || uvw < 2 || uvh <= 0 || uv_stride < uvw) return;
    double angle = strength * 2.4 + (double)(frame_id % 360u) * 0.02 * strength;
    double ca = cos(angle);
    double sa = sin(angle);
    double luma_bleed = (strength > 0.25 && y_plane && yw > 0 && yh > 0 && y_stride >= yw)
                            ? (strength - 0.25) * 0.70
                            : 0.0;

    for (int y = 0; y < uvh; y++) {
        uint8_t *row = uv_plane + (size_t)y * (size_t)uv_stride;
        const uint8_t *yr = NULL;
        if (luma_bleed > 0.0) {
            int sy = (y * yh) / uvh;
            if (sy >= yh) sy = yh - 1;
            yr = y_plane + (size_t)sy * (size_t)y_stride;
        }
        for (int x = 0; x + 1 < uvw; x += 2) {
            double u = (double)row[x] - 128.0;
            double v = (double)row[x + 1] - 128.0;
            double u_rot = u * ca - v * sa;
            double v_rot = u * sa + v * ca;
            if (yr) {
                int sx = (x * yw) / uvw;
                if (sx >= yw) sx = yw - 1;
                double ln = (double)yr[sx] - 128.0;
                u_rot += ln * luma_bleed * ca;
                v_rot -= ln * luma_bleed * sa;
            }
            row[x] = clamp_u8((int)lrint(128.0 + u_rot));
            row[x + 1] = clamp_u8((int)lrint(128.0 + v_rot));
        }
    }
}

static void apply_feedback_trail_plane(uint8_t *plane, int stride, int w, int h,
                                       double strength, uint64_t frame_id) {
    if (!plane || w <= 0 || h <= 0 || stride < w) return;
    size_t needed = (size_t)w * (size_t)h;
    if (needed == 0 || needed > ECHO_MAX_BYTES) return;

    int dx = (int)lrint(strength * 6.0 * cos((double)frame_id * 0.05));
    int dy = (int)lrint(strength * 5.0 * sin((double)frame_id * 0.04));
    double decay = 0.35 + 0.62 * strength;
    double blend = clamp_d(strength * 0.88, 0.0, 0.88);

    pthread_mutex_lock(&g_trail_mutex);
    if (needed > g_trail_cap) {
        uint8_t *nb = realloc(g_trail_buf, needed);
        if (!nb) {
            pthread_mutex_unlock(&g_trail_mutex);
            return;
        }
        g_trail_buf = nb;
        g_trail_cap = needed;
        g_trail_valid_len = 0;
    }

    if (g_trail_valid_len == needed) {
        int y_start = (dy >= 0) ? (h - 1) : 0;
        int y_end = (dy >= 0) ? -1 : h;
        int y_step = (dy >= 0) ? -1 : 1;
        int x_start = (dx >= 0) ? (w - 1) : 0;
        int x_end = (dx >= 0) ? -1 : w;
        int x_step = (dx >= 0) ? -1 : 1;

        for (int y = y_start; y != y_end; y += y_step) {
            int py = y - dy;
            if (py < 0) py = 0;
            if (py >= h) py = h - 1;
            uint8_t *row = plane + (size_t)y * (size_t)stride;
            uint8_t *trow_dst = g_trail_buf + (size_t)y * (size_t)w;
            const uint8_t *trow_src = g_trail_buf + (size_t)py * (size_t)w;

            for (int x = x_start; x != x_end; x += x_step) {
                int px = x - dx;
                if (px < 0) px = 0;
                if (px >= w) px = w - 1;
                double cur = (double)row[x];
                double prev = (double)trow_src[px];
                double bw = prev / 255.0;
                bw = bw * bw;
                double persisted = prev * (0.45 + 0.52 * bw) * decay;
                double next_t = (cur > persisted) ? cur : persisted;
                double out_v = cur * (1.0 - blend) + next_t * blend;
                trow_dst[x] = clamp_u8((int)lrint(next_t));
                row[x] = clamp_u8((int)lrint(out_v));
            }
        }
    } else {
        for (int y = 0; y < h; y++) {
            memcpy(g_trail_buf + (size_t)y * (size_t)w,
                   plane + (size_t)y * (size_t)stride, (size_t)w);
        }
        g_trail_valid_len = needed;
    }
    pthread_mutex_unlock(&g_trail_mutex);
}

static void apply_edge_ring_plane(uint8_t *plane, int stride, int w, int h,
                                  double strength, uint64_t frame_id) {
    if (!plane || w < 8 || h < 8 || stride < w) return;
    if (w > 8192) return;

    uint8_t row_copy[8192];
    double edge_gain = strength * 1.15;
    double ring_gain = strength * 0.70;
    double dc_scale = strength * 40.0;

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        memcpy(row_copy, row, (size_t)w);
        int by = y >> 3;
        int y_bound = ((y & 7) == 0);

        for (int x = 0; x < w; x++) {
            int bx = x >> 3;
            uint64_t bh = ((uint64_t)bx * 73856093ULL) ^ ((uint64_t)by * 19349663ULL) ^
                          (frame_id * 83492791ULL) ^ g_cfg.seed;
            bh ^= bh >> 13;
            int block_dc = (int)(((double)((bh & 0xFFu)) / 127.5 - 1.0) * dc_scale);
            if (y_bound || (x & 7) == 0) {
                block_dc += (bh & 0x100u) ? (int)(strength * 28.0) : -(int)(strength * 28.0);
            }

            int l2 = row_copy[(x >= 2) ? (x - 2) : 0];
            int r2 = row_copy[(x + 2 < w) ? (x + 2) : (w - 1)];
            int l4 = row_copy[(x >= 4) ? (x - 4) : 0];
            int r4 = row_copy[(x + 4 < w) ? (x + 4) : (w - 1)];
            int c = row_copy[x];

            int edge = 2 * c - l2 - r2;
            int ring = (l2 + r2) - (l4 + r4);
            int out = c + (int)(edge * edge_gain) - (int)(ring * ring_gain) + block_dc;
            row[x] = clamp_u8(out);
        }
    }
}

static void apply_pixel_melt_plane(uint8_t *plane, int stride, int w, int h,
                                   double strength, uint64_t *rng) {
    if (!plane || w <= 0 || h < 2 || stride < w) return;

    int thresh = 248 - (int)(strength * 216.0);
    if (thresh < 24) thresh = 24;
    double max_drip = clamp_d(strength * 0.96, 0.0, 0.96);

    for (int y = 1; y < h; y++) {
        uint8_t *prev = plane + (size_t)(y - 1) * (size_t)stride;
        uint8_t *cur = plane + (size_t)y * (size_t)stride;
        int x_shift = 0;
        if (strength > 0.30 && (xorshift64(rng) % 100u) < (uint64_t)(strength * 35.0)) {
            x_shift = (xorshift64(rng) & 1u) ? 1 : -1;
        }
        for (int x = 0; x < w; x++) {
            int sx = x + x_shift;
            if (sx < 0) sx = 0;
            if (sx >= w) sx = w - 1;
            uint8_t p = prev[sx];
            if ((int)p > thresh && p > cur[x]) {
                double alpha = max_drip * ((double)p / 255.0);
                int v = (int)((1.0 - alpha) * (double)cur[x] + alpha * (double)p);
                cur[x] = clamp_u8(v);
            }
        }
    }
}

static void apply_interlace_hell_plane(uint8_t *plane, int stride, int w, int h,
                                       double strength, uint64_t frame_id,
                                       uint64_t *rng) {
    if (!plane || w <= 0 || h < 2 || stride < w) return;
    if (w > 8192) return;
    size_t needed = (size_t)w * (size_t)h;
    if (needed == 0 || needed > ECHO_MAX_BYTES) return;

    int max_jit = (int)lrint(strength * 16.0);
    if (max_jit >= w) max_jit = w - 1;
    uint8_t tmp[8192];

    pthread_mutex_lock(&g_interlace_mutex);
    if (needed > g_interlace_cap) {
        uint8_t *nb = realloc(g_interlace_buf, needed);
        if (!nb) {
            pthread_mutex_unlock(&g_interlace_mutex);
            return;
        }
        g_interlace_buf = nb;
        g_interlace_cap = needed;
        g_interlace_valid_len = 0;
    }

    int have_prev = (g_interlace_valid_len == needed);
    double comb_mix = clamp_d(strength, 0.0, 1.0);
    int target_parity = (int)(frame_id & 1u);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        uint8_t *prow = g_interlace_buf + (size_t)y * (size_t)w;

        if (have_prev && (y & 1) == target_parity) {
            memcpy(tmp, row, (size_t)w);
            for (int x = 0; x < w; x++) {
                int v = (int)((1.0 - comb_mix) * (double)row[x] + comb_mix * (double)prow[x]);
                row[x] = clamp_u8(v);
            }
            memcpy(prow, tmp, (size_t)w);
        } else {
            memcpy(prow, row, (size_t)w);
        }

        if (max_jit > 0 && ((y & 1) != target_parity || strength > 0.5)) {
            int jit = (int)(xorshift64(rng) % (uint64_t)(max_jit + 1));
            if (y & 1) jit = -jit;
            if (jit > 0 && jit < w) {
                memcpy(tmp, row + w - jit, (size_t)jit);
                memmove(row + jit, row, (size_t)(w - jit));
                memcpy(row, tmp, (size_t)jit);
            } else if (jit < 0 && -jit < w) {
                int s = -jit;
                memcpy(tmp, row, (size_t)s);
                memmove(row, row + s, (size_t)(w - s));
                memcpy(row + w - s, tmp, (size_t)s);
            }
        }
    }
    g_interlace_valid_len = needed;
    pthread_mutex_unlock(&g_interlace_mutex);
}

static void apply_mem_poison_planes(uint8_t *const planes[], const int strides[],
                                    int width, int height, int pix_fmt,
                                    double strength, uint64_t *rng) {
    if (!planes || !strides || strength <= 0.0) return;
    if ((xorshift64(rng) % 1000u) >= (uint64_t)(clamp_d(strength * 5.0, 0.0, 1.0) * 1000.0)) {
        return;
    }

    int pw[3] = {0, 0, 0};
    int ph[3] = {0, 0, 0};
    int valid[3] = {0, 0, 0};
    int n_valid = 0;
    for (int p = 0; p < 3; p++) {
        if (planes[p] && strides[p] > 0) {
            get_plane_dims(pix_fmt, width, height, p, strides[p], &pw[p], &ph[p]);
            if (pw[p] >= 32 && ph[p] >= 4 && strides[p] >= pw[p]) {
                valid[n_valid++] = p;
            }
        }
    }
    if (n_valid == 0) return;

    int n_copies = 1 + (int)(strength * 12.0);
    for (int i = 0; i < n_copies; i++) {
        int dp = valid[xorshift64(rng) % (uint64_t)n_valid];
        int sp = valid[xorshift64(rng) % (uint64_t)n_valid];
        int max_c = pw[dp] < pw[sp] ? pw[dp] : pw[sp];
        max_c /= 2;
        if (max_c > 256) max_c = 256;
        if (max_c < 16) continue;

        int clen = 16 + (int)(xorshift64(rng) % (uint64_t)(max_c - 15));
        int dy = (int)(xorshift64(rng) % (uint64_t)ph[dp]);
        int sy = (int)(xorshift64(rng) % (uint64_t)ph[sp]);
        int dx = (pw[dp] > clen) ? (int)(xorshift64(rng) % (uint64_t)(pw[dp] - clen)) : 0;
        int sx = (pw[sp] > clen) ? (int)(xorshift64(rng) % (uint64_t)(pw[sp] - clen)) : 0;

        uint8_t *dst_ptr = planes[dp] + (size_t)dy * (size_t)strides[dp] + (size_t)dx;
        const uint8_t *src_ptr = planes[sp] + (size_t)sy * (size_t)strides[sp] + (size_t)sx;
        memmove(dst_ptr, src_ptr, (size_t)clen);
    }
}

static void corru_apply_video_planes(const CorruConfig *cfg,
                                     uint8_t *const planes[], const int strides[],
                                     int width, int height, int pix_fmt,
                                     uint64_t frame_id) {
    if (!cfg || !planes || !strides || height <= 0) return;
    if (!is_supported_8bit_pixfmt(pix_fmt)) return;

    double intensity = cfg->intensity;
    if (intensity <= 0.0) return;

    uint64_t rng = cfg->seed ^ (frame_id * 0x9e3779b97f4a7c15ULL);
    if (rng == 0) rng = 0x123456789abcdef0ULL;

    double e_slice = corru_eff(cfg->slice_jitter, intensity);
    double e_tear = corru_eff(cfg->scanline_tear, intensity);
    double e_blk = corru_eff(cfg->block_scramble, intensity);
    double e_luma = corru_eff(cfg->luma_quant, intensity);
    double e_bprot = corru_eff(cfg->bitplane_rot, intensity);
    double e_echo = corru_eff(cfg->temporal_echo, intensity);
    double e_trail = corru_eff(cfg->feedback_trail, intensity);
    double e_edge = corru_eff(cfg->edge_ring, intensity);
    double e_melt = corru_eff(cfg->pixel_melt, intensity);
    double e_ihell = corru_eff(cfg->interlace_hell, intensity);
    double e_cswap = corru_eff(cfg->chroma_swap, intensity);
    double e_cshift = corru_eff(cfg->chroma_shift, intensity);
    double e_mem = corru_eff(cfg->mem_poison, intensity);

    if (planes[0] && strides[0] > 0) {
        int w0 = 0, h0 = 0;
        get_plane_dims(pix_fmt, width, height, 0, strides[0], &w0, &h0);
        if (w0 > 0 && h0 > 0) {
            if (e_slice > 0.0) {
                apply_slice_jitter_plane(planes[0], strides[0], w0, h0, e_slice, &rng);
            }
            if (e_tear > 0.0) {
                apply_scanline_tear_plane(planes[0], strides[0], w0, h0, e_tear, frame_id, &rng);
            }
            if (e_blk > 0.0) {
                apply_block_scramble_plane(planes[0], strides[0], w0, h0, e_blk, 16, &rng);
            }
            if (e_luma > 0.0) {
                apply_luma_quant_plane(planes[0], strides[0], w0, h0, e_luma, &rng);
            }
            if (e_bprot > 0.0) {
                apply_bitplane_rot_plane(planes[0], strides[0], w0, h0, e_bprot, frame_id, &rng);
            }
            if (e_echo > 0.0) {
                apply_temporal_echo_plane(planes[0], strides[0], w0, h0, e_echo);
            }
            if (e_trail > 0.0) {
                apply_feedback_trail_plane(planes[0], strides[0], w0, h0, e_trail, frame_id);
            }
            if (e_edge > 0.0) {
                apply_edge_ring_plane(planes[0], strides[0], w0, h0, e_edge, frame_id);
            }
            if (e_melt > 0.0) {
                apply_pixel_melt_plane(planes[0], strides[0], w0, h0, e_melt, &rng);
            }
            if (e_ihell > 0.0) {
                apply_interlace_hell_plane(planes[0], strides[0], w0, h0, e_ihell, frame_id, &rng);
            }
        }
    }

    if (e_cswap > 0.0) {
        int w0 = 0, h0 = 0;
        if (planes[0] && strides[0] > 0) {
            get_plane_dims(pix_fmt, width, height, 0, strides[0], &w0, &h0);
        }
        if (pix_fmt == AV_PIX_FMT_NV12 || pix_fmt == AV_PIX_FMT_NV21) {
            if (planes[1] && strides[1] > 0) {
                int w1 = 0, h1 = 0;
                get_plane_dims(pix_fmt, width, height, 1, strides[1], &w1, &h1);
                apply_chroma_swap_nv(planes[1], strides[1], w1, h1,
                                     planes[0], strides[0], w0, h0, e_cswap, frame_id);
            }
        } else if (planes[1] && planes[2] && strides[1] > 0 && strides[2] > 0) {
            int w1 = 0, h1 = 0, w2 = 0, h2 = 0;
            get_plane_dims(pix_fmt, width, height, 1, strides[1], &w1, &h1);
            get_plane_dims(pix_fmt, width, height, 2, strides[2], &w2, &h2);
            apply_chroma_swap_uv(planes[1], strides[1], w1, h1,
                                 planes[2], strides[2], w2, h2,
                                 planes[0], strides[0], w0, h0, e_cswap, frame_id);
        }
    }

    if (e_cshift > 0.0 || e_slice > 0.0 || e_tear > 0.0 ||
        e_blk > 0.0 || e_bprot > 0.0 || e_melt > 0.0) {
        for (int p = 1; p <= 2; p++) {
            if (!planes[p] || strides[p] <= 0) continue;
            int wp = 0, hp = 0;
            get_plane_dims(pix_fmt, width, height, p, strides[p], &wp, &hp);
            if (wp > 0 && hp > 0) {
                if (e_cshift > 0.0) {
                    int dir = (p == 1) ? 1 : -1;
                    apply_chroma_shift_plane(planes[p], strides[p], wp, hp,
                                             e_cshift, dir, frame_id, &rng);
                }
                if (e_slice > 0.0) {
                    apply_slice_jitter_plane(planes[p], strides[p], wp, hp,
                                             e_slice * 0.5, &rng);
                }
                if (e_tear > 0.0) {
                    apply_scanline_tear_plane(planes[p], strides[p], wp, hp,
                                              e_tear * 0.7, frame_id, &rng);
                }
                if (e_blk > 0.0) {
                    apply_block_scramble_plane(planes[p], strides[p], wp, hp,
                                               e_blk * 0.7, 8, &rng);
                }
                if (e_bprot > 0.0) {
                    apply_bitplane_rot_plane(planes[p], strides[p], wp, hp,
                                             e_bprot * 0.45, frame_id + (uint64_t)p, &rng);
                }
                if (e_melt > 0.0) {
                    apply_pixel_melt_plane(planes[p], strides[p], wp, hp,
                                           e_melt * 0.8, &rng);
                }
            }
        }
    }

    if (e_mem > 0.0) {
        apply_mem_poison_planes(planes, strides, width, height, pix_fmt, e_mem, &rng);
    }
}

/* -------------------------------------------------------------------------- */
/* Audio Effects                                                              */
/* -------------------------------------------------------------------------- */

static int audio_format_supported(enum AVSampleFormat fmt) {
    return fmt == AV_SAMPLE_FMT_FLTP || fmt == AV_SAMPLE_FMT_FLT ||
           fmt == AV_SAMPLE_FMT_S16P || fmt == AV_SAMPLE_FMT_S16 ||
           fmt == AV_SAMPLE_FMT_S32P || fmt == AV_SAMPLE_FMT_S32;
}

static float audio_read_sample(uint8_t *const *out, enum AVSampleFormat fmt,
                               int channels, int s, int c) {
    switch (fmt) {
    case AV_SAMPLE_FMT_FLTP:
        return out[c] ? ((const float *)out[c])[s] : 0.0f;
    case AV_SAMPLE_FMT_FLT:
        return out[0] ? ((const float *)out[0])[s * channels + c] : 0.0f;
    case AV_SAMPLE_FMT_S16P:
        return out[c] ? (float)((const int16_t *)out[c])[s] / 32768.0f : 0.0f;
    case AV_SAMPLE_FMT_S16:
        return out[0] ? (float)((const int16_t *)out[0])[s * channels + c] / 32768.0f : 0.0f;
    case AV_SAMPLE_FMT_S32P:
        return out[c] ? (float)((double)((const int32_t *)out[c])[s] / 2147483648.0) : 0.0f;
    case AV_SAMPLE_FMT_S32:
        return out[0] ? (float)((double)((const int32_t *)out[0])[s * channels + c] / 2147483648.0) : 0.0f;
    default:
        return 0.0f;
    }
}

static void audio_write_sample(uint8_t *const *out, enum AVSampleFormat fmt,
                               int channels, int s, int c, float val) {
    float clamped = clamp_f(val, -1.0f, 1.0f);
    switch (fmt) {
    case AV_SAMPLE_FMT_FLTP:
        if (out[c]) ((float *)out[c])[s] = clamped;
        break;
    case AV_SAMPLE_FMT_FLT:
        if (out[0]) ((float *)out[0])[s * channels + c] = clamped;
        break;
    case AV_SAMPLE_FMT_S16P:
        if (out[c]) ((int16_t *)out[c])[s] = (int16_t)lrintf(clamped * 32767.0f);
        break;
    case AV_SAMPLE_FMT_S16:
        if (out[0]) ((int16_t *)out[0])[s * channels + c] = (int16_t)lrintf(clamped * 32767.0f);
        break;
    case AV_SAMPLE_FMT_S32P:
        if (out[c]) ((int32_t *)out[c])[s] = (int32_t)llrint((double)clamped * 2147483647.0);
        break;
    case AV_SAMPLE_FMT_S32:
        if (out[0]) ((int32_t *)out[0])[s * channels + c] = (int32_t)llrint((double)clamped * 2147483647.0);
        break;
    default:
        break;
    }
}

static float audio_step_pitch(int c, float x, double lag) {
    if (c >= (int)AUDIO_MAX_CH) return x;
    g_pitch_buf[c][g_pitch_write] = x;
    double read_pos = (double)g_pitch_write - lag;
    while (read_pos < 0.0) read_pos += (double)AUDIO_RING_CAP;
    size_t idx0 = ((size_t)read_pos) % AUDIO_RING_CAP;
    size_t idx1 = (idx0 + 1u) % AUDIO_RING_CAP;
    float frac = (float)(read_pos - floor(read_pos));
    return g_pitch_buf[c][idx0] * (1.0f - frac) + g_pitch_buf[c][idx1] * frac;
}

static void audio_update_stutter_state(double stutter_strength) {
    if (g_stutter_rem > 0) {
        g_stutter_rem--;
        g_stutter_grain_pos++;
        if (g_stutter_grain_pos >= g_stutter_grain_len) {
            g_stutter_grain_pos = 0;
        }
        return;
    }

    if (g_stutter_cooldown > 0) {
        g_stutter_cooldown--;
        g_stutter_mode = 0;
        return;
    }

    uint64_t r = xorshift64(&g_audio_rng);
    double prob = (double)(r & 0xFFFFu) / 65536.0;
    if (prob < stutter_strength * 0.45) {
        uint64_t r2 = xorshift64(&g_audio_rng);
        int max_span = 512 + (int)(stutter_strength * 2048.0);
        int glen = 192 + (int)(r2 % (uint64_t)max_span);
        if (glen > (int)(AUDIO_STUTTER_CAP / 2u)) {
            glen = (int)(AUDIO_STUTTER_CAP / 2u);
        }
        int repeats = 1 + (int)((r2 >> 16) % 3u);
        int pick = (int)((r2 >> 24) % 100u);
        g_stutter_grain_len = glen;
        g_stutter_grain_pos = 0;
        g_stutter_rem = glen * repeats;

        if (pick < 45) {
            g_stutter_mode = 1;
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - (size_t)glen) % AUDIO_STUTTER_CAP;
        } else if (pick < 80) {
            g_stutter_mode = 2;
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - 1u) % AUDIO_STUTTER_CAP;
        } else {
            size_t jump = 256u + (size_t)((r2 >> 32) % 3072u);
            g_stutter_mode = 3;
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - jump) % AUDIO_STUTTER_CAP;
        }
    } else {
        g_stutter_mode = 0;
        g_stutter_cooldown = 256 + (int)((r >> 16) % 512u);
    }
}

static float audio_step_stutter(int c, float y) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    g_stutter_buf[c][g_stutter_write] = y;
    if (g_stutter_rem <= 0 || g_stutter_mode == 0) return y;

    size_t idx = g_stutter_origin;
    if (g_stutter_mode == 1) {
        idx = (g_stutter_origin + (size_t)g_stutter_grain_pos) % AUDIO_STUTTER_CAP;
    } else if (g_stutter_mode == 2) {
        idx = (g_stutter_origin + AUDIO_STUTTER_CAP - (size_t)g_stutter_grain_pos) % AUDIO_STUTTER_CAP;
    } else {
        idx = (g_stutter_origin + (size_t)g_stutter_grain_pos) % AUDIO_STUTTER_CAP;
    }
    return g_stutter_buf[c][idx];
}

static float audio_step_feedback(int c, float y, size_t delay_len,
                                 float fb_gain, float wet_mix) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    size_t tap1 = (g_fb_pos + AUDIO_FB_CAP - delay_len) % AUDIO_FB_CAP;
    size_t tap2 = (g_fb_pos + AUDIO_FB_CAP - ((delay_len * 3u) / 2u)) % AUDIO_FB_CAP;
    float delayed = g_fb_buf[c][tap1] * 0.72f + g_fb_buf[c][tap2] * 0.28f;
    float fb_in = y + delayed * fb_gain;
    g_fb_buf[c][g_fb_pos] = tanhf(fb_in);
    return y * (1.0f - wet_mix * 0.45f) + delayed * wet_mix;
}

static float audio_apply_fold(float y, double fold_strength) {
    float fs = (float)fold_strength;
    float drive = 1.0f + fs * 5.0f;
    float driven = y * drive + fs * 0.14f;
    float asym = (driven >= 0.0f) ? tanhf(driven) : tanhf(driven * 1.25f) * 0.85f;
    float fold_gain = 1.0f + fs * 3.5f;
    float folded = sinf(asym * fold_gain * (float)(M_PI * 0.5));

    int16_t q = (int16_t)lrintf(clamp_f(folded, -1.0f, 1.0f) * 32767.0f);
    uint16_t xor_mask = (uint16_t)((int)(fold_strength * 48.0)) & 0x00FFu;
    int16_t q_xor = (int16_t)(((uint16_t)q) ^ xor_mask);
    float fx = (float)q_xor / 32768.0f;
    return y * (1.0f - fs) + fx * fs;
}

static int audio_hooks_enabled(const CorruConfig *cfg) {
    if (!cfg || cfg->intensity <= 0.0) return 0;
    return cfg->audio_drift > 0.0 || cfg->audio_crush > 0.0 ||
           cfg->audio_stutter > 0.0 || cfg->audio_feedback > 0.0 ||
           cfg->audio_fold > 0.0 || cfg->audio_stereo > 0.0 ||
           cfg->audio_pitch > 0.0 || cfg->audio_robot > 0.0 ||
           cfg->audio_reverse > 0.0 || cfg->audio_clip > 0.0;
}

static void audio_update_reverse_state(double rev_strength) {
    if (g_rev_rem > 0) {
        g_rev_rem--;
        g_rev_pos++;
        return;
    }
    if (g_rev_cooldown > 0) {
        g_rev_cooldown--;
        return;
    }
    uint64_t r = xorshift64(&g_audio_rng);
    double prob = (double)(r & 0xFFFFu) / 65536.0;
    if (prob < rev_strength * 0.018) {
        int len = 2048 + (int)((r >> 16) % (uint64_t)(2048 + (int)(rev_strength * 6144.0)));
        if (len > (int)(AUDIO_REV_CAP / 2u)) len = (int)(AUDIO_REV_CAP / 2u);
        g_rev_len = len;
        g_rev_rem = len;
        g_rev_pos = 0;
        g_rev_origin = (g_rev_write + AUDIO_REV_CAP - 1u) % AUDIO_REV_CAP;
        g_rev_cooldown = 256 + (int)((1.0 - rev_strength) * 2048.0);
    }
}

static float audio_step_reverse(int c, float y, int channels, double rev_strength) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    g_rev_buf[c][g_rev_write] = y;
    float out_v = y;

    if (g_rev_rem > 0 && g_rev_len > 0) {
        size_t rev_idx = (g_rev_origin + AUDIO_REV_CAP - (size_t)g_rev_pos) % AUDIO_REV_CAP;
        float rev_s = g_rev_buf[c][rev_idx];
        float mix = (float)clamp_d(rev_strength * 1.15, 0.0, 1.0);
        out_v = y * (1.0f - mix) + rev_s * mix;
    }

    if (channels >= 2) {
        int other = (c ^ 1) % channels;
        size_t pp_delay = (c & 1) ? 5120u : 3072u;
        size_t pp_idx = (g_rev_write + AUDIO_REV_CAP - pp_delay) % AUDIO_REV_CAP;
        out_v += g_rev_buf[other][pp_idx] * (float)(rev_strength * 0.38);
    }
    return clamp_f(out_v, -1.0f, 1.0f);
}

static float audio_apply_clip(int c, float y, double clip_strength) {
    float cs = (float)clamp_d(clip_strength, 0.0, 1.0);
    float drive = 1.0f + cs * 10.0f;
    float bias = cs * 0.22f;
    float d = y * drive + bias;

    float clipped;
    if (d >= 0.0f) {
        clipped = tanhf(d);
    } else {
        float neg_lim = -0.82f + cs * 0.35f;
        clipped = (d < neg_lim) ? neg_lim : d;
    }
    clipped -= tanhf(bias) * 0.5f;

    if (c < (int)AUDIO_MAX_CH) {
        int is_pos = (y >= 0.0f);
        if (is_pos && !g_clip_prev_pos[c]) {
            g_clip_sub_sign[c] = -g_clip_sub_sign[c];
        }
        g_clip_prev_pos[c] = is_pos;
        float sub = fabsf(y) * g_clip_sub_sign[c];
        clipped = clipped * (1.0f - cs * 0.25f) + sub * (cs * 0.38f);
    }
    return clamp_f(clipped, -1.0f, 1.0f);
}

static void corru_apply_audio_buffers(const CorruConfig *cfg,
                                      uint8_t *const *out, int nb_samples,
                                      enum AVSampleFormat fmt, int channels) {
    if (!cfg || !out || nb_samples <= 0 || channels <= 0) return;
    if (!audio_format_supported(fmt)) return;

    double intensity = cfg->intensity;
    if (intensity <= 0.0) return;

    double drift_strength = corru_eff(cfg->audio_drift, intensity);
    double crush_strength = corru_eff(cfg->audio_crush, intensity);
    double stutter_strength = corru_eff(cfg->audio_stutter, intensity);
    double feedback_strength = corru_eff(cfg->audio_feedback, intensity);
    double fold_strength = corru_eff(cfg->audio_fold, intensity);
    double stereo_strength = corru_eff(cfg->audio_stereo, intensity);
    double pitch_strength = corru_eff(cfg->audio_pitch, intensity);
    double robot_strength = corru_eff(cfg->audio_robot, intensity);
    double reverse_strength = corru_eff(cfg->audio_reverse, intensity);
    double clip_strength = corru_eff(cfg->audio_clip, intensity);

    if (drift_strength <= 0.0 && crush_strength <= 0.0 &&
        stutter_strength <= 0.0 && feedback_strength <= 0.0 &&
        fold_strength <= 0.0 && stereo_strength <= 0.0 &&
        pitch_strength <= 0.0 && robot_strength <= 0.0 &&
        reverse_strength <= 0.0 && clip_strength <= 0.0) {
        return;
    }

    double mod_depth = clamp_d(drift_strength * 0.30, 0.0, 0.5);
    double echo_mix = clamp_d(drift_strength * 0.28, 0.0, 0.45);
    double drift_crush_levels = (drift_strength > 0.35) ? (256.0 / (1.0 + drift_strength * 4.0)) : 0.0;
    double phase_step = (2.0 * M_PI * (37.0 + (double)(cfg->seed % 83))) / 48000.0;

    int hold_n = (crush_strength > 0.0) ? (1 + (int)floor(crush_strength * 10.0)) : 1;
    double crush_bits = 12.0 - crush_strength * 8.0;
    float crush_q_levels = (crush_strength > 0.0) ? (float)pow(2.0, crush_bits - 1.0) : 0.0f;

    size_t fb_delay = 56u + (size_t)((cfg->seed % 19u) * 11u);
    float fb_gain = (float)clamp_d(feedback_strength * 0.94, 0.0, 0.94);
    float fb_wet = (float)clamp_d(feedback_strength * 0.90, 0.0, 0.90);

    double pitch_lfo_step = (2.0 * M_PI * (2.4 + (double)(cfg->seed % 7) * 0.45)) / 48000.0;
    double stereo_step = (2.0 * M_PI * (1.7 + (double)(cfg->seed % 5) * 0.35)) / 48000.0;
    double robot_step = (2.0 * M_PI * (85.0 + (double)(cfg->seed % 89))) / 48000.0;

    pthread_mutex_lock(&g_audio_mutex);

    for (int s = 0; s < nb_samples; s++) {
        if (pitch_strength > 0.0) {
            if (g_pitch_noise_cnt <= 0) {
                uint64_t rn = xorshift64(&g_audio_rng);
                double target_n = ((double)(rn & 0xFFFFu) / 32768.0) - 1.0;
                g_pitch_noise = g_pitch_noise * 0.65 + target_n * 0.35;
                g_pitch_noise_cnt = 128;
            } else {
                g_pitch_noise_cnt--;
            }
            double mod = 0.7 * sin(g_pitch_lfo) + 0.3 * g_pitch_noise;
            g_pitch_lfo += pitch_lfo_step;
            double rate_delta = pitch_strength * 0.18 * mod;
            g_pitch_lag = g_pitch_lag - rate_delta + (256.0 - g_pitch_lag) * 0.002;
            g_pitch_lag = clamp_d(g_pitch_lag, 1.0, (double)(AUDIO_RING_CAP - 4u));
        }

        if (stutter_strength > 0.0) {
            audio_update_stutter_state(stutter_strength);
        }

        if (reverse_strength > 0.0) {
            audio_update_reverse_state(reverse_strength);
        }

        float robot_mod = 1.0f;
        if (robot_strength > 0.0) {
            float car = sinf((float)g_robot_phase);
            float gate = (sinf((float)(g_robot_phase * 0.25)) >= 0.0f)
                             ? 1.0f
                             : (1.0f - 0.85f * (float)robot_strength);
            robot_mod = car * gate;
            g_robot_phase += robot_step;
        }

        float lfo = 0.0f;
        float delayed = 0.0f;
        if (drift_strength > 0.0) {
            lfo = (float)sin(g_audio_phase);
            g_audio_phase += phase_step;
            size_t tap = (g_audio_ring_pos + AUDIO_RING_CAP - 1024u) % AUDIO_RING_CAP;
            delayed = g_audio_ring[tap];
        }

        int hold_update = (hold_n <= 1) || (g_audio_hold_pos == 0);
        float ch_buf[AUDIO_MAX_CH];

        for (int c = 0; c < channels; c++) {
            float x = audio_read_sample(out, fmt, channels, s, c);
            float y = x;

            if (pitch_strength > 0.0) {
                y = audio_step_pitch(c, y, g_pitch_lag);
            }

            if (stutter_strength > 0.0) {
                y = audio_step_stutter(c, y);
            }

            if (reverse_strength > 0.0) {
                y = audio_step_reverse(c, y, channels, reverse_strength);
            }

            if (robot_strength > 0.0) {
                float rmix = (float)clamp_d(robot_strength * 0.90, 0.0, 0.95);
                y = y * (1.0f - rmix) + (y * robot_mod) * rmix;
            }

            if (drift_strength > 0.0) {
                if (c == 0) {
                    g_audio_ring[g_audio_ring_pos] = x;
                }
                y = y * (1.0f - (float)mod_depth + (float)mod_depth * lfo) +
                    (float)echo_mix * delayed;
                if (drift_crush_levels > 1.0) {
                    y = roundf(y * (float)drift_crush_levels) / (float)drift_crush_levels;
                }
            }

            if (feedback_strength > 0.0) {
                y = audio_step_feedback(c, y, fb_delay, fb_gain, fb_wet);
            }

            if (fold_strength > 0.0) {
                y = audio_apply_fold(y, fold_strength);
            }

            if (clip_strength > 0.0) {
                y = audio_apply_clip(c, y, clip_strength);
            }

            if (crush_strength > 0.0) {
                if (c < (int)AUDIO_MAX_CH) {
                    if (hold_update) {
                        g_audio_hold[c] = y;
                    } else if (hold_n > 1) {
                        y = g_audio_hold[c];
                    }
                }
                if (crush_q_levels > 1.0f) {
                    y = roundf(y * crush_q_levels) / crush_q_levels;
                }
            }

            if (c < (int)AUDIO_MAX_CH) {
                ch_buf[c] = y;
            } else {
                audio_write_sample(out, fmt, channels, s, c, y);
            }
        }

        if (stereo_strength > 0.0 && channels >= 2) {
            int n_ch = (channels < (int)AUDIO_MAX_CH) ? channels : (int)AUDIO_MAX_CH;
            for (int c = 0; c < n_ch; c++) {
                g_stereo_buf[c][g_stereo_pos] = ch_buf[c];
            }
            double lfo_s = 0.5 + 0.5 * sin(g_stereo_phase);
            size_t skew = (size_t)(lfo_s * stereo_strength * 180.0);
            if (skew >= AUDIO_STEREO_CAP) skew = AUDIO_STEREO_CAP - 1u;
            size_t tap = (g_stereo_pos + AUDIO_STEREO_CAP - skew) % AUDIO_STEREO_CAP;
            float phase_wobble = 1.0f - (float)stereo_strength * (1.0f - cosf((float)(g_stereo_phase * 0.37)));
            float inv = (stereo_strength > 0.35 && sin(g_stereo_phase * 0.23) > (1.0 - (stereo_strength - 0.35) * 1.4)) ? -1.0f : 1.0f;
            float bleed = (float)(stereo_strength * 0.55);

            for (int c = 0; c + 1 < n_ch; c += 2) {
                float l_in = ch_buf[c];
                float r_in = g_stereo_buf[c + 1][tap] * phase_wobble * inv;
                ch_buf[c] = l_in * (1.0f - bleed) + r_in * bleed;
                ch_buf[c + 1] = r_in * (1.0f - bleed) + l_in * bleed;
            }
            g_stereo_pos = (g_stereo_pos + 1u) % AUDIO_STEREO_CAP;
            g_stereo_phase += stereo_step;
        }

        int n_write = (channels < (int)AUDIO_MAX_CH) ? channels : (int)AUDIO_MAX_CH;
        for (int c = 0; c < n_write; c++) {
            audio_write_sample(out, fmt, channels, s, c, ch_buf[c]);
        }

        if (pitch_strength > 0.0) {
            g_pitch_write = (g_pitch_write + 1u) % AUDIO_RING_CAP;
        }
        if (stutter_strength > 0.0) {
            g_stutter_write = (g_stutter_write + 1u) % AUDIO_STUTTER_CAP;
        }
        if (reverse_strength > 0.0) {
            g_rev_write = (g_rev_write + 1u) % AUDIO_REV_CAP;
        }
        if (drift_strength > 0.0) {
            g_audio_ring_pos = (g_audio_ring_pos + 1u) % AUDIO_RING_CAP;
        }
        if (feedback_strength > 0.0) {
            g_fb_pos = (g_fb_pos + 1u) % AUDIO_FB_CAP;
        }
        if (hold_n > 1) {
            g_audio_hold_pos = (g_audio_hold_pos + 1) % hold_n;
        }
    }

    if (g_audio_phase > 2.0 * M_PI * 1000.0) {
        g_audio_phase = fmod(g_audio_phase, 2.0 * M_PI);
    }
    if (g_pitch_lfo > 2.0 * M_PI * 1000.0) {
        g_pitch_lfo = fmod(g_pitch_lfo, 2.0 * M_PI);
    }
    if (g_stereo_phase > 2.0 * M_PI * 1000.0) {
        g_stereo_phase = fmod(g_stereo_phase, 2.0 * M_PI);
    }
    if (g_robot_phase > 2.0 * M_PI * 1000.0) {
        g_robot_phase = fmod(g_robot_phase, 2.0 * M_PI);
    }

    pthread_mutex_unlock(&g_audio_mutex);
}

static void corru_apply_nal_smash(const CorruConfig *cfg, AVPacket *avpkt, uint64_t pid, double t_sec) {
    if (!cfg || !avpkt || !avpkt->data || avpkt->size <= 48) return;
    double eff = corru_eff(cfg->nal_smash, cfg->intensity);
    if (eff <= 0.0) return;
    if ((avpkt->flags & AV_PKT_FLAG_KEY) && eff < 0.35) return;

    uint64_t rng = cfg->seed ^ (pid * 0x9e3779b97f4a7c15ULL) ^ 0x4e414c53ULL;
    double pkt_prob = clamp_d(eff * 2.5, 0.0, 1.0);
    if ((double)(xorshift64(&rng) % 10000u) / 10000.0 >= pkt_prob) {
        return;
    }

    if (cfg->verbose) {
        fprintf(stderr, "[corru] nal_smash pid=%llu t=%.3f pts=%lld size=%d eff=%.4f\n",
                (unsigned long long)pid, t_sec, (long long)avpkt->pts, avpkt->size, eff);
    }

    if (fn_av_packet_make_writable && fn_av_packet_make_writable(avpkt) < 0) {
        return;
    }
    if (!avpkt->data || avpkt->size <= 48) return;

    int start = 40;
    int end = avpkt->size - 4;
    if (end <= start + 8) return;
    int span = end - start;

    int n_runs = (eff < 0.1) ? 1 : (1 + (int)(eff * 5.0));
    int max_run = (eff < 0.1) ? 1 : (2 + (int)(eff * 24.0));
    for (int r = 0; r < n_runs; r++) {
        int pos = start + (int)(xorshift64(&rng) % (uint64_t)span);
        int rlen = 1 + (int)(xorshift64(&rng) % (uint64_t)max_run);
        if (pos + rlen > end) rlen = end - pos;
        int mode = (int)(xorshift64(&rng) % 3u);
        uint8_t fill_b = (uint8_t)(xorshift64(&rng) & 0xFFu);
        for (int i = 0; i < rlen; i++) {
            int p = pos + i;
            if (p >= 2 && avpkt->data[p - 2] == 0 && avpkt->data[p - 1] == 0) {
                continue;
            }
            if (mode == 0) {
                avpkt->data[p] = 0xAA; /* avoid 0x00 start-code emulation while smashing slice */
            } else if (mode == 1) {
                avpkt->data[p] = fill_b ? fill_b : 0x55;
            } else {
                avpkt->data[p] ^= (uint8_t)(1u << (xorshift64(&rng) % 8u));
            }
        }
    }
}

static void corru_apply_ref_desync(const CorruConfig *cfg, AVPacket *pkt, uint64_t pid) {
    if (!cfg || !pkt || !pkt->data || pkt->size <= 40) return;
    double eff = corru_eff(cfg->ref_desync, cfg->intensity);
    if (eff <= 0.0) return;

    uint64_t rng = cfg->seed ^ (pid * 0x517cc1b727220a95ULL) ^ 0x52454644ULL;
    int is_key = (pkt->flags & AV_PKT_FLAG_KEY) != 0;

    pthread_mutex_lock(&g_ref_mutex);
    double trig_prob = is_key ? (eff * 0.85) : (eff * 0.25);
    int triggered = ((double)(xorshift64(&rng) % 10000u) / 10000.0 < trig_prob);

    if (triggered) {
        if (is_key) {
            pkt->flags &= ~AV_PKT_FLAG_KEY;
        }
        if (g_ref_pframe_buf && g_ref_pframe_size > 40 &&
            (int)g_ref_pframe_size <= pkt->size) {
            if (!fn_av_packet_make_writable || fn_av_packet_make_writable(pkt) >= 0) {
                memcpy(pkt->data, g_ref_pframe_buf, g_ref_pframe_size);
                pkt->size = (int)g_ref_pframe_size;
            }
        }
    } else if (!is_key && pkt->size <= 2 * 1024 * 1024) {
        if ((size_t)pkt->size > g_ref_pframe_cap) {
            uint8_t *nb = realloc(g_ref_pframe_buf, (size_t)pkt->size);
            if (nb) {
                g_ref_pframe_buf = nb;
                g_ref_pframe_cap = (size_t)pkt->size;
            }
        }
        if (g_ref_pframe_buf && (size_t)pkt->size <= g_ref_pframe_cap) {
            memcpy(g_ref_pframe_buf, pkt->data, (size_t)pkt->size);
            g_ref_pframe_size = (size_t)pkt->size;
        }
    }
    pthread_mutex_unlock(&g_ref_mutex);
}

static void corru_apply_bitstream_chop(const CorruConfig *cfg, AVPacket *avpkt, uint64_t pid) {
    if (!cfg || !avpkt || !avpkt->data || avpkt->size <= 96) return;
    double eff = corru_eff(cfg->bitstream_chop, cfg->intensity);
    if (eff <= 0.0) return;

    uint64_t rng = cfg->seed ^ (pid * 0x9e3779b97f4a7c15ULL) ^ 0x43484f50ULL;
    if ((double)(xorshift64(&rng) % 10000u) / 10000.0 >= eff) {
        return;
    }

    if (fn_av_packet_make_writable && fn_av_packet_make_writable(avpkt) < 0) {
        return;
    }
    if (!avpkt->data || avpkt->size <= 96) return;

    int start = 40;
    int usable = avpkt->size - start - 32;
    if (usable > 32) {
        int n_swaps = 1 + (int)(eff * 4.0);
        uint8_t tmp[16];
        for (int i = 0; i < n_swaps; i++) {
            int pos = start + (int)(xorshift64(&rng) % (uint64_t)(usable - 32));
            memcpy(tmp, avpkt->data + pos, 16);
            memcpy(avpkt->data + pos, avpkt->data + pos + 16, 16);
            memcpy(avpkt->data + pos + 16, tmp, 16);
        }
    }

    int cut = (int)((double)avpkt->size * eff * 0.15);
    if (cut > 0 && avpkt->size - cut >= 64) {
        avpkt->size -= cut;
    }
}

static int corru_dm_replace_payload(AVPacket *pkt, const uint8_t *buf, size_t size) {
    if (!pkt || !buf || size == 0 || size > 4u * 1024u * 1024u) return -1;
    if ((int)size > pkt->size) {
        if (!fn_av_grow_packet) return -1;
        if (fn_av_grow_packet(pkt, (int)size - pkt->size) < 0) return -1;
    } else if (fn_av_packet_make_writable && fn_av_packet_make_writable(pkt) < 0) {
        return -1;
    }
    if (!pkt->data || pkt->size < (int)size) return -1;
    memcpy(pkt->data, buf, size);
    pkt->size = (int)size;
    return 0;
}

static void corru_dm_cache_pframe(DatamoshState *st, const AVPacket *pkt) {
    if (!st || !pkt || !pkt->data || pkt->size <= 16 || pkt->size > 2 * 1024 * 1024) return;
    if ((size_t)pkt->size > st->pframe_cap) {
        uint8_t *nb = realloc(st->pframe_buf, (size_t)pkt->size);
        if (!nb) return;
        st->pframe_buf = nb;
        st->pframe_cap = (size_t)pkt->size;
    }
    memcpy(st->pframe_buf, pkt->data, (size_t)pkt->size);
    st->pframe_size = (size_t)pkt->size;
}

static void corru_apply_datamosh(const CorruConfig *cfg, AVPacket *pkt,
                                 uint64_t pid, int is_encoder, double t_sec) {
    if (!cfg || !pkt || !pkt->data || pkt->size <= 16) return;
    double eff = corru_eff(cfg->datamosh, cfg->intensity);
    if (eff <= 0.0 && g_num_mosh_cuts == 0) return;

    DatamoshState *st = is_encoder ? &g_dm_out : &g_dm_in;
    int is_key = (pkt->flags & AV_PKT_FLAG_KEY) != 0;

    pthread_mutex_lock(&st->mutex);
    int in_cut_window = 0;
    for (int i = 0; i < g_num_mosh_cuts; i++) {
        if (t_sec >= g_mosh_cuts[i].t_sec - 0.5 &&
            t_sec <= g_mosh_cuts[i].t_sec + 1.2) {
            in_cut_window = 1;
            break;
        }
    }
    if (!in_cut_window && g_num_mosh_cuts == 0 && cfg->mosh_cut >= 0.0 &&
        t_sec >= cfg->mosh_cut - 0.5 && t_sec <= cfg->mosh_cut + 1.5) {
        in_cut_window = 1;
    }

    int triggered_cut_idx = -1;
    if (is_encoder && st->pframe_buf && st->pframe_size > 16) {
        for (int i = 0; i < g_num_mosh_cuts; i++) {
            if (!g_mosh_cuts[i].bloom_done && t_sec >= g_mosh_cuts[i].t_sec) {
                triggered_cut_idx = i;
                break;
            }
        }
    }

    if (is_key) {
        if (!st->seen_key) {
            /* Keep the very first keyframe so the decoder has an initial reference. */
            st->seen_key = 1;
        } else {
            int do_strip = 0;
            if (in_cut_window) {
                do_strip = 1;
            } else if (eff > 0.0) {
                uint64_t rng = cfg->seed ^ (pid * 0x517cc1b727220a95ULL) ^
                               (is_encoder ? 0x444d4f5554ULL : 0x444d494eULL);
                double strip_prob = (!is_encoder)
                                        ? 1.0
                                        : clamp_d(0.25 + eff * 1.5, 0.0, 1.0);
                if ((double)(xorshift64(&rng) % 10000u) / 10000.0 < strip_prob) {
                    do_strip = 1;
                }
            }
            if (do_strip) {
                pkt->flags &= ~AV_PKT_FLAG_KEY;
                if (st->pframe_buf && st->pframe_size > 16) {
                    if (corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0 &&
                        cfg->verbose) {
                        fprintf(stderr,
                                "[corru] datamosh %s keyframe stripped pid=%llu t=%.3f eff=%.4f%s\n",
                                is_encoder ? "enc" : "demux",
                                (unsigned long long)pid, t_sec, eff,
                                in_cut_window ? " [cut]" : "");
                    }
                }
                if (triggered_cut_idx >= 0) {
                    double b = clamp_d(g_mosh_cuts[triggered_cut_idx].bloom, 0.0, 1.0);
                    int burst = 2 + (int)(b * 16.0);
                    st->bloom_rem = burst - 1;
                    g_mosh_cuts[triggered_cut_idx].bloom_done = 1;
                    if (cfg->verbose) {
                        fprintf(stderr,
                                "[corru] datamosh enc cut-bloom[%d] pid=%llu t=%.3f burst=%d bloom=%.2f\n",
                                triggered_cut_idx, (unsigned long long)pid, t_sec, burst, b);
                    }
                } else if (is_encoder && g_num_mosh_cuts == 0 && cfg->mosh_cut >= 0.0 &&
                           !st->cut_bloom_done && t_sec >= cfg->mosh_cut &&
                           st->pframe_buf && st->pframe_size > 16) {
                    int burst = 2 + (int)(eff * 14.0);
                    st->bloom_rem = burst - 1;
                    st->cut_bloom_done = 1;
                    if (cfg->verbose) {
                        fprintf(stderr,
                                "[corru] datamosh enc cut-bloom pid=%llu t=%.3f burst=%d eff=%.4f\n",
                                (unsigned long long)pid, t_sec, burst, eff);
                    }
                }
            }
        }
    } else if (is_encoder && st->bloom_rem > 0 && st->pframe_buf && st->pframe_size > 16) {
        corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size);
        st->bloom_rem--;
    } else if (triggered_cut_idx >= 0) {
        double b = clamp_d(g_mosh_cuts[triggered_cut_idx].bloom, 0.0, 1.0);
        int burst = 2 + (int)(b * 16.0);
        if (corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0) {
            st->bloom_rem = burst - 1;
            g_mosh_cuts[triggered_cut_idx].bloom_done = 1;
            if (cfg->verbose) {
                fprintf(stderr,
                        "[corru] datamosh enc cut-bloom[%d] pid=%llu t=%.3f burst=%d bloom=%.2f\n",
                        triggered_cut_idx, (unsigned long long)pid, t_sec, burst, b);
            }
        }
    } else if (is_encoder && g_num_mosh_cuts == 0 && cfg->mosh_cut >= 0.0 && !st->cut_bloom_done &&
               t_sec >= cfg->mosh_cut && st->pframe_buf && st->pframe_size > 16) {
        int burst = 2 + (int)(eff * 14.0);
        if (corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0) {
            st->bloom_rem = burst - 1;
            st->cut_bloom_done = 1;
            if (cfg->verbose) {
                fprintf(stderr,
                        "[corru] datamosh enc cut-bloom pid=%llu t=%.3f burst=%d eff=%.4f\n",
                        (unsigned long long)pid, t_sec, burst, eff);
            }
        }
    } else if (is_encoder && eff > 0.15 && st->pframe_buf && st->pframe_size > 16) {
        uint64_t rng = cfg->seed ^ (pid * 0x9e3779b97f4a7c15ULL) ^ 0x424c4f4f4dULL;
        double bloom_prob = clamp_d((eff - 0.15) * 0.45, 0.0, 0.45);
        if ((double)(xorshift64(&rng) % 10000u) / 10000.0 < bloom_prob) {
            int max_burst = 1 + (int)(eff * 8.0);
            int burst = 1 + (int)(xorshift64(&rng) % (uint64_t)max_burst);
            if (corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0) {
                st->bloom_rem = burst - 1;
                if (cfg->verbose) {
                    fprintf(stderr,
                            "[corru] datamosh enc bloom pid=%llu t=%.3f burst=%d eff=%.4f\n",
                            (unsigned long long)pid, t_sec, burst, eff);
                }
            }
        } else {
            corru_dm_cache_pframe(st, pkt);
        }
    } else {
        corru_dm_cache_pframe(st, pkt);
    }
    pthread_mutex_unlock(&st->mutex);
}

/* -------------------------------------------------------------------------- */
/* Intercepted FFmpeg Functions                                               */
/* -------------------------------------------------------------------------- */

struct SwsContext *sws_getContext(int srcW, int srcH, enum AVPixelFormat srcFormat,
                                  int dstW, int dstH, enum AVPixelFormat dstFormat,
                                  int flags, SwsFilter *srcFilter,
                                  SwsFilter *dstFilter, const double *param) {
    corru_ensure_init();
    if (!real_sws_getContext) return NULL;
    struct SwsContext *ctx = real_sws_getContext(srcW, srcH, srcFormat, dstW, dstH,
                                                 dstFormat, flags, srcFilter, dstFilter, param);
    if (ctx) track_sws(ctx, dstW, dstH, (int)dstFormat);
    return ctx;
}

struct SwsContext *sws_getCachedContext(struct SwsContext *context, int srcW, int srcH,
                                        enum AVPixelFormat srcFormat, int dstW, int dstH,
                                        enum AVPixelFormat dstFormat, int flags,
                                        SwsFilter *srcFilter, SwsFilter *dstFilter,
                                        const double *param) {
    corru_ensure_init();
    if (!real_sws_getCachedContext) return NULL;
    struct SwsContext *ctx = real_sws_getCachedContext(context, srcW, srcH, srcFormat,
                                                       dstW, dstH, dstFormat, flags,
                                                       srcFilter, dstFilter, param);
    if (ctx) track_sws(ctx, dstW, dstH, (int)dstFormat);
    return ctx;
}

void sws_freeContext(struct SwsContext *swsContext) {
    corru_ensure_init();
    untrack_sws(swsContext);
    if (real_sws_freeContext) real_sws_freeContext(swsContext);
}

void sws_free_context(struct SwsContext **ctx) {
    corru_ensure_init();
    if (ctx && *ctx) untrack_sws(*ctx);
    if (real_sws_free_context) real_sws_free_context(ctx);
}

int sws_setColorspaceDetails(struct SwsContext *c, const int inv_table[4],
                             int srcRange, const int table[4], int dstRange,
                             int brightness, int contrast, int saturation) {
    corru_ensure_init();
    if (!real_sws_setColorspaceDetails) return -1;

    double cm = corru_eff(g_cfg.color_matrix, g_cfg.intensity);
    int mod_table[4];
    const int *use_table = table;

    if (cm > 0.0) {
        uint64_t rng = g_cfg.seed ^ 0x55aa55aaULL;
        int b_off = (int)(((int64_t)(xorshift64(&rng) % 2001) - 1000) * 0.001 * cm * 12288.0);
        int c_off = (int)(cm * 10240.0);
        int s_off = (int)(cm * 24576.0 * (((xorshift64(&rng) & 1u) ? 1.0 : -0.6)));

        brightness += b_off;
        contrast += c_off;
        saturation += s_off;

        if (table) {
            for (int i = 0; i < 4; i++) {
                int skew = (int)(((int64_t)(xorshift64(&rng) % 201) - 100) * cm * 6.0);
                mod_table[i] = table[i] + skew;
            }
            use_table = mod_table;
        }
    }

    return real_sws_setColorspaceDetails(c, inv_table, srcRange, use_table,
                                         dstRange, brightness, contrast, saturation);
}

int sws_scale(struct SwsContext *c, const uint8_t *const srcSlice[],
              const int srcStride[], int srcSliceY, int srcSliceH,
              uint8_t *const dst[], const int dstStride[]) {
    corru_ensure_init();
    if (!real_sws_scale) return 0;

    int out_h = real_sws_scale(c, srcSlice, srcStride, srcSliceY, srcSliceH, dst, dstStride);
    if (out_h <= 0 || !dst || !dstStride) return out_h;

    if (!atomic_load(&g_video_pts_seen)) {
        corru_update_video_time(AV_NOPTS_VALUE, (AVRational){0, 0});
    }
    CorruConfig cfg = corru_active_cfg(atomic_load(&g_cur_video_sec));
    if (video_hooks_enabled(&cfg)) {
        atomic_store(&g_sws_active, 1);
        int dst_w = 0, dst_h = 0, dst_fmt = AV_PIX_FMT_NONE;
        if (!lookup_sws(c, &dst_w, &dst_h, &dst_fmt)) {
            dst_w = 0;
            dst_fmt = AV_PIX_FMT_NONE;
        }
        uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
        corru_apply_video_planes(&cfg, dst, dstStride, dst_w, out_h, dst_fmt, fid);
    }

    return out_h;
}

int swr_alloc_set_opts2(struct SwrContext **ps,
                        const AVChannelLayout *out_ch_layout,
                        enum AVSampleFormat out_sample_fmt, int out_sample_rate,
                        const AVChannelLayout *in_ch_layout,
                        enum AVSampleFormat in_sample_fmt, int in_sample_rate,
                        int log_offset, void *log_ctx) {
    corru_ensure_init();
    if (!real_swr_alloc_set_opts2) return -1;
    int ret = real_swr_alloc_set_opts2(ps, out_ch_layout, out_sample_fmt, out_sample_rate,
                                       in_ch_layout, in_sample_fmt, in_sample_rate,
                                       log_offset, log_ctx);
    if (ret >= 0 && ps && *ps && out_ch_layout) {
        track_swr(*ps, out_sample_fmt, out_ch_layout->nb_channels, out_sample_rate);
    }
    return ret;
}

void swr_free(struct SwrContext **s) {
    corru_ensure_init();
    if (s && *s) untrack_swr(*s);
    if (real_swr_free) real_swr_free(s);
}

int swr_convert(struct SwrContext *s, uint8_t *const *out, int out_count,
                const uint8_t *const *in, int in_count) {
    corru_ensure_init();
    if (!real_swr_convert) return -1;

    int ret = real_swr_convert(s, out, out_count, in, in_count);
    if (ret > 0 && out) {
        enum AVSampleFormat fmt = AV_SAMPLE_FMT_NONE;
        int channels = 0;
        int rate = 48000;
        if (lookup_swr(s, &fmt, &channels, &rate)) {
            double t_sec = corru_update_audio_time(ret, rate);
            CorruConfig cfg = corru_active_cfg(t_sec);
            if (audio_hooks_enabled(&cfg)) {
                atomic_store(&g_swr_active, 1);
                corru_apply_audio_buffers(&cfg, out, ret, fmt, channels);
            }
        }
    }
    return ret;
}

int swr_convert_frame(struct SwrContext *swr, AVFrame *output, const AVFrame *input) {
    corru_ensure_init();
    if (!real_swr_convert_frame) return -1;

    int ret = real_swr_convert_frame(swr, output, input);
    if (ret >= 0 && output && output->nb_samples > 0 &&
        output->ch_layout.nb_channels > 0) {
        int rate = output->sample_rate > 0 ? output->sample_rate : 48000;
        double t_sec = corru_update_audio_time(output->nb_samples, rate);
        CorruConfig cfg = corru_active_cfg(t_sec);
        if (audio_hooks_enabled(&cfg)) {
            atomic_store(&g_swr_active, 1);
            uint8_t *const *adata = output->extended_data ? output->extended_data : output->data;
            corru_apply_audio_buffers(&cfg, adata, output->nb_samples,
                                      (enum AVSampleFormat)output->format,
                                      output->ch_layout.nb_channels);
        }
    }
    return ret;
}

int avformat_write_header(AVFormatContext *s, AVDictionary **options) {
    corru_ensure_init();
    if (!real_avformat_write_header) return -1;

    if (s && g_cfg.header_meta > 0.0 && g_cfg.intensity > 0.0 && fn_av_dict_set) {
        static const char *const titles[] = {
            "C0RRU_STR3AM_0xDEAD",
            "SYNTH_SIGNAL_DRIFT",
            "HEADER_CRIME_//_NO_SIGNAL",
            "M1SMATCHED_C0NT4INER",
        };
        static const char *const comments[] = {
            "timebase=erratic; range=undefined; parity=broken",
            "corrupted by libcorru header_meta hook",
            "BT.2020? BT.601? yes.",
            "0x00ff00ff // non-monotonic dream",
        };
        static const char *const encoders[] = {
            "Lavc62.corru.0xBAD",
            "x264-glitch-header",
            "corru-muxer-9000",
        };
        uint64_t rng = g_cfg.seed ^ 0x484541444552ULL;
        fn_av_dict_set(&s->metadata, "title", titles[xorshift64(&rng) % 4u], 0);
        fn_av_dict_set(&s->metadata, "comment", comments[xorshift64(&rng) % 4u], 0);
        fn_av_dict_set(&s->metadata, "encoder", encoders[xorshift64(&rng) % 3u], 0);
    }

    return real_avformat_write_header(s, options);
}

int avcodec_send_frame(AVCodecContext *avctx, const AVFrame *frame) {
    corru_ensure_init();
    if (!real_avcodec_send_frame) return -1;

    if (!frame) {
        pthread_mutex_lock(&g_chaos_mutex);
        if (g_chaos_frozen && g_chaos_avctx == avctx && fn_av_frame_free) {
            fn_av_frame_free(&g_chaos_frozen);
            g_chaos_freeze_rem = 0;
            g_chaos_avctx = NULL;
        }
        pthread_mutex_unlock(&g_chaos_mutex);
        return real_avcodec_send_frame(avctx, NULL);
    }

    int writable = 1;
    if (fn_av_frame_is_writable) {
        writable = fn_av_frame_is_writable((AVFrame *)(uintptr_t)frame);
    }

    double t_sec = atomic_load(&g_cur_video_sec);
    if (frame->width > 0 && frame->height > 0) {
        AVRational tb = (frame->time_base.den > 0)
                            ? frame->time_base
                            : ((avctx && avctx->time_base.den > 0) ? avctx->time_base : (AVRational){1, 30});
        t_sec = corru_update_video_time(frame->pts, tb);
    } else if (frame->nb_samples > 0 && frame->width == 0) {
        if (!atomic_load(&g_swr_active)) {
            int sr = frame->sample_rate > 0 ? frame->sample_rate : (avctx ? avctx->sample_rate : 48000);
            t_sec = corru_update_audio_time(frame->nb_samples, sr);
        } else {
            t_sec = atomic_load(&g_cur_audio_sec);
        }
    }
    CorruConfig cfg = corru_active_cfg(t_sec);

    if (writable) {
        if (frame->width > 0 && frame->height > 0 && !atomic_load(&g_sws_active)) {
            if (video_hooks_enabled(&cfg)) {
                uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
                corru_apply_video_planes(&cfg, frame->data, frame->linesize,
                                         frame->width, frame->height,
                                         frame->format, fid);
            }
        } else if (frame->nb_samples > 0 && frame->width == 0 && !atomic_load(&g_swr_active)) {
            if (audio_hooks_enabled(&cfg) &&
                frame->ch_layout.nb_channels > 0) {
                uint8_t *const *adata = frame->extended_data ? frame->extended_data : frame->data;
                corru_apply_audio_buffers(&cfg, adata, frame->nb_samples,
                                          (enum AVSampleFormat)frame->format,
                                          frame->ch_layout.nb_channels);
            }
        }

        if (frame->width > 0 && frame->height > 0 &&
            cfg.header_meta > 0.0 && cfg.intensity > 0.0) {
            static const enum AVColorSpace spcs[] = {
                AVCOL_SPC_BT709, AVCOL_SPC_BT470BG, AVCOL_SPC_SMPTE170M, AVCOL_SPC_BT2020_NCL
            };
            static const enum AVColorPrimaries pris[] = {
                AVCOL_PRI_BT709, AVCOL_PRI_BT470M, AVCOL_PRI_SMPTE170M, AVCOL_PRI_BT2020
            };
            static const enum AVColorTransferCharacteristic trcs[] = {
                AVCOL_TRC_BT709, AVCOL_TRC_GAMMA22, AVCOL_TRC_LINEAR, AVCOL_TRC_BT2020_10
            };
            static const AVRational sars[] = {
                {1, 1}, {16, 15}, {8, 9}, {4, 3}
            };
            double hm = corru_eff(cfg.header_meta, cfg.intensity);
            uint64_t fid = atomic_load(&g_frame_seq);
            uint64_t rng = cfg.seed ^ (fid * 0x9e3779b97f4a7c15ULL) ^ 0x4d455441ULL;
            AVFrame *mf = (AVFrame *)(uintptr_t)frame;
            if ((xorshift64(&rng) % 1000u) < (uint64_t)(hm * 850.0)) {
                mf->colorspace = spcs[xorshift64(&rng) % 4u];
                mf->color_primaries = pris[xorshift64(&rng) % 4u];
                mf->color_trc = trcs[xorshift64(&rng) % 4u];
                mf->color_range = (xorshift64(&rng) & 1u) ? AVCOL_RANGE_JPEG : AVCOL_RANGE_MPEG;
                mf->sample_aspect_ratio = sars[xorshift64(&rng) % 4u];
            }
        }

        if (frame->width > 0 && frame->height > 0 &&
            cfg.header_pts > 0.0 && cfg.intensity > 0.0 &&
            frame->pts != AV_NOPTS_VALUE) {
            double hp = corru_eff(cfg.header_pts, cfg.intensity);
            int max_jit = (int)lrint(hp * 12.0);
            if (max_jit > 0) {
                AVFrame *mf = (AVFrame *)(uintptr_t)frame;
                uint64_t rng = cfg.seed ^ (uint64_t)frame->pts ^ 0x505453ULL;
                int64_t jit = (int64_t)(xorshift64(&rng) % (uint64_t)(2 * max_jit + 1)) - max_jit;
                pthread_mutex_lock(&g_timing_mutex);
                TimingTracked *slot = get_timing_slot(avctx);
                int64_t candidate = mf->pts + jit;
                if (slot && slot->prev_frame_pts != AV_NOPTS_VALUE && candidate <= slot->prev_frame_pts) {
                    candidate = slot->prev_frame_pts + 1;
                }
                mf->pts = candidate;
                if (slot) slot->prev_frame_pts = candidate;
                pthread_mutex_unlock(&g_timing_mutex);
            }
        }
    }

    if (frame->width > 0 && frame->height > 0 && avctx &&
        avctx->codec_type == AVMEDIA_TYPE_VIDEO &&
        cfg.frame_chaos > 0.0 && cfg.intensity > 0.0 &&
        fn_av_frame_clone && fn_av_frame_free) {
        double fc = corru_eff(cfg.frame_chaos, cfg.intensity);
        uint64_t fseq = atomic_fetch_add(&g_frame_seq, 1);
        AVFrame *send_copy = NULL;

        pthread_mutex_lock(&g_chaos_mutex);
        if (g_chaos_freeze_rem > 0 && g_chaos_frozen && g_chaos_avctx == avctx &&
            g_chaos_frozen->width == frame->width &&
            g_chaos_frozen->height == frame->height &&
            g_chaos_frozen->format == frame->format) {
            send_copy = fn_av_frame_clone(g_chaos_frozen);
            g_chaos_freeze_rem--;
            pthread_mutex_unlock(&g_chaos_mutex);
            if (send_copy) {
                send_copy->pts = frame->pts;
                int ret = real_avcodec_send_frame(avctx, send_copy);
                fn_av_frame_free(&send_copy);
                return ret;
            }
        } else {
            uint64_t r = xorshift64(&g_chaos_rng);
            if (fseq > 2 && (r % 1000u) < (uint64_t)(fc * 180.0)) {
                pthread_mutex_unlock(&g_chaos_mutex);
                return 0;
            }
            if (((r >> 12) % 1000u) < (uint64_t)(fc * 220.0)) {
                if (g_chaos_frozen) {
                    fn_av_frame_free(&g_chaos_frozen);
                }
                g_chaos_frozen = fn_av_frame_clone(frame);
                g_chaos_avctx = avctx;
                g_chaos_freeze_rem = 1 + (int)((r >> 24) % (uint64_t)(1 + (int)(fc * 4.0)));
            }
            pthread_mutex_unlock(&g_chaos_mutex);
        }
    }

    return real_avcodec_send_frame(avctx, frame);
}

int avcodec_receive_packet(AVCodecContext *avctx, AVPacket *avpkt) {
    corru_ensure_init();
    if (!real_avcodec_receive_packet) return -1;

    int ret = real_avcodec_receive_packet(avctx, avpkt);
    if (ret == 0 && avpkt) {
        double t_sec = atomic_load(&g_cur_video_sec);
        if (avctx && avctx->codec_type == AVMEDIA_TYPE_VIDEO) {
            AVRational tb = {0, 0};
            if (avpkt->time_base.den > 0 && avpkt->time_base.num > 0) tb = avpkt->time_base;
            else if (avctx->time_base.den > 0 && avctx->time_base.num > 0) tb = avctx->time_base;
            else if (avctx->pkt_timebase.den > 0 && avctx->pkt_timebase.num > 0) tb = avctx->pkt_timebase;
            else if (avctx->framerate.num > 0 && avctx->framerate.den > 0) {
                tb = (AVRational){avctx->framerate.den, avctx->framerate.num};
            } else {
                tb = (AVRational){1, 30};
            }
            int64_t ts = (avpkt->pts != AV_NOPTS_VALUE) ? avpkt->pts : avpkt->dts;
            if (ts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
                t_sec = (double)ts * (double)tb.num / (double)tb.den;
            }
        } else if (avctx && avctx->codec_type == AVMEDIA_TYPE_AUDIO) {
            t_sec = atomic_load(&g_cur_audio_sec);
            AVRational tb = (avpkt->time_base.den > 0)
                                ? avpkt->time_base
                                : (avctx->time_base.den > 0 ? avctx->time_base : avctx->pkt_timebase);
            int64_t ts = (avpkt->pts != AV_NOPTS_VALUE) ? avpkt->pts : avpkt->dts;
            if (ts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
                t_sec = (double)ts * (double)tb.num / (double)tb.den;
            }
        }
        CorruConfig cfg = corru_active_cfg(t_sec);

        uint64_t pid = atomic_fetch_add(&g_pkt_seq, 1);
        uint64_t rng = cfg.seed ^ (pid * 0x517cc1b727220a95ULL);
        uint64_t p_idx = pid;

        pthread_mutex_lock(&g_timing_mutex);
        TimingTracked *slot = get_timing_slot(avctx);
        if (slot) {
            p_idx = ++slot->pkt_count;
        }
        if (cfg.header_pts > 0.0 && cfg.intensity > 0.0 && avpkt->dts != AV_NOPTS_VALUE) {
            double pts_str = corru_eff(cfg.header_pts, cfg.intensity);
            int64_t base_dur = (avpkt->duration > 0) ? avpkt->duration : 1;
            int64_t max_jit = (int64_t)lrint(pts_str * ((double)base_dur * 1.5 + 12.0));
            int64_t d_jit = (max_jit > 0)
                                ? ((int64_t)(xorshift64(&rng) % (uint64_t)(2 * max_jit + 1)) - max_jit)
                                : 0;
            int64_t new_dts = avpkt->dts + d_jit;
            if (slot && slot->prev_dts != AV_NOPTS_VALUE && new_dts <= slot->prev_dts) {
                new_dts = slot->prev_dts + 1;
            }
            avpkt->dts = new_dts;
            if (slot) slot->prev_dts = new_dts;

            if (avpkt->pts != AV_NOPTS_VALUE) {
                int64_t p_jit = (max_jit > 0)
                                    ? ((int64_t)(xorshift64(&rng) % (uint64_t)(2 * max_jit + 1)) - max_jit)
                                    : 0;
                int64_t new_pts = avpkt->pts + p_jit;
                if (new_pts < new_dts) new_pts = new_dts;
                avpkt->pts = new_pts;
            }
            if (avpkt->duration > 0) {
                int64_t dur_jit = (max_jit > 0)
                                      ? ((int64_t)(xorshift64(&rng) % (uint64_t)(max_jit + 1)) - max_jit / 2)
                                      : 0;
                int64_t new_dur = avpkt->duration + dur_jit;
                if (new_dur < 1) new_dur = 1;
                avpkt->duration = new_dur;
            }
        } else if (slot && avpkt->dts != AV_NOPTS_VALUE) {
            slot->prev_dts = avpkt->dts;
        }
        pthread_mutex_unlock(&g_timing_mutex);

        if (cfg.header_meta > 0.0 && cfg.intensity > 0.0 && p_idx > 2) {
            double hm = corru_eff(cfg.header_meta, cfg.intensity);
            if ((xorshift64(&rng) % 1000u) < (uint64_t)(hm * 220.0)) {
                avpkt->flags ^= AV_PKT_FLAG_KEY;
            }
        }

        if (avpkt->data && avpkt->size > 64 && cfg.packet_nibble > 0.0 &&
            !(avpkt->flags & AV_PKT_FLAG_KEY)) {
            double strength = corru_eff(cfg.packet_nibble, cfg.intensity);
            uint64_t rng2 = cfg.seed ^ (pid * 0x517cc1b727220a95ULL) ^ 0x4e494242ULL;
            if ((xorshift64(&rng2) % 1000u) < (uint64_t)(strength * 1000.0)) {
                int start = 32;
                int end = avpkt->size - 8;
                if (end > start + 8) {
                    int span = end - start;
                    int n_bytes = 1 + (int)(strength * (double)span / 384.0);
                    if (n_bytes > 16) n_bytes = 16;

                    for (int i = 0; i < n_bytes; i++) {
                        int pos = start + (int)(xorshift64(&rng2) % (uint64_t)span);
                        if (pos >= 2 && avpkt->data[pos - 2] == 0 && avpkt->data[pos - 1] == 0) {
                            continue;
                        }
                        uint8_t bit = (uint8_t)(1u << (xorshift64(&rng2) % 4u));
                        avpkt->data[pos] ^= bit;
                    }
                }
            }
        }

        if (avctx && avctx->codec_type == AVMEDIA_TYPE_VIDEO) {
            corru_apply_datamosh(&cfg, avpkt, pid, 1, t_sec);
            corru_apply_nal_smash(&cfg, avpkt, pid, t_sec);
            corru_apply_ref_desync(&cfg, avpkt, pid);
        }
        corru_apply_bitstream_chop(&cfg, avpkt, pid);
    }
    return ret;
}

int av_read_frame(AVFormatContext *s, AVPacket *pkt) {
    corru_ensure_init();
    if (!real_av_read_frame) return -1;

    int ret = real_av_read_frame(s, pkt);
    if (ret == 0 && s && pkt &&
        pkt->stream_index >= 0 &&
        (unsigned int)pkt->stream_index < s->nb_streams &&
        s->streams && s->streams[pkt->stream_index] &&
        s->streams[pkt->stream_index]->codecpar &&
        s->streams[pkt->stream_index]->codecpar->codec_type == AVMEDIA_TYPE_VIDEO) {
        int64_t ts = (pkt->pts != AV_NOPTS_VALUE) ? pkt->pts : pkt->dts;
        double t_sec = corru_update_video_time(ts, s->streams[pkt->stream_index]->time_base);
        CorruConfig cfg = corru_active_cfg(t_sec);
        uint64_t did = atomic_fetch_add(&g_demux_pkt_seq, 1);

        corru_apply_datamosh(&cfg, pkt, did, 0, t_sec);

        if (pkt->data && pkt->size > 64 &&
            cfg.demux_rot > 0.0 && cfg.intensity > 0.0 &&
            (pkt->flags & AV_PKT_FLAG_KEY) == 0) {
            double strength = corru_eff(cfg.demux_rot, cfg.intensity);
            uint64_t rng = cfg.seed ^ (did * 0x9e3779b97f4a7c15ULL) ^ 0x44454d5558ULL;

            if ((xorshift64(&rng) % 1000u) < (uint64_t)(strength * 750.0)) {
                int writable_ok = 1;
                if (fn_av_packet_make_writable) {
                    writable_ok = (fn_av_packet_make_writable(pkt) >= 0);
                }
                if (writable_ok && pkt->data && pkt->size > 64) {
                    int start = pkt->size / 6;
                    if (start < 64) start = 64;
                    int end = pkt->size - 8;
                    if (end > start + 8) {
                        int span = end - start;
                        int n_bytes = 1 + (int)(strength * 6.0);
                        for (int i = 0; i < n_bytes; i++) {
                            int pos = start + (int)(xorshift64(&rng) % (uint64_t)span);
                            if (pos >= 2 && pkt->data[pos - 2] == 0 && pkt->data[pos - 1] == 0) {
                                continue;
                            }
                            uint8_t bit = (uint8_t)(1u << (xorshift64(&rng) % 5u));
                            pkt->data[pos] ^= bit;
                        }
                    }
                }
            }
        }
        corru_apply_ref_desync(&cfg, pkt, did);
    }
    return ret;
}

int avcodec_receive_frame(AVCodecContext *avctx, AVFrame *frame) {
    corru_ensure_init();
    if (!real_avcodec_receive_frame) return -1;

    int ret = real_avcodec_receive_frame(avctx, frame);
    if (ret != 0) {
        if (avctx && g_cfg.decode_skip > 0.0) {
            pthread_mutex_lock(&g_decode_mutex);
            if (g_decode_avctx == avctx && g_decode_frozen && fn_av_frame_free) {
                fn_av_frame_free(&g_decode_frozen);
                g_decode_freeze_rem = 0;
                g_decode_avctx = NULL;
            }
            pthread_mutex_unlock(&g_decode_mutex);
        }
        return ret;
    }

    if (!avctx || avctx->codec_type != AVMEDIA_TYPE_VIDEO ||
        !frame || frame->width <= 0 || frame->height <= 0) {
        return ret;
    }

    AVRational tb = (frame->time_base.den > 0)
                        ? frame->time_base
                        : (avctx->pkt_timebase.den > 0
                               ? avctx->pkt_timebase
                               : (avctx->time_base.den > 0 ? avctx->time_base : (AVRational){1, 30}));
    int64_t ts = (frame->pts != AV_NOPTS_VALUE) ? frame->pts : frame->pkt_dts;
    double t_sec = corru_update_video_time(ts, tb);
    CorruConfig cfg = corru_active_cfg(t_sec);

    if (cfg.intensity <= 0.0) {
        return ret;
    }

    double ds = corru_eff(cfg.decode_skip, cfg.intensity);
    double mp = corru_eff(cfg.mem_poison, cfg.intensity);

    if (ds > 0.0) {
        pthread_mutex_lock(&g_decode_mutex);
        if (g_decode_freeze_rem > 0 && g_decode_frozen && g_decode_avctx == avctx &&
            g_decode_frozen->width == frame->width &&
            g_decode_frozen->height == frame->height &&
            g_decode_frozen->format == frame->format &&
            fn_av_frame_unref && fn_av_frame_ref) {
            int64_t orig_pts = frame->pts;
            int64_t orig_dts = frame->pkt_dts;
            fn_av_frame_unref(frame);
            if (fn_av_frame_ref(frame, g_decode_frozen) >= 0) {
                frame->pts = orig_pts;
                frame->pkt_dts = orig_dts;
            }
            g_decode_freeze_rem--;
            pthread_mutex_unlock(&g_decode_mutex);
            return ret;
        }

        uint64_t r = xorshift64(&g_decode_rng);
        if (fn_av_frame_clone && fn_av_frame_free &&
            (r % 1000u) < (uint64_t)(ds * 180.0)) {
            if (g_decode_frozen) {
                fn_av_frame_free(&g_decode_frozen);
            }
            g_decode_frozen = fn_av_frame_clone(frame);
            g_decode_avctx = avctx;
            g_decode_freeze_rem = 1 + (int)((r >> 16) % (uint64_t)(1 + (int)(ds * 3.0)));
        }
        pthread_mutex_unlock(&g_decode_mutex);

        if (is_supported_8bit_pixfmt(frame->format) &&
            frame->data[0] && frame->linesize[0] > 0) {
            int writable = 1;
            if (fn_av_frame_make_writable) {
                writable = (fn_av_frame_make_writable(frame) >= 0);
            } else if (fn_av_frame_is_writable) {
                writable = fn_av_frame_is_writable(frame);
            }
            if (writable && (xorshift64(&r) % 1000u) < (uint64_t)(ds * 650.0)) {
                int w0 = 0, h0 = 0;
                get_plane_dims(frame->format, frame->width, frame->height, 0,
                               frame->linesize[0], &w0, &h0);
                if (w0 > 32 && h0 >= 16 && w0 <= 8192) {
                    uint8_t tmp[8192];
                    int n_slices = 1 + (int)(ds * 5.0);
                    int max_shift = 8 + (int)(ds * 40.0);
                    if (max_shift >= w0) max_shift = w0 - 1;
                    for (int i = 0; i < n_slices; i++) {
                        int by = (int)(xorshift64(&r) % (uint64_t)(h0 / 16)) * 16;
                        int shift = 1 + (int)(xorshift64(&r) % (uint64_t)max_shift);
                        if (xorshift64(&r) & 1u) shift = -shift;
                        for (int dy = 0; dy < 16 && by + dy < h0; dy++) {
                            uint8_t *row = frame->data[0] + (size_t)(by + dy) * (size_t)frame->linesize[0];
                            if (shift > 0) {
                                memcpy(tmp, row + w0 - shift, (size_t)shift);
                                memmove(row + shift, row, (size_t)(w0 - shift));
                                memcpy(row, tmp, (size_t)shift);
                            } else {
                                int s = -shift;
                                memcpy(tmp, row, (size_t)s);
                                memmove(row, row + s, (size_t)(w0 - s));
                                memcpy(row + w0 - s, tmp, (size_t)s);
                            }
                        }
                    }
                }
            }
        }
    }

    if (mp > 0.0 && is_supported_8bit_pixfmt(frame->format) &&
        !atomic_load(&g_sws_active)) {
        int writable = 1;
        if (fn_av_frame_make_writable) {
            writable = (fn_av_frame_make_writable(frame) >= 0);
        } else if (fn_av_frame_is_writable) {
            writable = fn_av_frame_is_writable(frame);
        }
        if (writable) {
            uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
            uint64_t r_mem = cfg.seed ^ (fid * 0x9e3779b97f4a7c15ULL) ^ 0x4d454d50ULL;
            apply_mem_poison_planes(frame->data, frame->linesize,
                                    frame->width, frame->height, frame->format, mp, &r_mem);
        }
    }
    return ret;
}
