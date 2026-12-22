#include "corru_internal.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

CorruConfig g_cfg = {
    .seed = 0x434f525255ULL,
#define CORRU_INIT_DEFAULT(name, env_name, def_val, lo, hi) .name = def_val,
    CORRU_DOUBLE_FIELDS(CORRU_INIT_DEFAULT)
#undef CORRU_INIT_DEFAULT
    .verbose = 0,
};

static const CorruFieldMeta g_corru_fields[] = {
#define CORRU_META_ENTRY(name, env_name, def_val, lo, hi) \
    {#name, env_name, offsetof(CorruConfig, name), def_val, lo, hi},
    CORRU_DOUBLE_FIELDS(CORRU_META_ENTRY)
#undef CORRU_META_ENTRY
};

static CorruSegment g_segments[CORRU_MAX_SEGMENTS];
static int g_num_segments = 0;

MoshCut g_mosh_cuts[CORRU_MAX_MOSH_CUTS];
int g_num_mosh_cuts = 0;

_Atomic double g_cur_video_sec = 0.0;
_Atomic double g_cur_audio_sec = 0.0;
_Atomic int g_cur_audio_sample_rate = 48000;
static atomic_uint_fast64_t g_audio_samples_total = 0;
static atomic_uint_fast64_t g_video_frames_fallback = 0;
atomic_int g_video_pts_seen = 0;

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

static const CorruFieldMeta *corru_find_field(const char *key) {
    if (!key) return NULL;
    size_t n = sizeof(g_corru_fields) / sizeof(g_corru_fields[0]);
    for (size_t i = 0; i < n; i++) {
        if (strcmp(key, g_corru_fields[i].name) == 0) {
            return &g_corru_fields[i];
        }
    }
    return NULL;
}

static inline void corru_reset_cfg_defaults(CorruConfig *cfg) {
    size_t n = sizeof(g_corru_fields) / sizeof(g_corru_fields[0]);
    for (size_t i = 0; i < n; i++) {
        const CorruFieldMeta *f = &g_corru_fields[i];
        *(double *)((char *)cfg + f->offset) = f->def_val;
    }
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
        seg->inv_dur = 1.0 / (end_s - start_s);
        corru_reset_cfg_defaults(&seg->cfg);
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

                if (strcmp(kv, "intensity") == 0) {
                    seg->has_intensity = 1;
                }

                v_start = clamp_d(v_start, f->lo, f->hi);
                v_end = clamp_d(v_end, f->lo, f->hi);
                double *base_ptr = (double *)((char *)&seg->cfg + f->offset);
                *base_ptr = v_start;

                if (v_start != v_end && seg->num_overrides < CORRU_MAX_SEG_FIELDS) {
                    CorruSegField *ov = &seg->overrides[seg->num_overrides++];
                    ov->offset = f->offset;
                    ov->val_start = v_start;
                    ov->val_end = v_end;
                    seg->has_ramp = 1;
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

void corru_init_config(void) {
    g_cfg.seed = env_u64("CORRU_SEED", 0x434f525255ULL);
    size_t n = sizeof(g_corru_fields) / sizeof(g_corru_fields[0]);
    for (size_t i = 0; i < n; i++) {
        const CorruFieldMeta *f = &g_corru_fields[i];
        double *ptr = (double *)((char *)&g_cfg + f->offset);
        *ptr = env_double(f->env_name, f->def_val, f->lo, f->hi);
    }
    g_cfg.verbose = (int)env_u64("CORRU_VERBOSE", 0);
    corru_parse_segments(getenv("CORRU_SEGMENTS"));
    corru_parse_mosh_cuts(getenv("CORRU_MOSH_CUTS"));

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
                g_cfg.audio_reverse, g_cfg.audio_clip,
                g_cfg.demux_rot, g_cfg.decode_skip);
    }
}

static inline const CorruConfig *eval_segment(const CorruSegment *seg,
                                                double t_sec,
                                                CorruConfig *tls_cfg) {
    if (seg->is_none || !seg->has_ramp || seg->num_overrides == 0) {
        return &seg->cfg;
    }
    *tls_cfg = seg->cfg;
    double u = clamp_d((t_sec - seg->start_sec) * seg->inv_dur, 0.0, 1.0);
    if (seg->ease_mode == 1) {
        u = u * u;
    } else if (seg->ease_mode == 2) {
        u = 1.0 - (1.0 - u) * (1.0 - u);
    } else if (seg->ease_mode == 3) {
        u = (u >= 0.9999) ? 1.0 : 0.0;
    }
    for (int j = 0; j < seg->num_overrides; j++) {
        const CorruSegField *ov = &seg->overrides[j];
        double *ptr = (double *)((char *)tls_cfg + ov->offset);
        *ptr = ov->val_start + (ov->val_end - ov->val_start) * u;
    }
    return tls_cfg;
}

static void apply_segment_to_out(const CorruSegment *seg, double t_eval,
                                 CorruConfig *out, int *any_explicit_intensity,
                                 int *any_implicit_active,
                                 double *max_explicit_intensity,
                                 size_t n_fields) {
    CorruConfig seg_tmp;
    const CorruConfig *sc = eval_segment(seg, t_eval, &seg_tmp);
    if (sc->seed != g_cfg.seed) {
        out->seed = sc->seed;
    }
    if (sc->mosh_cut >= 0.0) {
        out->mosh_cut = (out->mosh_cut < 0.0) ? sc->mosh_cut : fmax(out->mosh_cut, sc->mosh_cut);
    }
    int seg_has_active = 0;
    for (size_t f = 0; f < n_fields; f++) {
        size_t off = g_corru_fields[f].offset;
        if (off == offsetof(CorruConfig, intensity) || off == offsetof(CorruConfig, mosh_cut)) {
            continue;
        }
        double def_val = g_corru_fields[f].def_val;
        double sv = *(const double *)((const char *)sc + off);
        double dev_s = fabs(sv - def_val);
        if (dev_s > 1e-6) {
            seg_has_active = 1;
            double *ov = (double *)((char *)out + off);
            if (dev_s > fabs(*ov - def_val)) {
                *ov = sv;
            }
        }
    }
    if (seg_has_active) {
        if (seg->has_intensity) {
            if (!*any_explicit_intensity || sc->intensity > *max_explicit_intensity) {
                *max_explicit_intensity = sc->intensity;
            }
            *any_explicit_intensity = 1;
        } else {
            *any_implicit_active = 1;
        }
    }
}

const CorruConfig *corru_active_cfg(double t_sec) {
    if (__builtin_expect(g_num_segments == 0, 1)) {
        return &g_cfg;
    }

    static _Thread_local CorruConfig tls_cfg;
    CorruConfig out = g_cfg;
    int matched = 0;
    int any_explicit_intensity = 0;
    int any_implicit_active = 0;
    double max_explicit_intensity = 0.0;
    const size_t n_fields = sizeof(g_corru_fields) / sizeof(g_corru_fields[0]);

    for (int i = 0; i < g_num_segments; i++) {
        const CorruSegment *seg = &g_segments[i];
        if (t_sec < seg->start_sec || t_sec >= seg->end_sec) {
            continue;
        }
        matched = 1;
        if (seg->is_none) {
            memset(&tls_cfg, 0, sizeof(tls_cfg));
            corru_reset_cfg_defaults(&tls_cfg);
            tls_cfg.intensity = 0.0;
            tls_cfg.seed = g_cfg.seed;
            tls_cfg.verbose = g_cfg.verbose;
            tls_cfg.mosh_cut = -1.0;
            return &tls_cfg;
        }
        apply_segment_to_out(seg, t_sec, &out, &any_explicit_intensity,
                             &any_implicit_active, &max_explicit_intensity,
                             n_fields);
    }

    if (!matched) {
        const CorruSegment *best_seg = NULL;
        for (int i = 0; i < g_num_segments; i++) {
            const CorruSegment *seg = &g_segments[i];
            if (seg->is_none) {
                continue;
            }
            if (t_sec >= seg->end_sec && t_sec <= seg->end_sec + 0.025) {
                if (!best_seg || seg->end_sec >= best_seg->end_sec) {
                    best_seg = seg;
                }
            }
        }
        if (!best_seg) {
            return &g_cfg;
        }
        apply_segment_to_out(best_seg, best_seg->end_sec, &out,
                             &any_explicit_intensity, &any_implicit_active,
                             &max_explicit_intensity, n_fields);
    }
    if (any_explicit_intensity) {
        int g_has_active = 0;
        for (size_t f = 0; f < n_fields; f++) {
            size_t off = g_corru_fields[f].offset;
            if (off == offsetof(CorruConfig, intensity) || off == offsetof(CorruConfig, mosh_cut)) {
                continue;
            }
            if (fabs(*(const double *)((const char *)&g_cfg + off) - g_corru_fields[f].def_val) > 1e-6) {
                g_has_active = 1;
                break;
            }
        }
        if (!any_implicit_active && !g_has_active) {
            out.intensity = max_explicit_intensity;
        } else if (max_explicit_intensity > out.intensity) {
            out.intensity = max_explicit_intensity;
        }
    }
    tls_cfg = out;
    return &tls_cfg;
}

double corru_pts_to_sec(int64_t pts, AVRational tb) {
    if (pts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
        double t = (double)pts * (double)tb.num / (double)tb.den;
        if (t >= 0.0) {
            return t;
        }
    }
    return atomic_load_explicit(&g_cur_video_sec, memory_order_relaxed);
}

double corru_update_video_time(int64_t pts, AVRational tb) {
    if (pts != AV_NOPTS_VALUE && tb.den > 0 && tb.num > 0) {
        double t = (double)pts * (double)tb.num / (double)tb.den;
        if (t >= 0.0) {
            atomic_store_explicit(&g_video_pts_seen, 1, memory_order_relaxed);
            atomic_store_explicit(&g_cur_video_sec, t, memory_order_relaxed);
            return t;
        }
    }
    if (!atomic_load_explicit(&g_video_pts_seen, memory_order_relaxed)) {
        uint64_t n = atomic_fetch_add_explicit(&g_video_frames_fallback, 1, memory_order_relaxed);
        double t = (double)n / 30.0;
        atomic_store_explicit(&g_cur_video_sec, t, memory_order_relaxed);
        return t;
    }
    return atomic_load_explicit(&g_cur_video_sec, memory_order_relaxed);
}

double corru_update_audio_time(int nb_samples, int sample_rate) {
    int sr = (sample_rate > 0) ? sample_rate : 48000;
    atomic_store_explicit(&g_cur_audio_sample_rate, sr, memory_order_relaxed);
    uint64_t prev = atomic_fetch_add_explicit(&g_audio_samples_total,
                                              (uint64_t)(nb_samples > 0 ? nb_samples : 0),
                                              memory_order_relaxed);
    double t = (double)prev / (double)sr;
    atomic_store_explicit(&g_cur_audio_sec, t, memory_order_relaxed);
    return t;
}
