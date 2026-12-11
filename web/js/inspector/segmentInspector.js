/**
 * FX Segment Inspector, Global Keyframe controls, and #fx-duration-modal (all 7 fill types).
 */

import { el, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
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
  getTimelineDuration,
  cloneHooks,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import {
  getSelectedFxSegment,
  getActiveFxTrack,
  syncSlidersToPlayhead,
  addOrUpdateGlobalKeyframe,
  deleteGlobalKeyframeAtPlayhead,
  jumpToGlobalKeyframe,
  toggleAutoGlobalKeyframe,
} from "../hooks.js";
import { renderPreviewFrame } from "../playback.js";
import { sortSegments, renderFxTrack } from "../timeline/render.js";
import { selectItem, deleteSelected } from "../timeline/interactions.js";

let pendingFxTarget = null;

function numOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function resolveTargetFxTrackId(t) {
  const tracks = Array.isArray(state.fxTracks) && state.fxTracks.length > 0
    ? state.fxTracks
    : [{ id: 1 }];
  const defaultId = tracks[0].id;
  if (typeof state.lastClickedTrack === "string") {
    const m = /^fx-(\d+)$/.exec(state.lastClickedTrack);
    if (m) {
      const id = Number(m[1]);
      if (tracks.some((tr) => tr.id === id)) return id;
    }
    if (state.lastClickedTrack === "fx") return defaultId;
  }
  const freeTrack = tracks.find(
    (tr) => !(state.segments || []).some(
      (s) => (s.trackId ?? defaultId) === tr.id && t >= s.start && t <= s.end,
    ),
  );
  return freeTrack ? freeTrack.id : defaultId;
}

function findFreeFxGaps(dur, trackId) {
  const defaultId = state.fxTracks?.[0]?.id ?? 1;
  const gaps = [];
  let cursor = 0;
  for (const seg of state.segments) {
    if ((seg.trackId ?? defaultId) !== trackId) continue;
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
  const trackId = resolveTargetFxTrackId(t);
  const gaps = findFreeFxGaps(dur, trackId);
  if (gaps.length === 0) {
    return { splitLongest: true, t, trackId };
  }
  const containing = gaps.find((g) => t >= g.start && t <= g.end);
  const chosen = containing || gaps.find((g) => g.start >= t) || gaps[0];
  const anchor = containing ? t : chosen.start;
  return {
    trackId,
    gapStart: chosen.start,
    gapEnd: chosen.end,
    anchor,
    maxGap: round2(chosen.end - chosen.start),
  };
}

function splitLongestFxSegment(t, trackId) {
  const defaultId = state.fxTracks?.[0]?.id ?? 1;
  let longest = null;
  let longestLen = 0;
  for (const seg of state.segments) {
    if (trackId !== undefined && (seg.trackId ?? defaultId) !== trackId) continue;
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
    trackId: longest.trackId ?? defaultId,
    start: splitAt,
    end: longest.end,
    mode: longest.mode,
    fade_in: longest.fade_in || 0,
    fade_out: longest.fade_out || 0,
    hooks: cloneHooks(longest.hooks),
    keyframes: [],
  };
  longest.end = splitAt;
  state.segments.push(right);
  sortSegments();
  selectItem("fx", right.id);
  emit("render:all");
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

function createFxSegmentRange(segStart, segEnd, trackId) {
  const start = round2(segStart);
  const end = round2(segEnd);
  if (end - start < MIN_SEG_LEN) return;

  pushHistory();
  const seg = {
    id: state.nextId++,
    trackId: trackId ?? state.fxTracks?.[0]?.id ?? 1,
    start,
    end,
    mode: "custom",
    fade_in: 0,
    fade_out: 0,
    hooks: cloneHooks(state.globalHooks),
    keyframes: [],
  };
  state.segments.push(seg);
  sortSegments();
  selectItem("fx", seg.id);
  emit("render:all");
}

function createFxSegmentInTarget(target, requestedDur) {
  const range = computeFxRangeInTarget(target, requestedDur);
  if (!range) return;
  state.lastFxDuration = range.dur;
  createFxSegmentRange(range.start, range.end, target.trackId ?? state.fxTracks?.[0]?.id ?? 1);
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

  const targetTrack =
    state.fxTracks.find((tr) => tr.id === target.trackId) || getActiveFxTrack();
  const sortedKfs = Array.isArray(targetTrack?.keyframes)
    ? targetTrack.keyframes.slice().sort((a, b) => a.t - b.t)
    : [];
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
  rangeEl.textContent = range ? `${range.start.toFixed(2)}s - ${range.end.toFixed(2)}s` : "-";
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
  if (
    document.activeElement instanceof HTMLElement &&
    (modal?.contains(document.activeElement) || document.activeElement.id === "fx-dur-input")
  ) {
    document.activeElement.blur();
  }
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
    splitLongestFxSegment(target.t, target.trackId);
    return;
  }
  openFxDurationModal(target);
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
      const trackId = pendingFxTarget.trackId;
      closeFxDurationModal();
      createFxSegmentRange(r.start, r.end, trackId);
    });
  }

  el("fx-dur-cancel-btn")?.addEventListener("click", closeFxDurationModal);
  el("fx-dur-confirm-btn")?.addEventListener("click", confirmFxDurationModal);
  el("fx-duration-modal")?.addEventListener("click", (e) => {
    if (e.target === el("fx-duration-modal")) closeFxDurationModal();
  });
}

