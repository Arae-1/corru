#include "corru_internal.h"

#include <stdlib.h>
#include <string.h>

/* Precomputed Q15 sine table for scanline tear */
static int16_t g_sin_q15[1024];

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
static float g_pitch_noise = 0.0f;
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

void corru_dsp_init(uint64_t seed) {
    for (int i = 0; i < 1024; i++) {
        double s = sin((2.0 * M_PI * (double)i) / 1024.0);
        g_sin_q15[i] = (int16_t)lrint(s * 32767.0);
    }
    corru_dsp_set_audio_rng(seed);
    for (size_t i = 0; i < AUDIO_MAX_CH; i++) {
        g_clip_sub_sign[i] = 1.0f;
    }
}

void corru_dsp_set_audio_rng(uint64_t seed) {
    g_audio_rng = seed ^ 0x9e3779b97f4a7c15ULL;
    if (g_audio_rng == 0) g_audio_rng = 0x434f525255ULL;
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
    if (!cfg || cfg->intensity <= 0.0) return 0;
    return cfg->chroma_shift > 0.0 || cfg->luma_quant > 0.0 ||
           cfg->slice_jitter > 0.0 || cfg->temporal_echo > 0.0 ||
           cfg->bitplane_rot > 0.0 || cfg->block_scramble > 0.0 ||
           cfg->scanline_tear > 0.0 || cfg->chroma_swap > 0.0 ||
           cfg->feedback_trail > 0.0 || cfg->edge_ring > 0.0 ||
           cfg->pixel_melt > 0.0 || cfg->interlace_hell > 0.0 ||
           cfg->mem_poison > 0.0;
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
    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        for (int x = 0; x < w; x++) {
            int val = row[x];
            int q = (val & mask) + half_step;
            int n = (int)rng_bound_u32(rng, dither_span) - dither_amp;
            q += n;
            int blended = (inv_q16 * val + mix_q16 * q + 32768) >> 16;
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
    static const uint8_t rot_masks[4] = {0x15u, 0x2Au, 0x0Fu, 0x33u};
    uint8_t keep_mask = (strength > 0.7) ? 0xF3u : 0xFFu;
    int band_rem = 6 + (int)rng_bound_u32(rng, 18u);
    int band_mode = 0;
    uint8_t band_mask = 0;

    uint32_t band_thresh = (uint32_t)clamp_d(strength * 0.65 * 4294967296.0, 0.0, 4294967295.0);
    uint32_t pix_thresh = (uint32_t)clamp_d(strength * 0.18 * 4294967296.0, 0.0, 4294967295.0);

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
            if (pix_thresh > 0) {
                uint64_t rp = xorshift64(rng);
                if ((uint32_t)(rp >> 32) < pix_thresh) {
                    uint32_t bit = (uint32_t)(((uint64_t)(uint32_t)rp * 7u) >> 32);
                    v ^= (uint8_t)(1u << bit);
                }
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

    int max_shift = w / 3;
    if (max_shift > 256) max_shift = 256;
    if (max_shift < 2) return;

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

    for (int y = 0; y < h; y++) {
        uint8_t *ur = u_plane + (size_t)y * (size_t)u_stride;
        uint8_t *vr = v_plane + (size_t)y * (size_t)v_stride;
        const uint8_t *yr = NULL;
        if (luma_bleed > 0.0) {
            int sy = (y * yh) / h;
            if (sy >= yh) sy = yh - 1;
            yr = y_plane + (size_t)sy * (size_t)y_stride;
        }
        uint32_t sx_q16 = 0;
        for (int x = 0; x + (step - 1) < w; x += step) {
            int32_t u = (int32_t)ur[x] - 128;
            int32_t v = (int32_t)vr[x] - 128;

            int32_t u_out = u * m00 + v * m01;
            int32_t v_out = u * m10 + v * m11;

            if (yr) {
                int sx = (int)(sx_q16 >> 16);
                if (sx >= yw) sx = yw - 1;
                sx_q16 += sx_step;
                int32_t ln = (int32_t)yr[sx] - 128;
                u_out += ln * lb_u_q16;
                v_out += ln * lb_v_q16;
            }

            ur[x] = clamp_u8(128 + ((u_out + 32768) >> 16));
            vr[x] = clamp_u8(128 + ((v_out + 32768) >> 16));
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
            memcpy(g_trail_buf + (size_t)y * (size_t)w,
                   plane + (size_t)y * (size_t)stride, (size_t)w);
        }
        g_trail_valid_len = needed;
    }
    pthread_mutex_unlock(&g_trail_mutex);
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
        for (int x = 0; x < w; x++) {
            int sx = x + x_shift;
            if (sx < 0) sx = 0;
            if (sx >= w) sx = w - 1;
            uint8_t p = prev[sx];
            if ((int)p > thresh && p > cur[x]) {
                uint32_t a = alpha_q16_lut[p];
                uint32_t v = ((65536u - a) * cur[x] + a * p + 32768u) >> 16;
                cur[x] = (uint8_t)v;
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
    int32_t comb_q16 = (int32_t)lrint(clamp_d(strength, 0.0, 1.0) * 65536.0);
    int32_t inv_comb_q16 = 65536 - comb_q16;
    int target_parity = (int)(frame_id & 1u);

    for (int y = 0; y < h; y++) {
        uint8_t *row = plane + (size_t)y * (size_t)stride;
        uint8_t *prow = g_interlace_buf + (size_t)y * (size_t)w;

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
    g_interlace_valid_len = needed;
    pthread_mutex_unlock(&g_interlace_mutex);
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

void corru_apply_video_planes(const CorruConfig *cfg,
                              uint8_t *const planes[], const int strides[],
                              int width, int height, int pix_fmt,
                              uint64_t frame_id) {
    if (!cfg || !planes || !strides || height <= 0) return;
    if (!is_supported_8bit_pixfmt(pix_fmt)) return;

    double intensity = cfg->intensity;
    if (intensity <= 0.0) return;

    uint64_t rng = cfg->seed ^ (frame_id * 0x9e3779b97f4a7c15ULL);
    if (rng == 0) rng = 0x123456789abcdef0ULL;

    double e_slice = fast_corru_eff(cfg->slice_jitter, intensity);
    double e_tear = fast_corru_eff(cfg->scanline_tear, intensity);
    double e_blk = fast_corru_eff(cfg->block_scramble, intensity);
    double e_luma = fast_corru_eff(cfg->luma_quant, intensity);
    double e_bprot = fast_corru_eff(cfg->bitplane_rot, intensity);
    double e_echo = fast_corru_eff(cfg->temporal_echo, intensity);
    double e_trail = fast_corru_eff(cfg->feedback_trail, intensity);
    double e_edge = fast_corru_eff(cfg->edge_ring, intensity);
    double e_melt = fast_corru_eff(cfg->pixel_melt, intensity);
    double e_ihell = fast_corru_eff(cfg->interlace_hell, intensity);
    double e_cswap = fast_corru_eff(cfg->chroma_swap, intensity);
    double e_cshift = fast_corru_eff(cfg->chroma_shift, intensity);
    double e_mem = fast_corru_eff(cfg->mem_poison, intensity);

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
}

/* -------------------------------------------------------------------------- */
/* Audio Effects                                                              */
/* -------------------------------------------------------------------------- */

int audio_hooks_enabled(const CorruConfig *cfg) {
    if (!cfg || cfg->intensity <= 0.0) return 0;
    return cfg->audio_drift > 0.0 || cfg->audio_crush > 0.0 ||
           cfg->audio_stutter > 0.0 || cfg->audio_feedback > 0.0 ||
           cfg->audio_fold > 0.0 || cfg->audio_stereo > 0.0 ||
           cfg->audio_pitch > 0.0 || cfg->audio_robot > 0.0 ||
           cfg->audio_reverse > 0.0 || cfg->audio_clip > 0.0;
}

static int audio_format_supported(enum AVSampleFormat fmt) {
    return fmt == AV_SAMPLE_FMT_FLTP || fmt == AV_SAMPLE_FMT_FLT ||
           fmt == AV_SAMPLE_FMT_S16P || fmt == AV_SAMPLE_FMT_S16 ||
           fmt == AV_SAMPLE_FMT_S32P || fmt == AV_SAMPLE_FMT_S32;
}

static inline float audio_step_pitch(int c, float x, double lag) {
    if (c >= (int)AUDIO_MAX_CH) return x;
    g_pitch_buf[c][g_pitch_write] = x;
    double read_pos = (double)g_pitch_write - lag;
    if (read_pos < 0.0) read_pos += (double)AUDIO_RING_CAP;
    size_t idx0 = ((size_t)read_pos) & (AUDIO_RING_CAP - 1u);
    size_t idx1 = (idx0 + 1u) & (AUDIO_RING_CAP - 1u);
    float frac = (float)(read_pos - (double)(size_t)read_pos);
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
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - (size_t)glen) & (AUDIO_STUTTER_CAP - 1u);
        } else if (pick < 80) {
            g_stutter_mode = 2;
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - 1u) & (AUDIO_STUTTER_CAP - 1u);
        } else {
            size_t jump = 256u + (size_t)((r2 >> 32) % 3072u);
            g_stutter_mode = 3;
            g_stutter_origin = (g_stutter_write + AUDIO_STUTTER_CAP - jump) & (AUDIO_STUTTER_CAP - 1u);
        }
    } else {
        g_stutter_mode = 0;
        g_stutter_cooldown = 256 + (int)((r >> 16) & 511u);
    }
}

static inline float audio_step_stutter(int c, float y) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    g_stutter_buf[c][g_stutter_write] = y;
    if (g_stutter_rem <= 0 || g_stutter_mode == 0) return y;

    size_t idx;
    if (g_stutter_mode == 2) {
        idx = (g_stutter_origin + AUDIO_STUTTER_CAP - (size_t)g_stutter_grain_pos) & (AUDIO_STUTTER_CAP - 1u);
    } else {
        idx = (g_stutter_origin + (size_t)g_stutter_grain_pos) & (AUDIO_STUTTER_CAP - 1u);
    }
    return g_stutter_buf[c][idx];
}

static inline float audio_step_feedback(int c, float y, size_t tap1, size_t tap2,
                                        float fb_gain, float wet_mix, float dry_w) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    float delayed = g_fb_buf[c][tap1] * 0.72f + g_fb_buf[c][tap2] * 0.28f;
    float fb_in = y + delayed * fb_gain;
    g_fb_buf[c][g_fb_pos] = fast_tanhf(fb_in);
    return y * dry_w + delayed * wet_mix;
}

