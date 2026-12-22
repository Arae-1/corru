/**
 * 50 corruption & standard effect hook definitions, friendly-names toggle, hook rack UI,
 * filtering, global keyframe controls, and preset/randomize application.
 */

import { el, clamp, round2, showToast } from "./dom.js";
import { emit } from "./bus.js";
import { LIVE_FX_HOOK_KEYS } from "./webglFx.js";
import {
  state,
  pushHistory,
  scheduleAutosave,
  createDefaultHooks,
  cloneHooks,
  normalizeEase,
  sortKeyframes,
  interpolateFxSegmentHooks,
  interpolateFxTrackHooks,
  totalDuration,
} from "./state.js";

/** Populated at startup from `/api/state` (`hook_schema`) or `/hooks_schema.json`. */
export const HOOK_DEFS = [];
export const HOOK_CONFIG = HOOK_DEFS;
export const HOOK_BY_KEY = {};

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
  hooks: {},
  elfModes: ELF_MODE_LABELS,
  presets: PRESET_LABELS,
};

let sliderDragPushed = false;
let hooksDirtyWhileHidden = false;
let helpSearchQuery = "";
let helpHookCategory = "all";
let lastKfMissingToastMs = 0;

function showMissingKeyframeToast() {
  const now = Date.now();
  if (now - lastKfMissingToastMs >= 2500) {
    lastKfMissingToastMs = now;
    showToast("Move playhead to a keyframe or press K to add one");
  }
}

function normalizeHookDef(raw) {
  const category = String(raw?.category || raw?.group || "video");
  const description = String(raw?.description || raw?.desc || "");
  return {
    key: String(raw.key),
    env: String(raw.env || `CORRU_${String(raw.key).toUpperCase()}`),
    label: String(raw.label || raw.key),
    category,
    group: category,
    default: Number(raw.default ?? 0.0),
    min: Number(raw.min ?? 0.0),
    max: Number(raw.max ?? 1.0),
    step: Number(raw.step ?? 0.01),
    live_fx: Boolean(raw.live_fx),
    description,
    desc: description,
  };
}

/**
 * Populate HOOK_DEFS, HOOK_BY_KEY, and FRIENDLY_NAMES.hooks from a schema array
 * or `{ hooks: [...] }` object (e.g. `/api/state` `hook_schema` or `/hooks_schema.json`).
 */
export function setHookSchema(schema) {
  const rawList = Array.isArray(schema) ? schema : Array.isArray(schema?.hooks) ? schema.hooks : [];
  if (rawList.length === 0) return HOOK_DEFS;

  HOOK_DEFS.length = 0;
  for (const key of Object.keys(HOOK_BY_KEY)) delete HOOK_BY_KEY[key];
  for (const key of Object.keys(FRIENDLY_NAMES.hooks)) delete FRIENDLY_NAMES.hooks[key];

  for (const raw of rawList) {
    if (!raw || !raw.key) continue;
    const cfg = normalizeHookDef(raw);
    HOOK_DEFS.push(cfg);
    HOOK_BY_KEY[cfg.key] = cfg;
    FRIENDLY_NAMES.hooks[cfg.key] = cfg.label;
    if (state?.globalHooks && !(cfg.key in state.globalHooks)) {
      state.globalHooks[cfg.key] = cfg.default;
    }
  }
  return HOOK_DEFS;
}

/**
 * Fetch `/hooks_schema.json` if `HOOK_DEFS` has not yet been populated.
 */
