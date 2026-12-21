/**
 * Interactive on-canvas source-space crop overlay for V1 and V2 clips.
 */

import { el, clamp } from "./dom.js";
import { on, emit } from "./bus.js";
import {
  state,
  MAX_CROP_SUM,
  normalizeClipCrop,
  hasCrop,
  resetClipCrop,
  v1ClipStart,
  v1EffDur,
  v2EffDur,
  pushHistory,
  scheduleAutosave,
} from "./state.js";
import { getCropTargetRect, renderPreviewFrame, seekSequenceTo } from "./playback.js";
import { getInputMetaByPath } from "./projects.js";

const MIN_CROP_SIZE = Math.max(0.01, 1 - MAX_CROP_SUM);

const ASPECT_RATIOS = {
  "16:9": 16 / 9,
  "9:16": 9 / 16,
  "4:3": 4 / 3,
  "1:1": 1,
};

const VALID_HANDLES = new Set(["nw", "n", "ne", "e", "se", "s", "sw", "w", "move"]);

let initialized = false;
let activeDrag = null;
let resizeObserver = null;

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function getActiveCropClip() {
  const mode = state.cropMode;
  if (!mode) return null;
  if (mode.track === "v1") {
    return state.v1.find((c) => c.id === mode.id) || null;
  }
  if (mode.track === "v2") {
    return state.v2.find((c) => c.id === mode.id) || null;
  }
  return null;
}

function clipToVisualMargins(clip) {
  const c = normalizeClipCrop(clip);
  const flipH = Boolean(clip?.flip_h);
  const flipV = Boolean(clip?.flip_v);
  return {
    l: flipH ? c.crop_r : c.crop_l,
    r: flipH ? c.crop_l : c.crop_r,
    t: flipV ? c.crop_b : c.crop_t,
    b: flipV ? c.crop_t : c.crop_b,
  };
}

function writeVisualMarginsToClip(clip, vis) {
  const flipH = Boolean(clip?.flip_h);
  const flipV = Boolean(clip?.flip_v);
  const norm = normalizeClipCrop({
    crop_l: flipH ? vis.r : vis.l,
    crop_r: flipH ? vis.l : vis.r,
    crop_t: flipV ? vis.b : vis.t,
    crop_b: flipV ? vis.t : vis.b,
  });
  clip.crop_l = norm.crop_l;
  clip.crop_r = norm.crop_r;
  clip.crop_t = norm.crop_t;
  clip.crop_b = norm.crop_b;
}

function getCanvasDisplayRect(canvas) {
  const rect = canvas.getBoundingClientRect();
  const canvasAR = canvas.width / Math.max(1, canvas.height);
  const rectAR = rect.width / Math.max(1, rect.height);
  let width = rect.width;
  let height = rect.height;
  let offX = 0;
  let offY = 0;
  if (rectAR > canvasAR) {
    width = rect.height * canvasAR;
    offX = (rect.width - width) / 2;
  } else {
    height = rect.width / canvasAR;
    offY = (rect.height - height) / 2;
  }
  return {
    left: rect.left + offX,
    top: rect.top + offY,
    width,
    height,
  };
}

function getClipWindow(track, clip) {
  if (track === "v1") {
    const start = v1ClipStart(clip);
    return { start, end: start + v1EffDur(clip) };
  }
  const start = Math.max(0, Number(clip.timeline_start) || 0);
  return { start, end: start + v2EffDur(clip) };
}

function getNormAspectRatio(preset, srcW, srcH) {
  const targetRatio = ASPECT_RATIOS[preset];
  if (!targetRatio) return null;
  const w = Number(srcW) > 0 ? Number(srcW) : 16;
  const h = Number(srcH) > 0 ? Number(srcH) : 9;
  return targetRatio * (h / w);
}

