#define _GNU_SOURCE
#include <dlfcn.h>
#include <math.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <libavcodec/avcodec.h>
#include <libavcodec/packet.h>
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
#define ECHO_MAX_BYTES (16u * 1024u * 1024u)
#define AUDIO_RING_CAP 4096u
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
    double audio_drift;
    double audio_crush;
    double audio_packet;
    double packet_nibble;
    int verbose;
} CorruConfig;

typedef struct {
    SwsContext *ctx;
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
    .audio_drift = 0.0,
    .audio_crush = 0.0,
    .audio_packet = 0.0,
    .packet_nibble = 0.0,
    .verbose = 0,
};

static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;

/* Real FFmpeg function pointers resolved via dlsym(RTLD_NEXT, ...) */
static int (*real_sws_scale)(SwsContext *c, const uint8_t *const srcSlice[],
                             const int srcStride[], int srcSliceY, int srcSliceH,
                             uint8_t *const dst[], const int dstStride[]) = NULL;

static int (*real_sws_setColorspaceDetails)(SwsContext *c, const int inv_table[4],
                                            int srcRange, const int table[4],
                                            int dstRange, int brightness,
                                            int contrast, int saturation) = NULL;

static SwsContext *(*real_sws_getContext)(int srcW, int srcH, enum AVPixelFormat srcFormat,
                                          int dstW, int dstH, enum AVPixelFormat dstFormat,
                                          int flags, SwsFilter *srcFilter,
                                          SwsFilter *dstFilter, const double *param) = NULL;

static SwsContext *(*real_sws_getCachedContext)(SwsContext *context, int srcW, int srcH,
                                                enum AVPixelFormat srcFormat, int dstW, int dstH,
                                                enum AVPixelFormat dstFormat, int flags,
                                                SwsFilter *srcFilter, SwsFilter *dstFilter,
                                                const double *param) = NULL;

static void (*real_sws_freeContext)(SwsContext *swsContext) = NULL;
static void (*real_sws_free_context)(SwsContext **ctx) = NULL;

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

/* Optional libavutil helpers resolved via dlsym(RTLD_DEFAULT, ...) */
static int (*fn_av_opt_get_int)(void *obj, const char *name, int search_flags, int64_t *out_val) = NULL;
static int (*fn_av_opt_get_pixel_fmt)(void *obj, const char *name, int search_flags, enum AVPixelFormat *out_fmt) = NULL;
static int (*fn_av_opt_get_sample_fmt)(void *obj, const char *name, int search_flags, enum AVSampleFormat *out_fmt) = NULL;
static int (*fn_av_frame_is_writable)(AVFrame *frame) = NULL;

/* Context tracking tables */
static pthread_mutex_t g_ctx_mutex = PTHREAD_MUTEX_INITIALIZER;
static SwsTracked g_sws_table[CTX_TABLE_CAP];
static SwrTracked g_swr_table[CTX_TABLE_CAP];

/* Pipeline stage coordination to avoid double-processing */
static atomic_int g_sws_active = 0;
static atomic_int g_swr_active = 0;
static atomic_uint_fast64_t g_frame_seq = 0;
static atomic_uint_fast64_t g_pkt_seq = 0;

/* Temporal echo state (protected by g_echo_mutex) */
static pthread_mutex_t g_echo_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_echo_buf = NULL;
static size_t g_echo_cap = 0;
static size_t g_echo_valid_len = 0;

/* Audio drift / crush state (protected by g_audio_mutex) */
static pthread_mutex_t g_audio_mutex = PTHREAD_MUTEX_INITIALIZER;
static float g_audio_ring[AUDIO_RING_CAP];
static size_t g_audio_ring_pos = 0;
static double g_audio_phase = 0.0;
static float g_audio_hold[AUDIO_MAX_CH];
static int g_audio_hold_pos = 0;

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

