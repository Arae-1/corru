/**
 * Global custom right-click context menu routing for corru.
 * Reuses #nle-context-menu and openContextMenu() everywhere outside the timeline tracks.
 */

import { el, clamp, showToast } from "./dom.js";
import { emit } from "./bus.js";
import {
  state,
  undoStack,
  redoStack,
  undo,
  redo,
  isAudioTrack,
  getSelectedItem,
  totalDuration,
  hasCrop,
  resetClipCrop,
  pushHistory,
  scheduleAutosave,
} from "./state.js";
import {
  enterCropMode,
  exitCropMode,
  setCropAspectPreset,
  resetActiveCrop,
  syncCropOverlay,
} from "./cropOverlay.js";
import {
  getV1ClipAtTime,
  getV2ClipAtTime,
  togglePlayPause,
  seekSequenceTo,
  toggleLoop,
  toggleSyncAB,
  renderPreviewFrame,
} from "./playback.js";
import {
  getInputMetaByPath,
  openMediaPreviewModal,
  closeMediaPreviewModal,
  deleteMediaItem,
} from "./projects.js";
import {
  zeroAllHooks,
  buildRandomHooks,
  buildChaosHooks,
  loadHooksIntoUI,
  markSelectedSegmentCustom,
} from "./hooks.js";
import {
  splitAtPlayhead,
  duplicateSelected,
  deleteSelected,
  selectItem,
} from "./timeline/interactions.js";
import { openContextMenu } from "./timeline/contextMenu.js";

const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "range",
  "color",
  "button",
  "submit",
  "reset",
  "file",
  "image",
  "hidden",
]);

const CROP_PRESETS = [
  { key: "free", label: "Free" },
  { key: "16:9", label: "16:9" },
  { key: "9:16", label: "9:16" },
  { key: "4:3", label: "4:3" },
  { key: "1:1", label: "1:1" },
];

const FRAME_STEP_SEC = 1 / 30;

function truncateLabel(str, max = 28) {
  const s = String(str || "");
  return s.length > max ? `${s.slice(0, max - 1)}\u2026` : s;
}

function isEditableTextTarget(target) {
  if (!(target instanceof Element)) return null;
  const ce = target.closest('[contenteditable="true"]');
  if (ce) return ce;
  const ta = target.closest("textarea");
  if (ta) return ta;
  const inp = target.closest("input");
  if (inp && !NON_TEXT_INPUT_TYPES.has((inp.type || "text").toLowerCase())) {
    return inp;
  }
  return null;
}

async function copyTextSafe(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }
  try {
    const tmp = document.createElement("textarea");
    tmp.value = text;
    tmp.setAttribute("readonly", "");
    tmp.style.position = "fixed";
    tmp.style.opacity = "0";
    document.body.appendChild(tmp);
    tmp.select();
    const ok = document.execCommand("copy");
    tmp.remove();
    return ok;
  } catch {
    return false;
  }
}

async function readTextSafe() {
  if (navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return null;
    }
  }
  return null;
}

function triggerLiveFxToggle() {
  const btn = el("transport-live-fx-btn");
  if (btn) {
    btn.click();
    return;
  }
  state.liveFx = !state.liveFx;
  renderPreviewFrame();
}

function toggleFullscreenOn(targetEl) {
  if (!targetEl) return;
  if (document.fullscreenElement) {
    document.exitFullscreen?.().catch(() => {});
  } else {
    targetEl.requestFullscreen?.().catch(() => {});
  }
}

