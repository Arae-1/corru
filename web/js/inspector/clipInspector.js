/**
 * V1, Audio (A1-A3), Seam, and YTP Dock Inspectors.
 */

import { el, clamp, round2, showToast, showPrompt } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  MIN_CLIP_LEN,
  normalizeClipSpeed,
  isAudioTrack,
  getAudioTrackArray,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  EARRAPE_GAIN_MIN,
  EARRAPE_GAIN_MAX,
  normalizeEarrapeGain,
  getEarrapeGain,
  isEarrapeActive,
  toggleClipEarrape,
  normalizeClipCrop,
  hasCrop,
  resetClipCrop,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import { updateRangePct } from "../hooks.js";
import { getV1ClipAtTime, renderPreviewFrame } from "../playback.js";
import { enterCropMode, exitCropMode, syncCropOverlay } from "../cropOverlay.js";
import { renderRuler, renderTimeline, resolveYtpMarkerPair } from "../timeline/render.js";
import {
  duplicateSelected,
  deleteSelected,
  splitAtPlayhead,
  autoYtpChop,
  applyYtpSnippetAtPlayhead,
  applyYtpRange,
  applyYtpCrashLoop,
  addYtpMarkerAt,
  deleteYtpMarker,
  clearYtpMarkers,
  jumpToYtpMarker,
  toggleReverseSelected,
  expandV1Repeats,
} from "../timeline/interactions.js";

let seamBloomPushed = false;
let ytpKfRangeUserOverridden = false;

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
  emit("render:all");
}

/**
 * Bind data-driven `[data-speed]` and `[data-speed-mul]` quick-action buttons inside a container.
 */
export function bindSpeedQuickActions(containerId, getClip, onSpeedSet) {
  const root = el(containerId);
  if (!root) return;
  root.querySelectorAll("[data-speed]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = getClip();
      if (!c) return;
      onSpeedSet(c, normalizeClipSpeed(btn.dataset.speed));
    });
  });
  root.querySelectorAll("[data-speed-mul]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = getClip();
      if (!c) return;
      const mul = Number(btn.dataset.speedMul);
      if (!Number.isFinite(mul) || mul <= 0) return;
      onSpeedSet(c, normalizeClipSpeed(normalizeClipSpeed(c.speed) * mul));
    });
  });
}

/**
 * Highlight whichever `[data-speed]` preset button matches the clip's current speed.
 */
export function syncSpeedQuickActionsActive(containerId, speed) {
  const root = el(containerId);
  if (!root) return;
  const spd = normalizeClipSpeed(speed);
  root.querySelectorAll("[data-speed]").forEach((btn) => {
    const target = Number(btn.dataset.speed);
    btn.classList.toggle("active", Number.isFinite(target) && Math.abs(spd - target) < 0.01);
  });
}

export function syncCropStripUI(prefix, track, clip) {
  const inCrop = Boolean(clip && state.cropMode && state.cropMode.track === track && state.cropMode.id === clip.id);
  const cropped = Boolean(clip && hasCrop(clip));
  const btn = el(`${prefix}-crop-btn`);
  if (btn) {
    btn.classList.toggle("active", cropped || inCrop);
    btn.setAttribute("aria-pressed", String(inCrop));
  }
  const strip = el(`${prefix}-crop-strip`);
  if (strip) {
    strip.classList.toggle("hidden", !cropped && !inCrop);
  }
  if (!clip) return;
  const c = normalizeClipCrop(clip);
  for (const side of ["l", "t", "r", "b"]) {
    const inp = el(`${prefix}-crop-${side}`);
    if (inp && document.activeElement !== inp) {
      inp.value = String(Math.round(c[`crop_${side}`] * 100));
    }
  }
  const resetBtn = el(`${prefix}-crop-reset-btn`);
  if (resetBtn) resetBtn.disabled = !cropped;
}

