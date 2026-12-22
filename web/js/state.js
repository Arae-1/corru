/**
 * Centralized application state, undo/redo history, sorted-on-write keyframe
 * interpolation, project payload serialization, state loading, and autosave.
 */

import { el, clamp, round2, showToast } from "./dom.js";
import { emit } from "./bus.js";
import {
  HOOK_DEFS,
  setHookSchema,
  loadHookSchema,
  loadFriendlyNamesPref,
  getElfModeLabel,
  getPresetLabel,
  updateFriendlyLabels,
  renderLibCheckboxes,
  getCheckedLibs,
  setCheckedLibs,
  syncHooksUI,
  updateRangePct,
  getSelectedFxSegment,
} from "./hooks.js";

export const UNDO_MAX = 50;
export const MAX_HISTORY = UNDO_MAX;
export const MIN_SEG_LEN = 0.05;
export const MIN_CLIP_LEN = 0.05;
export const CLIP_SPEED_MIN = 0.05;
export const CLIP_SPEED_MAX = 16.0;

export function normalizeClipSpeed(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 1.0;
  return round2(clamp(n, CLIP_SPEED_MIN, CLIP_SPEED_MAX));
}

export const AUDIO_TRACKS = ["a1", "a2", "a3"];
export const ALL_TRACKS = ["v2", "v1", "a1", "a2", "a3", "fx"];

export const VALID_EASES = ["linear", "ease_in", "ease_out", "hold"];
export const EASE_LABELS = {
  linear: "Linear",
  ease_in: "Ease In",
  ease_out: "Ease Out",
  hold: "Hold",
};

export const SNAP_STORAGE_KEY = "corru_snap";
export const LIVE_FX_STORAGE_KEY = "corru_live_fx";

