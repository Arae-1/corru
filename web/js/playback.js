/**
 * Sequence playback engine: master rAF clock, WebGL2 Live-FX compositing,
 * V1/V2/A1-A3 video/audio sync (with pingpong & repeat folding), and V2 canvas drag/snap.
 */

import { el, clamp, round2, formatTimecode, showToast } from "./dom.js";
import { emit } from "./bus.js";
import { LiveFxRenderer, LIVE_FX_HOOK_KEYS } from "./webglFx.js";
import {
  state,
  MIN_CLIP_LEN,
  CLIP_SPEED_MAX,
  normalizeClipSpeed,
  AUDIO_TRACKS,
  isImagePath,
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
  normalizeClipCrop,
  hasCrop,
  pushHistory,
  scheduleAutosave,
} from "./state.js";
import { getEffectiveHooksAtTime, syncSlidersToPlayhead } from "./hooks.js";
import { getInputMetaByPath, uploadFiles } from "./projects.js";

const BLEND_TO_COMPOSITE = {
  normal: "source-over",
  difference: "difference",
  screen: "screen",
  multiply: "multiply",
  addition: "lighter",
  overlay: "overlay",
  exclusion: "exclusion",
};

let fxRenderer = null;
let lastV1Dims = { w: 0, h: 0 };
let lastV2Dims = { w: 0, h: 0 };
let lastV1ClipId = null;
let lastV2ClipId = null;
let compositeCanvas = null;
let compositeCtx = null;
let lastV1Canvas = null;
let lastV1Ctx = null;
let hasLastV1Frame = false;
let lastV2Canvas = null;
let lastV2Ctx = null;
let hasLastV2Frame = false;
let lastCropTargetRect = null;

export function getCropTargetRect() {
  return lastCropTargetRect;
}

function drawImageCropped2D(ctx, source, fullW, fullH, cropNorm, applyCrop, dx, dy, dw, dh) {
  if (applyCrop && fullW > 0 && fullH > 0) {
    const sx = fullW * cropNorm.crop_l;
    const sy = fullH * cropNorm.crop_t;
    const sw = Math.max(1, fullW * (1 - cropNorm.crop_l - cropNorm.crop_r));
    const sh = Math.max(1, fullH * (1 - cropNorm.crop_t - cropNorm.crop_b));
    ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
  } else {
    ctx.drawImage(source, dx, dy, dw, dh);
  }
}

let sharedAudioCtx = null;
const audioBufferCache = new Map();
const audioBufferPending = new Map();
const activeYtpAudioVoices = new Map();
const earrapeCurveCache = new Map();
const imageCache = new Map();

function toMediaUrl(path) {
  const meta = getInputMetaByPath(path);
  return meta?.url || `/${path}`;
}

function getImageForUrl(url) {
  if (!url) return null;
  let img = imageCache.get(url);
  if (!img) {
    img = new Image();
    img.onload = () => {
      renderPreviewFrame();
    };
    img.src = url;
    imageCache.set(url, img);
  }
  return img;
}

const isClipImage = (c) => Boolean(c?.is_image) || isImagePath(c?.path);

function preloadTimelineImages() {
  for (const c of state.v1) {
    if (isClipImage(c) && c.path) getImageForUrl(toMediaUrl(c.path));
  }
  for (const c of state.v2) {
    if (isClipImage(c) && c.path) getImageForUrl(toMediaUrl(c.path));
  }
}

function makeEarrapeCurve(drive) {
  const d = clamp(Number(drive) || 0, 0, 100.0);
  if (d <= 0) return null;
  const key = d.toFixed(2);
  if (earrapeCurveCache.has(key)) return earrapeCurveCache.get(key);
  const samples = 1024;
  const curve = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    curve[i] = clamp(x * d, -1.0, 1.0);
  }
  earrapeCurveCache.set(key, curve);
  return curve;
}

function getSharedAudioContext() {
  if (!sharedAudioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
  }
  return sharedAudioCtx;
}

function resumeSharedAudioContext() {
  const ctx = getSharedAudioContext();
  if (ctx && ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }
}

function createReversedAudioBuffer(ctx, forwardBuf) {
  const rev = ctx.createBuffer(
    forwardBuf.numberOfChannels,
    forwardBuf.length,
    forwardBuf.sampleRate
  );
  for (let ch = 0; ch < forwardBuf.numberOfChannels; ch++) {
    const src = forwardBuf.getChannelData(ch);
    const dst = rev.getChannelData(ch);
    const len = src.length;
    for (let i = 0; i < len; i++) {
      dst[i] = src[len - 1 - i];
    }
  }
  return rev;
}

async function ensureAudioBuffers(url) {
  if (!url) return null;
  if (audioBufferCache.has(url)) {
    return audioBufferCache.get(url);
  }
  if (audioBufferPending.has(url)) {
    return audioBufferPending.get(url);
  }
  const ctx = getSharedAudioContext();
  if (!ctx) return null;

  const promise = (async () => {
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const arrBuf = await resp.arrayBuffer();
      const forwardBuf = await ctx.decodeAudioData(arrBuf);
      const reversedBuf = createReversedAudioBuffer(ctx, forwardBuf);
      const entry = { forwardBuf, reversedBuf };
      audioBufferCache.set(url, entry);
      return entry;
    } catch {
      return null;
    } finally {
      audioBufferPending.delete(url);
    }
  })();

  audioBufferPending.set(url, promise);
  return promise;
}

function preloadAudioBuffer(url) {
  if (!url) return;
  if (!audioBufferCache.has(url) && !audioBufferPending.has(url)) {
    ensureAudioBuffers(url);
  }
}

const YTP_AUDIO_FADE_SEC = 0.006;

function stopYtpAudioVoice(channel) {
  const voice = activeYtpAudioVoices.get(channel);
  if (!voice) return;
  activeYtpAudioVoices.delete(channel);
  const cleanup = () => {
    try {
      voice.srcNode.disconnect();
    } catch {}
    try {
      voice.shaperNode?.disconnect();
    } catch {}
    try {
      voice.gainNode.disconnect();
    } catch {}
  };
  try {
    const ctx = getSharedAudioContext();
    if (ctx && ctx.state === "running") {
      const now = ctx.currentTime;
      const g = voice.gainNode.gain;
      const currentGain = g.value;
      g.cancelScheduledValues(now);
      g.setValueAtTime(currentGain, now);
      g.linearRampToValueAtTime(0, now + YTP_AUDIO_FADE_SEC);
      voice.srcNode.onended = cleanup;
      voice.srcNode.stop(now + YTP_AUDIO_FADE_SEC + 0.001);
      return;
    }
  } catch {}
  try {
    voice.srcNode.onended = null;
    voice.srcNode.stop();
  } catch {}
  cleanup();
}

function stopAllYtpAudioVoices() {
  for (const channel of Array.from(activeYtpAudioVoices.keys())) {
    stopYtpAudioVoice(channel);
  }
}

