/**
 * Application entry point: wires all Stage 2A & 2B ES modules, menubar dropdowns,
 * 6 accent themes, Friendly Names, ELF & Codec controls, drag-drop upload, and init().
 */

import { el, formatBytes, setStatus } from "./dom.js";
import {
  state,
  isAudioTrack,
  undo,
  redo,
  pushHistory,
  updateHistoryButtons,
  clearSequence,
  loadState,
  loadAutosave,
  scheduleAutosave,
  setAutosaveReady,
  registerStateCallbacks,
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
  registerHooksCallbacks,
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
  renderMediaBin,
  handleUpload,
  uploadFiles,
  saveCurrentProject,
  promptAndSaveProject,
  exportCurrentProjectJson,
  importProjectFile,
  loadProjectsList,
  registerProjectCallbacks,
} from "./projects.js";
import {
  runTranscode,
  sanitizeOutput,
  registerJobCallbacks,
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
  registerPlaybackCallbacks,
} from "./playback.js";
import {
  setTimelineZoom,
  renderV2Track,
  renderFxTrack,
  renderTimeline,
  registerRenderCallbacks,
} from "./timeline/render.js";
import {
  addV1Clip,
  addV2Clip,
  addAudioClip,
  splitAtPlayhead,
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
  setupTimelineInteractions,
  registerInteractionCallbacks,
} from "./timeline/interactions.js";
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
  registerInspectorCallbacks,
} from "./inspector.js";

const ACCENT_STORAGE_KEY = "corru_accent";
const SNAP_STORAGE_KEY = "corru_snap";
const LIVE_FX_STORAGE_KEY = "corru_live_fx";
const ACCENT_PRESETS = new Set(["cyan", "amber", "crimson", "emerald", "violet", "grey"]);

let elfSliderDragPushed = false;

function loadAccentPref() {
  try {
    const val = localStorage.getItem(ACCENT_STORAGE_KEY);
    return ACCENT_PRESETS.has(val) ? val : "cyan";
  } catch {
    return "cyan";
  }
}

