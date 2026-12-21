/**
 * Timeline interactions: clip CRUD, split, selection, event delegation on #nle-tracks-inner,
 * and barrel re-exports for ytpActions, contextMenu, and drag modules.
 */

import { el, clamp, round2, formatTimecode, showToast } from "../dom.js";
import { emit, on } from "../bus.js";
import {
  state,
  MIN_CLIP_LEN,
  MIN_SEG_LEN,
  normalizeClipSpeed,
  AUDIO_TRACKS,
  ALL_TRACKS,
  isAudioTrack,
  getAudioTrackArray,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  totalDuration,
  getTimelineDuration,
  cloneHooks,
  cloneV2Clip,
  pushHistory,
} from "../state.js";
import {
  getSelectedFxSegment,
  getActiveTargetHooks,
  setActiveFxTrack,
  syncHooksUI,
  updateHooksTargetUI,
  updateHooksEditability,
  updateGlobalKeyframeControlsState,
  syncSlidersToPlayhead,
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
} from "../playback.js";
import { sortSegments, renderTimeline, renderFxTrack, setTimelineZoom } from "./render.js";
import {
  addYtpMarkerAt,
  deleteYtpMarker,
  deleteYtpMarkerAtPlayhead,
  clearYtpMarkers,
  jumpToYtpMarker,
  applyYtpRange,
  applyYtpSnippetAtPlayhead,
  applyYtpCrashVideo,
  applyYtpCrashAudio,
  applyYtpCrashLoop,
  autoYtpChop,
  expandV1Repeats,
} from "./ytpActions.js";
import { closeContextMenu, openContextMenu, buildNleContextMenuItems } from "./contextMenu.js";
import {
  timeFromClientX,
  showSnapLine,
  hideSnapLine,
  showDragTooltip,
  hideDragTooltip,
  clearDropGhosts,
  getSnapPoints,
  snapTime,
  snapRange,
  startClipSlideDrag,
  startClipTrimDrag,
  startFxDrag,
  startV2KeyframeDrag,
  startFxKeyframeDrag,
  startFxTrackKeyframeDrag,
  setupTimelineDragListeners,
} from "./drag.js";

export {
  addYtpMarkerAt,
  deleteYtpMarker,
  deleteYtpMarkerAtPlayhead,
  clearYtpMarkers,
  jumpToYtpMarker,
  applyYtpRange,
  applyYtpSnippetAtPlayhead,
  applyYtpCrashVideo,
  applyYtpCrashAudio,
  applyYtpCrashLoop,
  autoYtpChop,
  expandV1Repeats,
  closeContextMenu,
  openContextMenu,
  showSnapLine,
  hideSnapLine,
  showDragTooltip,
  hideDragTooltip,
  clearDropGhosts,
  getSnapPoints,
  snapTime,
  snapRange,
};

// --- Clip Creation & Editing ---

export function makeBaseClipData(path, durationOverride = 0) {
  const meta = getInputMetaByPath(path);
  const isImage = meta?.mediaType === "image" || meta?.media_type === "image" || /\.(png|jpe?g|webp|bmp|gif)$/i.test(path);
  const maxDur = isImage
    ? 600
    : Math.max(MIN_CLIP_LEN, Number(durationOverride || (meta && meta.duration) || 3.0));
  const outSec = isImage
    ? round2(Math.max(MIN_CLIP_LEN, Math.min(600, Number(durationOverride) || 3.0)))
    : round2(maxDur);
  const name = meta ? meta.name : path.split("/").pop();
  return {
    id: state.nextId++,
    path,
    name,
    is_image: isImage,
    maxDur,
    in_sec: 0,
    out_sec: outSec,
    speed: 1.0,
    volume: 1.0,
    earrape: 0,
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
    crop_l: 0,
    crop_r: 0,
    crop_t: 0,
    crop_b: 0,
    mute: false,
    mosh_after: false,
    bloom: 0.75,
  };
  state.v1.push(clip);
  selectItem("v1", clip.id);
  emit("render:all");
}

export function addV2Clip(path, timelineStart = 0, durationOverride = 0) {
  pushHistory();
  const base = makeBaseClipData(path, durationOverride);
  const clip = {
    ...base,
    timeline_start: round2(Math.max(0, timelineStart)),
    blend: base.is_image ? "normal" : "difference",
    opacity: base.is_image ? 1.0 : 0.8,
    scale: 1.0,
    x: 0.5,
    y: 0.5,
    flip_h: false,
    flip_v: false,
    crop_l: 0,
    crop_r: 0,
    crop_t: 0,
    crop_b: 0,
    mute: true,
    keyframes: [],
  };
  state.v2.push(clip);
  selectItem("v2", clip.id);
  emit("render:all");
}