static inline float audio_apply_fold(float y, float fs, float drive, float bias,
                                     float fold_gain_pi2, uint16_t xor_mask) {
    float driven = y * drive + bias;
    float asym = (driven >= 0.0f) ? fast_tanhf(driven) : fast_tanhf(driven * 1.25f) * 0.85f;
    float folded = fast_sinf(asym * fold_gain_pi2);

    int16_t q = (int16_t)lrintf(clamp_f(folded, -1.0f, 1.0f) * 32767.0f);
    int16_t q_xor = (int16_t)(((uint16_t)q) ^ xor_mask);
    float fx = (float)q_xor * (1.0f / 32768.0f);
    return y * (1.0f - fs) + fx * fs;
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
        g_rev_origin = (g_rev_write + AUDIO_REV_CAP - 1u) & (AUDIO_REV_CAP - 1u);
        g_rev_cooldown = 256 + (int)((1.0 - rev_strength) * 2048.0);
    }
}

static inline float audio_step_reverse(int c, float y, int channels,
                                       float rev_mix, float rev_pp_w) {
    if (c >= (int)AUDIO_MAX_CH) return y;
    g_rev_buf[c][g_rev_write] = y;
    float out_v = y;

    if (g_rev_rem > 0 && g_rev_len > 0) {
        size_t rev_idx = (g_rev_origin + AUDIO_REV_CAP - (size_t)g_rev_pos) & (AUDIO_REV_CAP - 1u);
        float rev_s = g_rev_buf[c][rev_idx];
        out_v = y * (1.0f - rev_mix) + rev_s * rev_mix;
    }

    if (channels >= 2) {
        int other = (c ^ 1) % channels;
        size_t pp_delay = (c & 1) ? 5120u : 3072u;
        size_t pp_idx = (g_rev_write + AUDIO_REV_CAP - pp_delay) & (AUDIO_REV_CAP - 1u);
        out_v += g_rev_buf[other][pp_idx] * rev_pp_w;
    }
    return clamp_f(out_v, -1.0f, 1.0f);
}

