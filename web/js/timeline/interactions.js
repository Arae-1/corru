/**
 * Timeline interactions: event delegation on #nle-tracks-inner, cached bounding rects,
 * direct DOM updates during drag (committing state + inspector on single mouseup),
 * magnetic snap, cross-track drag, right-click context menu, splitClipAtTime, and autoYtpChop.
 */

import { el, clamp, round2, formatTimecode } from "../dom.js";
import {
  state,
  undoStack,
  redoStack,
  undo,
  redo,
  MIN_CLIP_LEN,
  MIN_SEG_LEN,
  AUDIO_TRACKS,
  ALL_TRACKS,
  VALID_EASES,
  EASE_LABELS,
  isAudioTrack,
  getAudioTrackArray,
  normalizeEase,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  sortYtpMarkers,
  totalDuration,
  getTimelineDuration,
  cloneHooks,
  cloneV2Clip,
  cloneV2Keyframes,
  interpolateGlobalKeyframes,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import {
  HOOK_DEFS,
  getSelectedFxSegment,
  syncHooksUI,
  updateHooksTargetUI,
  syncSlidersToPlayhead,
  addOrUpdateGlobalKeyframe,
  deleteGlobalKeyframeAtPlayhead,
  upsertGlobalKeyframeAt,
  updateGlobalKeyframeControlsState,
  zeroAllHooks,
  buildRandomHooks,
  buildChaosHooks,
  loadHooksIntoUI,
  markSelectedSegmentCustom,
} from "../hooks.js";
import { getInputMetaByPath } from "../projects.js";
import {
  getV1ClipWindow,
  getV1ClipAtTime,
  getV2ClipAtTime,
  getAudioClipAtTime,
  seekSequenceTo,
  syncSourcePreviewToPlayhead,
  syncAllTracksToPlayhead,
  renderPreviewFrame,
  updatePlayheadUI,
} from "../playback.js";
import {
  sortSegments,
  renderRuler,
  renderTimeline,
  renderV2Track,
  renderFxTrack,
  renderFxRampSvg,
  setTimelineZoom,
  formatKfTooltip,
  formatV2KfTooltip,
  resolveYtpMarkerPair,
} from "./render.js";

const CLIP_LANE_TRACKS = ["v2", "v1", "a1", "a2", "a3"];

const callbacks = {
  renderAll: () => {},
  renderInspector: () => {},
  renderV2Inspector: () => {},
  renderFxInspector: () => {},
  syncV2InspectorToPlayhead: () => {},
  upsertV2KeyframeAtPlayhead: () => {},
  addFxSegment: () => {},
  switchDockTab: () => {},
  closeAllMenus: () => {},
  applyLiveFxState: () => {},
  handleUpload: async () => {},
  uploadFiles: async () => {},
};

export function registerInteractionCallbacks(cbs) {
  Object.assign(callbacks, cbs);
}

// --- Clip Creation & Editing ---

export function makeBaseClipData(path, durationOverride = 0) {
  const meta = getInputMetaByPath(path);
  const maxDur = Math.max(MIN_CLIP_LEN, Number(durationOverride || (meta && meta.duration) || 3.0));
  const name = meta ? meta.name : path.split("/").pop();
  return {
    id: state.nextId++,
    path,
    name,
    maxDur,
    in_sec: 0,
    out_sec: round2(maxDur),
    speed: 1.0,
    volume: 1.0,
    reverse: false,
  };
}

export function addV1Clip(path, durationOverride = 0) {
  pushHistory();
  const base = makeBaseClipData(path, durationOverride);
  const timelineStart = state.v1.length === 0 ? 0 : round2(state.v1.reduce((m, c) => Math.max(m, v1ClipEnd(c)), 0));
  const clip = {
    ...base,
    timeline_start: timelineStart,
    repeat: 1,
    pingpong: false,
    flip_h: false,
    flip_v: false,
    mute: false,
    mosh_after: false,
    bloom: 0.75,
  };
  state.v1.push(clip);
  selectItem("v1", clip.id);
  callbacks.renderAll();
}

export function addV2Clip(path, timelineStart = 0, durationOverride = 0) {
  pushHistory();
  const base = makeBaseClipData(path, durationOverride);
  const clip = {
    ...base,
    timeline_start: round2(Math.max(0, timelineStart)),
    blend: "difference",
    opacity: 0.8,
    scale: 1.0,
    x: 0.5,
    y: 0.5,
    flip_h: false,
    flip_v: false,
    mute: true,
    keyframes: [],
  };
  state.v2.push(clip);
  selectItem("v2", clip.id);
  callbacks.renderAll();
}

export function addAudioClip(track, path, timelineStart = 0, durationOverride = 0) {
  if (!isAudioTrack(track)) return;
  pushHistory();
  const base = makeBaseClipData(path, durationOverride);
  const clip = {
    ...base,
    timeline_start: round2(Math.max(0, timelineStart)),
    mute: false,
  };
  getAudioTrackArray(track).push(clip);
  selectItem(track, clip.id);
  callbacks.renderAll();
}

function rippleShiftDownstreamV1(idx, shift, minCursor) {
  if (idx < 0 || Math.abs(shift) <= 0.001) return;
  let cursor = minCursor;
  for (let i = idx + 1; i < state.v1.length; i++) {
    const shifted = round2(Math.max(cursor, v1ClipStart(state.v1[i]) + shift));
    state.v1[i].timeline_start = shifted;
    cursor = shifted + v1EffDur(state.v1[i]);
  }
}

function computeSplitSrc(trackType, clip, relTimeline) {
  const speed = clamp(Number(clip.speed) || 1, 0.25, 4.0);
  const srcSpan = clip.out_sec - clip.in_sec;
  if (srcSpan < MIN_CLIP_LEN * 2) return null;

  if (trackType === "v1" && ((clip.repeat || 1) > 1 || clip.pingpong)) {
    const srcDist = relTimeline * speed;
    const passIdx = Math.floor(srcDist / srcSpan);
    const passOffset = clamp(srcDist - passIdx * srcSpan, MIN_CLIP_LEN, srcSpan - MIN_CLIP_LEN);
    const forward = clip.pingpong
      ? (passIdx % 2 === 0 ? !clip.reverse : Boolean(clip.reverse))
      : !clip.reverse;
    return forward
      ? round2(clamp(clip.in_sec + passOffset, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN))
      : round2(clamp(clip.out_sec - passOffset, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN));
  }
  const rawDelta = clamp(relTimeline * speed, MIN_CLIP_LEN, srcSpan - MIN_CLIP_LEN);
  return clip.reverse
    ? round2(clamp(clip.out_sec - rawDelta, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN))
    : round2(clamp(clip.in_sec + rawDelta, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN));
}

function splitV1ClipRaw(clip, t) {
  const win = getV1ClipWindow(clip.id);
  if (!win) return null;
  if (t <= win.start + MIN_CLIP_LEN || t >= win.end - MIN_CLIP_LEN) return null;
  const splitSrc = computeSplitSrc("v1", clip, t - win.start);
  if (splitSrc === null) return null;

  const idx = state.v1.findIndex((c) => c.id === clip.id);
  if (idx < 0) return null;
  const oldEnd = v1ClipEnd(clip);
  const right = {
    ...clip,
    id: state.nextId++,
    timeline_start: 0,
    in_sec: clip.reverse ? clip.in_sec : splitSrc,
    out_sec: clip.reverse ? splitSrc : clip.out_sec,
    repeat: 1,
    pingpong: false,
  };
  if (clip.reverse) {
    clip.in_sec = splitSrc;
  } else {
    clip.out_sec = splitSrc;
  }
  clip.repeat = 1;
  clip.pingpong = false;
  clip.mosh_after = false;

  const leftEnd = round2(v1ClipEnd(clip));
  right.timeline_start = leftEnd;
  const newRightEnd = round2(leftEnd + v1EffDur(right));
  rippleShiftDownstreamV1(idx, round2(newRightEnd - oldEnd), newRightEnd);

  state.v1.splice(idx + 1, 0, right);
  return right;
}

export function splitClipAtTime(trackType, clip, t) {
  let winStart = 0;
  let eff = 0;
  if (trackType === "v1") {
    const win = getV1ClipWindow(clip.id);
    if (!win) return false;
    winStart = win.start;
    eff = win.end - win.start;
  } else if (trackType === "v2") {
    winStart = Math.max(0, clip.timeline_start || 0);
    eff = v2EffDur(clip);
  } else if (isAudioTrack(trackType)) {
    winStart = Math.max(0, clip.timeline_start || 0);
    eff = a1EffDur(clip);
  } else {
    return false;
  }

  const winEnd = winStart + eff;
  if (t <= winStart + MIN_CLIP_LEN || t >= winEnd - MIN_CLIP_LEN) return false;

  const splitSrc = computeSplitSrc(trackType, clip, t - winStart);
  if (splitSrc === null) return false;

  pushHistory();

  if (trackType === "v1") {
    const right = splitV1ClipRaw(clip, t);
    if (!right) return false;
    selectItem("v1", right.id);
    callbacks.renderAll();
    return true;
  }

  const list = trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
  const right = {
    ...clip,
    id: state.nextId++,
    timeline_start: round2(t),
    in_sec: clip.reverse ? clip.in_sec : splitSrc,
    out_sec: clip.reverse ? splitSrc : clip.out_sec,
  };
  if (clip.reverse) {
    clip.in_sec = splitSrc;
  } else {
    clip.out_sec = splitSrc;
  }
  list.push(right);
  selectItem(trackType, right.id);
  callbacks.renderAll();
  return true;
}

export function splitAtPlayhead() {
  const dur = getTimelineDuration();
  const t = clamp(state.playheadSec, 0, dur);

  if (state.selection.type === "fx" || state.lastClickedTrack === "fx") {
    const existing = state.segments.find((s) => t > s.start + MIN_SEG_LEN && t < s.end - MIN_SEG_LEN);
    if (existing) {
      pushHistory();
      const splitT = round2(t);
      const right = {
        id: state.nextId++,
        start: splitT,
        end: existing.end,
        mode: existing.mode,
        fade_in: existing.fade_in || 0,
        fade_out: existing.fade_out || 0,
        hooks: cloneHooks(existing.hooks),
      };
      existing.end = splitT;
      state.segments.push(right);
      sortSegments();
      selectItem("fx", right.id);
      callbacks.renderAll();
      return;
    }
    if (state.lastClickedTrack === "fx") {
      callbacks.addFxSegment();
      return;
    }
  }

  const { type, id } = state.selection;
  if (type === "v1") {
    const c = state.v1.find((x) => x.id === id);
    if (c && splitClipAtTime("v1", c, t)) return;
  } else if (type === "v2") {
    const c = state.v2.find((x) => x.id === id);
    if (c && splitClipAtTime("v2", c, t)) return;
  } else if (isAudioTrack(type)) {
    const c = getAudioTrackArray(type).find((x) => x.id === id);
    if (c && splitClipAtTime(type, c, t)) return;
  }

  const v1Under = getV1ClipAtTime(t);
  if (v1Under && splitClipAtTime("v1", v1Under.clip, t)) return;

  const v2Under = getV2ClipAtTime(t);
  if (v2Under && splitClipAtTime("v2", v2Under, t)) return;

  for (const track of AUDIO_TRACKS) {
    const audioUnder = getAudioClipAtTime(track, t);
    if (audioUnder && splitClipAtTime(track, audioUnder, t)) return;
  }

  const existingFx = state.segments.find((s) => t > s.start + MIN_SEG_LEN && t < s.end - MIN_SEG_LEN);
  if (existingFx) {
    pushHistory();
    const splitT = round2(t);
    const right = {
      id: state.nextId++,
      start: splitT,
      end: existingFx.end,
      mode: existingFx.mode,
      fade_in: existingFx.fade_in || 0,
      fade_out: existingFx.fade_out || 0,
      hooks: cloneHooks(existingFx.hooks),
    };
    existingFx.end = splitT;
    state.segments.push(right);
    sortSegments();
    selectItem("fx", right.id);
    callbacks.renderAll();
  }
}

function applyYtpModeToClip(clip, mode) {
  if (mode === "stutter3") {
    clip.repeat = (clip.repeat || 1) === 3 ? 1 : 3;
  } else if (mode === "stutter4") {
    clip.repeat = (clip.repeat || 1) === 4 ? 1 : 4;
  } else if (mode === "pingpong") {
    clip.pingpong = !clip.pingpong;
  } else if (mode === "reverse") {
    clip.reverse = !clip.reverse;
  } else if (mode === "earrape") {
    if ((clip.volume ?? 1) >= 2.5 && !clip.mute) {
      clip.volume = 1.0;
    } else {
      clip.volume = 3.0;
      clip.mute = false;
    }
  } else if (mode === "half") {
    clip.speed = (clip.speed ?? 1) <= 0.6 ? 1.0 : 0.5;
  } else if (mode === "fast") {
    clip.speed = (clip.speed ?? 1) >= 1.8 ? 1.0 : 2.0;
  } else if (mode === "fliph") {
    clip.flip_h = !clip.flip_h;
  } else if (mode === "mute") {
    clip.mute = !clip.mute;
  }
}

export function addYtpMarkerAt(t = state.playheadSec) {
  const dur = getTimelineDuration();
  const clampedT = round2(clamp(Number(t) || 0, 0, dur));
  const existing = state.ytpMarkers.find((m) => Math.abs(m.t - clampedT) <= 0.02);
  if (existing) {
    seekSequenceTo(existing.t);
    callbacks.renderAll();
    return existing;
  }
  pushHistory();
  const marker = { id: state.nextId++, t: clampedT };
  state.ytpMarkers.push(marker);
  sortYtpMarkers();
  callbacks.renderAll();
  scheduleAutosave();
  return marker;
}

export function deleteYtpMarker(id = null) {
  if (!Array.isArray(state.ytpMarkers) || state.ytpMarkers.length === 0) return false;
  let targetIdx = -1;
  if (id !== null && id !== undefined) {
    targetIdx = state.ytpMarkers.findIndex((m) => m.id === id);
  } else {
    let bestDist = Infinity;
    for (let i = 0; i < state.ytpMarkers.length; i++) {
      const dist = Math.abs(state.ytpMarkers[i].t - state.playheadSec);
      if (dist < bestDist) {
        bestDist = dist;
        targetIdx = i;
      }
    }
  }
  if (targetIdx < 0) return false;
  pushHistory();
  state.ytpMarkers.splice(targetIdx, 1);
  callbacks.renderAll();
  scheduleAutosave();
  return true;
}

export function deleteYtpMarkerAtPlayhead() {
  if (!Array.isArray(state.ytpMarkers) || state.ytpMarkers.length === 0) return false;
  let best = null;
  let bestDist = Infinity;
  for (const m of state.ytpMarkers) {
    const dist = Math.abs(m.t - state.playheadSec);
    if (dist < bestDist) {
      bestDist = dist;
      best = m;
    }
  }
  if (!best || bestDist > 0.1) return false;
  return deleteYtpMarker(best.id);
}

export function clearYtpMarkers() {
  if (!Array.isArray(state.ytpMarkers) || state.ytpMarkers.length === 0) return false;
  pushHistory();
  state.ytpMarkers = [];
  callbacks.renderAll();
  scheduleAutosave();
  return true;
}

export function jumpToYtpMarker(dir) {
  const markers = state.ytpMarkers;
  if (!Array.isArray(markers) || markers.length === 0) return false;
  let target = null;
  if (dir < 0) {
    for (let i = markers.length - 1; i >= 0; i--) {
      if (markers[i].t < state.playheadSec - 0.02) {
        target = markers[i];
        break;
      }
    }
    if (!target) target = markers[0];
  } else {
    for (let i = 0; i < markers.length; i++) {
      if (markers[i].t > state.playheadSec + 0.02) {
        target = markers[i];
        break;
      }
    }
    if (!target) target = markers[markers.length - 1];
  }
  if (!target) return false;
  seekSequenceTo(target.t);
  callbacks.renderAll();
  return true;
}

export function applyYtpRange(tStart, tEnd, mode) {
  const a = round2(Math.min(Number(tStart) || 0, Number(tEnd) || 0));
  const b = round2(Math.max(Number(tStart) || 0, Number(tEnd) || 0));
  if (b - a < 0.03) return false;

  const mid = (a + b) / 2;
  const hit = getV1ClipAtTime(mid) || getV1ClipAtTime(a);
  const clip = hit?.clip || null;
  if (!clip) return false;

  const win = getV1ClipWindow(clip.id);
  if (!win) return false;

  const clipStart = win.start;
  const clipEnd = win.end;
  const sliceStart = round2(clamp(a, clipStart, clipEnd));
  const sliceEnd = round2(clamp(b, clipStart, clipEnd));
  if (sliceEnd - sliceStart < 0.03) return false;

  pushHistory();

  let target = clip;
  if (sliceStart > clipStart + 0.03) {
    const right = splitV1ClipRaw(target, sliceStart);
    if (right) target = right;
  }
  const targetWin = getV1ClipWindow(target.id);
  if (targetWin && sliceEnd < targetWin.end - 0.03) {
    splitV1ClipRaw(target, sliceEnd);
  }

  if (mode !== "split") {
    const idx = state.v1.findIndex((c) => c.id === target.id);
    const oldEnd = v1ClipEnd(target);
    applyYtpModeToClip(target, mode);
    const newEnd = v1ClipEnd(target);
    rippleShiftDownstreamV1(idx, round2(newEnd - oldEnd), newEnd);
  }

  selectItem("v1", target.id);
  state.playheadSec = v1ClipStart(target);
  syncSourcePreviewToPlayhead(true);
  callbacks.renderAll();
  return true;
}

export function applyYtpSnippetAtPlayhead(mode, windowSec = 0.25) {
  if (el("ytp-use-kf-range")?.checked) {
    const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
    if (kA && kB && kB.t > kA.t) {
      if (applyYtpRange(kA.t, kB.t, mode)) return true;
    }
  }

  const sel = state.selection?.type === "v1"
    ? state.v1.find((c) => c.id === state.selection.id)
    : null;
  const hit = getV1ClipAtTime(state.playheadSec);
  const clip = sel || hit?.clip || state.v1[0] || null;
  if (!clip) return false;

  const win = getV1ClipWindow(clip.id);
  if (!win) return false;

  const clipStart = win.start;
  const clipEnd = win.end;
  const w = clamp(Number(windowSec) || 0.25, MIN_CLIP_LEN, 5.0);
  const basePassDur = (clip.out_sec - clip.in_sec) / (clip.speed || 1);
  const isStacked = (clip.repeat || 1) > 1 || Boolean(clip.pingpong);

  pushHistory();

  let target = clip;
  if (basePassDur > w + 0.06 && !isStacked) {
    const sliceStart = round2(clamp(state.playheadSec, clipStart, clipEnd - w));
    const sliceEnd = round2(Math.min(clipEnd, sliceStart + w));
    if (sliceStart > clipStart + MIN_CLIP_LEN) {
      const right = splitV1ClipRaw(target, sliceStart);
      if (right) target = right;
    }
    const targetWin = getV1ClipWindow(target.id);
    if (targetWin && sliceEnd < targetWin.end - MIN_CLIP_LEN) {
      splitV1ClipRaw(target, sliceEnd);
    }
  }

  const idx = state.v1.findIndex((c) => c.id === target.id);
  const oldEnd = v1ClipEnd(target);
  applyYtpModeToClip(target, mode);
  const newEnd = v1ClipEnd(target);
  rippleShiftDownstreamV1(idx, round2(newEnd - oldEnd), newEnd);

  selectItem("v1", target.id);
  state.playheadSec = v1ClipStart(target);
  callbacks.renderAll();
  syncSourcePreviewToPlayhead(true);
  return true;
}

function readYtpChopOptions(options) {
  const revEl = el("ytp-chop-reverse");
  const stutEl = el("ytp-chop-stutter");
  const shufEl = el("ytp-chop-shuffle");
  const reversePct = options?.reversePct ?? (revEl ? Number(revEl.value) : 35);
  const stutterPct = options?.stutterPct ?? (stutEl ? Number(stutEl.value) : 35);
  const shuffle = options?.shuffle ?? (shufEl ? shufEl.checked : true);
  return {
    reverseProb: clamp((Number.isFinite(reversePct) ? reversePct : 35) / 100, 0, 1),
    stutterProb: clamp((Number.isFinite(stutterPct) ? stutterPct : 35) / 100, 0, 1),
    shuffle: Boolean(shuffle),
  };
}

export function autoYtpChop(clipId, options = null) {
  if (state.v1.length === 0) return;
  const idx = clipId !== null && clipId !== undefined
    ? state.v1.findIndex((c) => c.id === clipId)
    : 0;
  const targetIdx = idx >= 0 ? idx : 0;
  const src = state.v1[targetIdx];
  const span = src.out_sec - src.in_sec;
  if (span < 0.25) return;

  const { reverseProb, stutterProb, shuffle } = readYtpChopOptions(options);
  const count = 5 + Math.floor(Math.random() * 3);
  const chunks = [];
  const speeds = [0.6, 0.75, 1.0, 1.25, 1.5, 1.8, 2.2];
  const maxMosh = 1 + Math.floor(Math.random() * 2);
  let moshCount = 0;

  let seqCursor = src.in_sec;
  const seqStep = span / count;

  for (let i = 0; i < count; i++) {
    let inSec;
    let outSec;
    if (shuffle) {
      const chunkLen = clamp(0.25 + Math.random() * 0.50, 0.25, Math.min(0.75, span));
      const maxStart = Math.max(src.in_sec, round2(src.out_sec - chunkLen));
      const startOffset = src.in_sec + Math.random() * (maxStart - src.in_sec);
      inSec = round2(startOffset);
      outSec = round2(Math.min(src.out_sec, inSec + chunkLen));
    } else {
      const chunkLen = clamp(seqStep, 0.20, Math.min(0.75, span));
      inSec = round2(seqCursor);
      outSec = round2(Math.min(src.out_sec, inSec + chunkLen));
      seqCursor = outSec;
    }
    if (outSec - inSec < 0.20) continue;

    const speed = speeds[Math.floor(Math.random() * speeds.length)];
    const repeat = Math.random() < stutterProb ? 2 : 1;
    const reverse = Math.random() < reverseProb;
    const flipH = Math.random() < 0.25;
    const moshAfter = moshCount < maxMosh && i < count - 1 && Math.random() < 0.35;
    if (moshAfter) moshCount++;

    chunks.push({
      id: 0,
      path: src.path,
      name: src.name,
      maxDur: src.maxDur,
      timeline_start: 0,
      in_sec: inSec,
      out_sec: outSec,
      speed,
      repeat,
      volume: src.volume,
      reverse,
      pingpong: Boolean(src.pingpong),
      flip_h: flipH,
      flip_v: Boolean(src.flip_v),
      mute: src.mute,
      mosh_after: moshAfter,
      bloom: Number.isFinite(Number(src.bloom)) ? clamp(Number(src.bloom), 0.1, 0.5) : 0.35,
    });
  }

  if (chunks.length === 0) return;

  pushHistory();
  const origEnd = v1ClipEnd(src);
  let cursor = v1ClipStart(src);
  for (const chunk of chunks) {
    chunk.id = state.nextId++;
    chunk.timeline_start = round2(cursor);
    cursor = round2(chunk.timeline_start + v1EffDur(chunk));
  }

  if (targetIdx < state.v1.length - 1) {
    const shift = round2(cursor - origEnd);
    rippleShiftDownstreamV1(targetIdx, shift, cursor);
  }

  chunks[chunks.length - 1].mosh_after = src.mosh_after;
  state.v1.splice(targetIdx, 1, ...chunks);
  selectItem("v1", chunks[0].id);
  state.playheadSec = chunks[0].timeline_start;
  callbacks.renderAll();
  syncSourcePreviewToPlayhead(true);
}

export function expandV1Repeats(clipId) {
  const targetIdx = state.v1.findIndex((c) => c.id === clipId);
  if (targetIdx < 0) return;
  const clip = state.v1[targetIdx];
  if (!((Number(clip.repeat) || 1) > 1 || clip.pingpong)) return;

  pushHistory();
  const passes = (clip.pingpong ? 2 : 1) * Math.max(1, Math.round(Number(clip.repeat) || 1));
  const unitDur = Math.max(
    MIN_CLIP_LEN,
    ((Number(clip.out_sec) || 0) - (Number(clip.in_sec) || 0)) / clamp(Number(clip.speed) || 1, 0.25, 4.0)
  );
  const baseStart = v1ClipStart(clip);
  const expanded = [];

  for (let i = 0; i < passes; i++) {
    expanded.push({
      id: state.nextId++,
      path: clip.path,
      name: clip.name,
      maxDur: clip.maxDur,
      timeline_start: round2(baseStart + i * unitDur),
      in_sec: clip.in_sec,
      out_sec: clip.out_sec,
      speed: clip.speed,
      repeat: 1,
      volume: clip.volume,
      reverse: clip.pingpong ? (i % 2 === 1 ? !clip.reverse : Boolean(clip.reverse)) : Boolean(clip.reverse),
      pingpong: false,
      flip_h: Boolean(clip.flip_h),
      flip_v: Boolean(clip.flip_v),
      mute: Boolean(clip.mute),
      mosh_after: i === passes - 1 ? Boolean(clip.mosh_after) : false,
      bloom: Number.isFinite(Number(clip.bloom)) ? clamp(Number(clip.bloom), 0.1, 0.5) : 0.35,
    });
  }

  state.v1.splice(targetIdx, 1, ...expanded);
  selectItem("v1", expanded[0].id);
  syncSourcePreviewToPlayhead(true);
  callbacks.renderAll();
  scheduleAutosave();
}

// --- Selection, Duplicate, Delete & Navigation ---

export function toggleMoshSeam() {
  if (state.v1.length < 2) return;
  let targetClip = null;
  const { type, id } = state.selection;
  if (type === "seam" || type === "v1") {
    const idx = state.v1.findIndex((c) => c.id === id);
    if (idx >= 0 && idx < state.v1.length - 1) {
      targetClip = state.v1[idx];
    } else if (idx === state.v1.length - 1) {
      targetClip = state.v1[idx - 1];
    }
  }
  if (!targetClip) {
    let bestDist = Infinity;
    for (let i = 0; i < state.v1.length - 1; i++) {
      const clipEnd = v1ClipEnd(state.v1[i]);
      const nextStart = v1ClipStart(state.v1[i + 1]);
      if (nextStart - clipEnd > 0.08) continue;
      const dist = Math.abs(clipEnd - state.playheadSec);
      if (dist < bestDist) {
        bestDist = dist;
        targetClip = state.v1[i];
      }
    }
  }
  if (!targetClip) return;
  pushHistory();
  targetClip.mosh_after = !targetClip.mosh_after;
  selectItem("seam", targetClip.id);
  callbacks.renderAll();
}

export function toggleReverseSelected() {
  const { type, id } = state.selection;
  if (!type || id === null) return;
  let clip = null;
  if (type === "v1") clip = state.v1.find((c) => c.id === id);
  else if (type === "v2") clip = state.v2.find((c) => c.id === id);
  else if (isAudioTrack(type)) clip = getAudioTrackArray(type).find((c) => c.id === id);
  if (!clip) return;
  pushHistory();
  clip.reverse = !clip.reverse;
  callbacks.renderAll();
}

export function toggleMuteSelected() {
  const { type, id } = state.selection;
  if (!type || id === null) return;
  let clip = null;
  if (type === "v1") clip = state.v1.find((c) => c.id === id);
  else if (type === "v2") clip = state.v2.find((c) => c.id === id);
  else if (isAudioTrack(type)) clip = getAudioTrackArray(type).find((c) => c.id === id);
  if (!clip) return;
  pushHistory();
  clip.mute = !clip.mute;
  callbacks.renderAll();
}

function toggleSelectedVideoFlag(prop) {
  const { type, id } = state.selection;
  if (!type || id === null) return;
  let clip = null;
  if (type === "v1") clip = state.v1.find((c) => c.id === id);
  else if (type === "v2") clip = state.v2.find((c) => c.id === id);
  if (!clip) return;
  pushHistory();
  clip[prop] = !clip[prop];
  callbacks.renderAll();
}

export function toggleFlipHSelected() {
  toggleSelectedVideoFlag("flip_h");
}

export function toggleFlipVSelected() {
  toggleSelectedVideoFlag("flip_v");
}

export function jumpToV1Clip(direction) {
  if (!state.v1.length) return;
  const sorted = [...state.v1].sort((a, b) => v1ClipStart(a) - v1ClipStart(b));
  const t = state.playheadSec;
  let target = null;
  if (direction < 0) {
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (v1ClipStart(sorted[i]) < t - 0.02) {
        target = sorted[i];
        break;
      }
    }
    if (!target) target = sorted[0];
  } else {
    for (let i = 0; i < sorted.length; i++) {
      if (v1ClipStart(sorted[i]) > t + 0.02) {
        target = sorted[i];
        break;
      }
    }
  }
  if (!target) return;
  selectItem("v1", target.id);
  seekSequenceTo(v1ClipStart(target));
}