export function bindCropStripEvents(prefix, track, getClip) {
  el(`${prefix}-crop-btn`)?.addEventListener("click", () => {
    const c = getClip();
    if (!c) return;
    if (state.cropMode && state.cropMode.track === track && state.cropMode.id === c.id) {
      exitCropMode();
    } else {
      enterCropMode(track, c.id);
    }
  });

  const applyCropFromInputs = (clip) => {
    const raw = {
      crop_l: clamp(numOr(el(`${prefix}-crop-l`)?.value, 0), 0, 92) / 100,
      crop_t: clamp(numOr(el(`${prefix}-crop-t`)?.value, 0), 0, 92) / 100,
      crop_r: clamp(numOr(el(`${prefix}-crop-r`)?.value, 0), 0, 92) / 100,
      crop_b: clamp(numOr(el(`${prefix}-crop-b`)?.value, 0), 0, 92) / 100,
    };
    const norm = normalizeClipCrop(raw);
    clip.crop_l = norm.crop_l;
    clip.crop_t = norm.crop_t;
    clip.crop_r = norm.crop_r;
    clip.crop_b = norm.crop_b;
    renderPreviewFrame();
    syncCropOverlay();
    renderTimeline();
    scheduleAutosave();
  };

  for (const side of ["l", "t", "r", "b"]) {
    const inp = el(`${prefix}-crop-${side}`);
    if (!inp) continue;
    inp.addEventListener("input", () => {
      const c = getClip();
      if (!c) return;
      applyCropFromInputs(c);
    });
    inp.addEventListener("change", () => {
      const c = getClip();
      if (!c) return;
      pushHistory();
      applyCropFromInputs(c);
      syncCropStripUI(prefix, track, c);
    });
  }

  el(`${prefix}-crop-reset-btn`)?.addEventListener("click", () => {
    const c = getClip();
    if (!c || !hasCrop(c)) return;
    pushHistory();
    resetClipCrop(c);
    syncCropStripUI(prefix, track, c);
    renderPreviewFrame();
    syncCropOverlay();
    renderTimeline();
    scheduleAutosave();
  });
}