export async function loadHookSchema() {
  if (HOOK_DEFS.length > 0) return HOOK_DEFS;
  const res = await fetch("/hooks_schema.json");
  if (!res.ok) throw new Error(`Failed to load hooks_schema.json (${res.status})`);
  const data = await res.json();
  return setHookSchema(data);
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
      emit("menus:close");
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

export function getActiveFxTrack() {
  if (!Array.isArray(state.fxTracks) || state.fxTracks.length === 0) return null;
  return state.fxTracks.find((t) => t.id === state.activeFxTrackId) || state.fxTracks[0] || null;
}

export function getFxTrackDisplayName(trackOrId) {
  const tracks = Array.isArray(state.fxTracks) ? state.fxTracks : [];
  const idx =
    trackOrId && typeof trackOrId === "object"
      ? tracks.indexOf(trackOrId)
      : tracks.findIndex((t) => t.id === trackOrId);
  return `FX ${idx >= 0 ? idx + 1 : 1}`;
}

export function setActiveFxTrack(trackId) {
  state.activeFxTrackId = trackId;
  state.lastClickedTrack = `fx-${trackId}`;
  if (state.selection.type === "fx") {
    state.selection = { type: null, id: null };
    state.selectedKeyframe = null;
  }
  updateHooksTargetUI();
  syncHooksUI(getActiveTargetHooks());
  syncSlidersToPlayhead();
  emit("render:fxTrack");
  emit("render:inspector");
}

export function stepActiveFxTrack(delta) {
  const tracks = Array.isArray(state.fxTracks) ? state.fxTracks : [];
  if (tracks.length === 0) return;
  const cur = getActiveFxTrack();
  const idx = cur ? tracks.findIndex((t) => t.id === cur.id) : 0;
  const nextIdx = clamp((idx < 0 ? 0 : idx) + delta, 0, tracks.length - 1);
  const next = tracks[nextIdx];
  if (next) setActiveFxTrack(next.id);
}

export function addFxTrack() {
  pushHistory();
  if (!Array.isArray(state.fxTracks)) state.fxTracks = [];
  const track = {
    id: state.nextId++,
    name: `FX ${state.fxTracks.length + 1}`,
    muted: false,
    keyframes: [],
  };
  state.fxTracks.push(track);
  state.activeFxTrackId = track.id;
  state.fxTracksCollapsed = false;
  syncSlidersToPlayhead();
  updateHooksTargetUI();
  emit("render:fxTrack");
  scheduleAutosave();
  return track;
}

export function deleteFxTrack(trackId) {
  if (!Array.isArray(state.fxTracks) || state.fxTracks.length <= 1) return;
  const idx = state.fxTracks.findIndex((tr) => tr.id === trackId);
  if (idx < 0) return;
  pushHistory();
  const removedSegIds = new Set(
    (state.segments || []).filter((s) => s.trackId === trackId).map((s) => s.id),
  );
  state.fxTracks.splice(idx, 1);
  state.segments = (state.segments || []).filter((s) => s.trackId !== trackId);
  if (state.activeFxTrackId === trackId) {
    state.activeFxTrackId = state.fxTracks[0].id;
  }
  if (state.selection.type === "fx" && removedSegIds.has(state.selection.id)) {
    state.selection = { type: null, id: null };
    updateHooksTargetUI();
    syncHooksUI(getActiveTargetHooks());
  }
  if (
    state.selectedKeyframe &&
    ((state.selectedKeyframe.kind === "fx" && removedSegIds.has(state.selectedKeyframe.segId)) ||
      (state.selectedKeyframe.kind === "fx-track" && state.selectedKeyframe.trackId === trackId))
  ) {
    state.selectedKeyframe = null;
  }
  updateHooksTargetUI();
  syncHooksUI(getActiveTargetHooks());
  updateGlobalKeyframeControlsState();
  emit("render:all");
  scheduleAutosave();
}

export function toggleFxTrackMuted(trackId) {
  const track = Array.isArray(state.fxTracks)
    ? state.fxTracks.find((tr) => tr.id === trackId)
    : null;
  if (!track) return;
  pushHistory();
  track.muted = !track.muted;
  emit("render:fxTrack");
  emit("render:preview");
  scheduleAutosave();
}

export function getActiveKeyframeTarget() {
  const seg = getSelectedFxSegment();
  if (seg) {
    if (!Array.isArray(seg.keyframes)) seg.keyframes = [];
    return {
      kind: "fx",
      seg,
      kfs: seg.keyframes,
      toLocal: (t) => t - seg.start,
      toTimeline: (lt) => seg.start + lt,
      minT: 0,
      maxT: Math.max(0, seg.end - seg.start),
    };
  }
  const track = getActiveFxTrack();
  if (track) {
    if (!Array.isArray(track.keyframes)) track.keyframes = [];
    return {
      kind: "fx-track",
      track,
      kfs: track.keyframes,
      toLocal: (t) => t,
      toTimeline: (lt) => lt,
      minT: 0,
      maxT: totalDuration(),
    };
  }
  return null;
}

export function getActiveTargetHooks() {
  const seg = getSelectedFxSegment();
  if (seg) {
    return Array.isArray(seg.keyframes) && seg.keyframes.length >= 1
      ? interpolateFxSegmentHooks(seg, state.playheadSec)
      : seg.hooks;
  }
  const track = getActiveFxTrack();
  if (track && Array.isArray(track.keyframes) && track.keyframes.length >= 1) {
    return interpolateFxTrackHooks(track, state.playheadSec);
  }
  return state.globalHooks;
}

export function isHookActive(cfg, val) {
  const def = Number(cfg?.default ?? 0);
  const v = Number(val ?? def);
  return Math.abs(v - def) > 1e-4;
}

export function countActiveHooks(hooks) {
  if (!hooks) return 0;
  let count = 0;
  for (const cfg of HOOK_DEFS) {
    if (isHookActive(cfg, hooks[cfg.key])) count += 1;
  }
  return count;
}

export function countActiveSegmentHooks(seg) {
  if (!seg) return 0;
  const kfs = Array.isArray(seg.keyframes) ? seg.keyframes : [];
  if (kfs.length >= 1) {
    const activeKeys = new Set();
    for (const kf of kfs) {
      const kh = kf?.hooks;
      if (!kh) continue;
      for (const cfg of HOOK_DEFS) {
        if (isHookActive(cfg, kh[cfg.key])) activeKeys.add(cfg.key);
      }
    }
    return activeKeys.size;
  }
  return countActiveHooks(seg.hooks);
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
    if (isHookActive(cfg, hooks?.[cfg.key])) counts.active += 1;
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
    const val = Number(slider.value);
    const groupOk =
      state.hookFilter === "all" ||
      (state.hookFilter === "active" ? isHookActive(cfg, val) : cfg.group === state.hookFilter);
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
  const cfg = HOOK_BY_KEY[key];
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
    const active = cfg ? isHookActive(cfg, val) : Number(val) > 0;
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
  updateHooksEditability();
}

export function canEditHooksAtPlayhead() {
  const seg = getSelectedFxSegment();
  if (seg) {
    if (!Array.isArray(seg.keyframes) || seg.keyframes.length === 0) return true;
    const inSeg = state.playheadSec >= seg.start - 0.05 && state.playheadSec <= seg.end + 0.05;
    if (!inSeg) return false;
    if (state.autoGlobalKeyframe) return true;
    const localT = state.playheadSec - seg.start;
    return seg.keyframes.some((k) => Math.abs(k.t - localT) <= 0.05);
  }
  const track = getActiveFxTrack();
  if (track && Array.isArray(track.keyframes) && track.keyframes.length >= 1) {
    return (
      Boolean(state.autoGlobalKeyframe) ||
      track.keyframes.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05)
    );
  }
  return true;
}

