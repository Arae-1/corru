/**
 * YTP timeline actions: markers, snippet/range effects, auto-chop, and repeat expansion.
 */

import { el, clamp, round2, showToast } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  MIN_CLIP_LEN,
  normalizeClipSpeed,
  normalizeClipCrop,
  isAudioTrack,
  getAudioTrackArray,
  v1EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  sortYtpMarkers,
  getTimelineDuration,
  toggleClipEarrape,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import {
  getV1ClipAtTime,
  getV1ClipWindow,
  seekSequenceTo,
  syncSourcePreviewToPlayhead,
} from "../playback.js";
import { resolveYtpMarkerPair } from "./render.js";
import {
  makeBaseClipData,
  rippleShiftDownstreamV1,
  splitV1ClipRaw,
  splitClipAtTime,
  selectItem,
} from "./interactions.js";

const V1_ONLY_YTP_MODES = new Set(["stutter3", "stutter4", "pingpong"]);
const VIDEO_ONLY_YTP_MODES = new Set(["fliph"]);
const YTP_SPEED_MODES = {
  quarter: 0.25,
  half: 0.5,
  fast: 2.0,
  fast4: 4.0,
  fast8: 8.0,
};
const ALL_YTP_MODES = new Set([
  "stutter3",
  "stutter4",
  "pingpong",
  "reverse",
  "earrape",
  ...Object.keys(YTP_SPEED_MODES),
  "fliph",
  "mute",
]);

function getYtpModeUnsupportedReason(mode, trackType = "v1") {
  const isCustomSpeed =
    typeof mode === "string" &&
    mode.startsWith("speed:") &&
    Number.isFinite(Number(mode.slice(6))) &&
    Number(mode.slice(6)) > 0;
  if (!isCustomSpeed && !ALL_YTP_MODES.has(mode)) {
    return `Unsupported YTP action: ${mode}`;
  }
  if (trackType !== "v1" && V1_ONLY_YTP_MODES.has(mode)) {
    return `${mode} is only supported on V1 clips`;
  }
  if (isAudioTrack(trackType) && VIDEO_ONLY_YTP_MODES.has(mode)) {
    return "Flip H is only supported on video clips";
  }
  return null;
}

export function applyYtpModeToClip(clip, mode, trackType = "v1") {
  if (!clip) return { ok: false, reason: "No target clip" };
  const reason = getYtpModeUnsupportedReason(mode, trackType);
  if (reason) return { ok: false, reason };

  if (mode === "stutter3") {
    clip.repeat = (clip.repeat || 1) === 3 ? 1 : 3;
  } else if (mode === "stutter4") {
    clip.repeat = (clip.repeat || 1) === 4 ? 1 : 4;
  } else if (mode === "pingpong") {
    clip.pingpong = !clip.pingpong;
  } else if (mode === "reverse") {
    clip.reverse = !clip.reverse;
  } else if (mode === "earrape") {
    toggleClipEarrape(clip);
  } else if (mode in YTP_SPEED_MODES) {
    const target = YTP_SPEED_MODES[mode];
    clip.speed = Math.abs((clip.speed ?? 1) - target) <= 0.05 ? 1.0 : target;
  } else if (typeof mode === "string" && mode.startsWith("speed:")) {
    clip.speed = normalizeClipSpeed(mode.slice(6));
  } else if (mode === "fliph") {
    clip.flip_h = !clip.flip_h;
  } else if (mode === "mute") {
    clip.mute = !clip.mute;
  }
  return { ok: true };
}

function resolveTargetClipForYtp() {
  const selType = state.selection?.type;
  const selId = state.selection?.id;
  if (selType === "v1") {
    const clip = state.v1.find((c) => c.id === selId) || null;
    if (clip) return { clip, trackType: "v1" };
  } else if (selType === "v2") {
    const clip = state.v2.find((c) => c.id === selId) || null;
    if (clip) return { clip, trackType: "v2" };
  } else if (isAudioTrack(selType)) {
    const clip = getAudioTrackArray(selType).find((c) => c.id === selId) || null;
    if (clip) return { clip, trackType: selType };
  }
  const hit = getV1ClipAtTime(state.playheadSec);
  const clip = hit?.clip || state.v1[0] || null;
  return clip ? { clip, trackType: "v1" } : { clip: null, trackType: null };
}