export function addAudioClip(track, path, timelineStart = 0, durationOverride = 0) {
  if (!isAudioTrack(track)) return null;
  const meta = getInputMetaByPath(path);
  const isImage = meta?.mediaType === "image" || meta?.media_type === "image" || /\.(png|jpe?g|webp|bmp|gif)$/i.test(path);
  if (isImage) {
    showToast("Images can only be added to V1 or V2", "err");
    return null;
  }
  pushHistory();
  const base = makeBaseClipData(path, durationOverride);
  const clip = {
    ...base,
    timeline_start: round2(Math.max(0, timelineStart)),
    mute: false,
  };
  getAudioTrackArray(track).push(clip);
  selectItem(track, clip.id);
  emit("render:all");
}

export function rippleShiftDownstreamV1(idx, shift, minCursor) {
  if (idx < 0 || Math.abs(shift) <= 0.001) return;
  let cursor = minCursor;
  for (let i = idx + 1; i < state.v1.length; i++) {
    const shifted = round2(Math.max(cursor, v1ClipStart(state.v1[i]) + shift));
    state.v1[i].timeline_start = shifted;
    cursor = shifted + v1EffDur(state.v1[i]);
  }
}

function computeSplitSrc(trackType, clip, relTimeline) {
  const speed = normalizeClipSpeed(clip.speed);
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

export function splitV1ClipRaw(clip, t) {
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
    emit("render:all");
    showToast("Clip split");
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
  emit("render:all");
  showToast("Clip split");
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
      emit("render:all");
      showToast("FX segment split");
      return;
    }
    if (state.lastClickedTrack === "fx") {
      emit("fx:addSegment");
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
    emit("render:all");
  }
}

function getTrackClipList(trackType) {
  if (trackType === "v1") return state.v1;
  if (trackType === "v2") return state.v2;
  if (isAudioTrack(trackType)) return getAudioTrackArray(trackType);
  return null;
}

function getJoinFailureReason(trackType, left, right) {
  if (!left || !right || left.id === right.id) return "No adjacent clip";
  const list = getTrackClipList(trackType);
  if (!list || !list.includes(left) || !list.includes(right)) {
    return "Clips must be on the same track";
  }
  if (!left.path || left.path !== right.path) return "Different media source";
  const leftSpeed = Number(left.speed) || 1;
  const rightSpeed = Number(right.speed) || 1;
  if (Math.abs(leftSpeed - rightSpeed) > 0.001) return "Speed mismatch";
  if (Boolean(left.reverse) !== Boolean(right.reverse)) return "Reverse mismatch";
  if ((left.repeat || 1) > 1 || left.pingpong || (right.repeat || 1) > 1 || right.pingpong) {
    return "Expand repeats/ping-pong first";
  }
  const rev = Boolean(left.reverse);
  const gap = rev ? Math.abs(right.out_sec - left.in_sec) : Math.abs(left.out_sec - right.in_sec);
  if (gap > 0.05) return "Source ranges not contiguous";
  return "";
}

/**
 * Check whether two clips on the same track can be joined seamlessly.
 */
export function canJoinClips(trackType, left, right) {
  return getJoinFailureReason(trackType, left, right) === "";
}

/**
 * Find the adjacent neighbor ("next" or "prev") in timeline order and evaluate joinability.
 */
export function getJoinableNeighbor(trackType, clipId, direction = "next") {
  const list = getTrackClipList(trackType);
  if (!list || list.length < 2) {
    return { left: null, right: null, canJoin: false, reason: "No adjacent clip" };
  }
  const ordered = [...list].sort((a, b) => (a.timeline_start || 0) - (b.timeline_start || 0));
  const idx = ordered.findIndex((c) => c.id === clipId);
  if (idx < 0) {
    return { left: null, right: null, canJoin: false, reason: "Clip not found" };
  }
  const neighborIdx = direction === "prev" ? idx - 1 : idx + 1;
  if (neighborIdx < 0 || neighborIdx >= ordered.length) {
    return {
      left: null,
      right: null,
      canJoin: false,
      reason: direction === "prev" ? "No previous clip" : "No next clip",
    };
  }
  const left = direction === "prev" ? ordered[neighborIdx] : ordered[idx];
  const right = direction === "prev" ? ordered[idx] : ordered[neighborIdx];
  const reason = getJoinFailureReason(trackType, left, right);
  return { left, right, canJoin: reason === "", reason };
}