function loadSnapPref() {
  try {
    const val = localStorage.getItem(SNAP_STORAGE_KEY);
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

function loadLiveFxPref() {
  try {
    const val = localStorage.getItem(LIVE_FX_STORAGE_KEY);
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

export function createDefaultHooks(intensity = 1.0) {
  const hooks = { intensity };
  for (const cfg of HOOK_DEFS) {
    hooks[cfg.key] = Number(cfg.default ?? 0);
  }
  return hooks;
}

export function cloneHooks(hooks) {
  const src = hooks || {};
  const out = { intensity: Number(src.intensity ?? 1.0) };
  for (const cfg of HOOK_DEFS) {
    const def = Number(cfg.default ?? 0);
    out[cfg.key] = Number(src[cfg.key] ?? def);
  }
  return out;
}

export function createDefaultFxTracks() {
  return [{ id: 1, name: "FX 1", muted: false, keyframes: [] }];
}

export function cloneFxTracks(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return createDefaultFxTracks();
  const out = tracks
    .filter((t) => t && typeof t === "object")
    .map((t, idx) => ({
      id: Number.isFinite(Number(t.id)) ? Number(t.id) : idx + 1,
      name: typeof t.name === "string" && t.name.trim() ? t.name : `FX ${idx + 1}`,
      muted: Boolean(t.muted),
      keyframes: cloneKeyframes(t.keyframes),
    }));
  return out.length > 0 ? out : createDefaultFxTracks();
}

export function createDefaultMutedTracks() {
  return { v2: false, v1: false, a1: false, a2: false, a3: false, fx: false };
}

export function isAudioTrack(track) {
  return AUDIO_TRACKS.includes(track);
}

export function getAudioTrackArray(track) {
  return isAudioTrack(track) ? state[track] : state.a1;
}

export function getAudioPreviewEl(track) {
  return el(`${track}-preview-audio`);
}

export function normalizeEase(ease) {
  const s = String(ease || "linear").trim().toLowerCase();
  return VALID_EASES.includes(s) ? s : "linear";
}

export function applyEase(u, ease) {
  const c = clamp(u, 0, 1);
  if (ease === "ease_in") return c * c;
  if (ease === "ease_out") return 1 - (1 - c) * (1 - c);
  if (ease === "hold") return c >= 0.9999 ? 1 : 0;
  return c;
}

/**
 * Sort a keyframe array in-place by `t` ascending.
 * Call this on every keyframe write so interpolation never needs to copy/sort.
 * @template {{ t: number }} T
 * @param {T[]} arr
 * @returns {T[]}
 */
export function sortKeyframes(arr) {
  if (!Array.isArray(arr)) return [];
  arr.sort((a, b) => a.t - b.t);
  return arr;
}

export function cloneKeyframes(kfs) {
  if (!Array.isArray(kfs)) return [];
  return sortKeyframes(
    kfs
      .filter((kf) => kf && typeof kf === "object")
      .map((kf) => ({
        t: round2(Math.max(0, Number(kf.t) || 0)),
        ease: normalizeEase(kf.ease),
        hooks: cloneHooks(kf.hooks),
      })),
  );
}

export function sortYtpMarkers() {
  if (!Array.isArray(state.ytpMarkers)) state.ytpMarkers = [];
  state.ytpMarkers.sort((a, b) => a.t - b.t);
  return state.ytpMarkers;
}

export function cloneYtpMarkers(markers) {
  if (!Array.isArray(markers)) return [];
  return markers
    .filter((m) => m && typeof m === "object" && Number.isFinite(Number(m.t)))
    .map((m) => ({
      id: Number.isFinite(Number(m.id)) ? Number(m.id) : state.nextId++,
      t: round2(Math.max(0, Number(m.t))),
    }))
    .sort((a, b) => a.t - b.t);
}

export function cloneV2Keyframes(kfs) {
  if (!Array.isArray(kfs)) return [];
  return sortKeyframes(
    kfs
      .filter((kf) => kf && typeof kf === "object")
      .map((kf) => ({
        t: round2(Math.max(0, Number(kf.t) || 0)),
        x: round2(clamp(Number(kf.x ?? 0.5), 0, 1)),
        y: round2(clamp(Number(kf.y ?? 0.5), 0, 1)),
        opacity: round2(clamp(Number(kf.opacity ?? 1), 0, 1)),
        ease: normalizeEase(kf.ease),
      })),
  );
}

export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|bmp|gif)$/i;

export function isImagePath(path) {
  return IMAGE_EXT_RE.test(String(path || ""));
}

export function normalizeCrashMode(mode) {
  return mode === "video" || mode === "audio" ? mode : "both";
}

export function normalizeCrashFields(c) {
  if (!c || typeof c !== "object") return c;
  const crashDurRaw = Number(c.crash_dur);
  const crashDur = Number.isFinite(crashDurRaw) && crashDurRaw > 0 ? clamp(crashDurRaw, 0, 30) : 0;
  const crashFragRaw = Number(c.crash_frag_ms);
  const crashFragMs = Number.isFinite(crashFragRaw) && crashFragRaw > 0 ? clamp(crashFragRaw, 1, 200) : 25;
  return {
    ...c,
    is_image: Boolean(c.is_image) || isImagePath(c.path),
    crash_dur: crashDur,
    crash_frag_ms: crashFragMs,
    crash_mode: normalizeCrashMode(c.crash_mode),
  };
}

export const MAX_CROP_SUM = 0.92;

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

export function normalizeClipCrop(clip) {
  let l = clamp(Number(clip?.crop_l) || 0, 0, MAX_CROP_SUM);
  let r = clamp(Number(clip?.crop_r) || 0, 0, MAX_CROP_SUM);
  let t = clamp(Number(clip?.crop_t) || 0, 0, MAX_CROP_SUM);
  let b = clamp(Number(clip?.crop_b) || 0, 0, MAX_CROP_SUM);
  if (l + r > MAX_CROP_SUM) {
    const s = MAX_CROP_SUM / (l + r);
    l *= s;
    r *= s;
  }
  if (t + b > MAX_CROP_SUM) {
    const s = MAX_CROP_SUM / (t + b);
    t *= s;
    b *= s;
  }
  return {
    crop_l: round4(l),
    crop_r: round4(r),
    crop_t: round4(t),
    crop_b: round4(b),
  };
}

export function hasCrop(clip) {
  const c = normalizeClipCrop(clip);
  return c.crop_l > 0.0005 || c.crop_r > 0.0005 || c.crop_t > 0.0005 || c.crop_b > 0.0005;
}

export function resetClipCrop(clip) {
  if (!clip || typeof clip !== "object") return;
  clip.crop_l = 0;
  clip.crop_r = 0;
  clip.crop_t = 0;
  clip.crop_b = 0;
}

export function cloneV1Clip(c) {
  return {
    ...normalizeCrashFields(c),
    ...normalizeClipCrop(c),
  };
}

export function cloneV2Clip(c) {
  return {
    ...normalizeCrashFields(c),
    ...normalizeClipCrop(c),
    keyframes: cloneV2Keyframes(c.keyframes),
  };
}

export function cloneSegment(s) {
  const defaultTrackId = state.fxTracks?.[0]?.id ?? 1;
  return {
    ...s,
    trackId: Number.isFinite(Number(s.trackId)) ? Number(s.trackId) : defaultTrackId,
    fade_in: Math.max(0, Number(s.fade_in) || 0),
    fade_out: Math.max(0, Number(s.fade_out) || 0),
    hooks: cloneHooks(s.hooks),
    keyframes: cloneKeyframes(s.keyframes),
  };
}

/**
 * Interpolate a V2 clip's transform at `localT`.
 * Assumes `clip.keyframes` is kept sorted via `sortKeyframes`.
 */
export function interpolateV2Transform(clip, localT) {
  const base = {
    x: clamp(Number(clip.x ?? 0.5), 0, 1),
    y: clamp(Number(clip.y ?? 0.5), 0, 1),
    opacity: clamp(Number(clip.opacity ?? 1), 0, 1),
  };
  const kfs = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  if (kfs.length === 0) return base;
  if (kfs.length === 1 || localT <= kfs[0].t) {
    return { x: kfs[0].x, y: kfs[0].y, opacity: kfs[0].opacity };
  }
  const last = kfs[kfs.length - 1];
  if (localT >= last.t) {
    return { x: last.x, y: last.y, opacity: last.opacity };
  }
  let a = kfs[0];
  let b = last;
  for (let i = 0; i < kfs.length - 1; i++) {
    if (localT >= kfs[i].t && localT <= kfs[i + 1].t) {
      a = kfs[i];
      b = kfs[i + 1];
      break;
    }
  }
  const span = b.t - a.t;
  if (span <= 1e-6) return { x: a.x, y: a.y, opacity: a.opacity };
  const alpha = applyEase(clamp((localT - a.t) / span, 0, 1), normalizeEase(a.ease));
  return {
    x: a.x + (b.x - a.x) * alpha,
    y: a.y + (b.y - a.y) * alpha,
    opacity: a.opacity + (b.opacity - a.opacity) * alpha,
  };
}

function interpolateKeyframesAt(kfs, localT) {
  if (kfs.length === 1) return kfs[0].hooks;
  if (localT <= kfs[0].t) return kfs[0].hooks;
  const last = kfs[kfs.length - 1];
  if (localT >= last.t) return last.hooks;
  let a = kfs[0];
  let b = last;
  for (let i = 0; i < kfs.length - 1; i++) {
    if (localT >= kfs[i].t && localT <= kfs[i + 1].t) {
      a = kfs[i];
      b = kfs[i + 1];
      break;
    }
  }
  const span = b.t - a.t;
  if (span <= 1e-6) return a.hooks;
  const alpha = applyEase(clamp((localT - a.t) / span, 0, 1), normalizeEase(a.ease));
  const intA = Number(a.hooks?.intensity ?? 1.0);
  const intB = Number(b.hooks?.intensity ?? 1.0);
  const out = { intensity: intA + (intB - intA) * alpha };
  for (const cfg of HOOK_DEFS) {
    const def = Number(cfg.default ?? 0);
    const va = Number(a.hooks?.[cfg.key] ?? def);
    const vb = Number(b.hooks?.[cfg.key] ?? def);
    out[cfg.key] = va + (vb - va) * alpha;
  }
  return out;
}

/**
 * Interpolate an FX segment's keyframes at `timelineT` (converted to segment-local time).
 * Assumes `seg.keyframes` is kept sorted via `sortKeyframes`.
 */
export function interpolateFxSegmentHooks(seg, timelineT) {
  if (!seg) return createDefaultHooks(1.0);
  const kfs = seg.keyframes;
  if (!Array.isArray(kfs) || kfs.length === 0) return seg.hooks;
  return interpolateKeyframesAt(kfs, timelineT - Number(seg.start || 0));
}

/**
 * Interpolate an FX track's keyframes at `timelineT`.
 * Returns `null` if the track has no keyframes.
 */
export function interpolateFxTrackHooks(track, timelineT) {
  if (!track || !Array.isArray(track.keyframes) || track.keyframes.length === 0) return null;
  return interpolateKeyframesAt(track.keyframes, timelineT);
}

export const EARRAPE_GAIN_MIN = 1.5;
export const EARRAPE_GAIN_MAX = 100.0;
export const EARRAPE_GAIN_DEFAULT = 6.0;

export function normalizeEarrapeGain(val) {
  if (val === undefined || val === null || val === "") return EARRAPE_GAIN_DEFAULT;
  const num = Number(val);
  return Number.isFinite(num)
    ? round2(clamp(num, EARRAPE_GAIN_MIN, EARRAPE_GAIN_MAX))
    : EARRAPE_GAIN_DEFAULT;
}

export function getEarrapeGain() {
  return normalizeEarrapeGain(state.ytp?.earrapeGain);
}

export function isEarrapeActive(clip) {
  if (!clip || clip.mute) return false;
  if (clip.earrape !== undefined && clip.earrape !== null) {
    return (Number(clip.earrape) || 0) > 0;
  }
  return Number(clip.volume ?? 1) >= 2.5;
}

export function toggleClipEarrape(clip, gain = getEarrapeGain()) {
  if (!clip) return;
  if (isEarrapeActive(clip)) {
    if (clip.earrape === undefined && Number(clip.volume ?? 1) >= 2.5) {
      clip.volume = 1.0;
    }
    clip.earrape = 0;
  } else {
    clip.earrape = normalizeEarrapeGain(gain);
    clip.mute = false;
  }
}

export const state = {
  presets: {},
  inputs: [],
  selectedMediaPath: null,
  elfModes: [],
  libs: [],
  busy: false,
  friendlyNames: loadFriendlyNamesPref(),
  hookFilter: "all",
  hookSearch: "",
  globalHooks: createDefaultHooks(1.0),
  fxTracks: createDefaultFxTracks(),
  activeFxTrackId: 1,
  fxTracksCollapsed: false,
  defaultGlobalEase: "linear",
  autoGlobalKeyframe: false,
  defaultV2Ease: "linear",
  v1: [],
  v2: [],
  a1: [],
  a2: [],
  a3: [],
  mutedTracks: createDefaultMutedTracks(),
  segments: [],
  ytpMarkers: [],
  ytp: { earrapeGain: EARRAPE_GAIN_DEFAULT },
  selection: { type: null, id: null },
  selectedKeyframe: null,
  lastClickedTrack: null,
  nextId: 1,
  playheadSec: 0,
  isPlaying: false,
  lastTickTs: null,
  pendingSeekOffset: null,
  pendingV2SeekOffset: null,
  pendingAudioSeekOffsets: { a1: null, a2: null, a3: null },
  previewRafId: null,
  canvasSnapGuide: null,
  syncAB: false,
  loop: false,
  zoom: 1.0,
  snap: loadSnapPref(),
  liveFx: loadLiveFxPref(),
  cropMode: null,
  dragState: null,
  draggingMedia: null,
  outputFilename: "",
  lastOutputFilename: "",
  activeTab: "transcode",
  lastFxDuration: 2.0,
  currentProjectName: "",
};

export const undoStack = [];
export const redoStack = [];

let autosaveTimer = null;
let autosaveDirty = false;
let isRestoring = false;
let autosaveReady = false;

export function setAutosaveReady(ready) {
  autosaveReady = Boolean(ready);
}

// --- Track Duration & Selection Helpers ---

export function v1EffDur(c) {
  const crashDur = Number(c.crash_dur) || 0;
  if (crashDur > 0) return Math.max(MIN_CLIP_LEN, crashDur);
  const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
  const mult = (c.pingpong ? 2 : 1) * (Number(c.repeat) || 1);
  const spd = normalizeClipSpeed(c.speed);
  return Math.max(MIN_CLIP_LEN, (seg * mult) / spd);
}

export function v2EffDur(c) {
  const crashDur = Number(c.crash_dur) || 0;
  if (crashDur > 0) return Math.max(MIN_CLIP_LEN, crashDur);
  const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
  const spd = normalizeClipSpeed(c.speed);
  return Math.max(MIN_CLIP_LEN, seg / spd);
}

export function a1EffDur(c) {
  const crashDur = Number(c.crash_dur) || 0;
  if (crashDur > 0) return Math.max(MIN_CLIP_LEN, crashDur);
  const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
  const mult = Math.max(1, Math.round(Number(c.repeat) || 1));
  const spd = normalizeClipSpeed(c.speed);
  return Math.max(MIN_CLIP_LEN, (seg * mult) / spd);
}

export function v1ClipStart(c) {
  return Math.max(0, Number(c.timeline_start) || 0);
}

export function v1ClipEnd(c) {
  return v1ClipStart(c) + v1EffDur(c);
}

export function sortV1() {
  state.v1.sort((a, b) => v1ClipStart(a) - v1ClipStart(b));
}

export function v1Duration() {
  return state.v1.reduce((m, c) => Math.max(m, v1ClipEnd(c)), 0);
}

export function totalDuration() {
  const d1 = v1Duration();
  const d2 = state.v2.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + v2EffDur(c)), 0);
  let dAudio = 0;
  for (const track of AUDIO_TRACKS) {
    const list = getAudioTrackArray(track);
    const d = list.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + a1EffDur(c)), 0);
    if (d > dAudio) dAudio = d;
  }
  return Math.max(d1, d2, dAudio);
}