function getSelectedItemWindow() {
  const { type, id } = state.selection || {};
  if (!type || id === null || id === undefined) return null;
  if (type === "v1") {
    const c = state.v1.find((x) => x.id === id);
    return c ? [v1ClipStart(c), v1ClipEnd(c)] : null;
  }
  if (type === "v2") {
    const c = state.v2.find((x) => x.id === id);
    if (!c) return null;
    const s = Math.max(0, Number(c.timeline_start) || 0);
    return [s, s + v2EffDur(c)];
  }
  if (isAudioTrack(type)) {
    const c = getAudioTrackArray(type).find((x) => x.id === id);
    if (!c) return null;
    const s = Math.max(0, Number(c.timeline_start) || 0);
    return [s, s + a1EffDur(c)];
  }
  if (type === "fx") {
    const seg = state.segments.find((x) => x.id === id);
    if (!seg) return null;
    return [Math.max(0, Number(seg.start) || 0), Math.max(0, Number(seg.end) || 0)];
  }
  if (type === "seam") {
    const c = state.v1.find((x) => x.id === id);
    if (!c) return null;
    const seamEnd = v1ClipEnd(c);
    return [seamEnd, seamEnd];
  }
  return null;
}

function findItemWindowAtTime(t) {
  const eps = 1e-6;
  const tracks = [
    state.v1.map((c) => [v1ClipStart(c), v1ClipEnd(c)]),
    state.v2.map((c) => {
      const s = Math.max(0, Number(c.timeline_start) || 0);
      return [s, s + v2EffDur(c)];
    }),
    ...AUDIO_TRACKS.map((track) =>
      getAudioTrackArray(track).map((c) => {
        const s = Math.max(0, Number(c.timeline_start) || 0);
        return [s, s + a1EffDur(c)];
      }),
    ),
    state.segments.map((seg) => [
      Math.max(0, Number(seg.start) || 0),
      Math.max(0, Number(seg.end) || 0),
    ]),
  ];
  for (const windows of tracks) {
    for (const [s, e] of windows) {
      if (t >= s - eps && t <= e + eps) return [s, e];
    }
  }
  return null;
}

