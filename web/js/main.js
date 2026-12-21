/**
 * Application entry point: wires all Stage 2A & 2B ES modules, menubar dropdowns,
 * 6 accent themes, Friendly Names, ELF & Codec controls, drag-drop upload, and init().
 */

import { el, round2, formatBytes, setStatus, showToast, showConfirm } from "./dom.js";
import { on } from "./bus.js";
import {
  state,
  SNAP_STORAGE_KEY,
  LIVE_FX_STORAGE_KEY,
  normalizeClipSpeed,
  isAudioTrack,
  v1EffDur,
  sortV1,
  undo,
  redo,
  pushHistory,
  updateHistoryButtons,
  clearSequence,
  loadState,
  loadAutosave,
  scheduleAutosave,
  setAutosaveReady,
} from "./state.js";
import {
  renderHookCards,
  applyHookFilter,
  updateRangePct,
  updateHooksTargetUI,
  updateFriendlyLabels,
  saveFriendlyNamesPref,
  flushPendingHooksUI,
  zeroAllHooks,
  buildRandomHooks,
  buildChaosHooks,
  loadHooksIntoUI,
  markSelectedSegmentCustom,
  applyPreset,
  syncHooksUI,
  setHelpSearch,
  setHelpHookCategory,
  applyHelpFilter,
} from "./hooks.js";
import {
  renderKeybindsEditor,
  resetAllKeybinds,
  setupKeyboardShortcuts,
  registerKeybindActions,
} from "./keybinds.js";
import {
  getPreviewMediaItem,
  closeMediaPreviewModal,
  initMediaBinControls,
  renderMediaBin,
  uploadFiles,
  saveCurrentProject,
  promptAndSaveProject,
  saveProjectAs,
  exportCurrentProjectJson,
  importProjectFile,
  loadProjectsList,
} from "./projects.js";
import {
  initCropOverlay,
  enterCropMode,
  exitCropMode,
  toggleCropModeForSelection,
  syncCropOverlay,
} from "./cropOverlay.js";
import {
  runTranscode,
  sanitizeOutput,
  resetLibs,
} from "./jobs.js";
import {
  syncAllTracksToPlayhead,
  renderPreviewFrame,
  togglePlayPause,
  updatePlayheadUI,
  seekSequenceTo,
  toggleSyncAB,
  toggleLoop,
  setupSequenceCanvasDrag,
  setupTransportAndVideos,
} from "./playback.js";
import {
  setTimelineZoom,
  renderV2Track,
  renderFxTrack,
  renderTimeline,
} from "./timeline/render.js";
import {
  addV1Clip,
  addV2Clip,
  addAudioClip,
  splitAtPlayhead,
  getJoinableNeighbor,
  joinSelectedClip,
  autoYtpChop,
  toggleMoshSeam,
  toggleReverseSelected,
  toggleMuteSelected,
  toggleFlipHSelected,
  toggleFlipVSelected,
  addYtpMarkerAt,
  deleteYtpMarkerAtPlayhead,
  jumpToYtpMarker,
  applyYtpSnippetAtPlayhead,
  expandV1Repeats,
  jumpToV1Clip,
  jumpToCurrentItemEdge,
  selectItem,
  duplicateSelected,
  deleteSelected,
  hideSnapLine,
  hideDragTooltip,
  clearDropGhosts,
  closeContextMenu,
  setupTimelineInteractions,
} from "./timeline/interactions.js";
import { initAppContextMenus } from "./appContextMenu.js";
import {
  addFxSegment,
  closeFxDurationModal,
  upsertV2KeyframeAtPlayhead,
  updateV2KeyframeControlsState,
  syncV2InspectorToPlayhead,
  renderV2Inspector,
  renderFxInspector,
  renderInspector,
  renderYtpDock,
  bindInspectorEvents,
} from "./inspector/inspector.js";
import {
  applyAccent,
  openThemeModal,
  closeThemeModal,
  setupThemeUI,
} from "./theme.js";

let elfSliderDragPushed = false;

