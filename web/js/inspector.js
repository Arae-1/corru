/**
 * Context-sensitive Inspector for V1, V2 (with keyframe controls), A1-A3, Seam,
 * FX Segment (with fade ramps), Global Keyframe controls, and #fx-duration-modal (all 7 fill types).
 * Includes YTP fixes: ripple-shift downstream V1 on duration changes, finite 0 speed clamping,
 * and toggleable Stutter 3x.
 */

import { el, clamp, round2 } from "./dom.js";
import {
  state,
  MIN_CLIP_LEN,
  MIN_SEG_LEN,
  AUDIO_TRACKS,
  isAudioTrack,
  getAudioTrackArray,
  normalizeEase,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  getTimelineDuration,
  cloneHooks,
  interpolateV2Transform,
  pushHistory,
  scheduleAutosave,
} from "./state.js";
import {
  getSelectedFxSegment,
  updateRangePct,
  syncSlidersToPlayhead,
  addOrUpdateGlobalKeyframe,
  deleteGlobalKeyframeAtPlayhead,
  jumpToGlobalKeyframe,
} from "./hooks.js";
import {
  snapCoord,
  snapScale,
  seekSequenceTo,
  renderPreviewFrame,
  getV1ClipAtTime,
} from "./playback.js";
import {
  sortSegments,
  renderRuler,
  renderV2Track,
  renderFxTrack,
  renderTimeline,
  resolveYtpMarkerPair,
} from "./timeline/render.js";
import {
  selectItem,
  duplicateSelected,
  deleteSelected,
  splitAtPlayhead,
  autoYtpChop,
  applyYtpSnippetAtPlayhead,
  applyYtpRange,
  addYtpMarkerAt,
  deleteYtpMarker,
  clearYtpMarkers,
  jumpToYtpMarker,
  toggleReverseSelected,
  expandV1Repeats,
} from "./timeline/interactions.js";

const callbacks = {
  renderAll: () => {},
  switchDockTab: () => {},
};

export function registerInspectorCallbacks(cbs) {
  Object.assign(callbacks, cbs);
}

let pendingFxTarget = null;
let seamBloomPushed = false;

function numOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Apply a mutator to a V1 clip and ripple-shift all downstream V1 clips
 * by the duration delta so clips never overlap or leave unintended gaps.
 */
function updateV1ClipWithRipple(clip, mutator) {
  const idx = state.v1.findIndex((x) => x.id === clip.id);
  const oldEnd = v1ClipEnd(clip);
  pushHistory();
  mutator(clip);
  const newEnd = v1ClipEnd(clip);
  const shift = round2(newEnd - oldEnd);
  if (idx >= 0 && Math.abs(shift) > 0.001) {
    let minCursor = newEnd;
    for (let i = idx + 1; i < state.v1.length; i++) {
      const shifted = round2(Math.max(minCursor, v1ClipStart(state.v1[i]) + shift));
      state.v1[i].timeline_start = shifted;
      minCursor = shifted + v1EffDur(state.v1[i]);
    }
  }
  callbacks.renderAll();
}

// --- FX Duration Modal & Segment Creation ---

function findFreeFxGaps(dur) {
  const gaps = [];
  let cursor = 0;
  for (const seg of state.segments) {
    const s = clamp(seg.start, 0, dur);
    const e = clamp(seg.end, 0, dur);
    if (s - cursor >= MIN_SEG_LEN) {
      gaps.push({ start: cursor, end: s });
    }
    cursor = Math.max(cursor, e);
  }
  if (dur - cursor >= MIN_SEG_LEN) {
    gaps.push({ start: cursor, end: dur });
  }
  return gaps;
}

function resolveFxTarget(anchorSec) {
  const dur = getTimelineDuration();
  if (dur < MIN_SEG_LEN) return null;
  sortSegments();
  const t = clamp(anchorSec, 0, dur);
  const gaps = findFreeFxGaps(dur);
  if (gaps.length === 0) {
    return { splitLongest: true, t };
  }
  const containing = gaps.find((g) => t >= g.start && t <= g.end);
  const chosen = containing || gaps.find((g) => g.start >= t) || gaps[0];
  const anchor = containing ? t : chosen.start;
  return {
    gapStart: chosen.start,
    gapEnd: chosen.end,
    anchor,
    maxGap: round2(chosen.end - chosen.start),
  };
}

function splitLongestFxSegment(t) {
  let longest = null;
  let longestLen = 0;
  for (const seg of state.segments) {
    const len = seg.end - seg.start;
    if (len >= MIN_SEG_LEN * 2 && len > longestLen) {
      longest = seg;
      longestLen = len;
    }
  }
  if (!longest) return;
  const splitAt = (t > longest.start + MIN_SEG_LEN && t < longest.end - MIN_SEG_LEN)
    ? round2(t)
    : round2((longest.start + longest.end) / 2);
  pushHistory();
  const right = {
    id: state.nextId++,
    start: splitAt,
    end: longest.end,
    mode: longest.mode,
    fade_in: longest.fade_in || 0,
    fade_out: longest.fade_out || 0,
    hooks: cloneHooks(longest.hooks),
  };
  longest.end = splitAt;
  state.segments.push(right);
  sortSegments();
  selectItem("fx", right.id);
  callbacks.renderAll();
}

function computeFxRangeInTarget(target, requestedDur) {
  if (!target) return null;
  const segDur = round2(clamp(requestedDur, MIN_SEG_LEN, target.maxGap));
  let segStart = target.anchor;
  if (segStart + segDur > target.gapEnd) {
    segStart = target.gapEnd - segDur;
  }
  segStart = round2(Math.max(target.gapStart, segStart));
  const segEnd = round2(Math.min(target.gapEnd, segStart + segDur));
  if (segEnd - segStart < MIN_SEG_LEN) return null;
  return { start: segStart, end: segEnd, dur: segDur };
}

function createFxSegmentRange(segStart, segEnd) {
  const start = round2(segStart);
  const end = round2(segEnd);
  if (end - start < MIN_SEG_LEN) return;

  pushHistory();
  const seg = {
    id: state.nextId++,
    start,
    end,
    mode: "custom",
    fade_in: 0,
    fade_out: 0,
    hooks: cloneHooks(state.globalHooks),
  };
  state.segments.push(seg);
  sortSegments();
  selectItem("fx", seg.id);
  callbacks.renderAll();
}

function createFxSegmentInTarget(target, requestedDur) {
  const range = computeFxRangeInTarget(target, requestedDur);
  if (!range) return;
  state.lastFxDuration = range.dur;
  createFxSegmentRange(range.start, range.end);
}

function getClipBoundsForMatch() {
  const { type, id } = state.selection || {};
  if (type === "v1") {
    const c = state.v1.find((x) => x.id === id);
    if (c) return [v1ClipStart(c), v1ClipEnd(c)];
  } else if (type === "v2") {
    const c = state.v2.find((x) => x.id === id);
    if (c) {
      const s = Math.max(0, Number(c.timeline_start) || 0);
      return [s, s + v2EffDur(c)];
    }
  } else if (isAudioTrack(type)) {
    const c = getAudioTrackArray(type).find((x) => x.id === id);
    if (c) {
      const s = Math.max(0, Number(c.timeline_start) || 0);
      return [s, s + a1EffDur(c)];
    }
  }

  const t = state.playheadSec;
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
  ];
  for (const windows of tracks) {
    for (const [s, e] of windows) {
      if (t >= s - eps && t <= e + eps) return [s, e];
    }
  }
  return null;
}