export const getSequenceDuration = totalDuration;

export function getTimelineDuration() {
  return Math.max(1.0, totalDuration());
}

export function getSelectedItem() {
  const { type, id } = state.selection || {};
  if (!type || id === null || id === undefined) return null;
  if (type === "v1" || type === "seam") return state.v1.find((c) => c.id === id) || null;
  if (type === "v2") return state.v2.find((c) => c.id === id) || null;
  if (isAudioTrack(type)) return getAudioTrackArray(type).find((c) => c.id === id) || null;
  if (type === "fx") return state.segments.find((s) => s.id === id) || null;
  return null;
}

export function getActiveTrackClip(track, t = state.playheadSec) {
  if (track === "v1") {
    return state.v1.find((c) => t >= v1ClipStart(c) && t < v1ClipEnd(c)) || null;
  }
  if (track === "v2") {
    for (let i = state.v2.length - 1; i >= 0; i--) {
      const c = state.v2[i];
      const start = Number(c.timeline_start) || 0;
      const end = start + v2EffDur(c);
      if (t >= start && t < end) return c;
    }
    return null;
  }
  if (isAudioTrack(track)) {
    const list = getAudioTrackArray(track);
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i];
      const start = Number(c.timeline_start) || 0;
      const end = start + a1EffDur(c);
      if (t >= start && t < end) return c;
    }
    return null;
  }
  if (track === "fx") {
    return state.segments.find((s) => t >= s.start && t <= s.end) || null;
  }
  return null;
}