function applySnapState(enabled, persist = true, notify = false) {
  state.snap = Boolean(enabled);
  const btn = el("nle-snap-btn");
  if (btn) {
    btn.classList.toggle("active", state.snap);
    btn.setAttribute("aria-pressed", String(state.snap));
  }
  if (persist) {
    try {
      localStorage.setItem(SNAP_STORAGE_KEY, String(state.snap));
    } catch {
      // Ignore storage errors
    }
  }
  if (notify) {
    showToast(state.snap ? "Snap enabled" : "Snap disabled");
  }
}

function applyLiveFxState(enabled, persist = true) {
  state.liveFx = Boolean(enabled);
  const btn = el("transport-live-fx-btn");
  if (btn) {
    btn.classList.toggle("active", state.liveFx);
    btn.setAttribute("aria-pressed", String(state.liveFx));
  }
  if (persist) {
    try {
      localStorage.setItem(LIVE_FX_STORAGE_KEY, String(state.liveFx));
    } catch {
      // Ignore storage errors
    }
  }
}

function addYtpMarkerWithRange(t = state.playheadSec) {
  addYtpMarkerAt(t);
  const useKfEl = el("ytp-use-kf-range");
  if (useKfEl && state.ytpMarkers.length >= 2) {
    useKfEl.checked = true;
  }
  renderYtpDock();
}

function deleteYtpMarkerFromPlayhead() {
  const deleted = deleteYtpMarkerAtPlayhead();
  if (!deleted) return false;
  if (state.ytpMarkers.length < 2) {
    const useKfEl = el("ytp-use-kf-range");
    if (useKfEl) useKfEl.checked = false;
  }
  renderYtpDock();
  return true;
}

function expandTargetV1Repeats() {
  const sel = state.selection?.type === "v1"
    ? state.v1.find((c) => c.id === state.selection.id)
    : null;
  const clip = sel || state.v1.find((c) => {
    const start = Math.max(0, Number(c.timeline_start) || 0);
    const passes = (c.pingpong ? 2 : 1) * Math.max(1, Math.round(Number(c.repeat) || 1));
    const dur = (((Number(c.out_sec) || 0) - (Number(c.in_sec) || 0)) / normalizeClipSpeed(c.speed)) * passes;
    return state.playheadSec >= start - 0.02 && state.playheadSec <= start + dur + 0.02;
  }) || state.v1[0] || null;
  if (clip) expandV1Repeats(clip.id);
}

function closeAllMenus() {
  document.querySelectorAll(".menu-item.open").forEach((item) => {
    item.classList.remove("open");
    const trig = item.querySelector(".menu-trigger");
    if (trig) trig.setAttribute("aria-expanded", "false");
  });
}

function openMenu(item) {
  closeAllMenus();
  item.classList.add("open");
  const trig = item.querySelector(".menu-trigger");
  if (trig) trig.setAttribute("aria-expanded", "true");
}

function isAnyMenuOpen() {
  return Boolean(document.querySelector(".menu-item.open"));
}

function toggleLogDrawer() {
  const det = el("log-details");
  if (!det) return;
  if (state.activeTab !== "output") {
    switchTab("output");
    det.open = true;
  } else {
    det.open = !det.open;
  }
  const btn = el("log-toggle-btn");
  if (btn) btn.classList.toggle("active", state.activeTab === "output" && det.open);
}

export function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-content").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "output") {
    const readyBadge = el("output-ready-badge");
    if (readyBadge) readyBadge.classList.add("hidden");
  }
  let playLabel = state.isPlaying ? "Pause" : "Play";
  if (tabName === "output") {
    const outVid = el("output-video");
    playLabel = outVid && !outVid.paused && !outVid.ended ? "Pause" : "Play";
  }
  const playBtn = el("transport-play-btn");
  if (playBtn) playBtn.textContent = playLabel;
  const outPlayBtn = el("output-play-btn");
  if (outPlayBtn) {
    const outVid = el("output-video");
    outPlayBtn.textContent = outVid && !outVid.paused && !outVid.ended ? "Pause" : "Play";
  }
  if (tabName === "transcode") {
    renderPreviewFrame();
    syncCropOverlay();
  } else {
    if (state.cropMode) exitCropMode();
    if (tabName === "projects") {
      loadProjectsList();
    }
  }
}