function getFxFillRanges(target) {
  if (!target) {
    return { clip: null, left: null, right: null, gap: null, nextKf: null, prevKf: null, betweenKf: null };
  }
  let clipRange = null;
  const clipBounds = getClipBoundsForMatch();
  if (clipBounds) {
    const start = round2(Math.max(target.gapStart, clipBounds[0]));
    const end = round2(Math.min(target.gapEnd, clipBounds[1]));
    if (end - start >= MIN_SEG_LEN) {
      clipRange = { start, end };
    }
  }

  const playhead = round2(state.playheadSec);
  const left = (playhead <= target.gapEnd + 1e-6 && playhead - target.gapStart >= MIN_SEG_LEN)
    ? { start: round2(target.gapStart), end: round2(Math.min(target.gapEnd, playhead)) }
    : null;
  const right = (playhead >= target.gapStart - 1e-6 && target.gapEnd - playhead >= MIN_SEG_LEN)
    ? { start: round2(Math.max(target.gapStart, playhead)), end: round2(target.gapEnd) }
    : null;
  const gap = (target.gapEnd - target.gapStart >= MIN_SEG_LEN)
    ? { start: round2(target.gapStart), end: round2(target.gapEnd) }
    : null;

  const sortedKfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  let prevKfObj = null;
  let nextKfObj = null;
  for (const kf of sortedKfs) {
    if (kf.t < playhead - 1e-6) prevKfObj = kf;
    if (!nextKfObj && kf.t > playhead + 1e-6) nextKfObj = kf;
  }
  let nextKf = null;
  if (nextKfObj) {
    const s = round2(Math.max(target.gapStart, playhead));
    const e = round2(Math.min(target.gapEnd, nextKfObj.t));
    if (e - s >= MIN_SEG_LEN) nextKf = { start: s, end: e };
  }
  let prevKf = null;
  if (prevKfObj) {
    const s = round2(Math.max(target.gapStart, prevKfObj.t));
    const e = round2(Math.min(target.gapEnd, playhead));
    if (e - s >= MIN_SEG_LEN) prevKf = { start: s, end: e };
  }
  let betweenKf = null;
  if (prevKfObj && nextKfObj) {
    const s = round2(Math.max(target.gapStart, prevKfObj.t));
    const e = round2(Math.min(target.gapEnd, nextKfObj.t));
    if (e - s >= MIN_SEG_LEN) betweenKf = { start: s, end: e };
  }

  return { clip: clipRange, left, right, gap, nextKf, prevKf, betweenKf };
}

function updateFxDurationRangePreview() {
  const rangeEl = el("fx-dur-range");
  if (!rangeEl || !pendingFxTarget) return;
  const input = el("fx-dur-input");
  const raw = input ? Number(input.value) : NaN;
  const reqDur = Number.isFinite(raw) && raw > 0 ? raw : (state.lastFxDuration || 2.0);
  const range = computeFxRangeInTarget(pendingFxTarget, reqDur);
  rangeEl.textContent = range ? `${range.start.toFixed(2)}s \u2013 ${range.end.toFixed(2)}s` : "\u2014";
}

function updateFxFillButtons(target) {
  const ranges = getFxFillRanges(target);
  const clipBtn = el("fx-fill-clip-btn");
  const leftBtn = el("fx-fill-left-btn");
  const rightBtn = el("fx-fill-right-btn");
  const gapBtn = el("fx-fill-gap-btn");
  const nextKfBtn = el("fx-fill-next-kf-btn");
  const prevKfBtn = el("fx-fill-prev-kf-btn");
  const betweenKfBtn = el("fx-fill-between-kf-btn");

  if (clipBtn) {
    clipBtn.disabled = !ranges.clip;
    clipBtn.title = ranges.clip
      ? `Match clip (${ranges.clip.start.toFixed(2)}s \u2013 ${ranges.clip.end.toFixed(2)}s)`
      : "No V1/V2/A1 clip selected or under playhead in this gap";
  }
  if (leftBtn) {
    leftBtn.disabled = !ranges.left;
    leftBtn.title = ranges.left
      ? `Fill gap start to playhead (${ranges.left.start.toFixed(2)}s \u2013 ${ranges.left.end.toFixed(2)}s)`
      : `Playhead must be at least ${MIN_SEG_LEN.toFixed(2)}s after gap start`;
  }
  if (rightBtn) {
    rightBtn.disabled = !ranges.right;
    rightBtn.title = ranges.right
      ? `Fill playhead to gap end (${ranges.right.start.toFixed(2)}s \u2013 ${ranges.right.end.toFixed(2)}s)`
      : `Playhead must be at least ${MIN_SEG_LEN.toFixed(2)}s before gap end`;
  }
  if (gapBtn) {
    gapBtn.disabled = !ranges.gap;
    gapBtn.textContent = `Entire Gap (${target.maxGap.toFixed(2)}s)`;
    gapBtn.title = ranges.gap
      ? `Fill entire gap (${ranges.gap.start.toFixed(2)}s \u2013 ${ranges.gap.end.toFixed(2)}s)`
      : "No free gap available";
  }
  if (nextKfBtn) {
    nextKfBtn.disabled = !ranges.nextKf;
    nextKfBtn.title = ranges.nextKf
      ? `Fill playhead to next keyframe (${ranges.nextKf.start.toFixed(2)}s \u2013 ${ranges.nextKf.end.toFixed(2)}s)`
      : "No next global keyframe in this gap";
  }
  if (prevKfBtn) {
    prevKfBtn.disabled = !ranges.prevKf;
    prevKfBtn.title = ranges.prevKf
      ? `Fill previous keyframe to playhead (${ranges.prevKf.start.toFixed(2)}s \u2013 ${ranges.prevKf.end.toFixed(2)}s)`
      : "No previous global keyframe in this gap";
  }
  if (betweenKfBtn) {
    betweenKfBtn.disabled = !ranges.betweenKf;
    betweenKfBtn.title = ranges.betweenKf
      ? `Fill between bracketing keyframes (${ranges.betweenKf.start.toFixed(2)}s \u2013 ${ranges.betweenKf.end.toFixed(2)}s)`
      : "Requires bracketing global keyframes around playhead in this gap";
  }
}

export function openFxDurationModal(target) {
  pendingFxTarget = target;
  const modal = el("fx-duration-modal");
  const input = el("fx-dur-input");
  const maxHint = el("fx-dur-max");
  if (!modal || !input) {
    createFxSegmentInTarget(target, state.lastFxDuration || 2.0);
    return;
  }
  if (maxHint) maxHint.textContent = `Max: ${target.maxGap.toFixed(2)}s`;
  input.max = String(target.maxGap);
  const initial = round2(clamp(state.lastFxDuration || 2.0, MIN_SEG_LEN, target.maxGap));
  input.value = initial.toFixed(2);
  updateFxDurationRangePreview();
  updateFxFillButtons(target);
  modal.classList.remove("hidden");
  input.focus();
  input.select();
}

export function closeFxDurationModal() {
  pendingFxTarget = null;
  const modal = el("fx-duration-modal");
  if (modal) modal.classList.add("hidden");
}

