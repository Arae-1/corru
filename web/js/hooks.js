/**
 * 34 corruption hook definitions, friendly-names toggle, hook rack UI,
 * filtering, global keyframe controls, and preset/randomize application.
 */

import { el, clamp, round2 } from "./dom.js";
import { LIVE_FX_HOOK_KEYS } from "./webglFx.js";
import {
  state,
  pushHistory,
  scheduleAutosave,
  createDefaultHooks,
  cloneHooks,
  normalizeEase,
  sortKeyframes,
  interpolateGlobalKeyframes,
  totalDuration,
} from "./state.js";

export const HOOK_DEFS = [
  { key: "chroma_shift", label: "Chroma Shift", env: "CORRU_CHROMA_SHIFT", max: 2.0, group: "video", desc: "Chroma plane horizontal/vertical offset shift." },
  { key: "luma_quant", label: "Luma Posterize", env: "CORRU_LUMA_QUANT", max: 1.0, group: "video", desc: "Luma quantization bitcrush." },
  { key: "color_matrix", label: "Color Matrix Skew", env: "CORRU_COLOR_MATRIX", max: 1.0, group: "video", desc: "YUV color matrix warp and channel skew." },
  { key: "slice_jitter", label: "Slice Jitter", env: "CORRU_SLICE_JITTER", max: 1.0, group: "video", desc: "Horizontal slice displacement jitter." },
  { key: "temporal_echo", label: "Temporal Echo", env: "CORRU_TEMPORAL_ECHO", max: 1.0, group: "video", desc: "Previous-frame echo blend." },
  { key: "bitplane_rot", label: "Bitplane Rot", env: "CORRU_BITPLANE_ROT", max: 1.0, group: "video", desc: "Bitplane XOR and bitmask corruption." },
  { key: "block_scramble", label: "Macroblock Scramble", env: "CORRU_BLOCK_SCRAMBLE", max: 1.0, group: "video", desc: "Macroblock spatial swap and scramble." },
  { key: "scanline_tear", label: "VHS Scanline Tear", env: "CORRU_SCANLINE_TEAR", max: 1.0, group: "video", desc: "Horizontal scanline wave and tear." },
  { key: "frame_chaos", label: "Frame Drop/Freeze", env: "CORRU_FRAME_CHAOS", max: 1.0, group: "video", desc: "Video frame freeze and drop/skip." },
  { key: "header_pts", label: "Timestamp Jitter", env: "CORRU_HEADER_PTS", max: 1.0, group: "stream", desc: "Packet and frame PTS timestamp jitter." },
  { key: "header_meta", label: "Header & Color Tags", env: "CORRU_HEADER_META", max: 1.0, group: "stream", desc: "Color metadata, container metadata, and keyframe flag skew." },
  { key: "audio_drift", label: "Audio Wow/Flutter", env: "CORRU_AUDIO_DRIFT", max: 1.0, group: "audio", desc: "Audio sample timing and phase drift." },
  { key: "audio_crush", label: "Audio Bitcrush", env: "CORRU_AUDIO_CRUSH", max: 1.0, group: "audio", desc: "Audio sample-hold and bit-depth crush." },
  { key: "audio_stutter", label: "Tape Stutter", env: "CORRU_AUDIO_STUTTER", max: 1.0, group: "audio", desc: "Micro-buffer stutter, skip, and reverse-grain." },
  { key: "audio_feedback", label: "Resonant Comb Delay", env: "CORRU_AUDIO_FEEDBACK", max: 1.0, group: "audio", desc: "Comb-filter feedback delay." },
  { key: "audio_fold", label: "Wavefolder Overdrive", env: "CORRU_AUDIO_FOLD", max: 1.0, group: "audio", desc: "Wavefolder, asymmetric overdrive, and bit-XOR." },
  { key: "audio_stereo", label: "Stereo Phase Skew", env: "CORRU_AUDIO_STEREO", max: 1.0, group: "audio", desc: "Stereo phase wobble, cross-bleed, and delay skew." },
  { key: "audio_pitch", label: "Tape Chew Pitch", env: "CORRU_AUDIO_PITCH", max: 1.0, group: "audio", desc: "Varispeed pitch wobble." },
  { key: "packet_nibble", label: "Packet Byte Nibble", env: "CORRU_PACKET_NIBBLE", max: 1.0, group: "stream", desc: "Encoded packet nibble flip." },
  { key: "chroma_swap", label: "Chroma Swap", env: "CORRU_CHROMA_SWAP", max: 1.0, group: "video", desc: "Chroma plane swap, rotation, and luma bleed." },
  { key: "feedback_trail", label: "Feedback Trail", env: "CORRU_FEEDBACK_TRAIL", max: 1.0, group: "video", desc: "Nonlinear bright-pixel feedback persistence and smear." },
  { key: "edge_ring", label: "DCT Edge Ring", env: "CORRU_EDGE_RING", max: 1.0, group: "video", desc: "8x8 block boundary discontinuity and edge ringing." },
  { key: "pixel_melt", label: "Gravity Pixel Melt", env: "CORRU_PIXEL_MELT", max: 1.0, group: "video", desc: "Luma-driven pixel gravity drip." },
  { key: "interlace_hell", label: "Interlace Comb", env: "CORRU_INTERLACE_HELL", max: 1.0, group: "video", desc: "Alternating row temporal mixing and field jitter." },
  { key: "audio_robot", label: "Robot Vocoder", env: "CORRU_AUDIO_ROBOT", max: 1.0, group: "audio", desc: "Periodic ring modulation and square-wave gating." },
  { key: "audio_reverse", label: "Backwards Tape", env: "CORRU_AUDIO_REVERSE", max: 1.0, group: "audio", desc: "Intermittent reverse-tape burst and stereo ping-pong echo." },
  { key: "audio_clip", label: "Sub-Harmonic Clip", env: "CORRU_AUDIO_CLIP", max: 1.0, group: "audio", desc: "Asymmetric clipping and sub-harmonic rectifier." },
  { key: "demux_rot", label: "Demuxer Datamosh", env: "CORRU_DEMUX_ROT", max: 1.0, group: "stream", desc: "Incoming non-keyframe video packet payload corruption." },
  { key: "decode_skip", label: "Decoder Slice Skip", env: "CORRU_DECODE_SKIP", max: 1.0, group: "stream", desc: "Decoded video frame slice shift and frame hold." },
  { key: "nal_smash", label: "NAL Slice Smash", env: "CORRU_NAL_SMASH", max: 1.0, group: "stream", desc: "Encoded NAL unit payload corruption." },
  { key: "ref_desync", label: "Reference Desync", env: "CORRU_REF_DESYNC", max: 1.0, group: "stream", desc: "Reference frame and packet timestamp desync." },
  { key: "bitstream_chop", label: "Bitstream Chop", env: "CORRU_BITSTREAM_CHOP", max: 1.0, group: "stream", desc: "Compressed bitstream packet truncation and bitflip." },
  { key: "mem_poison", label: "Decoder Memory Poison", env: "CORRU_MEM_POISON", max: 1.0, group: "stream", desc: "Decoded frame buffer memory poison." },
  { key: "datamosh", label: "I-Frame Datamosh", env: "CORRU_DATAMOSH", max: 1.0, group: "stream", desc: "Keyframe removal and P-frame motion bloom." },
];