function syncYtpAudioChannel({
  channel,
  url,
  clipId,
  passIdx,
  targetSec,
  forward,
  spd,
  volume,
  earrape = 0,
  isMuted,
  isPlaying,
  forceSeek,
  crashDur = 0,
  crashFragMs = 25,
  crashMode = "both",
  inSec = 0,
}) {
  const vol = clamp(Number(volume ?? 1), 0, 12.0);
  const drive = clamp(Number(earrape) || 0, 0, 100.0);
  const isCrash = (Number(crashDur) || 0) > 0;

  if (url) preloadAudioBuffer(url);

  if (!isPlaying || isMuted || (isCrash && crashMode === "video")) {
    stopYtpAudioVoice(channel);
    return false;
  }

  const entry = url ? audioBufferCache.get(url) : null;
  if (!entry) {
    stopYtpAudioVoice(channel);
    return false;
  }

  const ctx = getSharedAudioContext();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    ctx.resume().catch(() => {});
  }

  const buf = isCrash ? entry.forwardBuf : (forward ? entry.forwardBuf : entry.reversedBuf);
  if (!buf || buf.duration <= 0) {
    stopYtpAudioVoice(channel);
    return false;
  }

  const existing = activeYtpAudioVoices.get(channel);
  if (isCrash) {
    const fragMs = clamp(Number(crashFragMs) || 25, 10, 200);
    const crashIn = Number(inSec) || 0;
    const canKeepCrash =
      !forceSeek &&
      existing &&
      existing.isCrash &&
      existing.url === url &&
      existing.clipId === clipId &&
      Math.abs(existing.crashFragMs - fragMs) < 1e-4 &&
      Math.abs(existing.inSec - crashIn) < 1e-4;
    if (canKeepCrash) {
      const now = ctx.currentTime;
      if (now >= existing.fadeInEndTime && Math.abs(vol - existing.targetGain) > 1e-4) {
        existing.gainNode.gain.setTargetAtTime(vol, now, 0.005);
        existing.targetGain = vol;
      }
      if (existing.shaperNode && Math.abs(drive - (existing.earrapeDrive || 0)) > 1e-4) {
        existing.shaperNode.curve = makeEarrapeCurve(drive);
        existing.earrapeDrive = drive;
      }
      return true;
    }

    stopYtpAudioVoice(channel);

    const maxStart = Math.max(0, buf.duration - 0.015);
    const loopStart = clamp(crashIn, 0, maxStart);
    const loopEnd = clamp(crashIn + fragMs / 1000, loopStart + 0.001, buf.duration);

    const srcNode = ctx.createBufferSource();
    srcNode.buffer = buf;
    srcNode.loop = true;
    srcNode.loopStart = loopStart;
    srcNode.loopEnd = loopEnd;
    srcNode.playbackRate.value = 1.0;

    const now = ctx.currentTime;
    const shaperNode = ctx.createWaveShaper();
    shaperNode.oversample = "none";
    shaperNode.curve = makeEarrapeCurve(drive);

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0, now);
    gainNode.gain.linearRampToValueAtTime(vol, now + YTP_AUDIO_FADE_SEC);

    srcNode.connect(shaperNode);
    shaperNode.connect(gainNode);
    gainNode.connect(ctx.destination);
    srcNode.start(0, loopStart);

    activeYtpAudioVoices.set(channel, {
      url,
      clipId,
      passIdx,
      forward: true,
      spd: 1.0,
      isCrash: true,
      crashFragMs: fragMs,
      inSec: crashIn,
      srcNode,
      shaperNode,
      gainNode,
      earrapeDrive: drive,
      fadeInEndTime: now + YTP_AUDIO_FADE_SEC,
      targetGain: vol,
      startedAtAudioTime: now,
      startBufOffset: loopStart,
    });
    return true;
  }

  const sameParams =
    existing &&
    !existing.isCrash &&
    existing.url === url &&
    existing.forward === forward &&
    Math.abs(existing.spd - spd) < 1e-4;

  let canKeepVoice =
    !forceSeek &&
    sameParams &&
    existing.clipId === clipId &&
    existing.passIdx === passIdx;

  if (!canKeepVoice && sameParams) {
    const expectedOffset = existing.startBufOffset + (ctx.currentTime - existing.startedAtAudioTime) * existing.spd;
    const desiredOffset = forward ? targetSec : buf.duration - targetSec;
    if (Math.abs(expectedOffset - desiredOffset) <= 0.05) {
      existing.clipId = clipId;
      existing.passIdx = passIdx;
      canKeepVoice = true;
    }
  }

  if (canKeepVoice) {
    const now = ctx.currentTime;
    if (now >= existing.fadeInEndTime && Math.abs(vol - existing.targetGain) > 1e-4) {
      existing.gainNode.gain.setTargetAtTime(vol, now, 0.005);
      existing.targetGain = vol;
    }
    if (existing.shaperNode && Math.abs(drive - (existing.earrapeDrive || 0)) > 1e-4) {
      existing.shaperNode.curve = makeEarrapeCurve(drive);
      existing.earrapeDrive = drive;
    }
    return true;
  }

  stopYtpAudioVoice(channel);

  const maxOff = Math.max(0, buf.duration - 0.005);
  const offset = forward
    ? clamp(targetSec, 0, maxOff)
    : clamp(buf.duration - targetSec, 0, maxOff);

  const srcNode = ctx.createBufferSource();
  srcNode.buffer = buf;
  srcNode.playbackRate.value = spd;

  const now = ctx.currentTime;
  const shaperNode = ctx.createWaveShaper();
  shaperNode.oversample = "none";
  shaperNode.curve = makeEarrapeCurve(drive);

  const gainNode = ctx.createGain();
  gainNode.gain.setValueAtTime(0, now);
  gainNode.gain.linearRampToValueAtTime(vol, now + YTP_AUDIO_FADE_SEC);

  srcNode.connect(shaperNode);
  shaperNode.connect(gainNode);
  gainNode.connect(ctx.destination);
  srcNode.start(0, offset);

  activeYtpAudioVoices.set(channel, {
    url,
    clipId,
    passIdx,
    forward,
    spd,
    srcNode,
    shaperNode,
    gainNode,
    earrapeDrive: drive,
    fadeInEndTime: now + YTP_AUDIO_FADE_SEC,
    targetGain: vol,
    startedAtAudioTime: now,
    startBufOffset: offset,
  });
  return true;
}

function applyMediaVolume(mediaEl, rawVolume) {
  if (!mediaEl) return;
  const vol = clamp(Number(rawVolume ?? 1), 0, 1.0);
  mediaEl.volume = vol;
}

function ensureRenderers(targetCanvas) {
  if (!targetCanvas) return false;
  if (!fxRenderer || fxRenderer.canvas !== targetCanvas) {
    const seedIn = el("seed-input");
    const seed = seedIn ? Number(seedIn.value) || 42 : 42;
    fxRenderer = new LiveFxRenderer(targetCanvas, { seed });
  }
  if (fxRenderer.isWebGL) {
    return true;
  }
  if (!compositeCanvas) {
    compositeCanvas = document.createElement("canvas");
    compositeCtx = compositeCanvas.getContext("2d");
  }
  if (compositeCanvas.width !== targetCanvas.width) compositeCanvas.width = targetCanvas.width;
  if (compositeCanvas.height !== targetCanvas.height) compositeCanvas.height = targetCanvas.height;

  if (!lastV1Canvas) {
    lastV1Canvas = document.createElement("canvas");
    lastV1Ctx = lastV1Canvas.getContext("2d");
  }
  if (lastV1Canvas.width !== targetCanvas.width || lastV1Canvas.height !== targetCanvas.height) {
    lastV1Canvas.width = targetCanvas.width;
    lastV1Canvas.height = targetCanvas.height;
    hasLastV1Frame = false;
  }

  if (!lastV2Canvas) {
    lastV2Canvas = document.createElement("canvas");
    lastV2Ctx = lastV2Canvas.getContext("2d");
  }
  return Boolean(compositeCtx);
}