// --- Undo / Redo History ---

export function canUndo() {
  return undoStack.length > 0;
}

export function canRedo() {
  return redoStack.length > 0;
}

export function captureSnapshot() {
  const elfSel = el("elf-mode-select");
  const elfInt = el("elf-intensity-input");
  const codecSel = el("codec-select");
  const seedIn = el("seed-input");
  return {
    v1: state.v1.map(cloneV1Clip),
    v2: state.v2.map(cloneV2Clip),
    a1: state.a1.map(normalizeCrashFields),
    a2: state.a2.map(normalizeCrashFields),
    a3: state.a3.map(normalizeCrashFields),
    mutedTracks: { ...state.mutedTracks },
    fxTracks: cloneFxTracks(state.fxTracks),
    activeFxTrackId: state.activeFxTrackId,
    fxTracksCollapsed: Boolean(state.fxTracksCollapsed),
    segments: state.segments.map(cloneSegment),
    globalHooks: cloneHooks(state.globalHooks),
    ytpMarkers: cloneYtpMarkers(state.ytpMarkers),
    ytp: { earrapeGain: getEarrapeGain() },
    elfMode: elfSel ? elfSel.value : "none",
    elfIntensity: elfInt ? Number(elfInt.value) : 0.25,
    elfLibs: getCheckedLibs(),
    codec: codecSel ? codecSel.value : "libx264",
    seed: seedIn ? seedIn.value : "42",
    selected: { ...state.selection },
    nextId: state.nextId,
    currentProjectName: state.currentProjectName || "",
  };
}

