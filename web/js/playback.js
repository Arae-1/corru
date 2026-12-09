/**
 * Sequence playback engine: master rAF clock, WebGL2 Live-FX compositing,
 * V1/V2/A1-A3 video/audio sync (with pingpong & repeat folding), and V2 canvas drag/snap.
 */

import { el, clamp, round2, formatTimecode } from "./dom.js";
import { LiveFxRenderer, LIVE_FX_HOOK_KEYS } from "./webglFx.js";
import {
  state,
  MIN_CLIP_LEN,
  AUDIO_TRACKS,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  totalDuration,
  getTimelineDuration,
  getAudioTrackArray,
  getAudioPreviewEl,
  interpolateV2Transform,
  pushHistory,
  scheduleAutosave,
} from "./state.js";
import { getEffectiveHooksAtTime, syncSlidersToPlayhead } from "./hooks.js";
import { getInputMetaByPath } from "./projects.js";

const BLEND_TO_COMPOSITE = {
  normal: "source-over",
  difference: "difference",
  screen: "screen",
  multiply: "multiply",
  addition: "lighter",
  overlay: "overlay",
  exclusion: "exclusion",
};

const callbacks = {
  selectItem: () => {},
  renderTimeline: () => {},
  renderV2Track: () => {},
  renderInspector: () => {},
  renderYtpDock: () => {},
  syncV2InspectorToPlayhead: () => {},
  upsertV2KeyframeAtPlayhead: () => {},
  updateV2KeyframeControlsState: () => {},
  applyLiveFxState: () => {},
  handleUpload: async () => {},
  uploadFiles: async () => {},
};

export function registerPlaybackCallbacks(cbs) {
  Object.assign(callbacks, cbs);
}

let fxRenderer = null;
let compositeCanvas = null;
let compositeCtx = null;

function ensureRenderers(targetCanvas) {
  if (!targetCanvas) return false;
  if (!fxRenderer || fxRenderer.canvas !== targetCanvas) {
    const seedIn = el("seed-input");
    const seed = seedIn ? Number(seedIn.value) || 42 : 42;
    fxRenderer = new LiveFxRenderer(targetCanvas, { seed });
  }
  if (!compositeCanvas) {
    compositeCanvas = document.createElement("canvas");
    compositeCtx = compositeCanvas.getContext("2d");
  }
  if (compositeCanvas.width !== targetCanvas.width) compositeCanvas.width = targetCanvas.width;
  if (compositeCanvas.height !== targetCanvas.height) compositeCanvas.height = targetCanvas.height;
  return Boolean(compositeCtx);
}

export function getV1ClipWindow(clipId) {
  const c = state.v1.find((x) => x.id === clipId);
  if (!c) return null;
  const start = v1ClipStart(c);
  return { start, end: start + v1EffDur(c), clip: c };
}

export function getV1ClipAtTime(t) {
  for (const c of state.v1) {
    const start = v1ClipStart(c);
    const end = start + v1EffDur(c);
    if (t >= start && t <= end) {
      return { clip: c, localOffset: t - start };
    }
  }
  return null;
}

export function getV2ClipAtTime(t) {
  const isCovering = (c) => {
    const start = Math.max(0, Number(c.timeline_start) || 0);
    const end = start + v2EffDur(c);
    return t >= start && t <= end;
  };
  if (state.selection.type === "v2") {
    const sel = state.v2.find((c) => c.id === state.selection.id);
    if (sel && isCovering(sel)) return sel;
  }
  for (let i = state.v2.length - 1; i >= 0; i--) {
    if (isCovering(state.v2[i])) return state.v2[i];
  }
  return null;
}

export function getAudioClipAtTime(track, t) {
  const list = getAudioTrackArray(track);
  const isCovering = (c) => {
    const start = Math.max(0, Number(c.timeline_start) || 0);
    const end = start + a1EffDur(c);
    return t >= start && t <= end;
  };
  if (state.selection.type === track) {
    const sel = list.find((c) => c.id === state.selection.id);
    if (sel && isCovering(sel)) return sel;
  }
  for (let i = list.length - 1; i >= 0; i--) {
    if (isCovering(list[i])) return list[i];
  }
  return null;
}