function applyAccent(name, persist = true) {
  const accent = ACCENT_PRESETS.has(name) ? name : "cyan";
  document.documentElement.dataset.accent = accent;
  document.querySelectorAll(".accent-swatch[data-accent]").forEach((btn) => {
    const active = btn.dataset.accent === accent;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
  if (persist) {
    try {
      localStorage.setItem(ACCENT_STORAGE_KEY, accent);
    } catch {
      // Ignore storage errors
    }
  }
}

function applySnapState(enabled, persist = true) {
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
    const dur = (((Number(c.out_sec) || 0) - (Number(c.in_sec) || 0)) / Math.max(0.25, Number(c.speed) || 1)) * passes;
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
    const readyDot = el("output-ready-dot");
    if (readyDot) readyDot.classList.add("hidden");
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
  } else if (tabName === "projects") {
    loadProjectsList();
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

export function renderAll() {
  renderMediaBin();
  renderTimeline();
  renderInspector();
  updateHooksTargetUI();
  syncAllTracksToPlayhead(state.isPlaying, true);
  renderPreviewFrame();
  scheduleAutosave();
}

function setBusy(isBusy, label = "idle") {
  state.busy = isBusy;
  if (el("run-transcode-btn")) el("run-transcode-btn").disabled = isBusy;
  if (el("upload-btn")) el("upload-btn").disabled = isBusy;
  if (el("output-sanitize-btn")) el("output-sanitize-btn").disabled = isBusy;
  if (label) setStatus(label, isBusy ? "busy" : "");
}

async function resetLibs() {
  setBusy(true, "resetting");
  try {
    const res = await fetch("/api/reset", { method: "POST" });
    const data = await res.json();
    if (el("log-output")) {
      el("log-output").textContent = [data.stdout, data.stderr].filter(Boolean).join("\n") || "work/patched/ restored.";
    }
    setStatus(data.ok ? "ok" : "failed", data.ok ? "ok" : "err");
  } catch (err) {
    if (el("log-output")) el("log-output").textContent = String(err);
    setStatus("error", "err");
  } finally {
    setBusy(false, "");
  }
}

function handleMenuAction(action) {
  switch (action) {
    case "upload-media":
      el("upload-input")?.click();
      break;
    case "save-project":
      promptAndSaveProject();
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
    case "clear-sequence":
      clearSequence({ syncHooksUI, renderAll });
      break;
    case "download-output": {
      const dl = el("download-link");
      if (dl && !dl.classList.contains("hidden") && dl.href) {
        dl.click();
      }
      break;
    }
    case "reset-libs":
      resetLibs();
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

  document.querySelectorAll(".accent-swatch[data-accent]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      applyAccent(btn.dataset.accent);
    });
  });
}

function wireModuleCallbacks() {
  registerStateCallbacks({
    renderAll,
    renderMediaBin,
    addV1Clip,
    switchTab,
  });

  registerHooksCallbacks({
    renderFxTrack,
    renderFxInspector,
    renderInspector,
    renderPreviewFrame,
    seekSequenceTo,
    closeAllMenus,
  });

  registerProjectCallbacks({
    addV1Clip,
    addV2Clip,
    addAudioClip,
    clearDropGhosts,
    hideSnapLine,
    hideDragTooltip,
    renderAll,
    switchTab,
  });

  registerJobCallbacks({
    switchTab,
  });

  registerKeybindActions({
    togglePlayPause,
    seekSequenceTo,
    jumpToCurrentItemEdge,
    jumpToV1Clip,
    splitAtPlayhead,
    toggleMoshSeam,
    toggleReverseSelected,
    toggleMuteSelected,
    toggleFlipHSelected,
    toggleFlipVSelected,
    addFxSegment,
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
    toggleSnap: () => applySnapState(!state.snap),
    adjustTimelineZoom: (factor) => setTimelineZoom(state.zoom * factor),
    promptAndSaveProject,
    duplicateSelected,
    deleteSelected,
    runTranscode,
    switchTab,
    switchDockTab,
    closeFxDurationModal,
    closeMediaPreviewModal,
    closeAllMenus,
  });

  registerPlaybackCallbacks({
    selectItem,
    renderTimeline,
    renderV2Track,
    renderInspector,
    renderYtpDock,
    syncV2InspectorToPlayhead,
    upsertV2KeyframeAtPlayhead,
    updateV2KeyframeControlsState,
    applyLiveFxState,
    handleUpload,
    uploadFiles,
  });

  registerRenderCallbacks({
    updatePlayheadUI,
  });

  registerInteractionCallbacks({
    renderAll,
    renderInspector,
    renderV2Inspector,
    renderFxInspector,
    syncV2InspectorToPlayhead,
    upsertV2KeyframeAtPlayhead,
    addFxSegment,
    switchDockTab,
    closeAllMenus,
    applyLiveFxState,
    handleUpload,
    uploadFiles,
  });

  registerInspectorCallbacks({
    renderAll,
    switchDockTab,
  });
}

export async function init() {
  wireModuleCallbacks();
  applyAccent(loadAccentPref(), false);
  setupMenubar();
  renderHookCards();
  bindInspectorEvents();
  setupTimelineInteractions();
  setupTransportAndVideos();
  setupSequenceCanvasDrag();
  renderKeybindsEditor();

  el("reset-keybinds-btn")?.addEventListener("click", resetAllKeybinds);
  setupKeyboardShortcuts();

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

  el("nle-clear-fx-btn")?.addEventListener("click", () => {
    if (state.segments.length === 0 && state.globalKeyframes.length === 0) return;
    pushHistory();
    state.segments = [];
    state.globalKeyframes = [];
    if (state.selection.type === "fx") state.selection = { type: null, id: null };
    syncHooksUI(state.globalHooks);
    renderAll();
  });

  // Timeline snap & zoom controls
  applySnapState(state.snap, false);
  el("nle-snap-btn")?.addEventListener("click", () => applySnapState(!state.snap));
  el("nle-zoom-out-btn")?.addEventListener("click", () => setTimelineZoom(state.zoom / 1.25));
  el("nle-zoom-in-btn")?.addEventListener("click", () => setTimelineZoom(state.zoom * 1.25));
  el("nle-zoom-fit-btn")?.addEventListener("click", () => setTimelineZoom(1.0));

  // Projects tab controls
  el("save-project-btn")?.addEventListener("click", () => saveCurrentProject());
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

  await loadState();
  await loadAutosave();
  updateHistoryButtons();
  renderAll();
  setAutosaveReady(true);
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", init);
}
