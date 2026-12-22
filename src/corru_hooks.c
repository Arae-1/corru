#include "corru_internal.h"

#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct {
    atomic_uint seq;
    _Atomic uintptr_t ctx;
    int dst_w;
    int dst_h;
    int dst_fmt;
} SwsTracked;

typedef struct {
    atomic_uint seq;
    _Atomic uintptr_t ctx;
    enum AVSampleFormat out_fmt;
    int out_channels;
    int out_rate;
} SwrTracked;

typedef struct {
    AVCodecContext *avctx;
    int64_t prev_dts;
    int64_t prev_frame_pts;
    uint64_t pkt_count;
} TimingTracked;

typedef struct {
    pthread_mutex_t mutex;
    int seen_key;
    uint8_t *pframe_buf;
    size_t pframe_size;
    size_t pframe_cap;
    int bloom_rem;
    int cut_bloom_done;
} DatamoshState;

typedef struct {
    pthread_mutex_t mutex;
    AVCodecContext *avctx;
    AVFrame *frozen;
    int freeze_rem;
    uint64_t rng;
} CorruFreezeState;

/* Ref-desync cached P-frame payload (protected by g_ref_mutex) */
static pthread_mutex_t g_ref_mutex = PTHREAD_MUTEX_INITIALIZER;
static uint8_t *g_ref_pframe_buf = NULL;
static size_t g_ref_pframe_size = 0;
static size_t g_ref_pframe_cap = 0;
static uint64_t g_ref_rng = 0x726566646573796eULL;

/* Datamosh cached P-frame payloads and keyframe/bloom state */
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

/* Frame chaos & decode skip freeze states */
static CorruFreezeState g_chaos_state = {
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .avctx = NULL,
    .frozen = NULL,
    .freeze_rem = 0,
    .rng = 0x517cc1b727220a95ULL,
};

static CorruFreezeState g_decode_state = {
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .avctx = NULL,
    .frozen = NULL,
    .freeze_rem = 0,
    .rng = 0x9e3779b97f4a7c15ULL,
};

static pthread_once_t g_init_once = PTHREAD_ONCE_INIT;
static atomic_int g_init_done = 0;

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

/* Context tracking tables (open-addressed hash tables with seqlock reads) */
static pthread_mutex_t g_ctx_mutex = PTHREAD_MUTEX_INITIALIZER;
static SwsTracked g_sws_table[CTX_TABLE_CAP];
static SwrTracked g_swr_table[CTX_TABLE_CAP];

/* Pipeline stage coordination to avoid double-processing */
static atomic_int g_sws_active = 0;
static atomic_int g_swr_active = 0;
static atomic_uint_fast64_t g_frame_seq = 0;
static atomic_uint_fast64_t g_pkt_seq = 0;
static atomic_uint_fast64_t g_demux_pkt_seq = 0;

/* Packet/frame timing state (protected by g_timing_mutex) */
static pthread_mutex_t g_timing_mutex = PTHREAD_MUTEX_INITIALIZER;
static TimingTracked g_timing_table[TIMING_TABLE_CAP];

/* -------------------------------------------------------------------------- */
/* Initialization                                                             */
/* -------------------------------------------------------------------------- */

static void corru_init_impl(void) {
    corru_init_config();
    corru_dsp_init(g_cfg.seed);

    g_chaos_state.rng = g_cfg.seed ^ 0x517cc1b727220a95ULL;
    if (g_chaos_state.rng == 0) g_chaos_state.rng = 0x434f525255ULL;
    g_decode_state.rng = g_cfg.seed ^ 0x9e3779b97f4a7c15ULL;
    if (g_decode_state.rng == 0) g_decode_state.rng = 0x434f525255ULL;
    g_ref_rng = g_cfg.seed ^ 0x726566646573796eULL;
    if (g_ref_rng == 0) g_ref_rng = 0x434f525255ULL;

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
    atomic_store_explicit(&g_init_done, 1, memory_order_release);
}

static inline void corru_ensure_init(void) {
    if (__builtin_expect(!atomic_load_explicit(&g_init_done, memory_order_acquire), 0)) {
        pthread_once(&g_init_once, corru_init_impl);
    }
}

/* -------------------------------------------------------------------------- */
/* Lock-Free Seqlock Hash Context Tracking                                    */
/* -------------------------------------------------------------------------- */