export const HOOK_CONFIG = HOOK_DEFS;
export const HOOK_BY_KEY = Object.fromEntries(HOOK_DEFS.map((cfg) => [cfg.key, cfg]));

export const ELF_MODE_LABELS = {
  none: "None (Clean)",
  "quant-skew": "Quantization Skew",
  "zigzag-swap": "Zigzag Scan Swap",
  "float-drift": "DCT Float Drift",
  "rodata-nudge": "Lookup Table Nudge",
  "raw-rodata": "Raw .rodata Fuzz",
  "text-nudge": "x86 Instruction Nudge",
  "simd-warp": "SIMD Vector Warp",
  all: "All ELF Tables",
};

export const PRESET_LABELS = {
  "subtle-rot": "Subtle Rot",
  "chroma-bleed": "Chroma Bleed",
  "quant-melt": "Quantization Melt",
  "tape-ghost": "Tape Ghost",
  "codec-bruise": "Codec Bruise",
  "audio-warp": "Audio Warp",
  "full-spectrum": "Full Spectrum",
  "tape-chew": "Tape Chew",
  "vhs-tear": "VHS Tear",
  "bit-rot": "Bit Rot",
  "header-crime": "Header Crime",
  datamosh: "Datamosh",
  "datamosh-rot": "Datamosh Rot",
  "acid-melt": "Acid Melt",
  "interlace-cursed": "Interlace Cursed",
  "bitstream-rot": "Bitstream Rot",
  nuclear: "Nuclear",
};

