/**
 * V2 Overlay Transform & Keyframe Inspector.
 */

import { el, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  MIN_CLIP_LEN,
  normalizeEase,
  normalizeClipSpeed,
  v2EffDur,
  interpolateV2Transform,
  toggleClipEarrape,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import { snapCoord, snapScale, seekSequenceTo, renderPreviewFrame } from "../playback.js";
import { renderV2Track } from "../timeline/render.js";
import { duplicateSelected, deleteSelected, toggleReverseSelected } from "../timeline/interactions.js";
import {
  bindSpeedQuickActions,
  syncSpeedQuickActionsActive,
  syncCropStripUI,
  bindCropStripEvents,
} from "./clipInspector.js";

function numOr(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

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
  const kf = upsertV2KeyframeAtPlayhead(clip, {
    x: cur.x,
    y: cur.y,
    opacity: cur.opacity,
    ease: state.defaultV2Ease,
  });
  if (kf) {
    state.selectedKeyframe = { kind: "v2", t: kf.t, v2Id: clip.id };
  }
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
  if (!target) return;
  state.selectedKeyframe = { kind: "v2", t: target.t, v2Id: clip.id };
  emit("keyframe:navigated");
  seekSequenceTo(round2((Number(clip.timeline_start) || 0) + target.t));
  renderV2Track();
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
  syncSpeedQuickActionsActive("v2-inspector", clip.speed);
  if (el("v2-volume-input")) el("v2-volume-input").value = String(clip.volume);
  if (el("v2-fliph-input")) el("v2-fliph-input").checked = Boolean(clip.flip_h);
  if (el("v2-flipv-input")) el("v2-flipv-input").checked = Boolean(clip.flip_v);
  if (el("v2-mute-input")) el("v2-mute-input").checked = Boolean(clip.mute);
  syncCropStripUI("v2", "v2", clip);
  syncV2InspectorToPlayhead();
}

export function bindTransformInspectorEvents() {
  const getV2 = () => (state.selection.type === "v2" ? state.v2.find((c) => c.id === state.selection.id) : null);

  el("v2-start-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.timeline_start = round2(Math.max(0, numOr(el("v2-start-input").value, 0)));
    emit("render:all");
  });
  el("v2-in-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.in_sec = round2(clamp(numOr(el("v2-in-input").value, 0), 0, c.out_sec - MIN_CLIP_LEN));
    emit("render:all");
  });
  el("v2-out-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.out_sec = round2(clamp(numOr(el("v2-out-input").value, c.maxDur), c.in_sec + MIN_CLIP_LEN, c.maxDur));
    emit("render:all");
  });
  el("v2-blend-select")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.blend = el("v2-blend-select").value;
    emit("render:all");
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
    emit("render:all");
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
    emit("render:all");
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
    emit("render:all");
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
    emit("render:all");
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
      emit("render:all");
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
    c.speed = normalizeClipSpeed(el("v2-speed-input").value);
    emit("render:all");
  });
  el("v2-volume-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.volume = round2(clamp(numOr(el("v2-volume-input").value, 0), 0, 12.0));
    emit("render:all");
  });
  el("v2-fliph-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_h = el("v2-fliph-input").checked;
    emit("render:all");
  });
  el("v2-flipv-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_v = el("v2-flipv-input").checked;
    emit("render:all");
  });
  el("v2-mute-input")?.addEventListener("change", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.mute = el("v2-mute-input").checked;
    emit("render:all");
  });
  el("v2-dup-btn")?.addEventListener("click", duplicateSelected);
  el("v2-delete-btn")?.addEventListener("click", () => deleteSelected(false));
  bindCropStripEvents("v2", "v2", getV2);

  // V2 Quick-Actions
  el("v2-qa-rev")?.addEventListener("click", toggleReverseSelected);
  bindSpeedQuickActions("v2-inspector", getV2, (c, spd) => {
    pushHistory();
    c.speed = spd;
    emit("render:all");
  });
  el("v2-qa-earrape")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    toggleClipEarrape(c);
    emit("render:all");
  });
  el("v2-qa-fliph")?.addEventListener("click", () => {
    const c = getV2();
    if (!c) return;
    pushHistory();
    c.flip_h = !c.flip_h;
    emit("render:all");
  });
}