static void corru_init_impl(void) {
    g_cfg.seed = env_u64("CORRU_SEED", 0x434f525255ULL);
    g_cfg.intensity = env_double("CORRU_INTENSITY", 1.0, 0.0, 4.0);
    g_cfg.chroma_shift = env_double("CORRU_CHROMA_SHIFT", 0.0, 0.0, 2.0);
    g_cfg.luma_quant = env_double("CORRU_LUMA_QUANT", 0.0, 0.0, 1.0);
    g_cfg.color_matrix = env_double("CORRU_COLOR_MATRIX", 0.0, 0.0, 2.0);
    g_cfg.slice_jitter = env_double("CORRU_SLICE_JITTER", 0.0, 0.0, 2.0);
    g_cfg.temporal_echo = env_double("CORRU_TEMPORAL_ECHO", 0.0, 0.0, 1.0);
    g_cfg.audio_drift = env_double("CORRU_AUDIO_DRIFT", 0.0, 0.0, 2.0);
    g_cfg.audio_crush = env_double("CORRU_AUDIO_CRUSH", 0.0, 0.0, 1.0);
    g_cfg.audio_packet = env_double("CORRU_AUDIO_PACKET", 0.0, 0.0, 1.0);
    g_cfg.packet_nibble = env_double("CORRU_PACKET_NIBBLE", 0.0, 0.0, 1.0);
    g_cfg.verbose = (int)env_u64("CORRU_VERBOSE", 0);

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

    fn_av_opt_get_int = dlsym(RTLD_DEFAULT, "av_opt_get_int");
    fn_av_opt_get_pixel_fmt = dlsym(RTLD_DEFAULT, "av_opt_get_pixel_fmt");
    fn_av_opt_get_sample_fmt = dlsym(RTLD_DEFAULT, "av_opt_get_sample_fmt");
    fn_av_frame_is_writable = dlsym(RTLD_DEFAULT, "av_frame_is_writable");

    if (g_cfg.verbose) {
        fprintf(stderr,
                "[corru] init seed=0x%llx intensity=%.2f chroma=%.2f luma=%.2f "
                "cmatrix=%.2f jitter=%.2f echo=%.2f audio=%.2f acrush=%.2f apkt=%.2f pkt=%.2f\n",
                (unsigned long long)g_cfg.seed, g_cfg.intensity,
                g_cfg.chroma_shift, g_cfg.luma_quant, g_cfg.color_matrix,
                g_cfg.slice_jitter, g_cfg.temporal_echo, g_cfg.audio_drift,
                g_cfg.audio_crush, g_cfg.audio_packet, g_cfg.packet_nibble);
    }
}

static inline void corru_ensure_init(void) {
    pthread_once(&g_init_once, corru_init_impl);
}

/* -------------------------------------------------------------------------- */
/* Context Tracking                                                           */
/* -------------------------------------------------------------------------- */