export function updateHooksEditability() {
  const editable = canEditHooksAtPlayhead();
  const intensityInput = el("hook-intensity");
  if (intensityInput) intensityInput.disabled = !editable;
  intensityInput?.closest(".global-intensity")?.classList.toggle("disabled", !editable);

  for (const cfg of HOOK_DEFS) {
    const input = el(`hook-${cfg.key}`);
    if (input) input.disabled = !editable;
    const item = el(`item-${cfg.key}`);
    if (item) {
      item.classList.toggle("disabled", !editable);
    }
  }

  for (const btnId of ["zero-hooks-btn", "randomize-btn", "chaos-btn"]) {
    const btn = el(btnId);
    if (btn) btn.disabled = !editable;
  }

  const easeSel = el("global-kf-ease");
  if (easeSel) {
    const target = getActiveKeyframeTarget();
    const hasKfs = Boolean(target && target.kfs.length >= 1);
    if (hasKfs) {
      const inRange = target.kind === "fx"
        ? state.playheadSec >= target.seg.start - 0.05 && state.playheadSec <= target.seg.end + 0.05
        : true;
      const localT = target.toLocal(state.playheadSec);
      const hasAt = inRange && target.kfs.some((k) => Math.abs(k.t - localT) <= 0.05);
      easeSel.disabled = !hasAt;
    } else {
      easeSel.disabled = false;
    }
  }

  const autoBtn = el("global-kf-auto-btn");
  if (autoBtn) {
    const autoOn = Boolean(state.autoGlobalKeyframe);
    autoBtn.classList.toggle("active", autoOn);
    autoBtn.setAttribute("aria-pressed", String(autoOn));
  }
}

export function flushPendingHooksUI() {
  if (!hooksDirtyWhileHidden) return;
  hooksDirtyWhileHidden = false;
  syncHooksUI(getActiveTargetHooks(), { force: true });
}

export function applySingleHookEdit(key, value) {
  const seg = getSelectedFxSegment();
  if (seg) {
    if (Array.isArray(seg.keyframes) && seg.keyframes.length >= 1) {
      if (state.playheadSec < seg.start - 0.05 || state.playheadSec > seg.end + 0.05) {
        showMissingKeyframeToast();
        return;
      }
      const localT = round2(clamp(state.playheadSec - seg.start, 0, Math.max(0, seg.end - seg.start)));
      let kf = seg.keyframes.find((k) => Math.abs(k.t - localT) <= 0.05);
      if (!kf) {
        if (!state.autoGlobalKeyframe) {
          showMissingKeyframeToast();
          return;
        }
        kf = {
          t: localT,
          ease: normalizeEase(state.defaultGlobalEase),
          hooks: cloneHooks(interpolateFxSegmentHooks(seg, state.playheadSec)),
        };
        seg.keyframes.push(kf);
        sortKeyframes(seg.keyframes);
        state.selectedKeyframe = { kind: "fx", segId: seg.id, t: kf.t, v2Id: null };
      }
      kf.hooks[key] = value;
      emit("render:fxTrack");
      updateGlobalKeyframeControlsState();
      return;
    }
    seg.hooks[key] = value;
    emit("render:fxTrack");
    emit("render:fxInspector");
    return;
  }
  const track = getActiveFxTrack();
  if (track && Array.isArray(track.keyframes) && track.keyframes.length >= 1) {
    const t = round2(clamp(state.playheadSec, 0, totalDuration()));
    let kf = track.keyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (!kf) {
      if (!state.autoGlobalKeyframe) {
        showMissingKeyframeToast();
        return;
      }
      kf = {
        t,
        ease: normalizeEase(state.defaultGlobalEase),
        hooks: cloneHooks(interpolateFxTrackHooks(track, t)),
      };
      track.keyframes.push(kf);
      sortKeyframes(track.keyframes);
      clearNonFxSelectionForTrackKeyframe();
      state.selectedKeyframe = { kind: "fx-track", trackId: track.id, t: kf.t, v2Id: null };
    }
    kf.hooks[key] = value;
    emit("render:fxTrack");
    updateGlobalKeyframeControlsState();
    return;
  }
  state.globalHooks[key] = value;
}