export function confirmFxDurationModal() {
  if (!pendingFxTarget) {
    closeFxDurationModal();
    return;
  }
  const target = pendingFxTarget;
  const input = el("fx-dur-input");
  const raw = input ? Number(input.value) : NaN;
  const reqDur = Number.isFinite(raw) && raw > 0 ? raw : (state.lastFxDuration || 2.0);
  closeFxDurationModal();
  createFxSegmentInTarget(target, reqDur);
}

export function addFxSegment(anchorSec) {
  const t = typeof anchorSec === "number" && Number.isFinite(anchorSec)
    ? anchorSec
    : state.playheadSec;
  const target = resolveFxTarget(t);
  if (!target) return;
  if (target.splitLongest) {
    splitLongestFxSegment(target.t);
    return;
  }
  openFxDurationModal(target);
}

// --- V2 Keyframe Helpers & Inspector Renderers ---

export function getV2LocalTime(clip) {
  const start = Number(clip.timeline_start) || 0;
  const eff = v2EffDur(clip);
  return round2(clamp(state.playheadSec - start, 0, eff));
}

function findNearestV2Keyframe(clip, localT) {
  const kfs = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  if (kfs.length === 0) return null;
  const at = kfs.find((k) => Math.abs(k.t - localT) <= 0.05);
  if (at) return at;
  let best = kfs[0];
  let bestDist = Math.abs(kfs[0].t - localT);
  for (let i = 1; i < kfs.length; i++) {
    const d = Math.abs(kfs[i].t - localT);
    if (d < bestDist) {
      bestDist = d;
      best = kfs[i];
    }
  }
  return best;
}

export function upsertV2KeyframeAtPlayhead(clip, patch = {}) {
  if (!clip) return null;
  if (!Array.isArray(clip.keyframes)) clip.keyframes = [];
  const localT = getV2LocalTime(clip);
  let kf = clip.keyframes.find((k) => Math.abs(k.t - localT) <= 0.05);
  if (!kf) {
    const cur = interpolateV2Transform(clip, localT);
    kf = {
      t: localT,
      x: round2(cur.x),
      y: round2(cur.y),
      opacity: round2(cur.opacity),
      ease: normalizeEase(patch.ease !== undefined ? patch.ease : state.defaultV2Ease),
    };
    clip.keyframes.push(kf);
    clip.keyframes.sort((a, b) => a.t - b.t);
  }
  if (patch.x !== undefined) kf.x = round2(clamp(Number(patch.x), 0, 1));
  if (patch.y !== undefined) kf.y = round2(clamp(Number(patch.y), 0, 1));
  if (patch.opacity !== undefined) kf.opacity = round2(clamp(Number(patch.opacity), 0, 1));
  if (patch.ease !== undefined) kf.ease = normalizeEase(patch.ease);
  return kf;
}

export function updateV2KeyframeControlsState(clip) {
  const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
  const localT = clip ? getV2LocalTime(clip) : 0;
  const countEl = el("v2-kf-count");
  if (countEl) countEl.textContent = `${kfs.length} kf`;
  const hasPrev = kfs.some((k) => k.t < localT - 0.05);
  const hasNext = kfs.some((k) => k.t > localT + 0.05);
  const hasAt = kfs.some((k) => Math.abs(k.t - localT) <= 0.05);
  if (el("v2-kf-prev-btn")) el("v2-kf-prev-btn").disabled = !clip || !hasPrev;
  if (el("v2-kf-next-btn")) el("v2-kf-next-btn").disabled = !clip || !hasNext;
  if (el("v2-kf-del-btn")) el("v2-kf-del-btn").disabled = !clip || !hasAt;
  if (el("v2-kf-add-btn")) el("v2-kf-add-btn").disabled = !clip;
  const easeSel = el("v2-kf-ease");
  if (easeSel) {
    const targetKf = clip ? findNearestV2Keyframe(clip, localT) : null;
    easeSel.value = targetKf ? normalizeEase(targetKf.ease) : normalizeEase(state.defaultV2Ease);
  }
}

export function syncV2InspectorToPlayhead() {
  const track = el("nle-v2-track");
  if (track) {
    track.querySelectorAll(".v2-kf-diamond").forEach((node) => {
      const v2Id = Number(node.dataset.v2Id);
      const kfT = Number(node.dataset.v2KfT);
      const clip = state.v2.find((c) => c.id === v2Id);
      const absT = clip ? (Number(clip.timeline_start) || 0) + kfT : NaN;
      node.classList.toggle("active", Number.isFinite(absT) && Math.abs(absT - state.playheadSec) <= 0.05);
    });
  }
  if (state.selection.type !== "v2" || state.selection.id === null) return;
  const clip = state.v2.find((c) => c.id === state.selection.id);
  if (!clip) return;
  const localT = getV2LocalTime(clip);
  if (Array.isArray(clip.keyframes) && clip.keyframes.length >= 1) {
    const tr = interpolateV2Transform(clip, localT);
    if (el("v2-x-input")) el("v2-x-input").value = String(round2(tr.x));
    if (el("v2-y-input")) el("v2-y-input").value = String(round2(tr.y));
    if (el("v2-opacity-input")) el("v2-opacity-input").value = String(round2(tr.opacity));
  }
  updateV2KeyframeControlsState(clip);
}

function addOrUpdateV2Keyframe() {
  if (state.selection.type !== "v2") return;
  const clip = state.v2.find((c) => c.id === state.selection.id);
  if (!clip) return;
  pushHistory();
  const localT = getV2LocalTime(clip);
  const cur = interpolateV2Transform(clip, localT);
  upsertV2KeyframeAtPlayhead(clip, {
    x: cur.x,
    y: cur.y,
    opacity: cur.opacity,
    ease: state.defaultV2Ease,
  });
  renderV2Track();
  syncV2InspectorToPlayhead();
  renderPreviewFrame();
  scheduleAutosave();
}

function deleteV2KeyframeAtPlayhead() {
  if (state.selection.type !== "v2") return;
  const clip = state.v2.find((c) => c.id === state.selection.id);
  if (!clip || !Array.isArray(clip.keyframes) || clip.keyframes.length === 0) return;
  const localT = getV2LocalTime(clip);
  const idx = clip.keyframes.findIndex((k) => Math.abs(k.t - localT) <= 0.05);
  if (idx < 0) return;
  pushHistory();
  clip.keyframes.splice(idx, 1);
  renderV2Track();
  renderV2Inspector(clip);
  renderPreviewFrame();
  scheduleAutosave();
}

function jumpToV2Keyframe(dir) {
  if (state.selection.type !== "v2") return;
  const clip = state.v2.find((c) => c.id === state.selection.id);
  if (!clip || !Array.isArray(clip.keyframes) || clip.keyframes.length === 0) return;
  const localT = getV2LocalTime(clip);
  const sorted = clip.keyframes.slice().sort((a, b) => a.t - b.t);
  let target = null;
  if (dir < 0) {
    for (let i = sorted.length - 1; i >= 0; i--) {
      if (sorted[i].t < localT - 0.05) {
        target = sorted[i];
        break;
      }
    }
  } else {
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i].t > localT + 0.05) {
        target = sorted[i];
        break;
      }
    }
  }
  if (target) seekSequenceTo(round2((Number(clip.timeline_start) || 0) + target.t));
}