export function switchDockTab(dockName) {
  document.querySelectorAll("#dock-tabs .dock-tab").forEach((btn) => {
    const active = btn.dataset.dock === dockName;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll(".dock-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `dock-${dockName}`);
  });
  if (dockName === "hooks") {
    flushPendingHooksUI();
  } else if (dockName === "ytp") {
    renderYtpDock();
  }
}

export function updateJoinButtonState() {
  const joinBtn = el("nle-join-btn");
  if (!joinBtn) return;
  const { type, id } = state.selection || {};
  const isClip = (type === "v1" || type === "v2" || isAudioTrack(type)) && id != null;
  if (!isClip) {
    joinBtn.disabled = true;
    joinBtn.title = "Select a clip to join with next contiguous clip (J)";
    return;
  }
  const joinInfo = getJoinableNeighbor(type, id, "next");
  joinBtn.disabled = !joinInfo.canJoin;
  joinBtn.title = joinInfo.canJoin
    ? "Join selected clip with next contiguous clip (J)"
    : (joinInfo.reason || "Cannot join with next clip");
}

export function renderAll() {
  renderMediaBin();
  renderTimeline();
  renderInspector();
  updateJoinButtonState();
  updateHooksTargetUI();
  syncAllTracksToPlayhead(state.isPlaying, true);
  renderPreviewFrame();
  syncCropOverlay();
  scheduleAutosave();
}

function handleMenuAction(action) {
  switch (action) {
    case "upload-media":
      el("upload-input")?.click();
      break;
    case "save-project":
      promptAndSaveProject();
      break;
    case "save-project-as":
      saveProjectAs();
      break;
    case "open-projects":
      switchTab("projects");
      break;
    case "import-project":
      el("import-project-input")?.click();
      break;
    case "export-project":
      exportCurrentProjectJson();
      break;
    case "clear-sequence": {
      const hasContent =
        state.v1.length > 0 ||
        state.v2.length > 0 ||
        state.a1.length > 0 ||
        state.a2.length > 0 ||
        state.a3.length > 0 ||
        state.segments.length > 0 ||
        state.fxTracks.some((t) => Array.isArray(t.keyframes) && t.keyframes.length > 0);
      if (hasContent) {
        showConfirm({
          title: "Clear Sequence",
          message: "Remove all clips, FX segments, and keyframes from the current sequence?",
          confirmText: "Clear",
          danger: true,
        }).then((ok) => {
          if (!ok) return;
          clearSequence({ syncHooksUI, renderAll });
          showToast("Sequence cleared", "ok");
        });
      } else {
        clearSequence({ syncHooksUI, renderAll });
      }
      break;
    }
    case "download-output": {
      const dl = el("download-link");
      if (dl && !dl.classList.contains("hidden") && dl.href) {
        dl.click();
      }
      break;
    }
    case "reset-libs":
      showConfirm({
        title: "Reset Libraries",
        message: "Restore all patched FFmpeg libraries to their original binaries?",
        confirmText: "Reset",
        danger: true,
      }).then((ok) => {
        if (ok) resetLibs();
      });
      break;
    case "undo":
      undo();
      break;
    case "redo":
      redo();
      break;
    case "split-at-playhead":
    case "split-fx":
      splitAtPlayhead();
      break;
    case "join-next":
      joinSelectedClip("next");
      break;
    case "mosh-seam":
      toggleMoshSeam();
      break;
    case "duplicate-selected":
      duplicateSelected();
      break;
    case "delete-selected":
      deleteSelected(false);
      break;
    case "zero-hooks":
      zeroAllHooks();
      break;
    case "randomize-hooks":
      pushHistory();
      loadHooksIntoUI(buildRandomHooks());
      markSelectedSegmentCustom();
      break;
    case "chaos-hooks":
      pushHistory();
      loadHooksIntoUI(buildChaosHooks());
      markSelectedSegmentCustom();
      break;
    case "add-v1":
      if (state.selectedMediaPath) addV1Clip(state.selectedMediaPath);
      break;
    case "add-v2":
      if (state.selectedMediaPath) addV2Clip(state.selectedMediaPath, state.playheadSec);
      break;
    case "add-a1":
      if (state.selectedMediaPath) addAudioClip("a1", state.selectedMediaPath, state.playheadSec);
      break;
    case "add-fx":
      addFxSegment();
      break;
    case "auto-ytp-chop":
      autoYtpChop(state.selection.type === "v1" ? state.selection.id : null);
      break;
    case "toggle-sync":
      toggleSyncAB();
      break;
    case "toggle-loop":
      toggleLoop();
      break;
    case "toggle-friendly":
      state.friendlyNames = !state.friendlyNames;
      saveFriendlyNamesPref(state.friendlyNames);
      updateFriendlyLabels();
      break;
    case "toggle-log":
      toggleLogDrawer();
      break;
    case "open-keybinds":
    case "open-help":
      switchTab("help");
      break;
    case "open-theme":
      openThemeModal();
      break;
    default:
      break;
  }
}

function setupMenubar() {
  const items = document.querySelectorAll(".menu-item");
  items.forEach((item) => {
    const trig = item.querySelector(".menu-trigger");
    if (!trig) return;
    trig.addEventListener("click", (e) => {
      e.stopPropagation();
      const wasOpen = item.classList.contains("open");
      if (wasOpen) closeAllMenus();
      else openMenu(item);
    });
    item.addEventListener("mouseenter", () => {
      if (isAnyMenuOpen() && !item.classList.contains("open")) {
        openMenu(item);
      }
    });
  });

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#menubar")) {
      closeAllMenus();
    }
  });

  document.querySelectorAll(".menu-action[data-action]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const action = btn.dataset.action;
      closeAllMenus();
      handleMenuAction(action);
    });
  });

  document.querySelectorAll("#menubar .accent-swatch[data-accent]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      applyAccent(btn.dataset.accent);
    });
  });
}