export function restoreSnapshot(snap) {
  state.v1 = snap.v1.map(cloneV1Clip);
  state.v2 = snap.v2.map(cloneV2Clip);
  state.a1 = (snap.a1 || []).map((c) => ({ ...c }));
  state.a2 = (snap.a2 || []).map((c) => ({ ...c }));
  state.a3 = (snap.a3 || []).map((c) => ({ ...c }));
  state.mutedTracks = { ...createDefaultMutedTracks(), ...(snap.mutedTracks || {}) };
  state.fxTracks = cloneFxTracks(snap.fxTracks);
  const snapActiveFxId = Number(snap.activeFxTrackId);
  state.activeFxTrackId =
    Number.isFinite(snapActiveFxId) && state.fxTracks.some((t) => t.id === snapActiveFxId)
      ? snapActiveFxId
      : (state.fxTracks[0]?.id ?? 1);
  state.fxTracksCollapsed = Boolean(snap.fxTracksCollapsed);
  state.segments = (snap.segments || []).map(cloneSegment);
  state.globalHooks = cloneHooks(snap.globalHooks);
  state.ytpMarkers = cloneYtpMarkers(snap.ytpMarkers);
  if (snap.ytp) {
    state.ytp = { earrapeGain: normalizeEarrapeGain(snap.ytp.earrapeGain) };
  }
  state.selection = snap.selected ? { ...snap.selected } : { type: null, id: null };
  state.selectedKeyframe = null;
  let maxId = Math.max(state.nextId - 1, (snap.nextId || 1) - 1);
  for (const t of state.fxTracks) {
    if (t && typeof t.id === "number" && t.id > maxId) maxId = t.id;
  }
  state.nextId = maxId + 1;

  const elfSel = el("elf-mode-select");
  if (elfSel && snap.elfMode !== undefined) elfSel.value = snap.elfMode;
  const elfInt = el("elf-intensity-input");
  const elfVal = el("elf-intensity-val");
  if (elfInt && snap.elfIntensity !== undefined) {
    elfInt.value = String(snap.elfIntensity);
    if (elfVal) elfVal.textContent = Number(snap.elfIntensity).toFixed(2);
    updateRangePct(elfInt);
  }
  if (snap.elfLibs) setCheckedLibs(snap.elfLibs);
  const codecSel = el("codec-select");
  if (codecSel && snap.codec !== undefined) codecSel.value = snap.codec;
  const seedIn = el("seed-input");
  if (seedIn && snap.seed !== undefined) seedIn.value = String(snap.seed);
  state.currentProjectName = typeof snap.currentProjectName === "string" ? snap.currentProjectName : "";
  const projIn = el("project-name-input");
  if (projIn) projIn.value = state.currentProjectName || "";

  if (state.selection.type === "fx") {
    const seg = getSelectedFxSegment();
    syncHooksUI(seg ? interpolateFxSegmentHooks(seg, state.playheadSec) : state.globalHooks);
  } else {
    syncHooksUI(state.globalHooks);
  }
  emit("render:all");
}