export function renderV1Inspector(clip) {
  const idx = state.v1.findIndex((c) => c.id === clip.id) + 1;
  if (el("v1-inspector-label")) el("v1-inspector-label").textContent = `V1 #${idx} \u00B7 ${clip.name}`;
  if (el("v1-in-input")) el("v1-in-input").value = String(clip.in_sec);
  if (el("v1-out-input")) el("v1-out-input").value = String(clip.out_sec);
  if (el("v1-speed-input")) el("v1-speed-input").value = String(clip.speed);
  syncSpeedQuickActionsActive("v1-inspector", clip.speed);
  if (el("v1-repeat-input")) el("v1-repeat-input").value = String(clip.repeat);
  if (el("v1-volume-input")) el("v1-volume-input").value = String(clip.volume);
  if (el("v1-fliph-input")) el("v1-fliph-input").checked = Boolean(clip.flip_h);
  if (el("v1-flipv-input")) el("v1-flipv-input").checked = Boolean(clip.flip_v);
  if (el("v1-mute-input")) el("v1-mute-input").checked = Boolean(clip.mute);
  syncCropStripUI("v1", "v1", clip);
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
  syncSpeedQuickActionsActive("a1-inspector", clip.speed);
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

function resolveYtpTargetClip() {
  const selType = state.selection?.type;
  const selId = state.selection?.id;
  if (selType === "v1") {
    const sel = state.v1.find((c) => c.id === selId);
    if (sel) return { clip: sel, trackType: "v1", source: "Selected" };
  } else if (selType === "v2") {
    const sel = state.v2.find((c) => c.id === selId);
    if (sel) return { clip: sel, trackType: "v2", source: "Selected" };
  } else if (isAudioTrack(selType)) {
    const sel = getAudioTrackArray(selType).find((c) => c.id === selId);
    if (sel) return { clip: sel, trackType: selType, source: "Selected" };
  }
  const hit = getV1ClipAtTime(state.playheadSec);
  if (hit?.clip) {
    return { clip: hit.clip, trackType: "v1", source: "Playhead" };
  }
  if (state.v1.length > 0) {
    return { clip: state.v1[0], trackType: "v1", source: "First" };
  }
  return { clip: null, trackType: null, source: "" };
}

function getYtpWindowSec() {
  const val = Number(el("ytp-window-input")?.value);
  return clamp(Number.isFinite(val) && val > 0 ? val : 0.25, MIN_CLIP_LEN, 5.0);
}

export function syncEarrapeUI() {
  const gain = getEarrapeGain();
  const title = `Toggle Earrape ${gain.toFixed(1)}\u00D7 (${Math.round(gain * 100)}% overdrive)`;

  const { clip: targetClip } = resolveYtpTargetClip();
  const active = isEarrapeActive(targetClip);
  for (const id of ["ytp-earrape-btn", "v1-qa-earrape", "v2-qa-earrape", "a1-qa-earrape"]) {
    const btn = el(id);
    if (!btn) continue;
    btn.textContent = "Earrape";
    btn.title = title;
    btn.classList.toggle("active", active);
  }
}

export function renderYtpDock() {
  syncEarrapeUI();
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

  const sliceEnabled = Boolean(el("ytp-slice-at-playhead")?.checked);
  document.querySelectorAll(".ytp-win-btn[data-ytp-win]").forEach((btn) => {
    btn.disabled = !sliceEnabled;
  });
  const winInput = el("ytp-window-input");
  if (winInput) winInput.disabled = !sliceEnabled;

  const { clip, trackType, source } = resolveYtpTargetClip();
  const isV1 = trackType === "v1";
  const label = el("ytp-target-label");
  if (label) {
    if (clip && trackType) {
      let idx = -1;
      let start = 0;
      let end = 0;
      if (isV1) {
        idx = state.v1.findIndex((c) => c.id === clip.id);
        start = v1ClipStart(clip);
        end = v1ClipEnd(clip);
      } else if (trackType === "v2") {
        idx = state.v2.findIndex((c) => c.id === clip.id);
        start = Math.max(0, Number(clip.timeline_start) || 0);
        end = start + v2EffDur(clip);
      } else {
        idx = getAudioTrackArray(trackType).findIndex((c) => c.id === clip.id);
        start = Math.max(0, Number(clip.timeline_start) || 0);
        end = start + a1EffDur(clip);
      }
      label.textContent = `${trackType.toUpperCase()} #${idx + 1} (${start.toFixed(2)}s-${end.toFixed(2)}s) [${source}]`;
    } else {
      label.textContent = "No clip";
    }
  }

  const hasClip = Boolean(clip);
  const v1OnlyIds = new Set([
    "ytp-stutter-btn",
    "ytp-stutter4-btn",
    "ytp-pingpong-btn",
    "ytp-chop-run-btn",
    "ytp-clip-reset",
  ]);
  const actionIds = [
    "ytp-stutter-btn",
    "ytp-stutter4-btn",
    "ytp-pingpong-btn",
    "ytp-reverse-btn",
    "ytp-earrape-btn",
    "ytp-quarter-btn",
    "ytp-half-btn",
    "ytp-fast-btn",
    "ytp-fast4-btn",
    "ytp-fast8-btn",
    "ytp-fliph-btn",
    "ytp-mute-btn",
    "ytp-split-btn",
    "ytp-crash-btn",
    "ytp-chop-run-btn",
    "ytp-clip-reset",
  ];
  for (const id of actionIds) {
    const btn = el(id);
    if (!btn) continue;
    if (v1OnlyIds.has(id)) {
      btn.disabled = !hasClip || !isV1;
    } else if (id === "ytp-fliph-btn") {
      btn.disabled = !hasClip || isAudioTrack(trackType);
    } else {
      btn.disabled = !hasClip;
    }
  }
  const expandBtn = el("ytp-expand-btn");
  if (expandBtn) {
    expandBtn.disabled = !Boolean(clip && isV1 && ((Number(clip.repeat) || 1) > 1 || clip.pingpong));
  }

  const activeStates = {
    "ytp-stutter-btn": Boolean(clip && isV1 && (clip.repeat || 1) === 3),
    "ytp-stutter4-btn": Boolean(clip && isV1 && (clip.repeat || 1) === 4),
    "ytp-pingpong-btn": Boolean(clip && isV1 && clip.pingpong),
    "ytp-reverse-btn": Boolean(clip && clip.reverse),
    "ytp-earrape-btn": isEarrapeActive(clip),
    "ytp-quarter-btn": Boolean(clip && Math.abs((clip.speed ?? 1) - 0.25) <= 0.05),
    "ytp-half-btn": Boolean(clip && Math.abs((clip.speed ?? 1) - 0.5) <= 0.05),
    "ytp-fast-btn": Boolean(clip && Math.abs((clip.speed ?? 1) - 2.0) <= 0.05),
    "ytp-fast4-btn": Boolean(clip && Math.abs((clip.speed ?? 1) - 4.0) <= 0.05),
    "ytp-fast8-btn": Boolean(clip && Math.abs((clip.speed ?? 1) - 8.0) <= 0.05),
    "ytp-fliph-btn": Boolean(clip && !isAudioTrack(trackType) && clip.flip_h),
    "ytp-mute-btn": Boolean(clip && clip.mute),
    "ytp-crash-btn": Boolean(clip && (clip.repeat || 1) > 12),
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
    if (inp) inp.disabled = !hasClip || !isV1;
  }

  if (clip && isV1) {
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
    ["ytp-quarter-btn", "quarter"],
    ["ytp-half-btn", "half"],
    ["ytp-fast-btn", "fast"],
    ["ytp-fast4-btn", "fast4"],
    ["ytp-fast8-btn", "fast8"],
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
  el("ytp-slice-at-playhead")?.addEventListener("change", () => {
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
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    expandV1Repeats(clip.id);
  });

  const revSlider = el("ytp-chop-reverse");
  const stutSlider = el("ytp-chop-stutter");
  revSlider?.addEventListener("input", () => {
    const out = el("ytp-chop-reverse-val");
    if (out) out.textContent = `${revSlider.value}%`;
  });
  revSlider?.addEventListener("dblclick", () => {
    revSlider.value = "35";
    const out = el("ytp-chop-reverse-val");
    if (out) out.textContent = "35%";
    updateRangePct(revSlider);
    showToast("Reverse % reset to 35%");
  });
  stutSlider?.addEventListener("input", () => {
    const out = el("ytp-chop-stutter-val");
    if (out) out.textContent = `${stutSlider.value}%`;
  });
  stutSlider?.addEventListener("dblclick", () => {
    stutSlider.value = "35";
    const out = el("ytp-chop-stutter-val");
    if (out) out.textContent = "35%";
    updateRangePct(stutSlider);
    showToast("Stutter % reset to 35%");
  });

  el("ytp-earrape-btn")?.addEventListener("click", async () => {
    const { clip: targetClip } = resolveYtpTargetClip();
    if (isEarrapeActive(targetClip)) {
      applyYtpSnippetAtPlayhead("earrape", getYtpWindowSec());
      renderYtpDock();
      return;
    }
    const raw = await showPrompt({
      title: "Earrape",
      label: `Overdrive gain (${EARRAPE_GAIN_MIN.toFixed(1)} - ${EARRAPE_GAIN_MAX.toFixed(1)})`,
      defaultValue: getEarrapeGain().toFixed(1),
      placeholder: "6.0",
      confirmText: "Apply",
    });
    if (raw === null) return;
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    state.ytp.earrapeGain = normalizeEarrapeGain(clamp(val, EARRAPE_GAIN_MIN, EARRAPE_GAIN_MAX));
    applyYtpSnippetAtPlayhead("earrape", getYtpWindowSec());
    renderYtpDock();
  });

  const crashModal = el("ytp-crash-modal");
  const crashDurInput = el("ytp-crash-dur-input");
  const crashFragInput = el("ytp-crash-frag-input");
  const crashOptVideo = el("ytp-crash-opt-video");
  const crashOptAudio = el("ytp-crash-opt-audio");

  const closeCrashModal = () => {
    if (
      document.activeElement instanceof HTMLElement &&
      crashModal?.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
    crashModal?.classList.add("hidden");
  };

  const applyCrashFromModal = () => {
    const parsed = Number(crashDurInput?.value);
    const dur = clamp(Number.isFinite(parsed) && parsed > 0 ? parsed : 1.5, 0.1, 10.0);
    const parsedFrag = Number(crashFragInput?.value);
    const fragMs = clamp(Number.isFinite(parsedFrag) && parsedFrag > 0 ? parsedFrag : 25, 1, 200);
    const video = Boolean(crashOptVideo?.checked);
    const audio = Boolean(crashOptAudio?.checked);
    closeCrashModal();
    applyYtpCrashLoop(dur, { video, audio, fragMs });
    renderYtpDock();
  };

  el("ytp-crash-btn")?.addEventListener("click", () => {
    if (!crashModal || !crashDurInput) return;
    const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
    if (el("ytp-use-kf-range")?.checked && kA && kB && kB.t > kA.t + 0.03) {
      crashDurInput.value = clamp(kB.t - kA.t, 0.1, 10.0).toFixed(2);
    } else {
      crashDurInput.value = "1.50";
    }
    crashModal.classList.remove("hidden");
    crashDurInput.focus();
    crashDurInput.select();
  });

  el("ytp-crash-apply-btn")?.addEventListener("click", applyCrashFromModal);
  el("ytp-crash-cancel-btn")?.addEventListener("click", closeCrashModal);
  crashDurInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyCrashFromModal();
    }
  });
  crashFragInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      applyCrashFromModal();
    }
  });
  crashModal?.addEventListener("click", (e) => {
    if (e.target === crashModal) closeCrashModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && crashModal && !crashModal.classList.contains("hidden")) {
      e.preventDefault();
      closeCrashModal();
    }
  });

  el("ytp-chop-run-btn")?.addEventListener("click", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    autoYtpChop(clip.id, {
      reversePct: Number(revSlider?.value ?? 35),
      stutterPct: Number(stutSlider?.value ?? 35),
      shuffle: Boolean(el("ytp-chop-shuffle")?.checked ?? true),
    });
  });

  el("ytp-clip-speed")?.addEventListener("change", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    updateV1ClipWithRipple(clip, (c) => {
      c.speed = normalizeClipSpeed(el("ytp-clip-speed").value);
    });
  });
  el("ytp-clip-repeat")?.addEventListener("change", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    updateV1ClipWithRipple(clip, (c) => {
      c.repeat = clamp(Math.round(numOr(el("ytp-clip-repeat").value, 1)), 1, 250);
    });
  });
  el("ytp-clip-volume")?.addEventListener("change", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    pushHistory();
    clip.volume = round2(clamp(numOr(el("ytp-clip-volume").value, 1), 0, 12.0));
    emit("render:all");
  });
  el("ytp-clip-reverse")?.addEventListener("change", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    pushHistory();
    clip.reverse = el("ytp-clip-reverse").checked;
    emit("render:all");
  });
  el("ytp-clip-pingpong")?.addEventListener("change", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    updateV1ClipWithRipple(clip, (c) => {
      c.pingpong = el("ytp-clip-pingpong").checked;
    });
  });
  el("ytp-clip-reset")?.addEventListener("click", () => {
    const { clip, trackType } = resolveYtpTargetClip();
    if (!clip || trackType !== "v1") return;
    updateV1ClipWithRipple(clip, (c) => {
      c.speed = 1.0;
      c.repeat = 1;
      c.volume = 1.0;
      c.earrape = 0;
      c.reverse = false;
      c.pingpong = false;
      c.mute = false;
    });
  });
}