export function getV1ClipWindow(clipId) {
  const c = state.v1.find((x) => x.id === clipId);
  if (!c) return null;
  const start = v1ClipStart(c);
  return { start, end: start + v1EffDur(c), clip: c };
}

export function getV1ClipAtTime(t) {
  for (let i = 0; i < state.v1.length; i++) {
    const c = state.v1[i];
    const start = v1ClipStart(c);
    const end = start + v1EffDur(c);
    const isLast = i === state.v1.length - 1;
    if (t >= start && (isLast ? t <= end + 1e-6 : t < end)) {
      return { clip: c, localOffset: t - start };
    }
  }
  return null;
}

export function getV2ClipAtTime(t) {
  let maxEnd = 0;
  for (const c of state.v2) {
    const end = Math.max(0, Number(c.timeline_start) || 0) + v2EffDur(c);
    if (end > maxEnd) maxEnd = end;
  }
  const isCovering = (c) => {
    const start = Math.max(0, Number(c.timeline_start) || 0);
    const end = start + v2EffDur(c);
    const isLast = end >= maxEnd - 1e-6;
    return t >= start && (isLast ? t <= end + 1e-6 : t < end);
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
  let maxEnd = 0;
  for (const c of list) {
    const end = Math.max(0, Number(c.timeline_start) || 0) + a1EffDur(c);
    if (end > maxEnd) maxEnd = end;
  }
  const isCovering = (c) => {
    const start = Math.max(0, Number(c.timeline_start) || 0);
    const end = start + a1EffDur(c);
    const isLast = end >= maxEnd - 1e-6;
    return t >= start && (isLast ? t <= end + 1e-6 : t < end);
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

export function getV2DrawRect(v2, src, canvasW, canvasH) {
  const vw = (src && (src.videoWidth || src.naturalWidth)) || 640;
  const vh = (src && (src.videoHeight || src.naturalHeight)) || 360;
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

function computeV2TargetSec(v2) {
  const localOffset = Math.max(0, state.playheadSec - (Number(v2.timeline_start) || 0));
  const spd = normalizeClipSpeed(v2.speed);
  const forward = !v2.reverse;
  const rawTarget = forward
    ? (Number(v2.in_sec) || 0) + localOffset * spd
    : (Number(v2.out_sec) || 0) - localOffset * spd;
  const maxD = Number(v2.maxDur) || rawTarget;
  return { targetSec: clamp(rawTarget, 0, maxD), forward, spd };
}

function computeClipTargetSec(c, localOffset) {
  const inSec = Number(c.in_sec) || 0;
  const outSec = Number(c.out_sec) || 0;
  const segLen = Math.max(MIN_CLIP_LEN, outSec - inSec);
  const spd = normalizeClipSpeed(c.speed);

  // Fold localOffset * spd across repeat & pingpong passes so preview matches render
  const maxPasses = (c.pingpong ? 2 : 1) * Math.max(1, Number(c.repeat) || 1);
  const srcDist = Math.max(0, localOffset) * spd;
  const passIdx = Math.min(Math.floor(srcDist / segLen), maxPasses - 1);
  const passOffset = clamp(srcDist - passIdx * segLen, 0, segLen);
  const forward = c.pingpong
    ? (passIdx % 2 === 0 ? !c.reverse : Boolean(c.reverse))
    : !c.reverse;

  const rawTarget = forward ? inSec + passOffset : outSec - passOffset;
  const maxD = Number(c.maxDur) || rawTarget;
  return { targetSec: clamp(rawTarget, 0, maxD), forward, spd, passIdx };
}

function computeV1TargetSec(hit) {
  return computeClipTargetSec(hit.clip, hit.localOffset);
}

function computeAudioTargetSec(clip, t) {
  const localOffset = Math.max(0, t - (Number(clip.timeline_start) || 0));
  return computeClipTargetSec(clip, localOffset);
}

function syncMediaPlayback(mediaEl, targetSec, forward, spd, volume, isMuted, isPlaying, forceSeek, ytpCtx = null) {
  const clampedTarget = clamp(targetSec, 0, mediaEl.duration || targetSec);
  const ytpActive = ytpCtx
    ? syncYtpAudioChannel({
        ...ytpCtx,
        targetSec: clampedTarget,
        forward,
        spd,
        volume,
        isMuted,
        isPlaying,
        forceSeek,
      })
    : false;

  applyMediaVolume(mediaEl, volume);
  const isCrash = (Number(ytpCtx?.crashDur) || 0) > 0;
  if (isCrash) {
    mediaEl.muted = true;
    if (!mediaEl.paused) mediaEl.pause();
    mediaEl.playbackRate = 1.0;
    if (ytpCtx?.crashMode !== "audio") {
      const rawIn = Number(ytpCtx?.inSec ?? clampedTarget) || 0;
      const freezeTarget = clamp(rawIn, 0, mediaEl.duration || rawIn);
      if (forceSeek || (!mediaEl.seeking && Math.abs(mediaEl.currentTime - freezeTarget) > 0.04)) {
        mediaEl.currentTime = freezeTarget;
      }
    }
    return;
  }
  if (!forward) {
    mediaEl.muted = true;
    if (!mediaEl.paused) mediaEl.pause();
    mediaEl.playbackRate = 1.0;
    const now = performance.now();
    const lastRevSeekTs = Number(mediaEl.dataset.lastRevSeekTs) || 0;
    if (forceSeek) {
      if (Math.abs(mediaEl.currentTime - clampedTarget) > 0.005) {
        mediaEl.currentTime = clampedTarget;
      }
      mediaEl.dataset.lastRevSeekTs = String(now);
    } else if (!mediaEl.seeking && now - lastRevSeekTs >= 33 && Math.abs(mediaEl.currentTime - clampedTarget) > 0.01) {
      mediaEl.currentTime = clampedTarget;
      mediaEl.dataset.lastRevSeekTs = String(now);
    }
    return;
  }

  const skipContiguousSeek = forceSeek && !mediaEl.paused && Math.abs(mediaEl.currentTime - clampedTarget) <= 0.06;
  const threshold = forceSeek ? 0.005 : (isPlaying ? 0.15 : 0.03);
  if (!skipContiguousSeek && (forceSeek || !mediaEl.seeking) && Math.abs(mediaEl.currentTime - clampedTarget) > threshold) {
    mediaEl.currentTime = clampedTarget;
  }
  mediaEl.playbackRate = clamp(spd, 0.0625, CLIP_SPEED_MAX);
  mediaEl.muted = ytpActive ? true : isMuted;
  if (isPlaying) {
    if (mediaEl.paused) mediaEl.play().catch(() => {});
  } else if (!mediaEl.paused) {
    mediaEl.pause();
  }
}

export function syncV2PreviewVideo(v2, isPlaying, forceSeek = false) {
  const v2Vid = el("v2-preview-video");
  if (!v2Vid) return;
  if (!v2 || isClipImage(v2)) {
    stopYtpAudioVoice("v2");
    v2Vid.dataset.lastClipId = "";
    v2Vid.dataset.lastPassIdx = "";
    if (!v2Vid.paused) v2Vid.pause();
    return;
  }
  const { targetSec, forward, spd } = computeV2TargetSec(v2);
  const clipId = String(v2.id ?? "");
  const passKey = "0";
  if (v2Vid.dataset.lastClipId !== clipId || v2Vid.dataset.lastPassIdx !== passKey) {
    forceSeek = true;
    v2Vid.dataset.lastClipId = clipId;
    v2Vid.dataset.lastPassIdx = passKey;
  }

  const meta = getInputMetaByPath(v2.path);
  const targetUrl = meta ? meta.url : `/${v2.path}`;
  const isYtpLooping = Boolean(v2.pingpong) || (Number(v2.repeat) || 1) > 1;
  preloadAudioBuffer(targetUrl);

  if (v2Vid.dataset.clipSrc !== targetUrl) {
    stopYtpAudioVoice("v2");
    v2Vid.dataset.clipSrc = targetUrl;
    state.pendingV2SeekOffset = targetSec;
    v2Vid.src = targetUrl;
    return;
  }

  if (v2Vid.readyState >= 1) {
    const isMuted = Boolean(v2.mute) || Boolean(state.mutedTracks.v2);
    syncMediaPlayback(v2Vid, targetSec, forward, spd, v2.volume, isMuted, isPlaying, forceSeek, {
      channel: "v2",
      url: targetUrl,
      clipId,
      passIdx: 0,
      earrape: Number(v2.earrape) || 0,
      isYtpLooping,
      crashDur: Number(v2.crash_dur) || 0,
      crashFragMs: Number(v2.crash_frag_ms) || 25,
      crashMode: v2.crash_mode || "both",
      inSec: Number(v2.in_sec) || 0,
    });
  }
}

export function syncV1PreviewVideo(hit, isPlaying, forceSeek = false) {
  const srcVid = el("source-video");
  if (!srcVid) return;
  if (!hit || isClipImage(hit.clip)) {
    stopYtpAudioVoice("v1");
    srcVid.dataset.lastClipId = "";
    srcVid.dataset.lastPassIdx = "";
    if (!srcVid.paused) srcVid.pause();
    srcVid.style.opacity = "0";
    return;
  }
  srcVid.style.opacity = "";
  const c = hit.clip;
  const { targetSec, forward, spd, passIdx } = computeV1TargetSec(hit);
  const clipId = String(c.id ?? "");
  const passKey = String(passIdx);
  if (srcVid.dataset.lastClipId !== clipId || srcVid.dataset.lastPassIdx !== passKey) {
    forceSeek = true;
    srcVid.dataset.lastClipId = clipId;
    srcVid.dataset.lastPassIdx = passKey;
  }

  const meta = getInputMetaByPath(c.path);
  const targetUrl = meta ? meta.url : `/${c.path}`;
  const isYtpLooping = Boolean(c.pingpong) || (Number(c.repeat) || 1) > 1;
  preloadAudioBuffer(targetUrl);

  if (srcVid.dataset.clipSrc !== targetUrl) {
    stopYtpAudioVoice("v1");
    srcVid.dataset.clipSrc = targetUrl;
    state.pendingSeekOffset = targetSec;
    srcVid.src = targetUrl;
    return;
  }

  if (srcVid.readyState >= 1) {
    const isMuted = Boolean(c.mute) || Boolean(state.mutedTracks.v1);
    syncMediaPlayback(srcVid, targetSec, forward, spd, c.volume, isMuted, isPlaying, forceSeek, {
      channel: "v1",
      url: targetUrl,
      clipId,
      passIdx,
      earrape: Number(c.earrape) || 0,
      isYtpLooping,
      crashDur: Number(c.crash_dur) || 0,
      crashFragMs: Number(c.crash_frag_ms) || 25,
      crashMode: c.crash_mode || "both",
      inSec: Number(c.in_sec) || 0,
    });
  }
}

export function syncAudioPreview(track, t, isPlaying = state.isPlaying, forceSeek = false) {
  const aud = getAudioPreviewEl(track);
  if (!aud) return;
  const clip = getAudioClipAtTime(track, t);
  if (!clip) {
    stopYtpAudioVoice(track);
    aud.dataset.lastClipId = "";
    aud.dataset.lastPassIdx = "";
    if (!aud.paused) aud.pause();
    return;
  }
  const { targetSec, forward, spd, passIdx } = computeAudioTargetSec(clip, t);
  const clipId = String(clip.id ?? "");
  const passKey = String(passIdx);
  if (aud.dataset.lastClipId !== clipId || aud.dataset.lastPassIdx !== passKey) {
    forceSeek = true;
    aud.dataset.lastClipId = clipId;
    aud.dataset.lastPassIdx = passKey;
  }

  const meta = getInputMetaByPath(clip.path);
  const targetUrl = meta ? meta.url : `/${clip.path}`;
  const isYtpLooping = Boolean(clip.pingpong) || (Number(clip.repeat) || 1) > 1;
  preloadAudioBuffer(targetUrl);

  if (aud.dataset.clipSrc !== targetUrl) {
    stopYtpAudioVoice(track);
    aud.dataset.clipSrc = targetUrl;
    state.pendingAudioSeekOffsets[track] = targetSec;
    aud.src = targetUrl;
    return;
  }

  if (aud.readyState >= 1) {
    const isMuted = Boolean(clip.mute) || Boolean(state.mutedTracks[track]);
    syncMediaPlayback(aud, targetSec, forward, spd, clip.volume, isMuted, isPlaying, forceSeek, {
      channel: track,
      url: targetUrl,
      clipId,
      passIdx,
      earrape: Number(clip.earrape) || 0,
      isYtpLooping,
      crashDur: Number(clip.crash_dur) || 0,
      crashFragMs: Number(clip.crash_frag_ms) || 25,
      crashMode: clip.crash_mode || "both",
      inSec: Number(clip.in_sec) || 0,
    });
  }
}

export function syncAllTracksToPlayhead(isPlaying, forceSeek = false) {
  syncV1PreviewVideo(getV1ClipAtTime(state.playheadSec), isPlaying, forceSeek);
  syncV2PreviewVideo(getV2ClipAtTime(state.playheadSec), isPlaying, forceSeek);
  for (const track of AUDIO_TRACKS) {
    syncAudioPreview(track, state.playheadSec, isPlaying, forceSeek);
  }
}

const MAX_PREVIEW_SIDE = 960;

export function getSequenceCanvasDimensions() {
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");
  let srcW = 0;
  let srcH = 0;

  let firstV1 = null;
  if (state.v1 && state.v1.length > 0) {
    firstV1 = state.v1.reduce((best, clip) =>
      v1ClipStart(clip) < v1ClipStart(best) ? clip : best
    );
  }
  if (firstV1) {
    const firstV1Url = toMediaUrl(firstV1.path);
    const meta = getInputMetaByPath(firstV1.path);
    if (meta && Number(meta.width) > 0 && Number(meta.height) > 0) {
      srcW = Number(meta.width);
      srcH = Number(meta.height);
    } else if (isClipImage(firstV1)) {
      const img = getImageForUrl(firstV1Url);
      if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
        srcW = img.naturalWidth;
        srcH = img.naturalHeight;
      }
    } else if (
      srcVid &&
      srcVid.dataset.clipSrc === firstV1Url &&
      srcVid.videoWidth > 0 &&
      srcVid.videoHeight > 0
    ) {
      srcW = srcVid.videoWidth;
      srcH = srcVid.videoHeight;
    }
    const isCroppingFirstV1 = Boolean(
      state.cropMode && state.cropMode.track === "v1" && state.cropMode.id === firstV1.id
    );
    if (srcW > 0 && srcH > 0 && !isCroppingFirstV1) {
      const cropNorm = normalizeClipCrop(firstV1);
      if (hasCrop(cropNorm)) {
        srcW = Math.max(1, srcW * (1 - cropNorm.crop_l - cropNorm.crop_r));
        srcH = Math.max(1, srcH * (1 - cropNorm.crop_t - cropNorm.crop_b));
      }
    }
  }

  if (srcW <= 0 || srcH <= 0) {
    const firstV2 = state.v2?.[0];
    if (firstV2) {
      const firstV2Url = toMediaUrl(firstV2.path);
      const meta = getInputMetaByPath(firstV2.path);
      if (meta && Number(meta.width) > 0 && Number(meta.height) > 0) {
        srcW = Number(meta.width);
        srcH = Number(meta.height);
      } else if (isClipImage(firstV2)) {
        const img = getImageForUrl(firstV2Url);
        if (img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
          srcW = img.naturalWidth;
          srcH = img.naturalHeight;
        }
      } else if (
        v2Vid &&
        v2Vid.dataset.clipSrc === firstV2Url &&
        v2Vid.videoWidth > 0 &&
        v2Vid.videoHeight > 0
      ) {
        srcW = v2Vid.videoWidth;
        srcH = v2Vid.videoHeight;
      }
    }
  }

  if (srcW <= 0 || srcH <= 0) {
    return { width: 640, height: 360 };
  }

  const longest = Math.max(srcW, srcH);
  const scale = longest > MAX_PREVIEW_SIDE ? MAX_PREVIEW_SIDE / longest : 1;
  const toEven = (val) => Math.max(64, Math.round(val / 2) * 2);
  return {
    width: toEven(srcW * scale),
    height: toEven(srcH * scale),
  };
}

function syncAbOverlayBounds() {
  const overlay = el("ab-compare-overlay");
  const canvas = el("sequence-canvas");
  if (!overlay || !canvas || overlay.classList.contains("hidden")) return;
  const w = canvas.offsetWidth;
  const h = canvas.offsetHeight;
  if (w <= 0 || h <= 0) return;
  overlay.style.left = `${canvas.offsetLeft}px`;
  overlay.style.top = `${canvas.offsetTop}px`;
  overlay.style.width = `${w}px`;
  overlay.style.height = `${h}px`;
  overlay.style.right = "auto";
  overlay.style.bottom = "auto";
}

export function renderPreviewFrame() {
  preloadTimelineImages();
  const canvas = el("sequence-canvas");
  if (!canvas) return;

  const { width: targetW, height: targetH } = getSequenceCanvasDimensions();
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
    if (state.syncAB) syncAbOverlayBounds();
  }

  if (!ensureRenderers(canvas)) return;

  const W = canvas.width;
  const H = canvas.height;
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");

  lastCropTargetRect = null;
  const v1Hit = getV1ClipAtTime(state.playheadSec);
  const v2 = getV2ClipAtTime(state.playheadSec);
  const nextV1ClipId = v1Hit?.clip?.id ?? null;
  const nextV2ClipId = v2?.id ?? null;
  const v1ClipChanged = nextV1ClipId !== lastV1ClipId;
  const v2ClipChanged = nextV2ClipId !== lastV2ClipId;

  if (v1ClipChanged) {
    lastV1Dims = { w: 0, h: 0 };
    if (hasLastV1Frame && lastV1Ctx && lastV1Canvas) {
      lastV1Ctx.clearRect(0, 0, lastV1Canvas.width, lastV1Canvas.height);
    }
    hasLastV1Frame = false;
  }
  if (v2ClipChanged) {
    lastV2Dims = { w: 0, h: 0 };
    if (hasLastV2Frame && lastV2Ctx && lastV2Canvas) {
      lastV2Ctx.clearRect(0, 0, lastV2Canvas.width, lastV2Canvas.height);
    }
    hasLastV2Frame = false;
  }
  lastV1ClipId = nextV1ClipId;
  lastV2ClipId = nextV2ClipId;

  const isCroppingV1 = Boolean(
    state.cropMode && state.cropMode.track === "v1" && v1Hit && state.cropMode.id === v1Hit.clip.id
  );
  const isCroppingV2 = Boolean(
    state.cropMode && state.cropMode.track === "v2" && v2 && state.cropMode.id === v2.id
  );
  canvas.classList.toggle("can-drag", Boolean(v2) && !state.cropMode);

  let hooksToApply = {};
  if (state.liveFx && !state.mutedTracks.fx) {
    const activeHooks = getEffectiveHooksAtTime(state.playheadSec);
    if (hasActiveVisualHooks(activeHooks)) {
      hooksToApply = activeHooks;
    }
  }
  const seedIn = el("seed-input");
  const seed = seedIn ? Number(seedIn.value) || 42 : 42;

  const v1IsImage = isClipImage(v1Hit?.clip);
  const v1Img = v1IsImage ? getImageForUrl(toMediaUrl(v1Hit.clip.path)) : null;
  const v1Source = v1IsImage ? v1Img : srcVid;
  const v1Ready = v1IsImage
    ? Boolean(v1Img && v1Img.complete && v1Img.naturalWidth > 0)
    : Boolean(srcVid && srcVid.readyState >= 2 && !srcVid.seeking);
  const v1W = v1IsImage ? (v1Img?.naturalWidth || W) : (srcVid?.videoWidth || W);
  const v1H = v1IsImage ? (v1Img?.naturalHeight || H) : (srcVid?.videoHeight || H);

  const v2IsImage = isClipImage(v2);
  const v2Img = v2IsImage ? getImageForUrl(toMediaUrl(v2.path)) : null;
  const v2Source = v2IsImage ? v2Img : v2Vid;
  const v2Ready = v2IsImage
    ? Boolean(v2Img && v2Img.complete && v2Img.naturalWidth > 0)
    : Boolean(v2Vid && v2Vid.readyState >= 2 && !v2Vid.seeking);
  const v2W = v2IsImage ? (v2Img?.naturalWidth || W) : (v2Vid?.videoWidth || W);
  const v2H = v2IsImage ? (v2Img?.naturalHeight || H) : (v2Vid?.videoHeight || H);

  if (fxRenderer.isWebGL) {
    let v1Layer = null;
    if (!v1Hit) {
      lastV1Dims = { w: 0, h: 0 };
    } else {
      if (v1Ready) {
        lastV1Dims = { w: v1W, h: v1H };
      }
      if (v1Ready || (lastV1Dims.w > 0 && lastV1Dims.h > 0)) {
        const vw = lastV1Dims.w || W;
        const vh = lastV1Dims.h || H;
        const v1CropNorm = normalizeClipCrop(v1Hit.clip);
        const applyV1Crop = !isCroppingV1 && hasCrop(v1CropNorm);
        const effW = applyV1Crop ? Math.max(1, vw * (1 - v1CropNorm.crop_l - v1CropNorm.crop_r)) : vw;
        const effH = applyV1Crop ? Math.max(1, vh * (1 - v1CropNorm.crop_t - v1CropNorm.crop_b)) : vh;
        const scale = Math.min(W / effW, H / effH);
        const dw = effW * scale;
        const dh = effH * scale;
        const dx = (W - dw) / 2;
        const dy = (H - dh) / 2;
        if (isCroppingV1) {
          lastCropTargetRect = { dx, dy, dw, dh, canvasW: W, canvasH: H, srcW: vw, srcH: vh, track: "v1", clip: v1Hit.clip };
        }
        v1Layer = {
          source: v1Ready ? v1Source : null,
          holdLast: !v1ClipChanged,
          rect: { dx, dy, dw, dh },
          flipH: Boolean(v1Hit.clip.flip_h),
          flipV: Boolean(v1Hit.clip.flip_v),
          crop: applyV1Crop
            ? { l: v1CropNorm.crop_l, r: v1CropNorm.crop_r, t: v1CropNorm.crop_t, b: v1CropNorm.crop_b }
            : null,
        };
      }
    }

    let v2Layer = null;
    let v2Rect = null;
    if (!v2) {
      lastV2Dims = { w: 0, h: 0 };
    } else {
      const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
      const v2Tr = interpolateV2Transform(v2, localT);
      const v2Render = { ...v2, x: v2Tr.x, y: v2Tr.y, opacity: v2Tr.opacity };
      if (v2Ready) {
        lastV2Dims = { w: v2W, h: v2H };
      }
      if (v2Ready || (lastV2Dims.w > 0 && lastV2Dims.h > 0)) {
        const v2CropNorm = normalizeClipCrop(v2);
        const applyV2Crop = !isCroppingV2 && hasCrop(v2CropNorm);
        const effW = applyV2Crop ? Math.max(1, lastV2Dims.w * (1 - v2CropNorm.crop_l - v2CropNorm.crop_r)) : lastV2Dims.w;
        const effH = applyV2Crop ? Math.max(1, lastV2Dims.h * (1 - v2CropNorm.crop_t - v2CropNorm.crop_b)) : lastV2Dims.h;
        const dims = { videoWidth: effW, videoHeight: effH };
        v2Rect = getV2DrawRect(v2Render, dims, W, H);
        if (isCroppingV2) {
          lastCropTargetRect = {
            dx: v2Rect.dx,
            dy: v2Rect.dy,
            dw: v2Rect.dw,
            dh: v2Rect.dh,
            canvasW: W,
            canvasH: H,
            srcW: lastV2Dims.w,
            srcH: lastV2Dims.h,
            track: "v2",
            clip: v2,
          };
        }
        v2Layer = {
          source: v2Ready ? v2Source : null,
          holdLast: !v2ClipChanged,
          rect: v2Rect,
          flipH: Boolean(v2.flip_h),
          flipV: Boolean(v2.flip_v),
          crop: applyV2Crop
            ? { l: v2CropNorm.crop_l, r: v2CropNorm.crop_r, t: v2CropNorm.crop_t, b: v2CropNorm.crop_b }
            : null,
          rotation: Number(v2.rotation) || 0,
          opacity: clamp(Number(v2Render.opacity ?? 1), 0, 1),
          blend: v2.blend || "normal",
        };
      }
    }

    const selectionBox =
      !state.cropMode && v2Rect && state.selection.type === "v2" && state.selection.id === v2.id
        ? v2Rect
        : null;

    fxRenderer.renderCompositeFrame(
      {
        v1: v1Layer,
        v2: v2Layer,
        selectionBox,
        snapGuides: selectionBox ? state.canvasSnapGuide : null,
      },
      W,
      H,
      hooksToApply,
      state.playheadSec,
      { seed }
    );
    if (state.cropMode) emit("crop:layout");
    return;
  }

  const ctx = compositeCtx;

  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, W, H);

  if (!v1Hit) {
    lastV1Dims = { w: 0, h: 0 };
    if (hasLastV1Frame && lastV1Ctx) {
      lastV1Ctx.clearRect(0, 0, W, H);
      hasLastV1Frame = false;
    }
  } else if (v1Ready && v1Source) {
    const vw = v1W;
    const vh = v1H;
    lastV1Dims = { w: vw, h: vh };
    const v1CropNorm = normalizeClipCrop(v1Hit.clip);
    const applyV1Crop = !isCroppingV1 && hasCrop(v1CropNorm);
    const effW = applyV1Crop ? Math.max(1, vw * (1 - v1CropNorm.crop_l - v1CropNorm.crop_r)) : vw;
    const effH = applyV1Crop ? Math.max(1, vh * (1 - v1CropNorm.crop_t - v1CropNorm.crop_b)) : vh;
    const scale = Math.min(W / effW, H / effH);
    const dw = effW * scale;
    const dh = effH * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;

    if (isCroppingV1) {
      lastCropTargetRect = { dx, dy, dw, dh, canvasW: W, canvasH: H, srcW: vw, srcH: vh, track: "v1", clip: v1Hit.clip };
    }

    if (lastV1Ctx) {
      if (lastV1Canvas.width !== vw || lastV1Canvas.height !== vh) {
        lastV1Canvas.width = vw;
        lastV1Canvas.height = vh;
      }
      lastV1Ctx.clearRect(0, 0, vw, vh);
      lastV1Ctx.drawImage(v1Source, 0, 0, vw, vh);
      hasLastV1Frame = true;
    }

    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.scale(v1Hit.clip.flip_h ? -1 : 1, v1Hit.clip.flip_v ? -1 : 1);
    drawImageCropped2D(ctx, v1Source, vw, vh, v1CropNorm, applyV1Crop, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  } else if (hasLastV1Frame && lastV1Canvas) {
    const vw = lastV1Canvas.width;
    const vh = lastV1Canvas.height;
    const v1CropNorm = normalizeClipCrop(v1Hit.clip);
    const applyV1Crop = !isCroppingV1 && hasCrop(v1CropNorm);
    const effW = applyV1Crop ? Math.max(1, vw * (1 - v1CropNorm.crop_l - v1CropNorm.crop_r)) : vw;
    const effH = applyV1Crop ? Math.max(1, vh * (1 - v1CropNorm.crop_t - v1CropNorm.crop_b)) : vh;
    const scale = Math.min(W / effW, H / effH);
    const dw = effW * scale;
    const dh = effH * scale;
    const dx = (W - dw) / 2;
    const dy = (H - dh) / 2;

    if (isCroppingV1) {
      lastCropTargetRect = { dx, dy, dw, dh, canvasW: W, canvasH: H, srcW: vw, srcH: vh, track: "v1", clip: v1Hit.clip };
    }

    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.scale(v1Hit.clip.flip_h ? -1 : 1, v1Hit.clip.flip_v ? -1 : 1);
    drawImageCropped2D(ctx, lastV1Canvas, vw, vh, v1CropNorm, applyV1Crop, -dw / 2, -dh / 2, dw, dh);
    ctx.restore();
  }

  let v2Rect = null;
  if (!v2) {
    lastV2Dims = { w: 0, h: 0 };
    if (hasLastV2Frame && lastV2Ctx) {
      lastV2Ctx.clearRect(0, 0, lastV2Canvas.width, lastV2Canvas.height);
      hasLastV2Frame = false;
    }
  } else {
    const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
    const v2Tr = interpolateV2Transform(v2, localT);
    const v2Render = { ...v2, x: v2Tr.x, y: v2Tr.y, opacity: v2Tr.opacity };
    const v2CropNorm = normalizeClipCrop(v2);
    const applyV2Crop = !isCroppingV2 && hasCrop(v2CropNorm);

    if (v2Ready && v2Source) {
      const vw = v2W;
      const vh = v2H;
      lastV2Dims = { w: vw, h: vh };
      if (lastV2Canvas && lastV2Ctx) {
        if (lastV2Canvas.width !== vw || lastV2Canvas.height !== vh) {
          lastV2Canvas.width = vw;
          lastV2Canvas.height = vh;
        }
        lastV2Ctx.clearRect(0, 0, vw, vh);
        lastV2Ctx.drawImage(v2Source, 0, 0, vw, vh);
        hasLastV2Frame = true;
      }

      const effW = applyV2Crop ? Math.max(1, vw * (1 - v2CropNorm.crop_l - v2CropNorm.crop_r)) : vw;
      const effH = applyV2Crop ? Math.max(1, vh * (1 - v2CropNorm.crop_t - v2CropNorm.crop_b)) : vh;
      v2Rect = getV2DrawRect(v2Render, { videoWidth: effW, videoHeight: effH }, W, H);
      const { dx, dy, dw, dh } = v2Rect;

      if (isCroppingV2) {
        lastCropTargetRect = { dx, dy, dw, dh, canvasW: W, canvasH: H, srcW: vw, srcH: vh, track: "v2", clip: v2 };
      }

      ctx.save();
      ctx.globalAlpha = clamp(Number(v2Render.opacity ?? 1), 0, 1);
      ctx.globalCompositeOperation = BLEND_TO_COMPOSITE[v2.blend] || "source-over";
      ctx.translate(dx + dw / 2, dy + dh / 2);
      ctx.scale(v2.flip_h ? -1 : 1, v2.flip_v ? -1 : 1);
      drawImageCropped2D(ctx, v2Source, vw, vh, v2CropNorm, applyV2Crop, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    } else if (hasLastV2Frame && lastV2Canvas) {
      const vw = lastV2Canvas.width;
      const vh = lastV2Canvas.height;
      const effW = applyV2Crop ? Math.max(1, vw * (1 - v2CropNorm.crop_l - v2CropNorm.crop_r)) : vw;
      const effH = applyV2Crop ? Math.max(1, vh * (1 - v2CropNorm.crop_t - v2CropNorm.crop_b)) : vh;
      v2Rect = getV2DrawRect(v2Render, { videoWidth: effW, videoHeight: effH }, W, H);
      const { dx, dy, dw, dh } = v2Rect;

      if (isCroppingV2) {
        lastCropTargetRect = { dx, dy, dw, dh, canvasW: W, canvasH: H, srcW: vw, srcH: vh, track: "v2", clip: v2 };
      }

      ctx.save();
      ctx.globalAlpha = clamp(Number(v2Render.opacity ?? 1), 0, 1);
      ctx.globalCompositeOperation = BLEND_TO_COMPOSITE[v2.blend] || "source-over";
      ctx.translate(dx + dw / 2, dy + dh / 2);
      ctx.scale(v2.flip_h ? -1 : 1, v2.flip_v ? -1 : 1);
      drawImageCropped2D(ctx, lastV2Canvas, vw, vh, v2CropNorm, applyV2Crop, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }
  }

  if (!state.cropMode && v2Rect && state.selection.type === "v2" && state.selection.id === v2.id) {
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

  fxRenderer.renderFrame(compositeCanvas, W, H, hooksToApply, state.playheadSec, { seed });
  if (state.cropMode) emit("crop:layout");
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
    let wrapped = false;
    if (nextT >= dur) {
      if (state.loop) {
        nextT = nextT % dur;
        wrapped = true;
      } else {
        state.playheadSec = dur;
        updatePlayheadUI();
        pauseSequence();
        return;
      }
    }
    state.playheadSec = nextT;
    updatePlayheadUI();
    syncAllTracksToPlayhead(true, wrapped);
    syncAbOutputVideo(true, wrapped);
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
  stopAllYtpAudioVoices();
}

function preloadTimelineAudio() {
  const preloadClip = (c) => {
    if (!c || !c.path) return;
    const meta = getInputMetaByPath(c.path);
    preloadAudioBuffer(meta ? meta.url : `/${c.path}`);
  };
  for (const c of state.v1) preloadClip(c);
  for (const c of state.v2) preloadClip(c);
  for (const track of AUDIO_TRACKS) {
    for (const c of getAudioTrackArray(track)) preloadClip(c);
  }
}

export function startSequencePlay() {
  const dur = totalDuration();
  if (dur <= 0) return;
  resumeSharedAudioContext();
  preloadTimelineAudio();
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
    syncAbOutputVideo(true, true);
  }
  syncAllTracksToPlayhead(true);
  renderPreviewFrame();
  startPreviewLoop();
}

export function pauseSequence() {
  state.isPlaying = false;
  state.lastTickTs = null;
  stopPreviewLoop();
  stopAllYtpAudioVoices();
  const srcVid = el("source-video");
  const v2Vid = el("v2-preview-video");
  if (srcVid && !srcVid.paused) srcVid.pause();
  if (v2Vid && !v2Vid.paused) v2Vid.pause();
  for (const track of AUDIO_TRACKS) {
    const aud = getAudioPreviewEl(track);
    if (aud && !aud.paused) aud.pause();
  }
  if (state.syncAB) {
    syncAbOutputVideo(false, false);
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
  emit("v2:syncToPlayhead");
  emit("render:ytpDock");
}

export function seekSequenceTo(t, autoPlay = false) {
  const prevT = state.playheadSec;
  const nextT = clamp(t, 0, getTimelineDuration());
  state.playheadSec = nextT;
  updatePlayheadUI();
  syncAllTracksToPlayhead(state.isPlaying || autoPlay, true);

  if (state.syncAB) {
    syncAbOutputVideo(state.isPlaying || autoPlay, true);
  }
  if (!state.isPlaying || Math.abs(nextT - prevT) > 0.1) {
    fxRenderer?.resetTemporal();
  }
  renderPreviewFrame();
  if (autoPlay && !state.isPlaying) {
    startSequencePlay();
  }
}

export function syncSourcePreviewToPlayhead(autoPlay = false) {
  seekSequenceTo(state.playheadSec, autoPlay);
}

let abSplitPct = 50;

function setAbSplitPct(pct) {
  abSplitPct = clamp(pct, 0, 100);
  const clip = el("ab-output-clip");
  if (clip) clip.style.clipPath = `inset(0 0 0 ${abSplitPct.toFixed(2)}%)`;
  const divider = el("ab-divider");
  if (divider) {
    divider.style.left = `${abSplitPct.toFixed(2)}%`;
    divider.setAttribute("aria-valuenow", String(Math.round(abSplitPct)));
  }
}

function syncAbOutputVideo(isPlaying, forceSeek = false) {
  if (!state.syncAB) return;
  const outVid = el("output-video");
  const abVid = el("ab-output-video");
  if (!abVid || !outVid || !outVid.src) return;
  if (abVid.src !== outVid.src) {
    abVid.src = outVid.src;
  }
  const maxDur = isFinite(abVid.duration) && abVid.duration > 0 ? abVid.duration : state.playheadSec;
  const targetT = clamp(state.playheadSec, 0, maxDur);
  if (forceSeek || Math.abs((abVid.currentTime || 0) - targetT) > 0.12) {
    if (isFinite(targetT)) abVid.currentTime = targetT;
  }
  if (isPlaying && abVid.paused) {
    abVid.play().catch(() => {});
  } else if (!isPlaying && !abVid.paused) {
    abVid.pause();
  }
}

export function toggleSyncAB() {
  const outVid = el("output-video");
  if (!state.syncAB && (!outVid || !outVid.src)) {
    showToast("Render output first to use Sync A/B", "err");
    return;
  }
  state.syncAB = !state.syncAB;
  const btn = el("transport-sync-btn");
  if (btn) {
    btn.classList.toggle("active", state.syncAB);
    btn.setAttribute("aria-pressed", String(state.syncAB));
  }
  const overlay = el("ab-compare-overlay");
  if (overlay) overlay.classList.toggle("hidden", !state.syncAB);
  if (state.syncAB) {
    syncAbOverlayBounds();
    setAbSplitPct(abSplitPct);
    syncAbOutputVideo(state.isPlaying, true);
    showToast("Sync A/B enabled");
  } else {
    const abVid = el("ab-output-video");
    if (abVid && !abVid.paused) abVid.pause();
    showToast("Sync A/B disabled");
  }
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
    if (e.button !== 0 || state.cropMode) return;
    const v2 = getV2ClipAtTime(state.playheadSec);
    if (!v2) return;
    if (state.selection.type !== "v2" || state.selection.id !== v2.id) {
      emit("clip:select", { type: "v2", id: v2.id });
      emit("render:timeline");
      emit("render:inspector");
    }
    const rect = canvas.getBoundingClientRect();
    const pt = clientToCanvas(e.clientX, e.clientY, rect);
    const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
    const curTr = interpolateV2Transform(v2, localT);
    const v2Source = isClipImage(v2) ? getImageForUrl(toMediaUrl(v2.path)) : v2Vid;
    const cachedV2 = lastV2ClipId === v2.id && lastV2Dims.w > 0 && lastV2Dims.h > 0 ? lastV2Dims : null;
    const rawW = (v2Source && (v2Source.videoWidth || v2Source.naturalWidth)) || cachedV2?.w || 640;
    const rawH = (v2Source && (v2Source.videoHeight || v2Source.naturalHeight)) || cachedV2?.h || 360;
    const v2CropNorm = normalizeClipCrop(v2);
    const effW = hasCrop(v2CropNorm) ? Math.max(1, rawW * (1 - v2CropNorm.crop_l - v2CropNorm.crop_r)) : rawW;
    const effH = hasCrop(v2CropNorm) ? Math.max(1, rawH * (1 - v2CropNorm.crop_t - v2CropNorm.crop_b)) : rawH;
    const { dw, dh } = getV2DrawRect(
      { ...v2, x: curTr.x, y: curTr.y },
      { videoWidth: effW, videoHeight: effH },
      canvas.width,
      canvas.height
    );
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
    const rawX = Math.abs(spanX) > 2 ? drag.origX + dxCanvas / spanX : drag.origX;
    const rawY = Math.abs(spanY) > 2 ? drag.origY + dyCanvas / spanY : drag.origY;
    const nx = snapCoord(rawX);
    const ny = snapCoord(rawY);
    v2.x = nx;
    v2.y = ny;
    if (Array.isArray(v2.keyframes) && v2.keyframes.length >= 1) {
      emit("v2:upsertKeyframe", { clip: v2, patch: { x: nx, y: ny } });
      emit("render:v2Track");
      emit("v2:updateKeyframeControls", v2);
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
        state.pendingSeekOffset = null;
        const hit = getV1ClipAtTime(state.playheadSec);
        if (hit) {
          syncV1PreviewVideo(hit, state.isPlaying, true);
          return;
        }
      }
      if (state.isPlaying) {
        const hit = getV1ClipAtTime(state.playheadSec);
        if (hit) {
          syncV1PreviewVideo(hit, true, false);
        }
      }
    });
    srcVid.addEventListener("loadeddata", renderPreviewFrame);
    srcVid.addEventListener("seeked", renderPreviewFrame);
  }

  if (v2Vid) {
    v2Vid.addEventListener("loadedmetadata", () => {
      if (state.pendingV2SeekOffset !== null) {
        state.pendingV2SeekOffset = null;
        const v2 = getV2ClipAtTime(state.playheadSec);
        if (v2) {
          syncV2PreviewVideo(v2, state.isPlaying, true);
          return;
        }
      }
      if (state.isPlaying) {
        const v2 = getV2ClipAtTime(state.playheadSec);
        if (v2) {
          syncV2PreviewVideo(v2, true, false);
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
        state.pendingAudioSeekOffsets[track] = null;
        const clip = getAudioClipAtTime(track, state.playheadSec);
        if (clip) {
          syncAudioPreview(track, state.playheadSec, state.isPlaying, true);
          return;
        }
      }
      if (state.isPlaying) {
        const clip = getAudioClipAtTime(track, state.playheadSec);
        if (clip) {
          syncAudioPreview(track, state.playheadSec, true, false);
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
  const abOverlay = el("ab-compare-overlay");
  const abDivider = el("ab-divider");
  const seqCanvas = el("sequence-canvas");
  if (seqCanvas && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => syncAbOverlayBounds());
    ro.observe(seqCanvas);
  }
  window.addEventListener("resize", syncAbOverlayBounds);
  if (abOverlay && abDivider) {
    let abDragging = false;
    const updateFromClientX = (clientX) => {
      const rect = abOverlay.getBoundingClientRect();
      if (rect.width <= 0) return;
      setAbSplitPct(((clientX - rect.left) / rect.width) * 100);
    };
    abDivider.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      abDragging = true;
      abDivider.setPointerCapture?.(e.pointerId);
      updateFromClientX(e.clientX);
    });
    abDivider.addEventListener("pointermove", (e) => {
      if (!abDragging) return;
      updateFromClientX(e.clientX);
    });
    const endAbDrag = (e) => {
      if (!abDragging) return;
      abDragging = false;
      abDivider.releasePointerCapture?.(e.pointerId);
    };
    abDivider.addEventListener("pointerup", endAbDrag);
    abDivider.addEventListener("pointercancel", endAbDrag);
    abDivider.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 2;
        setAbSplitPct(abSplitPct + (e.key === "ArrowRight" ? step : -step));
      }
    });
  }
  el("transport-loop-btn")?.addEventListener("click", toggleLoop);
  emit("livefx:set", { enabled: state.liveFx, persist: false });
  el("transport-live-fx-btn")?.addEventListener("click", () => {
    emit("livefx:set", { enabled: !state.liveFx });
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
      if (files && files.length > 0) await uploadFiles(files, "v1");
    });
  }
}