export const FRIENDLY_NAMES_STORAGE_KEY = "corru_friendly_names";

export const FRIENDLY_NAMES = {
  hooks: Object.fromEntries(HOOK_DEFS.map((cfg) => [cfg.key, cfg.label])),
  elfModes: ELF_MODE_LABELS,
  presets: PRESET_LABELS,
};

let sliderDragPushed = false;
let hooksDirtyWhileHidden = false;

const callbacks = {
  renderFxTrack: () => {},
  renderFxInspector: () => {},
  renderInspector: () => {},
  renderPreviewFrame: () => {},
  seekSequenceTo: () => {},
  closeAllMenus: () => {},
};

export function registerHooksCallbacks(cbs) {
  Object.assign(callbacks, cbs);
}

export function loadFriendlyNamesPref() {
  try {
    const val = localStorage.getItem(FRIENDLY_NAMES_STORAGE_KEY);
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

export function saveFriendlyNamesPref(enabled) {
  try {
    localStorage.setItem(FRIENDLY_NAMES_STORAGE_KEY, String(Boolean(enabled)));
  } catch {
    // Ignore storage errors
  }
}

export function setFriendlyNames(enabled) {
  state.friendlyNames = Boolean(enabled);
  saveFriendlyNamesPref(state.friendlyNames);
  updateFriendlyLabels();
}

export function toggleFriendlyNames() {
  setFriendlyNames(!state.friendlyNames);
  return state.friendlyNames;
}

export function getHookLabel(cfg) {
  return state.friendlyNames ? cfg.label : cfg.env;
}

export function getElfModeLabel(mode) {
  return state.friendlyNames && ELF_MODE_LABELS[mode] ? ELF_MODE_LABELS[mode] : mode;
}

export function getPresetLabel(name) {
  return state.friendlyNames && PRESET_LABELS[name] ? PRESET_LABELS[name] : name;
}

export function renderPresetsMenu() {
  const menu = el("menu-presets-dropdown");
  if (!menu) return;
  menu.innerHTML = "";
  const names = Object.keys(state.presets);
  for (const name of names) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "menu-action";
    btn.setAttribute("role", "menuitem");
    btn.textContent = getPresetLabel(name);
    btn.addEventListener("click", () => {
      callbacks.closeAllMenus();
      const sel = el("preset-select");
      if (sel) sel.value = name;
      applyPreset(name);
    });
    menu.appendChild(btn);
  }
}

export function updateFriendlyLabels() {
  for (const cfg of HOOK_DEFS) {
    const lbl = el(`label-${cfg.key}`);
    if (lbl) {
      if (lbl.firstChild && lbl.firstChild.nodeType === Node.TEXT_NODE) {
        lbl.firstChild.textContent = getHookLabel(cfg);
      } else {
        lbl.textContent = getHookLabel(cfg);
      }
    }
  }

  const elfSel = el("elf-mode-select");
  if (elfSel) {
    for (const opt of elfSel.options) {
      opt.textContent = getElfModeLabel(opt.value);
    }
  }

  const presetSel = el("preset-select");
  if (presetSel) {
    for (const opt of presetSel.options) {
      if (opt.value) opt.textContent = getPresetLabel(opt.value);
    }
  }

  const checkEl = el("menu-friendly-check");
  const toggleBtn = el("menu-friendly-toggle");
  if (checkEl) checkEl.textContent = state.friendlyNames ? "\u2713" : "";
  if (toggleBtn) toggleBtn.setAttribute("aria-checked", String(state.friendlyNames));

  renderPresetsMenu();
}

export function getSelectedFxSegment() {
  if (state.selection.type !== "fx" || state.selection.id === null) return null;
  return state.segments.find((s) => s.id === state.selection.id) || null;
}

export function getActiveTargetHooks() {
  const seg = getSelectedFxSegment();
  return seg ? seg.hooks : state.globalHooks;
}

export function countActiveHooks(hooks) {
  let count = 0;
  for (const cfg of HOOK_DEFS) {
    if ((Number(hooks[cfg.key]) || 0) > 0) count += 1;
  }
  return count;
}

export function updateRangePct(input) {
  if (!input) return;
  const min = Number(input.min || 0);
  const max = Number(input.max || 1);
  const val = Number(input.value || 0);
  const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
  input.style.setProperty("--pct", `${pct.toFixed(1)}%`);
}

export function updateHookCounts() {
  const counts = { all: HOOK_DEFS.length, video: 0, audio: 0, stream: 0, active: 0 };
  const hooks = getActiveTargetHooks();
  for (const cfg of HOOK_DEFS) {
    counts[cfg.group] += 1;
    if ((Number(hooks[cfg.key]) || 0) > 0) counts.active += 1;
  }
  for (const [key, n] of Object.entries(counts)) {
    const span = document.querySelector(`.pill-count[data-count="${key}"]`);
    if (span) span.textContent = `(${n})`;
  }
}

export function applyHookFilter() {
  const q = state.hookSearch.trim().toLowerCase();
  for (const cfg of HOOK_DEFS) {
    const card = el(`item-${cfg.key}`);
    const slider = el(`hook-${cfg.key}`);
    if (!card || !slider) continue;
    const val = Number(slider.value) || 0;
    const groupOk =
      state.hookFilter === "all" ||
      (state.hookFilter === "active" ? val > 0 : cfg.group === state.hookFilter);
    const searchOk =
      !q ||
      cfg.label.toLowerCase().includes(q) ||
      cfg.key.toLowerCase().includes(q) ||
      cfg.env.toLowerCase().includes(q) ||
      cfg.desc.toLowerCase().includes(q);
    card.classList.toggle("hidden", !(groupOk && searchOk));
  }
}

export function setHookSliderValue(key, val) {
  const input = el(`hook-${key}`);
  const out = el(`val-${key}`);
  if (!input || !out) return false;
  const strVal = String(val);
  const formatted = Number(val).toFixed(2);
  let changed = false;
  if (input.value !== strVal) {
    input.value = strVal;
    updateRangePct(input);
    changed = true;
  }
  if (out.textContent !== formatted) {
    out.textContent = formatted;
    changed = true;
  }
  const card = el(`item-${key}`);
  if (card) {
    const active = Number(val) > 0;
    if (card.classList.contains("active") !== active) {
      card.classList.toggle("active", active);
      changed = true;
    }
  }
  return changed;
}

function isHooksDockVisible() {
  const panel = el("dock-hooks");
  return !panel || panel.classList.contains("active");
}

/**
 * Synchronize hook sliders with `hooksObj`.
 * Skips DOM writes when the Hooks tab is hidden unless `opts.force` is true.
 * Accepts legacy boolean `forceDisable` as second argument or `{ force, forceDisable }`.
 */
export function syncHooksUI(hooksObj, opts = {}) {
  const forceDisable = typeof opts === "boolean" ? opts : Boolean(opts && opts.forceDisable);
  const force = typeof opts === "object" && opts !== null ? Boolean(opts.force) : false;

  if (forceDisable) {
    const useEl = el("use-hooks-input");
    if (useEl) useEl.checked = false;
  }

  if (!force && !isHooksDockVisible()) {
    hooksDirtyWhileHidden = true;
    return;
  }
  hooksDirtyWhileHidden = false;

  const src = cloneHooks(hooksObj);
  setHookSliderValue("intensity", src.intensity);
  for (const cfg of HOOK_DEFS) {
    setHookSliderValue(cfg.key, src[cfg.key]);
  }
  updateHookCounts();
  applyHookFilter();
}

export function flushPendingHooksUI() {
  if (!hooksDirtyWhileHidden) return;
  hooksDirtyWhileHidden = false;
  syncHooksUI(getActiveTargetHooks(), { force: true });
}

export function upsertGlobalKeyframeAt(t, hooks, ease) {
  if (!Array.isArray(state.globalKeyframes)) state.globalKeyframes = [];
  const dur = Math.max(0, totalDuration());
  const clampedT = round2(clamp(t, 0, dur));
  let kf = state.globalKeyframes.find((k) => Math.abs(k.t - clampedT) <= 0.05);
  if (kf) {
    kf.hooks = cloneHooks(hooks);
    if (ease !== undefined) kf.ease = normalizeEase(ease);
  } else {
    kf = {
      t: clampedT,
      ease: normalizeEase(ease !== undefined ? ease : state.defaultGlobalEase),
      hooks: cloneHooks(hooks),
    };
    state.globalKeyframes.push(kf);
    sortKeyframes(state.globalKeyframes);
  }
  return kf;
}

export function applySingleHookEdit(key, value) {
  const seg = getSelectedFxSegment();
  if (seg) {
    seg.hooks[key] = value;
    callbacks.renderFxTrack();
    callbacks.renderFxInspector();
    return;
  }
  state.globalHooks[key] = value;
  if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    let kf = state.globalKeyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (!kf) {
      kf = {
        t,
        ease: normalizeEase(state.defaultGlobalEase),
        hooks: cloneHooks(interpolateGlobalKeyframes(t)),
      };
      state.globalKeyframes.push(kf);
      sortKeyframes(state.globalKeyframes);
    }
    kf.hooks[key] = value;
    callbacks.renderFxTrack();
    updateGlobalKeyframeControlsState();
  }
}