/**
 * Join a clip with its adjacent neighbor ("next" or "prev") into the left clip.
 */
export function joinClipWithNeighbor(trackType, clipId, direction = "next") {
  const { left, right, canJoin } = getJoinableNeighbor(trackType, clipId, direction);
  if (!canJoin || !left || !right) return false;

  pushHistory();

  if (trackType === "v1") {
    sortV1();
  }
  const list = getTrackClipList(trackType);
  const rightIdx = list ? list.findIndex((c) => c.id === right.id) : -1;
  const oldRightEnd = trackType === "v1" ? round2(v1ClipEnd(right)) : 0;

  if (Boolean(left.reverse)) {
    left.in_sec = right.in_sec;
  } else {
    left.out_sec = right.out_sec;
  }
  if (!left.mosh_after && right.mosh_after) {
    left.mosh_after = right.mosh_after;
  }

  if (trackType === "v1") {
    const newLeftEnd = round2(v1ClipEnd(left));
    rippleShiftDownstreamV1(rightIdx, round2(newLeftEnd - oldRightEnd), newLeftEnd);
  }
  if (list && rightIdx >= 0) {
    list.splice(rightIdx, 1);
  }

  selectItem(trackType, left.id);
  emit("render:all");
  syncSourcePreviewToPlayhead();
  showToast("Clips joined");
  return true;
}

/**
 * Join the currently selected clip (or clip under the playhead) with its neighbor.
 */
export function joinSelectedClip(direction = "next") {
  const { type, id } = state.selection || {};
  let targetType = null;
  let targetId = null;

  if ((type === "v1" || type === "v2" || isAudioTrack(type)) && id != null) {
    const list = getTrackClipList(type);
    if (list?.some((c) => c.id === id)) {
      targetType = type;
      targetId = id;
    }
  }

  if (!targetType) {
    const t = clamp(state.playheadSec, 0, getTimelineDuration());
    const v1Under = getV1ClipAtTime(t);
    if (v1Under?.clip) {
      targetType = "v1";
      targetId = v1Under.clip.id;
    } else {
      const v2Under = getV2ClipAtTime(t);
      if (v2Under) {
        targetType = "v2";
        targetId = v2Under.id;
      } else {
        for (const track of AUDIO_TRACKS) {
          const audioUnder = getAudioClipAtTime(track, t);
          if (audioUnder) {
            targetType = track;
            targetId = audioUnder.id;
            break;
          }
        }
      }
    }
  }

  if (!targetType || targetId == null) {
    showToast("Select a clip to join");
    return false;
  }

  const { canJoin, reason } = getJoinableNeighbor(targetType, targetId, direction);
  if (!canJoin) {
    showToast(reason || "Cannot join clips");
    return false;
  }
  return joinClipWithNeighbor(targetType, targetId, direction);
}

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
  emit("render:all");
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
  emit("render:all");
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
  emit("render:all");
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
  emit("render:all");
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

  syncHooksUI(getActiveTargetHooks());
  updateHooksTargetUI();
  updateHooksEditability();
  updateGlobalKeyframeControlsState();
  emit("render:inspector");
  renderTimeline();
  if (type === "fx") {
    emit("dock:switch", "hooks");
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
  emit("render:all");
}

let lastPointerX = null;
let lastPointerY = null;

on("keyframe:navigated", () => {
  lastPointerX = null;
  lastPointerY = null;
});

function getHoveredKeyframe() {
  if (lastPointerX === null || lastPointerY === null) return null;
  const hit = document.elementFromPoint(lastPointerX, lastPointerY);
  const kfEl = hit?.closest?.(".fx-kf-diamond, .fx-track-kf-diamond, .v2-kf-diamond");
  if (!kfEl) return null;
  if (kfEl.classList.contains("fx-kf-diamond")) {
    const segId = Number(kfEl.dataset.segId);
    const t = Number(kfEl.dataset.kfT);
    return Number.isFinite(segId) && Number.isFinite(t) ? { kind: "fx", segId, t, v2Id: null } : null;
  }
  if (kfEl.classList.contains("fx-track-kf-diamond")) {
    const trackId = Number(kfEl.dataset.fxTrackId);
    const t = Number(kfEl.dataset.kfT);
    return Number.isFinite(trackId) && Number.isFinite(t) ? { kind: "fx-track", trackId, t, v2Id: null } : null;
  }
  const t = Number(kfEl.dataset.v2KfT);
  const v2Id = Number(kfEl.dataset.v2Id);
  return Number.isFinite(t) && Number.isFinite(v2Id) ? { kind: "v2", t, v2Id } : null;
}