export function updateGlobalKeyframeDiamondsActive() {
  document.querySelectorAll(".fx-kf-diamond").forEach((node) => {
    const segId = Number(node.dataset.segId);
    const kfT = Number(node.dataset.kfT);
    const seg = Number.isFinite(segId)
      ? (state.segments || []).find((s) => s.id === segId)
      : null;
    const isActive = Boolean(
      seg &&
      Number.isFinite(kfT) &&
      Math.abs((seg.start + kfT) - state.playheadSec) <= 0.05,
    );
    node.classList.toggle("active", isActive);
  });
  document.querySelectorAll(".fx-track-kf-diamond").forEach((node) => {
    const kfT = Number(node.dataset.kfT);
    const isActive = Boolean(
      Number.isFinite(kfT) && Math.abs(kfT - state.playheadSec) <= 0.05,
    );
    node.classList.toggle("active", isActive);
  });
}

function findNearestKeyframeIn(kfs, t) {
  if (!Array.isArray(kfs) || kfs.length === 0) return null;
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
  const target = getActiveKeyframeTarget();
  const kfs = target ? target.kfs : [];
  const countEl = el("global-kf-count");
  if (countEl) countEl.textContent = `${kfs.length} kf`;
  const localT = target ? target.toLocal(state.playheadSec) : 0;
  const inRange = Boolean(
    target &&
      (target.kind !== "fx" ||
        (state.playheadSec >= target.seg.start - 0.05 && state.playheadSec <= target.seg.end + 0.05)),
  );
  const hasPrev = Boolean(target && kfs.some((k) => k.t < localT - 0.05));
  const hasNext = Boolean(target && kfs.some((k) => k.t > localT + 0.05));
  const hasAt = Boolean(target && inRange && kfs.some((k) => Math.abs(k.t - localT) <= 0.05));
  const prevBtn = el("global-kf-prev-btn");
  const addBtn = el("global-kf-add-btn");
  const nextBtn = el("global-kf-next-btn");
  const delBtn = el("global-kf-del-btn");
  if (prevBtn) prevBtn.disabled = !hasPrev;
  if (addBtn) addBtn.disabled = !target;
  if (nextBtn) nextBtn.disabled = !hasNext;
  if (delBtn) delBtn.disabled = !hasAt;
  const easeSel = el("global-kf-ease");
  if (easeSel) {
    const targetKf = target ? findNearestKeyframeIn(kfs, localT) : null;
    easeSel.value = targetKf ? normalizeEase(targetKf.ease) : normalizeEase(state.defaultGlobalEase);
  }
  updateHooksEditability();
}

export function toggleAutoGlobalKeyframe() {
  state.autoGlobalKeyframe = !state.autoGlobalKeyframe;
  updateGlobalKeyframeControlsState();
  updateHooksEditability();
  showToast(state.autoGlobalKeyframe ? "Auto-Key ON" : "Auto-Key OFF");
}

export function syncSlidersToPlayhead() {
  const target = getActiveKeyframeTarget();
  if (target && target.kfs.length >= 1) {
    const hooks =
      target.kind === "fx"
        ? interpolateFxSegmentHooks(target.seg, state.playheadSec)
        : interpolateFxTrackHooks(target.track, state.playheadSec);
    syncHooksUI(hooks);
  }
  updateGlobalKeyframeDiamondsActive();
  updateGlobalKeyframeControlsState();
}

function clearNonFxSelectionForTrackKeyframe() {
  if (state.selection && (state.selection.type !== null || state.selection.id !== null)) {
    state.selection = { type: null, id: null };
    updateHooksTargetUI();
    emit("render:inspector");
  }
}