export function updateHistoryButtons() {
  const undoOk = canUndo();
  const redoOk = canRedo();
  const uBtn = el("nle-undo-btn");
  const rBtn = el("nle-redo-btn");
  const muBtn = el("menu-undo-btn");
  const mrBtn = el("menu-redo-btn");
  if (uBtn) uBtn.disabled = !undoOk;
  if (rBtn) rBtn.disabled = !redoOk;
  if (muBtn) muBtn.disabled = !undoOk;
  if (mrBtn) mrBtn.disabled = !redoOk;
}

export function pushHistory() {
  undoStack.push(captureSnapshot());
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  redoStack.length = 0;
  updateHistoryButtons();
  scheduleAutosave();
}

export function undo() {
  if (undoStack.length === 0) return;
  redoStack.push(captureSnapshot());
  if (redoStack.length > UNDO_MAX) redoStack.shift();
  const snap = undoStack.pop();
  restoreSnapshot(snap);
  updateHistoryButtons();
  showToast("Undo");
}

export function redo() {
  if (redoStack.length === 0) return;
  undoStack.push(captureSnapshot());
  if (undoStack.length > UNDO_MAX) undoStack.shift();
  const snap = redoStack.pop();
  restoreSnapshot(snap);
  updateHistoryButtons();
  showToast("Redo");
}

// --- Clear Sequence (preserving commit b577f52) ---

export function clearSequence(cbs = {}) {
  const hasAudio = AUDIO_TRACKS.some((t) => state[t].length > 0);
  const hasTrackKfs = Array.isArray(state.fxTracks) && state.fxTracks.some((t) => Array.isArray(t.keyframes) && t.keyframes.length > 0);
  const hasGlobalHooks = HOOK_DEFS.some((cfg) => {
    const def = Number(cfg.default ?? 0);
    return Math.abs(Number(state.globalHooks?.[cfg.key] ?? def) - def) > 1e-4;
  });
  const hasMutedTrack = Object.values(state.mutedTracks || {}).some(Boolean);
  const elfSel = el("elf-mode-select");
  const hasElfMode = Boolean(elfSel && elfSel.value && elfSel.value !== "none");
  const hasProjectName = Boolean(state.currentProjectName || el("project-name-input")?.value?.trim());
  if (
    state.v1.length === 0 &&
    state.v2.length === 0 &&
    !hasAudio &&
    !hasTrackKfs &&
    state.segments.length === 0 &&
    state.ytpMarkers.length === 0 &&
    !hasGlobalHooks &&
    !hasMutedTrack &&
    !hasElfMode &&
    !hasProjectName
  ) {
    return;
  }
  pushHistory();
  state.v1 = [];
  state.v2 = [];
  for (const track of AUDIO_TRACKS) state[track] = [];
  state.fxTracks = createDefaultFxTracks();
  state.activeFxTrackId = 1;
  state.fxTracksCollapsed = false;
  state.segments = [];
  state.ytpMarkers = [];
  state.globalHooks = createDefaultHooks(1.0);
  state.selectedKeyframe = null;
  state.mutedTracks = createDefaultMutedTracks();
  state.selection = { type: null, id: null };
  state.playheadSec = 0;
  state.currentProjectName = "";
  const projIn = el("project-name-input");
  if (projIn) projIn.value = "";
  const presetSel = el("preset-select");
  if (presetSel) presetSel.value = "";
  if (elfSel && Array.from(elfSel.options).some((o) => o.value === "none")) {
    elfSel.value = "none";
  }
  const useHooksEl = el("use-hooks-input");
  if (useHooksEl) useHooksEl.checked = true;
  if (typeof cbs.syncHooksUI === "function") {
    cbs.syncHooksUI(state.globalHooks, { force: true });
  } else {
    syncHooksUI(state.globalHooks);
  }
  if (typeof cbs.renderAll === "function") {
    cbs.renderAll();
  } else {
    emit("render:all");
  }
}

// --- Project Payload & State Loading ---

export function buildProjectPayload() {
  const segs = state.segments.map(cloneSegment);
  const elfSel = el("elf-mode-select");
  const elfInt = el("elf-intensity-input");
  const codecSel = el("codec-select");
  const seedIn = el("seed-input");
  const useHooksIn = el("use-hooks-input");
  const sanitizeIn = el("sanitize-output-input");
  return {
    v1: state.v1.map(cloneV1Clip),
    v2: state.v2.map(cloneV2Clip),
    a1: state.a1.map(normalizeCrashFields),
    a2: state.a2.map(normalizeCrashFields),
    a3: state.a3.map(normalizeCrashFields),
    mutedTracks: { ...state.mutedTracks },
    fxTracks: cloneFxTracks(state.fxTracks),
    activeFxTrackId: state.activeFxTrackId,
    fxTracksCollapsed: Boolean(state.fxTracksCollapsed),
    segments: segs,
    fx: segs.map(cloneSegment),
    globalHooks: cloneHooks(state.globalHooks),
    ytpMarkers: cloneYtpMarkers(state.ytpMarkers),
    ytp: { earrapeGain: getEarrapeGain() },
    elfMode: elfSel ? elfSel.value : "none",
    elfIntensity: elfInt ? Number(elfInt.value) : 0.25,
    elfLibs: getCheckedLibs(),
    codec: codecSel ? codecSel.value : "libx264",
    seed: seedIn ? Number(seedIn.value || 42) : 42,
    useHooks: useHooksIn ? Boolean(useHooksIn.checked) : true,
    sanitize: sanitizeIn ? Boolean(sanitizeIn.checked) : false,
    duration: round2(totalDuration()),
  };
}