export function updateGlobalKeyframeDiamondsActive() {
  const track = el("nle-gfx-track");
  if (!track) return;
  track.querySelectorAll(".fx-kf-diamond").forEach((node) => {
    const kfT = Number(node.dataset.kfT);
    node.classList.toggle("active", Number.isFinite(kfT) && Math.abs(kfT - state.playheadSec) <= 0.05);
  });
}

export function findNearestGlobalKeyframe(t) {
  const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  if (kfs.length === 0) return null;
  const at = kfs.find((k) => Math.abs(k.t - t) <= 0.05);
  if (at) return at;
  let best = kfs[0];
  let bestDist = Math.abs(kfs[0].t - t);
  for (let i = 1; i < kfs.length; i++) {
    const d = Math.abs(kfs[i].t - t);
    if (d < bestDist) {
      bestDist = d;
      best = kfs[i];
    }
  }
  return best;
}

export function updateGlobalKeyframeControlsState() {
  const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  const countEl = el("global-kf-count");
  if (countEl) countEl.textContent = `${kfs.length} kf`;
  const hasPrev = kfs.some((k) => k.t < state.playheadSec - 0.05);
  const hasNext = kfs.some((k) => k.t > state.playheadSec + 0.05);
  const hasAt = kfs.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
  const prevBtn = el("global-kf-prev-btn");
  const nextBtn = el("global-kf-next-btn");
  const delBtn = el("global-kf-del-btn");
  if (prevBtn) prevBtn.disabled = !hasPrev;
  if (nextBtn) nextBtn.disabled = !hasNext;
  if (delBtn) delBtn.disabled = !hasAt;
  const easeSel = el("global-kf-ease");
  if (easeSel) {
    const targetKf = findNearestGlobalKeyframe(state.playheadSec);
    easeSel.value = targetKf ? normalizeEase(targetKf.ease) : normalizeEase(state.defaultGlobalEase);
  }
}