export function addYtpMarkerAt(t = state.playheadSec) {
  const dur = getTimelineDuration();
  const clampedT = round2(clamp(Number(t) || 0, 0, dur));
  const existing = state.ytpMarkers.find((m) => Math.abs(m.t - clampedT) <= 0.02);
  if (existing) {
    state.selection = { type: null, id: null };
    state.selectedKeyframe = { kind: "ytp", id: existing.id, t: existing.t, v2Id: null };
    emit("keyframe:navigated");
    seekSequenceTo(existing.t);
    emit("render:all");
    return existing;
  }
  pushHistory();
  const marker = { id: state.nextId++, t: clampedT };
  state.ytpMarkers.push(marker);
  sortYtpMarkers();
  state.selection = { type: null, id: null };
  state.selectedKeyframe = { kind: "ytp", id: marker.id, t: marker.t, v2Id: null };
  emit("keyframe:navigated");
  emit("render:all");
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
  emit("render:all");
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
  emit("render:all");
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
  state.selection = { type: null, id: null };
  state.selectedKeyframe = { kind: "ytp", id: target.id, t: target.t, v2Id: null };
  emit("keyframe:navigated");
  seekSequenceTo(target.t);
  emit("render:all");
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
  emit("render:all");
  return true;
}

export function applyYtpAction(mode, windowSec = 0.25, opts = {}) {
  if (el("ytp-use-kf-range")?.checked) {
    const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
    if (kA && kB && kB.t > kA.t) {
      if (applyYtpRange(kA.t, kB.t, mode)) return true;
    }
  }

  const { clip, trackType } = resolveTargetClipForYtp();
  if (!clip || !trackType) return false;

  const unsupportedReason = getYtpModeUnsupportedReason(mode, trackType);
  if (unsupportedReason) {
    showToast(unsupportedReason, "err");
    return false;
  }

  const sliceAtPlayhead = opts.sliceAtPlayhead ?? Boolean(el("ytp-slice-at-playhead")?.checked);

  let target = clip;
  let didSlice = false;

  if (sliceAtPlayhead && trackType === "v1") {
    const win = getV1ClipWindow(clip.id);
    if (!win) return false;

    const clipStart = win.start;
    const clipEnd = win.end;
    const w = clamp(Number(windowSec) || 0.25, MIN_CLIP_LEN, 5.0);
    const basePassDur = (clip.out_sec - clip.in_sec) / (clip.speed || 1);
    const isStacked = (clip.repeat || 1) > 1 || Boolean(clip.pingpong);

    pushHistory();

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
      didSlice = true;
    }
  } else {
    pushHistory();
  }

  if (trackType === "v1") {
    const idx = state.v1.findIndex((c) => c.id === target.id);
    const oldEnd = v1ClipEnd(target);
    const res = applyYtpModeToClip(target, mode, trackType);
    if (!res.ok) {
      showToast(res.reason, "err");
      return false;
    }
    const newEnd = v1ClipEnd(target);
    rippleShiftDownstreamV1(idx, round2(newEnd - oldEnd), newEnd);
  } else {
    const res = applyYtpModeToClip(target, mode, trackType);
    if (!res.ok) {
      showToast(res.reason, "err");
      return false;
    }
  }

  selectItem(trackType, target.id);
  if (didSlice) {
    state.playheadSec = v1ClipStart(target);
  }
  emit("render:all");
  syncSourcePreviewToPlayhead(true);
  scheduleAutosave();
  return true;
}

function sliceSrcBounds(clip, relStart, relEnd, minSrcSpan = 0.01) {
  const speed = normalizeClipSpeed(clip.speed);
  const clipIn = Number(clip.in_sec) || 0;
  const clipOut = Number(clip.out_sec) || 0;
  const totalSrc = Math.max(minSrcSpan, clipOut - clipIn);
  const dStart = clamp(relStart * speed, 0, totalSrc);
  const dEnd = clamp(relEnd * speed, 0, totalSrc);
  let subIn;
  let subOut;
  if (clip.reverse) {
    subOut = round2(clamp(clipOut - dStart, clipIn, clipOut));
    subIn = round2(clamp(clipOut - dEnd, clipIn, subOut));
  } else {
    subIn = round2(clamp(clipIn + dStart, clipIn, clipOut));
    subOut = round2(clamp(clipIn + dEnd, subIn, clipOut));
  }
  if (subOut - subIn < minSrcSpan && totalSrc >= minSrcSpan) {
    if (clip.reverse) {
      subIn = round2(Math.max(clipIn, subOut - minSrcSpan));
    } else {
      subOut = round2(Math.min(clipOut, subIn + minSrcSpan));
    }
  }
  return { in_sec: subIn, out_sec: subOut };
}