static inline float audio_apply_clip(int c, float y, float drive, float bias,
                                     float neg_lim, float bias_tanh_half,
                                     float dry_w, float sub_w) {
    float d = y * drive + bias;
    float clipped = (d >= 0.0f) ? fast_tanhf(d) : ((d < neg_lim) ? neg_lim : d);
    clipped -= bias_tanh_half;

    if (c < (int)AUDIO_MAX_CH) {
        int is_pos = (y >= 0.0f);
        if (is_pos && !g_clip_prev_pos[c]) {
            g_clip_sub_sign[c] = -g_clip_sub_sign[c];
        }
        g_clip_prev_pos[c] = is_pos;
        float sub = fabsf(y) * g_clip_sub_sign[c];
        clipped = clipped * dry_w + sub * sub_w;
    }
    return clamp_f(clipped, -1.0f, 1.0f);
}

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
} AudioPrecomp;

static inline void audio_step_sample_state(const AudioPrecomp *p,
                                           float *out_robot_mod,
                                           float *out_lfo,
                                           float *out_delayed,
                                           int *out_hold_update) {
    if (p->pitch_strength > 0.0) {
        if (g_pitch_noise_cnt <= 0) {
            uint64_t rn = xorshift64(&g_audio_rng);
            float target_n = ((float)(rn & 0xFFFFu) * (1.0f / 32768.0f)) - 1.0f;
            g_pitch_noise = g_pitch_noise * 0.65f + target_n * 0.35f;
            g_pitch_noise_cnt = 128;
        } else {
            g_pitch_noise_cnt--;
        }
        double mod = 0.7 * (double)fast_sinf((float)g_pitch_lfo) + 0.3 * (double)g_pitch_noise;
        g_pitch_lfo += p->pitch_lfo_step;
        double rate_delta = p->pitch_strength * 0.18 * mod;
        g_pitch_lag = g_pitch_lag - rate_delta + (256.0 - g_pitch_lag) * 0.002;
        g_pitch_lag = clamp_d(g_pitch_lag, 1.0, (double)(AUDIO_RING_CAP - 4u));
    }

    if (p->stutter_strength > 0.0) {
        audio_update_stutter_state(p->stutter_strength);
    }
    if (p->reverse_strength > 0.0) {
        audio_update_reverse_state(p->reverse_strength);
    }

    float robot_mod = 1.0f;
    if (p->robot_strength > 0.0) {
        float car = fast_sinf((float)g_robot_phase);
        float gate = (fast_sinf((float)(g_robot_phase * 0.25)) >= 0.0f)
                         ? 1.0f
                         : (1.0f - 0.85f * (float)p->robot_strength);
        robot_mod = car * gate;
        g_robot_phase += p->robot_step;
    }

    float lfo = 0.0f;
    float delayed = 0.0f;
    if (p->drift_strength > 0.0) {
        lfo = fast_sinf((float)g_audio_phase);
        g_audio_phase += p->phase_step;
        size_t tap = (g_audio_ring_pos + AUDIO_RING_CAP - 1024u) & (AUDIO_RING_CAP - 1u);
        delayed = g_audio_ring[tap];
    }

    *out_robot_mod = robot_mod;
    *out_lfo = lfo;
    *out_delayed = delayed;
    *out_hold_update = (p->hold_n <= 1) || (g_audio_hold_pos == 0);
}