function wireEventBus() {
  on("render:all", renderAll);
  on("render:mediaBin", renderMediaBin);
  on("render:timeline", renderTimeline);
  on("render:fxTrack", renderFxTrack);
  on("render:v2Track", renderV2Track);
  on("render:inspector", () => {
    renderInspector();
    updateJoinButtonState();
  });
  on("render:fxInspector", renderFxInspector);
  on("render:v2Inspector", (clip) => renderV2Inspector(clip));
  on("render:ytpDock", renderYtpDock);
  on("render:preview", renderPreviewFrame);
  on("crop:change", () => {
    renderInspector();
    renderTimeline();
    renderPreviewFrame();
    syncCropOverlay();
  });

  on("tab:switch", (tabName) => switchTab(tabName));
  on("dock:switch", (dockName) => switchDockTab(dockName));
  on("menus:close", closeAllMenus);
  on("livefx:set", ({ enabled, persist = true } = {}) => applyLiveFxState(enabled, persist));

  on("playhead:seek", (t) => seekSequenceTo(t));
  on("playhead:update", updatePlayheadUI);

  on("v2:syncToPlayhead", syncV2InspectorToPlayhead);
  on("v2:upsertKeyframe", ({ clip, patch } = {}) => upsertV2KeyframeAtPlayhead(clip, patch));
  on("v2:updateKeyframeControls", (clip) => updateV2KeyframeControlsState(clip));

  on("fx:addSegment", (anchorSec) => addFxSegment(anchorSec));

  on("clip:addV1", ({ path, duration } = {}) => addV1Clip(path, duration));
  on("clip:addV2", ({ path, timelineStart, duration } = {}) => addV2Clip(path, timelineStart, duration));
  on("clip:addAudio", ({ track, path, timelineStart, duration } = {}) => addAudioClip(track, path, timelineStart, duration));
  on("clip:select", ({ type, id } = {}) => {
    selectItem(type, id);
    if (state.cropMode) {
      if ((type === "v1" || type === "v2") && id != null) {
        if (state.cropMode.track !== type || state.cropMode.id !== id) {
          enterCropMode(type, id);
        }
      } else {
        exitCropMode();
      }
    }
  });

  on("drag:cleanup", () => {
    clearDropGhosts();
    hideSnapLine();
    hideDragTooltip();
  });

  registerKeybindActions({
    togglePlayPause,
    seekSequenceTo,
    jumpToCurrentItemEdge,
    jumpToV1Clip,
    splitAtPlayhead,
    joinSelectedClip,
    closeV1Gaps: () => {
      if (state.v1.length === 0) return;
      pushHistory();
      sortV1();
      let cursor = 0;
      for (const c of state.v1) {
        c.timeline_start = round2(cursor);
        cursor += v1EffDur(c);
      }
      renderAll();
    },
    toggleMoshSeam,
    toggleReverseSelected,
    toggleMuteSelected,
    toggleFlipHSelected,
    toggleFlipVSelected,
    addFxSegment,
    selectGlobalFx: () => {
      selectItem(null, null);
      switchDockTab("hooks");
    },
    addYtpMarkerAt: (t) => addYtpMarkerWithRange(t),
    deleteYtpMarkerAtPlayhead: deleteYtpMarkerFromPlayhead,
    jumpToYtpMarker,
    applyYtpSnippetAtPlayhead: (mode) => {
      const winVal = Number(el("ytp-window-input")?.value);
      applyYtpSnippetAtPlayhead(mode, Number.isFinite(winVal) && winVal > 0 ? winVal : 0.25);
    },
    expandV1Repeats: expandTargetV1Repeats,
    toggleLoop,
    toggleLiveFx: () => {
      applyLiveFxState(!state.liveFx);
      renderPreviewFrame();
    },
    toggleSyncAB,
    toggleSnap: () => applySnapState(!state.snap, true, true),
    adjustTimelineZoom: (factor) => setTimelineZoom(state.zoom * factor),
    resetTimelineZoom: () => {
      setTimelineZoom(1.0);
      renderTimeline();
    },
    promptAndSaveProject,
    saveProjectAs,
    duplicateSelected,
    deleteSelected,
    runTranscode,
    switchTab,
    switchDockTab,
    closeFxDurationModal,
    closeMediaPreviewModal,
    closeThemeModal: () => closeThemeModal(true),
    closeAllMenus,
    closeContextMenu,
  });
}