export function applyProjectPayload(proj, projectName = "", { pushUndo = true } = {}) {
  if (!proj || typeof proj !== "object") return;
  isRestoring = true;
  try {
    if (pushUndo) pushHistory();

    const validPaths = new Set((state.inputs || []).map((inp) => inp && inp.path).filter(Boolean));
    const filterClips = (list) =>
      Array.isArray(list)
        ? list
            .filter((c) => c && typeof c === "object" && validPaths.has(c.path))
            .map((c) => normalizeCrashFields(c))
        : [];

    const segsSrc = Array.isArray(proj.segments)
      ? proj.segments
      : Array.isArray(proj.fx)
      ? proj.fx
      : [];

    state.v1 = filterClips(proj.v1).map(cloneV1Clip);
    state.v2 = filterClips(proj.v2).map(cloneV2Clip);
    state.a1 = filterClips(proj.a1);
    state.a2 = filterClips(proj.a2);
    state.a3 = filterClips(proj.a3);
    state.mutedTracks = { ...createDefaultMutedTracks(), ...(proj.mutedTracks || proj.muted_tracks || {}) };
    state.fxTracks = cloneFxTracks(proj.fxTracks || proj.fx_tracks);
    const projActiveFxId = Number(proj.activeFxTrackId ?? proj.active_fx_track_id);
    state.activeFxTrackId =
      Number.isFinite(projActiveFxId) && state.fxTracks.some((t) => t.id === projActiveFxId)
        ? projActiveFxId
        : (state.fxTracks[0]?.id ?? 1);
    state.fxTracksCollapsed = Boolean(proj.fxTracksCollapsed ?? proj.fx_tracks_collapsed);
    state.segments = segsSrc.map(cloneSegment);
    state.globalHooks = cloneHooks(proj.globalHooks);
    state.ytpMarkers = cloneYtpMarkers(proj.ytpMarkers || proj.ytp_markers);
    state.ytp = { earrapeGain: normalizeEarrapeGain(proj.ytp?.earrapeGain ?? proj.earrapeGain) };
    state.selection = { type: null, id: null };

    let maxId = state.nextId - 1;
    for (const item of [...state.v1, ...state.v2, ...state.a1, ...state.a2, ...state.a3, ...state.segments, ...state.ytpMarkers, ...state.fxTracks]) {
      if (item && typeof item.id === "number" && item.id > maxId) maxId = item.id;
    }
    state.nextId = maxId + 1;

    const elfSel = el("elf-mode-select");
    if (elfSel && proj.elfMode !== undefined) elfSel.value = proj.elfMode;
    const elfInt = el("elf-intensity-input");
    const elfVal = el("elf-intensity-val");
    if (elfInt && proj.elfIntensity !== undefined) {
      elfInt.value = String(proj.elfIntensity);
      if (elfVal) elfVal.textContent = Number(proj.elfIntensity).toFixed(2);
      updateRangePct(elfInt);
    }
    if (Array.isArray(proj.elfLibs)) setCheckedLibs(proj.elfLibs);
    const codecSel = el("codec-select");
    if (codecSel && proj.codec !== undefined) codecSel.value = proj.codec;
    const seedIn = el("seed-input");
    if (seedIn && proj.seed !== undefined) seedIn.value = String(proj.seed);
    const useHooksIn = el("use-hooks-input");
    if (useHooksIn && proj.useHooks !== undefined) useHooksIn.checked = Boolean(proj.useHooks);
    const sanitizeIn = el("sanitize-output-input");
    if (sanitizeIn && proj.sanitize !== undefined) sanitizeIn.checked = Boolean(proj.sanitize);

    state.currentProjectName = typeof projectName === "string" ? projectName.trim() : "";
    const nameIn = el("project-name-input");
    if (state.currentProjectName && nameIn) {
      nameIn.value = state.currentProjectName;
    }

    syncHooksUI(state.globalHooks);
    emit("render:all");
    if (pushUndo) emit("tab:switch", "transcode");
  } finally {
    isRestoring = false;
  }
}