export function jumpToCurrentItemEdge(which) {
  const t = state.playheadSec;
  const win = getSelectedItemWindow() || findItemWindowAtTime(t);
  let target = null;
  if (win) {
    target = which === "start" ? win[0] : win[1];
  } else {
    const pts = getSnapPoints({ playhead: true });
    let bestDist = Infinity;
    for (const p of pts) {
      const dist = Math.abs(p - t);
      if (dist < bestDist) {
        bestDist = dist;
        target = p;
      }
    }
  }
  if (target !== null && Number.isFinite(target)) {
    seekSequenceTo(target, state.isPlaying);
  }
}

export function selectItem(type, id) {
  state.selection = { type, id };
  state.selectedKeyframe = null;
  if (type === "v1" || type === "seam") state.lastClickedTrack = "v1";
  else if (type === "v2") state.lastClickedTrack = "v2";
  else if (isAudioTrack(type)) state.lastClickedTrack = type;
  else if (type === "fx") state.lastClickedTrack = "fx";

  if (type === "fx") {
    const seg = getSelectedFxSegment();
    if (seg) syncHooksUI(seg.hooks);
  } else {
    syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
  }
  updateHooksTargetUI();
  callbacks.renderInspector();
  renderTimeline();
  if (type === "fx") {
    callbacks.switchDockTab("hooks");
  }
}

export function duplicateSelected() {
  const { type, id } = state.selection;
  if (!type || id === null) return;
  if (type === "v1") {
    const idx = state.v1.findIndex((c) => c.id === id);
    if (idx < 0) return;
    pushHistory();
    const src = state.v1[idx];
    const srcEnd = round2(v1ClipEnd(src));
    const copyEff = v1EffDur(src);
    if (idx < state.v1.length - 1) {
      const nextStart = v1ClipStart(state.v1[idx + 1]);
      const gap = nextStart - srcEnd;
      if (gap < copyEff - 0.01) {
        const shift = round2(copyEff - gap);
        for (let i = idx + 1; i < state.v1.length; i++) {
          state.v1[i].timeline_start = round2(v1ClipStart(state.v1[i]) + shift);
        }
      }
    }
    const copy = { ...src, id: state.nextId++, timeline_start: srcEnd };
    state.v1.splice(idx + 1, 0, copy);
    selectItem("v1", copy.id);
  } else if (type === "v2") {
    const src = state.v2.find((c) => c.id === id);
    if (!src) return;
    pushHistory();
    const copy = {
      ...cloneV2Clip(src),
      id: state.nextId++,
      timeline_start: round2(src.timeline_start + v2EffDur(src)),
    };
    state.v2.push(copy);
    selectItem("v2", copy.id);
  } else if (isAudioTrack(type)) {
    const list = getAudioTrackArray(type);
    const src = list.find((c) => c.id === id);
    if (!src) return;
    pushHistory();
    const copy = { ...src, id: state.nextId++, timeline_start: round2(src.timeline_start + a1EffDur(src)) };
    list.push(copy);
    selectItem(type, copy.id);
  }
  callbacks.renderAll();
}