export function addOrUpdateGlobalKeyframe() {
  const target = getActiveKeyframeTarget();
  if (!target) {
    showToast("No active FX target to add a keyframe");
    return;
  }
  const kfs = target.kfs;
  const localT = round2(clamp(target.toLocal(state.playheadSec), target.minT, target.maxT));
  pushHistory();
  let baseHooks;
  if (target.kind === "fx") {
    baseHooks =
      kfs.length === 0
        ? cloneHooks(target.seg.hooks)
        : cloneHooks(interpolateFxSegmentHooks(target.seg, target.toTimeline(localT)));
  } else {
    if (kfs.length === 0) {
      const anyOtherTrackHasKfs = (state.fxTracks || []).some(
        (tr) => tr.id !== target.track.id && Array.isArray(tr.keyframes) && tr.keyframes.length > 0,
      );
      baseHooks = anyOtherTrackHasKfs ? createDefaultHooks(1.0) : cloneHooks(state.globalHooks);
    } else {
      baseHooks = cloneHooks(interpolateFxTrackHooks(target.track, target.toTimeline(localT)));
    }
  }
  let kf = kfs.find((k) => Math.abs(k.t - localT) <= 0.05);
  if (kf) {
    kf.hooks = baseHooks;
  } else {
    kf = {
      t: localT,
      ease: normalizeEase(state.defaultGlobalEase),
      hooks: baseHooks,
    };
    kfs.push(kf);
    sortKeyframes(kfs);
  }
  if (target.kind === "fx") {
    state.selectedKeyframe = { kind: "fx", segId: target.seg.id, t: kf.t, v2Id: null };
  } else {
    clearNonFxSelectionForTrackKeyframe();
    state.selectedKeyframe = { kind: "fx-track", trackId: target.track.id, t: kf.t, v2Id: null };
  }
  emit("keyframe:navigated");
  emit("render:fxTrack");
  syncSlidersToPlayhead();
  emit("render:preview");
  scheduleAutosave();
}

export function deleteGlobalKeyframeAtPlayhead() {
  const target = getActiveKeyframeTarget();
  if (!target || target.kfs.length === 0) return;
  const localT = target.toLocal(state.playheadSec);
  const idx = target.kfs.findIndex((k) => Math.abs(k.t - localT) <= 0.05);
  if (idx < 0) return;
  pushHistory();
  const removed = target.kfs[idx];
  target.kfs.splice(idx, 1);
  if (
    state.selectedKeyframe &&
    Math.abs(state.selectedKeyframe.t - removed.t) <= 0.05 &&
    ((target.kind === "fx" &&
      state.selectedKeyframe.kind === "fx" &&
      state.selectedKeyframe.segId === target.seg.id) ||
      (target.kind === "fx-track" &&
        state.selectedKeyframe.kind === "fx-track" &&
        state.selectedKeyframe.trackId === target.track.id))
  ) {
    state.selectedKeyframe = null;
  }
  if (target.kfs.length === 0) {
    syncHooksUI(getActiveTargetHooks());
  } else {
    syncSlidersToPlayhead();
  }
  emit("render:fxTrack");
  updateGlobalKeyframeControlsState();
  emit("render:preview");
  scheduleAutosave();
}

export function jumpToGlobalKeyframe(dir) {
  let target = getActiveKeyframeTarget();
  if (target && target.kind === "fx" && target.kfs.length === 0) {
    const track = getActiveFxTrack();
    if (track && Array.isArray(track.keyframes) && track.keyframes.length > 0) {
      target = {
        kind: "fx-track",
        track,
        kfs: track.keyframes,
        toLocal: (t) => t,
        toTimeline: (lt) => lt,
        minT: 0,
        maxT: totalDuration(),
      };
    }
  }
  const kfs = target ? target.kfs : [];
  if (kfs.length === 0) return false;
  const localT = target.toLocal(state.playheadSec);
  let kf = null;
  if (dir < 0) {
    for (let i = kfs.length - 1; i >= 0; i--) {
      if (kfs[i].t < localT - 0.02) {
        kf = kfs[i];
        break;
      }
    }
    if (!kf) kf = kfs[0];
  } else {
    for (let i = 0; i < kfs.length; i++) {
      if (kfs[i].t > localT + 0.02) {
        kf = kfs[i];
        break;
      }
    }
    if (!kf) kf = kfs[kfs.length - 1];
  }
  if (!kf) return false;
  const targetTime = round2(target.toTimeline(kf.t));
  if (target.kind === "fx") {
    state.selectedKeyframe = { kind: "fx", segId: target.seg.id, t: kf.t, v2Id: null };
  } else {
    if (state.selection && (state.selection.type !== null || state.selection.id !== null)) {
      state.selection = { type: null, id: null };
    }
    updateHooksTargetUI();
    state.selectedKeyframe = { kind: "fx-track", trackId: target.track.id, t: kf.t, v2Id: null };
  }
  emit("keyframe:navigated");
  if (Math.abs(targetTime - state.playheadSec) <= 0.001) {
    emit("render:fxTrack");
    emit("render:inspector");
    return true;
  }
  emit("playhead:seek", targetTime);
  emit("render:all");
  return true;
}

