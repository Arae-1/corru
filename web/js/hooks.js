/**
 * 34 corruption hook definitions, friendly-names toggle, hook rack UI,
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
  interpolateGlobalKeyframes,
  FX_RAMP_COLORS,
  interpolateFxRamp,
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

export function getSelectedFxRamp() {
  if (!Array.isArray(state.fxRamps)) return null;
  return state.selection.type === "ramp"
    ? state.fxRamps.find((r) => r.id === state.selection.id) || null
    : null;
}

export function addFxRamp({ name, hooks, initialValues } = {}) {
  pushHistory();
  if (!Array.isArray(state.fxRamps)) state.fxRamps = [];
  const rampHooks = Array.isArray(hooks) ? [...hooks] : [];
  const ramp = {
    id: state.nextId++,
    name: typeof name === "string" && name.trim()
      ? name.trim()
      : `Ramp ${String.fromCharCode(65 + (state.fxRamps.length % 26))}`,
    color: FX_RAMP_COLORS[state.fxRamps.length % FX_RAMP_COLORS.length],
    enabled: true,
    hooks: rampHooks,
    keyframes: [],
  };
  if (initialValues && typeof initialValues === "object") {
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    const values = {};
    for (const hk of rampHooks) {
      values[hk] = Number(initialValues[hk] ?? 0);
    }
    ramp.keyframes.push({
      t,
      ease: normalizeEase(state.defaultGlobalEase),
      values,
    });
  }
  state.fxRamps.push(ramp);
  state.fxRampsCollapsed = false;
  state.selection = { type: "ramp", id: ramp.id };
  if (ramp.keyframes.length > 0) {
    state.selectedKeyframe = { kind: "ramp", rampId: ramp.id, t: ramp.keyframes[0].t };
  }
  updateHooksTargetUI();
  syncHooksUI(getActiveTargetHooks());
  updateGlobalKeyframeControlsState();
  emit("render:fxTrack");
  emit("render:preview");
  scheduleAutosave();
  return ramp;
}

export function createFxRampFromActive() {
  const cur = getEffectiveHooksAtTime(state.playheadSec) || getActiveTargetHooks() || state.globalHooks;
  const activeKeys = [];
  const initialValues = {};
  for (const cfg of HOOK_DEFS) {
    const val = Number(cur?.[cfg.key]) || 0;
    if (val > 0) {
      activeKeys.push(cfg.key);
      initialValues[cfg.key] = val;
    }
  }
  if (activeKeys.length === 0) {
    const ramp = addFxRamp({ hooks: [] });
    showToast("Created empty ramp \u2014 click + on hooks to add to cluster");
    return ramp;
  }
  return addFxRamp({ hooks: activeKeys, initialValues });
}

export function deleteFxRamp(rampId) {
  if (!Array.isArray(state.fxRamps)) return;
  const idx = state.fxRamps.findIndex((r) => r.id === rampId);
  if (idx < 0) return;
  pushHistory();
  state.fxRamps.splice(idx, 1);
  if (state.selection.type === "ramp" && state.selection.id === rampId) {
    state.selection = { type: null, id: null };
  }
  if (state.selectedKeyframe && state.selectedKeyframe.kind === "ramp" && state.selectedKeyframe.rampId === rampId) {
    state.selectedKeyframe = null;
  }
  updateHooksTargetUI();
  syncHooksUI(getActiveTargetHooks());
  updateGlobalKeyframeControlsState();
  emit("render:all");
  scheduleAutosave();
}

export function toggleFxRampEnabled(rampId) {
  const ramp = Array.isArray(state.fxRamps) ? state.fxRamps.find((r) => r.id === rampId) : null;
  if (!ramp) return;
  pushHistory();
  ramp.enabled = !ramp.enabled;
  emit("render:fxTrack");
  emit("render:preview");
  scheduleAutosave();
}

export function renameFxRamp(rampId, newName) {
  const ramp = Array.isArray(state.fxRamps) ? state.fxRamps.find((r) => r.id === rampId) : null;
  if (!ramp) return;
  const trimmed = String(newName ?? "").trim();
  if (!trimmed) return;
  pushHistory();
  ramp.name = trimmed;
  updateHooksTargetUI();
  emit("render:fxTrack");
  scheduleAutosave();
}

export function toggleHookInSelectedRamp(hookKey) {
  const ramp = getSelectedFxRamp();
  if (!ramp) return;
  pushHistory();
  if (!Array.isArray(ramp.hooks)) ramp.hooks = [];
  if (!Array.isArray(ramp.keyframes)) ramp.keyframes = [];
  if (ramp.hooks.includes(hookKey)) {
    ramp.hooks = ramp.hooks.filter((k) => k !== hookKey);
    for (const kf of ramp.keyframes) {
      if (kf.values) delete kf.values[hookKey];
    }
  } else {
    ramp.hooks.push(hookKey);
    for (const kf of ramp.keyframes) {
      if (!kf.values) kf.values = {};
      kf.values[hookKey] = 0;
    }
  }
  syncSlidersToPlayhead();
  updateHooksEditability();
  emit("render:fxTrack");
  emit("render:preview");
  scheduleAutosave();
}

export function getActiveTargetHooks() {
  const seg = getSelectedFxSegment();
  if (seg) return seg.hooks;
  const ramp = getSelectedFxRamp();
  if (ramp) {
    return Object.assign(createDefaultHooks(1.0), interpolateFxRamp(ramp, state.playheadSec));
  }
  return Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1
    ? interpolateGlobalKeyframes(state.playheadSec)
    : state.globalHooks;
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
  updateHooksEditability();
}

export function canEditHooksAtPlayhead(hookKey = null) {
  if (getSelectedFxSegment()) return true;
  const ramp = getSelectedFxRamp();
  if (ramp) {
    const hooks = Array.isArray(ramp.hooks) ? ramp.hooks : [];
    if (hookKey !== null && hookKey !== undefined) {
      if (!hooks.includes(hookKey)) return false;
    } else if (hooks.length === 0) {
      return false;
    }
    const kfs = Array.isArray(ramp.keyframes) ? ramp.keyframes : [];
    if (kfs.length >= 1) {
      return Boolean(state.autoGlobalKeyframe) || kfs.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    }
    return Boolean(state.autoGlobalKeyframe);
  }
  if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
    if (state.autoGlobalKeyframe) return true;
    return state.globalKeyframes.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
  }
  return true;
}

export function updateHooksEditability() {
  const ramp = getSelectedFxRamp();
  const editable = canEditHooksAtPlayhead();
  const intensityEditable = ramp ? false : editable;
  const intensityInput = el("hook-intensity");
  if (intensityInput) intensityInput.disabled = !intensityEditable;
  intensityInput?.closest(".global-intensity")?.classList.toggle("disabled", !intensityEditable);

  for (const cfg of HOOK_DEFS) {
    const hookEditable = canEditHooksAtPlayhead(cfg.key);
    const input = el(`hook-${cfg.key}`);
    if (input) input.disabled = !hookEditable;
    const item = el(`item-${cfg.key}`);
    if (item) {
      item.classList.toggle("disabled", !hookEditable);
      const inCluster = Boolean(ramp && Array.isArray(ramp.hooks) && ramp.hooks.includes(cfg.key));
      item.classList.toggle("cluster-mode", Boolean(ramp));
      item.classList.toggle("in-cluster", inCluster);
      const clusterBtn = item.querySelector(".hook-cluster-btn");
      if (clusterBtn) {
        clusterBtn.classList.toggle("active", inCluster);
        clusterBtn.textContent = inCluster ? "\u2212" : "+";
        clusterBtn.setAttribute("aria-pressed", String(inCluster));
      }
    }
  }

  for (const btnId of ["zero-hooks-btn", "randomize-btn", "chaos-btn"]) {
    const btn = el(btnId);
    if (btn) btn.disabled = !editable;
  }

  const easeSel = el("global-kf-ease");
  if (easeSel) {
    const activeKfs = ramp
      ? (Array.isArray(ramp.keyframes) ? ramp.keyframes : [])
      : (Array.isArray(state.globalKeyframes) ? state.globalKeyframes : []);
    const hasKfs = activeKfs.length >= 1;
    const hasAt = hasKfs && activeKfs.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    easeSel.disabled = !getSelectedFxSegment() && hasKfs ? !hasAt : false;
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
    emit("render:fxTrack");
    emit("render:fxInspector");
    return;
  }
  const ramp = getSelectedFxRamp();
  if (ramp) {
    if (key === "intensity" || !Array.isArray(ramp.hooks) || !ramp.hooks.includes(key)) {
      return;
    }
    if (!Array.isArray(ramp.keyframes)) ramp.keyframes = [];
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    let kf = ramp.keyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (!kf) {
      if (!state.autoGlobalKeyframe) {
        showMissingKeyframeToast();
        return;
      }
      const interp = interpolateFxRamp(ramp, t);
      const values = {};
      for (const hk of ramp.hooks) {
        values[hk] = Number(interp[hk] ?? 0);
      }
      kf = {
        t,
        ease: normalizeEase(state.defaultGlobalEase),
        values,
      };
      ramp.keyframes.push(kf);
      sortKeyframes(ramp.keyframes);
      state.selectedKeyframe = { kind: "ramp", rampId: ramp.id, t: kf.t };
    }
    if (!kf.values) kf.values = {};
    kf.values[key] = value;
    emit("render:fxTrack");
    updateGlobalKeyframeControlsState();
    return;
  }
  if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    let kf = state.globalKeyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (!kf) {
      if (!state.autoGlobalKeyframe) {
        showMissingKeyframeToast();
        return;
      }
      kf = upsertGlobalKeyframeAt(t, interpolateGlobalKeyframes(t));
      state.selectedKeyframe = { kind: "global", t: kf.t, v2Id: null };
    }
    kf.hooks[key] = value;
    emit("render:fxTrack");
    updateGlobalKeyframeControlsState();
    return;
  }
  state.globalHooks[key] = value;
}

export function updateGlobalKeyframeDiamondsActive() {
  const track = el("nle-gfx-track");
  if (track) {
    track.querySelectorAll(".fx-kf-diamond").forEach((node) => {
      const kfT = Number(node.dataset.kfT);
      node.classList.toggle("active", Number.isFinite(kfT) && Math.abs(kfT - state.playheadSec) <= 0.05);
    });
  }
  document.querySelectorAll(".ramp-kf-diamond").forEach((node) => {
    const kfT = Number(node.dataset.kfT);
    node.classList.toggle("active", Number.isFinite(kfT) && Math.abs(kfT - state.playheadSec) <= 0.05);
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

export function findNearestGlobalKeyframe(t) {
  const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  return findNearestKeyframeIn(kfs, t);
}

export function updateGlobalKeyframeControlsState() {
  const ramp = getSelectedFxRamp();
  const kfs = ramp
    ? (Array.isArray(ramp.keyframes) ? ramp.keyframes : [])
    : (Array.isArray(state.globalKeyframes) ? state.globalKeyframes : []);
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
    const targetKf = findNearestKeyframeIn(kfs, state.playheadSec);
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
  const seg = getSelectedFxSegment();
  const ramp = !seg ? getSelectedFxRamp() : null;
  if (ramp) {
    syncHooksUI(getActiveTargetHooks());
  } else if (!seg && Array.isArray(state.globalKeyframes) && state.globalKeyframes.length > 0) {
    syncHooksUI(interpolateGlobalKeyframes(state.playheadSec));
  }
  updateGlobalKeyframeDiamondsActive();
  updateGlobalKeyframeControlsState();
}

export function addOrUpdateGlobalKeyframe() {
  const dur = Math.max(0, totalDuration());
  const t = round2(clamp(state.playheadSec, 0, dur));
  const ramp = getSelectedFxRamp();
  if (ramp) {
    if (!Array.isArray(ramp.hooks)) ramp.hooks = [];
    if (!Array.isArray(ramp.keyframes)) ramp.keyframes = [];
    pushHistory();
    const interp = interpolateFxRamp(ramp, t);
    let kf = ramp.keyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (kf) {
      if (!kf.values) kf.values = {};
      for (const hk of ramp.hooks) {
        kf.values[hk] = Number(interp[hk] ?? kf.values[hk] ?? 0);
      }
    } else {
      const values = {};
      for (const hk of ramp.hooks) {
        values[hk] = Number(interp[hk] ?? 0);
      }
      kf = {
        t,
        ease: normalizeEase(state.defaultGlobalEase),
        values,
      };
      ramp.keyframes.push(kf);
      sortKeyframes(ramp.keyframes);
    }
    state.selectedKeyframe = { kind: "ramp", rampId: ramp.id, t: kf.t };
    emit("render:fxTrack");
    syncSlidersToPlayhead();
    emit("render:preview");
    scheduleAutosave();
    return;
  }
  pushHistory();
  const baseHooks = state.globalKeyframes.length === 0 ? state.globalHooks : interpolateGlobalKeyframes(t);
  const kf = upsertGlobalKeyframeAt(t, baseHooks);
  state.selectedKeyframe = { kind: "global", t: kf.t, v2Id: null };
  if (state.selection.type === "fx") {
    state.selection = { type: null, id: null };
    updateHooksTargetUI();
    emit("render:inspector");
  }
  emit("render:fxTrack");
  syncSlidersToPlayhead();
  emit("render:preview");
  scheduleAutosave();
}

export function deleteGlobalKeyframeAtPlayhead() {
  const ramp = getSelectedFxRamp();
  if (ramp) {
    if (!Array.isArray(ramp.keyframes) || ramp.keyframes.length === 0) return;
    const idx = ramp.keyframes.findIndex((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    if (idx < 0) return;
    pushHistory();
    ramp.keyframes.splice(idx, 1);
    if (
      state.selectedKeyframe &&
      state.selectedKeyframe.kind === "ramp" &&
      state.selectedKeyframe.rampId === ramp.id &&
      Math.abs(state.selectedKeyframe.t - state.playheadSec) <= 0.05
    ) {
      state.selectedKeyframe = null;
    }
    syncSlidersToPlayhead();
    emit("render:fxTrack");
    updateGlobalKeyframeControlsState();
    emit("render:preview");
    scheduleAutosave();
    return;
  }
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
  emit("render:fxTrack");
  updateGlobalKeyframeControlsState();
  emit("render:preview");
  scheduleAutosave();
}

export function jumpToGlobalKeyframe(dir) {
  const ramp = getSelectedFxRamp();
  const kfs = ramp
    ? (Array.isArray(ramp.keyframes) ? ramp.keyframes : [])
    : (Array.isArray(state.globalKeyframes) ? state.globalKeyframes : []);
  if (kfs.length === 0) return false;
  let target = null;
  if (dir < 0) {
    for (let i = kfs.length - 1; i >= 0; i--) {
      if (kfs[i].t < state.playheadSec - 0.02) {
        target = kfs[i];
        break;
      }
    }
    if (!target) target = kfs[0];
  } else {
    for (let i = 0; i < kfs.length; i++) {
      if (kfs[i].t > state.playheadSec + 0.02) {
        target = kfs[i];
        break;
      }
    }
    if (!target) target = kfs[kfs.length - 1];
  }
  if (!target) return false;
  if (Math.abs(target.t - state.playheadSec) <= 0.001) return false;
  emit("playhead:seek", target.t);
  emit("render:all");
  return true;
}

export function loadHooksIntoUI(hooks, forceDisable = false) {
  const seg = getSelectedFxSegment();
  const ramp = !seg ? getSelectedFxRamp() : null;
  const src = cloneHooks(hooks);
  let uiHooks = src;
  if (seg) {
    seg.hooks.intensity = src.intensity;
    for (const cfg of HOOK_DEFS) {
      seg.hooks[cfg.key] = src[cfg.key];
    }
  } else if (ramp) {
    if (!Array.isArray(ramp.hooks)) ramp.hooks = [];
    if (!Array.isArray(ramp.keyframes)) ramp.keyframes = [];
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    let kf = ramp.keyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (kf) {
      if (!kf.values) kf.values = {};
      for (const hk of ramp.hooks) {
        kf.values[hk] = Number(src[hk] ?? 0);
      }
    } else if (state.autoGlobalKeyframe && ramp.hooks.length > 0) {
      const values = {};
      for (const hk of ramp.hooks) {
        values[hk] = Number(src[hk] ?? 0);
      }
      kf = {
        t,
        ease: normalizeEase(state.defaultGlobalEase),
        values,
      };
      ramp.keyframes.push(kf);
      sortKeyframes(ramp.keyframes);
      state.selectedKeyframe = { kind: "ramp", rampId: ramp.id, t: kf.t };
    } else {
      showMissingKeyframeToast();
    }
    uiHooks = Object.assign(createDefaultHooks(1.0), interpolateFxRamp(ramp, state.playheadSec));
  } else if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    let kf = state.globalKeyframes.find((k) => Math.abs(k.t - t) <= 0.05);
    if (kf) {
      kf.hooks = cloneHooks(src);
    } else if (state.autoGlobalKeyframe) {
      kf = upsertGlobalKeyframeAt(t, src);
      state.selectedKeyframe = { kind: "global", t: kf.t, v2Id: null };
    } else {
      showMissingKeyframeToast();
      uiHooks = interpolateGlobalKeyframes(state.playheadSec);
    }
  } else {
    state.globalHooks.intensity = src.intensity;
    for (const cfg of HOOK_DEFS) {
      state.globalHooks[cfg.key] = src[cfg.key];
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
      if (!canEditHooksAtPlayhead() || getSelectedFxRamp()) return;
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

    const clusterBtn = document.createElement("button");
    clusterBtn.type = "button";
    clusterBtn.className = "hook-cluster-btn";
    clusterBtn.dataset.hookCluster = cfg.key;
    clusterBtn.title = "Include/exclude hook in selected ramp cluster";
    clusterBtn.textContent = "+";
    clusterBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      toggleHookInSelectedRamp(cfg.key);
    });

    const out = document.createElement("output");
    out.id = `val-${cfg.key}`;
    out.textContent = "0.00";

    top.append(label, clusterBtn, out);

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
      emit("render:fxTrack");
      scheduleAutosave();
      emit("render:preview");
    });

    input.addEventListener("dblclick", () => {
      if (!canEditHooksAtPlayhead(cfg.key)) return;
      pushHistory();
      setHookSliderValue(cfg.key, 0);
      applySingleHookEdit(cfg.key, 0);
      markSelectedSegmentCustom();
      updateHookCounts();
      if (state.hookFilter === "active") applyHookFilter();
      emit("render:fxTrack");
      scheduleAutosave();
      emit("render:preview");
      showToast(`${getHookLabel(cfg)} reset to 0.00`);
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
  const ramp = !seg ? getSelectedFxRamp() : null;
  const badge = el("hooks-target-badge");
  const doneBtn = el("hooks-done-btn");
  const globalBtn = el("nle-global-btn");
  const grid = el("hook-sliders");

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
    if (grid) grid.classList.remove("ramp-cluster-mode");
  } else if (ramp) {
    if (badge) {
      badge.textContent = ramp.name;
      badge.classList.add("segment-mode");
      badge.style.borderColor = ramp.color || "";
      badge.style.color = ramp.color || "";
    }
    if (doneBtn) doneBtn.classList.remove("hidden");
    if (globalBtn) globalBtn.classList.remove("active");
    if (grid) grid.classList.add("ramp-cluster-mode");
  } else {
    if (badge) {
      badge.textContent = "Global";
      badge.classList.remove("segment-mode");
      badge.style.borderColor = "";
      badge.style.color = "";
    }
    if (doneBtn) doneBtn.classList.add("hidden");
    if (globalBtn) globalBtn.classList.add("active");
    if (grid) grid.classList.remove("ramp-cluster-mode");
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
  const out =
    Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1
      ? cloneHooks(interpolateGlobalKeyframes(t))
      : cloneHooks(state.globalHooks);

  for (const ramp of state.fxRamps || []) {
    if (!ramp || !ramp.enabled || !Array.isArray(ramp.keyframes) || ramp.keyframes.length === 0) continue;
    const rv = interpolateFxRamp(ramp, t);
    for (const k of ramp.hooks || []) {
      out[k] = Math.max(Number(out[k]) || 0, Number(rv[k]) || 0);
    }
  }

  const matching = (state.segments || []).filter((s) => t >= s.start && t <= s.end);
  if (matching.some((s) => s.mode === "none")) {
    return createDefaultHooks(1.0);
  }
  for (const seg of matching) {
    let segHooks = null;
    if (seg.mode === "custom") {
      segHooks = seg.hooks || {};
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
      const segVal = (Number(v) || 0) * env;
      if (segVal > 0) {
        segHasActive = true;
        out[k] = Math.max(Number(out[k]) || 0, segVal);
      }
    }
    if (segHasActive && segHooks.intensity !== undefined) {
      out.intensity = Math.max(Number(out.intensity) || 0, Number(segHooks.intensity) || 0);
    }
  }
  return out;
}

export const getActiveHooksAtTime = getEffectiveHooksAtTime;