function clearSelectedKeyframe() {
  if (!state.selectedKeyframe) return;
  state.selectedKeyframe = null;
  document.querySelectorAll(".selected-kf").forEach((n) => n.classList.remove("selected-kf"));
}

function deleteKeyframeRef(ref) {
  if (!ref) return false;
  if (ref.kind === "fx") {
    const seg = state.segments.find((s) => s.id === ref.segId);
    const kfs = seg && Array.isArray(seg.keyframes) ? seg.keyframes : [];
    const idx = kfs.findIndex((k) => Math.abs(k.t - ref.t) <= 0.02);
    if (idx < 0) return false;
    pushHistory();
    kfs.splice(idx, 1);
    if (
      state.selectedKeyframe &&
      state.selectedKeyframe.kind === "fx" &&
      state.selectedKeyframe.segId === ref.segId &&
      Math.abs(state.selectedKeyframe.t - ref.t) <= 0.02
    ) {
      state.selectedKeyframe = null;
    }
    syncSlidersToPlayhead();
    emit("render:all");
    return true;
  }
  if (ref.kind === "fx-track") {
    const track = (state.fxTracks || []).find((tr) => tr.id === ref.trackId);
    const kfs = track && Array.isArray(track.keyframes) ? track.keyframes : [];
    const idx = kfs.findIndex((k) => Math.abs(k.t - ref.t) <= 0.02);
    if (idx < 0) return false;
    pushHistory();
    kfs.splice(idx, 1);
    if (
      state.selectedKeyframe &&
      state.selectedKeyframe.kind === "fx-track" &&
      state.selectedKeyframe.trackId === ref.trackId &&
      Math.abs(state.selectedKeyframe.t - ref.t) <= 0.02
    ) {
      state.selectedKeyframe = null;
    }
    syncSlidersToPlayhead();
    emit("render:all");
    return true;
  }
  if (ref.kind === "v2") {
    const clip = state.v2.find((c) => c.id === ref.v2Id);
    const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
    const idx = kfs.findIndex((k) => Math.abs(k.t - ref.t) <= 0.02);
    if (idx < 0) return false;
    pushHistory();
    kfs.splice(idx, 1);
    if (
      state.selectedKeyframe &&
      state.selectedKeyframe.kind === "v2" &&
      state.selectedKeyframe.v2Id === ref.v2Id &&
      Math.abs(state.selectedKeyframe.t - ref.t) <= 0.02
    ) {
      state.selectedKeyframe = null;
    }
    emit("render:all");
    return true;
  }
  if (ref.kind === "ytp") {
    const idx = (state.ytpMarkers || []).findIndex((m) => m.id === ref.id);
    if (idx < 0) return false;
    pushHistory();
    state.ytpMarkers.splice(idx, 1);
    if (state.selectedKeyframe?.kind === "ytp" && state.selectedKeyframe.id === ref.id) {
      state.selectedKeyframe = null;
    }
    emit("render:all");
    return true;
  }
  return false;
}

export function deleteSelected(ripple = false) {
  if (!(ripple && state.selection.type === "v1")) {
    if (state.selectedKeyframe) {
      const deleted = deleteKeyframeRef(state.selectedKeyframe);
      if (!deleted) {
        state.selectedKeyframe = null;
        emit("render:all");
      }
      return;
    }

    const hovered = getHoveredKeyframe();
    if (hovered) {
      deleteKeyframeRef(hovered);
      return;
    }
  }

  const { type, id } = state.selection;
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
  syncHooksUI(getActiveTargetHooks());
  updateHooksTargetUI();
  emit("render:all");
}

// --- Context Menu ---