export function loadHooksIntoUI(hooks, forceDisable = false) {
  const seg = getSelectedFxSegment();
  const src = cloneHooks(hooks);
  let uiHooks = src;
  if (seg) {
    if (Array.isArray(seg.keyframes) && seg.keyframes.length >= 1) {
      if (state.playheadSec < seg.start - 0.05 || state.playheadSec > seg.end + 0.05) {
        showMissingKeyframeToast();
        uiHooks = interpolateFxSegmentHooks(seg, state.playheadSec);
      } else {
        const localT = round2(clamp(state.playheadSec - seg.start, 0, Math.max(0, seg.end - seg.start)));
        let kf = seg.keyframes.find((k) => Math.abs(k.t - localT) <= 0.05);
        if (kf) {
          kf.hooks = cloneHooks(src);
        } else if (state.autoGlobalKeyframe) {
          kf = {
            t: localT,
            ease: normalizeEase(state.defaultGlobalEase),
            hooks: cloneHooks(src),
          };
          seg.keyframes.push(kf);
          sortKeyframes(seg.keyframes);
          state.selectedKeyframe = { kind: "fx", segId: seg.id, t: kf.t, v2Id: null };
        } else {
          showMissingKeyframeToast();
          uiHooks = interpolateFxSegmentHooks(seg, state.playheadSec);
        }
      }
    } else {
      seg.hooks.intensity = src.intensity;
      for (const cfg of HOOK_DEFS) {
        seg.hooks[cfg.key] = src[cfg.key];
      }
    }
  } else {
    const track = getActiveFxTrack();
    if (track && Array.isArray(track.keyframes) && track.keyframes.length >= 1) {
      const t = round2(clamp(state.playheadSec, 0, totalDuration()));
      let kf = track.keyframes.find((k) => Math.abs(k.t - t) <= 0.05);
      if (kf) {
        kf.hooks = cloneHooks(src);
      } else if (state.autoGlobalKeyframe) {
        kf = {
          t,
          ease: normalizeEase(state.defaultGlobalEase),
          hooks: cloneHooks(src),
        };
        track.keyframes.push(kf);
        sortKeyframes(track.keyframes);
        clearNonFxSelectionForTrackKeyframe();
        state.selectedKeyframe = { kind: "fx-track", trackId: track.id, t: kf.t, v2Id: null };
      } else {
        showMissingKeyframeToast();
        uiHooks = interpolateFxTrackHooks(track, state.playheadSec);
      }
    } else {
      state.globalHooks.intensity = src.intensity;
      for (const cfg of HOOK_DEFS) {
        state.globalHooks[cfg.key] = src[cfg.key];
      }
    }
  }
  syncHooksUI(uiHooks, { forceDisable });
  emit("render:fxTrack");
  emit("render:fxInspector");
  updateGlobalKeyframeControlsState();
  emit("render:preview");
}

export function markSelectedSegmentCustom() {
  const seg = getSelectedFxSegment();
  if (seg && seg.mode === "none") {
    seg.mode = "custom";
    emit("render:fxInspector");
    emit("render:fxTrack");
  }
}

export function zeroAllHooks() {
  if (!canEditHooksAtPlayhead()) return;
  pushHistory();
  const zero = createDefaultHooks(1.0);
  loadHooksIntoUI(zero);
  markSelectedSegmentCustom();
}

export function buildRandomHooks() {
  const next = createDefaultHooks(Number((0.7 + Math.random() * 0.8).toFixed(2)));
  const candidates = HOOK_DEFS.filter((c) => Number(c.default ?? 0) === 0 && Number(c.min ?? 0) >= 0);
  const shuffled = [...candidates].sort(() => Math.random() - 0.5);
  const activeCount = Math.min(candidates.length, 4 + Math.floor(Math.random() * 7));
  const activeKeys = new Set(shuffled.slice(0, activeCount).map((c) => c.key));
  for (const cfg of HOOK_DEFS) {
    if (activeKeys.has(cfg.key)) {
      next[cfg.key] = Number(Math.min(cfg.max, 0.15 + Math.random() * 0.6).toFixed(2));
    } else {
      next[cfg.key] = Number(cfg.default ?? 0);
    }
  }
  return next;
}

export function buildChaosHooks() {
  const next = createDefaultHooks(Number((1.0 + Math.random() * 1.4).toFixed(2)));
  for (const cfg of HOOK_DEFS) {
    if (Number(cfg.default ?? 0) === 0 && Number(cfg.min ?? 0) >= 0) {
      next[cfg.key] = Number(Math.min(cfg.max, 0.2 + Math.random() * 0.8).toFixed(2));
    } else {
      next[cfg.key] = Number(cfg.default ?? 0);
    }
  }
  return next;
}