export function snapCoord(v) {
  const c = clamp(v, 0, 1);
  for (const target of [0.0, 0.5, 1.0]) {
    if (Math.abs(c - target) <= 0.03) return target;
  }
  return round2(c);
}

export function snapScale(v) {
  const c = clamp(v, 0.1, 2.0);
  for (const target of [0.25, 0.5, 1.0, 1.5, 2.0]) {
    if (Math.abs(c - target) <= 0.03) return target;
  }
  return round2(c);
}

export function getV2DrawRect(v2, v2Vid, canvasW, canvasH) {
  const vw = (v2Vid && v2Vid.videoWidth) || 640;
  const vh = (v2Vid && v2Vid.videoHeight) || 360;
  const dw = canvasW * clamp(Number(v2.scale ?? 1), 0.1, 2.0);
  const dh = dw * (vh / vw);
  const dx = (canvasW - dw) * clamp(Number(v2.x ?? 0.5), 0, 1);
  const dy = (canvasH - dh) * clamp(Number(v2.y ?? 0.5), 0, 1);
  return { dx, dy, dw, dh };
}

function hasActiveVisualHooks(hooks) {
  if (!hooks) return false;
  const intensity = Number(hooks.intensity ?? 1.0);
  if (intensity <= 0) return false;
  for (const key of LIVE_FX_HOOK_KEYS) {
    if ((Number(hooks[key]) || 0) > 0) return true;
  }
  return false;
}

export function syncV2PreviewVideo(v2, isPlaying, forceSeek = false) {
  const v2Vid = el("v2-preview-video");
  if (!v2Vid) return;
  if (!v2) {
    if (!v2Vid.paused) v2Vid.pause();
    return;
  }
  const localOffset = Math.max(0, state.playheadSec - (Number(v2.timeline_start) || 0));
  const spd = clamp(Number(v2.speed) || 1, 0.25, 4.0);
  const rawTarget = v2.reverse
    ? (Number(v2.out_sec) || 0) - localOffset * spd
    : (Number(v2.in_sec) || 0) + localOffset * spd;
  const maxD = Number(v2.maxDur) || rawTarget;
  const targetSec = clamp(rawTarget, 0, maxD);
  const meta = getInputMetaByPath(v2.path);
  const targetUrl = meta ? meta.url : `/${v2.path}`;

  if (v2Vid.dataset.clipSrc !== targetUrl) {
    v2Vid.dataset.clipSrc = targetUrl;
    state.pendingV2SeekOffset = targetSec;
    v2Vid.src = targetUrl;
    return;
  }

  if (v2Vid.readyState >= 1) {
    const threshold = forceSeek || v2.reverse ? 0.04 : 0.15;
    const clampedTarget = clamp(targetSec, 0, v2Vid.duration || targetSec);
    if ((forceSeek || !v2Vid.seeking) && Math.abs(v2Vid.currentTime - clampedTarget) > threshold) {
      v2Vid.currentTime = clampedTarget;
    }
    v2Vid.playbackRate = v2.reverse ? 1.0 : spd;
    v2Vid.volume = clamp(Number(v2.volume ?? 1), 0, 1);
    v2Vid.muted = Boolean(v2.mute) || Boolean(state.mutedTracks.v2);
    if (isPlaying) {
      if (v2Vid.paused) v2Vid.play().catch(() => {});
    } else if (!v2Vid.paused) {
      v2Vid.pause();
    }
  }
}