function exportCanvasFramePng() {
  const canvas = el("sequence-canvas");
  if (!canvas || !canvas.width || !canvas.height) {
    showToast("No frame available", "err");
    return;
  }
  try {
    const dataUrl = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `corru-frame-${state.playheadSec.toFixed(2)}s.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast("Frame saved as PNG", "ok");
  } catch {
    showToast("Could not export frame", "err");
  }
}

function copyCanvasFrame() {
  const canvas = el("sequence-canvas");
  if (!canvas || !canvas.width || !canvas.height) {
    showToast("No frame available", "err");
    return;
  }
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    showToast("Clipboard image copy not supported", "err");
    return;
  }
  try {
    canvas.toBlob(async (blob) => {
      if (!blob) {
        showToast("Could not capture frame", "err");
        return;
      }
      try {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        showToast("Frame copied to clipboard", "ok");
      } catch {
        showToast("Clipboard blocked image copy", "err");
      }
    }, "image/png");
  } catch {
    showToast("Could not copy frame", "err");
  }
}

function buildTextInputMenu(editable) {
  const isContentEditable = editable.isContentEditable && !("value" in editable);
  const savedStart = !isContentEditable ? editable.selectionStart : null;
  const savedEnd = !isContentEditable ? editable.selectionEnd : null;
  const sel = window.getSelection();
  const savedRange = isContentEditable && sel && sel.rangeCount > 0
    ? sel.getRangeAt(0).cloneRange()
    : null;
  const hasSelection = isContentEditable
    ? Boolean(savedRange && !savedRange.collapsed)
    : savedStart !== null && savedEnd !== null && savedEnd > savedStart;

  const restoreFocusAndSelection = () => {
    editable.focus({ preventScroll: true });
    if (isContentEditable) {
      if (savedRange) {
        const s = window.getSelection();
        if (s) {
          s.removeAllRanges();
          s.addRange(savedRange);
        }
      }
    } else if (savedStart !== null && savedEnd !== null) {
      try {
        editable.setSelectionRange(savedStart, savedEnd);
      } catch {
        // Some input types do not support setSelectionRange
      }
    }
  };

  const replaceText = (text) => {
    restoreFocusAndSelection();
    if (isContentEditable) {
      try {
        document.execCommand("insertText", false, text);
      } catch {
        // Ignore blocked execCommand
      }
      return;
    }
    if (editable.disabled || editable.readOnly) return;
    const start = editable.selectionStart ?? editable.value.length;
    const end = editable.selectionEnd ?? editable.value.length;
    if (typeof editable.setRangeText === "function") {
      editable.setRangeText(text, start, end, "end");
    } else {
      editable.value = editable.value.slice(0, start) + text + editable.value.slice(end);
    }
    editable.dispatchEvent(new Event("input", { bubbles: true }));
    editable.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const getSelectedText = () => {
    if (isContentEditable) return savedRange ? savedRange.toString() : "";
    if (savedStart !== null && savedEnd !== null) {
      return editable.value.slice(savedStart, savedEnd);
    }
    return "";
  };

  const isReadOnly = !isContentEditable && (editable.disabled || editable.readOnly);

  return [
    { header: "TEXT" },
    {
      label: "Cut",
      kbd: "Ctrl+X",
      disabled: !hasSelection || isReadOnly,
      onClick: async () => {
        const txt = getSelectedText();
        restoreFocusAndSelection();
        const ok = await copyTextSafe(txt);
        if (ok) {
          replaceText("");
        } else {
          try {
            document.execCommand("cut");
          } catch {
            // No-op if blocked
          }
        }
      },
    },
    {
      label: "Copy",
      kbd: "Ctrl+C",
      disabled: !hasSelection,
      onClick: async () => {
        const txt = getSelectedText();
        restoreFocusAndSelection();
        const ok = await copyTextSafe(txt);
        if (!ok) {
          try {
            document.execCommand("copy");
          } catch {
            // No-op if blocked
          }
        }
      },
    },
    {
      label: "Paste",
      kbd: "Ctrl+V",
      disabled: isReadOnly,
      onClick: async () => {
        const txt = await readTextSafe();
        if (txt !== null) {
          replaceText(txt);
        } else {
          restoreFocusAndSelection();
          try {
            document.execCommand("paste");
          } catch {
            // No-op if clipboard permission denied
          }
        }
      },
    },
    {
      label: "Select All",
      kbd: "Ctrl+A",
      onClick: () => {
        editable.focus({ preventScroll: true });
        if (isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(editable);
          const s = window.getSelection();
          if (s) {
            s.removeAllRanges();
            s.addRange(range);
          }
        } else if (typeof editable.select === "function") {
          editable.select();
        }
      },
    },
    { sep: true },
    {
      label: "Clear",
      disabled: isReadOnly || (isContentEditable ? !editable.textContent : !editable.value),
      onClick: () => {
        editable.focus({ preventScroll: true });
        if (isContentEditable) {
          editable.textContent = "";
          editable.dispatchEvent(new Event("input", { bubbles: true }));
        } else {
          editable.value = "";
          editable.dispatchEvent(new Event("input", { bubbles: true }));
          editable.dispatchEvent(new Event("change", { bubbles: true }));
        }
      },
    },
  ];
}

function buildPlayerMenu() {
  const items = [];
  if (state.cropMode) {
    items.push(
      { header: "CROP MODE" },
      { label: "Done Cropping", kbd: "Enter", onClick: () => exitCropMode() },
      ...CROP_PRESETS.map(({ key, label }) => ({
        label: `Aspect: ${label}`,
        checked: (state.cropMode.aspect || "free") === key,
        onClick: () => setCropAspectPreset(key),
      })),
      { label: "Reset Crop", onClick: () => resetActiveCrop() },
      { sep: true },
    );
  } else {
    const dur = totalDuration();
    items.push(
      { header: "VIDEO PLAYER" },
      { label: state.isPlaying ? "Pause" : "Play", kbd: "Space", onClick: () => togglePlayPause() },
      {
        label: "Step Back 1 Frame",
        kbd: "\u2190",
        onClick: () => seekSequenceTo(clamp(state.playheadSec - FRAME_STEP_SEC, 0, dur)),
      },
      {
        label: "Step Forward 1 Frame",
        kbd: "\u2192",
        onClick: () => seekSequenceTo(clamp(state.playheadSec + FRAME_STEP_SEC, 0, dur)),
      },
      { label: "Jump to Start", kbd: "Home", onClick: () => seekSequenceTo(0) },
      { label: "Jump to End", kbd: "End", onClick: () => seekSequenceTo(dur) },
      { label: "Loop Playback", checked: Boolean(state.loop), onClick: () => toggleLoop() },
      { sep: true },
    );

    const v2Hit = state.selection?.type === "v2" ? getV2ClipAtTime(state.playheadSec) : null;
    const v1Hit = getV1ClipAtTime(state.playheadSec);

    if (v2Hit?.v2) {
      const clip = v2Hit.v2;
      items.push(
        { label: "Crop V2 Overlay\u2026", kbd: "C", onClick: () => enterCropMode("v2", clip.id) },
      );
      if (hasCrop(clip)) {
        items.push({
          label: "Reset V2 Crop",
          onClick: () => {
            pushHistory();
            resetClipCrop(clip);
            syncCropOverlay();
            emit("render:all");
            scheduleAutosave();
          },
        });
      }
      items.push(
        {
          label: "Fit V2",
          onClick: () => {
            pushHistory();
            clip.scale = 1.0;
            clip.x = 0.5;
            clip.y = 0.5;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Center V2",
          onClick: () => {
            pushHistory();
            clip.x = 0.5;
            clip.y = 0.5;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Flip Horizontal",
          checked: Boolean(clip.flip_h),
          onClick: () => {
            pushHistory();
            clip.flip_h = !clip.flip_h;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Flip Vertical",
          checked: Boolean(clip.flip_v),
          onClick: () => {
            pushHistory();
            clip.flip_v = !clip.flip_v;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Reset Transform",
          onClick: () => {
            pushHistory();
            clip.scale = 1.0;
            clip.x = 0.5;
            clip.y = 0.5;
            clip.rotation = 0;
            clip.flip_h = false;
            clip.flip_v = false;
            emit("render:all");
            scheduleAutosave();
          },
        },
        { sep: true },
      );
    } else if (v1Hit?.clip) {
      const clip = v1Hit.clip;
      items.push(
        { label: "Crop Video\u2026", kbd: "C", onClick: () => enterCropMode("v1", clip.id) },
      );
      if (hasCrop(clip)) {
        items.push({
          label: "Reset Crop",
          onClick: () => {
            pushHistory();
            resetClipCrop(clip);
            syncCropOverlay();
            emit("render:all");
            scheduleAutosave();
          },
        });
      }
      items.push(
        {
          label: "Flip Horizontal",
          checked: Boolean(clip.flip_h),
          onClick: () => {
            pushHistory();
            clip.flip_h = !clip.flip_h;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Flip Vertical",
          checked: Boolean(clip.flip_v),
          onClick: () => {
            pushHistory();
            clip.flip_v = !clip.flip_v;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Reverse Clip",
          checked: Boolean(clip.reverse),
          onClick: () => {
            pushHistory();
            clip.reverse = !clip.reverse;
            emit("render:all");
            scheduleAutosave();
          },
        },
        {
          label: "Split at Playhead",
          kbd: "S",
          onClick: () => {
            selectItem("v1", clip.id);
            splitAtPlayhead();
          },
        },
        { sep: true },
      );
    }
  }

  items.push(
    { label: "Save Frame as PNG\u2026", onClick: exportCanvasFramePng },
    { label: "Copy Frame to Clipboard", onClick: copyCanvasFrame },
    { label: "Toggle Live FX", checked: Boolean(state.liveFx), onClick: triggerLiveFxToggle },
  );

  if (el("ab-compare-overlay") && typeof toggleSyncAB === "function") {
    items.push({ label: "Toggle A/B Compare", onClick: () => toggleSyncAB() });
  }

  const card = el("source-player-card");
  items.push({
    label: "Toggle Fullscreen",
    checked: Boolean(document.fullscreenElement && document.fullscreenElement === card),
    onClick: () => toggleFullscreenOn(card),
  });

  return items;
}

function buildMediaBinItemMenu(row) {
  const path = row.dataset.path;
  if (!path) return null;
  const item = getInputMetaByPath(path) || { path, name: path.split("/").pop() || path };
  const displayName = truncateLabel(item.name || path.split("/").pop() || "Media", 28);

  const items = [
    { header: displayName },
    { label: "Preview Clip", onClick: () => openMediaPreviewModal(item) },
    { sep: true },
    { label: "Add to V1 (Append)", onClick: () => emit("clip:addV1", { path }) },
    { label: "Add to V2 Overlay", onClick: () => emit("clip:addV2", { path, timelineStart: state.playheadSec }) },
    { label: "Add to A1", onClick: () => emit("clip:addAudio", { track: "a1", path, timelineStart: state.playheadSec }) },
    { label: "Add to A2", onClick: () => emit("clip:addAudio", { track: "a2", path, timelineStart: state.playheadSec }) },
    { label: "Add to A3", onClick: () => emit("clip:addAudio", { track: "a3", path, timelineStart: state.playheadSec }) },
    { sep: true },
    {
      label: "Copy Path",
      onClick: async () => {
        const ok = await copyTextSafe(path);
        showToast(ok ? "Path copied" : "Could not copy path", ok ? "ok" : "err");
      },
    },
  ];

  if (path.startsWith("samples/uploads/")) {
    items.push({
      label: "Delete Upload",
      danger: true,
      onClick: () => {
        const delBtn = row.querySelector(".media-bin-del");
        if (delBtn) delBtn.click();
        else deleteMediaItem(path);
      },
    });
  }

  return items;
}

function buildMediaBinMenu() {
  const searchEl = el("media-bin-search");
  const hasSearch = Boolean(searchEl && searchEl.value.trim().length > 0);
  const activeFilter = document.querySelector(".filter-pill[data-media-filter].active")?.dataset.mediaFilter || "all";

  const clickFilter = (value) => {
    const pill = document.querySelector(`.filter-pill[data-media-filter="${value}"]`);
    if (pill) pill.click();
  };

  const items = [
    { header: "MEDIA BIN" },
    { label: "Upload Media\u2026", onClick: () => el("upload-btn")?.click() },
    { sep: true },
    { label: "Show All", checked: activeFilter === "all", onClick: () => clickFilter("all") },
    { label: "Show Video", checked: activeFilter === "video", onClick: () => clickFilter("video") },
    { label: "Show Audio", checked: activeFilter === "audio", onClick: () => clickFilter("audio") },
    { label: "Show Images", checked: activeFilter === "image", onClick: () => clickFilter("image") },
  ];

  if (hasSearch || activeFilter !== "all") {
    items.push({
      label: "Clear Search & Filters",
      onClick: () => {
        if (searchEl && searchEl.value) {
          searchEl.value = "";
          searchEl.dispatchEvent(new Event("input", { bubbles: true }));
        }
        clickFilter("all");
      },
    });
  }

  return items;
}

function buildVideoModalMenu(target) {
  const inModal = Boolean(target.closest("#media-preview-modal, .media-preview-modal"));
  const video = inModal ? el("media-preview-video") : el("output-video");
  const src = video ? (video.currentSrc || video.src || "") : "";

  const items = [{ header: inModal ? "PREVIEW" : "OUTPUT" }];

  if (video) {
    items.push(
      {
        label: video.paused ? "Play" : "Pause",
        onClick: () => {
          if (video.paused) video.play().catch(() => {});
          else video.pause();
        },
      },
      {
        label: video.muted ? "Unmute" : "Mute",
        checked: Boolean(video.muted),
        onClick: () => {
          video.muted = !video.muted;
        },
      },
    );
    if (src) {
      items.push({
        label: "Download Video",
        onClick: () => {
          const a = document.createElement("a");
          a.href = src;
          a.download = "";
          document.body.appendChild(a);
          a.click();
          a.remove();
        },
      });
    }
    items.push({
      label: "Toggle Fullscreen",
      checked: Boolean(document.fullscreenElement && document.fullscreenElement === video),
      onClick: () => toggleFullscreenOn(video),
    });
  }

  if (inModal) {
    items.push({ label: "Close Preview", onClick: () => closeMediaPreviewModal() });
  }

  return items;
}

function buildHooksMenu() {
  return [
    { header: "FX HOOKS" },
    { label: "Zero All Hooks", onClick: () => zeroAllHooks() },
    {
      label: "Randomize Hooks",
      onClick: () => {
        pushHistory();
        loadHooksIntoUI(buildRandomHooks());
        markSelectedSegmentCustom();
      },
    },
    {
      label: "Chaos Hooks",
      onClick: () => {
        pushHistory();
        loadHooksIntoUI(buildChaosHooks());
        markSelectedSegmentCustom();
      },
    },
    { sep: true },
    { label: "Toggle Live FX", checked: Boolean(state.liveFx), onClick: triggerLiveFxToggle },
  ];
}

function buildInspectorMenu() {
  const selType = state.selection?.type;
  const clip = getSelectedItem();
  const items = [{ header: "INSPECTOR" }];

  if ((selType === "v1" || selType === "v2") && clip) {
    items.push({
      label: "Crop Video\u2026",
      kbd: "C",
      onClick: () => enterCropMode(selType, clip.id),
    });
    if (hasCrop(clip)) {
      items.push({
        label: "Reset Crop",
        onClick: () => {
          pushHistory();
          resetClipCrop(clip);
          syncCropOverlay();
          emit("render:all");
          scheduleAutosave();
        },
      });
    }
    items.push(
      { label: "Split at Playhead", kbd: "S", onClick: () => splitAtPlayhead() },
      { label: "Duplicate", kbd: "Ctrl+D", onClick: () => duplicateSelected() },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    );
    return items;
  }

  if (isAudioTrack(selType) && clip) {
    items.push(
      { label: "Split at Playhead", kbd: "S", onClick: () => splitAtPlayhead() },
      { label: "Duplicate", kbd: "Ctrl+D", onClick: () => duplicateSelected() },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    );
    return items;
  }

  return buildDefaultMenu();
}

function buildDefaultMenu() {
  return [
    { header: "CORRU" },
    { label: state.isPlaying ? "Pause" : "Play", kbd: "Space", onClick: () => togglePlayPause() },
    { label: "Undo", kbd: "Ctrl+Z", disabled: undoStack.length === 0, onClick: () => undo() },
    { label: "Redo", kbd: "Ctrl+Y", disabled: redoStack.length === 0, onClick: () => redo() },
    { sep: true },
    {
      label: "Save Project",
      kbd: "Ctrl+S",
      onClick: () => el("save-project-btn")?.click(),
    },
    { label: "Upload Media\u2026", onClick: () => el("upload-btn")?.click() },
    { label: "Toggle Live FX", checked: Boolean(state.liveFx), onClick: triggerLiveFxToggle },
    {
      label: "Close Gaps",
      onClick: () => {
        const btn = el("nle-close-gaps-btn") || el("v1-close-gaps-btn");
        if (btn) btn.click();
      },
    },
    { sep: true },
    { label: "Reload", kbd: "Ctrl+R", onClick: () => window.location.reload() },
  ];
}

function buildMenuForTarget(target) {
  if (!(target instanceof Element)) return buildDefaultMenu();

  const editable = isEditableTextTarget(target);
  if (editable) return buildTextInputMenu(editable);

  if (target.closest("#media-preview-modal, .media-preview-modal, #media-preview-video, #output-video")) {
    return buildVideoModalMenu(target);
  }

  if (target.closest("#sequence-canvas, #crop-overlay, .player-wrap, #ab-compare-overlay, #source-player-card")) {
    return buildPlayerMenu();
  }

  const binItem = target.closest(".media-bin-item");
  if (binItem) {
    const menu = buildMediaBinItemMenu(binItem);
    if (menu) return menu;
  }

  if (target.closest("#media-bin")) {
    return buildMediaBinMenu();
  }

  if (target.closest(".slider-card, #hook-sliders")) {
    return buildHooksMenu();
  }

  if (target.closest("#nle-inspector, .nle-inspector")) {
    return buildInspectorMenu();
  }

  return buildDefaultMenu();
}

let initialized = false;

export function initAppContextMenus() {
  if (initialized) return;
  initialized = true;

  document.addEventListener("contextmenu", (e) => {
    if (e.defaultPrevented) return;
    if (e.target instanceof Element && e.target.closest("#nle-tracks-inner")) return;
    e.preventDefault();
    const items = buildMenuForTarget(e.target);
    if (items && items.length > 0) {
      openContextMenu(e.clientX, e.clientY, items);
    }
  });
}