export async function init() {
  wireEventBus();
  setupThemeUI();
  setupMenubar();
  bindInspectorEvents();
  setupTimelineInteractions();
  initAppContextMenus();
  setupTransportAndVideos();
  setupSequenceCanvasDrag();
  initMediaBinControls();
  initCropOverlay();
  renderKeybindsEditor();

  el("reset-keybinds-btn")?.addEventListener("click", () => {
    resetAllKeybinds();
    applyHelpFilter();
  });
  setupKeyboardShortcuts();

  window.addEventListener("keydown", (e) => {
    const target = e.target;
    const isEditable =
      target instanceof HTMLElement &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);
    if (isEditable) return;

    if (state.cropMode && (e.key === "Escape" || e.key === "Enter")) {
      e.preventDefault();
      e.stopPropagation();
      exitCropMode();
      return;
    }

    if (
      (e.key === "c" || e.key === "C") &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !e.shiftKey &&
      (state.selection?.type === "v1" || state.selection?.type === "v2") &&
      state.selection?.id != null
    ) {
      e.preventDefault();
      e.stopPropagation();
      toggleCropModeForSelection();
    }
  }, true);

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll("#dock-tabs .dock-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchDockTab(btn.dataset.dock));
  });

  el("log-toggle-btn")?.addEventListener("click", toggleLogDrawer);
  el("log-details")?.addEventListener("toggle", () => {
    const det = el("log-details");
    const btn = el("log-toggle-btn");
    if (det && btn) btn.classList.toggle("active", state.activeTab === "output" && det.open);
  });

  el("upload-btn")?.addEventListener("click", () => el("upload-input")?.click());
  el("upload-input")?.addEventListener("change", async (e) => {
    const files = e.target.files;
    if (files && files.length > 0) await uploadFiles(files);
    e.target.value = "";
  });

  const mediaBin = el("media-bin");
  if (mediaBin) {
    mediaBin.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || state.draggingMedia) return;
      const hasFiles = Array.from(e.dataTransfer.types || []).includes("Files");
      if (!hasFiles) return;
      e.preventDefault();
      mediaBin.classList.add("drag-over");
    });
    mediaBin.addEventListener("dragleave", (e) => {
      if (!mediaBin.contains(e.relatedTarget)) {
        mediaBin.classList.remove("drag-over");
      }
    });
    mediaBin.addEventListener("drop", async (e) => {
      mediaBin.classList.remove("drag-over");
      if (state.draggingMedia || e.dataTransfer?.getData("application/x-corru-media")) return;
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        await uploadFiles(files);
      }
    });
  }

  el("run-transcode-btn")?.addEventListener("click", runTranscode);
  el("output-sanitize-btn")?.addEventListener("click", sanitizeOutput);

  // Timeline toolbar buttons
  el("nle-undo-btn")?.addEventListener("click", undo);
  el("nle-redo-btn")?.addEventListener("click", redo);
  el("nle-add-v1-btn")?.addEventListener("click", () => {
    if (state.selectedMediaPath) addV1Clip(state.selectedMediaPath);
  });
  el("nle-add-v2-btn")?.addEventListener("click", () => {
    if (state.selectedMediaPath) addV2Clip(state.selectedMediaPath, state.playheadSec);
  });
  el("nle-add-a1-btn")?.addEventListener("click", () => {
    if (state.selectedMediaPath) addAudioClip("a1", state.selectedMediaPath, state.playheadSec);
  });
  el("nle-split-btn")?.addEventListener("click", splitAtPlayhead);
  el("nle-join-btn")?.addEventListener("click", () => joinSelectedClip("next"));
  el("nle-mosh-seam-btn")?.addEventListener("click", toggleMoshSeam);
  el("nle-global-btn")?.addEventListener("click", () => {
    selectItem(null, null);
    switchDockTab("hooks");
  });
  el("hooks-done-btn")?.addEventListener("click", () => selectItem(null, null));
  el("nle-add-fx-btn")?.addEventListener("click", () => addFxSegment());
  el("nle-add-ytp-kf-btn")?.addEventListener("click", () => addYtpMarkerWithRange(state.playheadSec));

  el("media-preview-close-btn")?.addEventListener("click", closeMediaPreviewModal);
  el("media-preview-modal")?.addEventListener("click", (e) => {
    if (e.target === el("media-preview-modal")) closeMediaPreviewModal();
  });
  el("media-preview-add-v1")?.addEventListener("click", () => {
    const item = getPreviewMediaItem();
    if (!item) return;
    addV1Clip(item.path);
    closeMediaPreviewModal();
  });
  el("media-preview-add-v2")?.addEventListener("click", () => {
    const item = getPreviewMediaItem();
    if (!item) return;
    addV2Clip(item.path, state.playheadSec);
    closeMediaPreviewModal();
  });
  el("media-preview-add-a1")?.addEventListener("click", () => {
    const item = getPreviewMediaItem();
    if (!item) return;
    addAudioClip("a1", item.path, state.playheadSec);
    closeMediaPreviewModal();
  });

  el("nle-clear-fx-btn")?.addEventListener("click", async () => {
    if (state.segments.length === 0) return;
    const ok = await showConfirm({
      title: "Clear FX",
      message: "Remove all FX segments?",
      confirmText: "Clear FX",
      danger: true,
    });
    if (!ok) return;
    pushHistory();
    state.segments = [];
    if (state.selection.type === "fx") state.selection = { type: null, id: null };
    if (state.selectedKeyframe?.kind === "fx") state.selectedKeyframe = null;
    syncHooksUI(state.globalHooks);
    renderAll();
    showToast("FX cleared", "ok");
  });

  // Timeline snap & zoom controls
  applySnapState(state.snap, false);
  el("nle-snap-btn")?.addEventListener("click", () => applySnapState(!state.snap, true, true));
  el("nle-zoom-out-btn")?.addEventListener("click", () => setTimelineZoom(state.zoom / 1.25));
  el("nle-zoom-in-btn")?.addEventListener("click", () => setTimelineZoom(state.zoom * 1.25));
  el("nle-zoom-fit-btn")?.addEventListener("click", () => setTimelineZoom(1.0));

  // Projects tab controls
  el("save-project-btn")?.addEventListener("click", () => saveCurrentProject());
  el("save-project-as-btn")?.addEventListener("click", () => saveProjectAs());
  el("refresh-projects-btn")?.addEventListener("click", loadProjectsList);
  el("import-project-btn")?.addEventListener("click", () => el("import-project-input")?.click());
  el("import-project-input")?.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) await importProjectFile(file);
    e.target.value = "";
  });

  // Codec & ELF + Hook rack controls
  el("preset-select")?.addEventListener("change", () => applyPreset(el("preset-select").value));
  const elfInt = el("elf-intensity-input");
  if (elfInt) {
    updateRangePct(elfInt);
    elfInt.addEventListener("pointerdown", () => {
      elfSliderDragPushed = false;
    });
    elfInt.addEventListener("input", () => {
      if (!elfSliderDragPushed) {
        pushHistory();
        elfSliderDragPushed = true;
      }
      if (el("elf-intensity-val")) el("elf-intensity-val").textContent = Number(elfInt.value).toFixed(2);
      updateRangePct(elfInt);
      scheduleAutosave();
    });
    elfInt.addEventListener("dblclick", () => {
      pushHistory();
      elfInt.value = "0.25";
      if (el("elf-intensity-val")) el("elf-intensity-val").textContent = "0.25";
      updateRangePct(elfInt);
      scheduleAutosave();
      showToast("ELF Intensity reset to 0.25");
    });
  }
  el("codec-select")?.addEventListener("change", () => scheduleAutosave());
  el("elf-mode-select")?.addEventListener("change", () => scheduleAutosave());
  el("seed-input")?.addEventListener("input", () => {
    scheduleAutosave();
    renderPreviewFrame();
  });
  el("seed-input")?.addEventListener("change", () => scheduleAutosave());
  el("use-hooks-input")?.addEventListener("change", () => {
    scheduleAutosave();
    renderPreviewFrame();
  });
  el("sanitize-output-input")?.addEventListener("change", () => scheduleAutosave());
  el("elf-libs-list")?.addEventListener("change", () => scheduleAutosave());

  el("zero-hooks-btn")?.addEventListener("click", zeroAllHooks);
  el("randomize-btn")?.addEventListener("click", () => {
    pushHistory();
    loadHooksIntoUI(buildRandomHooks());
    markSelectedSegmentCustom();
  });
  el("chaos-btn")?.addEventListener("click", () => {
    pushHistory();
    loadHooksIntoUI(buildChaosHooks());
    markSelectedSegmentCustom();
  });

  document.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".filter-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.hookFilter = btn.dataset.filter;
      applyHookFilter();
    });
  });

  el("hook-search")?.addEventListener("input", (e) => {
    state.hookSearch = e.target.value;
    applyHookFilter();
  });

  document.querySelectorAll(".help-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".help-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      const target = el(btn.dataset.helpTarget);
      if (target) {
        target.classList.remove("hidden");
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  });

  const helpSearchInput = el("help-search-input");
  helpSearchInput?.addEventListener("input", (e) => {
    setHelpSearch(e.target.value);
  });
  helpSearchInput?.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && helpSearchInput.value) {
      e.preventDefault();
      e.stopPropagation();
      helpSearchInput.value = "";
      setHelpSearch("");
    }
  });

  el("help-search-clear")?.addEventListener("click", () => {
    if (helpSearchInput) {
      helpSearchInput.value = "";
      helpSearchInput.focus();
    }
    setHelpSearch("");
  });

  document.querySelectorAll(".help-hook-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".help-hook-pill").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      setHelpHookCategory(btn.dataset.helpHookFilter || "all");
    });
  });

  const [stateData, autosaveData] = await Promise.all([
    fetch("/api/state").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("/api/autosave", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  await loadState(stateData);
  renderHookCards();
  await loadAutosave(autosaveData);
  updateHistoryButtons();
  renderAll();
  setAutosaveReady(true);
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", init);
}