static inline float audio_process_channel(const AudioPrecomp *p, int c, int channels,
                                          float x, float robot_mod, float lfo,
                                          float delayed, int hold_update,
                                          size_t fb_tap1, size_t fb_tap2) {
    float y = x;

    if (p->pitch_strength > 0.0) {
        y = audio_step_pitch(c, y, g_pitch_lag);
    }
    if (p->stutter_strength > 0.0) {
        y = audio_step_stutter(c, y);
    }
    if (p->reverse_strength > 0.0) {
        y = audio_step_reverse(c, y, channels, p->rev_mix, p->rev_pp_w);
    }
    if (p->robot_strength > 0.0) {
        y = y * (1.0f - p->robot_rmix) + (y * robot_mod) * p->robot_rmix;
    }
    if (p->drift_strength > 0.0) {
        if (c == 0) {
            g_audio_ring[g_audio_ring_pos] = x;
        }
        y = y * (1.0f - p->mod_depth + p->mod_depth * lfo) + p->echo_mix * delayed;
        if (p->drift_crush_levels > 1.0f) {
            y = roundf(y * p->drift_crush_levels) * p->inv_drift_crush;
        }
    }
    if (p->feedback_strength > 0.0) {
        y = audio_step_feedback(c, y, fb_tap1, fb_tap2, p->fb_gain, p->fb_wet, p->fb_dry_w);
    }
    if (p->fold_strength > 0.0) {
        y = audio_apply_fold(y, p->fold_fs, p->fold_drive, p->fold_bias,
                             p->fold_gain_pi2, p->fold_xor_mask);
    }
    if (p->clip_strength > 0.0) {
        y = audio_apply_clip(c, y, p->clip_drive, p->clip_bias, p->clip_neg_lim,
                             p->clip_bias_tanh_half, p->clip_dry_w, p->clip_sub_w);
    }
    if (p->crush_strength > 0.0) {
        if (c < (int)AUDIO_MAX_CH) {
            if (hold_update) {
                g_audio_hold[c] = y;
            } else if (p->hold_n > 1) {
                y = g_audio_hold[c];
            }
        }
        if (p->crush_q_levels > 1.0f) {
            y = roundf(y * p->crush_q_levels) * p->inv_crush_q_levels;
        }
    }
    return y;
}