export function deleteSelected(ripple = false) {
  if (state.selectedKeyframe) {
    const sk = state.selectedKeyframe;
    if (sk.kind === "global" && Array.isArray(state.globalKeyframes)) {
      const idx = state.globalKeyframes.findIndex((k) => Math.abs(k.t - sk.t) <= 0.02);
      if (idx >= 0) {
        pushHistory();
        state.globalKeyframes.splice(idx, 1);
        state.selectedKeyframe = null;
        if (state.globalKeyframes.length === 0) {
          if (!getSelectedFxSegment()) syncHooksUI(state.globalHooks);
        } else {
          syncSlidersToPlayhead();
        }
        callbacks.renderAll();
        return;
      }
    } else if (sk.kind === "v2") {
      const clip = state.v2.find((c) => c.id === sk.v2Id);
      const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
      const idx = kfs.findIndex((k) => Math.abs(k.t - sk.t) <= 0.02);
      if (idx >= 0) {
        pushHistory();
        kfs.splice(idx, 1);
        state.selectedKeyframe = null;
        callbacks.renderAll();
        return;
      }
    }
    state.selectedKeyframe = null;
  }

  const { type, id } = state.selection;
  if (type === null && Array.isArray(state.globalKeyframes)) {
    const hasAtPlayhead = state.globalKeyframes.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    if (hasAtPlayhead) {
      deleteGlobalKeyframeAtPlayhead();
      return;
    }
  }
  if (!type || id === null) return;
  if (type !== "v1" && type !== "v2" && !isAudioTrack(type) && type !== "fx") return;
  pushHistory();
  if (type === "v1") {
    if (ripple) {
      const idx = state.v1.findIndex((c) => c.id === id);
      if (idx >= 0) {
        const removedStart = v1ClipStart(state.v1[idx]);
        const nextStart = idx < state.v1.length - 1 ? v1ClipStart(state.v1[idx + 1]) : removedStart;
        const shift = Math.max(0, nextStart - removedStart);
        state.v1.splice(idx, 1);
        for (let i = idx; i < state.v1.length; i++) {
          state.v1[i].timeline_start = round2(Math.max(0, v1ClipStart(state.v1[i]) - shift));
        }
      }
    } else {
      state.v1 = state.v1.filter((c) => c.id !== id);
    }
  } else if (type === "v2") {
    state.v2 = state.v2.filter((c) => c.id !== id);
  } else if (isAudioTrack(type)) {
    state[type] = getAudioTrackArray(type).filter((c) => c.id !== id);
  } else if (type === "fx") {
    state.segments = state.segments.filter((s) => s.id !== id);
  }
  state.selection = { type: null, id: null };
  syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
  updateHooksTargetUI();
  callbacks.renderAll();
}

// --- Context Menu ---

export function closeContextMenu() {
  const menu = el("nle-context-menu");
  if (!menu) return;
  menu.classList.add("hidden");
  menu.innerHTML = "";
}