function computeNextVisualMargins(handle, orig, dx, dy, normRatio) {
  let l = orig.l;
  let r = orig.r;
  let t = orig.t;
  let b = orig.b;

  if (handle === "move") {
    const w = clamp(1 - orig.l - orig.r, MIN_CROP_SIZE, 1);
    const h = clamp(1 - orig.t - orig.b, MIN_CROP_SIZE, 1);
    l = clamp(orig.l + dx, 0, 1 - w);
    t = clamp(orig.t + dy, 0, 1 - h);
    return { l: round4(l), r: round4(1 - l - w), t: round4(t), b: round4(1 - t - h) };
  }

  const hasW = handle.includes("w");
  const hasE = handle.includes("e");
  const hasN = handle.includes("n");
  const hasS = handle.includes("s");

  if (!normRatio) {
    if (hasW) l = clamp(orig.l + dx, 0, 1 - orig.r - MIN_CROP_SIZE);
    if (hasE) r = clamp(orig.r - dx, 0, 1 - orig.l - MIN_CROP_SIZE);
    if (hasN) t = clamp(orig.t + dy, 0, 1 - orig.b - MIN_CROP_SIZE);
    if (hasS) b = clamp(orig.b - dy, 0, 1 - orig.t - MIN_CROP_SIZE);
    return { l: round4(l), r: round4(r), t: round4(t), b: round4(b) };
  }

  const origW = 1 - orig.l - orig.r;
  const origH = 1 - orig.t - orig.b;
  const origRight = 1 - orig.r;
  const origBottom = 1 - orig.b;
  const cx = (orig.l + origRight) / 2;
  const cy = (orig.t + origBottom) / 2;

  if ((hasW || hasE) && (hasN || hasS)) {
    const ax = hasE ? orig.l : origRight;
    const ay = hasS ? orig.t : origBottom;
    const maxW = hasE ? 1 - ax : ax;
    const maxH = hasS ? 1 - ay : ay;
    const capW = Math.min(maxW, maxH * normRatio);
    const minW = Math.max(MIN_CROP_SIZE, MIN_CROP_SIZE * normRatio);

    const rawW = hasE ? origW + dx : origW - dx;
    const rawH = hasS ? origH + dy : origH - dy;
    const useWidth = Math.abs(rawW - origW) >= Math.abs(rawH * normRatio - origW);
    let w = useWidth ? rawW : rawH * normRatio;
    if (capW >= minW) {
      w = clamp(w, minW, capW);
    } else {
      w = capW;
    }
    const h = w / normRatio;

    l = hasE ? ax : ax - w;
    r = 1 - (l + w);
    t = hasS ? ay : ay - h;
    b = 1 - (t + h);
  } else if (hasW || hasE) {
    const ax = hasE ? orig.l : origRight;
    const maxW = hasE ? 1 - ax : ax;
    const capW = Math.min(maxW, normRatio);
    const minW = Math.max(MIN_CROP_SIZE, MIN_CROP_SIZE * normRatio);
    let w = hasE ? origW + dx : origW - dx;
    if (capW >= minW) {
      w = clamp(w, minW, capW);
    } else {
      w = capW;
    }
    const h = w / normRatio;
    l = hasE ? ax : ax - w;
    r = 1 - (l + w);
    let nt = cy - h / 2;
    if (nt < 0) nt = 0;
    if (nt + h > 1) nt = 1 - h;
    t = nt;
    b = 1 - (t + h);
  } else {
    const ay = hasS ? orig.t : origBottom;
    const maxH = hasS ? 1 - ay : ay;
    const capH = Math.min(maxH, 1 / normRatio);
    const minH = Math.max(MIN_CROP_SIZE, MIN_CROP_SIZE / normRatio);
    let h = hasS ? origH + dy : origH - dy;
    if (capH >= minH) {
      h = clamp(h, minH, capH);
    } else {
      h = capH;
    }
    const w = h * normRatio;
    t = hasS ? ay : ay - h;
    b = 1 - (t + h);
    let nl = cx - w / 2;
    if (nl < 0) nl = 0;
    if (nl + w > 1) nl = 1 - w;
    l = nl;
    r = 1 - (l + w);
  }

  return {
    l: round4(clamp(l, 0, MAX_CROP_SUM)),
    r: round4(clamp(r, 0, MAX_CROP_SUM)),
    t: round4(clamp(t, 0, MAX_CROP_SUM)),
    b: round4(clamp(b, 0, MAX_CROP_SUM)),
  };
}

function syncToolbarState(clip) {
  const toolbar = el("crop-toolbar");
  if (!toolbar) return;
  const active = Boolean(state.cropMode && clip);
  toolbar.classList.toggle("hidden", !active);
  if (!active) return;

  const currentAspect = state.cropMode.aspect || "free";
  const pills = toolbar.querySelectorAll("[data-crop-aspect]");
  for (const btn of pills) {
    const isActive = btn.dataset.cropAspect === currentAspect;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  }

  const resetBtn = el("crop-reset-btn");
  if (resetBtn) {
    resetBtn.disabled = !hasCrop(clip);
  }
}