static inline void audio_advance_sample_state(const AudioPrecomp *p,
                                              float *ch_buf, int channels) {
    if (p->stereo_strength > 0.0 && channels >= 2) {
        int n_ch = (channels < (int)AUDIO_MAX_CH) ? channels : (int)AUDIO_MAX_CH;
        for (int c = 0; c < n_ch; c++) {
            g_stereo_buf[c][g_stereo_pos] = ch_buf[c];
        }
        float lfo_s = 0.5f + 0.5f * fast_sinf((float)g_stereo_phase);
        size_t skew = (size_t)(lfo_s * (float)p->stereo_strength * 180.0f);
        if (skew >= AUDIO_STEREO_CAP) skew = AUDIO_STEREO_CAP - 1u;
        size_t tap = (g_stereo_pos + AUDIO_STEREO_CAP - skew) & (AUDIO_STEREO_CAP - 1u);
        float phase_wobble = 1.0f - (float)p->stereo_strength * (1.0f - fast_cosf((float)(g_stereo_phase * 0.37)));
        float inv = (p->stereo_strength > 0.35 &&
                     fast_sinf((float)(g_stereo_phase * 0.23)) > (float)(1.0 - (p->stereo_strength - 0.35) * 1.4))
                        ? -1.0f
                        : 1.0f;
        float bleed = p->stereo_bleed;

        for (int c = 0; c + 1 < n_ch; c += 2) {
            float l_in = ch_buf[c];
            float r_in = g_stereo_buf[c + 1][tap] * phase_wobble * inv;
            ch_buf[c] = l_in * (1.0f - bleed) + r_in * bleed;
            ch_buf[c + 1] = r_in * (1.0f - bleed) + l_in * bleed;
        }
        g_stereo_pos = (g_stereo_pos + 1u) & (AUDIO_STEREO_CAP - 1u);
        g_stereo_phase += p->stereo_step;
    }

    if (p->pitch_strength > 0.0) {
        g_pitch_write = (g_pitch_write + 1u) & (AUDIO_RING_CAP - 1u);
    }
    if (p->stutter_strength > 0.0) {
        g_stutter_write = (g_stutter_write + 1u) & (AUDIO_STUTTER_CAP - 1u);
    }
    if (p->reverse_strength > 0.0) {
        g_rev_write = (g_rev_write + 1u) & (AUDIO_REV_CAP - 1u);
    }
    if (p->drift_strength > 0.0) {
        g_audio_ring_pos = (g_audio_ring_pos + 1u) & (AUDIO_RING_CAP - 1u);
    }
    if (p->feedback_strength > 0.0) {
        g_fb_pos = (g_fb_pos + 1u) & (AUDIO_FB_CAP - 1u);
    }
    if (p->hold_n > 1) {
        g_audio_hold_pos = (g_audio_hold_pos + 1) % p->hold_n;
    }
}

