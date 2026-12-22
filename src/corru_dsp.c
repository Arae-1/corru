#include "corru_internal.h"

#include <stdlib.h>
#include <string.h>

/* Precomputed Q15 sine table for scanline tear */
static int16_t g_sin_q15[1024];

/* Per-thread video state (lock-free, cleaned up on thread exit) */
typedef struct {
    uint8_t *echo_buf;
    size_t echo_cap;
    size_t echo_valid_len;
    uint8_t *trail_buf;
    size_t trail_cap;
    size_t trail_valid_len;
    uint8_t *interlace_buf;
    size_t interlace_cap;
    size_t interlace_valid_len;
    uint8_t *blur_buf;
    size_t blur_cap;
} CorruTlsVideoState;

#define AUDIO_REVERB_COMB_CAP 4096u
#define AUDIO_REVERB_AP_CAP 2048u
#define AUDIO_DELAY_CAP 65536u
#define AUDIO_CHORUS_CAP 4096u

typedef struct {
    double b0, b1, b2, a1, a2;
} BiquadCoeffs;

typedef struct {
    double z1, z2;
} BiquadState;

/* Per-thread audio DSP state (lock-free, heap-allocated on first use per thread) */
typedef struct {
    uint64_t rng;
    float audio_ring[AUDIO_RING_CAP];
    size_t audio_ring_pos;
    double audio_phase;
    float audio_hold[AUDIO_MAX_CH];
    int audio_hold_pos;

    float pitch_buf[AUDIO_MAX_CH][AUDIO_RING_CAP];
    size_t pitch_write;
    double pitch_lag;
    double pitch_lfo;
    float pitch_noise;
    int pitch_noise_cnt;

    float stutter_buf[AUDIO_MAX_CH][AUDIO_STUTTER_CAP];
    size_t stutter_write;
    int stutter_mode;
    int stutter_rem;
    int stutter_grain_len;
    int stutter_grain_pos;
    size_t stutter_origin;
    int stutter_cooldown;

    float fb_buf[AUDIO_MAX_CH][AUDIO_FB_CAP];
    size_t fb_pos;

    float stereo_buf[AUDIO_MAX_CH][AUDIO_STEREO_CAP];
    size_t stereo_pos;
    double stereo_phase;

    double robot_phase;

    float rev_buf[AUDIO_MAX_CH][AUDIO_REV_CAP];
    size_t rev_write;
    int rev_rem;
    int rev_len;
    int rev_pos;
    size_t rev_origin;
    int rev_cooldown;

    int clip_prev_pos[AUDIO_MAX_CH];
    float clip_sub_sign[AUDIO_MAX_CH];

    /* Standard audio effects state */
    BiquadState lp_state[AUDIO_MAX_CH];
    BiquadState hp_state[AUDIO_MAX_CH];
    BiquadState bass_state[AUDIO_MAX_CH];
    BiquadState treble_state[AUDIO_MAX_CH];

    float comp_env[AUDIO_MAX_CH];
    double tremolo_phase;

    float *chorus_buf;
    size_t chorus_pos;
    double chorus_phase;

    float *delay_buf;
    size_t delay_pos;
    float delay_lp[AUDIO_MAX_CH];

    float *reverb_comb_buf;
    float *reverb_ap_buf;
    size_t reverb_comb_pos[AUDIO_MAX_CH][4];
    size_t reverb_ap_pos[AUDIO_MAX_CH][2];
    float reverb_comb_lp[AUDIO_MAX_CH][4];
} CorruTlsAudioState;

static pthread_once_t g_dsp_keys_once = PTHREAD_ONCE_INIT;
static pthread_key_t g_tls_video_key;
static pthread_key_t g_tls_audio_key;
static atomic_uint_fast64_t g_audio_seed_base = 0x434f525255ULL ^ 0x9e3779b97f4a7c15ULL;

static _Thread_local CorruTlsVideoState tls_video = {0};
static _Thread_local int tls_video_registered = 0;
static _Thread_local CorruTlsAudioState *tls_audio = NULL;

static void corru_tls_video_destroy(void *ptr) {
    CorruTlsVideoState *st = (CorruTlsVideoState *)ptr;
    if (!st) return;
    free(st->echo_buf);
    free(st->trail_buf);
    free(st->interlace_buf);
    free(st->blur_buf);
    memset(st, 0, sizeof(*st));
}

static void corru_tls_audio_destroy(void *ptr) {
    CorruTlsAudioState *st = (CorruTlsAudioState *)ptr;
    if (!st) return;
    free(st->chorus_buf);
    free(st->delay_buf);
    free(st->reverb_comb_buf);
    free(st->reverb_ap_buf);
    free(st);
}

static void corru_dsp_create_keys(void) {
    pthread_key_create(&g_tls_video_key, corru_tls_video_destroy);
    pthread_key_create(&g_tls_audio_key, corru_tls_audio_destroy);
}

static inline void corru_dsp_ensure_keys(void) {
    pthread_once(&g_dsp_keys_once, corru_dsp_create_keys);
}

static inline CorruTlsVideoState *get_tls_video(void) {
    if (__builtin_expect(!tls_video_registered, 0)) {
        corru_dsp_ensure_keys();
        pthread_setspecific(g_tls_video_key, &tls_video);
        tls_video_registered = 1;
    }
    return &tls_video;
}

static inline CorruTlsAudioState *get_tls_audio(void) {
    if (__builtin_expect(tls_audio == NULL, 0)) {
        CorruTlsAudioState *st = calloc(1, sizeof(CorruTlsAudioState));
        if (!st) return NULL;
        st->rng = atomic_load_explicit(&g_audio_seed_base, memory_order_relaxed);
        st->pitch_lag = 1.0;
        st->stutter_grain_len = 512;
        for (size_t i = 0; i < AUDIO_MAX_CH; i++) {
            st->clip_sub_sign[i] = 1.0f;
        }
        corru_dsp_ensure_keys();
        pthread_setspecific(g_tls_audio_key, st);
        tls_audio = st;
    }
    return tls_audio;
}

void corru_dsp_init(uint64_t seed) {
    corru_dsp_ensure_keys();
    for (int i = 0; i < 1024; i++) {
        double s = sin((2.0 * M_PI * (double)i) / 1024.0);
        g_sin_q15[i] = (int16_t)lrint(s * 32767.0);
    }
    corru_dsp_set_audio_rng(seed);
}

void corru_dsp_set_audio_rng(uint64_t seed) {
    uint64_t s = seed ^ 0x9e3779b97f4a7c15ULL;
    if (s == 0) s = 0x434f525255ULL;
    atomic_store_explicit(&g_audio_seed_base, s, memory_order_relaxed);
    if (tls_audio) {
        tls_audio->rng = s;
    }
}

void corru_rotate_row(uint8_t *row, int w, int shift, uint8_t *tmp, int tmp_cap) {
    if (!row || !tmp || w <= 1 || shift == 0) return;
    if (shift > 0) {
        int s = shift % w;
        if (s == 0 || s > tmp_cap) return;
        memcpy(tmp, row + w - s, (size_t)s);
        memmove(row + s, row, (size_t)(w - s));
        memcpy(row, tmp, (size_t)s);
    } else {
        int s = (-shift) % w;
        if (s == 0 || s > tmp_cap) return;
        memcpy(tmp, row, (size_t)s);
        memmove(row, row + s, (size_t)(w - s));
        memcpy(row + w - s, tmp, (size_t)s);
    }
}

/* -------------------------------------------------------------------------- */
/* Video Effects                                                              */
/* -------------------------------------------------------------------------- */

int video_hooks_enabled(const CorruConfig *cfg) {
    if (!cfg) return 0;
    /* Standard unity/bipolar controls operate independently of intensity */
    if (fabs(cfg->video_brightness) > 1e-4 ||
        fabs(cfg->video_contrast - 1.0) > 1e-4 ||
        fabs(cfg->video_saturation - 1.0) > 1e-4) {
        return 1;
    }
    if (cfg->intensity <= 0.0) return 0;
    return cfg->chroma_shift > 0.0 || cfg->luma_quant > 0.0 ||
           cfg->slice_jitter > 0.0 || cfg->temporal_echo > 0.0 ||
           cfg->bitplane_rot > 0.0 || cfg->block_scramble > 0.0 ||
           cfg->scanline_tear > 0.0 || cfg->chroma_swap > 0.0 ||
           cfg->feedback_trail > 0.0 || cfg->edge_ring > 0.0 ||
           cfg->pixel_melt > 0.0 || cfg->interlace_hell > 0.0 ||
           cfg->mem_poison > 0.0 || cfg->video_blur > 0.0 ||
           cfg->video_grayscale > 0.0;
}