export function bindSegmentInspectorEvents() {
  bindFxDurationModalEvents();

  const setFxStart = (val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.start = round2(clamp(numOr(val, 0), 0, s.end - MIN_SEG_LEN));
    emit("render:all");
  };
  const setFxEnd = (val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.end = round2(clamp(numOr(val, getTimelineDuration()), s.start + MIN_SEG_LEN, getTimelineDuration()));
    emit("render:all");
  };
  const setFxClean = (checked) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    s.mode = checked ? "none" : "custom";
    emit("render:all");
  };
  const setFxFade = (which, val) => {
    const s = getSelectedFxSegment();
    if (!s) return;
    pushHistory();
    const maxFade = Math.max(0, s.end - s.start);
    s[which] = round2(clamp(numOr(val, 0), 0, maxFade));
    emit("render:all");
  };

  el("fx-seg-start")?.addEventListener("change", () => setFxStart(el("fx-seg-start").value));
  el("fx-seg-end")?.addEventListener("change", () => setFxEnd(el("fx-seg-end").value));
  el("fx-fade-in-input")?.addEventListener("change", () => setFxFade("fade_in", el("fx-fade-in-input").value));
  el("fx-fade-out-input")?.addEventListener("change", () => setFxFade("fade_out", el("fx-fade-out-input").value));
  el("fx-seg-clean")?.addEventListener("change", () => setFxClean(el("fx-seg-clean").checked));
  el("fx-delete-btn")?.addEventListener("click", () => deleteSelected(false));
  el("fx-edit-hooks-btn")?.addEventListener("click", () => emit("dock:switch", "hooks"));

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
  el("global-kf-auto-btn")?.addEventListener("click", toggleAutoGlobalKeyframe);
  el("global-kf-ease")?.addEventListener("change", () => {
    const ease = normalizeEase(el("global-kf-ease").value);
    state.defaultGlobalEase = ease;
    const seg = getSelectedFxSegment();
    let kf = null;
    if (seg && Array.isArray(seg.keyframes)) {
      if (state.playheadSec < seg.start - 0.05 || state.playheadSec > seg.end + 0.05) return;
      const localT = state.playheadSec - seg.start;
      kf = seg.keyframes.find((k) => Math.abs(k.t - localT) <= 0.05) || null;
    } else if (!seg) {
      const track = getActiveFxTrack();
      if (track && Array.isArray(track.keyframes)) {
        kf = track.keyframes.find((k) => Math.abs(k.t - state.playheadSec) <= 0.05) || null;
      }
    }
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