#define CORRU_RUN_AUDIO_FMT(READ_EXPR, WRITE_STMT) \
    do { \
        for (int s = 0; s < nb_samples; s++) { \
            float robot_mod, lfo, delayed; \
            int hold_update; \
            audio_step_sample_state(&p, &robot_mod, &lfo, &delayed, &hold_update); \
            size_t fb_tap1 = (g_fb_pos + AUDIO_FB_CAP - p.fb_delay) & (AUDIO_FB_CAP - 1u); \
            size_t fb_tap2 = (g_fb_pos + AUDIO_FB_CAP - ((p.fb_delay * 3u) / 2u)) & (AUDIO_FB_CAP - 1u); \
            float ch_buf[AUDIO_MAX_CH]; \
            for (int c = 0; c < channels; c++) { \
                float x = (READ_EXPR); \
                float y = audio_process_channel(&p, c, channels, x, robot_mod, lfo, \
                                                delayed, hold_update, fb_tap1, fb_tap2); \
                if (c < (int)AUDIO_MAX_CH) { \
                    ch_buf[c] = y; \
                } else { \
                    float clamped = clamp_f(y, -1.0f, 1.0f); \
                    WRITE_STMT; \
                } \
            } \
            audio_advance_sample_state(&p, ch_buf, channels); \
            int n_write = (channels < (int)AUDIO_MAX_CH) ? channels : (int)AUDIO_MAX_CH; \
            for (int c = 0; c < n_write; c++) { \
                float clamped = clamp_f(ch_buf[c], -1.0f, 1.0f); \
                WRITE_STMT; \
            } \
        } \
    } while (0)

void corru_apply_audio_buffers(const CorruConfig *cfg,
                               uint8_t *const *out, int nb_samples,
                               enum AVSampleFormat fmt, int channels) {
    if (!cfg || !out || nb_samples <= 0 || channels <= 0) return;
    if (!audio_format_supported(fmt)) return;

    double intensity = cfg->intensity;
    if (intensity <= 0.0) return;

    AudioPrecomp p;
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

    if (p.drift_strength <= 0.0 && p.crush_strength <= 0.0 &&
        p.stutter_strength <= 0.0 && p.feedback_strength <= 0.0 &&
        p.fold_strength <= 0.0 && p.stereo_strength <= 0.0 &&
        p.pitch_strength <= 0.0 && p.robot_strength <= 0.0 &&
        p.reverse_strength <= 0.0 && p.clip_strength <= 0.0) {
        return;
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

    pthread_mutex_lock(&g_audio_mutex);

    switch (fmt) {
    case AV_SAMPLE_FMT_FLTP:
        CORRU_RUN_AUDIO_FMT(
            out[c] ? ((const float *)out[c])[s] : 0.0f,
            if (out[c]) ((float *)out[c])[s] = clamped
        );
        break;
    case AV_SAMPLE_FMT_FLT:
        CORRU_RUN_AUDIO_FMT(
            out[0] ? ((const float *)out[0])[s * channels + c] : 0.0f,
            if (out[0]) ((float *)out[0])[s * channels + c] = clamped
        );
        break;
    case AV_SAMPLE_FMT_S16P:
        CORRU_RUN_AUDIO_FMT(
            out[c] ? (float)((const int16_t *)out[c])[s] * (1.0f / 32768.0f) : 0.0f,
            if (out[c]) ((int16_t *)out[c])[s] = (int16_t)lrintf(clamped * 32767.0f)
        );
        break;
    case AV_SAMPLE_FMT_S16:
        CORRU_RUN_AUDIO_FMT(
            out[0] ? (float)((const int16_t *)out[0])[s * channels + c] * (1.0f / 32768.0f) : 0.0f,
            if (out[0]) ((int16_t *)out[0])[s * channels + c] = (int16_t)lrintf(clamped * 32767.0f)
        );
        break;
    case AV_SAMPLE_FMT_S32P:
        CORRU_RUN_AUDIO_FMT(
            out[c] ? (float)((double)((const int32_t *)out[c])[s] * (1.0 / 2147483648.0)) : 0.0f,
            if (out[c]) ((int32_t *)out[c])[s] = (int32_t)llrint((double)clamped * 2147483647.0)
        );
        break;
    case AV_SAMPLE_FMT_S32:
        CORRU_RUN_AUDIO_FMT(
            out[0] ? (float)((double)((const int32_t *)out[0])[s * channels + c] * (1.0 / 2147483648.0)) : 0.0f,
            if (out[0]) ((int32_t *)out[0])[s * channels + c] = (int32_t)llrint((double)clamped * 2147483647.0)
        );
        break;
    default:
        break;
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