export function renderV1Inspector(clip) {
  const idx = state.v1.findIndex((c) => c.id === clip.id) + 1;
  if (el("v1-inspector-label")) el("v1-inspector-label").textContent = `V1 #${idx} \u00B7 ${clip.name}`;
  if (el("v1-in-input")) el("v1-in-input").value = String(clip.in_sec);
  if (el("v1-out-input")) el("v1-out-input").value = String(clip.out_sec);
  if (el("v1-speed-input")) el("v1-speed-input").value = String(clip.speed);
  if (el("v1-repeat-input")) el("v1-repeat-input").value = String(clip.repeat);
  if (el("v1-volume-input")) el("v1-volume-input").value = String(clip.volume);
  if (el("v1-fliph-input")) el("v1-fliph-input").checked = Boolean(clip.flip_h);
  if (el("v1-flipv-input")) el("v1-flipv-input").checked = Boolean(clip.flip_v);
  if (el("v1-mute-input")) el("v1-mute-input").checked = Boolean(clip.mute);
}

export function renderV2Inspector(clip) {
  const idx = state.v2.findIndex((c) => c.id === clip.id) + 1;
  if (el("v2-inspector-label")) el("v2-inspector-label").textContent = `V2 #${idx} \u00B7 ${clip.name}`;
  if (el("v2-start-input")) el("v2-start-input").value = String(clip.timeline_start);
  if (el("v2-in-input")) el("v2-in-input").value = String(clip.in_sec);
  if (el("v2-out-input")) el("v2-out-input").value = String(clip.out_sec);
  if (el("v2-blend-select")) el("v2-blend-select").value = clip.blend;
  if (el("v2-opacity-input")) el("v2-opacity-input").value = String(clip.opacity);
  if (el("v2-scale-input")) el("v2-scale-input").value = String(clip.scale);
  if (el("v2-x-input")) el("v2-x-input").value = String(clip.x);
  if (el("v2-y-input")) el("v2-y-input").value = String(clip.y);
  if (el("v2-speed-input")) el("v2-speed-input").value = String(clip.speed);
  if (el("v2-volume-input")) el("v2-volume-input").value = String(clip.volume);
  if (el("v2-fliph-input")) el("v2-fliph-input").checked = Boolean(clip.flip_h);
  if (el("v2-flipv-input")) el("v2-flipv-input").checked = Boolean(clip.flip_v);
  if (el("v2-mute-input")) el("v2-mute-input").checked = Boolean(clip.mute);
  syncV2InspectorToPlayhead();
}

export function renderAudioInspector(track, clip) {
  const idx = getAudioTrackArray(track).findIndex((c) => c.id === clip.id) + 1;
  const lblEl = el("a1-inspector-label");
  if (lblEl) {
    lblEl.textContent = `${track.toUpperCase()} #${idx} \u00B7 ${clip.name}`;
    lblEl.className = `nle-inspector-id nle-${track}-id`;
  }
  if (el("a1-start-input")) el("a1-start-input").value = String(clip.timeline_start);
  if (el("a1-in-input")) el("a1-in-input").value = String(clip.in_sec);
  if (el("a1-out-input")) el("a1-out-input").value = String(clip.out_sec);
  if (el("a1-speed-input")) el("a1-speed-input").value = String(clip.speed);
  if (el("a1-volume-input")) el("a1-volume-input").value = String(clip.volume);
  if (el("a1-mute-input")) el("a1-mute-input").checked = Boolean(clip.mute);
}

export function renderSeamInspector(clip) {
  const idx = state.v1.findIndex((c) => c.id === clip.id) + 1;
  if (el("seam-inspector-label")) el("seam-inspector-label").textContent = `Cut #${idx} \u2192 #${idx + 1}`;
  if (el("seam-mosh-toggle")) el("seam-mosh-toggle").checked = Boolean(clip.mosh_after);
  const bloomSlider = el("seam-bloom-slider");
  if (bloomSlider) {
    bloomSlider.value = String(clip.bloom);
    updateRangePct(bloomSlider);
  }
  if (el("seam-bloom-val")) el("seam-bloom-val").textContent = Number(clip.bloom).toFixed(2);
}

export function renderFxInspector() {
  const seg = getSelectedFxSegment();
  const dockBar = el("fx-dock-bar");
  if (!seg) {
    if (dockBar) dockBar.classList.add("hidden");
    return;
  }
  const idx = state.segments.slice().sort((a, b) => a.start - b.start).findIndex((s) => s.id === seg.id) + 1;
  const label = `FX Seg #${idx}`;
  if (el("fx-inspector-label")) el("fx-inspector-label").textContent = label;
  if (el("fx-seg-start")) el("fx-seg-start").value = String(seg.start);
  if (el("fx-seg-end")) el("fx-seg-end").value = String(seg.end);
  if (el("fx-fade-in-input")) el("fx-fade-in-input").value = String(seg.fade_in || 0);
  if (el("fx-fade-out-input")) el("fx-fade-out-input").value = String(seg.fade_out || 0);
  if (el("fx-seg-clean")) el("fx-seg-clean").checked = seg.mode === "none";
  if (dockBar) {
    dockBar.classList.remove("hidden");
    if (el("fx-dock-label")) el("fx-dock-label").textContent = label;
    if (el("fx-dock-start")) el("fx-dock-start").value = String(seg.start);
    if (el("fx-dock-end")) el("fx-dock-end").value = String(seg.end);
    if (el("fx-dock-fade-in")) el("fx-dock-fade-in").value = String(seg.fade_in || 0);
    if (el("fx-dock-fade-out")) el("fx-dock-fade-out").value = String(seg.fade_out || 0);
    if (el("fx-dock-clean")) el("fx-dock-clean").checked = seg.mode === "none";
  }
}

export function renderInspector() {
  el("inspector-empty")?.classList.add("hidden");
  el("v1-inspector")?.classList.add("hidden");
  el("v2-inspector")?.classList.add("hidden");
  el("a1-inspector")?.classList.add("hidden");
  el("seam-inspector")?.classList.add("hidden");
  el("fx-inspector")?.classList.add("hidden");
  el("fx-dock-bar")?.classList.add("hidden");

  const { type, id } = state.selection;
  if (type === "v1") {
    const c = state.v1.find((x) => x.id === id);
    if (c) {
      el("v1-inspector")?.classList.remove("hidden");
      renderV1Inspector(c);
      renderYtpDock();
      return;
    }
  } else if (type === "v2") {
    const c = state.v2.find((x) => x.id === id);
    if (c) {
      el("v2-inspector")?.classList.remove("hidden");
      renderV2Inspector(c);
      renderYtpDock();
      return;
    }
  } else if (isAudioTrack(type)) {
    const c = getAudioTrackArray(type).find((x) => x.id === id);
    if (c) {
      el("a1-inspector")?.classList.remove("hidden");
      renderAudioInspector(type, c);
      renderYtpDock();
      return;
    }
  } else if (type === "seam") {
    const c = state.v1.find((x) => x.id === id);
    if (c) {
      el("seam-inspector")?.classList.remove("hidden");
      renderSeamInspector(c);
      renderYtpDock();
      return;
    }
  } else if (type === "fx") {
    const s = getSelectedFxSegment();
    if (s) {
      el("fx-inspector")?.classList.remove("hidden");
      renderFxInspector();
      renderYtpDock();
      return;
    }
  }
  el("inspector-empty")?.classList.remove("hidden");
  renderYtpDock();
}