export function randomizeHooks(chaos = false) {
  if (!canEditHooksAtPlayhead()) return;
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
      emit("render:preview");
    });
    intensityInput.addEventListener("dblclick", () => {
      if (!canEditHooksAtPlayhead()) return;
      pushHistory();
      setHookSliderValue("intensity", 1.0);
      applySingleHookEdit("intensity", 1.0);
      markSelectedSegmentCustom();
      emit("render:preview");
      showToast("Global Intensity reset to 1.00");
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
    if (cfg.live_fx || LIVE_FX_HOOK_KEYS.has(cfg.key)) {
      const tag = document.createElement("span");
      tag.className = "live-fx-tag";
      tag.textContent = "LIVE";
      tag.title = "Live preview supported";
      label.appendChild(tag);
    }

    const defVal = Number(cfg.default ?? 0);
    const out = document.createElement("output");
    out.id = `val-${cfg.key}`;
    out.textContent = defVal.toFixed(2);

    top.append(label, out);

    const input = document.createElement("input");
    input.type = "range";
    input.id = `hook-${cfg.key}`;
    input.min = String(cfg.min ?? 0);
    input.max = String(cfg.max);
    input.step = String(cfg.step ?? 0.01);
    input.value = String(defVal);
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
      item.classList.toggle("active", isHookActive(cfg, v));
      applySingleHookEdit(cfg.key, v);
      markSelectedSegmentCustom();
      updateHookCounts();
      if (state.hookFilter === "active") applyHookFilter();
      emit("render:fxTrack");
      scheduleAutosave();
      emit("render:preview");
    });

    input.addEventListener("dblclick", () => {
      if (!canEditHooksAtPlayhead(cfg.key)) return;
      pushHistory();
      setHookSliderValue(cfg.key, defVal);
      applySingleHookEdit(cfg.key, defVal);
      markSelectedSegmentCustom();
      updateHookCounts();
      if (state.hookFilter === "active") applyHookFilter();
      emit("render:fxTrack");
      scheduleAutosave();
      emit("render:preview");
      showToast(`${getHookLabel(cfg)} reset to ${defVal.toFixed(2)}`);
    });

    item.append(top, input);
    grid.appendChild(item);

    if (helpList) {
      const isLive = Boolean(cfg.live_fx || LIVE_FX_HOOK_KEYS.has(cfg.key));
      const hi = document.createElement("div");
      hi.className = "help-hook-item";
      hi.dataset.category = cfg.category;
      hi.dataset.live = isLive ? "1" : "0";
      hi.dataset.search = `${cfg.label} ${cfg.key} ${cfg.env} ${cfg.category} ${cfg.desc} ${isLive ? "live" : ""}`.toLowerCase();

      const topRow = document.createElement("div");
      topRow.className = "help-hook-top";

      const titleWrap = document.createElement("div");
      titleWrap.className = "help-hook-title";
      const strong = document.createElement("strong");
      strong.textContent = cfg.label;
      titleWrap.appendChild(strong);
      if (isLive) {
        const tag = document.createElement("span");
        tag.className = "live-fx-tag";
        tag.title = "Live preview supported";
        tag.textContent = "LIVE";
        titleWrap.appendChild(tag);
      }

      const catBadge = document.createElement("span");
      catBadge.className = "help-hook-cat";
      catBadge.textContent = cfg.category;

      topRow.append(titleWrap, catBadge);

      const metaRow = document.createElement("div");
      metaRow.className = "help-hook-meta";
      const envCode = document.createElement("code");
      envCode.textContent = cfg.env;
      const rangeSpan = document.createElement("span");
      rangeSpan.textContent = `def ${cfg.default.toFixed(2)} | ${cfg.min.toFixed(2)}..${cfg.max.toFixed(2)}`;
      metaRow.append(envCode, rangeSpan);

      const descDiv = document.createElement("div");
      descDiv.className = "meta-text";
      descDiv.textContent = cfg.desc;

      hi.append(topRow, metaRow, descDiv);
      helpList.appendChild(hi);
    }
  }

  updateHookCounts();
  applyHelpFilter();
}

export function setHelpSearch(query) {
  helpSearchQuery = String(query || "");
  applyHelpFilter();
}

export function setHelpHookCategory(category) {
  helpHookCategory = String(category || "all");
  applyHelpFilter();
}