export function openContextMenu(x, y, items) {
  const menu = el("nle-context-menu");
  if (!menu || !items || items.length === 0) return;
  callbacks.closeAllMenus();
  menu.innerHTML = "";
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      sep.setAttribute("role", "separator");
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ctx-item";
    btn.setAttribute("role", "menuitem");
    if (item.danger) btn.classList.add("ctx-danger");
    if (item.disabled) btn.disabled = true;

    const labelSpan = document.createElement("span");
    labelSpan.textContent = item.checked ? `\u2713 ${item.label}` : item.label;
    btn.appendChild(labelSpan);

    if (item.kbd) {
      const kbd = document.createElement("kbd");
      kbd.className = "ctx-kbd";
      kbd.textContent = item.kbd;
      btn.appendChild(kbd);
    }

    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeContextMenu();
      if (item.onClick) item.onClick();
    });
    menu.appendChild(btn);
  }

  menu.style.left = "0px";
  menu.style.top = "0px";
  menu.classList.remove("hidden");

  const pad = 6;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function buildNleContextMenuItems(e, clickSec) {
  const ytpPin = e.target.closest(".ytp-marker-pin");
  if (ytpPin) {
    const kfId = Number(ytpPin.dataset.ytpKfId);
    const marker = (state.ytpMarkers || []).find((m) => m.id === kfId);
    if (!marker) return [];
    return [
      { label: `Jump Here (${marker.t.toFixed(2)}s)`, onClick: () => seekSequenceTo(marker.t) },
      { sep: true },
      {
        label: "Delete YTP Keyframe",
        danger: true,
        onClick: () => deleteYtpMarker(marker.id),
      },
    ];
  }

  const rulerEl = e.target.closest("#nle-ruler");
  if (rulerEl) {
    return [
      { label: `Seek Here (${clickSec.toFixed(2)}s)`, onClick: () => seekSequenceTo(clickSec) },
      {
        label: "Add YTP Keyframe",
        kbd: "Y",
        onClick: () => addYtpMarkerAt(clickSec),
      },
    ];
  }

  const v2KfEl = e.target.closest(".v2-kf-diamond");
  if (v2KfEl) {
    const v2Id = Number(v2KfEl.dataset.v2Id);
    const kfT = Number(v2KfEl.dataset.v2KfT);
    const clip = state.v2.find((c) => c.id === v2Id);
    const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - kfT) <= 0.02);
    if (!clip || !kf) return [];
    const clipStart = Math.max(0, Number(clip.timeline_start) || 0);
    const curEase = normalizeEase(kf.ease);
    return [
      { label: "Jump Here", onClick: () => seekSequenceTo(round2(clipStart + kf.t)) },
      {
        label: "Duplicate to Playhead",
        onClick: () => {
          pushHistory();
          callbacks.upsertV2KeyframeAtPlayhead(clip, {
            x: kf.x,
            y: kf.y,
            opacity: kf.opacity,
            ease: kf.ease,
          });
          renderV2Track();
          callbacks.syncV2InspectorToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
      { sep: true },
      ...VALID_EASES.map((mode) => ({
        label: `Ease: ${EASE_LABELS[mode]}`,
        checked: curEase === mode,
        onClick: () => {
          pushHistory();
          kf.ease = mode;
          state.defaultV2Ease = mode;
          renderV2Track();
          callbacks.syncV2InspectorToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      })),
      { sep: true },
      {
        label: "Delete Keyframe",
        danger: true,
        onClick: () => {
          const idx = clip.keyframes.indexOf(kf);
          if (idx < 0) return;
          pushHistory();
          clip.keyframes.splice(idx, 1);
          renderV2Track();
          callbacks.renderV2Inspector(clip);
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
    ];
  }

  const kfEl = e.target.closest(".fx-kf-diamond");
  if (kfEl) {
    const kfT = Number(kfEl.dataset.kfT);
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - kfT) <= 0.02);
    if (!kf) return [];
    const curEase = normalizeEase(kf.ease);
    return [
      { label: "Jump Here", onClick: () => seekSequenceTo(kf.t) },
      {
        label: "Duplicate to Playhead",
        onClick: () => {
          pushHistory();
          upsertGlobalKeyframeAt(state.playheadSec, kf.hooks, kf.ease);
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
      { sep: true },
      ...VALID_EASES.map((mode) => ({
        label: `Ease: ${EASE_LABELS[mode]}`,
        checked: curEase === mode,
        onClick: () => {
          pushHistory();
          kf.ease = mode;
          state.defaultGlobalEase = mode;
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      })),
      { sep: true },
      {
        label: "Delete Keyframe",
        danger: true,
        onClick: () => {
          const idx = state.globalKeyframes.indexOf(kf);
          if (idx < 0) return;
          pushHistory();
          state.globalKeyframes.splice(idx, 1);
          if (state.globalKeyframes.length === 0) {
            if (!getSelectedFxSegment()) syncHooksUI(state.globalHooks);
          } else {
            syncSlidersToPlayhead();
          }
          renderFxTrack();
          updateGlobalKeyframeControlsState();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
    ];
  }

  const seamBtn = e.target.closest(".nle-seam-btn, .nle-cut-seam");
  if (seamBtn) {
    const seamId = Number(seamBtn.dataset.seamId);
    const clip = state.v1.find((c) => c.id === seamId);
    if (!clip) return [];
    selectItem("seam", seamId);
    return [
      {
        label: "Toggle Datamosh",
        kbd: "M",
        checked: Boolean(clip.mosh_after),
        onClick: () => toggleMoshSeam(),
      },
      { sep: true },
      ...[0.35, 0.75, 1.0].map((val) => ({
        label: `Bloom ${val.toFixed(2)}`,
        checked: Math.abs((clip.bloom ?? 0.75) - val) < 0.01,
        onClick: () => {
          pushHistory();
          clip.bloom = val;
          callbacks.renderAll();
        },
      })),
    ];
  }

  const clipEl = e.target.closest("[data-clip-track]");
  if (clipEl) {
    const trackType = clipEl.dataset.clipTrack;
    const clipId = Number(clipEl.dataset.clipId);
    const list = trackType === "v1" ? state.v1 : trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
    const clip = list.find((c) => c.id === clipId);
    if (!clip) return [];
    selectItem(trackType, clipId);

    let winStart = Math.max(0, clip.timeline_start || 0);
    let eff = 0;
    if (trackType === "v1") {
      const win = getV1ClipWindow(clip.id);
      if (win) {
        winStart = win.start;
        eff = win.end - win.start;
      }
    } else if (trackType === "v2") {
      eff = v2EffDur(clip);
    } else {
      eff = a1EffDur(clip);
    }
    const canSplit = clickSec > winStart + MIN_CLIP_LEN && clickSec < winStart + eff - MIN_CLIP_LEN;

    const items = [
      {
        label: `Split at ${clickSec.toFixed(2)}s`,
        kbd: "S",
        disabled: !canSplit,
        onClick: () => splitClipAtTime(trackType, clip, clickSec),
      },
      { label: "Duplicate", kbd: "Ctrl+D", onClick: () => duplicateSelected() },
      { label: "Reverse", kbd: "R", checked: Boolean(clip.reverse), onClick: () => toggleReverseSelected() },
      { sep: true },
      ...[0.5, 1, 2].map((spd) => ({
        label: `Speed ${spd}\u00D7`,
        checked: Math.abs((clip.speed || 1) - spd) < 0.01,
        onClick: () => {
          pushHistory();
          clip.speed = spd;
          callbacks.renderAll();
        },
      })),
    ];

    if (trackType === "v1" || trackType === "v2") {
      items.push(
        { sep: true },
        {
          label: "Flip H",
          checked: Boolean(clip.flip_h),
          onClick: () => {
            pushHistory();
            clip.flip_h = !clip.flip_h;
            callbacks.renderAll();
          },
        },
        {
          label: clip.mute ? "Unmute" : "Mute",
          onClick: () => {
            pushHistory();
            clip.mute = !clip.mute;
            callbacks.renderAll();
          },
        },
      );
    } else if (isAudioTrack(trackType)) {
      items.push(
        { sep: true },
        {
          label: clip.mute ? "Unmute" : "Mute",
          onClick: () => {
            pushHistory();
            clip.mute = !clip.mute;
            callbacks.renderAll();
          },
        },
      );
    }

    if (trackType === "v1") {
      items.push(
        { sep: true },
        { label: "Toggle Datamosh Seam", kbd: "M", onClick: () => toggleMoshSeam() },
        { label: "Add YTP Keyframe", kbd: "Y", onClick: () => addYtpMarkerAt(clickSec) },
        { label: "Auto-YTP Chop", onClick: () => autoYtpChop(clip.id) },
      );
      if ((Number(clip.repeat) || 1) > 1 || clip.pingpong) {
        items.push({ label: "Expand Repeats into Clips", onClick: () => expandV1Repeats(clip.id) });
      }
    }

    items.push(
      { sep: true },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    );
    if (trackType === "v1") {
      items.push({ label: "Ripple Delete", danger: true, onClick: () => deleteSelected(true) });
    }
    return items;
  }

  const segEl = e.target.closest(".nle-segment");
  if (segEl) {
    const segId = Number(segEl.dataset.segId);
    const seg = state.segments.find((s) => s.id === segId);
    if (!seg) return [];
    selectItem("fx", segId);
    const canSplitFx = clickSec > seg.start + MIN_SEG_LEN && clickSec < seg.end - MIN_SEG_LEN;
    return [
      {
        label: `Split FX at ${clickSec.toFixed(2)}s`,
        kbd: "S",
        disabled: !canSplitFx,
        onClick: () => {
          pushHistory();
          const splitT = round2(clickSec);
          const right = {
            id: state.nextId++,
            start: splitT,
            end: seg.end,
            mode: seg.mode,
            fade_in: seg.fade_in || 0,
            fade_out: seg.fade_out || 0,
            hooks: cloneHooks(seg.hooks),
          };
          seg.end = splitT;
          state.segments.push(right);
          sortSegments();
          selectItem("fx", right.id);
          callbacks.renderAll();
        },
      },
      {
        label: "Toggle Clean",
        checked: seg.mode === "none",
        onClick: () => {
          pushHistory();
          seg.mode = seg.mode === "none" ? "custom" : "none";
          callbacks.renderFxInspector();
          renderFxTrack();
          updateHooksTargetUI();
        },
      },
      { sep: true },
      { label: "Zero Hooks", onClick: () => zeroAllHooks() },
      {
        label: "Randomize",
        onClick: () => {
          pushHistory();
          loadHooksIntoUI(buildRandomHooks());
          markSelectedSegmentCustom();
        },
      },
      {
        label: "Chaos",
        onClick: () => {
          pushHistory();
          loadHooksIntoUI(buildChaosHooks());
          markSelectedSegmentCustom();
        },
      },
      { sep: true },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    ];
  }

  const trackEl = e.target.closest("#nle-v2-track, #nle-v1-track, #nle-a1-track, #nle-a2-track, #nle-a3-track, #nle-fx-track, #nle-gfx-track");
  if (!trackEl) return [];

  const trackId = trackEl.id;
  const mediaItem = state.inputs.find((m) => m.path === state.selectedMediaPath);
  const mediaLabel = mediaItem
    ? mediaItem.name
    : state.selectedMediaPath
      ? state.selectedMediaPath.split("/").pop()
      : "Media";

  const items = [
    { label: `Seek Here (${clickSec.toFixed(2)}s)`, onClick: () => seekSequenceTo(clickSec) },
  ];

  if (
    trackId === "nle-v2-track" ||
    trackId === "nle-v1-track" ||
    trackId === "nle-a1-track" ||
    trackId === "nle-a2-track" ||
    trackId === "nle-a3-track"
  ) {
    items.push({
      label: `Add ${mediaLabel} Here`,
      disabled: !state.selectedMediaPath,
      onClick: () => {
        if (!state.selectedMediaPath) return;
        if (trackId === "nle-v1-track") addV1Clip(state.selectedMediaPath);
        else if (trackId === "nle-v2-track") addV2Clip(state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a1-track") addAudioClip("a1", state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a2-track") addAudioClip("a2", state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a3-track") addAudioClip("a3", state.selectedMediaPath, clickSec);
      },
    });
  } else if (trackId === "nle-fx-track") {
    items.push({
      label: "Add FX Here",
      onClick: () => {
        seekSequenceTo(clickSec);
        callbacks.addFxSegment(clickSec);
      },
    });
  } else if (trackId === "nle-gfx-track") {
    items.push({
      label: "Add Global Keyframe Here",
      onClick: () => {
        seekSequenceTo(clickSec);
        addOrUpdateGlobalKeyframe();
      },
    });
  }

  if (trackId === "nle-v1-track") {
    items.push({
      label: "Add YTP Keyframe",
      kbd: "Y",
      onClick: () => addYtpMarkerAt(clickSec),
    });
    items.push({
      label: "Close Gaps",
      disabled: state.v1.length === 0,
      onClick: () => {
        if (state.v1.length === 0) return;
        pushHistory();
        sortV1();
        let cursor = 0;
        for (const c of state.v1) {
          c.timeline_start = round2(cursor);
          cursor += v1EffDur(c);
        }
        callbacks.renderAll();
      },
    });
  }

  items.push(
    { sep: true },
    { label: "Undo", kbd: "Ctrl+Z", disabled: undoStack.length === 0, onClick: () => undo() },
    { label: "Redo", kbd: "Ctrl+Y", disabled: redoStack.length === 0, onClick: () => redo() },
  );

  return items;
}

// --- Snap, Ghost, Tooltip, and Drag Helpers ---

function timeFromClientX(clientX, cachedRect = null) {
  const area = el("nle-tracks-inner");
  const rect = cachedRect || (area ? area.getBoundingClientRect() : { left: 0, width: 1 });
  const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  return ratio * getTimelineDuration();
}

function captureLaneBounds() {
  const bounds = [];
  for (const t of CLIP_LANE_TRACKS) {
    const laneEl = el(`nle-${t}-track`);
    if (!laneEl) continue;
    const r = laneEl.getBoundingClientRect();
    bounds.push({ track: t, top: r.top, bottom: r.bottom });
  }
  return bounds;
}

function findTrackLaneAtClientY(clientY, cachedBounds = null) {
  if (cachedBounds) {
    for (const b of cachedBounds) {
      if (clientY >= b.top && clientY <= b.bottom) return b.track;
    }
    return null;
  }
  for (const t of CLIP_LANE_TRACKS) {
    const laneEl = el(`nle-${t}-track`);
    if (!laneEl) continue;
    const r = laneEl.getBoundingClientRect();
    if (clientY >= r.top && clientY <= r.bottom) return t;
  }
  return null;
}

function clearTrackDragOver() {
  for (const t of CLIP_LANE_TRACKS) {
    const laneEl = el(`nle-${t}-track`);
    if (laneEl) laneEl.classList.remove("drag-over");
  }
}

function moveClipToTrack(sourceTrack, targetTrack, clip, targetStart) {
  if (!sourceTrack || !targetTrack || sourceTrack === targetTrack || !clip) return;
  if (sourceTrack === "v1") {
    state.v1 = state.v1.filter((c) => c.id !== clip.id);
  } else if (sourceTrack === "v2") {
    state.v2 = state.v2.filter((c) => c.id !== clip.id);
  } else if (isAudioTrack(sourceTrack)) {
    state[sourceTrack] = getAudioTrackArray(sourceTrack).filter((c) => c.id !== clip.id);
  }

  const startSec = round2(Math.max(0, Number(targetStart) || 0));
  const base = {
    id: clip.id,
    path: clip.path,
    name: clip.name,
    maxDur: clip.maxDur,
    in_sec: clip.in_sec,
    out_sec: clip.out_sec,
    speed: clip.speed ?? 1,
    reverse: Boolean(clip.reverse),
    volume: clip.volume ?? 1,
    mute: Boolean(clip.mute),
    flip_h: Boolean(clip.flip_h),
    flip_v: Boolean(clip.flip_v),
    timeline_start: startSec,
  };

  let newClip;
  if (targetTrack === "v1") {
    newClip = {
      ...base,
      repeat: Math.max(1, Number(clip.repeat) || 1),
      pingpong: Boolean(clip.pingpong),
      mosh_after: Boolean(clip.mosh_after),
      bloom: Number.isFinite(Number(clip.bloom)) ? Number(clip.bloom) : 0.75,
    };
    state.v1.push(newClip);
    sortV1();
    let cursor = 0;
    for (const c of state.v1) {
      const s = Math.max(cursor, v1ClipStart(c));
      c.timeline_start = round2(s);
      cursor = s + v1EffDur(c);
    }
  } else if (targetTrack === "v2") {
    newClip = {
      ...base,
      blend: clip.blend || "difference",
      opacity: Number.isFinite(Number(clip.opacity)) ? Number(clip.opacity) : 0.8,
      scale: Number.isFinite(Number(clip.scale)) ? Number(clip.scale) : 1.0,
      x: Number.isFinite(Number(clip.x)) ? Number(clip.x) : 0.5,
      y: Number.isFinite(Number(clip.y)) ? Number(clip.y) : 0.5,
      keyframes: cloneV2Keyframes(clip.keyframes),
    };
    state.v2.push(newClip);
  } else if (isAudioTrack(targetTrack)) {
    newClip = { ...base };
    getAudioTrackArray(targetTrack).push(newClip);
  } else {
    return;
  }

  selectItem(targetTrack, newClip.id);
  callbacks.renderAll();
}

export function showSnapLine(sec) {
  const line = el("nle-snap-line");
  if (!line) return;
  if (sec === null || sec === undefined || !Number.isFinite(sec)) {
    line.classList.add("hidden");
    return;
  }
  const pct = clamp((sec / getTimelineDuration()) * 100, 0, 100);
  line.style.left = `${pct.toFixed(4)}%`;
  line.classList.remove("hidden");
}

export function hideSnapLine() {
  const line = el("nle-snap-line");
  if (line) line.classList.add("hidden");
}

export function showDragTooltip(clientX, clientY, text) {
  const tip = el("nle-drag-tooltip");
  if (!tip) return;
  tip.textContent = text;
  tip.classList.remove("hidden");
  const x = clamp(clientX + 12, 6, Math.max(6, window.innerWidth - 240));
  const y = clamp(clientY - 28, 6, Math.max(6, window.innerHeight - 32));
  tip.style.left = `${x}px`;
  tip.style.top = `${y}px`;
}

export function hideDragTooltip() {
  const tip = el("nle-drag-tooltip");
  if (tip) tip.classList.add("hidden");
}

export function clearDropGhosts(exceptTrackEl = null) {
  for (const ghost of document.querySelectorAll(".nle-drop-ghost")) {
    if (!exceptTrackEl || !exceptTrackEl.contains(ghost)) {
      ghost.remove();
    }
  }
}

export function getSnapPoints(exclude = {}) {
  const pts = [0, totalDuration()];
  if (!exclude.playhead) {
    pts.push(state.playheadSec);
  }
  for (const c of state.v1) {
    if (exclude.trackType === "v1" && exclude.id === c.id) continue;
    const start = v1ClipStart(c);
    const dur = v1EffDur(c);
    pts.push(start, start + dur);
    if ((Number(c.repeat) || 1) > 1 || c.pingpong) {
      const passes = (c.pingpong ? 2 : 1) * Math.max(1, Math.round(Number(c.repeat) || 1));
      const unitDur = dur / passes;
      for (let i = 1; i < passes; i++) {
        pts.push(start + i * unitDur);
      }
    }
  }
  for (const c of state.v2) {
    if (exclude.trackType === "v2" && exclude.id === c.id) continue;
    const s = Math.max(0, Number(c.timeline_start) || 0);
    pts.push(s, s + v2EffDur(c));
  }
  for (const track of AUDIO_TRACKS) {
    for (const c of getAudioTrackArray(track)) {
      if (exclude.trackType === track && exclude.id === c.id) continue;
      const s = Math.max(0, Number(c.timeline_start) || 0);
      pts.push(s, s + a1EffDur(c));
    }
  }
  for (const seg of state.segments) {
    if (exclude.trackType === "fx" && exclude.id === seg.id) continue;
    pts.push(Number(seg.start) || 0, Number(seg.end) || 0);
  }
  for (const m of state.ytpMarkers || []) {
    if (exclude.trackType === "ytp-kf" && exclude.id === m.id) continue;
    pts.push(Number(m.t) || 0);
  }
  return pts.filter((p) => Number.isFinite(p) && p >= 0);
}

export function snapTime(t, points, pxTolerance = 10, cachedWidth = null, cachedDur = null) {
  const width = cachedWidth || (el("nle-tracks-inner")?.getBoundingClientRect().width ?? 1);
  const dur = cachedDur || getTimelineDuration();
  const tol = (pxTolerance / Math.max(1, width)) * dur;
  let best = null;
  let bestDist = tol;
  for (const p of points) {
    const dist = Math.abs(t - p);
    if (dist <= bestDist) {
      bestDist = dist;
      best = p;
    }
  }
  return { time: best !== null ? best : t, snappedTo: best };
}

export function snapRange(start, len, points, pxTolerance = 10, cachedWidth = null, cachedDur = null) {
  const sSnap = snapTime(start, points, pxTolerance, cachedWidth, cachedDur);
  const eSnap = snapTime(start + len, points, pxTolerance, cachedWidth, cachedDur);
  if (sSnap.snappedTo === null && eSnap.snappedTo === null) {
    return { start, snappedTo: null };
  }
  if (sSnap.snappedTo !== null && eSnap.snappedTo !== null) {
    const sDist = Math.abs(start - sSnap.snappedTo);
    const eDist = Math.abs(start + len - eSnap.snappedTo);
    if (eDist < sDist) {
      return { start: eSnap.time - len, snappedTo: eSnap.snappedTo };
    }
    return { start: sSnap.time, snappedTo: sSnap.snappedTo };
  }
  if (sSnap.snappedTo !== null) {
    return { start: sSnap.time, snappedTo: sSnap.snappedTo };
  }
  return { start: eSnap.time - len, snappedTo: eSnap.snappedTo };
}

function computeSnappedDropSec(e) {
  let dropSec = timeFromClientX(e.clientX);
  if (state.snap && !e.altKey) {
    const res = snapTime(dropSec, getSnapPoints());
    if (res.snappedTo !== null) {
      dropSec = res.time;
      showSnapLine(res.snappedTo);
    } else {
      hideSnapLine();
    }
  } else {
    hideSnapLine();
  }
  return round2(Math.max(0, dropSec));
}

// --- Drag Starters (cached rects + direct DOM updates) ---

function startClipSlideDrag(e, trackType, clip, clipEl) {
  if (e.button !== 0) return;
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  state.dragState = {
    kind: "clip-slide",
    trackType,
    targetTrack: trackType,
    clip,
    el: clipEl,
    rect,
    dur,
    laneBounds: captureLaneBounds(),
    startX: e.clientX,
    startY: e.clientY,
    origStart: clip.timeline_start || 0,
    pendingTargetStart: clip.timeline_start || 0,
    pxPerSec: rect.width / Math.max(0.1, dur),
    historyPushed: false,
  };
}

function startClipTrimDrag(e, trackType, clip, side, clipEl) {
  if (e.button !== 0) return;
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  state.dragState = {
    kind: "clip-trim",
    trackType,
    clip,
    el: clipEl,
    rect,
    dur,
    side,
    startX: e.clientX,
    origIn: clip.in_sec,
    origOut: clip.out_sec,
    origStart: clip.timeline_start || 0,
    pxPerSec: rect.width / Math.max(0.1, dur),
    historyPushed: false,
  };
}

function startFxDrag(e, seg, mode, segEl) {
  if (e.button !== 0) return;
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  state.dragState = {
    kind: "fx",
    mode,
    seg,
    el: segEl,
    rect,
    dur,
    startX: e.clientX,
    origStart: seg.start,
    origEnd: seg.end,
    pxPerSec: rect.width / Math.max(0.1, dur),
    historyPushed: false,
  };
}

function startV2KeyframeDrag(e, clip, kf, diamond) {
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  const startX = e.clientX;
  let moved = false;
  let pushedHistory = false;
  const clipStart = Math.max(0, Number(clip.timeline_start) || 0);
  const effDur = Math.max(0, v2EffDur(clip));

  const onMove = (me) => {
    if (!moved && Math.abs(me.clientX - startX) < 3) return;
    moved = true;
    if (!pushedHistory) {
      pushHistory();
      pushedHistory = true;
      diamond.classList.add("dragging");
    }
    let nextT = clamp(timeFromClientX(me.clientX, rect) - clipStart, 0, effDur);
    if (state.snap && !me.altKey) {
      const pts = getSnapPoints({ trackType: "v2kf" });
      const snapped = snapTime(clipStart + nextT, pts, 10, rect.width, dur);
      nextT = clamp(snapped.time - clipStart, 0, effDur);
      if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
      else hideSnapLine();
    } else {
      hideSnapLine();
    }
    kf.t = round2(nextT);
    if (state.selectedKeyframe && state.selectedKeyframe.kind === "v2" && state.selectedKeyframe.v2Id === clip.id) {
      state.selectedKeyframe.t = kf.t;
    }
    const pct = effDur > 0 ? clamp((kf.t / effDur) * 100, 0, 100) : 0;
    diamond.style.left = `${pct.toFixed(3)}%`;
    diamond.dataset.v2KfT = String(kf.t);
    diamond.title = formatV2KfTooltip(kf);
    showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
    callbacks.syncV2InspectorToPlayhead();
    renderPreviewFrame();
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    hideSnapLine();
    hideDragTooltip();
    diamond.classList.remove("dragging");
    if (!moved) {
      seekSequenceTo(round2(clipStart + kf.t));
      return;
    }
    if (Array.isArray(clip.keyframes)) clip.keyframes.sort((a, b) => a.t - b.t);
    renderV2Track();
    callbacks.syncV2InspectorToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

function startFxKeyframeDrag(e, kf, diamond) {
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  const startX = e.clientX;
  let moved = false;
  let pushedHistory = false;
  const maxDur = Math.max(0, totalDuration());

  const onMove = (me) => {
    if (!moved && Math.abs(me.clientX - startX) < 3) return;
    moved = true;
    if (!pushedHistory) {
      pushHistory();
      pushedHistory = true;
      diamond.classList.add("dragging");
    }
    let nextT = clamp(timeFromClientX(me.clientX, rect), 0, maxDur);
    if (state.snap && !me.altKey) {
      const pts = getSnapPoints({ trackType: "fxkf" });
      const snapped = snapTime(nextT, pts, 10, rect.width, dur);
      nextT = clamp(snapped.time, 0, maxDur);
      if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
      else hideSnapLine();
    } else {
      hideSnapLine();
    }
    kf.t = round2(nextT);
    if (state.selectedKeyframe && state.selectedKeyframe.kind === "global") {
      state.selectedKeyframe.t = kf.t;
    }
    const pct = dur > 0 ? clamp((kf.t / dur) * 100, 0, 100) : 0;
    diamond.style.left = `${pct.toFixed(3)}%`;
    diamond.dataset.kfT = String(kf.t);
    diamond.title = formatKfTooltip(kf);
    showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
    renderFxRampSvg();
    syncSlidersToPlayhead();
    renderPreviewFrame();
  };

  const onUp = () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    hideSnapLine();
    hideDragTooltip();
    diamond.classList.remove("dragging");
    if (!moved) {
      seekSequenceTo(kf.t);
      return;
    }
    state.globalKeyframes.sort((a, b) => a.t - b.t);
    renderFxTrack();
    syncSlidersToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

function bindTrackDrop(trackEl, trackType) {
  if (!trackEl) return;
  trackEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    trackEl.classList.add("drag-over");
    clearDropGhosts(trackEl);
    const dropSec = computeSnappedDropSec(e);
    if (state.draggingMedia) {
      const dur = getTimelineDuration();
      const clipDur = Math.max(MIN_CLIP_LEN, state.draggingMedia.duration || 3.0);
      let ghost = trackEl.querySelector(".nle-drop-ghost");
      if (!ghost) {
        ghost = document.createElement("div");
        ghost.className = "nle-drop-ghost";
        trackEl.appendChild(ghost);
      }
      ghost.style.left = `${((dropSec / dur) * 100).toFixed(3)}%`;
      ghost.style.width = `${Math.max(1.2, (clipDur / dur) * 100).toFixed(3)}%`;
      ghost.textContent = `${state.draggingMedia.name} \u00B7 ${dropSec.toFixed(2)}s`;
      showDragTooltip(e.clientX, e.clientY, `+ ${state.draggingMedia.name} @ ${dropSec.toFixed(2)}s`);
    }
  });
  trackEl.addEventListener("dragleave", (e) => {
    if (e.relatedTarget && trackEl.contains(e.relatedTarget)) return;
    trackEl.classList.remove("drag-over");
    const ghost = trackEl.querySelector(".nle-drop-ghost");
    if (ghost) ghost.remove();
    hideSnapLine();
    hideDragTooltip();
  });
  trackEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    trackEl.classList.remove("drag-over");
    clearDropGhosts();
    const dropTime = computeSnappedDropSec(e);
    hideSnapLine();
    hideDragTooltip();
    const mediaPath = (e.dataTransfer && e.dataTransfer.getData("application/x-corru-media"))
      || (state.draggingMedia && state.draggingMedia.path);
    state.draggingMedia = null;
    if (mediaPath) {
      if (trackType === "v1") addV1Clip(mediaPath);
      else if (trackType === "v2") addV2Clip(mediaPath, dropTime);
      else if (isAudioTrack(trackType)) addAudioClip(trackType, mediaPath, dropTime);
      return;
    }
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 0) {
      await callbacks.uploadFiles(files, trackType, dropTime);
    }
  });
}

export function setupTimelineInteractions() {
  const scrollEl = el("nle-tracks-scroll");
  const labelsEl = document.querySelector(".nle-track-labels");
  if (scrollEl && labelsEl) {
    let syncingScroll = false;
    scrollEl.addEventListener("scroll", () => {
      if (syncingScroll) return;
      syncingScroll = true;
      labelsEl.scrollTop = scrollEl.scrollTop;
      syncingScroll = false;
    });
    labelsEl.addEventListener("scroll", () => {
      if (syncingScroll) return;
      syncingScroll = true;
      scrollEl.scrollTop = labelsEl.scrollTop;
      syncingScroll = false;
    });
  }

  if (scrollEl) {
    scrollEl.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.altKey) {
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
          setTimelineZoom(state.zoom * factor, e.clientX);
          return;
        }
        if (e.shiftKey && !e.target.closest("#nle-ruler") && scrollEl.scrollWidth > scrollEl.clientWidth) {
          e.preventDefault();
          const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
          scrollEl.scrollLeft += delta;
        }
      },
      { passive: false },
    );
  }

  const ruler = el("nle-ruler");
  const hoverTimeEl = el("nle-hover-time");
  if (ruler) {
    ruler.addEventListener("mousemove", (e) => {
      if (!hoverTimeEl) return;
      const t = timeFromClientX(e.clientX);
      const pct = clamp((t / getTimelineDuration()) * 100, 0, 100);
      hoverTimeEl.textContent = formatTimecode(t);
      hoverTimeEl.style.left = `${pct.toFixed(3)}%`;
      hoverTimeEl.classList.remove("hidden");
    });
    ruler.addEventListener("mouseleave", () => {
      if (hoverTimeEl) hoverTimeEl.classList.add("hidden");
    });
    ruler.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        const dir = e.deltaY > 0 ? 1 : -1;
        const frames = e.shiftKey ? 3 : 1;
        seekSequenceTo(state.playheadSec + dir * (frames / 30));
      },
      { passive: false },
    );
    ruler.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      const tracksInner = el("nle-tracks-inner");
      const rect = tracksInner ? tracksInner.getBoundingClientRect() : { left: 0, width: 1 };
      const dur = getTimelineDuration();

      const kfPin = e.target.closest(".ytp-marker-pin");
      if (kfPin) {
        e.stopPropagation();
        const kfId = Number(kfPin.dataset.ytpKfId);
        const marker = state.ytpMarkers.find((m) => m.id === kfId);
        if (!marker) return;
        state.dragState = {
          kind: "ytp-kf",
          marker,
          el: kfPin,
          startX: e.clientX,
          origT: marker.t,
          rect,
          dur,
          pxPerSec: rect.width / dur,
          historyPushed: false,
          moved: false,
        };
        return;
      }

      state.dragState = { kind: "scrub", rect, dur };
      const rawT = timeFromClientX(e.clientX, rect);
      if (state.snap && !e.altKey) {
        const { time, snappedTo } = snapTime(rawT, getSnapPoints({ playhead: true }), 10, rect.width, dur);
        seekSequenceTo(time);
        if (snappedTo !== null) showSnapLine(snappedTo);
        else hideSnapLine();
      } else {
        seekSequenceTo(rawT);
        hideSnapLine();
      }
    });
  }

  // Event delegation on #nle-tracks-inner for all clips, handles, seams, and diamonds
  const tracksInner = el("nle-tracks-inner");
  if (tracksInner) {
    tracksInner.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;

      const v2KfEl = e.target.closest(".v2-kf-diamond");
      if (v2KfEl) {
        e.stopPropagation();
        const v2Id = Number(v2KfEl.dataset.v2Id);
        const kfT = Number(v2KfEl.dataset.v2KfT);
        const clip = state.v2.find((c) => c.id === v2Id);
        const kf = clip && Array.isArray(clip.keyframes)
          ? clip.keyframes.find((k) => Math.abs(k.t - kfT) <= 0.02)
          : null;
        if (!clip || !kf) return;
        selectItem("v2", clip.id);
        state.selectedKeyframe = { kind: "v2", t: kf.t, v2Id: clip.id };
        const freshEl = el("nle-v2-track")?.querySelector(`.v2-kf-diamond[data-v2-id="${clip.id}"][data-v2-kf-t="${kf.t}"]`) || v2KfEl;
        freshEl.classList.add("selected-kf");
        startV2KeyframeDrag(e, clip, kf, freshEl);
        return;
      }

      const fxKfEl = e.target.closest(".fx-kf-diamond");
      if (fxKfEl) {
        e.stopPropagation();
        const kfT = Number(fxKfEl.dataset.kfT);
        const kf = Array.isArray(state.globalKeyframes)
          ? state.globalKeyframes.find((k) => Math.abs(k.t - kfT) <= 0.02)
          : null;
        if (!kf) return;
        selectItem(null, null);
        state.selectedKeyframe = { kind: "global", t: kf.t, v2Id: null };
        const freshEl = el("nle-gfx-track")?.querySelector(`.fx-kf-diamond[data-kf-t="${kf.t}"]`) || fxKfEl;
        freshEl.classList.add("selected-kf");
        startFxKeyframeDrag(e, kf, freshEl);
        return;
      }

      const seamBtn = e.target.closest(".nle-seam-btn, .nle-cut-seam");
      if (seamBtn) {
        e.stopPropagation();
        const seamId = Number(seamBtn.dataset.seamId);
        selectItem("seam", seamId);
        return;
      }

      const handleEl = e.target.closest(".nle-handle-l, .nle-handle-r");
      if (handleEl) {
        const side = handleEl.classList.contains("nle-handle-l") ? "left" : "right";
        const clipEl = handleEl.closest("[data-clip-track]");
        if (clipEl) {
          e.stopPropagation();
          const trackType = clipEl.dataset.clipTrack;
          const clipId = Number(clipEl.dataset.clipId);
          const list = trackType === "v1" ? state.v1 : trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
          const clip = list.find((c) => c.id === clipId);
          if (!clip) return;
          selectItem(trackType, clipId);
          const freshEl = tracksInner.querySelector(`[data-clip-track="${trackType}"][data-clip-id="${clipId}"]`) || clipEl;
          startClipTrimDrag(e, trackType, clip, side, freshEl);
          return;
        }
        const segEl = handleEl.closest(".nle-segment");
        if (segEl) {
          e.stopPropagation();
          const segId = Number(segEl.dataset.segId);
          const seg = state.segments.find((s) => s.id === segId);
          if (!seg) return;
          selectItem("fx", segId);
          const freshEl = tracksInner.querySelector(`.nle-segment[data-seg-id="${segId}"]`) || segEl;
          startFxDrag(e, seg, side === "left" ? "resize-l" : "resize-r", freshEl);
          return;
        }
      }

      const clipEl = e.target.closest("[data-clip-track]");
      if (clipEl) {
        e.stopPropagation();
        const trackType = clipEl.dataset.clipTrack;
        const clipId = Number(clipEl.dataset.clipId);
        const list = trackType === "v1" ? state.v1 : trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
        const clip = list.find((c) => c.id === clipId);
        if (!clip) return;
        selectItem(trackType, clipId);
        const freshEl = tracksInner.querySelector(`[data-clip-track="${trackType}"][data-clip-id="${clipId}"]`) || clipEl;
        startClipSlideDrag(e, trackType, clip, freshEl);
        return;
      }

      const segEl = e.target.closest(".nle-segment");
      if (segEl) {
        e.stopPropagation();
        const segId = Number(segEl.dataset.segId);
        const seg = state.segments.find((s) => s.id === segId);
        if (!seg) return;
        selectItem("fx", segId);
        const freshEl = tracksInner.querySelector(`.nle-segment[data-seg-id="${segId}"]`) || segEl;
        startFxDrag(e, seg, "move", freshEl);
        return;
      }

      const trackEl = e.target.closest("#nle-v2-track, #nle-v1-track, #nle-a1-track, #nle-a2-track, #nle-a3-track, #nle-fx-track, #nle-gfx-track");
      if (trackEl) {
        state.lastClickedTrack = trackEl.id.replace(/^nle-/, "").replace(/-track$/, "");
      }
    });

    tracksInner.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      const rect = tracksInner.getBoundingClientRect();
      const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      const clickSec = round2(ratio * Math.max(1.0, totalDuration()));
      const items = buildNleContextMenuItems(e, clickSec);
      if (items.length > 0) openContextMenu(e.clientX, e.clientY, items);
    });
  }

  document.addEventListener("pointerdown", (e) => {
    if (!e.target.closest("#nle-context-menu")) {
      closeContextMenu();
    }
  });
  window.addEventListener("blur", closeContextMenu);

  document.querySelectorAll(".track-mute-btn[data-track-mute]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const track = btn.dataset.trackMute;
      if (!ALL_TRACKS.includes(track)) return;
      pushHistory();
      state.mutedTracks[track] = !state.mutedTracks[track];
      if (track === "fx") {
        callbacks.applyLiveFxState(!state.mutedTracks.fx);
      }
      callbacks.renderAll();
      syncAllTracksToPlayhead(state.isPlaying, false);
    });
  });

  document.addEventListener("mousemove", (e) => {
    const d = state.dragState;
    if (!d) return;

    if (d.kind === "scrub") {
      const rawT = timeFromClientX(e.clientX, d.rect);
      if (state.snap && !e.altKey) {
        const { time, snappedTo } = snapTime(rawT, getSnapPoints({ playhead: true }), 10, d.rect.width, d.dur);
        seekSequenceTo(time);
        if (snappedTo !== null) showSnapLine(snappedTo);
        else hideSnapLine();
      } else {
        seekSequenceTo(rawT);
        hideSnapLine();
      }
      return;
    }

    const dx = e.clientX - d.startX;
    const dy = d.startY !== undefined ? e.clientY - d.startY : 0;
    if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
    if (!d.historyPushed) {
      pushHistory();
      d.historyPushed = true;
    }
    const dt = dx / d.pxPerSec;
    const canSnap = state.snap && !e.altKey;

    if (d.kind === "ytp-kf") {
      d.moved = true;
      d.el?.classList.add("dragging");
      let t = clamp(d.origT + dt, 0, d.dur);
      let snappedTo = null;
      if (canSnap) {
        const res = snapTime(t, getSnapPoints({ trackType: "ytp-kf", id: d.marker.id }), 10, d.rect.width, d.dur);
        t = clamp(res.time, 0, d.dur);
        snappedTo = res.snappedTo;
      }
      if (snappedTo !== null) showSnapLine(snappedTo);
      else hideSnapLine();
      d.marker.t = round2(t);
      sortYtpMarkers();
      if (d.el && d.el.isConnected) {
        d.el.style.left = `${((d.marker.t / d.dur) * 100).toFixed(3)}%`;
      }
      renderRuler();
      showDragTooltip(e.clientX, e.clientY, `kF ${d.marker.t.toFixed(2)}s`);
      return;
    }

    if (d.kind === "clip-slide") {
      const hoveredTrack = findTrackLaneAtClientY(e.clientY, d.laneBounds);
      const targetTrack = hoveredTrack || d.trackType;
      d.targetTrack = targetTrack;
      clearTrackDragOver();

      const pts = canSnap ? getSnapPoints({ trackType: d.trackType, id: d.clip.id }) : null;
      const eff = d.trackType === "v1" ? v1EffDur(d.clip) : (d.trackType === "v2" ? v2EffDur(d.clip) : a1EffDur(d.clip));

      if (targetTrack !== d.trackType) {
        const targetEl = el(`nle-${targetTrack}-track`);
        if (targetEl) targetEl.classList.add("drag-over");
        let t = Math.max(0, d.origStart + dt);
        if (canSnap) {
          const res = snapRange(t, eff, pts, 10, d.rect.width, d.dur);
          t = Math.max(0, res.start);
          if (res.snappedTo !== null && (Math.abs(t - res.snappedTo) < 0.005 || Math.abs(t + eff - res.snappedTo) < 0.005)) {
            showSnapLine(res.snappedTo);
          } else {
            hideSnapLine();
          }
        } else {
          hideSnapLine();
        }
        d.pendingTargetStart = round2(t);
        showDragTooltip(e.clientX, e.clientY, `Move to ${targetTrack.toUpperCase()} @ ${d.pendingTargetStart.toFixed(2)}s`);
        return;
      }

      if (d.trackType === "v1") {
        const idx = state.v1.findIndex((x) => x.id === d.clip.id);
        const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
        const maxStart = idx >= 0 && idx < state.v1.length - 1
          ? Math.max(prevEnd, v1ClipStart(state.v1[idx + 1]) - eff)
          : Infinity;
        let newStart = clamp(d.origStart + dt, prevEnd, maxStart);
        if (canSnap) {
          const res = snapRange(newStart, eff, pts, 10, d.rect.width, d.dur);
          newStart = clamp(res.start, prevEnd, maxStart);
          if (res.snappedTo !== null && (Math.abs(newStart - res.snappedTo) < 0.005 || Math.abs(newStart + eff - res.snappedTo) < 0.005)) {
            showSnapLine(res.snappedTo);
          } else {
            hideSnapLine();
          }
        } else {
          hideSnapLine();
        }
        d.clip.timeline_start = round2(newStart);
      } else {
        let newStart = Math.max(0, d.origStart + dt);
        if (canSnap) {
          const res = snapRange(newStart, eff, pts, 10, d.rect.width, d.dur);
          newStart = Math.max(0, res.start);
          if (res.snappedTo !== null && (Math.abs(newStart - res.snappedTo) < 0.005 || Math.abs(newStart + eff - res.snappedTo) < 0.005)) {
            showSnapLine(res.snappedTo);
          } else {
            hideSnapLine();
          }
        } else {
          hideSnapLine();
        }
        d.clip.timeline_start = round2(newStart);
      }

      const slideStart = d.clip.timeline_start || 0;
      if (d.el && d.el.isConnected) {
        d.el.style.left = `${((slideStart / d.dur) * 100).toFixed(3)}%`;
      }
      showDragTooltip(e.clientX, e.clientY, `${slideStart.toFixed(2)}s \u2013 ${(slideStart + eff).toFixed(2)}s (${eff.toFixed(2)}s)`);
      return;
    }

    if (d.kind === "clip-trim") {
      const c = d.clip;
      const speed = Math.max(0.25, c.speed || 1);
      const mult = d.trackType === "v1" ? Math.max(1, c.repeat || 1) * (c.pingpong ? 2 : 1) : 1;
      const maxDur = Math.max(MIN_CLIP_LEN, c.maxDur || c.out_sec);
      const pts = canSnap ? getSnapPoints({ trackType: d.trackType, id: c.id }) : null;

      if (d.side === "left") {
        let effectiveDt = dt;
        let snappedTo = null;
        if (canSnap) {
          const res = snapTime(d.origStart + dt, pts, 10, d.rect.width, d.dur);
          if (res.snappedTo !== null) {
            effectiveDt = res.time - d.origStart;
            snappedTo = res.snappedTo;
          }
        }
        const dSrc = (effectiveDt * speed) / mult;
        let newIn = round2(clamp(d.origIn + dSrc, 0, d.origOut - MIN_CLIP_LEN));
        if (d.trackType === "v1") {
          const idx = state.v1.findIndex((x) => x.id === c.id);
          const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
          const maxExtendLeft = Math.max(0, d.origStart - prevEnd);
          const minInForStart = d.origIn - (maxExtendLeft * speed) / mult;
          newIn = round2(clamp(newIn, Math.max(0, minInForStart), d.origOut - MIN_CLIP_LEN));
          const actualDt = ((newIn - d.origIn) * mult) / speed;
          c.timeline_start = round2(Math.max(prevEnd, d.origStart + actualDt));
        } else if (d.trackType === "v2" || isAudioTrack(d.trackType)) {
          const minInForStart = d.origIn - d.origStart * speed;
          newIn = round2(clamp(newIn, Math.max(0, minInForStart), d.origOut - MIN_CLIP_LEN));
          const actualDt = (newIn - d.origIn) / speed;
          c.timeline_start = round2(Math.max(0, d.origStart + actualDt));
        }
        c.in_sec = newIn;
        if (snappedTo !== null && Math.abs((c.timeline_start || 0) - snappedTo) < 0.02) {
          showSnapLine(snappedTo);
        } else {
          hideSnapLine();
        }
      } else {
        const clipStart = d.trackType === "v1" ? v1ClipStart(c) : (c.timeline_start || 0);
        const origEff = ((d.origOut - d.origIn) * mult) / speed;
        let effectiveDt = dt;
        let snappedTo = null;
        if (canSnap) {
          const res = snapTime(clipStart + origEff + dt, pts, 10, d.rect.width, d.dur);
          if (res.snappedTo !== null) {
            effectiveDt = res.time - (clipStart + origEff);
            snappedTo = res.snappedTo;
          }
        }
        const dSrc = (effectiveDt * speed) / mult;
        if (d.trackType === "v1") {
          const idx = state.v1.findIndex((x) => x.id === c.id);
          const nextStart = idx >= 0 && idx < state.v1.length - 1 ? v1ClipStart(state.v1[idx + 1]) : Infinity;
          const maxSegFromNext = Number.isFinite(nextStart)
            ? ((nextStart - v1ClipStart(c)) * speed) / mult
            : Infinity;
          const maxOut = Number.isFinite(maxSegFromNext)
            ? Math.min(maxDur, c.in_sec + maxSegFromNext)
            : maxDur;
          c.out_sec = round2(clamp(d.origOut + dSrc, c.in_sec + MIN_CLIP_LEN, Math.max(c.in_sec + MIN_CLIP_LEN, maxOut)));
        } else {
          c.out_sec = round2(clamp(d.origOut + dSrc, d.origIn + MIN_CLIP_LEN, maxDur));
        }
        const newEnd = clipStart + (((c.out_sec - c.in_sec) * mult) / speed);
        if (snappedTo !== null && Math.abs(newEnd - snappedTo) < 0.02) {
          showSnapLine(snappedTo);
        } else {
          hideSnapLine();
        }
      }

      const trimStart = d.trackType === "v1" ? v1ClipStart(c) : (c.timeline_start || 0);
      const trimEff = d.trackType === "v1" ? v1EffDur(c) : (d.trackType === "v2" ? v2EffDur(c) : a1EffDur(c));
      if (d.el && d.el.isConnected) {
        d.el.style.left = `${((trimStart / d.dur) * 100).toFixed(3)}%`;
        d.el.style.width = `${Math.max(1.2, (trimEff / d.dur) * 100).toFixed(3)}%`;
      }
      showDragTooltip(e.clientX, e.clientY, `${trimStart.toFixed(2)}s \u2013 ${(trimStart + trimEff).toFixed(2)}s (${trimEff.toFixed(2)}s)`);
      return;
    }

    if (d.kind === "fx") {
      const others = state.segments.filter((s) => s.id !== d.seg.id).sort((a, b) => a.start - b.start);
      const prev = others.filter((s) => s.end <= d.origStart + 0.001).pop();
      const next = others.find((s) => s.start >= d.origEnd - 0.001);
      const minBound = prev ? prev.end : 0;
      const maxBound = next ? next.start : d.dur;
      const pts = canSnap ? getSnapPoints({ trackType: "fx", id: d.seg.id }) : null;
      let snappedTo = null;

      if (d.mode === "move") {
        const len = d.origEnd - d.origStart;
        let ns = clamp(d.origStart + dt, minBound, maxBound - len);
        if (canSnap) {
          const res = snapRange(ns, len, pts, 10, d.rect.width, d.dur);
          ns = clamp(res.start, minBound, maxBound - len);
          if (res.snappedTo !== null && (Math.abs(ns - res.snappedTo) < 0.005 || Math.abs(ns + len - res.snappedTo) < 0.005)) {
            snappedTo = res.snappedTo;
          }
        }
        d.seg.start = round2(ns);
        d.seg.end = round2(ns + len);
      } else if (d.mode === "resize-l") {
        let ns = clamp(d.origStart + dt, minBound, d.seg.end - MIN_SEG_LEN);
        if (canSnap) {
          const res = snapTime(ns, pts, 10, d.rect.width, d.dur);
          ns = clamp(res.time, minBound, d.seg.end - MIN_SEG_LEN);
          if (res.snappedTo !== null && Math.abs(ns - res.snappedTo) < 0.005) {
            snappedTo = res.snappedTo;
          }
        }
        d.seg.start = round2(ns);
      } else if (d.mode === "resize-r") {
        let ne = clamp(d.origEnd + dt, d.seg.start + MIN_SEG_LEN, maxBound);
        if (canSnap) {
          const res = snapTime(ne, pts, 10, d.rect.width, d.dur);
          ne = clamp(res.time, d.seg.start + MIN_SEG_LEN, maxBound);
          if (res.snappedTo !== null && Math.abs(ne - res.snappedTo) < 0.005) {
            snappedTo = res.snappedTo;
          }
        }
        d.seg.end = round2(ne);
      }
      if (snappedTo !== null) showSnapLine(snappedTo);
      else hideSnapLine();

      if (d.el && d.el.isConnected) {
        d.el.style.left = `${((d.seg.start / d.dur) * 100).toFixed(3)}%`;
        d.el.style.width = `${Math.max(1.0, ((d.seg.end - d.seg.start) / d.dur) * 100).toFixed(3)}%`;
      }
      const fxLen = Math.max(0, d.seg.end - d.seg.start);
      showDragTooltip(e.clientX, e.clientY, `${d.seg.start.toFixed(2)}s \u2013 ${d.seg.end.toFixed(2)}s (${fxLen.toFixed(2)}s)`);
    }
  });

  const finishDrag = (commitCrossTrack) => {
    const d = state.dragState;
    if (!d) return;
    clearTrackDragOver();
    state.dragState = null;
    hideSnapLine();
    hideDragTooltip();

    if (commitCrossTrack && d.kind === "clip-slide" && d.targetTrack && d.targetTrack !== d.trackType) {
      moveClipToTrack(d.trackType, d.targetTrack, d.clip, d.pendingTargetStart);
      return;
    }

    if (d.kind === "ytp-kf") {
      d.el?.classList.remove("dragging");
      if (!d.moved) {
        seekSequenceTo(d.marker.t);
        callbacks.renderAll();
      } else if (d.historyPushed) {
        sortYtpMarkers();
        callbacks.renderAll();
        scheduleAutosave();
      }
      return;
    }

    if (d.historyPushed) {
      if (d.kind === "fx") {
        renderFxTrack();
        callbacks.renderFxInspector();
        updatePlayheadUI();
        renderPreviewFrame();
      } else {
        callbacks.renderAll();
      }
      scheduleAutosave();
    }
  };

  // Single mouseup listener (no duplicate mouseup + pointerup)
  document.addEventListener("mouseup", () => finishDrag(true));
  window.addEventListener("blur", () => {
    finishDrag(false);
    state.draggingMedia = null;
    clearDropGhosts();
  });
  document.addEventListener("dragend", () => {
    state.draggingMedia = null;
    clearDropGhosts();
    hideSnapLine();
    hideDragTooltip();
  });

  bindTrackDrop(el("nle-v1-track"), "v1");
  bindTrackDrop(el("nle-v2-track"), "v2");
  for (const track of AUDIO_TRACKS) {
    bindTrackDrop(el(`nle-${track}-track`), track);
  }
}