export function syncSlidersToPlayhead() {
  if (!getSelectedFxSegment() && Array.isArray(state.globalKeyframes) && state.globalKeyframes.length > 0) {
    syncHooksUI(interpolateGlobalKeyframes(state.playheadSec));
  }
  updateGlobalKeyframeDiamondsActive();
  updateGlobalKeyframeControlsState();
}

export function addOrUpdateGlobalKeyframe() {
  const dur = Math.max(0, totalDuration());
  const t = round2(clamp(state.playheadSec, 0, dur));
  pushHistory();
  const baseHooks = state.globalKeyframes.length === 0 ? state.globalHooks : interpolateGlobalKeyframes(t);
  upsertGlobalKeyframeAt(t, baseHooks);
  if (state.selection.type === "fx") {
    state.selection = { type: null, id: null };
    updateHooksTargetUI();
    callbacks.renderInspector();
  }
  callbacks.renderFxTrack();
  syncSlidersToPlayhead();
  callbacks.renderPreviewFrame();
  scheduleAutosave();
}

export function deleteGlobalKeyframeAtPlayhead() {
  if (!Array.isArray(state.globalKeyframes) || state.globalKeyframes.length === 0) return;
  const idx = state.globalKeyframes.findIndex((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
  if (idx < 0) return;
  pushHistory();
  state.globalKeyframes.splice(idx, 1);
  if (state.globalKeyframes.length === 0) {
    if (!getSelectedFxSegment()) syncHooksUI(state.globalHooks);
  } else {
    syncSlidersToPlayhead();
  }
  callbacks.renderFxTrack();
  updateGlobalKeyframeControlsState();
  callbacks.renderPreviewFrame();
  scheduleAutosave();
}

export function jumpToGlobalKeyframe(dir) {
  if (!Array.isArray(state.globalKeyframes) || state.globalKeyframes.length === 0) return;
  const kfs = state.globalKeyframes;
  let target = null;
  if (dir < 0) {
    for (let i = kfs.length - 1; i >= 0; i--) {
      if (kfs[i].t < state.playheadSec - 0.05) {
        target = kfs[i];
        break;
      }
    }
  } else {
    for (let i = 0; i < kfs.length; i++) {
      if (kfs[i].t > state.playheadSec + 0.05) {
        target = kfs[i];
        break;
      }
    }
  }
  if (target) callbacks.seekSequenceTo(target.t);
}

export function loadHooksIntoUI(hooks, forceDisable = false) {
  const seg = getSelectedFxSegment();
  const src = cloneHooks(hooks);
  if (seg) {
    seg.hooks.intensity = src.intensity;
    for (const cfg of HOOK_DEFS) {
      seg.hooks[cfg.key] = src[cfg.key];
    }
  } else {
    state.globalHooks.intensity = src.intensity;
    for (const cfg of HOOK_DEFS) {
      state.globalHooks[cfg.key] = src[cfg.key];
    }
    if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
      upsertGlobalKeyframeAt(state.playheadSec, src);
    }
  }
  syncHooksUI(src, { forceDisable });
  callbacks.renderFxTrack();
  callbacks.renderFxInspector();
  updateGlobalKeyframeControlsState();
  callbacks.renderPreviewFrame();
}

export function markSelectedSegmentCustom() {
  const seg = getSelectedFxSegment();
  if (seg && seg.mode === "none") {
    seg.mode = "custom";
    callbacks.renderFxInspector();
    callbacks.renderFxTrack();
  }
}

export function zeroAllHooks() {
  pushHistory();
  const zero = createDefaultHooks(1.0);
  loadHooksIntoUI(zero);
  markSelectedSegmentCustom();
}

export function buildRandomHooks() {
  const next = createDefaultHooks(Number((0.7 + Math.random() * 0.8).toFixed(2)));
  const shuffled = [...HOOK_DEFS].sort(() => Math.random() - 0.5);
  const activeCount = Math.min(HOOK_DEFS.length, 4 + Math.floor(Math.random() * 7));
  const activeKeys = new Set(shuffled.slice(0, activeCount).map((c) => c.key));
  for (const cfg of HOOK_DEFS) {
    next[cfg.key] = activeKeys.has(cfg.key)
      ? Number(Math.min(cfg.max, 0.15 + Math.random() * 0.6).toFixed(2))
      : 0;
  }
  return next;
}

export function buildChaosHooks() {
  const next = createDefaultHooks(Number((1.0 + Math.random() * 1.4).toFixed(2)));
  for (const cfg of HOOK_DEFS) {
    next[cfg.key] = Number(Math.min(cfg.max, 0.2 + Math.random() * 0.8).toFixed(2));
  }
  return next;
}

export function randomizeHooks(chaos = false) {
  pushHistory();
  const hooks = chaos ? buildChaosHooks() : buildRandomHooks();
  loadHooksIntoUI(hooks);
  markSelectedSegmentCustom();
  scheduleAutosave();
}

export function renderHookCards() {
  const grid = el("hook-sliders");
  if (!grid) return;
  grid.innerHTML = "";
  const helpList = el("help-hooks-list");
  if (helpList) helpList.innerHTML = "";

  const intensityInput = el("hook-intensity");
  if (intensityInput) {
    updateRangePct(intensityInput);
    intensityInput.addEventListener("pointerdown", () => {
      sliderDragPushed = false;
    });
    intensityInput.addEventListener("input", () => {
      if (!sliderDragPushed) {
        pushHistory();
        sliderDragPushed = true;
      }
      const v = Number(intensityInput.value);
      const valOut = el("val-intensity");
      if (valOut) valOut.textContent = v.toFixed(2);
      updateRangePct(intensityInput);
      applySingleHookEdit("intensity", v);
      markSelectedSegmentCustom();
      scheduleAutosave();
      callbacks.renderPreviewFrame();
    });
    intensityInput.addEventListener("dblclick", () => {
      pushHistory();
      setHookSliderValue("intensity", 1.0);
      applySingleHookEdit("intensity", 1.0);
      markSelectedSegmentCustom();
      callbacks.renderPreviewFrame();
    });
  }

  for (const cfg of HOOK_DEFS) {
    const item = document.createElement("div");
    item.className = "slider-item";
    item.id = `item-${cfg.key}`;

    const top = document.createElement("div");
    top.className = "slider-top";

    const label = document.createElement("label");
    label.id = `label-${cfg.key}`;
    label.setAttribute("for", `hook-${cfg.key}`);
    label.textContent = getHookLabel(cfg);
    label.title = `${cfg.env}: ${cfg.desc}`;
    if (LIVE_FX_HOOK_KEYS.has(cfg.key)) {
      const dot = document.createElement("span");
      dot.className = "live-fx-dot";
      dot.title = "Live preview supported";
      label.appendChild(dot);
    }

    const out = document.createElement("output");
    out.id = `val-${cfg.key}`;
    out.textContent = "0.00";

    top.append(label, out);

    const input = document.createElement("input");
    input.type = "range";
    input.id = `hook-${cfg.key}`;
    input.min = "0";
    input.max = String(cfg.max);
    input.step = "0.01";
    input.value = "0";
    input.title = cfg.desc;
    updateRangePct(input);

    input.addEventListener("pointerdown", () => {
      sliderDragPushed = false;
    });

    input.addEventListener("input", () => {
      if (!sliderDragPushed) {
        pushHistory();
        sliderDragPushed = true;
      }
      const v = Number(input.value);
      out.textContent = v.toFixed(2);
      updateRangePct(input);
      item.classList.toggle("active", v > 0);
      applySingleHookEdit(cfg.key, v);
      markSelectedSegmentCustom();
      updateHookCounts();
      if (state.hookFilter === "active") applyHookFilter();
      callbacks.renderFxTrack();
      scheduleAutosave();
      callbacks.renderPreviewFrame();
    });

    input.addEventListener("dblclick", () => {
      pushHistory();
      setHookSliderValue(cfg.key, 0);
      applySingleHookEdit(cfg.key, 0);
      markSelectedSegmentCustom();
      updateHookCounts();
      if (state.hookFilter === "active") applyHookFilter();
      callbacks.renderFxTrack();
      scheduleAutosave();
      callbacks.renderPreviewFrame();
    });

    item.append(top, input);
    grid.appendChild(item);

    if (helpList) {
      const hi = document.createElement("div");
      hi.className = "help-hook-item";
      const dotHtml = LIVE_FX_HOOK_KEYS.has(cfg.key)
        ? '<span class="live-fx-dot" title="Live preview supported"></span>'
        : "";
      hi.innerHTML = `<div><strong>${cfg.label}</strong>${dotHtml} (<code>${cfg.env}</code>)</div><div class="meta-text">${cfg.desc}</div>`;
      helpList.appendChild(hi);
    }
  }

  updateHookCounts();
}

export const buildHookSliders = renderHookCards;

export function updateHooksTargetUI() {
  const seg = getSelectedFxSegment();
  const badge = el("hooks-target-badge");
  const doneBtn = el("hooks-done-btn");
  const globalBtn = el("nle-global-btn");

  if (seg) {
    const idx = state.segments.slice().sort((a, b) => a.start - b.start).findIndex((s) => s.id === seg.id) + 1;
    if (badge) {
      badge.textContent = `FX Seg #${idx}`;
      badge.classList.add("segment-mode");
    }
    if (doneBtn) doneBtn.classList.remove("hidden");
    if (globalBtn) globalBtn.classList.remove("active");
  } else {
    if (badge) {
      badge.textContent = "Global";
      badge.classList.remove("segment-mode");
    }
    if (doneBtn) doneBtn.classList.add("hidden");
    if (globalBtn) globalBtn.classList.add("active");
  }
}

export function renderLibCheckboxes(libs) {
  const box = el("elf-libs-list");
  if (!box) return;
  box.innerHTML = "";
  for (const lib of libs) {
    const lbl = document.createElement("label");
    lbl.className = "pill-check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = lib;
    cb.checked = true;
    const span = document.createElement("span");
    span.textContent = lib;
    lbl.append(cb, span);
    box.appendChild(lbl);
  }
}

export function getCheckedLibs() {
  return Array.from(document.querySelectorAll('#elf-libs-list input[type="checkbox"]:checked')).map((cb) => cb.value);
}

export function setCheckedLibs(selected) {
  const all = !selected || selected.length === 0;
  const list = selected || [];
  const exact = new Set(list);
  const prefixes = new Set(list.map((s) => String(s).split(".so")[0]));
  document.querySelectorAll('#elf-libs-list input[type="checkbox"]').forEach((cb) => {
    const val = cb.value;
    const prefix = val.split(".so")[0];
    cb.checked = all || exact.has(val) || prefixes.has(prefix);
  });
}

export function applyPreset(name) {
  if (!name || !state.presets[name]) return;
  pushHistory();
  const p = state.presets[name];
  const presetSel = el("preset-select");
  if (presetSel) presetSel.value = name;
  const codecSel = el("codec-select");
  if (p.codec && codecSel) codecSel.value = p.codec;
  const seedIn = el("seed-input");
  if (p.seed !== undefined && seedIn) seedIn.value = String(p.seed);
  const elfSel = el("elf-mode-select");
  if (p.elf_mode !== undefined && elfSel) {
    const mode = Array.isArray(p.elf_mode)
      ? (p.elf_mode.length > 1 ? "all" : (p.elf_mode[0] || "none"))
      : p.elf_mode;
    elfSel.value = mode;
  }
  const elfIntIn = el("elf-intensity-input");
  const elfIntVal = el("elf-intensity-val");
  if (p.elf_intensity !== undefined && elfIntIn) {
    elfIntIn.value = String(p.elf_intensity);
    if (elfIntVal) elfIntVal.textContent = Number(p.elf_intensity).toFixed(2);
    updateRangePct(elfIntIn);
  }
  setCheckedLibs(p.elf_libs || []);
  const rawIntensity = p.hooks
    ? (p.hooks.intensity !== undefined ? p.hooks.intensity : p.hooks.CORRU_INTENSITY)
    : undefined;
  const merged = createDefaultHooks(rawIntensity !== undefined ? Number(rawIntensity) : 1.0);
  if (p.hooks) {
    for (const [k, v] of Object.entries(p.hooks)) {
      const normKey = k.replace(/^CORRU_/, "").toLowerCase();
      if (normKey in merged) merged[normKey] = Number(v);
    }
  }
  const useHooksEl = el("use-hooks-input");
  if (useHooksEl) useHooksEl.checked = p.use_hooks !== false;
  loadHooksIntoUI(merged);
  const seg = getSelectedFxSegment();
  if (seg) seg.label = name;
  markSelectedSegmentCustom();
  if (seg) callbacks.renderFxInspector();
}

export function getEffectiveHooksAtTime(t) {
  const useHooksEl = el("use-hooks-input");
  if (!useHooksEl || !useHooksEl.checked) return null;
  const seg = state.segments.find((s) => t >= s.start && t <= s.end);
  if (seg) {
    if (seg.mode === "none") return null;
    if (seg.mode === "custom") {
      const segLen = Math.max(0.0001, seg.end - seg.start);
      let fi = Math.max(0, Number(seg.fade_in) || 0);
      let fo = Math.max(0, Number(seg.fade_out) || 0);
      if (fi + fo > segLen) {
        const scale = segLen / (fi + fo);
        fi *= scale;
        fo *= scale;
      }
      let env = 1;
      if (fi > 0 && t < seg.start + fi) {
        env = clamp((t - seg.start) / fi, 0, 1);
      } else if (fo > 0 && t > seg.end - fo) {
        env = clamp((seg.end - t) / fo, 0, 1);
      }
      if (env >= 0.9999) return seg.hooks;
      const scaled = {};
      for (const [k, v] of Object.entries(seg.hooks || {})) {
        scaled[k] = k === "intensity" ? v : (Number(v) || 0) * env;
      }
      return scaled;
    }
  }
  if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
    return interpolateGlobalKeyframes(t);
  }
  return state.globalHooks;
}

export const getActiveHooksAtTime = getEffectiveHooksAtTime;