export function restoreProjectPayload(proj, projectName = "") {
  applyProjectPayload(proj, projectName, { pushUndo: true });
  scheduleAutosave();
}

/**
 * Apply `/api/state` data or fetch `/api/state` and populate UI/state.
 * Supports:
 *   loadState(dataObject, { selectedInput, autoPopulate })
 *   loadState(selectedInputString, autoPopulateBoolean)
 *   loadState()
 */
export async function loadState(dataOrSelectedInput, opts = {}) {
  let data = null;
  let selectedInput = null;
  let autoPopulate = true;

  if (dataOrSelectedInput && typeof dataOrSelectedInput === "object" && !Array.isArray(dataOrSelectedInput)) {
    data = dataOrSelectedInput;
    selectedInput = opts?.selectedInput ?? null;
    autoPopulate = opts?.autoPopulate ?? true;
  } else {
    selectedInput = typeof dataOrSelectedInput === "string" ? dataOrSelectedInput : null;
    if (typeof opts === "boolean") {
      autoPopulate = opts;
    } else if (opts && typeof opts === "object") {
      autoPopulate = opts.autoPopulate ?? true;
      if (opts.selectedInput) selectedInput = opts.selectedInput;
    }
    const res = await fetch("/api/state");
    data = await res.json();
  }

  if (!data || !data.ok) return;

  if (Array.isArray(data.hook_schema) && data.hook_schema.length > 0) {
    setHookSchema(data.hook_schema);
  } else if (HOOK_DEFS.length === 0) {
    await loadHookSchema();
  }

  state.presets = data.presets || {};
  state.inputs = data.inputs || [];
  state.elfModes = data.elf_modes || [];
  state.libs = data.libs || [];

  const presetSel = el("preset-select");
  if (presetSel) {
    const curPreset = presetSel.value;
    presetSel.innerHTML = '<option value="">-- custom --</option>';
    for (const name of Object.keys(state.presets)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = getPresetLabel(name);
      presetSel.appendChild(opt);
    }
    if (curPreset && state.presets[curPreset]) presetSel.value = curPreset;
  }

  const elfSel = el("elf-mode-select");
  if (elfSel) {
    const curElf = elfSel.value;
    elfSel.innerHTML = "";
    for (const m of state.elfModes) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = getElfModeLabel(m);
      elfSel.appendChild(opt);
    }
    if (curElf && state.elfModes.includes(curElf)) elfSel.value = curElf;
  }

  const libsList = el("elf-libs-list");
  if (libsList && libsList.children.length === 0) {
    renderLibCheckboxes(state.libs);
  }

  if (selectedInput) {
    state.selectedMediaPath = selectedInput;
  } else if (!state.selectedMediaPath && state.inputs.length > 0) {
    state.selectedMediaPath = state.inputs[0].path;
  }

  if (
    autoPopulate &&
    state.v1.length === 0 &&
    state.v2.length === 0 &&
    state.a1.length === 0 &&
    state.inputs.length > 0
  ) {
    const first = state.inputs[0];
    emit("clip:addV1", { path: first.path, duration: first.duration });
    const vid = el("source-video");
    const meta = el("source-meta");
    if (vid && first.url) {
      vid.src = first.url;
      if (meta) meta.textContent = `${first.name} \u00B7 ${(first.duration || 0).toFixed(2)}s`;
    }
  } else {
    emit("render:mediaBin");
  }

  updateFriendlyLabels();
}

// --- Debounced & Sync Autosave ---

export function scheduleAutosave() {
  if (!autosaveReady || isRestoring) return;
  autosaveDirty = true;
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    flushAutosave();
  }, 800);
}

export async function flushAutosave() {
  if (!autosaveReady || !autosaveDirty) return;
  autosaveDirty = false;
  try {
    await fetch("/api/autosave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ project: buildProjectPayload() }),
    });
  } catch {
    autosaveDirty = true;
  }
}

export async function loadAutosave(prefetchedData = undefined) {
  try {
    let data = prefetchedData;
    if (data === undefined) {
      const res = await fetch("/api/autosave", { cache: "no-store" });
      if (!res.ok) return;
      data = await res.json();
    }
    if (data && data.ok && data.project && typeof data.project === "object") {
      applyProjectPayload(data.project, "", { pushUndo: false });
      undoStack.length = 0;
      redoStack.length = 0;
    }
  } catch {
    // Ignore autosave load errors on startup
  }
}

export function saveAutosaveSync() {
  if (!autosaveReady || !autosaveDirty) return;
  if (autosaveTimer) {
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
  }
  autosaveDirty = false;
  const payload = JSON.stringify({ project: buildProjectPayload() });
  if (typeof navigator !== "undefined" && navigator.sendBeacon) {
    const blob = new Blob([payload], { type: "application/json" });
    navigator.sendBeacon("/api/autosave", blob);
  } else {
    fetch("/api/autosave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", saveAutosaveSync);
}