export function setupTimelineInteractions() {
  const scrollEl = el("nle-tracks-scroll");
  const labelsEl = document.querySelector(".nle-track-labels");
  if (scrollEl && labelsEl) {
    let syncingScroll = false;
    scrollEl.addEventListener("scroll", () => {
      if (syncingScroll) return;
      if (Math.abs(labelsEl.scrollTop - scrollEl.scrollTop) < 1) return;
      syncingScroll = true;
      labelsEl.scrollTop = scrollEl.scrollTop;
      requestAnimationFrame(() => {
        syncingScroll = false;
      });
    });
    labelsEl.addEventListener("scroll", () => {
      if (syncingScroll) return;
      if (Math.abs(scrollEl.scrollTop - labelsEl.scrollTop) < 1) return;
      syncingScroll = true;
      scrollEl.scrollTop = labelsEl.scrollTop;
      requestAnimationFrame(() => {
        syncingScroll = false;
      });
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
      clearSelectedKeyframe();
      const tracksInner = el("nle-tracks-inner");
      const rect = tracksInner ? tracksInner.getBoundingClientRect() : { left: 0, width: 1 };
      const dur = getTimelineDuration();

      const kfPin = e.target.closest(".ytp-marker-pin");
      if (kfPin) {
        e.stopPropagation();
        const kfId = Number(kfPin.dataset.ytpKfId);
        const marker = state.ytpMarkers.find((m) => m.id === kfId);
        if (!marker) return;
        state.selection = { type: null, id: null };
        state.selectedKeyframe = { kind: "ytp", id: marker.id, t: marker.t, v2Id: null };
        kfPin.classList.add("selected-kf");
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
    tracksInner.addEventListener("mousemove", (e) => {
      lastPointerX = e.clientX;
      lastPointerY = e.clientY;
    });
    tracksInner.addEventListener("mouseleave", () => {
      lastPointerX = null;
      lastPointerY = null;
    });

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
        const segId = Number(fxKfEl.dataset.segId);
        const kfT = Number(fxKfEl.dataset.kfT);
        const seg = state.segments.find((s) => s.id === segId);
        const kf = seg && Array.isArray(seg.keyframes)
          ? seg.keyframes.find((k) => Math.abs(k.t - kfT) <= 0.02)
          : null;
        if (!seg || !kf) return;
        selectItem("fx", seg.id);
        state.selectedKeyframe = { kind: "fx", segId: seg.id, t: kf.t, v2Id: null };
        const freshEl = tracksInner.querySelector(`.fx-kf-diamond[data-seg-id="${seg.id}"][data-kf-t="${kf.t}"]`) || fxKfEl;
        freshEl.classList.add("selected-kf");
        startFxKeyframeDrag(e, seg, kf, freshEl);
        return;
      }

      const fxTrackKfEl = e.target.closest(".fx-track-kf-diamond");
      if (fxTrackKfEl) {
        e.stopPropagation();
        const trackId = Number(fxTrackKfEl.dataset.fxTrackId);
        const kfT = Number(fxTrackKfEl.dataset.kfT);
        const track = (state.fxTracks || []).find((tr) => tr.id === trackId);
        const kf = track && Array.isArray(track.keyframes)
          ? track.keyframes.find((k) => Math.abs(k.t - kfT) <= 0.02)
          : null;
        if (!track || !kf) return;
        setActiveFxTrack(trackId);
        state.selectedKeyframe = { kind: "fx-track", trackId: track.id, t: kf.t, v2Id: null };
        const freshEl = tracksInner.querySelector(`.fx-track-kf-diamond[data-fx-track-id="${track.id}"][data-kf-t="${kf.t}"]`) || fxTrackKfEl;
        freshEl.classList.add("selected-kf");
        startFxTrackKeyframeDrag(e, track, kf, freshEl);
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

      const fxTrackEl = e.target.closest(".nle-fx-track");
      if (fxTrackEl) {
        if (state.selection.type !== null) selectItem(null, null);
        else clearSelectedKeyframe();
        const trackId = Number(fxTrackEl.dataset.fxTrackId);
        if (Number.isFinite(trackId)) setActiveFxTrack(trackId);
        else state.lastClickedTrack = `fx-${fxTrackEl.dataset.fxTrackId}`;
        return;
      }

      const trackEl = e.target.closest("#nle-v2-track, #nle-v1-track, #nle-a1-track, #nle-a2-track, #nle-a3-track");
      if (trackEl) {
        if (state.selection.type !== null) selectItem(null, null);
        else clearSelectedKeyframe();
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
  document.addEventListener("click", (e) => {
    const btn = e.target instanceof Element ? e.target.closest("button") : null;
    if (btn && !btn.closest(".modal-backdrop:not(.hidden)")) {
      btn.blur();
    }
  });
  document.addEventListener("change", (e) => {
    const target = e.target;
    if (
      (target instanceof HTMLSelectElement || (target instanceof HTMLInputElement && target.type === "range")) &&
      !target.closest(".modal-backdrop:not(.hidden)")
    ) {
      target.blur();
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
        emit("livefx:set", { enabled: !state.mutedTracks.fx });
      }
      emit("render:all");
      syncAllTracksToPlayhead(state.isPlaying, false);
    });
  });

  setupTimelineDragListeners();
}