export function syncCropOverlay() {
  const overlay = el("crop-overlay");
  const toolbar = el("crop-toolbar");
  const box = el("crop-box");
  const badge = el("crop-dims-badge");
  const canvas = el("sequence-canvas");
  const wrap = canvas?.closest?.(".player-wrap") || canvas?.parentElement;
  const clip = getActiveCropClip();
  const active = Boolean(state.cropMode && clip);

  if (toolbar) toolbar.classList.toggle("hidden", !active);
  syncToolbarState(clip);

  if (!overlay || !box || !canvas || !wrap || !active) {
    if (overlay) overlay.classList.toggle("hidden", !active);
    return;
  }

  const target = getCropTargetRect();
  if (!target || target.dw <= 0 || target.dh <= 0) {
    overlay.classList.add("hidden");
    return;
  }

  const wrapRect = wrap.getBoundingClientRect();
  const disp = getCanvasDisplayRect(canvas);
  if (disp.width <= 0 || disp.height <= 0) {
    overlay.classList.add("hidden");
    return;
  }

  overlay.classList.remove("hidden");
  overlay.style.left = `${disp.left - wrapRect.left}px`;
  overlay.style.top = `${disp.top - wrapRect.top}px`;
  overlay.style.width = `${disp.width}px`;
  overlay.style.height = `${disp.height}px`;
  overlay.style.right = "auto";
  overlay.style.bottom = "auto";

  const scaleX = disp.width / Math.max(1, target.canvasW);
  const scaleY = disp.height / Math.max(1, target.canvasH);
  const targetLeft = target.dx * scaleX;
  const targetTop = target.dy * scaleY;
  const targetW = target.dw * scaleX;
  const targetH = target.dh * scaleY;

  const vis = clipToVisualMargins(clip);
  const cw = clamp(1 - vis.l - vis.r, MIN_CROP_SIZE, 1);
  const ch = clamp(1 - vis.t - vis.b, MIN_CROP_SIZE, 1);

  box.style.left = `${targetLeft + targetW * vis.l}px`;
  box.style.top = `${targetTop + targetH * vis.t}px`;
  box.style.width = `${targetW * cw}px`;
  box.style.height = `${targetH * ch}px`;

  if (badge) {
    if (target.srcW > 0 && target.srcH > 0) {
      const pxW = Math.max(1, Math.round(target.srcW * cw));
      const pxH = Math.max(1, Math.round(target.srcH * ch));
      badge.textContent = `${pxW}×${pxH}`;
    } else {
      badge.textContent = `${Math.round(cw * 100)}% × ${Math.round(ch * 100)}%`;
    }
  }
}

export function enterCropMode(track, id) {
  if (track !== "v1" && track !== "v2") return false;
  const list = track === "v1" ? state.v1 : state.v2;
  const clip = list.find((c) => c.id === id);
  if (!clip) return false;

  if (state.selection.type !== track || state.selection.id !== id) {
    emit("clip:select", { type: track, id });
    emit("render:timeline");
  }

  state.cropMode = { track, id, aspect: "free" };

  const win = getClipWindow(track, clip);
  const outside = state.playheadSec < win.start || state.playheadSec >= win.end;
  if (outside) {
    const mid = win.start + (win.end - win.start) / 2;
    seekSequenceTo(mid, false);
  } else {
    renderPreviewFrame();
  }

  syncCropOverlay();
  emit("crop:change");
  emit("render:inspector");
  return true;
}

export function exitCropMode() {
  if (!state.cropMode) return;
  activeDrag = null;
  state.cropMode = null;
  renderPreviewFrame();
  syncCropOverlay();
  emit("crop:change");
  emit("render:inspector");
}

export function toggleCropModeForSelection() {
  const { type, id } = state.selection || {};
  if (type !== "v1" && type !== "v2") return false;
  if (state.cropMode && state.cropMode.track === type && state.cropMode.id === id) {
    exitCropMode();
    return false;
  }
  return enterCropMode(type, id);
}

export function setCropAspectPreset(preset) {
  const clip = getActiveCropClip();
  if (!state.cropMode || !clip) return;
  const nextPreset = preset === "free" || ASPECT_RATIOS[preset] ? preset : "free";
  state.cropMode.aspect = nextPreset;

  if (nextPreset === "free") {
    syncCropOverlay();
    emit("crop:change");
    return;
  }

  const target = getCropTargetRect();
  const meta = !target ? getInputMetaByPath(clip.path) : null;
  const metaW = Number(meta?.width) > 0 ? Number(meta.width) : 0;
  const metaH = Number(meta?.height) > 0 ? Number(meta.height) : 0;
  const srcW = target?.srcW || metaW || 16;
  const srcH = target?.srcH || metaH || 9;
  const normRatio = getNormAspectRatio(nextPreset, srcW, srcH);

  let w = 1;
  let h = 1;
  if (normRatio >= 1) {
    h = clamp(1 / normRatio, MIN_CROP_SIZE, 1);
    w = clamp(h * normRatio, MIN_CROP_SIZE, 1);
  } else {
    w = clamp(normRatio, MIN_CROP_SIZE, 1);
    h = clamp(w / normRatio, MIN_CROP_SIZE, 1);
  }

  const vis = {
    l: round4((1 - w) / 2),
    r: round4((1 - w) / 2),
    t: round4((1 - h) / 2),
    b: round4((1 - h) / 2),
  };

  pushHistory();
  writeVisualMarginsToClip(clip, vis);
  scheduleAutosave();
  syncCropOverlay();
  emit("crop:change");
  emit("render:inspector");
}