static inline size_t ptr_hash_idx(const void *p, size_t cap) {
    uintptr_t v = (uintptr_t)p;
    return (size_t)(((v >> 4) * 2654435761u) & (cap - 1u));
}

static void track_sws(struct SwsContext *ctx, int dst_w, int dst_h, int dst_fmt) {
    if (!ctx) return;
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    pthread_mutex_lock(&g_ctx_mutex);
    int tomb_idx = -1;
    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        uintptr_t cur = atomic_load_explicit(&g_sws_table[i].ctx, memory_order_relaxed);
        if (cur == key) {
            unsigned s = atomic_load_explicit(&g_sws_table[i].seq, memory_order_relaxed);
            atomic_store_explicit(&g_sws_table[i].seq, s + 1u, memory_order_release);
            g_sws_table[i].dst_w = dst_w;
            g_sws_table[i].dst_h = dst_h;
            g_sws_table[i].dst_fmt = dst_fmt;
            atomic_store_explicit(&g_sws_table[i].seq, s + 2u, memory_order_release);
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
        if (cur == 1u && tomb_idx < 0) {
            tomb_idx = (int)i;
        } else if (cur == 0u) {
            size_t slot = (tomb_idx >= 0) ? (size_t)tomb_idx : i;
            unsigned s = atomic_load_explicit(&g_sws_table[slot].seq, memory_order_relaxed);
            atomic_store_explicit(&g_sws_table[slot].seq, s + 1u, memory_order_release);
            atomic_store_explicit(&g_sws_table[slot].ctx, key, memory_order_relaxed);
            g_sws_table[slot].dst_w = dst_w;
            g_sws_table[slot].dst_h = dst_h;
            g_sws_table[slot].dst_fmt = dst_fmt;
            atomic_store_explicit(&g_sws_table[slot].seq, s + 2u, memory_order_release);
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
    }
    if (tomb_idx >= 0) {
        size_t slot = (size_t)tomb_idx;
        unsigned s = atomic_load_explicit(&g_sws_table[slot].seq, memory_order_relaxed);
        atomic_store_explicit(&g_sws_table[slot].seq, s + 1u, memory_order_release);
        atomic_store_explicit(&g_sws_table[slot].ctx, key, memory_order_relaxed);
        g_sws_table[slot].dst_w = dst_w;
        g_sws_table[slot].dst_h = dst_h;
        g_sws_table[slot].dst_fmt = dst_fmt;
        atomic_store_explicit(&g_sws_table[slot].seq, s + 2u, memory_order_release);
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static void untrack_sws(struct SwsContext *ctx) {
    if (!ctx) return;
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    pthread_mutex_lock(&g_ctx_mutex);
    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        uintptr_t cur = atomic_load_explicit(&g_sws_table[i].ctx, memory_order_relaxed);
        if (cur == 0u) break;
        if (cur == key) {
            unsigned s = atomic_load_explicit(&g_sws_table[i].seq, memory_order_relaxed);
            atomic_store_explicit(&g_sws_table[i].seq, s + 1u, memory_order_release);
            atomic_store_explicit(&g_sws_table[i].ctx, (uintptr_t)1u, memory_order_relaxed);
            atomic_store_explicit(&g_sws_table[i].seq, s + 2u, memory_order_release);
            break;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static int lookup_sws(struct SwsContext *ctx, int *dst_w, int *dst_h, int *dst_fmt) {
    if (!ctx) return 0;
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        for (;;) {
            unsigned s1 = atomic_load_explicit(&g_sws_table[i].seq, memory_order_acquire);
            if (s1 & 1u) continue;
            uintptr_t cur = atomic_load_explicit(&g_sws_table[i].ctx, memory_order_relaxed);
            int w = g_sws_table[i].dst_w;
            int h = g_sws_table[i].dst_h;
            int fmt = g_sws_table[i].dst_fmt;
            atomic_thread_fence(memory_order_acquire);
            unsigned s2 = atomic_load_explicit(&g_sws_table[i].seq, memory_order_relaxed);
            if (s1 != s2) continue;

            if (cur == key) {
                *dst_w = w;
                *dst_h = h;
                *dst_fmt = fmt;
                return 1;
            }
            if (cur == 0u) {
                n = CTX_TABLE_CAP;
            }
            break;
        }
    }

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
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    pthread_mutex_lock(&g_ctx_mutex);
    int tomb_idx = -1;
    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        uintptr_t cur = atomic_load_explicit(&g_swr_table[i].ctx, memory_order_relaxed);
        if (cur == key) {
            unsigned s = atomic_load_explicit(&g_swr_table[i].seq, memory_order_relaxed);
            atomic_store_explicit(&g_swr_table[i].seq, s + 1u, memory_order_release);
            g_swr_table[i].out_fmt = fmt;
            g_swr_table[i].out_channels = channels;
            g_swr_table[i].out_rate = rate;
            atomic_store_explicit(&g_swr_table[i].seq, s + 2u, memory_order_release);
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
        if (cur == 1u && tomb_idx < 0) {
            tomb_idx = (int)i;
        } else if (cur == 0u) {
            size_t slot = (tomb_idx >= 0) ? (size_t)tomb_idx : i;
            unsigned s = atomic_load_explicit(&g_swr_table[slot].seq, memory_order_relaxed);
            atomic_store_explicit(&g_swr_table[slot].seq, s + 1u, memory_order_release);
            atomic_store_explicit(&g_swr_table[slot].ctx, key, memory_order_relaxed);
            g_swr_table[slot].out_fmt = fmt;
            g_swr_table[slot].out_channels = channels;
            g_swr_table[slot].out_rate = rate;
            atomic_store_explicit(&g_swr_table[slot].seq, s + 2u, memory_order_release);
            pthread_mutex_unlock(&g_ctx_mutex);
            return;
        }
    }
    if (tomb_idx >= 0) {
        size_t slot = (size_t)tomb_idx;
        unsigned s = atomic_load_explicit(&g_swr_table[slot].seq, memory_order_relaxed);
        atomic_store_explicit(&g_swr_table[slot].seq, s + 1u, memory_order_release);
        atomic_store_explicit(&g_swr_table[slot].ctx, key, memory_order_relaxed);
        g_swr_table[slot].out_fmt = fmt;
        g_swr_table[slot].out_channels = channels;
        g_swr_table[slot].out_rate = rate;
        atomic_store_explicit(&g_swr_table[slot].seq, s + 2u, memory_order_release);
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static void untrack_swr(struct SwrContext *ctx) {
    if (!ctx) return;
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    pthread_mutex_lock(&g_ctx_mutex);
    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        uintptr_t cur = atomic_load_explicit(&g_swr_table[i].ctx, memory_order_relaxed);
        if (cur == 0u) break;
        if (cur == key) {
            unsigned s = atomic_load_explicit(&g_swr_table[i].seq, memory_order_relaxed);
            atomic_store_explicit(&g_swr_table[i].seq, s + 1u, memory_order_release);
            atomic_store_explicit(&g_swr_table[i].ctx, (uintptr_t)1u, memory_order_relaxed);
            atomic_store_explicit(&g_swr_table[i].seq, s + 2u, memory_order_release);
            break;
        }
    }
    pthread_mutex_unlock(&g_ctx_mutex);
}

static int lookup_swr(struct SwrContext *ctx, enum AVSampleFormat *fmt, int *channels, int *out_rate) {
    if (!ctx) return 0;
    uintptr_t key = (uintptr_t)ctx;
    size_t start = ptr_hash_idx(ctx, CTX_TABLE_CAP);

    for (size_t n = 0; n < CTX_TABLE_CAP; n++) {
        size_t i = (start + n) & (CTX_TABLE_CAP - 1u);
        for (;;) {
            unsigned s1 = atomic_load_explicit(&g_swr_table[i].seq, memory_order_acquire);
            if (s1 & 1u) continue;
            uintptr_t cur = atomic_load_explicit(&g_swr_table[i].ctx, memory_order_relaxed);
            enum AVSampleFormat ofmt = g_swr_table[i].out_fmt;
            int och = g_swr_table[i].out_channels;
            int orate = g_swr_table[i].out_rate;
            atomic_thread_fence(memory_order_acquire);
            unsigned s2 = atomic_load_explicit(&g_swr_table[i].seq, memory_order_relaxed);
            if (s1 != s2) continue;

            if (cur == key) {
                *fmt = ofmt;
                *channels = och;
                if (out_rate) *out_rate = (orate > 0) ? orate : 48000;
                return 1;
            }
            if (cur == 0u) {
                n = CTX_TABLE_CAP;
            }
            break;
        }
    }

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
    size_t start = ptr_hash_idx(avctx, TIMING_TABLE_CAP);
    for (size_t n = 0; n < TIMING_TABLE_CAP; n++) {
        size_t i = (start + n) & (TIMING_TABLE_CAP - 1u);
        if (g_timing_table[i].avctx == avctx) {
            return &g_timing_table[i];
        }
        if (g_timing_table[i].avctx == NULL) {
            g_timing_table[i].avctx = avctx;
            g_timing_table[i].prev_dts = AV_NOPTS_VALUE;
            g_timing_table[i].prev_frame_pts = AV_NOPTS_VALUE;
            g_timing_table[i].pkt_count = 0;
            return &g_timing_table[i];
        }
    }
    size_t evict = start;
    g_timing_table[evict].avctx = avctx;
    g_timing_table[evict].prev_dts = AV_NOPTS_VALUE;
    g_timing_table[evict].prev_frame_pts = AV_NOPTS_VALUE;
    g_timing_table[evict].pkt_count = 0;
    return &g_timing_table[evict];
}

/* -------------------------------------------------------------------------- */
/* Freeze-Clone & Packet/Bitstream Helpers                                    */
/* -------------------------------------------------------------------------- */

static void corru_freeze_reset(CorruFreezeState *st, AVCodecContext *avctx) {
    if (!avctx) return;
    pthread_mutex_lock(&st->mutex);
    if (st->frozen && st->avctx == avctx && fn_av_frame_free) {
        fn_av_frame_free(&st->frozen);
        st->freeze_rem = 0;
        st->avctx = NULL;
    }
    pthread_mutex_unlock(&st->mutex);
}

static int corru_freeze_matches(const CorruFreezeState *st, AVCodecContext *avctx,
                                const AVFrame *frame) {
    return st->freeze_rem > 0 && st->frozen && st->avctx == avctx &&
           st->frozen->width == frame->width &&
           st->frozen->height == frame->height &&
           st->frozen->format == frame->format;
}

static void corru_freeze_capture(CorruFreezeState *st, AVCodecContext *avctx,
                                 const AVFrame *frame, int rem) {
    if (st->frozen) {
        fn_av_frame_free(&st->frozen);
    }
    st->frozen = fn_av_frame_clone(frame);
    st->avctx = avctx;
    st->freeze_rem = rem;
}

static void corru_apply_nal_smash(const CorruConfig *cfg, AVPacket *avpkt, uint64_t pid, double t_sec) {
    if (!cfg || !avpkt || !avpkt->data || avpkt->size <= 48) return;
    double eff = fast_corru_eff(cfg->nal_smash, cfg->intensity);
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
        int pos = start + (int)rng_bound_u32(&rng, (uint32_t)span);
        int rlen = 1 + (int)rng_bound_u32(&rng, (uint32_t)max_run);
        if (pos + rlen > end) rlen = end - pos;
        int mode = (int)rng_bound_u32(&rng, 3u);
        uint8_t fill_b = (uint8_t)(xorshift64(&rng) & 0xFFu);
        for (int i = 0; i < rlen; i++) {
            int p = pos + i;
            if (p >= 2 && avpkt->data[p - 2] == 0 && avpkt->data[p - 1] == 0) {
                continue;
            }
            if (mode == 0) {
                avpkt->data[p] = 0xAA;
            } else if (mode == 1) {
                avpkt->data[p] = fill_b ? fill_b : 0x55;
            } else {
                avpkt->data[p] ^= (uint8_t)(1u << (xorshift64(&rng) & 7u));
            }
        }
    }
}

static void corru_apply_ref_desync(const CorruConfig *cfg, AVPacket *pkt, uint64_t pid) {
    if (!cfg || !pkt || !pkt->data || pkt->size <= 40) return;
    double eff = fast_corru_eff(cfg->ref_desync, cfg->intensity);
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
    double eff = fast_corru_eff(cfg->bitstream_chop, cfg->intensity);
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
            int pos = start + (int)rng_bound_u32(&rng, (uint32_t)(usable - 32));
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

static int corru_dm_trigger_cut_bloom(DatamoshState *st, const CorruConfig *cfg,
                                      AVPacket *pkt, uint64_t pid, double t_sec,
                                      double eff, int triggered_cut_idx,
                                      int is_encoder, int already_replaced) {
    if (triggered_cut_idx >= 0) {
        double b = clamp_d(g_mosh_cuts[triggered_cut_idx].bloom, 0.0, 1.0);
        int burst = 2 + (int)(b * 16.0);
        if (already_replaced || corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0) {
            st->bloom_rem = burst - 1;
            g_mosh_cuts[triggered_cut_idx].bloom_done = 1;
            if (cfg->verbose) {
                fprintf(stderr,
                        "[corru] datamosh enc cut-bloom[%d] pid=%llu t=%.3f burst=%d bloom=%.2f\n",
                        triggered_cut_idx, (unsigned long long)pid, t_sec, burst, b);
            }
        }
        return 1;
    }

    if (is_encoder && g_num_mosh_cuts == 0 && cfg->mosh_cut >= 0.0 &&
        !st->cut_bloom_done && t_sec >= cfg->mosh_cut &&
        st->pframe_buf && st->pframe_size > 16) {
        int burst = 2 + (int)(eff * 14.0);
        if (already_replaced || corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size) == 0) {
            st->bloom_rem = burst - 1;
            st->cut_bloom_done = 1;
            if (cfg->verbose) {
                fprintf(stderr,
                        "[corru] datamosh enc cut-bloom pid=%llu t=%.3f burst=%d eff=%.4f\n",
                        (unsigned long long)pid, t_sec, burst, eff);
            }
        }
        return 1;
    }

    return 0;
}

static void corru_apply_datamosh(const CorruConfig *cfg, AVPacket *pkt,
                                 uint64_t pid, int is_encoder, double t_sec) {
    if (!cfg || !pkt || !pkt->data || pkt->size <= 16) return;
    double eff = fast_corru_eff(cfg->datamosh, cfg->intensity);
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
            st->seen_key = 1;
        } else {
            int do_strip = 0;
            if (in_cut_window) {
                do_strip = 1;
            } else if (eff > 0.0) {
                uint64_t rng = cfg->seed ^ (pid * 0x517cc1b727220a95ULL) ^
                               (is_encoder ? 0x444d4f5554ULL : 0x444d494eULL);
                double strip_prob = (!is_encoder)
                                        ? clamp_d(eff * 1.15, 0.0, 1.0)
                                        : clamp_d(eff * 1.5, 0.0, 1.0);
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
                corru_dm_trigger_cut_bloom(st, cfg, pkt, pid, t_sec, eff,
                                           triggered_cut_idx, is_encoder, 1);
            }
        }
    } else if (is_encoder && st->bloom_rem > 0 && st->pframe_buf && st->pframe_size > 16) {
        corru_dm_replace_payload(pkt, st->pframe_buf, st->pframe_size);
        st->bloom_rem--;
    } else if (corru_dm_trigger_cut_bloom(st, cfg, pkt, pid, t_sec, eff,
                                          triggered_cut_idx, is_encoder, 0)) {
        /* handled */
    } else if (is_encoder && eff > 0.15 && st->pframe_buf && st->pframe_size > 16) {
        uint64_t rng = cfg->seed ^ (pid * 0x9e3779b97f4a7c15ULL) ^ 0x424c4f4f4dULL;
        double bloom_prob = clamp_d((eff - 0.15) * 0.45, 0.0, 0.45);
        if ((double)(xorshift64(&rng) % 10000u) / 10000.0 < bloom_prob) {
            int max_burst = 1 + (int)(eff * 8.0);
            int burst = 1 + (int)rng_bound_u32(&rng, (uint32_t)max_burst);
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

    const CorruConfig *cfg = corru_active_cfg(atomic_load(&g_cur_video_sec));
    double cm = fast_corru_eff(cfg->color_matrix, cfg->intensity);
    int mod_table[4];
    const int *use_table = table;

    if (cm > 0.0) {
        uint64_t rng = cfg->seed ^ 0x55aa55aaULL;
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

    atomic_store_explicit(&g_sws_active, 1, memory_order_relaxed);
    if (!atomic_load_explicit(&g_video_pts_seen, memory_order_relaxed)) {
        corru_update_video_time(AV_NOPTS_VALUE, (AVRational){0, 0});
    }
    const CorruConfig *cfg = corru_active_cfg(atomic_load_explicit(&g_cur_video_sec, memory_order_relaxed));
    if (video_hooks_enabled(cfg)) {
        int dst_w = 0, dst_h = 0, dst_fmt = AV_PIX_FMT_NONE;
        if (!lookup_sws(c, &dst_w, &dst_h, &dst_fmt)) {
            dst_w = 0;
            dst_fmt = AV_PIX_FMT_NONE;
        }
        uint64_t fid = atomic_fetch_add_explicit(&g_frame_seq, 1, memory_order_relaxed);
        corru_apply_video_planes(cfg, dst, dstStride, dst_w, out_h, dst_fmt, fid);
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
            atomic_store(&g_swr_active, 1);
            double t_sec = corru_update_audio_time(ret, rate);
            const CorruConfig *cfg = corru_active_cfg(t_sec);
            if (audio_hooks_enabled(cfg)) {
                corru_apply_audio_buffers(cfg, out, ret, fmt, channels);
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
        atomic_store(&g_swr_active, 1);
        int rate = output->sample_rate > 0 ? output->sample_rate : 48000;
        double t_sec = corru_update_audio_time(output->nb_samples, rate);
        const CorruConfig *cfg = corru_active_cfg(t_sec);
        if (audio_hooks_enabled(cfg)) {
            uint8_t *const *adata = output->extended_data ? output->extended_data : output->data;
            corru_apply_audio_buffers(cfg, adata, output->nb_samples,
                                      (enum AVSampleFormat)output->format,
                                      output->ch_layout.nb_channels);
        }
    }
    return ret;
}

int avformat_write_header(AVFormatContext *s, AVDictionary **options) {
    corru_ensure_init();
    if (!real_avformat_write_header) return -1;

    const CorruConfig *cfg = corru_active_cfg(atomic_load(&g_cur_video_sec));
    if (s && cfg->header_meta > 0.0 && cfg->intensity > 0.0 && fn_av_dict_set) {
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
        uint64_t rng = cfg->seed ^ 0x484541444552ULL;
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
        corru_freeze_reset(&g_chaos_state, avctx);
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
            int sr = frame->sample_rate > 0 ? frame->sample_rate
                                            : ((avctx && avctx->sample_rate > 0) ? avctx->sample_rate : 48000);
            atomic_store_explicit(&g_cur_audio_sample_rate, sr, memory_order_relaxed);
            AVRational tb = (frame->time_base.den > 0 && frame->time_base.num > 0)
                                ? frame->time_base
                                : ((avctx && avctx->time_base.den > 0 && avctx->time_base.num > 0)
                                       ? avctx->time_base
                                       : (AVRational){1, sr});
            if (frame->pts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
                double pts_sec = (double)frame->pts * (double)tb.num / (double)tb.den;
                if (pts_sec >= 0.0) {
                    t_sec = pts_sec;
                    atomic_store_explicit(&g_cur_audio_sec, t_sec, memory_order_relaxed);
                } else {
                    t_sec = corru_update_audio_time(frame->nb_samples, sr);
                }
            } else {
                t_sec = corru_update_audio_time(frame->nb_samples, sr);
            }
        } else {
            t_sec = atomic_load(&g_cur_audio_sec);
        }
    }
    const CorruConfig *cfg = corru_active_cfg(t_sec);

    if (writable) {
        if (frame->width > 0 && frame->height > 0 && !atomic_load(&g_sws_active)) {
            if (video_hooks_enabled(cfg)) {
                uint64_t fid = atomic_fetch_add(&g_frame_seq, 1);
                corru_apply_video_planes(cfg, frame->data, frame->linesize,
                                         frame->width, frame->height,
                                         frame->format, fid);
            }
        } else if (frame->nb_samples > 0 && frame->width == 0 && !atomic_load(&g_swr_active)) {
            if (audio_hooks_enabled(cfg) &&
                frame->ch_layout.nb_channels > 0) {
                uint8_t *const *adata = frame->extended_data ? frame->extended_data : frame->data;
                corru_apply_audio_buffers(cfg, adata, frame->nb_samples,
                                          (enum AVSampleFormat)frame->format,
                                          frame->ch_layout.nb_channels);
            }
        }

        if (frame->width > 0 && frame->height > 0 &&
            cfg->header_meta > 0.0 && cfg->intensity > 0.0) {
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
            double hm = fast_corru_eff(cfg->header_meta, cfg->intensity);
            uint64_t fid = atomic_load(&g_frame_seq);
            uint64_t rng = cfg->seed ^ (fid * 0x9e3779b97f4a7c15ULL) ^ 0x4d455441ULL;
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
            cfg->header_pts > 0.0 && cfg->intensity > 0.0 &&
            frame->pts != AV_NOPTS_VALUE) {
            double hp = fast_corru_eff(cfg->header_pts, cfg->intensity);
            int max_jit = (int)lrint(hp * 12.0);
            if (max_jit > 0) {
                AVFrame *mf = (AVFrame *)(uintptr_t)frame;
                uint64_t rng = cfg->seed ^ (uint64_t)frame->pts ^ 0x505453ULL;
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
        cfg->frame_chaos > 0.0 && cfg->intensity > 0.0 &&
        fn_av_frame_clone && fn_av_frame_free) {
        double fc = fast_corru_eff(cfg->frame_chaos, cfg->intensity);
        uint64_t fseq = atomic_fetch_add(&g_frame_seq, 1);
        AVFrame *send_copy = NULL;

        pthread_mutex_lock(&g_chaos_state.mutex);
        if (corru_freeze_matches(&g_chaos_state, avctx, frame)) {
            send_copy = fn_av_frame_clone(g_chaos_state.frozen);
            g_chaos_state.freeze_rem--;
            pthread_mutex_unlock(&g_chaos_state.mutex);
            if (send_copy) {
                send_copy->pts = frame->pts;
                int ret = real_avcodec_send_frame(avctx, send_copy);
                fn_av_frame_free(&send_copy);
                return ret;
            }
        } else {
            uint64_t r = xorshift64(&g_chaos_state.rng);
            if (fseq > 2 && (r % 1000u) < (uint64_t)(fc * 180.0)) {
                pthread_mutex_unlock(&g_chaos_state.mutex);
                return 0;
            }
            if (((r >> 12) % 1000u) < (uint64_t)(fc * 220.0)) {
                int rem = 1 + (int)((r >> 24) % (uint64_t)(1 + (int)(fc * 4.0)));
                corru_freeze_capture(&g_chaos_state, avctx, frame, rem);
            }
            pthread_mutex_unlock(&g_chaos_state.mutex);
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
        const CorruConfig *cfg = corru_active_cfg(t_sec);

        uint64_t pid = atomic_fetch_add(&g_pkt_seq, 1);
        uint64_t rng = cfg->seed ^ (pid * 0x517cc1b727220a95ULL);
        uint64_t p_idx = pid;

        pthread_mutex_lock(&g_timing_mutex);
        TimingTracked *slot = get_timing_slot(avctx);
        if (slot) {
            p_idx = ++slot->pkt_count;
        }
        if (cfg->header_pts > 0.0 && cfg->intensity > 0.0 && avpkt->dts != AV_NOPTS_VALUE) {
            double pts_str = fast_corru_eff(cfg->header_pts, cfg->intensity);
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

        if (cfg->header_meta > 0.0 && cfg->intensity > 0.0 && p_idx > 2) {
            double hm = fast_corru_eff(cfg->header_meta, cfg->intensity);
            if ((xorshift64(&rng) % 1000u) < (uint64_t)(hm * 220.0)) {
                avpkt->flags ^= AV_PKT_FLAG_KEY;
            }
        }

        if (avpkt->data && avpkt->size > 64 && cfg->packet_nibble > 0.0 &&
            !(avpkt->flags & AV_PKT_FLAG_KEY)) {
            double strength = fast_corru_eff(cfg->packet_nibble, cfg->intensity);
            uint64_t rng2 = cfg->seed ^ (pid * 0x517cc1b727220a95ULL) ^ 0x4e494242ULL;
            if ((xorshift64(&rng2) % 1000u) < (uint64_t)(strength * 1000.0)) {
                int start = 32;
                int end = avpkt->size - 8;
                if (end > start + 8) {
                    int span = end - start;
                    int n_bytes = 1 + (int)(strength * (double)span / 384.0);
                    if (n_bytes > 16) n_bytes = 16;

                    for (int i = 0; i < n_bytes; i++) {
                        int pos = start + (int)rng_bound_u32(&rng2, (uint32_t)span);
                        if (pos >= 2 && avpkt->data[pos - 2] == 0 && avpkt->data[pos - 1] == 0) {
                            continue;
                        }
                        uint8_t bit = (uint8_t)(1u << (xorshift64(&rng2) & 3u));
                        avpkt->data[pos] ^= bit;
                    }
                }
            }
        }

        if (avctx && avctx->codec_type == AVMEDIA_TYPE_VIDEO) {
            corru_apply_datamosh(cfg, avpkt, pid, 1, t_sec);
            corru_apply_nal_smash(cfg, avpkt, pid, t_sec);
            corru_apply_ref_desync(cfg, avpkt, pid);
        }
        corru_apply_bitstream_chop(cfg, avpkt, pid);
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
        double t_sec = corru_pts_to_sec(ts, s->streams[pkt->stream_index]->time_base);
        const CorruConfig *cfg = corru_active_cfg(t_sec);
        uint64_t did = atomic_fetch_add(&g_demux_pkt_seq, 1);

        corru_apply_datamosh(cfg, pkt, did, 0, t_sec);

        if (pkt->data && pkt->size > 64 &&
            cfg->demux_rot > 0.0 && cfg->intensity > 0.0 &&
            (pkt->flags & AV_PKT_FLAG_KEY) == 0) {
            double strength = fast_corru_eff(cfg->demux_rot, cfg->intensity);
            uint64_t rng = cfg->seed ^ (did * 0x9e3779b97f4a7c15ULL) ^ 0x44454d5558ULL;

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
                            int pos = start + (int)rng_bound_u32(&rng, (uint32_t)span);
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
        corru_apply_ref_desync(cfg, pkt, did);
    }
    return ret;
}

int avcodec_receive_frame(AVCodecContext *avctx, AVFrame *frame) {
    corru_ensure_init();
    if (!real_avcodec_receive_frame) return -1;

    int ret = real_avcodec_receive_frame(avctx, frame);
    if (ret != 0) {
        const CorruConfig *cfg = corru_active_cfg(atomic_load(&g_cur_video_sec));
        if (avctx && cfg->decode_skip > 0.0) {
            corru_freeze_reset(&g_decode_state, avctx);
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
    double t_sec = corru_pts_to_sec(ts, tb);
    const CorruConfig *cfg = corru_active_cfg(t_sec);

    if (cfg->intensity <= 0.0) {
        return ret;
    }

    double ds = fast_corru_eff(cfg->decode_skip, cfg->intensity);
    double mp = fast_corru_eff(cfg->mem_poison, cfg->intensity);

    if (ds > 0.0) {
        pthread_mutex_lock(&g_decode_state.mutex);
        if (corru_freeze_matches(&g_decode_state, avctx, frame) &&
            fn_av_frame_unref && fn_av_frame_ref) {
            int64_t orig_pts = frame->pts;
            int64_t orig_dts = frame->pkt_dts;
            fn_av_frame_unref(frame);
            if (fn_av_frame_ref(frame, g_decode_state.frozen) >= 0) {
                frame->pts = orig_pts;
                frame->pkt_dts = orig_dts;
            }
            g_decode_state.freeze_rem--;
            pthread_mutex_unlock(&g_decode_state.mutex);
            return ret;
        }

        uint64_t r = xorshift64(&g_decode_state.rng);
        if (fn_av_frame_clone && fn_av_frame_free &&
            (r % 1000u) < (uint64_t)(ds * 180.0)) {
            int rem = 1 + (int)((r >> 16) % (uint64_t)(1 + (int)(ds * 3.0)));
            corru_freeze_capture(&g_decode_state, avctx, frame, rem);
        }
        pthread_mutex_unlock(&g_decode_state.mutex);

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
                        int by = (int)rng_bound_u32(&r, (uint32_t)(h0 / 16)) * 16;
                        int shift = 1 + (int)rng_bound_u32(&r, (uint32_t)max_shift);
                        if (xorshift64(&r) & 1u) shift = -shift;
                        for (int dy = 0; dy < 16 && by + dy < h0; dy++) {
                            uint8_t *row = frame->data[0] + (size_t)(by + dy) * (size_t)frame->linesize[0];
                            corru_rotate_row(row, w0, shift, tmp, (int)sizeof(tmp));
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
            uint64_t r_mem = cfg->seed ^ (fid * 0x9e3779b97f4a7c15ULL) ^ 0x4d454d50ULL;
            apply_mem_poison_planes(frame->data, frame->linesize,
                                    frame->width, frame->height, frame->format, mp, &r_mem);
        }
    }
    return ret;
}