function resolveCrashAnchorAndDur(clipStart, clipEnd, durationSec) {
  const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
  if (el("ytp-use-kf-range")?.checked && kA && kB && kB.t > kA.t + 0.03) {
    const anchor = round2(clamp(kA.t, clipStart, Math.max(clipStart, clipEnd - 0.01)));
    const totalDur = round2(clamp(kB.t - kA.t, 0.25, 30.0));
    return { anchor, totalDur };
  }
  const rawAnchor = state.playheadSec >= clipStart && state.playheadSec < clipEnd ? state.playheadSec : clipStart;
  const anchor = round2(clamp(rawAnchor, clipStart, Math.max(clipStart, clipEnd - 0.01)));
  const totalDur = round2(clamp(Number(durationSec) || 1.5, 0.25, 30.0));
  return { anchor, totalDur };
}

function computeSrcAnchor(clip, clipStart, anchor) {
  const speed = normalizeClipSpeed(clip.speed);
  const clipIn = Number(clip.in_sec) || 0;
  const clipOut = Number(clip.out_sec) || 0;
  const maxAnchor = Math.max(clipIn, clipOut - 0.05);
  const rel = Math.max(0, anchor - clipStart) * speed;
  if (clip.reverse) {
    return round2(clamp(clipOut - rel, clipIn, maxAnchor));
  }
  return round2(clamp(clipIn + rel, clipIn, maxAnchor));
}

function clampCrashFragMs(fragMs = 25) {
  const n = Number(fragMs);
  return Number.isFinite(n) && n > 0 ? clamp(n, 1, 200) : 25;
}

function applyYtpCrashV1(durationSec = 1.5, forceMute = true, fragMs = 25) {
  const clampedFragMs = clampCrashFragMs(fragMs);
  let clip = null;
  const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
  if (el("ytp-use-kf-range")?.checked && kA && kB && kB.t > kA.t + 0.03) {
    clip = getV1ClipAtTime(kA.t)?.clip || null;
    if (!clip) return false;
  } else {
    const { clip: resolvedClip, trackType } = resolveTargetClipForYtp();
    if (!resolvedClip || !trackType) return false;
    if (trackType !== "v1") {
      showToast(forceMute ? "Crash Video is only supported on V1 clips" : "Crash Loop is only supported on V1 or Audio clips", "err");
      return false;
    }
    clip = resolvedClip;
  }

  const win = getV1ClipWindow(clip.id);
  if (!win) return false;
  const clipStart = win.start;
  const clipEnd = win.end;
  const { anchor, totalDur } = resolveCrashAnchorAndDur(clipStart, clipEnd, durationSec);

  pushHistory();

  let target = clip;
  const idx = state.v1.findIndex((c) => c.id === clip.id);
  if (idx < 0) return false;
  const oldEnd = v1ClipEnd(clip);

  if ((Number(clip.crash_dur) || 0) > 0) {
    target.crash_dur = totalDur;
    target.crash_frag_ms = clampedFragMs;
    target.crash_mode = forceMute ? "video" : "both";
    target.mute = forceMute ? true : Boolean(target.mute);
    target.repeat = 1;
    target.pingpong = false;
    const newEnd = v1ClipEnd(target);
    rippleShiftDownstreamV1(idx, round2(newEnd - oldEnd), newEnd);
  } else {
    const hasPrefix = anchor > clipStart + 0.04;
    const hasSuffix = clipEnd - anchor >= 0.04;
    const srcAnchor = computeSrcAnchor(clip, clipStart, anchor);

    const pieces = [];
    let cursor = round2(clipStart);
    if (hasPrefix) {
      const prefixBounds = sliceSrcBounds(clip, 0, anchor - clipStart);
      const prefix = {
        ...clip,
        id: state.nextId++,
        timeline_start: cursor,
        ...prefixBounds,
        crash_dur: 0,
        repeat: 1,
        pingpong: false,
        mosh_after: false,
      };
      pieces.push(prefix);
      cursor = round2(cursor + v1EffDur(prefix));
    }

    const crashFrag = {
      ...clip,
      timeline_start: cursor,
      in_sec: srcAnchor,
      out_sec: round2(srcAnchor + 0.05),
      crash_dur: totalDur,
      crash_frag_ms: clampedFragMs,
      crash_mode: forceMute ? "video" : "both",
      mute: forceMute ? true : Boolean(clip.mute),
      repeat: 1,
      pingpong: false,
      mosh_after: hasSuffix ? false : clip.mosh_after,
    };
    pieces.push(crashFrag);
    cursor = round2(cursor + v1EffDur(crashFrag));
    target = crashFrag;

    if (hasSuffix) {
      const suffixBounds = sliceSrcBounds(clip, anchor - clipStart, clipEnd - clipStart);
      const suffix = {
        ...clip,
        id: state.nextId++,
        timeline_start: cursor,
        ...suffixBounds,
        crash_dur: 0,
        repeat: 1,
        pingpong: false,
        mosh_after: clip.mosh_after,
      };
      pieces.push(suffix);
      cursor = round2(cursor + v1EffDur(suffix));
    }

    state.v1.splice(idx, 1, ...pieces);
    rippleShiftDownstreamV1(idx + pieces.length - 1, round2(cursor - oldEnd), cursor);
  }

  selectItem("v1", target.id);
  state.playheadSec = v1ClipStart(target);
  syncSourcePreviewToPlayhead(true);
  emit("render:all");
  scheduleAutosave();
  return true;
}