int is_supported_8bit_pixfmt(int pix_fmt) {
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

void get_plane_dims(int pix_fmt, int width, int height, int plane,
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

    uint32_t jit_thresh = (uint32_t)clamp_d(strength * 0.55 * 4294967296.0, 0.0, 4294967295.0);
    int band_rem = 4 + (int)rng_bound_u32(rng, 16u);
    int cur_shift = 0;

    for (int y = 0; y < h; y++) {
        if (band_rem <= 0) {
            band_rem = 4 + (int)rng_bound_u32(rng, 20u);
            uint64_t r = xorshift64(rng);
            if ((uint32_t)(r >> 32) < jit_thresh) {
                int mag = 1 + (int)rng_bound_u32(rng, (uint32_t)max_shift);
                cur_shift = ((r >> 8) & 1u) ? mag : -mag;
            } else {
                cur_shift = 0;
            }
        }
        band_rem--;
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
    int32_t mix_q16 = (int32_t)lrint(mix * 65536.0);
    int32_t inv_q16 = 65536 - mix_q16;

    if (dither_amp <= 0) {
        uint8_t lut[256];
        for (int v = 0; v < 256; v++) {
            int q = (v & mask) + half_step;
            int blended = (inv_q16 * v + mix_q16 * q + 32768) >> 16;
            lut[v] = clamp_u8(blended);
        }
        for (int y = 0; y < h; y++) {
            uint8_t *row = plane + (size_t)y * (size_t)stride;
            for (int x = 0; x < w; x++) {
                row[x] = lut[row[x]];
            }
        }
        return;
    }

    uint32_t dither_span = (uint32_t)(2 * dither_amp + 1);
    int32_t dither_lut[512];
    for (int i = 0; i < 256; i++) {
        int n = (int)rng_bound_u32(rng, dither_span) - dither_amp;
        int32_t val = mix_q16 * n;
        dither_lut[i] = val;
        dither_lut[256 + i] = val;
    }

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        uint32_t off = (uint32_t)(xorshift64(rng) & 255u);
        const int32_t *dlut = &dither_lut[off];
        for (int x0 = 0; x0 < w; x0 += 256) {
            int chunk = (w - x0 < 256) ? (w - x0) : 256;
            uint8_t *r = row + x0;
            for (int x = 0; x < chunk; x++) {
                int val = r[x];
                int q_base = (val & mask) + half_step;
                int32_t blended = (inv_q16 * val + mix_q16 * q_base + dlut[x] + 32768) >> 16;
                r[x] = clamp_u8(blended);
            }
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
    int32_t gain_q16 = (int32_t)lrint(gain * 65536.0);
    int bias = (int)lrint(dir * 14.0 * strength * cos((double)frame_id * 0.05));
    uint32_t jit_thresh = (uint32_t)clamp_d(strength * 4294967296.0, 0.0, 4294967295.0);

    uint8_t lut[256];
    for (int v = 0; v < 256; v++) {
        int c = v - 128;
        int out = ((c * gain_q16 + 32768) >> 16) + 128 + bias;
        lut[v] = clamp_u8(out);
    }

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        int row_dx = dx;
        uint64_t r = xorshift64(rng);
        if ((uint32_t)(r >> 32) < jit_thresh) {
            row_dx += (int)(((uint64_t)(uint32_t)r * 3u) >> 32) - 1;
        }
        if (row_dx > 0 && row_dx < w) {
            memmove(row + row_dx, row, (size_t)(w - row_dx));
        } else if (row_dx < 0 && -row_dx < w) {
            int s = -row_dx;
            memmove(row, row + s, (size_t)(w - s));
        }

        for (int x = 0; x < w; x++) {
            row[x] = lut[row[x]];
        }
    }
}

static void apply_temporal_echo_plane(uint8_t *plane, int stride, int w, int h,
                                      double strength) {
    if (!plane || w <= 0 || h <= 0 || stride < w) return;

    size_t needed = (size_t)w * (size_t)h;
    if (needed == 0 || needed > ECHO_MAX_BYTES) return;

    double alpha = clamp_d(strength * 0.72, 0.0, 0.78);
    int32_t alpha_q16 = (int32_t)lrint(alpha * 65536.0);
    int32_t inv_alpha_q16 = 65536 - alpha_q16;

    CorruTlsVideoState *tv = get_tls_video();
    if (needed > tv->echo_cap) {
        uint8_t *nb = malloc(needed);
        if (!nb) return;
        free(tv->echo_buf);
        tv->echo_buf = nb;
        tv->echo_cap = needed;
        tv->echo_valid_len = 0;
    }

    if (tv->echo_valid_len == needed) {
        for (int y = 0; y < h; y++) {
            uint8_t *row = plane + (size_t)y * (size_t)stride;
            uint8_t *erow = tv->echo_buf + (size_t)y * (size_t)w;
            int x_lim = (w < 2) ? w : 2;
            for (int x = 0; x < x_lim; x++) {
                uint8_t cv = (uint8_t)((inv_alpha_q16 * row[x] + alpha_q16 * erow[x] + 32768) >> 16);
                row[x] = cv;
                erow[x] = cv;
            }
            for (int x = 2; x < w; x++) {
                uint8_t cv = (uint8_t)((inv_alpha_q16 * row[x] + alpha_q16 * erow[x - 2] + 32768) >> 16);
                row[x] = cv;
                erow[x] = cv;
            }
        }
    } else {
        for (int y = 0; y < h; y++) {
            memcpy(tv->echo_buf + (size_t)y * (size_t)w,
                   plane + (size_t)y * (size_t)stride, (size_t)w);
        }
        tv->echo_valid_len = needed;
    }
}

static void apply_bitplane_rot_plane(uint8_t *plane, int stride, int w, int h,
                                     double strength, uint64_t frame_id,
                                     uint64_t *rng) {
    if (!plane || w <= 0 || h <= 0 || stride < w || strength <= 0.0) return;

    int solar_thresh = 256 - (int)(strength * 180.0);
    if (solar_thresh < 64) solar_thresh = 64;
    uint8_t solar_xor = (uint8_t)(0x80u | ((frame_id & 1u) ? 0x40u : 0x20u));
    static const uint8_t rot_masks[4] = {0x15u, 0x2Au, 0x0Fu, 0x33u};
    uint8_t keep_mask = (strength > 0.7) ? 0xF3u : 0xFFu;
    int band_rem = 6 + (int)rng_bound_u32(rng, 18u);
    int band_mode = 0;
    uint8_t band_mask = 0;

    uint32_t band_thresh = (uint32_t)clamp_d(strength * 0.65 * 4294967296.0, 0.0, 4294967295.0);
    uint32_t pix_thresh = (uint32_t)clamp_d(strength * 0.18 * 4294967296.0, 0.0, 4294967295.0);

    uint8_t pix_xor_lut[512];
    if (pix_thresh > 0) {
        for (int i = 0; i < 256; i++) {
            uint64_t rp = xorshift64(rng);
            uint8_t px = 0;
            if ((uint32_t)(rp >> 32) < pix_thresh) {
                uint32_t bit = (uint32_t)(((uint64_t)(uint32_t)rp * 7u) >> 32);
                px = (uint8_t)(1u << bit);
            }
            pix_xor_lut[i] = px;
            pix_xor_lut[256 + i] = px;
        }
    }

    for (int y = 0; y < h; y++) {
        if (band_rem <= 0) {
            band_rem = 4 + (int)rng_bound_u32(rng, 24u);
            uint64_t r = xorshift64(rng);
            if ((uint32_t)(r >> 32) < band_thresh) {
                band_mode = 1 + (int)((r >> 8) & 1u);
                band_mask = rot_masks[(r >> 16) & 3u];
            } else {
                band_mode = 0;
                band_mask = 0;
            }
        }
        band_rem--;

        uint8_t *row = plane + (size_t)y * (size_t)stride;
        if (band_mode == 0) {
            for (int x = 0; x < w; x++) {
                uint8_t v = row[x];
                row[x] = (v >= solar_thresh) ? (uint8_t)(v ^ solar_xor) : v;
            }
        } else if (band_mode == 1) {
            for (int x = 0; x < w; x++) {
                uint8_t v = row[x];
                if (v >= solar_thresh) v ^= solar_xor;
                row[x] = (uint8_t)((v & keep_mask) ^ band_mask);
            }
        } else {
            uint8_t b2 = (uint8_t)(band_mask << 1);
            uint8_t pat[4] = {0, 0, 0, 0};
            pat[(4 - (y & 3)) & 3] = b2;
            for (int x = 0; x < w; x++) {
                uint8_t v = row[x];
                if (v >= solar_thresh) v ^= solar_xor;
                row[x] = (uint8_t)(v ^ pat[x & 3]);
            }
        }

        if (pix_thresh > 0) {
            uint32_t off = (uint32_t)(xorshift64(rng) & 255u);
            const uint8_t *pxlut = &pix_xor_lut[off];
            for (int x0 = 0; x0 < w; x0 += 256) {
                int chunk = (w - x0 < 256) ? (w - x0) : 256;
                uint8_t *r = row + x0;
                for (int x = 0; x < chunk; x++) {
                    r[x] ^= pxlut[x];
                }
            }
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
    if ((double)(xorshift64(rng) >> 32) / 4294967296.0 < frac) n_swaps++;
    if (n_swaps > 512) n_swaps = 512;

    uint8_t tmp[16];
    for (int i = 0; i < n_swaps; i++) {
        int bx1 = (int)rng_bound_u32(rng, (uint32_t)cols);
        int by1 = (int)rng_bound_u32(rng, (uint32_t)rows);
        int dx = (int)rng_bound_u32(rng, 9u) - 4;
        int dy = (int)rng_bound_u32(rng, 7u) - 3;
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

    int cap_shift = w / 3;
    if (cap_shift > 256) cap_shift = 256;
    if (cap_shift < 2) return;

    int max_shift = (int)lrint((double)cap_shift * clamp_d(strength, 0.0, 1.0));
    if (max_shift < 2) max_shift = 2;

    double phase_rad = (double)frame_id * 0.41 + (double)rng_bound_u32(rng, 100u) * 0.015;
    double freq_rad = 0.035 + strength * 0.11;
    const double scale = (1024.0 * 65536.0) / (2.0 * M_PI);
    uint32_t phase_q16 = (uint32_t)((int64_t)llround(phase_rad * scale));
    uint32_t freq_q16 = (uint32_t)((int64_t)llround(freq_rad * scale));
    int32_t amp_i = (int32_t)lrint(strength * 32.0);

    int tear_row_mod = 13 + (int)rng_bound_u32(rng, 19u);
    uint32_t tear_thresh = (uint32_t)clamp_d(strength * 0.45 * 4294967296.0, 0.0, 4294967295.0);
    int tear_active = 0;
    int tear_shift = 0;
    int tear_rem = 0;

    uint8_t tmp[256];
    for (int y = 0; y < h; y++) {
        if (tear_rem <= 0) {
            tear_rem = tear_row_mod;
            uint64_t r = xorshift64(rng);
            if ((uint32_t)(r >> 32) < tear_thresh) {
                tear_active = 2 + (int)(r % 6u);
                int mag = 1 + (int)(((uint64_t)(uint32_t)(r >> 8) * (uint64_t)max_shift) >> 32);
                tear_shift = ((r >> 16) & 1u) ? mag : -mag;
            }
        }
        tear_rem--;

        uint32_t idx = (phase_q16 >> 16) & 1023u;
        phase_q16 += freq_q16;
        int shift = (g_sin_q15[idx] * amp_i) >> 15;
        if (tear_active > 0) {
            shift += tear_shift;
            tear_active--;
        }
        if (shift > max_shift) shift = max_shift;
        if (shift < -max_shift) shift = -max_shift;
        if (shift == 0) continue;

        uint8_t *row = plane + (size_t)y * (size_t)stride;
        corru_rotate_row(row, w, shift, tmp, (int)sizeof(tmp));
    }
}

static void apply_chroma_swap_planes(uint8_t *u_plane, int u_stride,
                                     uint8_t *v_plane, int v_stride,
                                     int w, int h, int step,
                                     const uint8_t *y_plane, int y_stride, int yw, int yh,
                                     double strength, double swap_mix, uint64_t frame_id) {
    if (!u_plane || !v_plane || w <= 0 || h <= 0) return;
    if (u_stride < w || v_stride < w) return;

    double angle = strength * 2.4 + (double)(frame_id % 360u) * 0.02 * strength;
    double ca = cos(angle);
    double sa = sin(angle);
    double one_m = 1.0 - swap_mix;

    int32_t m00 = (int32_t)lrint((one_m * ca - swap_mix * sa) * 65536.0);
    int32_t m01 = (int32_t)lrint((-one_m * sa - swap_mix * ca) * 65536.0);
    int32_t m10 = (int32_t)lrint((one_m * sa - swap_mix * ca) * 65536.0);
    int32_t m11 = (int32_t)lrint((one_m * ca + swap_mix * sa) * 65536.0);

    double luma_bleed = (strength > 0.25 && y_plane && yw > 0 && yh > 0 && y_stride >= yw)
                            ? (strength - 0.25) * 0.70
                            : 0.0;
    int32_t lb_u_q16 = (int32_t)lrint(luma_bleed * ca * 65536.0);
    int32_t lb_v_q16 = (int32_t)lrint(-luma_bleed * sa * 65536.0);
    uint32_t sx_step = (luma_bleed > 0.0) ? (uint32_t)(((uint64_t)yw << 16) * (uint64_t)step / (uint64_t)w) : 0u;

    if (luma_bleed > 0.0) {
        for (int y = 0; y < h; y++) {
            uint8_t *ur = u_plane + (size_t)y * (size_t)u_stride;
            uint8_t *vr = v_plane + (size_t)y * (size_t)v_stride;
            int sy = (y * yh) / h;
            if (sy >= yh) sy = yh - 1;
            const uint8_t *yr = y_plane + (size_t)sy * (size_t)y_stride;
            uint32_t sx_q16 = 0;
            for (int x = 0; x + (step - 1) < w; x += step) {
                int32_t u = (int32_t)ur[x] - 128;
                int32_t v = (int32_t)vr[x] - 128;
                int sx = (int)(sx_q16 >> 16);
                if (sx >= yw) sx = yw - 1;
                sx_q16 += sx_step;
                int32_t ln = (int32_t)yr[sx] - 128;

                int32_t u_out = u * m00 + v * m01 + ln * lb_u_q16;
                int32_t v_out = u * m10 + v * m11 + ln * lb_v_q16;

                ur[x] = clamp_u8(128 + ((u_out + 32768) >> 16));
                vr[x] = clamp_u8(128 + ((v_out + 32768) >> 16));
            }
        }
    } else if (step == 1) {
        for (int y = 0; y < h; y++) {
            uint8_t *ur = u_plane + (size_t)y * (size_t)u_stride;
            uint8_t *vr = v_plane + (size_t)y * (size_t)v_stride;
            for (int x = 0; x < w; x++) {
                int32_t u = (int32_t)ur[x] - 128;
                int32_t v = (int32_t)vr[x] - 128;
                int32_t u_out = u * m00 + v * m01;
                int32_t v_out = u * m10 + v * m11;
                ur[x] = clamp_u8(128 + ((u_out + 32768) >> 16));
                vr[x] = clamp_u8(128 + ((v_out + 32768) >> 16));
            }
        }
    } else {
        for (int y = 0; y < h; y++) {
            uint8_t *ur = u_plane + (size_t)y * (size_t)u_stride;
            uint8_t *vr = v_plane + (size_t)y * (size_t)v_stride;
            for (int x = 0; x + (step - 1) < w; x += step) {
                int32_t u = (int32_t)ur[x] - 128;
                int32_t v = (int32_t)vr[x] - 128;
                int32_t u_out = u * m00 + v * m01;
                int32_t v_out = u * m10 + v * m11;
                ur[x] = clamp_u8(128 + ((u_out + 32768) >> 16));
                vr[x] = clamp_u8(128 + ((v_out + 32768) >> 16));
            }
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
    int32_t blend_q16 = (int32_t)lrint(blend * 65536.0);
    int32_t inv_blend_q16 = 65536 - blend_q16;

    uint8_t persisted_lut[256];
    for (int p = 0; p < 256; p++) {
        double bw = (double)p / 255.0;
        bw = bw * bw;
        double persisted = (double)p * (0.45 + 0.52 * bw) * decay;
        persisted_lut[p] = clamp_u8((int)lrint(persisted));
    }

    CorruTlsVideoState *tv = get_tls_video();
    if (needed > tv->trail_cap) {
        uint8_t *nb = malloc(needed);
        if (!nb) return;
        free(tv->trail_buf);
        tv->trail_buf = nb;
        tv->trail_cap = needed;
        tv->trail_valid_len = 0;
    }

    if (tv->trail_valid_len == needed) {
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
            uint8_t *trow_dst = tv->trail_buf + (size_t)y * (size_t)w;
            const uint8_t *trow_src = tv->trail_buf + (size_t)py * (size_t)w;

            for (int x = x_start; x != x_end; x += x_step) {
                int px = x - dx;
                if (px < 0) px = 0;
                if (px >= w) px = w - 1;
                uint8_t cur = row[x];
                uint8_t persisted = persisted_lut[trow_src[px]];
                uint8_t next_t = (cur > persisted) ? cur : persisted;
                uint8_t out_v = (uint8_t)((inv_blend_q16 * cur + blend_q16 * next_t + 32768) >> 16);
                trow_dst[x] = next_t;
                row[x] = out_v;
            }
        }
    } else {
        for (int y = 0; y < h; y++) {
            memcpy(tv->trail_buf + (size_t)y * (size_t)w,
                   plane + (size_t)y * (size_t)stride, (size_t)w);
        }
        tv->trail_valid_len = needed;
    }
}

static void apply_edge_ring_plane(uint8_t *plane, int stride, int w, int h,
                                  double strength, uint64_t frame_id, uint64_t seed) {
    if (!plane || w < 8 || h < 8 || stride < w) return;
    if (w > 8192) return;

    uint8_t row_copy[8192];
    int32_t edge_gain_q16 = (int32_t)lrint(strength * 1.15 * 65536.0);
    int32_t ring_gain_q16 = (int32_t)lrint(strength * 0.70 * 65536.0);
    double dc_scale = strength * 40.0;
    int bound_dc = (int)(strength * 28.0);
    uint64_t frame_seed = (frame_id * 83492791ULL) ^ seed;

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        memcpy(row_copy, row, (size_t)w);
        uint64_t by_hash = ((uint64_t)(y >> 3) * 19349663ULL) ^ frame_seed;
        int y_bound = ((y & 7) == 0);

        for (int x0 = 0; x0 < w; x0 += 8) {
            int bx = x0 >> 3;
            uint64_t bh = ((uint64_t)bx * 73856093ULL) ^ by_hash;
            bh ^= bh >> 13;
            int block_dc_base = (int)(((double)(bh & 0xFFu) / 127.5 - 1.0) * dc_scale);
            int bound_off = (bh & 0x100u) ? bound_dc : -bound_dc;
            int block_dc_inner = block_dc_base + (y_bound ? bound_off : 0);
            int block_dc_first = block_dc_base + bound_off;

            int x_end = (x0 + 8 < w) ? (x0 + 8) : w;
            for (int x = x0; x < x_end; x++) {
                int l2 = row_copy[(x >= 2) ? (x - 2) : 0];
                int r2 = row_copy[(x + 2 < w) ? (x + 2) : (w - 1)];
                int l4 = row_copy[(x >= 4) ? (x - 4) : 0];
                int r4 = row_copy[(x + 4 < w) ? (x + 4) : (w - 1)];
                int c = row_copy[x];

                int edge = 2 * c - l2 - r2;
                int ring = (l2 + r2) - (l4 + r4);
                int dc = (x == x0) ? block_dc_first : block_dc_inner;
                int out = c + ((edge * edge_gain_q16) >> 16) - ((ring * ring_gain_q16) >> 16) + dc;
                row[x] = clamp_u8(out);
            }
        }
    }
}

static void apply_pixel_melt_plane(uint8_t *plane, int stride, int w, int h,
                                   double strength, uint64_t *rng) {
    if (!plane || w <= 0 || h < 2 || stride < w) return;

    int thresh = 248 - (int)(strength * 216.0);
    if (thresh < 24) thresh = 24;
    double max_drip = clamp_d(strength * 0.96, 0.0, 0.96);

    uint32_t alpha_q16_lut[256];
    for (int p = 0; p < 256; p++) {
        double alpha = max_drip * ((double)p / 255.0);
        alpha_q16_lut[p] = (uint32_t)lrint(alpha * 65536.0);
    }

    uint32_t shift_thresh = (strength > 0.30)
                                ? (uint32_t)clamp_d(strength * 0.35 * 4294967296.0, 0.0, 4294967295.0)
                                : 0u;

    for (int y = 1; y < h; y++) {
        uint8_t *prev = plane + (size_t)(y - 1) * (size_t)stride;
        uint8_t *cur = plane + (size_t)y * (size_t)stride;
        int x_shift = 0;
        if (shift_thresh > 0) {
            uint64_t r = xorshift64(rng);
            if ((uint32_t)(r >> 32) < shift_thresh) {
                x_shift = (r & 1u) ? 1 : -1;
            }
        }
        int x_beg = 0, x_end = w;
        if (x_shift < 0) {
            uint8_t p = prev[0];
            if ((int)p > thresh && p > cur[0]) {
                uint32_t a = alpha_q16_lut[p];
                cur[0] = (uint8_t)(((65536u - a) * cur[0] + a * p + 32768u) >> 16);
            }
            x_beg = 1;
        } else if (x_shift > 0 && w > 0) {
            x_end = w - 1;
        }
        const uint8_t *psrc = prev + x_shift;
        for (int x = x_beg; x < x_end; x++) {
            uint8_t p = psrc[x];
            if ((int)p > thresh && p > cur[x]) {
                uint32_t a = alpha_q16_lut[p];
                uint32_t v = ((65536u - a) * cur[x] + a * p + 32768u) >> 16;
                cur[x] = (uint8_t)v;
            }
        }
        if (x_shift > 0 && w > 0) {
            uint8_t p = prev[w - 1];
            if ((int)p > thresh && p > cur[w - 1]) {
                uint32_t a = alpha_q16_lut[p];
                cur[w - 1] = (uint8_t)(((65536u - a) * cur[w - 1] + a * p + 32768u) >> 16);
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

    CorruTlsVideoState *tv = get_tls_video();
    if (needed > tv->interlace_cap) {
        uint8_t *nb = malloc(needed);
        if (!nb) return;
        free(tv->interlace_buf);
        tv->interlace_buf = nb;
        tv->interlace_cap = needed;
        tv->interlace_valid_len = 0;
    }

    int have_prev = (tv->interlace_valid_len == needed);
    int32_t comb_q16 = (int32_t)lrint(clamp_d(strength, 0.0, 1.0) * 65536.0);
    int32_t inv_comb_q16 = 65536 - comb_q16;
    int target_parity = (int)(frame_id & 1u);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        uint8_t *prow = tv->interlace_buf + (size_t)y * (size_t)w;

        if (have_prev && (y & 1) == target_parity) {
            memcpy(tmp, row, (size_t)w);
            for (int x = 0; x < w; x++) {
                row[x] = (uint8_t)((inv_comb_q16 * row[x] + comb_q16 * prow[x] + 32768) >> 16);
            }
            memcpy(prow, tmp, (size_t)w);
        } else {
            memcpy(prow, row, (size_t)w);
        }

        if (max_jit > 0 && ((y & 1) != target_parity || strength > 0.5)) {
            int jit = (int)rng_bound_u32(rng, (uint32_t)(max_jit + 1));
            if (y & 1) jit = -jit;
            corru_rotate_row(row, w, jit, tmp, (int)sizeof(tmp));
        }
    }
    tv->interlace_valid_len = needed;
}

void apply_mem_poison_planes(uint8_t *const planes[], const int strides[],
                             int width, int height, int pix_fmt,
                             double strength, uint64_t *rng) {
    if (!planes || !strides || strength <= 0.0) return;
    uint32_t thresh = (uint32_t)clamp_d(clamp_d(strength * 5.0, 0.0, 1.0) * 4294967296.0, 0.0, 4294967295.0);
    if ((uint32_t)(xorshift64(rng) >> 32) >= thresh) {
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
        int dp = valid[rng_bound_u32(rng, (uint32_t)n_valid)];
        int sp = valid[rng_bound_u32(rng, (uint32_t)n_valid)];
        int max_c = pw[dp] < pw[sp] ? pw[dp] : pw[sp];
        max_c /= 2;
        if (max_c > 256) max_c = 256;
        if (max_c < 16) continue;

        int clen = 16 + (int)rng_bound_u32(rng, (uint32_t)(max_c - 15));
        int dy = (int)rng_bound_u32(rng, (uint32_t)ph[dp]);
        int sy = (int)rng_bound_u32(rng, (uint32_t)ph[sp]);
        int dx = (pw[dp] > clen) ? (int)rng_bound_u32(rng, (uint32_t)(pw[dp] - clen)) : 0;
        int sx = (pw[sp] > clen) ? (int)rng_bound_u32(rng, (uint32_t)(pw[sp] - clen)) : 0;

        uint8_t *dst_ptr = planes[dp] + (size_t)dy * (size_t)strides[dp] + (size_t)dx;
        const uint8_t *src_ptr = planes[sp] + (size_t)sy * (size_t)strides[sp] + (size_t)sx;
        memmove(dst_ptr, src_ptr, (size_t)clen);
    }
}

static void apply_video_brightness_contrast_plane(uint8_t *plane, int stride,
                                                  int w, int h, double brightness,
                                                  double contrast) {
    if (!plane || w <= 0 || h <= 0 || stride < w) return;
    double b_off = brightness * 128.0;
    uint8_t lut[256];
    for (int v = 0; v < 256; v++) {
        double out = ((double)v - 128.0) * contrast + 128.0 + b_off;
        lut[v] = clamp_u8((int)lrint(out));
    }
    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            row[x] = lut[row[x]];
        }
    }
}

static void apply_video_chroma_scale_plane(uint8_t *plane, int stride,
                                           int w, int h, double scale) {
    if (!plane || w <= 0 || h <= 0 || stride < w) return;
    uint8_t lut[256];
    for (int v = 0; v < 256; v++) {
        double out = ((double)v - 128.0) * scale + 128.0;
        lut[v] = clamp_u8((int)lrint(out));
    }
    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            row[x] = lut[row[x]];
        }
    }
}

static void apply_video_box_blur_plane(uint8_t *plane, int stride,
                                       int w, int h, int radius) {
    if (!plane || w < 2 || h < 2 || stride < w || radius < 1) return;
    size_t needed = (size_t)w * (size_t)h;
    if (needed == 0 || needed > ECHO_MAX_BYTES) return;

    CorruTlsVideoState *tv = get_tls_video();
    if (needed > tv->blur_cap) {
        uint8_t *nb = malloc(needed);
        if (!nb) return;
        free(tv->blur_buf);
        tv->blur_buf = nb;
        tv->blur_cap = needed;
    }
    uint8_t *tmp = tv->blur_buf;
    int diam = 2 * radius + 1;

    /* Horizontal pass: plane -> tmp */
    for (int y = 0; y < h; y++) {
        const uint8_t *src = plane + (size_t)y * (size_t)stride;
        uint8_t *dst = tmp + (size_t)y * (size_t)w;
        int sum = 0;
        for (int k = -radius; k <= radius; k++) {
            int sx = k < 0 ? 0 : (k >= w ? w - 1 : k);
            sum += src[sx];
        }
        for (int x = 0; x < w; x++) {
            dst[x] = (uint8_t)((sum + radius) / diam);
            int x_rem = x - radius;
            int x_add = x + radius + 1;
            if (x_rem < 0) x_rem = 0;
            if (x_add >= w) x_add = w - 1;
            sum += (int)src[x_add] - (int)src[x_rem];
        }
    }

    /* Vertical pass: tmp -> plane */
    for (int x = 0; x < w; x++) {
        int sum = 0;
        for (int k = -radius; k <= radius; k++) {
            int sy = k < 0 ? 0 : (k >= h ? h - 1 : k);
            sum += tmp[(size_t)sy * (size_t)w + (size_t)x];
        }
        for (int y = 0; y < h; y++) {
            plane[(size_t)y * (size_t)stride + (size_t)x] = (uint8_t)((sum + radius) / diam);
            int y_rem = y - radius;
            int y_add = y + radius + 1;
            if (y_rem < 0) y_rem = 0;
            if (y_add >= h) y_add = h - 1;
            sum += (int)tmp[(size_t)y_add * (size_t)w + (size_t)x] -
                   (int)tmp[(size_t)y_rem * (size_t)w + (size_t)x];
        }
    }
}

void corru_apply_video_planes(const CorruConfig *cfg,
                              uint8_t *const planes[], const int strides[],
                              int width, int height, int pix_fmt,
                              uint64_t frame_id) {
    if (!cfg || !planes || !strides || height <= 0) return;
    if (!is_supported_8bit_pixfmt(pix_fmt)) return;

    double intensity = cfg->intensity;
    double v_bright = clamp_d(cfg->video_brightness, -1.0, 1.0);
    double v_contrast = clamp_d(cfg->video_contrast, 0.0, 2.0);
    double v_sat = clamp_d(cfg->video_saturation, 0.0, 2.0);
    int do_bc = (fabs(v_bright) > 1e-4 || fabs(v_contrast - 1.0) > 1e-4);
    int do_sat_unity = (fabs(v_sat - 1.0) > 1e-4);

    if (intensity <= 0.0 && !do_bc && !do_sat_unity) return;

    uint64_t rng = cfg->seed ^ (frame_id * 0x9e3779b97f4a7c15ULL);
    if (rng == 0) rng = 0x123456789abcdef0ULL;

    double e_slice = (intensity > 0.0) ? fast_corru_eff(cfg->slice_jitter, intensity) : 0.0;
    double e_tear = (intensity > 0.0) ? fast_corru_eff(cfg->scanline_tear, intensity) : 0.0;
    double e_blk = (intensity > 0.0) ? fast_corru_eff(cfg->block_scramble, intensity) : 0.0;
    double e_luma = (intensity > 0.0) ? fast_corru_eff(cfg->luma_quant, intensity) : 0.0;
    double e_bprot = (intensity > 0.0) ? fast_corru_eff(cfg->bitplane_rot, intensity) : 0.0;
    double e_echo = (intensity > 0.0) ? fast_corru_eff(cfg->temporal_echo, intensity) : 0.0;
    double e_trail = (intensity > 0.0) ? fast_corru_eff(cfg->feedback_trail, intensity) : 0.0;
    double e_edge = (intensity > 0.0) ? fast_corru_eff(cfg->edge_ring, intensity) : 0.0;
    double e_melt = (intensity > 0.0) ? fast_corru_eff(cfg->pixel_melt, intensity) : 0.0;
    double e_ihell = (intensity > 0.0) ? fast_corru_eff(cfg->interlace_hell, intensity) : 0.0;
    double e_cswap = (intensity > 0.0) ? fast_corru_eff(cfg->chroma_swap, intensity) : 0.0;
    double e_cshift = (intensity > 0.0) ? fast_corru_eff(cfg->chroma_shift, intensity) : 0.0;
    double e_mem = (intensity > 0.0) ? fast_corru_eff(cfg->mem_poison, intensity) : 0.0;
    double e_blur = (intensity > 0.0) ? clamp_d(cfg->video_blur * intensity, 0.0, 1.0) : 0.0;
    double e_gray = (intensity > 0.0) ? clamp_d(cfg->video_grayscale * intensity, 0.0, 1.0) : 0.0;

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
                apply_edge_ring_plane(planes[0], strides[0], w0, h0, e_edge, frame_id, cfg->seed);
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
                apply_chroma_swap_planes(planes[1], strides[1], planes[1] + 1, strides[1],
                                         w1, h1, 2,
                                         planes[0], strides[0], w0, h0,
                                         e_cswap, 0.0, frame_id);
            }
        } else if (planes[1] && planes[2] && strides[1] > 0 && strides[2] > 0) {
            int w1 = 0, h1 = 0, w2 = 0, h2 = 0;
            get_plane_dims(pix_fmt, width, height, 1, strides[1], &w1, &h1);
            get_plane_dims(pix_fmt, width, height, 2, strides[2], &w2, &h2);
            int cw = (w1 < w2) ? w1 : w2;
            int ch = (h1 < h2) ? h1 : h2;
            double swap_mix = (e_cswap > 0.35) ? clamp_d((e_cswap - 0.35) / 0.65, 0.0, 1.0) : 0.0;
            apply_chroma_swap_planes(planes[1], strides[1], planes[2], strides[2],
                                     cw, ch, 1,
                                     planes[0], strides[0], w0, h0,
                                     e_cswap, swap_mix, frame_id);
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

    /* Standard video effects: blur, brightness/contrast, saturation, grayscale */
    if (e_blur > 0.0) {
        int r_y = 1 + (int)lrint(e_blur * 7.0);
        if (planes[0] && strides[0] > 0) {
            int w0 = 0, h0 = 0;
            get_plane_dims(pix_fmt, width, height, 0, strides[0], &w0, &h0);
            if (w0 > 1 && h0 > 1 &&
                pix_fmt != AV_PIX_FMT_RGB24 && pix_fmt != AV_PIX_FMT_BGR24 &&
                pix_fmt != AV_PIX_FMT_RGBA && pix_fmt != AV_PIX_FMT_BGRA &&
                pix_fmt != AV_PIX_FMT_ARGB && pix_fmt != AV_PIX_FMT_ABGR) {
                apply_video_box_blur_plane(planes[0], strides[0], w0, h0, r_y);
            }
        }
        if (pix_fmt != AV_PIX_FMT_NV12 && pix_fmt != AV_PIX_FMT_NV21 &&
            pix_fmt != AV_PIX_FMT_GRAY8) {
            int r_c = (r_y + 1) / 2;
            if (r_c < 1) r_c = 1;
            for (int p = 1; p <= 2; p++) {
                if (!planes[p] || strides[p] <= 0) continue;
                int wp = 0, hp = 0;
                get_plane_dims(pix_fmt, width, height, p, strides[p], &wp, &hp);
                if (wp > 1 && hp > 1) {
                    apply_video_box_blur_plane(planes[p], strides[p], wp, hp, r_c);
                }
            }
        }
    }

    if (do_bc && planes[0] && strides[0] > 0) {
        int w0 = 0, h0 = 0;
        get_plane_dims(pix_fmt, width, height, 0, strides[0], &w0, &h0);
        if (w0 > 0 && h0 > 0) {
            apply_video_brightness_contrast_plane(planes[0], strides[0], w0, h0,
                                                  v_bright, v_contrast);
        }
    }

    if (do_sat_unity || e_gray > 0.0) {
        double chroma_scale = v_sat * (1.0 - e_gray);
        if (pix_fmt == AV_PIX_FMT_NV12 || pix_fmt == AV_PIX_FMT_NV21) {
            if (planes[1] && strides[1] > 0) {
                int w1 = 0, h1 = 0;
                get_plane_dims(pix_fmt, width, height, 1, strides[1], &w1, &h1);
                if (w1 > 0 && h1 > 0) {
                    apply_video_chroma_scale_plane(planes[1], strides[1], w1, h1, chroma_scale);
                }
            }
        } else {
            for (int p = 1; p <= 2; p++) {
                if (!planes[p] || strides[p] <= 0) continue;
                int wp = 0, hp = 0;
                get_plane_dims(pix_fmt, width, height, p, strides[p], &wp, &hp);
                if (wp > 0 && hp > 0) {
                    apply_video_chroma_scale_plane(planes[p], strides[p], wp, hp, chroma_scale);
                }
            }
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Audio Effects                                                              */
/* -------------------------------------------------------------------------- */

int audio_hooks_enabled(const CorruConfig *cfg) {
    if (!cfg) return 0;
    /* Standard unity/bipolar controls operate independently of intensity */
    if (fabs(cfg->audio_volume - 1.0) > 1e-4 ||
        fabs(cfg->audio_pan) > 1e-4 ||
        fabs(cfg->audio_bass) > 1e-4 ||
        fabs(cfg->audio_treble) > 1e-4) {
        return 1;
    }
    if (cfg->intensity <= 0.0) return 0;
    return cfg->audio_drift > 0.0 || cfg->audio_crush > 0.0 ||
           cfg->audio_stutter > 0.0 || cfg->audio_feedback > 0.0 ||
           cfg->audio_fold > 0.0 || cfg->audio_stereo > 0.0 ||
           cfg->audio_pitch > 0.0 || cfg->audio_robot > 0.0 ||
           cfg->audio_reverse > 0.0 || cfg->audio_clip > 0.0 ||
           cfg->audio_reverb > 0.0 || cfg->audio_delay > 0.0 ||
           cfg->audio_lowpass > 0.0 || cfg->audio_highpass > 0.0 ||
           cfg->audio_compressor > 0.0 || cfg->audio_chorus > 0.0 ||
           cfg->audio_tremolo > 0.0;
}

static int audio_format_supported(enum AVSampleFormat fmt) {
    return fmt == AV_SAMPLE_FMT_FLTP || fmt == AV_SAMPLE_FMT_FLT ||
           fmt == AV_SAMPLE_FMT_S16P || fmt == AV_SAMPLE_FMT_S16 ||
           fmt == AV_SAMPLE_FMT_S32P || fmt == AV_SAMPLE_FMT_S32;
}

#define CORRU_AUDIO_CHUNK 1024

typedef struct {
    double drift_strength;
    double crush_strength;
    double stutter_strength;
    double feedback_strength;
    double fold_strength;
    double stereo_strength;
    double pitch_strength;
    double robot_strength;
    double reverse_strength;
    double clip_strength;

    float mod_depth;
    float echo_mix;
    float drift_crush_levels;
    float inv_drift_crush;
    double phase_step;

    int hold_n;
    float crush_q_levels;
    float inv_crush_q_levels;

    size_t fb_delay;
    float fb_gain;
    float fb_wet;
    float fb_dry_w;

    double pitch_lfo_step;
    double stereo_step;
    double robot_step;
    float robot_rmix;

    float fold_fs;
    float fold_drive;
    float fold_bias;
    float fold_gain_pi2;
    uint16_t fold_xor_mask;

    float rev_mix;
    float rev_pp_w;

    float clip_drive;
    float clip_bias;
    float clip_neg_lim;
    float clip_bias_tanh_half;
    float clip_dry_w;
    float clip_sub_w;

    float stereo_bleed;

    /* Standard audio effects */
    double volume;
    double pan;
    double reverb_strength;
    double delay_strength;
    double lowpass_strength;
    double highpass_strength;
    double bass;
    double treble;
    double comp_strength;
    double chorus_strength;
    double tremolo_strength;
    int sample_rate;
} AudioPrecomp;

static void audio_unpack_chunk(uint8_t *const *out, int offset, int n,
                               enum AVSampleFormat fmt, int channels, int n_ch,
                               float work[][CORRU_AUDIO_CHUNK]) {
    switch (fmt) {
    case AV_SAMPLE_FMT_FLTP:
        for (int c = 0; c < n_ch; c++) {
            const float *src = out[c] ? ((const float *)out[c]) + offset : NULL;
            if (src) {
                memcpy(work[c], src, (size_t)n * sizeof(float));
            } else {
                memset(work[c], 0, (size_t)n * sizeof(float));
            }
        }
        break;
    case AV_SAMPLE_FMT_FLT: {
        const float *src = out[0] ? ((const float *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!src) {
            for (int c = 0; c < n_ch; c++) memset(work[c], 0, (size_t)n * sizeof(float));
            break;
        }
        for (int s = 0; s < n; s++) {
            const float *row = src + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                work[c][s] = row[c];
            }
        }
        break;
    }
    case AV_SAMPLE_FMT_S16P:
        for (int c = 0; c < n_ch; c++) {
            const int16_t *src = out[c] ? ((const int16_t *)out[c]) + offset : NULL;
            if (!src) {
                memset(work[c], 0, (size_t)n * sizeof(float));
                continue;
            }
            for (int s = 0; s < n; s++) {
                work[c][s] = (float)src[s] * (1.0f / 32768.0f);
            }
        }
        break;
    case AV_SAMPLE_FMT_S16: {
        const int16_t *src = out[0] ? ((const int16_t *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!src) {
            for (int c = 0; c < n_ch; c++) memset(work[c], 0, (size_t)n * sizeof(float));
            break;
        }
        for (int s = 0; s < n; s++) {
            const int16_t *row = src + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                work[c][s] = (float)row[c] * (1.0f / 32768.0f);
            }
        }
        break;
    }
    case AV_SAMPLE_FMT_S32P:
        for (int c = 0; c < n_ch; c++) {
            const int32_t *src = out[c] ? ((const int32_t *)out[c]) + offset : NULL;
            if (!src) {
                memset(work[c], 0, (size_t)n * sizeof(float));
                continue;
            }
            for (int s = 0; s < n; s++) {
                work[c][s] = (float)((double)src[s] * (1.0 / 2147483648.0));
            }
        }
        break;
    case AV_SAMPLE_FMT_S32: {
        const int32_t *src = out[0] ? ((const int32_t *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!src) {
            for (int c = 0; c < n_ch; c++) memset(work[c], 0, (size_t)n * sizeof(float));
            break;
        }
        for (int s = 0; s < n; s++) {
            const int32_t *row = src + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                work[c][s] = (float)((double)row[c] * (1.0 / 2147483648.0));
            }
        }
        break;
    }
    default:
        break;
    }
}

static void audio_pack_chunk(uint8_t *const *out, int offset, int n,
                             enum AVSampleFormat fmt, int channels, int n_ch,
                             float work[][CORRU_AUDIO_CHUNK]) {
    switch (fmt) {
    case AV_SAMPLE_FMT_FLTP:
        for (int c = 0; c < n_ch; c++) {
            float *dst = out[c] ? ((float *)out[c]) + offset : NULL;
            if (!dst) continue;
            for (int s = 0; s < n; s++) {
                dst[s] = clamp_f(work[c][s], -1.0f, 1.0f);
            }
        }
        break;
    case AV_SAMPLE_FMT_FLT: {
        float *dst = out[0] ? ((float *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!dst) break;
        for (int s = 0; s < n; s++) {
            float *row = dst + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                row[c] = clamp_f(work[c][s], -1.0f, 1.0f);
            }
        }
        break;
    }
    case AV_SAMPLE_FMT_S16P:
        for (int c = 0; c < n_ch; c++) {
            int16_t *dst = out[c] ? ((int16_t *)out[c]) + offset : NULL;
            if (!dst) continue;
            for (int s = 0; s < n; s++) {
                dst[s] = (int16_t)lrintf(clamp_f(work[c][s], -1.0f, 1.0f) * 32767.0f);
            }
        }
        break;
    case AV_SAMPLE_FMT_S16: {
        int16_t *dst = out[0] ? ((int16_t *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!dst) break;
        for (int s = 0; s < n; s++) {
            int16_t *row = dst + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                row[c] = (int16_t)lrintf(clamp_f(work[c][s], -1.0f, 1.0f) * 32767.0f);
            }
        }
        break;
    }
    case AV_SAMPLE_FMT_S32P:
        for (int c = 0; c < n_ch; c++) {
            int32_t *dst = out[c] ? ((int32_t *)out[c]) + offset : NULL;
            if (!dst) continue;
            for (int s = 0; s < n; s++) {
                dst[s] = (int32_t)llrint((double)clamp_f(work[c][s], -1.0f, 1.0f) * 2147483647.0);
            }
        }
        break;
    case AV_SAMPLE_FMT_S32: {
        int32_t *dst = out[0] ? ((int32_t *)out[0]) + (size_t)offset * (size_t)channels : NULL;
        if (!dst) break;
        for (int s = 0; s < n; s++) {
            int32_t *row = dst + (size_t)s * (size_t)channels;
            for (int c = 0; c < n_ch; c++) {
                row[c] = (int32_t)llrint((double)clamp_f(work[c][s], -1.0f, 1.0f) * 2147483647.0);
            }
        }
        break;
    }
    default:
        break;
    }
}

static void audio_pass_pitch(CorruTlsAudioState *st, const AudioPrecomp *p,
                             float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    size_t idx0_arr[CORRU_AUDIO_CHUNK];
    size_t idx1_arr[CORRU_AUDIO_CHUNK];
    float frac_arr[CORRU_AUDIO_CHUNK];
    size_t write_arr[CORRU_AUDIO_CHUNK];

    size_t wpos = st->pitch_write;
    for (int s = 0; s < n; s++) {
        if (st->pitch_noise_cnt <= 0) {
            uint64_t rn = xorshift64(&st->rng);
            float target_n = ((float)(rn & 0xFFFFu) * (1.0f / 32768.0f)) - 1.0f;
            st->pitch_noise = st->pitch_noise * 0.65f + target_n * 0.35f;
            st->pitch_noise_cnt = 128;
        } else {
            st->pitch_noise_cnt--;
        }
        double mod = 0.7 * (double)fast_sinf((float)st->pitch_lfo) + 0.3 * (double)st->pitch_noise;
        st->pitch_lfo += p->pitch_lfo_step;
        double rate_delta = p->pitch_strength * 0.18 * mod;
        st->pitch_lag = st->pitch_lag - rate_delta + (256.0 - st->pitch_lag) * 0.002;
        st->pitch_lag = clamp_d(st->pitch_lag, 1.0, (double)(AUDIO_RING_CAP - 4u));

        double read_pos = (double)wpos - st->pitch_lag;
        if (read_pos < 0.0) read_pos += (double)AUDIO_RING_CAP;
        size_t i0 = ((size_t)read_pos) & (AUDIO_RING_CAP - 1u);
        write_arr[s] = wpos;
        idx0_arr[s] = i0;
        idx1_arr[s] = (i0 + 1u) & (AUDIO_RING_CAP - 1u);
        frac_arr[s] = (float)(read_pos - (double)(size_t)read_pos);
        wpos = (wpos + 1u) & (AUDIO_RING_CAP - 1u);
    }
    st->pitch_write = wpos;

    for (int c = 0; c < n_ch; c++) {
        float *pbuf = st->pitch_buf[c];
        float *w = work[c];
        for (int s = 0; s < n; s++) {
            pbuf[write_arr[s]] = w[s];
            float f = frac_arr[s];
            w[s] = pbuf[idx0_arr[s]] * (1.0f - f) + pbuf[idx1_arr[s]] * f;
        }
    }
}

static void audio_update_stutter_state(CorruTlsAudioState *st, double stutter_strength) {
    if (st->stutter_rem > 0) {
        st->stutter_rem--;
        st->stutter_grain_pos++;
        if (st->stutter_grain_pos >= st->stutter_grain_len) {
            st->stutter_grain_pos = 0;
        }
        return;
    }

    if (st->stutter_cooldown > 0) {
        st->stutter_cooldown--;
        st->stutter_mode = 0;
        return;
    }

    uint64_t r = xorshift64(&st->rng);
    double prob = (double)(r & 0xFFFFu) / 65536.0;
    if (prob < stutter_strength * 0.45) {
        uint64_t r2 = xorshift64(&st->rng);
        int max_span = 512 + (int)(stutter_strength * 2048.0);
        int glen = 192 + (int)(r2 % (uint64_t)max_span);
        if (glen > (int)(AUDIO_STUTTER_CAP / 2u)) {
            glen = (int)(AUDIO_STUTTER_CAP / 2u);
        }
        int repeats = 1 + (int)((r2 >> 16) % 3u);
        int pick = (int)((r2 >> 24) % 100u);
        st->stutter_grain_len = glen;
        st->stutter_grain_pos = 0;
        st->stutter_rem = glen * repeats;

        if (pick < 45) {
            st->stutter_mode = 1;
            st->stutter_origin = (st->stutter_write + AUDIO_STUTTER_CAP - (size_t)glen) & (AUDIO_STUTTER_CAP - 1u);
        } else if (pick < 80) {
            st->stutter_mode = 2;
            st->stutter_origin = (st->stutter_write + AUDIO_STUTTER_CAP - 1u) & (AUDIO_STUTTER_CAP - 1u);
        } else {
            size_t jump = 256u + (size_t)((r2 >> 32) % 3072u);
            st->stutter_mode = 3;
            st->stutter_origin = (st->stutter_write + AUDIO_STUTTER_CAP - jump) & (AUDIO_STUTTER_CAP - 1u);
        }
    } else {
        st->stutter_mode = 0;
        st->stutter_cooldown = 256 + (int)((r >> 16) & 511u);
    }
}

static void audio_pass_stutter(CorruTlsAudioState *st, const AudioPrecomp *p,
                               float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    for (int s = 0; s < n; s++) {
        audio_update_stutter_state(st, p->stutter_strength);
        size_t wpos = st->stutter_write;
        for (int c = 0; c < n_ch; c++) {
            st->stutter_buf[c][wpos] = work[c][s];
        }
        if (st->stutter_rem > 0 && st->stutter_mode != 0) {
            size_t idx = (st->stutter_mode == 2)
                ? ((st->stutter_origin + AUDIO_STUTTER_CAP - (size_t)st->stutter_grain_pos) & (AUDIO_STUTTER_CAP - 1u))
                : ((st->stutter_origin + (size_t)st->stutter_grain_pos) & (AUDIO_STUTTER_CAP - 1u));
            for (int c = 0; c < n_ch; c++) {
                work[c][s] = st->stutter_buf[c][idx];
            }
        }
        st->stutter_write = (wpos + 1u) & (AUDIO_STUTTER_CAP - 1u);
    }
}

static void audio_update_reverse_state(CorruTlsAudioState *st, double rev_strength) {
    if (st->rev_rem > 0) {
        st->rev_rem--;
        st->rev_pos++;
        return;
    }
    if (st->rev_cooldown > 0) {
        st->rev_cooldown--;
        return;
    }
    uint64_t r = xorshift64(&st->rng);
    double prob = (double)(r & 0xFFFFu) / 65536.0;
    if (prob < rev_strength * 0.018) {
        int len = 2048 + (int)((r >> 16) % (uint64_t)(2048 + (int)(rev_strength * 6144.0)));
        if (len > (int)(AUDIO_REV_CAP / 2u)) len = (int)(AUDIO_REV_CAP / 2u);
        st->rev_len = len;
        st->rev_rem = len;
        st->rev_pos = 0;
        st->rev_origin = (st->rev_write + AUDIO_REV_CAP - 1u) & (AUDIO_REV_CAP - 1u);
        st->rev_cooldown = 256 + (int)((1.0 - rev_strength) * 2048.0);
    }
}

static void audio_pass_reverse(CorruTlsAudioState *st, const AudioPrecomp *p,
                               float work[][CORRU_AUDIO_CHUNK], int n_ch, int channels, int n) {
    float rev_mix = p->rev_mix;
    float inv_rev_mix = 1.0f - rev_mix;
    float rev_pp_w = p->rev_pp_w;

    for (int s = 0; s < n; s++) {
        audio_update_reverse_state(st, p->reverse_strength);
        size_t wpos = st->rev_write;
        for (int c = 0; c < n_ch; c++) {
            st->rev_buf[c][wpos] = work[c][s];
        }
        int active = (st->rev_rem > 0 && st->rev_len > 0);
        size_t rev_idx = active
            ? ((st->rev_origin + AUDIO_REV_CAP - (size_t)st->rev_pos) & (AUDIO_REV_CAP - 1u))
            : 0u;
        for (int c = 0; c < n_ch; c++) {
            float y = work[c][s];
            float out_v = active ? (y * inv_rev_mix + st->rev_buf[c][rev_idx] * rev_mix) : y;
            if (channels >= 2) {
                int other = (c ^ 1) % channels;
                if (other < n_ch) {
                    size_t pp_delay = (c & 1) ? 5120u : 3072u;
                    size_t pp_idx = (wpos + AUDIO_REV_CAP - pp_delay) & (AUDIO_REV_CAP - 1u);
                    out_v += st->rev_buf[other][pp_idx] * rev_pp_w;
                }
            }
            work[c][s] = clamp_f(out_v, -1.0f, 1.0f);
        }
        st->rev_write = (wpos + 1u) & (AUDIO_REV_CAP - 1u);
    }
}

static void audio_pass_robot(CorruTlsAudioState *st, const AudioPrecomp *p,
                             float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float gain_arr[CORRU_AUDIO_CHUNK];
    float rmix = p->robot_rmix;
    float one_m = 1.0f - rmix;
    float gate_low = 1.0f - 0.85f * (float)p->robot_strength;
    double phase = st->robot_phase;
    double step = p->robot_step;

    for (int s = 0; s < n; s++) {
        float car = fast_sinf((float)phase);
        float gate = (fast_sinf((float)(phase * 0.25)) >= 0.0f) ? 1.0f : gate_low;
        gain_arr[s] = one_m + (car * gate) * rmix;
        phase += step;
    }
    st->robot_phase = phase;

    for (int c = 0; c < n_ch; c++) {
        float *w = work[c];
        for (int s = 0; s < n; s++) {
            w[s] *= gain_arr[s];
        }
    }
}

static void audio_pass_drift(CorruTlsAudioState *st, const AudioPrecomp *p,
                             float work[][CORRU_AUDIO_CHUNK], const float *ch0_in,
                             int n_ch, int n) {
    float gain_arr[CORRU_AUDIO_CHUNK];
    float add_arr[CORRU_AUDIO_CHUNK];
    float base_m = 1.0f - p->mod_depth;
    float mod_d = p->mod_depth;
    float echo_m = p->echo_mix;
    double phase = st->audio_phase;
    double step = p->phase_step;
    size_t rpos = st->audio_ring_pos;

    for (int s = 0; s < n; s++) {
        float lfo = fast_sinf((float)phase);
        phase += step;
        size_t tap = (rpos + AUDIO_RING_CAP - 1024u) & (AUDIO_RING_CAP - 1u);
        float delayed = st->audio_ring[tap];
        st->audio_ring[rpos] = ch0_in[s];
        rpos = (rpos + 1u) & (AUDIO_RING_CAP - 1u);
        gain_arr[s] = base_m + mod_d * lfo;
        add_arr[s] = echo_m * delayed;
    }
    st->audio_phase = phase;
    st->audio_ring_pos = rpos;

    if (p->drift_crush_levels > 1.0f) {
        float lvl = p->drift_crush_levels;
        float inv_lvl = p->inv_drift_crush;
        for (int c = 0; c < n_ch; c++) {
            float *w = work[c];
            for (int s = 0; s < n; s++) {
                float y = w[s] * gain_arr[s] + add_arr[s];
                w[s] = roundf(y * lvl) * inv_lvl;
            }
        }
    } else {
        for (int c = 0; c < n_ch; c++) {
            float *w = work[c];
            for (int s = 0; s < n; s++) {
                w[s] = w[s] * gain_arr[s] + add_arr[s];
            }
        }
    }
}

static void audio_pass_feedback(CorruTlsAudioState *st, const AudioPrecomp *p,
                                float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float fb_gain = p->fb_gain;
    float wet_mix = p->fb_wet;
    float dry_w = p->fb_dry_w;
    size_t d1 = p->fb_delay;
    size_t d2 = (d1 * 3u) / 2u;
    size_t pos_init = st->fb_pos;

    for (int c = 0; c < n_ch; c++) {
        float *fbuf = st->fb_buf[c];
        float *w = work[c];
        size_t pos = pos_init;
        for (int s = 0; s < n; s++) {
            size_t tap1 = (pos + AUDIO_FB_CAP - d1) & (AUDIO_FB_CAP - 1u);
            size_t tap2 = (pos + AUDIO_FB_CAP - d2) & (AUDIO_FB_CAP - 1u);
            float delayed = fbuf[tap1] * 0.72f + fbuf[tap2] * 0.28f;
            float y = w[s];
            fbuf[pos] = fast_tanhf(y + delayed * fb_gain);
            w[s] = y * dry_w + delayed * wet_mix;
            pos = (pos + 1u) & (AUDIO_FB_CAP - 1u);
        }
    }
    st->fb_pos = (pos_init + (size_t)n) & (AUDIO_FB_CAP - 1u);
}

static void audio_pass_fold(const AudioPrecomp *p,
                            float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float fs = p->fold_fs;
    float inv_fs = 1.0f - fs;
    float drive = p->fold_drive;
    float bias = p->fold_bias;
    float gain_pi2 = p->fold_gain_pi2;
    uint16_t xor_mask = p->fold_xor_mask;

    for (int c = 0; c < n_ch; c++) {
        float *w = work[c];
        for (int s = 0; s < n; s++) {
            float y = w[s];
            float driven = y * drive + bias;
            float asym = (driven >= 0.0f) ? fast_tanhf(driven) : fast_tanhf(driven * 1.25f) * 0.85f;
            float folded = fast_sinf(asym * gain_pi2);
            int16_t q = (int16_t)lrintf(clamp_f(folded, -1.0f, 1.0f) * 32767.0f);
            int16_t q_xor = (int16_t)(((uint16_t)q) ^ xor_mask);
            float fx = (float)q_xor * (1.0f / 32768.0f);
            w[s] = y * inv_fs + fx * fs;
        }
    }
}

static void audio_pass_clip(CorruTlsAudioState *st, const AudioPrecomp *p,
                            float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float drive = p->clip_drive;
    float bias = p->clip_bias;
    float neg_lim = p->clip_neg_lim;
    float bth = p->clip_bias_tanh_half;
    float dry_w = p->clip_dry_w;
    float sub_w = p->clip_sub_w;

    for (int c = 0; c < n_ch; c++) {
        float *w = work[c];
        int prev_pos = st->clip_prev_pos[c];
        float sub_sign = st->clip_sub_sign[c];
        for (int s = 0; s < n; s++) {
            float y = w[s];
            float d = y * drive + bias;
            float clipped = (d >= 0.0f) ? fast_tanhf(d) : ((d < neg_lim) ? neg_lim : d);
            clipped -= bth;
            int is_pos = (y >= 0.0f);
            if (is_pos && !prev_pos) {
                sub_sign = -sub_sign;
            }
            prev_pos = is_pos;
            float sub = fabsf(y) * sub_sign;
            w[s] = clamp_f(clipped * dry_w + sub * sub_w, -1.0f, 1.0f);
        }
        st->clip_prev_pos[c] = prev_pos;
        st->clip_sub_sign[c] = sub_sign;
    }
}

static void audio_pass_crush(CorruTlsAudioState *st, const AudioPrecomp *p,
                             float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    int hold_n = p->hold_n;
    if (hold_n > 1) {
        int hpos = st->audio_hold_pos;
        for (int s = 0; s < n; s++) {
            if (hpos == 0) {
                for (int c = 0; c < n_ch; c++) {
                    st->audio_hold[c] = work[c][s];
                }
            } else {
                for (int c = 0; c < n_ch; c++) {
                    work[c][s] = st->audio_hold[c];
                }
            }
            hpos++;
            if (hpos >= hold_n) hpos = 0;
        }
        st->audio_hold_pos = hpos;
    }

    if (p->crush_q_levels > 1.0f) {
        float ql = p->crush_q_levels;
        float inv_ql = p->inv_crush_q_levels;
        for (int c = 0; c < n_ch; c++) {
            float *w = work[c];
            for (int s = 0; s < n; s++) {
                w[s] = roundf(w[s] * ql) * inv_ql;
            }
        }
    }
}

static void audio_pass_stereo(CorruTlsAudioState *st, const AudioPrecomp *p,
                              float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float s_str = (float)p->stereo_strength;
    float bleed = p->stereo_bleed;
    float inv_bleed = 1.0f - bleed;
    double phase = st->stereo_phase;
    double step = p->stereo_step;
    size_t spos = st->stereo_pos;
    int inv_check = (p->stereo_strength > 0.35);
    float inv_thresh = (float)(1.0 - (p->stereo_strength - 0.35) * 1.4);

    for (int s = 0; s < n; s++) {
        for (int c = 0; c < n_ch; c++) {
            st->stereo_buf[c][spos] = work[c][s];
        }
        float lfo_s = 0.5f + 0.5f * fast_sinf((float)phase);
        size_t skew = (size_t)(lfo_s * s_str * 180.0f);
        if (skew >= AUDIO_STEREO_CAP) skew = AUDIO_STEREO_CAP - 1u;
        size_t tap = (spos + AUDIO_STEREO_CAP - skew) & (AUDIO_STEREO_CAP - 1u);
        float phase_wobble = 1.0f - s_str * (1.0f - fast_cosf((float)(phase * 0.37)));
        float inv = (inv_check && fast_sinf((float)(phase * 0.23)) > inv_thresh) ? -1.0f : 1.0f;
        float r_scale = phase_wobble * inv;

        for (int c = 0; c + 1 < n_ch; c += 2) {
            float l_in = work[c][s];
            float r_in = st->stereo_buf[c + 1][tap] * r_scale;
            work[c][s] = l_in * inv_bleed + r_in * bleed;
            work[c + 1][s] = r_in * inv_bleed + l_in * bleed;
        }
        spos = (spos + 1u) & (AUDIO_STEREO_CAP - 1u);
        phase += step;
    }
    st->stereo_pos = spos;
    st->stereo_phase = phase;
}

static void biquad_make_lowpass(BiquadCoeffs *c, double sr, double fc, double q) {
    fc = clamp_d(fc, 20.0, 0.45 * sr);
    double w0 = 2.0 * M_PI * fc / sr;
    double cosw = cos(w0);
    double alpha = sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    c->b0 = ((1.0 - cosw) * 0.5) / a0;
    c->b1 = (1.0 - cosw) / a0;
    c->b2 = c->b0;
    c->a1 = (-2.0 * cosw) / a0;
    c->a2 = (1.0 - alpha) / a0;
}

static void biquad_make_highpass(BiquadCoeffs *c, double sr, double fc, double q) {
    fc = clamp_d(fc, 20.0, 0.45 * sr);
    double w0 = 2.0 * M_PI * fc / sr;
    double cosw = cos(w0);
    double alpha = sin(w0) / (2.0 * q);
    double a0 = 1.0 + alpha;
    c->b0 = ((1.0 + cosw) * 0.5) / a0;
    c->b1 = -(1.0 + cosw) / a0;
    c->b2 = c->b0;
    c->a1 = (-2.0 * cosw) / a0;
    c->a2 = (1.0 - alpha) / a0;
}

static void biquad_make_lowshelf(BiquadCoeffs *c, double sr, double fc, double gain_db) {
    fc = clamp_d(fc, 20.0, 0.45 * sr);
    double A = pow(10.0, gain_db / 40.0);
    double w0 = 2.0 * M_PI * fc / sr;
    double cosw = cos(w0);
    double alpha = sin(w0) / (2.0 * 0.70710678);
    double two_sqrtA_alpha = 2.0 * sqrt(A) * alpha;
    double a0 = (A + 1.0) + (A - 1.0) * cosw + two_sqrtA_alpha;
    c->b0 = (A * ((A + 1.0) - (A - 1.0) * cosw + two_sqrtA_alpha)) / a0;
    c->b1 = (2.0 * A * ((A - 1.0) - (A + 1.0) * cosw)) / a0;
    c->b2 = (A * ((A + 1.0) - (A - 1.0) * cosw - two_sqrtA_alpha)) / a0;
    c->a1 = (-2.0 * ((A - 1.0) + (A + 1.0) * cosw)) / a0;
    c->a2 = ((A + 1.0) + (A - 1.0) * cosw - two_sqrtA_alpha) / a0;
}

static void biquad_make_highshelf(BiquadCoeffs *c, double sr, double fc, double gain_db) {
    fc = clamp_d(fc, 20.0, 0.45 * sr);
    double A = pow(10.0, gain_db / 40.0);
    double w0 = 2.0 * M_PI * fc / sr;
    double cosw = cos(w0);
    double alpha = sin(w0) / (2.0 * 0.70710678);
    double two_sqrtA_alpha = 2.0 * sqrt(A) * alpha;
    double a0 = (A + 1.0) - (A - 1.0) * cosw + two_sqrtA_alpha;
    c->b0 = (A * ((A + 1.0) + (A - 1.0) * cosw + two_sqrtA_alpha)) / a0;
    c->b1 = (-2.0 * A * ((A - 1.0) + (A + 1.0) * cosw)) / a0;
    c->b2 = (A * ((A + 1.0) + (A - 1.0) * cosw - two_sqrtA_alpha)) / a0;
    c->a1 = (2.0 * ((A - 1.0) - (A + 1.0) * cosw)) / a0;
    c->a2 = ((A + 1.0) - (A - 1.0) * cosw - two_sqrtA_alpha) / a0;
}

static void audio_pass_biquad(BiquadState *states, const BiquadCoeffs *c,
                              float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    for (int ch = 0; ch < n_ch; ch++) {
        double z1 = states[ch].z1;
        double z2 = states[ch].z2;
        float *w = work[ch];
        for (int s = 0; s < n; s++) {
            double x = (double)w[s];
            double y = c->b0 * x + z1;
            z1 = c->b1 * x - c->a1 * y + z2;
            z2 = c->b2 * x - c->a2 * y;
            w[s] = (float)y;
        }
        states[ch].z1 = z1;
        states[ch].z2 = z2;
    }
}

static void audio_pass_compressor(CorruTlsAudioState *st, double sr, double strength,
                                  float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    float thresh = (float)pow(10.0, (-6.0 - 18.0 * strength) / 20.0);
    float ratio = 2.0f + 6.0f * (float)strength;
    float inv_ratio = 1.0f / ratio;
    float att = (float)exp(-1.0 / (0.010 * sr));
    float rel = (float)exp(-1.0 / (0.120 * sr));
    float makeup = 1.0f + (float)strength * 0.65f;

    for (int ch = 0; ch < n_ch; ch++) {
        float env = st->comp_env[ch];
        float *w = work[ch];
        for (int s = 0; s < n; s++) {
            float x = w[s];
            float absx = fabsf(x);
            float coeff = (absx > env) ? att : rel;
            env = coeff * env + (1.0f - coeff) * absx;
            float gain = 1.0f;
            if (env > thresh && env > 1e-6f) {
                float over = env / thresh;
                float comp_env = thresh * powf(over, inv_ratio);
                gain = comp_env / env;
            }
            w[s] = x * gain * makeup;
        }
        st->comp_env[ch] = env;
    }
}

static void audio_pass_chorus(CorruTlsAudioState *st, double sr, double strength,
                              float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    if (!st->chorus_buf) {
        st->chorus_buf = calloc((size_t)AUDIO_MAX_CH * (size_t)AUDIO_CHORUS_CAP, sizeof(float));
        if (!st->chorus_buf) return;
    }
    double lfo_step = (2.0 * M_PI * (0.7 + 0.9 * strength)) / sr;
    double base_delay = 0.018 * sr;
    double depth = (0.002 + 0.006 * strength) * sr;
    if (base_delay + depth >= (double)(AUDIO_CHORUS_CAP - 4u)) {
        base_delay = (double)(AUDIO_CHORUS_CAP / 2u);
        depth = (double)(AUDIO_CHORUS_CAP / 4u);
    }
    float wet = (float)(strength * 0.5);
    float dry = 1.0f - wet * 0.35f;
    size_t pos = st->chorus_pos;
    double phase = st->chorus_phase;

    for (int s = 0; s < n; s++) {
        float lfo_l = fast_sinf((float)phase);
        float lfo_r = fast_cosf((float)phase);
        for (int ch = 0; ch < n_ch; ch++) {
            float *cbuf = st->chorus_buf + (size_t)ch * (size_t)AUDIO_CHORUS_CAP;
            float x = work[ch][s];
            cbuf[pos] = x;
            double d = base_delay + depth * (double)((ch & 1) ? lfo_r : lfo_l);
            double rpos = (double)pos - d;
            while (rpos < 0.0) rpos += (double)AUDIO_CHORUS_CAP;
            size_t i0 = ((size_t)rpos) & (AUDIO_CHORUS_CAP - 1u);
            size_t i1 = (i0 + 1u) & (AUDIO_CHORUS_CAP - 1u);
            float frac = (float)(rpos - (double)(size_t)rpos);
            float delayed = cbuf[i0] * (1.0f - frac) + cbuf[i1] * frac;
            work[ch][s] = x * dry + delayed * wet;
        }
        pos = (pos + 1u) & (AUDIO_CHORUS_CAP - 1u);
        phase += lfo_step;
    }
    st->chorus_pos = pos;
    st->chorus_phase = (phase > 2.0 * M_PI * 1000.0) ? fmod(phase, 2.0 * M_PI) : phase;
}

static void audio_pass_tremolo(CorruTlsAudioState *st, double sr, double strength,
                               float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    double rate = 3.5 + 4.5 * strength;
    double step = (2.0 * M_PI * rate) / sr;
    float depth = (float)clamp_d(strength * 0.85, 0.0, 0.95);
    double phase = st->tremolo_phase;
    for (int s = 0; s < n; s++) {
        float lfo = 0.5f - 0.5f * fast_sinf((float)phase);
        float g = 1.0f - depth * lfo;
        for (int ch = 0; ch < n_ch; ch++) {
            work[ch][s] *= g;
        }
        phase += step;
    }
    st->tremolo_phase = (phase > 2.0 * M_PI * 1000.0) ? fmod(phase, 2.0 * M_PI) : phase;
}

static void audio_pass_delay(CorruTlsAudioState *st, double sr, double strength,
                             float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    if (!st->delay_buf) {
        st->delay_buf = calloc((size_t)AUDIO_MAX_CH * (size_t)AUDIO_DELAY_CAP, sizeof(float));
        if (!st->delay_buf) return;
    }
    size_t d_l = (size_t)((0.18 + 0.27 * strength) * sr);
    size_t d_r = (size_t)((0.24 + 0.31 * strength) * sr);
    if (d_l < 1u) d_l = 1u;
    if (d_r < 1u) d_r = 1u;
    if (d_l >= AUDIO_DELAY_CAP) d_l = AUDIO_DELAY_CAP - 1u;
    if (d_r >= AUDIO_DELAY_CAP) d_r = AUDIO_DELAY_CAP - 1u;
    float fb = (float)clamp_d(0.25 + 0.45 * strength, 0.0, 0.72);
    float wet = (float)clamp_d(strength * 0.55, 0.0, 0.65);
    float dry = 1.0f - (float)strength * 0.2f;
    size_t pos = st->delay_pos;

    for (int s = 0; s < n; s++) {
        for (int ch = 0; ch < n_ch; ch++) {
            float *dbuf = st->delay_buf + (size_t)ch * (size_t)AUDIO_DELAY_CAP;
            size_t dlen = (ch & 1) ? d_r : d_l;
            size_t ridx = (pos + AUDIO_DELAY_CAP - dlen) & (AUDIO_DELAY_CAP - 1u);
            float delayed = dbuf[ridx];
            float lp = st->delay_lp[ch] * 0.55f + delayed * 0.45f;
            st->delay_lp[ch] = lp;
            float x = work[ch][s];
            dbuf[pos] = clamp_f(x + lp * fb, -1.5f, 1.5f);
            work[ch][s] = x * dry + delayed * wet;
        }
        pos = (pos + 1u) & (AUDIO_DELAY_CAP - 1u);
    }
    st->delay_pos = pos;
}

static void audio_pass_reverb(CorruTlsAudioState *st, double sr, double strength,
                              float work[][CORRU_AUDIO_CHUNK], int n_ch, int n) {
    if (!st->reverb_comb_buf) {
        st->reverb_comb_buf = calloc((size_t)AUDIO_MAX_CH * 4u * (size_t)AUDIO_REVERB_COMB_CAP, sizeof(float));
        if (!st->reverb_comb_buf) return;
    }
    if (!st->reverb_ap_buf) {
        st->reverb_ap_buf = calloc((size_t)AUDIO_MAX_CH * 2u * (size_t)AUDIO_REVERB_AP_CAP, sizeof(float));
        if (!st->reverb_ap_buf) return;
    }
    static const int base_comb[4] = {1116, 1188, 1277, 1356};
    static const int base_ap[2] = {556, 441};
    double scale = sr / 44100.0;
    float feedback = (float)clamp_d(0.70 + 0.24 * strength, 0.0, 0.94);
    float damp = 0.25f;
    float inv_damp = 1.0f - damp;
    float wet = (float)clamp_d(strength * 0.55, 0.0, 0.65);
    float dry = 1.0f - (float)strength * 0.30f;

    for (int ch = 0; ch < n_ch; ch++) {
        int spread = (ch & 1) ? 23 : 0;
        size_t comb_len[4];
        size_t ap_len[2];
        for (int k = 0; k < 4; k++) {
            size_t len = (size_t)((double)(base_comb[k] + spread) * scale);
            if (len < 16u) len = 16u;
            if (len > AUDIO_REVERB_COMB_CAP) len = AUDIO_REVERB_COMB_CAP;
            comb_len[k] = len;
        }
        for (int k = 0; k < 2; k++) {
            size_t len = (size_t)((double)(base_ap[k] + spread) * scale);
            if (len < 8u) len = 8u;
            if (len > AUDIO_REVERB_AP_CAP) len = AUDIO_REVERB_AP_CAP;
            ap_len[k] = len;
        }

        float *w = work[ch];
        for (int s = 0; s < n; s++) {
            float in_s = w[s];
            float acc = 0.0f;
            for (int k = 0; k < 4; k++) {
                float *cbuf = st->reverb_comb_buf +
                              ((size_t)ch * 4u + (size_t)k) * (size_t)AUDIO_REVERB_COMB_CAP;
                size_t p = st->reverb_comb_pos[ch][k] % comb_len[k];
                float y = cbuf[p];
                float lp = y * inv_damp + st->reverb_comb_lp[ch][k] * damp;
                st->reverb_comb_lp[ch][k] = lp;
                cbuf[p] = in_s * 0.25f + lp * feedback;
                st->reverb_comb_pos[ch][k] = (p + 1u) % comb_len[k];
                acc += y;
            }
            for (int k = 0; k < 2; k++) {
                float *abuf = st->reverb_ap_buf +
                              ((size_t)ch * 2u + (size_t)k) * (size_t)AUDIO_REVERB_AP_CAP;
                size_t p = st->reverb_ap_pos[ch][k] % ap_len[k];
                float bufout = abuf[p];
                float out_ap = -acc + bufout;
                abuf[p] = acc + bufout * 0.5f;
                st->reverb_ap_pos[ch][k] = (p + 1u) % ap_len[k];
                acc = out_ap;
            }
            w[s] = in_s * dry + acc * wet;
        }
    }
}

void corru_apply_audio_buffers(const CorruConfig *cfg,
                               uint8_t *const *out, int nb_samples,
                               enum AVSampleFormat fmt, int channels) {
    if (!cfg || !out || nb_samples <= 0 || channels <= 0) return;
    if (!audio_format_supported(fmt)) return;

    double intensity = cfg->intensity;
    AudioPrecomp p;
    memset(&p, 0, sizeof(p));

    int sr = atomic_load_explicit(&g_cur_audio_sample_rate, memory_order_relaxed);
    if (sr < 8000) sr = 48000;
    p.sample_rate = sr;

    /* Standard unity/bipolar controls: NOT scaled by intensity */
    p.volume = clamp_d(cfg->audio_volume, 0.0, 2.0);
    p.pan = clamp_d(cfg->audio_pan, -1.0, 1.0);
    p.bass = clamp_d(cfg->audio_bass, -1.0, 1.0);
    p.treble = clamp_d(cfg->audio_treble, -1.0, 1.0);
    int do_vol = fabs(p.volume - 1.0) > 1e-4;
    int do_pan = (fabs(p.pan) > 1e-4 && channels >= 2);
    int do_bass = fabs(p.bass) > 1e-4;
    int do_treble = fabs(p.treble) > 1e-4;

    if (intensity > 0.0) {
        p.drift_strength = fast_corru_eff(cfg->audio_drift, intensity);
        p.crush_strength = fast_corru_eff(cfg->audio_crush, intensity);
        p.stutter_strength = fast_corru_eff(cfg->audio_stutter, intensity);
        p.feedback_strength = fast_corru_eff(cfg->audio_feedback, intensity);
        p.fold_strength = fast_corru_eff(cfg->audio_fold, intensity);
        p.stereo_strength = fast_corru_eff(cfg->audio_stereo, intensity);
        p.pitch_strength = fast_corru_eff(cfg->audio_pitch, intensity);
        p.robot_strength = fast_corru_eff(cfg->audio_robot, intensity);
        p.reverse_strength = fast_corru_eff(cfg->audio_reverse, intensity);
        p.clip_strength = fast_corru_eff(cfg->audio_clip, intensity);

        p.reverb_strength = clamp_d(cfg->audio_reverb * intensity, 0.0, 1.0);
        p.delay_strength = clamp_d(cfg->audio_delay * intensity, 0.0, 1.0);
        p.lowpass_strength = clamp_d(cfg->audio_lowpass * intensity, 0.0, 1.0);
        p.highpass_strength = clamp_d(cfg->audio_highpass * intensity, 0.0, 1.0);
        p.comp_strength = clamp_d(cfg->audio_compressor * intensity, 0.0, 1.0);
        p.chorus_strength = clamp_d(cfg->audio_chorus * intensity, 0.0, 1.0);
        p.tremolo_strength = clamp_d(cfg->audio_tremolo * intensity, 0.0, 1.0);
    }

    if (!do_vol && !do_pan && !do_bass && !do_treble &&
        p.drift_strength <= 0.0 && p.crush_strength <= 0.0 &&
        p.stutter_strength <= 0.0 && p.feedback_strength <= 0.0 &&
        p.fold_strength <= 0.0 && p.stereo_strength <= 0.0 &&
        p.pitch_strength <= 0.0 && p.robot_strength <= 0.0 &&
        p.reverse_strength <= 0.0 && p.clip_strength <= 0.0 &&
        p.reverb_strength <= 0.0 && p.delay_strength <= 0.0 &&
        p.lowpass_strength <= 0.0 && p.highpass_strength <= 0.0 &&
        p.comp_strength <= 0.0 && p.chorus_strength <= 0.0 &&
        p.tremolo_strength <= 0.0) {
        return;
    }

    CorruTlsAudioState *st = get_tls_audio();
    if (!st) return;

    BiquadCoeffs lp_c = {0}, hp_c = {0}, bass_c = {0}, treble_c = {0};
    if (p.lowpass_strength > 0.0) {
        double fc = 20000.0 * pow(0.01, p.lowpass_strength);
        biquad_make_lowpass(&lp_c, (double)sr, fc, 0.70710678);
    }
    if (p.highpass_strength > 0.0) {
        double fc = 20.0 * pow(200.0, p.highpass_strength);
        biquad_make_highpass(&hp_c, (double)sr, fc, 0.70710678);
    }
    if (do_bass) {
        biquad_make_lowshelf(&bass_c, (double)sr, 150.0, p.bass * 12.0);
    }
    if (do_treble) {
        biquad_make_highshelf(&treble_c, (double)sr, 4000.0, p.treble * 12.0);
    }

    p.mod_depth = (float)clamp_d(p.drift_strength * 0.30, 0.0, 0.5);
    p.echo_mix = (float)clamp_d(p.drift_strength * 0.28, 0.0, 0.45);
    p.drift_crush_levels = (p.drift_strength > 0.35) ? (float)(256.0 / (1.0 + p.drift_strength * 4.0)) : 0.0f;
    p.inv_drift_crush = (p.drift_crush_levels > 1.0f) ? (1.0f / p.drift_crush_levels) : 0.0f;
    p.phase_step = (2.0 * M_PI * (37.0 + (double)(cfg->seed % 83))) / 48000.0;

    p.hold_n = (p.crush_strength > 0.0) ? (1 + (int)floor(p.crush_strength * 10.0)) : 1;
    double crush_bits = 12.0 - p.crush_strength * 8.0;
    p.crush_q_levels = (p.crush_strength > 0.0) ? (float)pow(2.0, crush_bits - 1.0) : 0.0f;
    p.inv_crush_q_levels = (p.crush_q_levels > 1.0f) ? (1.0f / p.crush_q_levels) : 0.0f;

    p.fb_delay = 56u + (size_t)((cfg->seed % 19u) * 11u);
    p.fb_gain = (float)clamp_d(p.feedback_strength * 0.94, 0.0, 0.94);
    p.fb_wet = (float)clamp_d(p.feedback_strength * 0.90, 0.0, 0.90);
    p.fb_dry_w = 1.0f - p.fb_wet * 0.45f;

    p.pitch_lfo_step = (2.0 * M_PI * (2.4 + (double)(cfg->seed % 7) * 0.45)) / 48000.0;
    p.stereo_step = (2.0 * M_PI * (1.7 + (double)(cfg->seed % 5) * 0.35)) / 48000.0;
    p.robot_step = (2.0 * M_PI * (85.0 + (double)(cfg->seed % 89))) / 48000.0;
    p.robot_rmix = (float)clamp_d(p.robot_strength * 0.90, 0.0, 0.95);

    p.fold_fs = (float)p.fold_strength;
    p.fold_drive = 1.0f + p.fold_fs * 5.0f;
    p.fold_bias = p.fold_fs * 0.14f;
    p.fold_gain_pi2 = (1.0f + p.fold_fs * 3.5f) * (float)(M_PI * 0.5);
    p.fold_xor_mask = (uint16_t)((int)(p.fold_strength * 48.0)) & 0x00FFu;

    p.rev_mix = (float)clamp_d(p.reverse_strength * 1.15, 0.0, 1.0);
    p.rev_pp_w = (float)(p.reverse_strength * 0.38);

    float cs = (float)clamp_d(p.clip_strength, 0.0, 1.0);
    p.clip_drive = 1.0f + cs * 10.0f;
    p.clip_bias = cs * 0.22f;
    p.clip_neg_lim = -0.82f + cs * 0.35f;
    p.clip_bias_tanh_half = fast_tanhf(p.clip_bias) * 0.5f;
    p.clip_dry_w = 1.0f - cs * 0.25f;
    p.clip_sub_w = cs * 0.38f;

    p.stereo_bleed = (float)(p.stereo_strength * 0.55);

    int n_ch = (channels < (int)AUDIO_MAX_CH) ? channels : (int)AUDIO_MAX_CH;
    int need_ch0_save = (p.drift_strength > 0.0) &&
                        (p.pitch_strength > 0.0 ||
                         p.stutter_strength > 0.0 || p.reverse_strength > 0.0 ||
                         p.robot_strength > 0.0);

    float work[AUDIO_MAX_CH][CORRU_AUDIO_CHUNK];
    float ch0_orig[CORRU_AUDIO_CHUNK];

    for (int off = 0; off < nb_samples; off += CORRU_AUDIO_CHUNK) {
        int n = (nb_samples - off < CORRU_AUDIO_CHUNK) ? (nb_samples - off) : CORRU_AUDIO_CHUNK;
        audio_unpack_chunk(out, off, n, fmt, channels, n_ch, work);

        const float *ch0_for_drift = work[0];
        if (need_ch0_save) {
            memcpy(ch0_orig, work[0], (size_t)n * sizeof(float));
            ch0_for_drift = ch0_orig;
        }

        if (p.pitch_strength > 0.0)    audio_pass_pitch(st, &p, work, n_ch, n);
        if (p.stutter_strength > 0.0)  audio_pass_stutter(st, &p, work, n_ch, n);
        if (p.reverse_strength > 0.0)  audio_pass_reverse(st, &p, work, n_ch, channels, n);
        if (p.robot_strength > 0.0)    audio_pass_robot(st, &p, work, n_ch, n);
        if (p.drift_strength > 0.0)    audio_pass_drift(st, &p, work, ch0_for_drift, n_ch, n);
        if (p.feedback_strength > 0.0) audio_pass_feedback(st, &p, work, n_ch, n);
        if (p.fold_strength > 0.0)     audio_pass_fold(&p, work, n_ch, n);
        if (p.clip_strength > 0.0)     audio_pass_clip(st, &p, work, n_ch, n);
        if (p.crush_strength > 0.0)    audio_pass_crush(st, &p, work, n_ch, n);
        if (p.stereo_strength > 0.0 && n_ch >= 2) audio_pass_stereo(st, &p, work, n_ch, n);

        /* Standard audio effects chain */
        if (p.highpass_strength > 0.0) audio_pass_biquad(st->hp_state, &hp_c, work, n_ch, n);
        if (p.lowpass_strength > 0.0)  audio_pass_biquad(st->lp_state, &lp_c, work, n_ch, n);
        if (do_bass)                   audio_pass_biquad(st->bass_state, &bass_c, work, n_ch, n);
        if (do_treble)                 audio_pass_biquad(st->treble_state, &treble_c, work, n_ch, n);
        if (p.comp_strength > 0.0)     audio_pass_compressor(st, (double)sr, p.comp_strength, work, n_ch, n);
        if (p.chorus_strength > 0.0)   audio_pass_chorus(st, (double)sr, p.chorus_strength, work, n_ch, n);
        if (p.tremolo_strength > 0.0)  audio_pass_tremolo(st, (double)sr, p.tremolo_strength, work, n_ch, n);
        if (p.delay_strength > 0.0)    audio_pass_delay(st, (double)sr, p.delay_strength, work, n_ch, n);
        if (p.reverb_strength > 0.0)   audio_pass_reverb(st, (double)sr, p.reverb_strength, work, n_ch, n);

        if (do_pan && n_ch >= 2) {
            float g_l = (p.pan > 0.0) ? (float)(1.0 - p.pan) : 1.0f;
            float g_r = (p.pan < 0.0) ? (float)(1.0 + p.pan) : 1.0f;
            for (int c = 0; c + 1 < n_ch; c += 2) {
                for (int s = 0; s < n; s++) {
                    work[c][s] *= g_l;
                    work[c + 1][s] *= g_r;
                }
            }
        }
        if (do_vol) {
            float vol_g = (float)p.volume;
            for (int c = 0; c < n_ch; c++) {
                for (int s = 0; s < n; s++) {
                    work[c][s] *= vol_g;
                }
            }
        }

        audio_pack_chunk(out, off, n, fmt, channels, n_ch, work);
    }

    if (st->audio_phase > 2.0 * M_PI * 1000.0) {
        st->audio_phase = fmod(st->audio_phase, 2.0 * M_PI);
    }
    if (st->pitch_lfo > 2.0 * M_PI * 1000.0) {
        st->pitch_lfo = fmod(st->pitch_lfo, 2.0 * M_PI);
    }
    if (st->stereo_phase > 2.0 * M_PI * 1000.0) {
        st->stereo_phase = fmod(st->stereo_phase, 2.0 * M_PI);
    }
    if (st->robot_phase > 2.0 * M_PI * 1000.0) {
        st->robot_phase = fmod(st->robot_phase, 2.0 * M_PI);
    }
}