export function bindClipInspectorEvents() {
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
      clip.speed = normalizeClipSpeed(el("v1-speed-input").value);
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
    c.volume = round2(clamp(numOr(el("v1-volume-input").value, 0), 0, 12.0));
    emit("render:all");
  });
  el("v1-fliph-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_h = el("v1-fliph-input").checked;
    emit("render:all");
  });
  el("v1-flipv-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_v = el("v1-flipv-input").checked;
    emit("render:all");
  });
  el("v1-mute-input")?.addEventListener("change", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.mute = el("v1-mute-input").checked;
    emit("render:all");
  });
  el("v1-snap-left-btn")?.addEventListener("click", () => {
    const idx = state.v1.findIndex((c) => c.id === state.selection.id);
    if (idx < 0) return;
    pushHistory();
    const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
    state.v1[idx].timeline_start = round2(prevEnd);
    emit("render:all");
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
    emit("render:all");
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
      emit("render:all");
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
      emit("render:all");
    }
  });
  el("v1-dup-btn")?.addEventListener("click", duplicateSelected);
  el("v1-ytp-btn")?.addEventListener("click", () => autoYtpChop(state.selection.id));
  el("v1-delete-btn")?.addEventListener("click", () => deleteSelected(false));
  bindCropStripEvents("v1", "v1", getV1);

  // V1 Quick-Actions
  el("v1-qa-rev")?.addEventListener("click", toggleReverseSelected);
  bindSpeedQuickActions("v1-inspector", getV1, (c, spd) => {
    updateV1ClipWithRipple(c, (clip) => {
      clip.speed = spd;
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
    toggleClipEarrape(c);
    emit("render:all");
  });
  el("v1-qa-fliph")?.addEventListener("click", () => {
    const c = getV1();
    if (!c) return;
    pushHistory();
    c.flip_h = !c.flip_h;
    emit("render:all");
  });
  el("v1-qa-chop")?.addEventListener("click", () => autoYtpChop(state.selection.id));

  // A1-A3 Audio Inspector
  const getA1 = () => (isAudioTrack(state.selection.type)
    ? getAudioTrackArray(state.selection.type).find((c) => c.id === state.selection.id)
    : null);

  el("a1-start-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.timeline_start = round2(Math.max(0, numOr(el("a1-start-input").value, 0)));
    emit("render:all");
  });
  el("a1-in-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.in_sec = round2(clamp(numOr(el("a1-in-input").value, 0), 0, c.out_sec - MIN_CLIP_LEN));
    emit("render:all");
  });
  el("a1-out-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.out_sec = round2(clamp(numOr(el("a1-out-input").value, c.maxDur), c.in_sec + MIN_CLIP_LEN, c.maxDur));
    emit("render:all");
  });
  el("a1-speed-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.speed = normalizeClipSpeed(el("a1-speed-input").value);
    emit("render:all");
  });
  el("a1-volume-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.volume = round2(clamp(numOr(el("a1-volume-input").value, 0), 0, 12.0));
    emit("render:all");
  });
  el("a1-mute-input")?.addEventListener("change", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    c.mute = el("a1-mute-input").checked;
    emit("render:all");
  });
  el("a1-dup-btn")?.addEventListener("click", duplicateSelected);
  el("a1-delete-btn")?.addEventListener("click", () => deleteSelected(false));

  el("a1-qa-rev")?.addEventListener("click", toggleReverseSelected);
  bindSpeedQuickActions("a1-inspector", getA1, (c, spd) => {
    pushHistory();
    c.speed = spd;
    emit("render:all");
  });
  el("a1-qa-earrape")?.addEventListener("click", () => {
    const c = getA1();
    if (!c) return;
    pushHistory();
    toggleClipEarrape(c);
    emit("render:all");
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
  el("seam-bloom-slider")?.addEventListener("dblclick", () => {
    if (state.selection.type !== "seam") return;
    const c = state.v1.find((x) => x.id === state.selection.id);
    if (!c) return;
    pushHistory();
    c.bloom = 0.75;
    const slider = el("seam-bloom-slider");
    if (slider) {
      slider.value = "0.75";
      updateRangePct(slider);
    }
    if (el("seam-bloom-val")) el("seam-bloom-val").textContent = "0.75";
    scheduleAutosave();
    showToast("Bloom reset to 0.75");
  });
}