export function applyYtpCrashVideo(durationSec = 1.5, fragMs = 25) {
  return applyYtpCrashV1(durationSec, true, fragMs);
}

export function applyYtpCrashLoop(durationSec = 1.5, opts = { video: true, audio: true, fragMs: 25 }) {
  const crashVideo = opts?.video !== false;
  const crashAudio = opts?.audio !== false;
  const fragMs = clampCrashFragMs(opts?.fragMs);
  if (!crashVideo && !crashAudio) {
    showToast("Select Video and/or Audio", "err");
    return false;
  }
  if (crashVideo && !crashAudio) {
    return applyYtpCrashVideo(durationSec, fragMs);
  }
  if (!crashVideo && crashAudio) {
    return applyYtpCrashAudio(durationSec, fragMs);
  }
  const { trackType } = resolveTargetClipForYtp();
  if (isAudioTrack(trackType)) {
    return applyYtpCrashAudio(durationSec, fragMs);
  }
  return applyYtpCrashV1(durationSec, false, fragMs);
}

export function applyYtpCrashAudio(durationSec = 1.5, fragMs = 25) {
  const clampedFragMs = clampCrashFragMs(fragMs);
  let { clip, trackType } = resolveTargetClipForYtp();
  const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
  if (el("ytp-use-kf-range")?.checked && kA && kB && kB.t > kA.t + 0.03 && !isAudioTrack(trackType)) {
    const hit = getV1ClipAtTime(kA.t);
    if (hit?.clip) {
      clip = hit.clip;
      trackType = "v1";
    }
  }
  if (!clip || !trackType) return false;

  if (isAudioTrack(trackType)) {
    const clipStart = Math.max(0, Number(clip.timeline_start) || 0);
    const clipEnd = clipStart + a1EffDur(clip);
    const { anchor, totalDur } = resolveCrashAnchorAndDur(clipStart, clipEnd, durationSec);

    const list = getAudioTrackArray(trackType);
    const idx = list.findIndex((c) => c.id === clip.id);
    if (idx < 0) return false;

    pushHistory();

    let target = clip;
    if ((Number(clip.crash_dur) || 0) > 0) {
      target.crash_dur = totalDur;
      target.crash_frag_ms = clampedFragMs;
      target.crash_mode = "audio";
      target.repeat = 1;
      target.mute = false;
    } else {
      const hasPrefix = anchor > clipStart + 0.04;
      const hasSuffix = clipEnd - anchor >= 0.04;
      const srcAnchor = computeSrcAnchor(clip, clipStart, anchor);

      const pieces = [];
      if (hasPrefix) {
        const prefixBounds = sliceSrcBounds(clip, 0, anchor - clipStart);
        pieces.push({
          ...clip,
          id: state.nextId++,
          timeline_start: round2(clipStart),
          ...prefixBounds,
          crash_dur: 0,
          repeat: 1,
        });
      }

      const crashFrag = {
        ...clip,
        timeline_start: round2(anchor),
        in_sec: srcAnchor,
        out_sec: round2(srcAnchor + 0.05),
        crash_dur: totalDur,
        crash_frag_ms: clampedFragMs,
        crash_mode: "audio",
        repeat: 1,
        mute: false,
      };
      pieces.push(crashFrag);
      target = crashFrag;

      if (hasSuffix) {
        const suffixBounds = sliceSrcBounds(clip, anchor - clipStart, clipEnd - clipStart);
        pieces.push({
          ...clip,
          id: state.nextId++,
          timeline_start: round2(anchor + totalDur),
          ...suffixBounds,
          crash_dur: 0,
          repeat: 1,
        });
      }

      list.splice(idx, 1, ...pieces);
    }

    selectItem(trackType, target.id);
    state.playheadSec = Math.max(0, Number(target.timeline_start) || 0);
    syncSourcePreviewToPlayhead(true);
    emit("render:all");
    scheduleAutosave();
    return true;
  }

  if (trackType === "v1") {
    const win = getV1ClipWindow(clip.id);
    if (!win) return false;
    const clipStart = win.start;
    const clipEnd = win.end;
    const { anchor, totalDur } = resolveCrashAnchorAndDur(clipStart, clipEnd, durationSec);
    const srcAnchor = computeSrcAnchor(clip, clipStart, anchor);
    const idx = state.v1.findIndex((c) => c.id === clip.id);
    if (idx < 0) return false;

    pushHistory();

    // Split V1 across [anchor, min(clipEnd, anchor + totalDur)] and mute that span
    // so V1's original audio does not play underneath the A1 crash buzz.
    const spanEnd = round2(Math.min(clipEnd, anchor + totalDur));
    const hasPrefix = anchor - clipStart >= 0.04;
    const hasMuteSpan = spanEnd - anchor >= 0.04;
    const hasSuffix = clipEnd - spanEnd >= 0.04;
    if (hasMuteSpan) {
      const v1Pieces = [];
      if (hasPrefix) {
        const prefixBounds = sliceSrcBounds(clip, 0, anchor - clipStart);
        v1Pieces.push({
          ...clip,
          id: state.nextId++,
          timeline_start: round2(clipStart),
          ...prefixBounds,
          repeat: 1,
          pingpong: false,
          mosh_after: false,
        });
      }
      const midBounds = sliceSrcBounds(clip, anchor - clipStart, spanEnd - clipStart);
      v1Pieces.push({
        ...clip,
        id: hasPrefix ? state.nextId++ : clip.id,
        timeline_start: round2(anchor),
        ...midBounds,
        mute: true,
        repeat: 1,
        pingpong: false,
        mosh_after: hasSuffix ? false : clip.mosh_after,
      });
      if (hasSuffix) {
        const suffixBounds = sliceSrcBounds(clip, spanEnd - clipStart, clipEnd - clipStart);
        v1Pieces.push({
          ...clip,
          id: state.nextId++,
          timeline_start: spanEnd,
          ...suffixBounds,
          repeat: 1,
          pingpong: false,
          mosh_after: clip.mosh_after,
        });
      }
      state.v1.splice(idx, 1, ...v1Pieces);
    }

    const newAudioClip = {
      id: state.nextId++,
      path: clip.path,
      name: clip.name,
      maxDur: clip.maxDur,
      timeline_start: round2(anchor),
      in_sec: srcAnchor,
      out_sec: round2(srcAnchor + 0.05),
      crash_dur: totalDur,
      crash_frag_ms: clampedFragMs,
      crash_mode: "audio",
      speed: normalizeClipSpeed(clip.speed),
      reverse: Boolean(clip.reverse),
      volume: Number.isFinite(Number(clip.volume)) ? Number(clip.volume) : 1.0,
      earrape: Number.isFinite(Number(clip.earrape)) ? Number(clip.earrape) : 0,
      repeat: 1,
      mute: false,
    };
    state.a1.push(newAudioClip);

    selectItem("a1", newAudioClip.id);
    state.playheadSec = newAudioClip.timeline_start;
    syncSourcePreviewToPlayhead(true);
    emit("render:all");
    scheduleAutosave();
    return true;
  }

  showToast("Crash Audio is only supported on V1 or audio clips", "err");
  return false;
}

export const applyYtpSnippetAtPlayhead = applyYtpAction;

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
      ...normalizeClipCrop(src),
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
  emit("render:all");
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
    ((Number(clip.out_sec) || 0) - (Number(clip.in_sec) || 0)) / normalizeClipSpeed(clip.speed)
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
      ...normalizeClipCrop(clip),
      mute: Boolean(clip.mute),
      mosh_after: i === passes - 1 ? Boolean(clip.mosh_after) : false,
      bloom: Number.isFinite(Number(clip.bloom)) ? clamp(Number(clip.bloom), 0.1, 0.5) : 0.35,
    });
  }

  state.v1.splice(targetIdx, 1, ...expanded);
  selectItem("v1", expanded[0].id);
  syncSourcePreviewToPlayhead(true);
  emit("render:all");
  scheduleAutosave();
}

// --- Selection, Duplicate, Delete & Navigation ---