function resolveYtpTargetClip() {
  if (state.selection?.type === "v1") {
    const sel = state.v1.find((c) => c.id === state.selection.id);
    if (sel) return { clip: sel, source: "Selected" };
  }
  const hit = getV1ClipAtTime(state.playheadSec);
  if (hit?.clip) {
    return { clip: hit.clip, source: "Playhead" };
  }
  if (state.v1.length > 0) {
    return { clip: state.v1[0], source: "First" };
  }
  return { clip: null, source: "" };
}

function getYtpWindowSec() {
  const val = Number(el("ytp-window-input")?.value);
  return clamp(Number.isFinite(val) && val > 0 ? val : 0.25, MIN_CLIP_LEN, 5.0);
}

let ytpKfRangeUserOverridden = false;

export function renderYtpDock() {
  const pane = el("dock-ytp");
  if (!pane || !pane.classList.contains("active")) return;

  const markers = Array.isArray(state.ytpMarkers) ? state.ytpMarkers : [];
  const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
  const hasValidPair = Boolean(kA && kB && kB.t > kA.t);
  const rangeLabel = el("ytp-kf-range-label");
  if (rangeLabel) {
    if (hasValidPair) {
      const span = kB.t - kA.t;
      rangeLabel.textContent = `kA ${kA.t.toFixed(2)}s \u2192 kB ${kB.t.toFixed(2)}s (${span.toFixed(2)}s)`;
    } else {
      rangeLabel.textContent = "Add 2+ markers for kA \u2192 kB";
    }
  }
  const prevBtn = el("ytp-kf-prev-btn");
  const nextBtn = el("ytp-kf-next-btn");
  const delBtn = el("ytp-kf-del-btn");
  const clearBtn = el("ytp-kf-clear-btn");
  const useKfEl = el("ytp-use-kf-range");
  if (prevBtn) prevBtn.disabled = markers.length === 0;
  if (nextBtn) nextBtn.disabled = markers.length === 0;
  if (delBtn) delBtn.disabled = markers.length === 0;
  if (clearBtn) clearBtn.disabled = markers.length === 0;
  if (useKfEl) useKfEl.disabled = !hasValidPair;

  const { clip, source } = resolveYtpTargetClip();
  const label = el("ytp-target-label");
  if (label) {
    if (clip) {
      const idx = state.v1.findIndex((c) => c.id === clip.id);
      const start = v1ClipStart(clip);
      const end = v1ClipEnd(clip);
      label.textContent = `V1 #${idx + 1} (${start.toFixed(2)}s-${end.toFixed(2)}s) [${source}]`;
    } else {
      label.textContent = "No V1 clip";
    }
  }

  const hasClip = Boolean(clip);
  const actionIds = [
    "ytp-stutter-btn",
    "ytp-stutter4-btn",
    "ytp-pingpong-btn",
    "ytp-reverse-btn",
    "ytp-earrape-btn",
    "ytp-half-btn",
    "ytp-fast-btn",
    "ytp-fliph-btn",
    "ytp-mute-btn",
    "ytp-split-btn",
    "ytp-chop-run-btn",
    "ytp-clip-reset",
  ];
  for (const id of actionIds) {
    const btn = el(id);
    if (btn) btn.disabled = !hasClip;
  }
  const expandBtn = el("ytp-expand-btn");
  if (expandBtn) {
    expandBtn.disabled = !Boolean(clip && ((Number(clip.repeat) || 1) > 1 || clip.pingpong));
  }

  const activeStates = {
    "ytp-stutter-btn": Boolean(clip && (clip.repeat || 1) === 3),
    "ytp-stutter4-btn": Boolean(clip && (clip.repeat || 1) === 4),
    "ytp-pingpong-btn": Boolean(clip && clip.pingpong),
    "ytp-reverse-btn": Boolean(clip && clip.reverse),
    "ytp-earrape-btn": Boolean(clip && (clip.volume ?? 1) >= 2.5 && !clip.mute),
    "ytp-half-btn": Boolean(clip && (clip.speed ?? 1) <= 0.6),
    "ytp-fast-btn": Boolean(clip && (clip.speed ?? 1) >= 1.8),
    "ytp-fliph-btn": Boolean(clip && clip.flip_h),
    "ytp-mute-btn": Boolean(clip && clip.mute),
  };
  for (const [id, isActive] of Object.entries(activeStates)) {
    el(id)?.classList.toggle("active", isActive);
  }

  const speedEl = el("ytp-clip-speed");
  const repeatEl = el("ytp-clip-repeat");
  const volEl = el("ytp-clip-volume");
  const revEl = el("ytp-clip-reverse");
  const ppEl = el("ytp-clip-pingpong");

  for (const inp of [speedEl, repeatEl, volEl, revEl, ppEl]) {
    if (inp) inp.disabled = !hasClip;
  }

  if (clip) {
    if (speedEl && document.activeElement !== speedEl) speedEl.value = String(round2(clip.speed ?? 1));
    if (repeatEl && document.activeElement !== repeatEl) repeatEl.value = String(clip.repeat ?? 1);
    if (volEl && document.activeElement !== volEl) volEl.value = String(round2(clip.volume ?? 1));
    if (revEl && document.activeElement !== revEl) revEl.checked = Boolean(clip.reverse);
    if (ppEl && document.activeElement !== ppEl) ppEl.checked = Boolean(clip.pingpong);
  } else {
    if (speedEl) speedEl.value = "";
    if (repeatEl) repeatEl.value = "";
    if (volEl) volEl.value = "";
    if (revEl) revEl.checked = false;
    if (ppEl) ppEl.checked = false;
  }
}