export function resetActiveCrop() {
  const clip = getActiveCropClip();
  if (!clip) return;
  if (!hasCrop(clip)) {
    syncCropOverlay();
    return;
  }
  pushHistory();
  resetClipCrop(clip);
  scheduleAutosave();
  syncCropOverlay();
  emit("crop:change");
  emit("render:inspector");
}

export function initCropOverlay() {
  if (initialized) return;
  initialized = true;

  const overlay = el("crop-overlay");
  const toolbar = el("crop-toolbar");
  const canvas = el("sequence-canvas");

  if (overlay) {
    overlay.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !state.cropMode) return;
      const clip = getActiveCropClip();
      const target = getCropTargetRect();
      if (!clip || !target || !canvas) return;

      const handleEl = e.target.closest?.(".crop-handle[data-handle]");
      const boxEl = e.target.closest?.("#crop-box");
      let handle = handleEl?.dataset?.handle || (boxEl ? "move" : null);
      if (!handle || !VALID_HANDLES.has(handle)) return;

      e.preventDefault();
      e.stopPropagation();

      const disp = getCanvasDisplayRect(canvas);
      const targetW = target.dw * (disp.width / Math.max(1, target.canvasW));
      const targetH = target.dh * (disp.height / Math.max(1, target.canvasH));
      if (targetW <= 1 || targetH <= 1) return;

      activeDrag = {
        pointerId: e.pointerId,
        handle,
        startX: e.clientX,
        startY: e.clientY,
        targetW,
        targetH,
        srcW: target.srcW,
        srcH: target.srcH,
        orig: clipToVisualMargins(clip),
        pushedHistory: false,
      };

      overlay.setPointerCapture?.(e.pointerId);
    });

    overlay.addEventListener("pointermove", (e) => {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      const clip = getActiveCropClip();
      if (!clip || !state.cropMode) return;

      if (!activeDrag.pushedHistory) {
        pushHistory();
        activeDrag.pushedHistory = true;
      }

      const dx = (e.clientX - activeDrag.startX) / activeDrag.targetW;
      const dy = (e.clientY - activeDrag.startY) / activeDrag.targetH;
      const normRatio =
        state.cropMode.aspect && state.cropMode.aspect !== "free"
          ? getNormAspectRatio(state.cropMode.aspect, activeDrag.srcW, activeDrag.srcH)
          : null;

      const nextVis = computeNextVisualMargins(activeDrag.handle, activeDrag.orig, dx, dy, normRatio);
      writeVisualMarginsToClip(clip, nextVis);
      syncCropOverlay();
      emit("render:inspector");
    });

    const endDrag = (e) => {
      if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
      const changed = activeDrag.pushedHistory;
      activeDrag = null;
      if (overlay.hasPointerCapture?.(e.pointerId)) {
        overlay.releasePointerCapture(e.pointerId);
      }
      if (changed) {
        scheduleAutosave();
        emit("crop:change");
      }
    };

    overlay.addEventListener("pointerup", endDrag);
    overlay.addEventListener("pointercancel", endDrag);
  }

  if (toolbar) {
    toolbar.addEventListener("click", (e) => {
      const btn = e.target.closest?.("[data-crop-aspect]");
      if (btn) {
        setCropAspectPreset(btn.dataset.cropAspect);
        return;
      }
      if (e.target.closest?.("#crop-reset-btn")) {
        resetActiveCrop();
        return;
      }
      if (e.target.closest?.("#crop-done-btn")) {
        exitCropMode();
      }
    });
  }

  if (canvas && typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(() => {
      if (state.cropMode) syncCropOverlay();
    });
    resizeObserver.observe(canvas);
  }

  window.addEventListener("resize", () => {
    if (state.cropMode) syncCropOverlay();
  });

  on("crop:layout", syncCropOverlay);
}