export function applyHelpFilter() {
  const tabHelp = el("tab-help");
  if (!tabHelp) return;

  const q = helpSearchQuery.trim().toLowerCase();
  const clearBtn = el("help-search-clear");
  if (clearBtn) clearBtn.classList.toggle("hidden", !q);

  for (const card of tabHelp.querySelectorAll(".help-card")) {
    if (card.id === "help-sec-hooks") continue;
    const headingText = card.querySelector(".help-heading")?.textContent?.toLowerCase() || "";
    const headingMatches = Boolean(q && headingText.includes(q));
    const rows = card.querySelectorAll(".kbd-row, tbody tr");
    let visibleRows = 0;

    for (const row of rows) {
      const match = !q || headingMatches || (row.textContent || "").toLowerCase().includes(q);
      row.classList.toggle("hidden", !match);
      if (match) visibleRows += 1;
    }

    const showCard = !q || headingMatches || visibleRows > 0;
    card.classList.toggle("hidden", !showCard);
  }

  const helpList = el("help-hooks-list");
  if (helpList) {
    let visibleHooks = 0;
    for (const item of helpList.querySelectorAll(".help-hook-item")) {
      const catOk =
        helpHookCategory === "all" ||
        (helpHookCategory === "live"
          ? item.dataset.live === "1"
          : item.dataset.category === helpHookCategory);
      const searchOk = !q || (item.dataset.search || "").includes(q);
      const show = catOk && searchOk;
      item.classList.toggle("hidden", !show);
      if (show) visibleHooks += 1;
    }

    let emptyEl = helpList.querySelector(".help-empty-state");
    if (visibleHooks === 0 && helpList.querySelectorAll(".help-hook-item").length > 0) {
      if (!emptyEl) {
        emptyEl = document.createElement("div");
        emptyEl.className = "help-empty-state";
        emptyEl.textContent = "No matching hooks.";
        helpList.appendChild(emptyEl);
      }
      emptyEl.classList.remove("hidden");
    } else if (emptyEl) {
      emptyEl.classList.add("hidden");
    }
  }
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
      badge.style.borderColor = "";
      badge.style.color = "";
    }
    if (doneBtn) doneBtn.classList.remove("hidden");
    if (globalBtn) globalBtn.classList.remove("active");
  } else {
    const track = getActiveFxTrack();
    if (badge) {
      badge.textContent = track ? `Global · ${getFxTrackDisplayName(track)}` : "Global";
      badge.classList.remove("segment-mode");
      badge.style.borderColor = "";
      badge.style.color = "";
    }
    if (doneBtn) doneBtn.classList.add("hidden");
    if (globalBtn) globalBtn.classList.add("active");
  }
  updateHooksEditability();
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
  if (seg) emit("render:fxInspector");
  showToast(`Preset applied: ${p.label || name}`, "ok");
}

export function getEffectiveHooksAtTime(t) {
  const useHooksEl = el("use-hooks-input");
  if (!useHooksEl || !useHooksEl.checked) return null;
  const out = cloneHooks(state.globalHooks);

  const tracks = Array.isArray(state.fxTracks) ? state.fxTracks : [];
  if (!state.mutedTracks?.fx) {
    for (const track of tracks) {
      if (track.muted || !Array.isArray(track.keyframes) || track.keyframes.length === 0) continue;
      const th = interpolateFxTrackHooks(track, t);
      out.intensity = Math.max(Number(out.intensity) || 0, Number(th.intensity) || 0);
      for (const cfg of HOOK_DEFS) {
        const def = Number(cfg.default ?? 0);
        const cur = Number(out[cfg.key] ?? def);
        const tv = Number(th[cfg.key] ?? def);
        if (Math.abs(tv - def) > Math.abs(cur - def)) {
          out[cfg.key] = tv;
        }
      }
    }
  }
  const matching = state.mutedTracks?.fx
    ? []
    : (state.segments || []).filter((s) => {
        if (t < s.start || t > s.end) return false;
        const tr = tracks.find((track) => track.id === s.trackId);
        return !tr?.muted;
      });
  if (matching.some((s) => s.mode === "none")) {
    return createDefaultHooks(1.0);
  }
  for (const seg of matching) {
    let segHooks = null;
    if (seg.mode === "custom") {
      segHooks = interpolateFxSegmentHooks(seg, t);
    } else if (seg.mode === "preset" && seg.preset && state.presets?.[seg.preset]) {
      const p = state.presets[seg.preset];
      if (p.use_hooks === false) {
        return createDefaultHooks(1.0);
      }
      const rawIntensity = p.hooks
        ? (p.hooks.intensity !== undefined ? p.hooks.intensity : p.hooks.CORRU_INTENSITY)
        : undefined;
      segHooks = createDefaultHooks(rawIntensity !== undefined ? Number(rawIntensity) : 1.0);
      if (p.hooks) {
        for (const [k, v] of Object.entries(p.hooks)) {
          const normKey = k.replace(/^CORRU_/, "").toLowerCase();
          if (normKey in segHooks) segHooks[normKey] = Number(v);
        }
      }
      if (seg.intensity !== undefined && seg.intensity !== null) {
        segHooks.intensity = Number(seg.intensity);
      }
    }
    if (!segHooks) continue;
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
    let segHasActive = false;
    for (const [k, v] of Object.entries(segHooks)) {
      if (k === "intensity") continue;
      const cfg = HOOK_BY_KEY[k];
      const def = Number(cfg?.default ?? 0);
      const rawV = Number(v ?? def);
      const segVal = def + (rawV - def) * env;
      const devSeg = Math.abs(segVal - def);
      if (devSeg > 1e-4) {
        segHasActive = true;
        const curVal = Number(out[k] ?? def);
        if (devSeg > Math.abs(curVal - def)) {
          out[k] = segVal;
        }
      }
    }
    if (segHasActive && segHooks.intensity !== undefined) {
      out.intensity = Math.max(Number(out.intensity) || 0, Number(segHooks.intensity) || 0);
    }
  }
  return out;
}

export const getActiveHooksAtTime = getEffectiveHooksAtTime;