function bindYtpDockEvents() {
  const winInput = el("ytp-window-input");
  const syncWinButtons = (val) => {
    document.querySelectorAll(".ytp-win-btn[data-ytp-win]").forEach((btn) => {
      const bVal = Number(btn.dataset.ytpWin);
      btn.classList.toggle("active", Math.abs(bVal - val) < 0.005);
    });
  };

  document.querySelectorAll(".ytp-win-btn[data-ytp-win]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.ytpWin);
      if (!Number.isFinite(val)) return;
      if (winInput) winInput.value = val.toFixed(2);
      syncWinButtons(val);
    });
  });

  winInput?.addEventListener("input", () => {
    const val = Number(winInput.value);
    if (Number.isFinite(val)) syncWinButtons(val);
  });

  const actionModes = [
    ["ytp-stutter-btn", "stutter3"],
    ["ytp-stutter4-btn", "stutter4"],
    ["ytp-pingpong-btn", "pingpong"],
    ["ytp-reverse-btn", "reverse"],
    ["ytp-earrape-btn", "earrape"],
    ["ytp-half-btn", "half"],
    ["ytp-fast-btn", "fast"],
    ["ytp-fliph-btn", "fliph"],
    ["ytp-mute-btn", "mute"],
  ];
  el("ytp-kf-add-btn")?.addEventListener("click", () => {
    addYtpMarkerAt(state.playheadSec);
    const useKfEl = el("ytp-use-kf-range");
    if (useKfEl && state.ytpMarkers.length >= 2 && !ytpKfRangeUserOverridden) {
      useKfEl.checked = true;
    }
    renderYtpDock();
  });
  el("ytp-kf-prev-btn")?.addEventListener("click", () => {
    jumpToYtpMarker(-1);
    renderRuler();
    renderYtpDock();
  });
  el("ytp-kf-next-btn")?.addEventListener("click", () => {
    jumpToYtpMarker(1);
    renderRuler();
    renderYtpDock();
  });
  el("ytp-kf-del-btn")?.addEventListener("click", () => {
    deleteYtpMarker();
    if (state.ytpMarkers.length < 2) {
      const useKfEl = el("ytp-use-kf-range");
      if (useKfEl) useKfEl.checked = false;
    }
    renderYtpDock();
  });
  el("ytp-kf-clear-btn")?.addEventListener("click", () => {
    clearYtpMarkers();
    ytpKfRangeUserOverridden = false;
    const useKfEl = el("ytp-use-kf-range");
    if (useKfEl) useKfEl.checked = false;
    renderYtpDock();
  });
  el("ytp-use-kf-range")?.addEventListener("change", () => {
    ytpKfRangeUserOverridden = true;
    renderYtpDock();
  });

  for (const [btnId, mode] of actionModes) {
    el(btnId)?.addEventListener("click", () => {
      applyYtpSnippetAtPlayhead(mode, getYtpWindowSec());
    });
  }
  el("ytp-split-btn")?.addEventListener("click", () => {
    if (el("ytp-use-kf-range")?.checked) {
      const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
      if (kA && kB && kB.t > kA.t && applyYtpRange(kA.t, kB.t, "split")) {
        return;
      }
    }
    splitAtPlayhead();
  });
  el("ytp-expand-btn")?.addEventListener("click", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    expandV1Repeats(clip.id);
  });

  const revSlider = el("ytp-chop-reverse");
  const stutSlider = el("ytp-chop-stutter");
  revSlider?.addEventListener("input", () => {
    const out = el("ytp-chop-reverse-val");
    if (out) out.textContent = `${revSlider.value}%`;
  });
  stutSlider?.addEventListener("input", () => {
    const out = el("ytp-chop-stutter-val");
    if (out) out.textContent = `${stutSlider.value}%`;
  });

  el("ytp-chop-run-btn")?.addEventListener("click", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    autoYtpChop(clip.id, {
      reversePct: Number(revSlider?.value ?? 35),
      stutterPct: Number(stutSlider?.value ?? 35),
      shuffle: Boolean(el("ytp-chop-shuffle")?.checked ?? true),
    });
  });

  el("ytp-clip-speed")?.addEventListener("change", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    updateV1ClipWithRipple(clip, (c) => {
      c.speed = round2(clamp(numOr(el("ytp-clip-speed").value, 1), 0.25, 4.0));
    });
  });
  el("ytp-clip-repeat")?.addEventListener("change", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    updateV1ClipWithRipple(clip, (c) => {
      c.repeat = clamp(Math.round(numOr(el("ytp-clip-repeat").value, 1)), 1, 12);
    });
  });
  el("ytp-clip-volume")?.addEventListener("change", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    pushHistory();
    clip.volume = round2(clamp(numOr(el("ytp-clip-volume").value, 1), 0, 4.0));
    callbacks.renderAll();
  });
  el("ytp-clip-reverse")?.addEventListener("change", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    pushHistory();
    clip.reverse = el("ytp-clip-reverse").checked;
    callbacks.renderAll();
  });
  el("ytp-clip-pingpong")?.addEventListener("change", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    updateV1ClipWithRipple(clip, (c) => {
      c.pingpong = el("ytp-clip-pingpong").checked;
    });
  });
  el("ytp-clip-reset")?.addEventListener("click", () => {
    const { clip } = resolveYtpTargetClip();
    if (!clip) return;
    updateV1ClipWithRipple(clip, (c) => {
      c.speed = 1.0;
      c.repeat = 1;
      c.volume = 1.0;
      c.reverse = false;
      c.pingpong = false;
      c.mute = false;
    });
  });
}

function bindFxDurationModalEvents() {
  el("fx-dur-input")?.addEventListener("input", updateFxDurationRangePreview);
  el("fx-dur-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      confirmFxDurationModal();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeFxDurationModal();
    }
  });
  document.querySelectorAll(".fx-dur-chip[data-dur]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.dur);
      const input = el("fx-dur-input");
      if (input && Number.isFinite(val)) {
        input.value = val.toFixed(2);
        updateFxDurationRangePreview();
      }
    });
  });

  const fillMap = [
    ["fx-fill-clip-btn", "clip"],
    ["fx-fill-left-btn", "left"],
    ["fx-fill-right-btn", "right"],
    ["fx-fill-gap-btn", "gap"],
    ["fx-fill-next-kf-btn", "nextKf"],
    ["fx-fill-prev-kf-btn", "prevKf"],
    ["fx-fill-between-kf-btn", "betweenKf"],
  ];
  for (const [btnId, key] of fillMap) {
    el(btnId)?.addEventListener("click", () => {
      if (!pendingFxTarget) return;
      const ranges = getFxFillRanges(pendingFxTarget);
      const r = ranges[key];
      if (!r) return;
      closeFxDurationModal();
      createFxSegmentRange(r.start, r.end);
    });
  }

  el("fx-dur-cancel-btn")?.addEventListener("click", closeFxDurationModal);
  el("fx-dur-confirm-btn")?.addEventListener("click", confirmFxDurationModal);
  el("fx-duration-modal")?.addEventListener("click", (e) => {
    if (e.target === el("fx-duration-modal")) closeFxDurationModal();
  });
}