export function syncV1PreviewVideo(hit, isPlaying, forceSeek = false) {
  const srcVid = el("source-video");
  if (!srcVid) return;
  if (!hit) {
    if (!srcVid.paused) srcVid.pause();
    srcVid.style.opacity = "0";
    return;
  }
  srcVid.style.opacity = "";
  const c = hit.clip;
  const inSec = Number(c.in_sec) || 0;
  const outSec = Number(c.out_sec) || 0;
  const segLen = Math.max(MIN_CLIP_LEN, outSec - inSec);
  const spd = clamp(Number(c.speed) || 1, 0.25, 4.0);

  // Fold localOffset * spd across repeat & pingpong passes so preview matches render
  const srcDist = Math.max(0, hit.localOffset) * spd;
  const passIdx = Math.floor(srcDist / segLen);
  const passOffset = clamp(srcDist - passIdx * segLen, 0, segLen);
  const forward = c.pingpong
    ? (passIdx % 2 === 0 ? !c.reverse : Boolean(c.reverse))
    : !c.reverse;

  const rawTarget = forward ? inSec + passOffset : outSec - passOffset;
  const maxD = Number(c.maxDur) || rawTarget;
  const targetSec = clamp(rawTarget, 0, maxD);
  const meta = getInputMetaByPath(c.path);
  const targetUrl = meta ? meta.url : `/${c.path}`;

  if (srcVid.dataset.clipSrc !== targetUrl) {
    srcVid.dataset.clipSrc = targetUrl;
    state.pendingSeekOffset = targetSec;
    srcVid.src = targetUrl;
    return;
  }

  if (srcVid.readyState >= 1) {
    const threshold = forceSeek || !forward ? 0.04 : 0.15;
    const clampedTarget = clamp(targetSec, 0, srcVid.duration || targetSec);
    if ((forceSeek || !srcVid.seeking) && Math.abs(srcVid.currentTime - clampedTarget) > threshold) {
      srcVid.currentTime = clampedTarget;
    }
    srcVid.playbackRate = forward ? spd : 1.0;
    srcVid.volume = clamp(Number(c.volume ?? 1), 0, 1);
    srcVid.muted = Boolean(c.mute) || Boolean(state.mutedTracks.v1);
    if (isPlaying) {
      if (srcVid.paused) srcVid.play().catch(() => {});
    } else if (!srcVid.paused) {
      srcVid.pause();
    }
  }
}

export function syncAudioPreview(track, t, isPlaying = state.isPlaying) {
  const aud = getAudioPreviewEl(track);
  if (!aud) return;
  const clip = getAudioClipAtTime(track, t);
  if (!clip) {
    if (!aud.paused) aud.pause();
    return;
  }
  const localOffset = Math.max(0, t - (Number(clip.timeline_start) || 0));
  const spd = clamp(Number(clip.speed) || 1, 0.25, 4.0);
  const rawTarget = clip.reverse
    ? (Number(clip.out_sec) || 0) - localOffset * spd
    : (Number(clip.in_sec) || 0) + localOffset * spd;
  const maxD = Number(clip.maxDur) || rawTarget;
  const targetSec = clamp(rawTarget, 0, maxD);
  const meta = getInputMetaByPath(clip.path);
  const targetUrl = meta ? meta.url : `/${clip.path}`;

  if (aud.dataset.clipSrc !== targetUrl) {
    aud.dataset.clipSrc = targetUrl;
    state.pendingAudioSeekOffsets[track] = targetSec;
    aud.src = targetUrl;
    return;
  }

  if (aud.readyState >= 1) {
    const threshold = isPlaying ? 0.15 : 0.03;
    const clampedTarget = clamp(targetSec, 0, aud.duration || targetSec);
    if (!aud.seeking && Math.abs(aud.currentTime - clampedTarget) > threshold) {
      aud.currentTime = clampedTarget;
    }
    aud.playbackRate = clip.reverse ? 1.0 : spd;
    aud.volume = clamp(Number(clip.volume ?? 1), 0, 1);
    aud.muted = Boolean(clip.mute) || Boolean(state.mutedTracks[track]);
    if (isPlaying) {
      if (aud.paused) aud.play().catch(() => {});
    } else if (!aud.paused) {
      aud.pause();
    }
  }
}

export function syncAllTracksToPlayhead(isPlaying, forceSeek = false) {
  syncV1PreviewVideo(getV1ClipAtTime(state.playheadSec), isPlaying, forceSeek);
  syncV2PreviewVideo(getV2ClipAtTime(state.playheadSec), isPlaying, forceSeek);
  for (const track of AUDIO_TRACKS) {
    syncAudioPreview(track, state.playheadSec, isPlaying);
  }
}

