/**
 * Timeline drag-and-drop, magnetic snap, ghost previews, and mousemove/mouseup drag commit.
 */

import { el, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  MIN_CLIP_LEN,
  MIN_SEG_LEN,
  normalizeClipSpeed,
  AUDIO_TRACKS,
  isAudioTrack,
  getAudioTrackArray,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  sortYtpMarkers,
  totalDuration,
  getTimelineDuration,
  cloneV2Clip,
  cloneV2Keyframes,
  interpolateFxTrackHooks,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import { syncSlidersToPlayhead } from "../hooks.js";
import { uploadFiles } from "../projects.js";
import { seekSequenceTo, renderPreviewFrame, updatePlayheadUI } from "../playback.js";
import {
  sortSegments,
  renderRuler,
  renderV2Track,
  renderFxTrack,
  renderFxSegmentRampSvg,
  renderFxTrackRampSvg,
  formatKfTooltip,
  formatV2KfTooltip,
} from "./render.js";
import { addV1Clip, addV2Clip, addAudioClip, selectItem } from "./interactions.js";

const CLIP_LANE_TRACKS = ["v2", "v1", "a1", "a2", "a3"];

// --- Snap, Ghost, Tooltip, and Drag Helpers ---

export function timeFromClientX(clientX, cachedRect = null) {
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
  emit("render:all");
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

export function startClipSlideDrag(e, trackType, clip, clipEl) {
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

export function startClipTrimDrag(e, trackType, clip, side, clipEl) {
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

function getFxTrackId(seg) {
  return seg?.trackId ?? state.fxTracks?.[0]?.id ?? 1;
}

function captureFxLaneBounds() {
  const bounds = [];
  document.querySelectorAll(".nle-fx-track").forEach((laneEl) => {
    const trackId = Number(laneEl.dataset.fxTrackId);
    if (!Number.isFinite(trackId)) return;
    const r = laneEl.getBoundingClientRect();
    bounds.push({ trackId, top: r.top, bottom: r.bottom, el: laneEl });
  });
  return bounds;
}

export function startFxDrag(e, seg, mode, segEl) {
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
    fxLaneBounds: mode === "move" ? captureFxLaneBounds() : [],
    origTrackId: getFxTrackId(seg),
    startX: e.clientX,
    origStart: seg.start,
    origEnd: seg.end,
    pxPerSec: rect.width / Math.max(0.1, dur),
    historyPushed: false,
  };
}

export function startV2KeyframeDrag(e, clip, kf, diamond) {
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
    emit("v2:syncToPlayhead");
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
    emit("v2:syncToPlayhead");
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

export function startFxTrackKeyframeDrag(e, track, kf, diamond) {
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  const startX = e.clientX;
  let moved = false;
  let pushedHistory = false;

  const onMove = (me) => {
    if (!moved && Math.abs(me.clientX - startX) < 3) return;
    moved = true;
    if (!pushedHistory) {
      pushHistory();
      pushedHistory = true;
      diamond.classList.add("dragging");
    }
    let nextT = clamp(timeFromClientX(me.clientX, rect), 0, dur);
    if (state.snap && !me.altKey) {
      const pts = getSnapPoints({ trackType: "fxkf" });
      const snapped = snapTime(nextT, pts, 10, rect.width, dur);
      nextT = clamp(snapped.time, 0, dur);
      if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
      else hideSnapLine();
    } else {
      hideSnapLine();
    }
    kf.t = round2(nextT);
    if (state.selectedKeyframe && state.selectedKeyframe.kind === "fx-track" && state.selectedKeyframe.trackId === track.id) {
      state.selectedKeyframe.t = kf.t;
    }
    const pct = dur > 0 ? clamp((kf.t / dur) * 100, 0, 100) : 0;
    diamond.style.left = `${pct.toFixed(3)}%`;
    diamond.dataset.kfT = String(kf.t);
    diamond.title = formatKfTooltip(kf);
    showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
    const trackSvg = diamond.closest(".nle-fx-track")?.querySelector(".fx-track-ramp-svg");
    if (trackSvg) renderFxTrackRampSvg(track, trackSvg);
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
      seekSequenceTo(round2(kf.t));
      return;
    }
    if (Array.isArray(track.keyframes)) track.keyframes.sort((a, b) => a.t - b.t);
    renderFxTrack();
    syncSlidersToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

export function startFxKeyframeDrag(e, seg, kf, diamond) {
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  const startX = e.clientX;
  let moved = false;
  let pushedHistory = false;
  const segDur = Math.max(0, seg.end - seg.start);

  const onMove = (me) => {
    if (!moved && Math.abs(me.clientX - startX) < 3) return;
    moved = true;
    if (!pushedHistory) {
      pushHistory();
      pushedHistory = true;
      diamond.classList.add("dragging");
    }
    let nextT = clamp(timeFromClientX(me.clientX, rect) - seg.start, 0, segDur);
    if (state.snap && !me.altKey) {
      const pts = getSnapPoints({ trackType: "fxkf" });
      const snapped = snapTime(seg.start + nextT, pts, 10, rect.width, dur);
      nextT = clamp(snapped.time - seg.start, 0, segDur);
      if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
      else hideSnapLine();
    } else {
      hideSnapLine();
    }
    kf.t = round2(nextT);
    if (state.selectedKeyframe && state.selectedKeyframe.kind === "fx" && state.selectedKeyframe.segId === seg.id) {
      state.selectedKeyframe.t = kf.t;
    }
    const pct = segDur > 0 ? clamp((kf.t / segDur) * 100, 0, 100) : 0;
    diamond.style.left = `${pct.toFixed(3)}%`;
    diamond.dataset.kfT = String(kf.t);
    diamond.title = formatKfTooltip(kf);
    showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
    const segSvg = diamond.closest(".nle-segment")?.querySelector(".fx-seg-ramp-svg");
    if (segSvg) renderFxSegmentRampSvg(seg, segSvg);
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
      seekSequenceTo(round2(seg.start + kf.t));
      return;
    }
    if (Array.isArray(seg.keyframes)) seg.keyframes.sort((a, b) => a.t - b.t);
    renderFxTrack();
    syncSlidersToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

export function startFxTrackKeyframeDrag(e, track, kf, diamond) {
  const area = el("nle-tracks-inner");
  const rect = area ? area.getBoundingClientRect() : { left: 0, width: 1 };
  const dur = getTimelineDuration();
  const startX = e.clientX;
  let moved = false;
  let pushedHistory = false;

  const onMove = (me) => {
    if (!moved && Math.abs(me.clientX - startX) < 3) return;
    moved = true;
    if (!pushedHistory) {
      pushHistory();
      pushedHistory = true;
      diamond.classList.add("dragging");
    }
    let nextT = clamp(timeFromClientX(me.clientX, rect), 0, dur);
    if (state.snap && !me.altKey) {
      const pts = getSnapPoints({ trackType: "fxkf" });
      const snapped = snapTime(nextT, pts, 10, rect.width, dur);
      nextT = clamp(snapped.time, 0, dur);
      if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
      else hideSnapLine();
    } else {
      hideSnapLine();
    }
    kf.t = round2(nextT);
    if (state.selectedKeyframe && state.selectedKeyframe.kind === "fx-track" && state.selectedKeyframe.trackId === track.id) {
      state.selectedKeyframe.t = kf.t;
    }
    const pct = dur > 0 ? clamp((kf.t / dur) * 100, 0, 100) : 0;
    diamond.style.left = `${pct.toFixed(3)}%`;
    diamond.dataset.kfT = String(kf.t);
    diamond.title = formatKfTooltip(kf);
    showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
    const trackSvg = diamond.closest(".nle-fx-track")?.querySelector(".fx-track-ramp-svg");
    if (trackSvg) renderFxTrackRampSvg(track, trackSvg);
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
      seekSequenceTo(round2(kf.t));
      return;
    }
    if (Array.isArray(track.keyframes)) track.keyframes.sort((a, b) => a.t - b.t);
    renderFxTrack();
    syncSlidersToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
}

export function bindTrackDrop(trackEl, trackType) {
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
      await uploadFiles(files, trackType, dropTime);
    }
  });
}

export function setupTimelineDragListeners() {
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
      const speed = normalizeClipSpeed(c.speed);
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
      clearTrackDragOver();
      const pts = canSnap ? getSnapPoints({ trackType: "fx", id: d.seg.id }) : null;
      let snappedTo = null;

      if (d.mode === "move") {
        const len = d.origEnd - d.origStart;
        const hoveredLane = (d.fxLaneBounds || []).find((b) => e.clientY >= b.top && e.clientY <= b.bottom);
        let curTrackId = getFxTrackId(d.seg);

        if (hoveredLane && hoveredLane.trackId !== curTrackId) {
          let candStart = clamp(d.origStart + dt, 0, Math.max(0, d.dur - len));
          if (canSnap) {
            const res = snapRange(candStart, len, pts, 10, d.rect.width, d.dur);
            candStart = clamp(res.start, 0, Math.max(0, d.dur - len));
          }
          const candEnd = candStart + len;
          const targetOthers = state.segments.filter(
            (s) => s.id !== d.seg.id && getFxTrackId(s) === hoveredLane.trackId,
          );
          const overlaps = targetOthers.some((o) => o.start < candEnd - 0.005 && o.end > candStart + 0.005);
          if (!overlaps) {
            d.seg.trackId = hoveredLane.trackId;
            curTrackId = hoveredLane.trackId;
            hoveredLane.el.classList.add("drag-over");
            if (d.el && d.el.isConnected && hoveredLane.el) {
              hoveredLane.el.appendChild(d.el);
            }
          }
        }

        const others = state.segments
          .filter((s) => s.id !== d.seg.id && getFxTrackId(s) === curTrackId)
          .sort((a, b) => a.start - b.start);
        const prev = others.filter((s) => s.end <= d.seg.start + 0.001).pop();
        const next = others.find((s) => s.start >= d.seg.end - 0.001);
        const minBound = prev ? prev.end : 0;
        const maxBound = next ? next.start : d.dur;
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
      } else {
        const curTrackId = getFxTrackId(d.seg);
        const others = state.segments
          .filter((s) => s.id !== d.seg.id && getFxTrackId(s) === curTrackId)
          .sort((a, b) => a.start - b.start);
        const prev = others.filter((s) => s.end <= d.origStart + 0.001).pop();
        const next = others.find((s) => s.start >= d.origEnd - 0.001);
        const minBound = prev ? prev.end : 0;
        const maxBound = next ? next.start : d.dur;

        if (d.mode === "resize-l") {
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
        emit("render:all");
      } else if (d.historyPushed) {
        sortYtpMarkers();
        emit("render:all");
        scheduleAutosave();
      }
      return;
    }

    if (d.historyPushed) {
      if (d.kind === "fx") {
        renderFxTrack();
        emit("render:fxInspector");
        updatePlayheadUI();
        renderPreviewFrame();
      } else {
        emit("render:all");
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