export function bindInspectorEvents() {
  bindFxDurationModalEvents();
  bindYtpDockEvents();

  // V1 (with ripple-shift on duration changes & finite 0 clamping)
  const getV1 = () => (state.selection.type === "v1" ? state.v1.find((c) => c.id === state.selection.id) : null);

  el("v1-in-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.in_sec = round2(clamp(numOr(el("v1-in-input").value, 0), 0, clip.out_sec - MIN_CLIP_LEN));
    });
  });
  el("v1-out-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.out_sec = round2(clamp(numOr(el("v1-out-input").value, clip.maxDur), clip.in_sec + MIN_CLIP_LEN, clip.maxDur));
    });
  });
  el("v1-speed-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.speed = round2(clamp(numOr(el("v1-speed-input").value, 1), 0.25, 4.0));
    });
  });
  el("v1-repeat-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.repeat = clamp(Math.round(numOr(el("v1-repeat-input").value, 1)), 1, 12);
    });
  });
  el("v1-volume-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.volume = round2(clamp(numOr(el("v1-volume-input").value, 0), 0, 4.0));
    callbacks.renderAll();
  });
  el("v1-fliph-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_h = el("v1-fliph-input").checked;
    callbacks.renderAll();
  });
  el("v1-flipv-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_v = el("v1-flipv-input").checked;
    callbacks.renderAll();
  });
  el("v1-mute-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.mute = el("v1-mute-input").checked;
    callbacks.renderAll();
  });
  el("v1-snap-left-btn")?.addEventListener("click", () => {
    const idx = state.v1.findIndex((c) => c.id === state.selection.id);
    if (idx < 0) return;
    pushHistory();
    const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
    state.v1[idx].timeline_start = round2(prevEnd);
    callbacks.renderAll();
  });
  el("v1-close-gaps-btn")?.addEventListener("click", () => {
    if (state.v1.length === 0) return;
    pushHistory();
    sortV1();
    let cursor = 0;
    for (const c of state.v1) {
      c.timeline_start = round2(cursor);
      cursor += v1EffDur(c);
    }
    callbacks.renderAll();
  });
  el("v1-move-left-btn")?.addEventListener("click", () => {
    const idx = state.v1.findIndex((c) => c.id === state.selection.id);
    if (idx > 0) {
      pushHistory();
      const left = state.v1[idx - 1];
      const right = state.v1[idx];
      const startA = v1ClipStart(left);
      const gap = Math.max(0, v1ClipStart(right) - (startA + v1EffDur(left)));
      right.timeline_start = round2(startA);
      left.timeline_start = round2(startA + v1EffDur(right) + gap);
      [state.v1[idx - 1], state.v1[idx]] = [right, left];
      callbacks.renderAll();
    }
  });
  el("v1-move-right-btn")?.addEventListener("click", () => {
    const idx = state.v1.findIndex((c) => c.id === state.selection.id);
    if (idx >= 0 && idx < state.v1.length - 1) {
      pushHistory();
      const left = state.v1[idx];
      const right = state.v1[idx + 1];
      const startA = v1ClipStart(left);
      const gap = Math.max(0, v1ClipStart(right) - (startA + v1EffDur(left)));
      right.timeline_start = round2(startA);
      left.timeline_start = round2(startA + v1EffDur(right) + gap);
      [state.v1[idx], state.v1[idx + 1]] = [right, left];
      callbacks.renderAll();
    }
  });
  el("v1-dup-btn")?.addEventListener("click", duplicateSelected);
  el("v1-ytp-btn")?.addEventListener("click", () => autoYtpChop(state.selection.id));
  el("v1-delete-btn")?.addEventListener("click", () => deleteSelected(false));

  // V1 Quick-Actions
  el("v1-qa-rev")?.addEventListener("click", toggleReverseSelected);
  el("v1-qa-half")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.speed = 0.5;
    });
  });
  el("v1-qa-double")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.speed = 2.0;
    });
  });
  el("v1-qa-stutter")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    updateV1ClipWithRipple(c, (clip) => {
      clip.repeat = clip.repeat === 3 ? 1 : 3;
    });
  });
  el("v1-qa-earrape")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.volume = 3.0;
    c.mute = false;
    callbacks.renderAll();
  });
  el("v1-qa-fliph")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_h = !c.flip_h;
    callbacks.renderAll();
  });
  el("v1-qa-chop")?.addEventListener("click", () => autoYtpChop(state.selection.id));

  // V2
  const getV2 = () => (state.selection.type === "v2" ? state.v2.find((c) => c.id === state.selection.id) : null);

  el("v2-start-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.timeline_start = round2(Math.max(0, numOr(el("v2-start-input").value, 0)));
    callbacks.renderAll();
  });
  el("v2-in-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.in_sec = round2(clamp(numOr(el("v2-in-input").value, 0), 0, c.out_sec - MIN_CLIP_LEN));
    callbacks.renderAll();
  });
  el("v2-out-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.out_sec = round2(clamp(numOr(el("v2-out-input").value, c.maxDur), c.in_sec + MIN_CLIP_LEN, c.maxDur));
    callbacks.renderAll();
  });
  el("v2-blend-select")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.blend = el("v2-blend-select").value;
    callbacks.renderAll();
  });
  el("v2-opacity-input")?.addEventListener("input", () => {
    const c = getV2();
    if (!c) return;
    const val = round2(clamp(numOr(el("v2-opacity-input").value, 0), 0, 1));
    c.opacity = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { opacity: val });
      renderV2Track();
      updateV2KeyframeControlsState(c);
    }
    renderPreviewFrame();
  });
  el("v2-opacity-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    const val = round2(clamp(numOr(el("v2-opacity-input").value, 0), 0, 1));
    c.opacity = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { opacity: val });
    }
    callbacks.renderAll();
  });
  el("v2-scale-input")?.addEventListener("input", () => {
    const c = getV2();
    if (!c) return;
    c.scale = snapScale(numOr(el("v2-scale-input").value, 1));
    renderPreviewFrame();
  });
  el("v2-scale-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.scale = snapScale(numOr(el("v2-scale-input").value, 1));
    callbacks.renderAll();
  });
  el("v2-x-input")?.addEventListener("input", () => {
    const c = getV2();
    if (!c) return;
    const val = snapCoord(numOr(el("v2-x-input").value, 0.5));
    c.x = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { x: val });
      renderV2Track();
      updateV2KeyframeControlsState(c);
    }
    renderPreviewFrame();
  });
  el("v2-x-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    const val = snapCoord(numOr(el("v2-x-input").value, 0.5));
    c.x = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { x: val });
    }
    callbacks.renderAll();
  });
  el("v2-y-input")?.addEventListener("input", () => {
    const c = getV2();
    if (!c) return;
    const val = snapCoord(numOr(el("v2-y-input").value, 0.5));
    c.y = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { y: val });
      renderV2Track();
      updateV2KeyframeControlsState(c);
    }
    renderPreviewFrame();
  });
  el("v2-y-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    const val = snapCoord(numOr(el("v2-y-input").value, 0.5));
    c.y = val;
    if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
      upsertV2KeyframeAtPlayhead(c, { y: val });
    }
    callbacks.renderAll();
  });
  el("v2-snap-bar")?.querySelectorAll("button[data-snap]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      const mode = btn.dataset.snap;
      if (mode === "fit") {
        c.scale = 1.0;
        c.x = 0.5;
        c.y = 0.5;
      } else if (mode === "half") {
        c.scale = 0.5;
      } else if (mode === "quarter") {
        c.scale = 0.25;
      } else if (mode === "center") {
        c.x = 0.5;
        c.y = 0.5;
      } else if (mode === "tl") {
        c.x = 0.0;
        c.y = 0.0;
      } else if (mode === "tr") {
        c.x = 1.0;
        c.y = 0.0;
      } else if (mode === "bl") {
        c.x = 0.0;
        c.y = 1.0;
      } else if (mode === "br") {
        c.x = 1.0;
        c.y = 1.0;
      }
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1 && mode !== "half" && mode !== "quarter") {
        upsertV2KeyframeAtPlayhead(c, { x: c.x, y: c.y });
      }
      callbacks.renderAll();
    });
  });
  el("v2-kf-prev-btn")?.addEventListener("click", () => jumpToV2Keyframe(-1));
  el("v2-kf-add-btn")?.addEventListener("click", addOrUpdateV2Keyframe);
  el("v2-kf-next-btn")?.addEventListener("click", () => jumpToV2Keyframe(1));
  el("v2-kf-del-btn")?.addEventListener("click", deleteV2KeyframeAtPlayhead);
  el("v2-kf-ease")?.addEventListener("change", () => {
    const ease = normalizeEase(el("v2-kf-ease").value);
    state.defaultV2Ease = ease;
    const c = getV2();
    if (!c || !Array.isArray(c.keyframes)) return;
    const localT = getV2LocalTime(c);
    const kf = c.keyframes.find((k) => Math.abs(k.t - localT) <= 0.05);
    if (kf) {
      pushHistory();
      kf.ease = ease;
      renderV2Track();
      updateV2KeyframeControlsState(c);
      renderPreviewFrame();
      scheduleAutosave();
    }
  });
  el("v2-speed-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.speed = round2(clamp(numOr(el("v2-speed-input").value, 1), 0.25, 4.0));
    callbacks.renderAll();
  });
  el("v2-volume-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.volume = round2(clamp(numOr(el("v2-volume-input").value, 0), 0, 4.0));
    callbacks.renderAll();
  });
  el("v2-fliph-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_h = el("v2-fliph-input").checked;
    callbacks.renderAll();
  });
  el("v2-flipv-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_v = el("v2-flipv-input").checked;
    callbacks.renderAll();
  });
  el("v2-mute-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.mute = el("v2-mute-input").checked;
    callbacks.renderAll();
  });
  el("v2-dup-btn")?.addEventListener("click", duplicateSelected);
  el("v2-delete-btn")?.addEventListener("click", () => deleteSelected(false));

  // V2 Quick-Actions
  el("v2-qa-rev")?.addEventListener("click", toggleReverseSelected);
  el("v2-qa-half")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.speed = 0.5;
    callbacks.renderAll();
  });
  el("v2-qa-double")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.speed = 2.0;
    callbacks.renderAll();
  });
  el("v2-qa-earrape")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.volume = 3.0;
    c.mute = false;
    callbacks.renderAll();
  });
  el("v2-qa-fliph")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_h = !c.flip_h;
    callbacks.renderAll();
  });

  // A1-A3 Audio Inspector
  const getA1 = () => (isAudioTrack(state.selection.type)
    ? getAudioTrackArray(state.selection.type).find((c) => c.id === state.selection.id)
    : null);

  el("a1-start-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.timeline_start = round2(Math.max(0, numOr(el("a1-start-input").value, 0)));
    callbacks.renderAll();
  });
  el("a1-in-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.in_sec = round2(clamp(numOr(el("a1-in-input").value, 0), 0, c.out_sec - MIN_CLIP_LEN));
    callbacks.renderAll();
  });
  el("a1-out-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.out_sec = round2(clamp(numOr(el("a1-out-input").value, c.maxDur), c.in_sec + MIN_CLIP_LEN, c.maxDur));
    callbacks.renderAll();
  });
  el("a1-speed-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.speed = round2(clamp(numOr(el("a1-speed-input").value, 1), 0.25, 4.0));
    callbacks.renderAll();
  });
  el("a1-volume-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.volume = round2(clamp(numOr(el("a1-volume-input").value, 0), 0, 4.0));
    callbacks.renderAll();
  });
  el("a1-mute-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.mute = el("a1-mute-input").checked;
    callbacks.renderAll();
  });
  el("a1-dup-btn")?.addEventListener("click", duplicateSelected);
  el("a1-delete-btn")?.addEventListener("click", () => deleteSelected(false));

  el("a1-qa-rev")?.addEventListener("click", toggleReverseSelected);
  el("a1-qa-half")?.addEventListener("click", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.speed = 0.5;
    callbacks.renderAll();
  });
  el("a1-qa-double")?.addEventListener("click", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.speed = 2.0;
    callbacks.renderAll();
  });
  el("a1-qa-earrape")?.addEventListener("click", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.volume = 3.0;
    callbacks.renderAll();
  });

  // Seam
  el("seam-mosh-toggle")?.addEventListener("change", () => {
    if (state.selection.type !== "seam") return;
    const c = state.v1.find((x) => x.id === state.selection.id);
    if (!c) return;
    pushHistory();
    c.mosh_after = el("seam-mosh-toggle").checked;
    renderTimeline();
  });
  el("seam-bloom-slider")?.addEventListener("pointerdown", () => {
    seamBloomPushed = false;
  });
  el("seam-bloom-slider")?.addEventListener("input", () => {
    if (state.selection.type !== "seam") return;
    const c = state.v1.find((x) => x.id === state.selection.id);
    if (!c) return;
    if (!seamBloomPushed) {
      pushHistory();
      seamBloomPushed = true;
    }
    c.bloom = Number(el("seam-bloom-slider").value);
    if (el("seam-bloom-val")) el("seam-bloom-val").textContent = c.bloom.toFixed(2);
    updateRangePct(el("seam-bloom-slider"));
    scheduleAutosave();
  });

  // FX Segment
  const setFxStart = (val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.start = round2(clamp(numOr(val, 0), 0, s.end - MIN_SEG_LEN));
    callbacks.renderAll();
  };
  const setFxEnd = (val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.end = round2(clamp(numOr(val, getTimelineDuration()), s.start + MIN_SEG_LEN, getTimelineDuration()));
    callbacks.renderAll();
  };
  const setFxClean = (checked) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.mode = checked ? "none" : "custom";
    callbacks.renderAll();
  };
  const setFxFade = (which, val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    const maxFade = Math.max(0, s.end - s.start);
    s[which] = round2(clamp(numOr(val, 0), 0, maxFade));
    callbacks.renderAll();
  };

  el("fx-seg-start")?.addEventListener("change", () => setFxStart(el("fx-seg-start").value));
  el("fx-seg-end")?.addEventListener("change", () => setFxEnd(el("fx-seg-end").value));
  el("fx-fade-in-input")?.addEventListener("change", () => setFxFade("fade_in", el("fx-fade-in-input").value));
  el("fx-fade-out-input")?.addEventListener("change", () => setFxFade("fade_out", el("fx-fade-out-input").value));
  el("fx-seg-clean")?.addEventListener("change", () => setFxClean(el("fx-seg-clean").checked));
  el("fx-delete-btn")?.addEventListener("click", () => deleteSelected(false));
  el("fx-edit-hooks-btn")?.addEventListener("click", () => callbacks.switchDockTab("hooks"));

  el("fx-dock-start")?.addEventListener("change", () => setFxStart(el("fx-dock-start").value));
  el("fx-dock-end")?.addEventListener("change", () => setFxEnd(el("fx-dock-end").value));
  el("fx-dock-fade-in")?.addEventListener("change", () => setFxFade("fade_in", el("fx-dock-fade-in").value));
  el("fx-dock-fade-out")?.addEventListener("change", () => setFxFade("fade_out", el("fx-dock-fade-out").value));
  el("fx-dock-clean")?.addEventListener("change", () => setFxClean(el("fx-dock-clean").checked));
  el("fx-dock-delete-btn")?.addEventListener("click", () => deleteSelected(false));

  // Global Keyframe Controls
  el("global-kf-prev-btn")?.addEventListener("click", () => jumpToGlobalKeyframe(-1));
  el("global-kf-add-btn")?.addEventListener("click", addOrUpdateGlobalKeyframe);
  el("global-kf-next-btn")?.addEventListener("click", () => jumpToGlobalKeyframe(1));
  el("global-kf-del-btn")?.addEventListener("click", deleteGlobalKeyframeAtPlayhead);
  el("global-kf-ease")?.addEventListener("change", () => {
    const ease = normalizeEase(el("global-kf-ease").value);
    state.defaultGlobalEase = ease;
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    if (kf) {
      pushHistory();
      kf.ease = ease;
      renderFxTrack();
      syncSlidersToPlayhead();
      renderPreviewFrame();
      scheduleAutosave();
    }
  });
}