export function renderPreviewFrame() {
  const canvas = el("sequence-canvas");
  if (!canvas || !ensureRenderers(canvas)) return;

  const W = canvas.width;
  const H = canvas.height;
  const ctx = compositeCtx;
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");

  const v1Hit = getV1ClipAtTime(state.playheadSec);
  const v2 = getV2ClipAtTime(state.playheadSec);
  canvas.classList.toggle("can-drag", Boolean(v2));

  if (v1Hit && (!srcVid || srcVid.readyState < 2 || srcVid.seeking)) return;
  if (!v1Hit && v2 && (!v2Vid || v2Vid.readyState < 2 || v2Vid.seeking)) return;

  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, W, H);

  if (v1Hit && srcVid && srcVid.readyState >= 2) {
    const vw = srcVid.videoWidth || W;
    const vh = srcVid.videoHeight || H;
    const scale = Math.min(W / vw, H / vh);
    const dw = vw * scale;
    const dh = vh * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;

    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.scale(v1Hit.clip.flip_h ? -1 : 1, v1Hit.clip.flip_v ? -1 : 1);
    ctx.drawImage(srcVid, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  let v2Rect = null;
  if (v2 && v2Vid && v2Vid.readyState >= 2) {
    const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
    const v2Tr = interpolateV2Transform(v2, localT);
    const v2Render = { ...v2, x: v2Tr.x, y: v2Tr.y, opacity: v2Tr.opacity };
    v2Rect = getV2DrawRect(v2Render, v2Vid, W, H);
    const { dx, dy, dw, dh } = v2Rect;

    ctx.save();
    ctx.globalAlpha = clamp(Number(v2Render.opacity ?? 1), 0, 1);
    ctx.globalCompositeOperation = BLEND_TO_COMPOSITE[v2.blend] || "source-over";
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.scale(v2.flip_h ? -1 : 1, v2.flip_v ? -1 : 1);
    ctx.drawImage(v2Vid, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  if (v2Rect && state.selection.type === "v2" && state.selection.id === v2.id) {
    const { dx, dy, dw, dh } = v2Rect;
    ctx.save();
    ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(dx + 0.5, dy + 0.5, Math.max(1, dw - 1), Math.max(1, dh - 1));
    if (state.canvasSnapGuide) {
      ctx.strokeStyle = "rgba(250, 204, 21, 0.65)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      if (state.canvasSnapGuide.x) {
        ctx.beginPath();
        ctx.moveTo(W / 2, 0);
        ctx.lineTo(W / 2, H);
        ctx.stroke();
      }
      if (state.canvasSnapGuide.y) {
        ctx.beginPath();
        ctx.moveTo(0, H / 2);
        ctx.lineTo(W, H / 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  let hooksToApply = {};
  if (state.liveFx && !state.mutedTracks.fx) {
    const activeHooks = getEffectiveHooksAtTime(state.playheadSec);
    if (hasActiveVisualHooks(activeHooks)) {
      hooksToApply = activeHooks;
    }
  }
  const seedIn = el("seed-input");
  const seed = seedIn ? Number(seedIn.value) || 42 : 42;
  fxRenderer.renderFrame(compositeCanvas, W, H, hooksToApply, state.playheadSec, { seed });
}

export function startPreviewLoop() {
  if (state.previewRafId !== null) return;
  const tick = (now) => {
    if (!state.isPlaying) {
      state.previewRafId = null;
      return;
    }
    const prevTs = state.lastTickTs ?? now;
    state.lastTickTs = now;
    const dt = clamp((now - prevTs) / 1000.0, 0, 0.25);
    const dur = totalDuration();
    if (dur <= 0) {
      pauseSequence();
      return;
    }
    let nextT = state.playheadSec + dt;
    if (nextT >= dur) {
      if (state.loop) {
        nextT = nextT % dur;
      } else {
        state.playheadSec = dur;
        updatePlayheadUI();
        pauseSequence();
        return;
      }
    }
    state.playheadSec = nextT;
    updatePlayheadUI();
    syncAllTracksToPlayhead(true);
    renderPreviewFrame();
    if (state.isPlaying) {
      state.previewRafId = requestAnimationFrame(tick);
    } else {
      state.previewRafId = null;
    }
  };
  state.previewRafId = requestAnimationFrame(tick);
}

export function stopPreviewLoop() {
  if (state.previewRafId !== null) {
    cancelAnimationFrame(state.previewRafId);
    state.previewRafId = null;
  }
}

export function startSequencePlay() {
  const dur = totalDuration();
  if (dur <= 0) return;
  if (state.playheadSec >= dur - 0.005) {
    state.playheadSec = 0;
  }
  state.isPlaying = true;
  state.lastTickTs = performance.now();
  const playBtn = el("transport-play-btn");
  if (state.activeTab !== "output" && playBtn) {
    playBtn.textContent = "Pause";
  }
  if (state.syncAB) {
    const outVid = el("output-video");
    if (outVid && outVid.src && outVid.paused) {
      outVid.currentTime = clamp(state.playheadSec, 0, outVid.duration || state.playheadSec);
      outVid.play().catch(() => {});
    }
  }
  syncAllTracksToPlayhead(true);
  renderPreviewFrame();
  startPreviewLoop();
}

export function pauseSequence() {
  state.isPlaying = false;
  state.lastTickTs = null;
  stopPreviewLoop();
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");
  if (srcVid && !srcVid.paused) srcVid.pause();
  if (v2Vid && !v2Vid.paused) v2Vid.pause();
  for (const track of AUDIO_TRACKS) {
    const aud = getAudioPreviewEl(track);
    if (aud && !aud.paused) aud.pause();
  }
  if (state.syncAB) {
    const outVid = el("output-video");
    if (outVid && !outVid.paused) outVid.pause();
  }
  const playBtn = el("transport-play-btn");
  if (state.activeTab !== "output" && playBtn) {
    playBtn.textContent = "Play";
  }
  renderPreviewFrame();
}

export function togglePlayPause() {
  if (state.activeTab === "output") {
    const outVid = el("output-video");
    if (!outVid || !outVid.src) return;
    if (outVid.paused) outVid.play().catch(() => {});
    else outVid.pause();
    return;
  }
  if (state.isPlaying) {
    pauseSequence();
  } else {
    startSequencePlay();
  }
}

export function updatePlayheadUI() {
  const dur = getTimelineDuration();
  const t = clamp(state.playheadSec, 0, dur);
  const pct = dur > 0 ? (t / dur) * 100 : 0;
  const ph = el("nle-playhead");
  if (ph) ph.style.left = `${pct.toFixed(3)}%`;
  const tc = `${formatTimecode(t)} / ${formatTimecode(totalDuration())}`;
  const readout = el("nle-playhead-readout");
  if (readout) readout.textContent = tc;
  const transportTc = el("transport-timecode");
  if (transportTc) transportTc.textContent = tc;
  syncSlidersToPlayhead();
  callbacks.syncV2InspectorToPlayhead();
  callbacks.renderYtpDock();
}

export function seekSequenceTo(t, autoPlay = false) {
  state.playheadSec = clamp(t, 0, getTimelineDuration());
  updatePlayheadUI();
  syncAllTracksToPlayhead(state.isPlaying || autoPlay, true);

  if (state.syncAB) {
    const outVid = el("output-video");
    if (outVid && outVid.src && isFinite(outVid.duration)) {
      outVid.currentTime = clamp(state.playheadSec, 0, outVid.duration);
    }
  }
  renderPreviewFrame();
  if (autoPlay && !state.isPlaying) {
    startSequencePlay();
  }
}

export function syncSourcePreviewToPlayhead(autoPlay = false) {
  seekSequenceTo(state.playheadSec, autoPlay);
}

export function toggleSyncAB() {
  state.syncAB = !state.syncAB;
  const btn = el("transport-sync-btn");
  if (btn) btn.classList.toggle("active", state.syncAB);
}

export function toggleLoop() {
  state.loop = !state.loop;
  const btn = el("transport-loop-btn");
  if (btn) btn.classList.toggle("active", state.loop);
  const outVid = el("output-video");
  if (outVid) outVid.loop = state.loop;
}

export function setupSequenceCanvasDrag() {
  const canvas = el("sequence-canvas");
  const v2Vid = el("v2-preview-video");
  if (!canvas) return;

  let drag = null;

  const clientToCanvas = (clientX, clientY, rect) => {
    const canvasAR = canvas.width / canvas.height;
    const rectAR = rect.width / Math.max(1, rect.height);
    let renderW = rect.width;
    let renderH = rect.height;
    let offX = 0;
    let offY = 0;
    if (rectAR > canvasAR) {
      renderW = rect.height * canvasAR;
      offX = (rect.width - renderW) / 2;
    } else {
      renderH = rect.width / canvasAR;
      offY = (rect.height - renderH) / 2;
    }
    return {
      x: ((clientX - rect.left - offX) / Math.max(1, renderW)) * canvas.width,
      y: ((clientY - rect.top - offY) / Math.max(1, renderH)) * canvas.height,
    };
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const v2 = getV2ClipAtTime(state.playheadSec);
    if (!v2) return;
    if (state.selection.type !== "v2" || state.selection.id !== v2.id) {
      callbacks.selectItem("v2", v2.id);
      callbacks.renderTimeline();
      callbacks.renderInspector();
    }
    const rect = canvas.getBoundingClientRect();
    const pt = clientToCanvas(e.clientX, e.clientY, rect);
    const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
    const curTr = interpolateV2Transform(v2, localT);
    const { dw, dh } = getV2DrawRect({ ...v2, x: curTr.x, y: curTr.y }, v2Vid, canvas.width, canvas.height);
    drag = {
      clipId: v2.id,
      rect,
      startX: pt.x,
      startY: pt.y,
      origX: Number(curTr.x ?? 0.5),
      origY: Number(curTr.y ?? 0.5),
      dw,
      dh,
      pushedHistory: false,
    };
    canvas.classList.add("dragging");
    canvas.setPointerCapture(e.pointerId);
    renderPreviewFrame();
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const v2 = state.v2.find((c) => c.id === drag.clipId);
    if (!v2) return;
    if (!drag.pushedHistory) {
      pushHistory();
      drag.pushedHistory = true;
    }
    const pt = clientToCanvas(e.clientX, e.clientY, drag.rect);
    const dxCanvas = pt.x - drag.startX;
    const dyCanvas = pt.y - drag.startY;
    const spanX = canvas.width - drag.dw;
    const spanY = canvas.height - drag.dh;
    const rawX = Math.abs(spanX) > 2 ? drag.origX + dxCanvas / spanX : drag.origX + dxCanvas / canvas.width;
    const rawY = Math.abs(spanY) > 2 ? drag.origY + dyCanvas / spanY : drag.origY + dyCanvas / canvas.height;
    const nx = snapCoord(rawX);
    const ny = snapCoord(rawY);
    v2.x = nx;
    v2.y = ny;
    if (Array.isArray(v2.keyframes) && v2.keyframes.length >= 1) {
      callbacks.upsertV2KeyframeAtPlayhead(v2, { x: nx, y: ny });
      callbacks.renderV2Track();
      callbacks.updateV2KeyframeControlsState(v2);
    }
    state.canvasSnapGuide = { x: nx === 0.5, y: ny === 0.5 };
    const xIn = el("v2-x-input");
    const yIn = el("v2-y-input");
    if (xIn) xIn.value = String(nx);
    if (yIn) yIn.value = String(ny);
    renderPreviewFrame();
  });

  const endDrag = (e) => {
    if (!drag) return;
    drag = null;
    state.canvasSnapGuide = null;
    canvas.classList.remove("dragging");
    if (canvas.hasPointerCapture(e.pointerId)) {
      canvas.releasePointerCapture(e.pointerId);
    }
    scheduleAutosave();
    renderPreviewFrame();
  };

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
}

export function setupTransportAndVideos() {
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");
  const outVid = el("output-video");

  if (srcVid) {
    srcVid.addEventListener("loadedmetadata", () => {
      if (state.pendingSeekOffset !== null) {
        srcVid.currentTime = clamp(state.pendingSeekOffset, 0, srcVid.duration || state.pendingSeekOffset);
        state.pendingSeekOffset = null;
      }
      if (state.isPlaying) {
        const hit = getV1ClipAtTime(state.playheadSec);
        if (hit) {
          srcVid.playbackRate = hit.clip.reverse ? 1.0 : clamp(Number(hit.clip.speed) || 1, 0.25, 4.0);
          srcVid.volume = clamp(Number(hit.clip.volume ?? 1), 0, 1);
          srcVid.muted = Boolean(hit.clip.mute) || Boolean(state.mutedTracks.v1);
          srcVid.play().catch(() => {});
        }
      }
    });
    srcVid.addEventListener("loadeddata", renderPreviewFrame);
    srcVid.addEventListener("seeked", renderPreviewFrame);
  }

  if (v2Vid) {
    v2Vid.addEventListener("loadedmetadata", () => {
      if (state.pendingV2SeekOffset !== null) {
        v2Vid.currentTime = clamp(state.pendingV2SeekOffset, 0, v2Vid.duration || state.pendingV2SeekOffset);
        state.pendingV2SeekOffset = null;
      }
      if (state.isPlaying) {
        const v2 = getV2ClipAtTime(state.playheadSec);
        if (v2) {
          v2Vid.playbackRate = v2.reverse ? 1.0 : clamp(Number(v2.speed) || 1, 0.25, 4.0);
          v2Vid.volume = clamp(Number(v2.volume ?? 1), 0, 1);
          v2Vid.muted = Boolean(v2.mute) || Boolean(state.mutedTracks.v2);
          v2Vid.play().catch(() => {});
        }
      }
    });
    v2Vid.addEventListener("loadeddata", renderPreviewFrame);
    v2Vid.addEventListener("seeked", renderPreviewFrame);
  }

  for (const track of AUDIO_TRACKS) {
    const aud = getAudioPreviewEl(track);
    if (!aud) continue;
    aud.addEventListener("loadedmetadata", () => {
      const pending = state.pendingAudioSeekOffsets[track];
      if (pending !== null && pending !== undefined) {
        aud.currentTime = clamp(pending, 0, aud.duration || pending);
        state.pendingAudioSeekOffsets[track] = null;
      }
      if (state.isPlaying) {
        const clip = getAudioClipAtTime(track, state.playheadSec);
        if (clip) {
          aud.playbackRate = clip.reverse ? 1.0 : clamp(Number(clip.speed) || 1, 0.25, 4.0);
          aud.volume = clamp(Number(clip.volume ?? 1), 0, 1);
          aud.muted = Boolean(clip.mute) || Boolean(state.mutedTracks[track]);
          aud.play().catch(() => {});
        }
      }
    });
  }

  if (outVid) {
    outVid.addEventListener("play", () => {
      if (state.activeTab === "output" && el("transport-play-btn")) el("transport-play-btn").textContent = "Pause";
      if (el("output-play-btn")) el("output-play-btn").textContent = "Pause";
    });
    outVid.addEventListener("pause", () => {
      if (state.activeTab === "output" && el("transport-play-btn")) el("transport-play-btn").textContent = "Play";
      if (el("output-play-btn")) el("output-play-btn").textContent = "Play";
    });
    outVid.addEventListener("ended", () => {
      if (state.activeTab === "output" && el("transport-play-btn")) el("transport-play-btn").textContent = "Play";
      if (el("output-play-btn")) el("output-play-btn").textContent = "Play";
    });
  }

  el("transport-play-btn")?.addEventListener("click", togglePlayPause);
  el("output-play-btn")?.addEventListener("click", togglePlayPause);
  el("transport-step-back-btn")?.addEventListener("click", () => {
    seekSequenceTo(state.playheadSec - 1 / 30);
  });
  el("transport-step-fwd-btn")?.addEventListener("click", () => {
    seekSequenceTo(state.playheadSec + 1 / 30);
  });
  el("transport-sync-btn")?.addEventListener("click", toggleSyncAB);
  el("transport-loop-btn")?.addEventListener("click", toggleLoop);
  callbacks.applyLiveFxState(state.liveFx, false);
  el("transport-live-fx-btn")?.addEventListener("click", () => {
    callbacks.applyLiveFxState(!state.liveFx);
    renderPreviewFrame();
  });

  const dropCard = el("source-player-card");
  if (dropCard) {
    dropCard.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropCard.classList.add("drag-over");
    });
    dropCard.addEventListener("dragleave", () => dropCard.classList.remove("drag-over"));
    dropCard.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropCard.classList.remove("drag-over");
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length > 0) await callbacks.uploadFiles(files, "v1");
    });
  }
}