static void track_sws(SwsContext *ctx, int dst_w, int dst_h, int dst_fmt) {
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

static void untrack_sws(SwsContext *ctx) {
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

static int lookup_sws(SwsContext *ctx, int *dst_w, int *dst_h, int *dst_fmt) {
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

static int lookup_swr(struct SwrContext *ctx, enum AVSampleFormat *fmt, int *channels) {
    if (!ctx) return 0;
    pthread_mutex_lock(&g_ctx_mutex);
    for (int i = 0; i < CTX_TABLE_CAP; i++) {
        if (g_swr_table[i].ctx == ctx) {
            *fmt = g_swr_table[i].out_fmt;
            *channels = g_swr_table[i].out_channels;
            pthread_mutex_unlock(&g_ctx_mutex);
            return 1;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);

    if (fn_av_opt_get_sample_fmt && fn_av_opt_get_int) {
        enum AVSampleFormat sfmt = AV_SAMPLE_FMT_NONE;
        int64_t ch = 0;
        if (fn_av_opt_get_sample_fmt(ctx, "osf", 0, &sfmt) == 0 &&
            fn_av_opt_get_int(ctx, "och", 0, &ch) == 0 &&
            sfmt != AV_SAMPLE_FMT_NONE && ch > 0) {
            *fmt = sfmt;
            *channels = (int)ch;
            track_swr(ctx, sfmt, (int)ch, 48000);
            return 1;
        }
    }
    return 0;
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
    if (!plane || w < 16 || h < 4 || stride < w) return;
    int max_shift = (int)(1.0 + strength * 14.0);
    if (max_shift > w / 4) max_shift = w / 4;
    if (max_shift < 1) return;

    int band_h = 4 + (int)(xorshift64(rng) % 16);
    int cur_shift = 0;

    for (int y = 0; y < h; y++) {
        if (y % band_h == 0) {
            band_h = 4 + (int)(xorshift64(rng) % 20);
            uint64_t r = xorshift64(rng);
            if ((r % 100u) < (uint64_t)(18.0 + strength * 35.0)) {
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
    if (!plane || w <= 0 || h <= 0 || stride < w) return;

    int shift_bits = (int)(1.0 + strength * 4.0);
    if (shift_bits < 1) shift_bits = 1;
    if (shift_bits > 5) shift_bits = 5;
    uint8_t mask = (uint8_t)(0xFFu << shift_bits);
    int half_step = 1 << (shift_bits - 1);
    int dither_amp = (int)(strength * 8.0);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            int val = row[x];
            int q = (val & mask) + half_step;
            if (dither_amp > 0) {
                int n = (int)(xorshift64(rng) % (uint64_t)(2 * dither_amp + 1)) - dither_amp;
                q += n;
            }
            int blended = (int)((1.0 - strength * 0.65) * val + (strength * 0.65) * q);
            row[x] = clamp_u8(blended);
        }
    }
}

static void apply_chroma_shift_plane(uint8_t *plane, int stride, int w, int h,
                                     double strength, int dir, uint64_t frame_id,
                                     uint64_t *rng) {
    if (!plane || w < 8 || h < 2 || stride < w) return;

    int dx = (int)(1.0 + strength * 8.0) * dir;
    if (dx > w / 4) dx = w / 4;
    if (dx < -w / 4) dx = -w / 4;

    double gain = 1.0 + dir * 0.12 * strength * sin((double)frame_id * 0.09);
    int bias = (int)(dir * 6.0 * strength * cos((double)frame_id * 0.05));

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        int row_dx = dx + (int)((xorshift64(rng) % 3) - 1);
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

    double alpha = clamp_d(strength * 0.55, 0.0, 0.72);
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

static void corru_apply_video_planes(uint8_t *const planes[], const int strides[],
                                     int width, int height, int pix_fmt,
                                     uint64_t frame_id) {
    if (!planes || !strides || height <= 0) return;
    if (!is_supported_8bit_pixfmt(pix_fmt)) return;

    double intensity = g_cfg.intensity;
    if (intensity <= 0.0) return;

    uint64_t rng = g_cfg.seed ^ (frame_id * 0x9e3779b97f4a7c15ULL);
    if (rng == 0) rng = 0x123456789abcdef0ULL;

    if (planes[0] && strides[0] > 0) {
        int w0 = 0, h0 = 0;
        get_plane_dims(pix_fmt, width, height, 0, strides[0], &w0, &h0);
        if (w0 > 0 && h0 > 0) {
            if (g_cfg.slice_jitter > 0.0) {
                apply_slice_jitter_plane(planes[0], strides[0], w0, h0,
                                         g_cfg.slice_jitter * intensity, &rng);
            }
            if (g_cfg.luma_quant > 0.0) {
                apply_luma_quant_plane(planes[0], strides[0], w0, h0,
                                       clamp_d(g_cfg.luma_quant * intensity, 0.0, 1.0),
                                       &rng);
            }
            if (g_cfg.temporal_echo > 0.0) {
                apply_temporal_echo_plane(planes[0], strides[0], w0, h0,
                                          clamp_d(g_cfg.temporal_echo * intensity, 0.0, 1.0));
            }
        }
    }

    if (g_cfg.chroma_shift > 0.0) {
        double cs = g_cfg.chroma_shift * intensity;
        for (int p = 1; p <= 2; p++) {
            if (!planes[p] || strides[p] <= 0) continue;
            int wp = 0, hp = 0;
            get_plane_dims(pix_fmt, width, height, p, strides[p], &wp, &hp);
            if (wp > 0 && hp > 0) {
                int dir = (p == 1) ? 1 : -1;
                apply_chroma_shift_plane(planes[p], strides[p], wp, hp,
                                         cs, dir, frame_id, &rng);
                if (g_cfg.slice_jitter > 0.0) {
                    apply_slice_jitter_plane(planes[p], strides[p], wp, hp,
                                             g_cfg.slice_jitter * intensity * 0.5, &rng);
                }
            }
        }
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

static void corru_apply_audio_buffers(uint8_t *const *out, int nb_samples,
                                      enum AVSampleFormat fmt, int channels) {
    if (!out || nb_samples <= 0 || channels <= 0) return;
    if (!audio_format_supported(fmt)) return;

    double drift_strength = g_cfg.audio_drift * g_cfg.intensity;
    double crush_strength = clamp_d(g_cfg.audio_crush * g_cfg.intensity, 0.0, 1.0);
    if (drift_strength <= 0.0 && crush_strength <= 0.0) return;

    double mod_depth = clamp_d(drift_strength * 0.25, 0.0, 0.5);
    double echo_mix = clamp_d(drift_strength * 0.22, 0.0, 0.45);
    double drift_crush_levels = (drift_strength > 0.4) ? (256.0 / (1.0 + drift_strength * 3.0)) : 0.0;
    double phase_step = (2.0 * M_PI * (37.0 + (double)(g_cfg.seed % 83))) / 48000.0;

    int hold_n = (crush_strength > 0.0) ? (1 + (int)floor(crush_strength * 10.0)) : 1;
    double crush_bits = 12.0 - crush_strength * 8.0;
    float crush_q_levels = (crush_strength > 0.0) ? (float)pow(2.0, crush_bits - 1.0) : 0.0f;

    pthread_mutex_lock(&g_audio_mutex);

    for (int s = 0; s < nb_samples; s++) {
        float lfo = 0.0f;
        float delayed = 0.0f;
        if (drift_strength > 0.0) {
            lfo = (float)sin(g_audio_phase);
            g_audio_phase += phase_step;
            size_t tap = (g_audio_ring_pos + AUDIO_RING_CAP - 1024u) % AUDIO_RING_CAP;
            delayed = g_audio_ring[tap];
        }

        int hold_update = (hold_n <= 1) || (g_audio_hold_pos == 0);

        for (int c = 0; c < channels; c++) {
            float x = audio_read_sample(out, fmt, channels, s, c);
            float y = x;

            if (drift_strength > 0.0) {
                if (c == 0) {
                    g_audio_ring[g_audio_ring_pos] = x;
                }
                y = x * (1.0f - (float)mod_depth + (float)mod_depth * lfo) +
                    (float)echo_mix * delayed;
                if (drift_crush_levels > 1.0) {
                    y = roundf(y * (float)drift_crush_levels) / (float)drift_crush_levels;
                }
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

            audio_write_sample(out, fmt, channels, s, c, y);
        }

        if (drift_strength > 0.0) {
            g_audio_ring_pos = (g_audio_ring_pos + 1u) % AUDIO_RING_CAP;
        }
        if (hold_n > 1) {
            g_audio_hold_pos = (g_audio_hold_pos + 1) % hold_n;
        }
    }

    if (g_audio_phase > 2.0 * M_PI * 1000.0) {
        g_audio_phase = fmod(g_audio_phase, 2.0 * M_PI);
    }

    pthread_mutex_unlock(&g_audio_mutex);
}

/* -------------------------------------------------------------------------- */
/* Intercepted FFmpeg Functions                                               */
/* -------------------------------------------------------------------------- */

SwsContext *sws_getContext(int srcW, int srcH, enum AVPixelFormat srcFormat,
                           int dstW, int dstH, enum AVPixelFormat dstFormat,
                           int flags, SwsFilter *srcFilter,
                           SwsFilter *dstFilter, const double *param) {
    corru_ensure_init();
    if (!real_sws_getContext) return NULL;
    SwsContext *ctx = real_sws_getContext(srcW, srcH, srcFormat, dstW, dstH,
                                          dstFormat, flags, srcFilter, dstFilter, param);
    if (ctx) track_sws(ctx, dstW, dstH, (int)dstFormat);
    return ctx;
}

SwsContext *sws_getCachedContext(SwsContext *context, int srcW, int srcH,
                                 enum AVPixelFormat srcFormat, int dstW, int dstH,
                                 enum AVPixelFormat dstFormat, int flags,
                                 SwsFilter *srcFilter, SwsFilter *dstFilter,
                                 const double *param) {
    corru_ensure_init();
    if (!real_sws_getCachedContext) return NULL;
    SwsContext *ctx = real_sws_getCachedContext(context, srcW, srcH, srcFormat,
                                                dstW, dstH, dstFormat, flags,
                                                srcFilter, dstFilter, param);
    if (ctx) track_sws(ctx, dstW, dstH, (int)dstFormat);
    return ctx;
}

void sws_freeContext(SwsContext *swsContext) {
    corru_ensure_init();
    untrack_sws(swsContext);
    if (real_sws_freeContext) real_sws_freeContext(swsContext);
}

void sws_free_context(SwsContext **ctx) {
    corru_ensure_init();
    if (ctx && *ctx) untrack_sws(*ctx);
    if (real_sws_free_context) real_sws_free_context(ctx);
}

int sws_setColorspaceDetails(SwsContext *c, const int inv_table[4],
                             int srcRange, const int table[4], int dstRange,
                             int brightness, int contrast, int saturation) {
    corru_ensure_init();
    if (!real_sws_setColorspaceDetails) return -1;

    double cm = g_cfg.color_matrix * g_cfg.intensity;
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

int sws_scale(SwsContext *c, const uint8_t *const srcSlice[],
              const int srcStride[], int srcSliceY, int srcSliceH,
              uint8_t *const dst[], const int dstStride[]) {
    corru_ensure_init();
    if (!real_sws_scale) return 0;

    int out_h = real_sws_scale(c, srcSlice, srcStride, srcSliceY, srcSliceH, dst, dstStride);
    if (out_h <= 0 || !dst || !dstStride) return out_h;

    if (g_cfg.chroma_shift > 0.0 || g_cfg.luma_quant > 0.0 ||
        g_cfg.slice_jitter > 0.0 || g_cfg.temporal_echo > 0.0) {
        atomic_store(&g_sws_active, 1);
        int dst_w = 0, dst_h = 0, dst_fmt = AV_PIX_FMT_NONE;
        if (!lookup_sws(c, &dst_w, &dst_h, &dst_fmt)) {
            dst_w = 0;
            dst_fmt = AV_PIX_FMT_NONE;
        }
        uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
        corru_apply_video_planes(dst, dstStride, dst_w, out_h, dst_fmt, fid);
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
    if (ret > 0 && out && (g_cfg.audio_drift > 0.0 || g_cfg.audio_crush > 0.0)) {
        atomic_store(&g_swr_active, 1);
        enum AVSampleFormat fmt = AV_SAMPLE_FMT_NONE;
        int channels = 0;
        if (lookup_swr(s, &fmt, &channels)) {
            corru_apply_audio_buffers(out, ret, fmt, channels);
        }
    }
    return ret;
}

int swr_convert_frame(struct SwrContext *swr, AVFrame *output, const AVFrame *input) {
    corru_ensure_init();
    if (!real_swr_convert_frame) return -1;

    int ret = real_swr_convert_frame(swr, output, input);
    if (ret >= 0 && output && output->nb_samples > 0 &&
        (g_cfg.audio_drift > 0.0 || g_cfg.audio_crush > 0.0) &&
        output->ch_layout.nb_channels > 0) {
        atomic_store(&g_swr_active, 1);
        uint8_t *const *adata = output->extended_data ? output->extended_data : output->data;
        corru_apply_audio_buffers(adata, output->nb_samples,
                                  (enum AVSampleFormat)output->format,
                                  output->ch_layout.nb_channels);
    }
    return ret;
}

int avcodec_send_frame(AVCodecContext *avctx, const AVFrame *frame) {
    corru_ensure_init();
    if (!real_avcodec_send_frame) return -1;

    if (frame) {
        int writable = 1;
        if (fn_av_frame_is_writable) {
            writable = fn_av_frame_is_writable((AVFrame *)(uintptr_t)frame);
        }

        if (writable) {
            if (frame->width > 0 && frame->height > 0 && !atomic_load(&g_sws_active)) {
                if (g_cfg.chroma_shift > 0.0 || g_cfg.luma_quant > 0.0 ||
                    g_cfg.slice_jitter > 0.0 || g_cfg.temporal_echo > 0.0) {
                    uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
                    corru_apply_video_planes(frame->data, frame->linesize,
                                             frame->width, frame->height,
                                             frame->format, fid);
                }
            } else if (frame->nb_samples > 0 && frame->width == 0 && !atomic_load(&g_swr_active)) {
                if ((g_cfg.audio_drift > 0.0 || g_cfg.audio_crush > 0.0) &&
                    frame->ch_layout.nb_channels > 0) {
                    uint8_t *const *adata = frame->extended_data ? frame->extended_data : frame->data;
                    corru_apply_audio_buffers(adata, frame->nb_samples,
                                              (enum AVSampleFormat)frame->format,
                                              frame->ch_layout.nb_channels);
                }
            }
        }
    }

    return real_avcodec_send_frame(avctx, frame);
}

int avcodec_receive_packet(AVCodecContext *avctx, AVPacket *avpkt) {
    corru_ensure_init();
    if (!real_avcodec_receive_packet) return -1;

    int ret = real_avcodec_receive_packet(avctx, avpkt);
    if (ret == 0 && avpkt && avpkt->data && avpkt->size > 64 && g_cfg.packet_nibble > 0.0) {
        if (!(avpkt->flags & AV_PKT_FLAG_KEY)) {
            double strength = clamp_d(g_cfg.packet_nibble * g_cfg.intensity, 0.0, 1.0);
            uint64_t pid = atomic_fetch_add(&g_pkt_seq, 1);
            uint64_t rng = g_cfg.seed ^ (pid * 0x517cc1b727220a95ULL);

            int start = 32;
            int end = avpkt->size - 8;
            if (end > start + 8) {
                int span = end - start;
                int n_bytes = 1 + (int)(strength * (double)span / 512.0);
                if (n_bytes > 16) n_bytes = 16;

                for (int i = 0; i < n_bytes; i++) {
                    int pos = start + (int)(xorshift64(&rng) % (uint64_t)span);
                    /* Avoid H.264/HEVC start-code prefixes */
                    if (pos >= 2 && avpkt->data[pos - 2] == 0 && avpkt->data[pos - 1] == 0) {
                        continue;
                    }
                    uint8_t bit = (uint8_t)(1u << (xorshift64(&rng) % 4u));
                    avpkt->data[pos] ^= bit;
                }
            }
        }
    }
    if (ret == 0 && avctx && avctx->codec_type == AVMEDIA_TYPE_AUDIO &&
        avpkt && avpkt->data && avpkt->size > 40 && g_cfg.audio_packet > 0.0) {
        double strength = clamp_d(g_cfg.audio_packet * g_cfg.intensity, 0.0, 1.0);
        uint64_t pid = atomic_fetch_add(&g_pkt_seq, 1);
        uint64_t rng = g_cfg.seed ^ (pid * 0x9e3779b97f4a7c15ULL);

        int start = avpkt->size / 2;
        if (start < 24) start = 24;
        int end = avpkt->size - 4;
        if (end > start + 4) {
            int span = end - start;
            int n_bytes = 1 + (int)(strength * 3.0);
            for (int i = 0; i < n_bytes; i++) {
                int pos = start + (int)(xorshift64(&rng) % (uint64_t)span);
                int delta = (xorshift64(&rng) & 1u) ? 1 : -1;
                avpkt->data[pos] = (uint8_t)(avpkt->data[pos] + delta);
            }
        }
    }
    return ret;
}
