/**
 * Customizable keyboard shortcuts, localStorage persistence,
 * Help tab keybind editor UI, and global keydown handler.
 */

import { el } from "./dom.js";
import { state, totalDuration, undo, redo } from "./state.js";
import {
  addOrUpdateGlobalKeyframe,
  deleteGlobalKeyframeAtPlayhead,
  jumpToGlobalKeyframe,
  toggleAutoGlobalKeyframe,
  stepActiveFxTrack,
  addFxTrack,
  deleteFxTrack,
  getActiveFxTrack,
} from "./hooks.js";

export const KEYBINDS_STORAGE_KEY = "corru_keybinds";

export const KEYBIND_DEFS = [
  { id: "play_pause", label: "Play / Pause", defaultCombo: "Space" },
  { id: "step_back", label: "Step -1 frame", defaultCombo: "ArrowLeft" },
  { id: "step_fwd", label: "Step +1 frame", defaultCombo: "ArrowRight" },
  { id: "step_back_10", label: "Step -10 frames", defaultCombo: "Shift+ArrowLeft" },
  { id: "step_fwd_10", label: "Step +10 frames", defaultCombo: "Shift+ArrowRight" },
  { id: "jump_back", label: "Jump -1s", defaultCombo: "PageUp" },
  { id: "jump_fwd", label: "Jump +1s", defaultCombo: "PageDown" },
  { id: "goto_start", label: "Jump to Start", defaultCombo: "Home" },
  { id: "goto_end", label: "Jump to End", defaultCombo: "End" },
  { id: "item_start", label: "Jump to Item Start", defaultCombo: "Shift+Home" },
  { id: "item_end", label: "Jump to Item End", defaultCombo: "Shift+End" },
  { id: "prev_clip", label: "Previous V1 Clip", defaultCombo: "BracketLeft" },
  { id: "next_clip", label: "Next V1 Clip", defaultCombo: "BracketRight" },
  { id: "prev_fx_track", label: "Previous FX Track", defaultCombo: "ArrowUp" },
  { id: "next_fx_track", label: "Next FX Track", defaultCombo: "ArrowDown" },
  { id: "add_fx_track", label: "Add FX Track", defaultCombo: "Shift+Equal" },
  { id: "delete_fx_track", label: "Delete Active FX Track", defaultCombo: "Shift+Minus" },
  { id: "split", label: "Split at Playhead", defaultCombo: "KeyS" },
  { id: "join_next", label: "Join with Next", defaultCombo: "KeyJ" },
  { id: "join_prev", label: "Join with Previous", defaultCombo: "Shift+KeyJ" },
  { id: "close_gaps", label: "Close V1 Gaps", defaultCombo: "KeyC" },
  { id: "mosh_seam", label: "Toggle Datamosh Seam", defaultCombo: "KeyM" },
  { id: "reverse", label: "Toggle Reverse", defaultCombo: "KeyR" },
  { id: "mute", label: "Toggle Mute", defaultCombo: "KeyU" },
  { id: "flip_h", label: "Toggle Flip H", defaultCombo: "KeyH" },
  { id: "add_fx", label: "Add FX Segment", defaultCombo: "KeyF" },
  { id: "select_global_fx", label: "Select Global FX", defaultCombo: "KeyG" },
  { id: "add_keyframe", label: "Add Global Keyframe", defaultCombo: "KeyK" },
  { id: "delete_keyframe", label: "Delete Keyframe at Playhead", defaultCombo: "Shift+KeyK" },
  { id: "prev_keyframe", label: "Previous Global Keyframe", defaultCombo: "Ctrl+BracketLeft" },
  { id: "next_keyframe", label: "Next Global Keyframe", defaultCombo: "Ctrl+BracketRight" },
  { id: "toggle_auto_keyframe", label: "Toggle Auto-Key", defaultCombo: "KeyA" },
  { id: "add_ytp_marker", label: "Add YTP Keyframe", defaultCombo: "KeyY" },
  { id: "del_ytp_marker", label: "Delete YTP Keyframe at Playhead", defaultCombo: "Shift+KeyY" },
  { id: "prev_ytp_marker", label: "Previous YTP Keyframe", defaultCombo: "Alt+BracketLeft" },
  { id: "next_ytp_marker", label: "Next YTP Keyframe", defaultCombo: "Alt+BracketRight" },
  { id: "ytp_pingpong", label: "YTP Ping-Pong (kA->kB / Snippet)", defaultCombo: "KeyP" },
  { id: "ytp_stutter3", label: "YTP Stutter x3 (kA->kB / Snippet)", defaultCombo: "KeyT" },
  { id: "ytp_earrape", label: "YTP Earrape (kA->kB / Snippet)", defaultCombo: "KeyE" },
  { id: "ytp_expand", label: "Expand Repeats into Clips", defaultCombo: "Shift+KeyE" },
  { id: "toggle_loop", label: "Toggle Loop Playback", defaultCombo: "KeyL" },
  { id: "toggle_live_fx", label: "Toggle Live-FX Preview", defaultCombo: "Shift+KeyF" },
  { id: "toggle_sync_ab", label: "Toggle Sync A/B Compare", defaultCombo: "KeyB" },
  { id: "toggle_snap", label: "Toggle Timeline Snap", defaultCombo: "KeyN" },
  { id: "toggle_flip_v", label: "Toggle Flip V", defaultCombo: "KeyV" },
  { id: "zoom_in", label: "Timeline Zoom In", defaultCombo: "Equal" },
  { id: "zoom_out", label: "Timeline Zoom Out", defaultCombo: "Minus" },
  { id: "zoom_reset", label: "Reset Timeline Zoom", defaultCombo: "Digit0" },
  { id: "save_project", label: "Save Project", defaultCombo: "Ctrl+KeyS" },
  { id: "save_project_as", label: "Save Project As", defaultCombo: "Ctrl+Shift+KeyS" },
  { id: "dock_inspector", label: "Dock: Inspector", defaultCombo: "Digit1" },
  { id: "dock_hooks", label: "Dock: Hooks", defaultCombo: "Digit2" },
  { id: "dock_elf", label: "Dock: ELF & Codec", defaultCombo: "Digit3" },
  { id: "dock_ytp", label: "Dock: YTP", defaultCombo: "Digit4" },
  { id: "duplicate", label: "Duplicate Selected", defaultCombo: "Ctrl+KeyD" },
  { id: "delete", label: "Delete Selected", defaultCombo: "Delete" },
  { id: "ripple_delete", label: "Ripple Delete V1", defaultCombo: "Shift+Delete" },
  { id: "undo", label: "Undo", defaultCombo: "Ctrl+KeyZ" },
  { id: "redo", label: "Redo", defaultCombo: "Ctrl+Shift+KeyZ" },
  { id: "render", label: "Render / Transcode", defaultCombo: "Ctrl+Enter" },
  { id: "help", label: "Toggle Reference", defaultCombo: "Shift+Slash" },
];

let listeningKeybindId = null;

const actionCallbacks = {
  togglePlayPause: () => {},
  seekSequenceTo: () => {},
  jumpToCurrentItemEdge: () => {},
  jumpToV1Clip: () => {},
  splitAtPlayhead: () => {},
  joinSelectedClip: () => {},
  closeV1Gaps: () => {},
  toggleMoshSeam: () => {},
  toggleReverseSelected: () => {},
  toggleMuteSelected: () => {},
  toggleFlipHSelected: () => {},
  toggleFlipVSelected: () => {},
  addFxSegment: () => {},
  selectGlobalFx: () => {},
  addYtpMarkerAt: () => {},
  deleteYtpMarkerAtPlayhead: () => {},
  jumpToYtpMarker: () => {},
  applyYtpSnippetAtPlayhead: () => {},
  expandV1Repeats: () => {},
  toggleLoop: () => {},
  toggleLiveFx: () => {},
  toggleSyncAB: () => {},
  toggleSnap: () => {},
  adjustTimelineZoom: () => {},
  resetTimelineZoom: () => {},
  promptAndSaveProject: () => {},
  saveProjectAs: () => {},
  duplicateSelected: () => {},
  deleteSelected: () => {},
  runTranscode: () => {},
  switchTab: () => {},
  switchDockTab: () => {},
  closeFxDurationModal: () => {},
  closeMediaPreviewModal: () => {},
  closeThemeModal: () => {},
  closeAllMenus: () => {},
};

export function registerKeybindActions(cbs) {
  Object.assign(actionCallbacks, cbs);
}

export function loadKeybindOverrides() {
  const validIds = new Set(KEYBIND_DEFS.map((d) => d.id));
  try {
    const raw = localStorage.getItem(KEYBINDS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (validIds.has(k) && typeof v === "string") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveKeybindOverrides(overrides) {
  try {
    if (!overrides || Object.keys(overrides).length === 0) {
      localStorage.removeItem(KEYBINDS_STORAGE_KEY);
    } else {
      localStorage.setItem(KEYBINDS_STORAGE_KEY, JSON.stringify(overrides));
    }
  } catch {
    // Ignore storage quota/access errors
  }
}

export function getKeybindCombo(id, overrides = loadKeybindOverrides()) {
  if (Object.prototype.hasOwnProperty.call(overrides, id)) {
    return overrides[id];
  }
  const def = KEYBIND_DEFS.find((d) => d.id === id);
  return def ? def.defaultCombo : "";
}

export function eventToCombo(e) {
  if (!e || !e.code) return "";
  if (
    e.code === "ControlLeft" ||
    e.code === "ControlRight" ||
    e.code === "ShiftLeft" ||
    e.code === "ShiftRight" ||
    e.code === "AltLeft" ||
    e.code === "AltRight" ||
    e.code === "MetaLeft" ||
    e.code === "MetaRight"
  ) {
    return "";
  }
  const parts = [];
  if (e.ctrlKey || e.metaKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  parts.push(e.code);
  return parts.join("+");
}

const KEY_CODE_LABELS = {
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  ArrowDown: "Down",
  BracketLeft: "[",
  BracketRight: "]",
  Slash: "/",
  Backslash: "\\",
  Comma: ",",
  Period: ".",
  Semicolon: ";",
  Quote: "'",
  Minus: "-",
  Equal: "+",
  Backquote: "`",
  Space: "Space",
  Enter: "Enter",
  Delete: "Del",
  Backspace: "Backspace",
  PageUp: "PgUp",
  PageDown: "PgDn",
  Home: "Home",
  End: "End",
  Tab: "Tab",
};

export function formatKeyCode(code) {
  if (!code) return "";
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return KEY_CODE_LABELS[code] || code;
}

export function formatCombo(combo) {
  if (!combo) return "Unbound";
  return combo
    .split("+")
    .map((part) => (part === "Ctrl" || part === "Alt" || part === "Shift" ? part : formatKeyCode(part)))
    .join("+");
}

export function setKeybindCombo(id, combo) {
  const def = KEYBIND_DEFS.find((d) => d.id === id);
  if (!def) return;
  const overrides = loadKeybindOverrides();
  if (combo === def.defaultCombo) {
    delete overrides[id];
  } else {
    overrides[id] = combo;
  }
  if (combo) {
    for (const other of KEYBIND_DEFS) {
      if (other.id === id) continue;
      if (getKeybindCombo(other.id, overrides) === combo) {
        overrides[other.id] = "";
      }
    }
  }
  saveKeybindOverrides(overrides);
}

export function resetKeybindCombo(id) {
  const def = KEYBIND_DEFS.find((d) => d.id === id);
  if (!def) return;
  const overrides = loadKeybindOverrides();
  delete overrides[id];
  for (const other of KEYBIND_DEFS) {
    if (other.id === id) continue;
    if (getKeybindCombo(other.id, overrides) === def.defaultCombo) {
      overrides[other.id] = "";
    }
  }
  saveKeybindOverrides(overrides);
}

export function resetAllKeybinds() {
  listeningKeybindId = null;
  saveKeybindOverrides({});
  renderKeybindsEditor();
}

export function renderKeybindsEditor() {
  const container = el("keybinds-editor");
  if (!container) return;
  const overrides = loadKeybindOverrides();
  container.innerHTML = "";

  for (const def of KEYBIND_DEFS) {
    const combo = getKeybindCombo(def.id, overrides);
    const isListening = listeningKeybindId === def.id;
    const isCustomized = combo !== def.defaultCombo;

    const row = document.createElement("div");
    row.className = "kbd-row";

    const labelEl = document.createElement("span");
    labelEl.className = "kbd-label";
    labelEl.textContent = def.label;

    const actionsEl = document.createElement("div");
    actionsEl.className = "kbd-actions";

    const bindBtn = document.createElement("button");
    bindBtn.type = "button";
    bindBtn.className = "kbd-bind-btn";
    if (isListening) bindBtn.classList.add("listening");
    else if (!combo) bindBtn.classList.add("unbound");
    bindBtn.dataset.keybindId = def.id;
    bindBtn.textContent = isListening ? "Press key..." : formatCombo(combo);
    bindBtn.addEventListener("click", () => {
      listeningKeybindId = listeningKeybindId === def.id ? null : def.id;
      renderKeybindsEditor();
    });
    actionsEl.appendChild(bindBtn);

    if (isCustomized) {
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "kbd-reset-btn";
      resetBtn.title = `Reset to ${formatCombo(def.defaultCombo)}`;
      resetBtn.textContent = "\u21BA";
      resetBtn.addEventListener("click", () => {
        if (listeningKeybindId === def.id) listeningKeybindId = null;
        resetKeybindCombo(def.id);
        renderKeybindsEditor();
      });
      actionsEl.appendChild(resetBtn);
    }

    row.appendChild(labelEl);
    row.appendChild(actionsEl);
    container.appendChild(row);
  }
}

export function runKeybindAction(actionId) {
  switch (actionId) {
    case "play_pause":
      actionCallbacks.togglePlayPause();
      break;
    case "step_back":
      actionCallbacks.seekSequenceTo(state.playheadSec - 1 / 30);
      break;
    case "step_fwd":
      actionCallbacks.seekSequenceTo(state.playheadSec + 1 / 30);
      break;
    case "step_back_10":
      actionCallbacks.seekSequenceTo(state.playheadSec - 10 / 30);
      break;
    case "step_fwd_10":
      actionCallbacks.seekSequenceTo(state.playheadSec + 10 / 30);
      break;
    case "jump_back":
      actionCallbacks.seekSequenceTo(state.playheadSec - 1.0);
      break;
    case "jump_fwd":
      actionCallbacks.seekSequenceTo(state.playheadSec + 1.0);
      break;
    case "goto_start":
      actionCallbacks.seekSequenceTo(0);
      break;
    case "goto_end":
      actionCallbacks.seekSequenceTo(totalDuration());
      break;
    case "item_start":
      actionCallbacks.jumpToCurrentItemEdge("start");
      break;
    case "item_end":
      actionCallbacks.jumpToCurrentItemEdge("end");
      break;
    case "prev_clip":
      actionCallbacks.jumpToV1Clip(-1);
      break;
    case "next_clip":
      actionCallbacks.jumpToV1Clip(1);
      break;
    case "prev_fx_track":
      stepActiveFxTrack(-1);
      break;
    case "next_fx_track":
      stepActiveFxTrack(1);
      break;
    case "add_fx_track":
      addFxTrack();
      return true;
    case "delete_fx_track": {
      const tr = getActiveFxTrack();
      if (tr) deleteFxTrack(tr.id);
      return true;
    }
    case "split":
      actionCallbacks.splitAtPlayhead();
      break;
    case "join_next":
      actionCallbacks.joinSelectedClip("next");
      break;
    case "join_prev":
      actionCallbacks.joinSelectedClip("prev");
      break;
    case "close_gaps":
      actionCallbacks.closeV1Gaps();
      break;
    case "mosh_seam":
      actionCallbacks.toggleMoshSeam();
      break;
    case "reverse":
      actionCallbacks.toggleReverseSelected();
      break;
    case "mute":
      actionCallbacks.toggleMuteSelected();
      break;
    case "flip_h":
      actionCallbacks.toggleFlipHSelected();
      break;
    case "toggle_flip_v":
      actionCallbacks.toggleFlipVSelected();
      break;
    case "add_fx":
      actionCallbacks.addFxSegment();
      break;
    case "select_global_fx":
      actionCallbacks.selectGlobalFx();
      break;
    case "add_keyframe":
      addOrUpdateGlobalKeyframe();
      break;
    case "delete_keyframe":
      deleteGlobalKeyframeAtPlayhead();
      break;
    case "prev_keyframe":
      jumpToGlobalKeyframe(-1);
      break;
    case "next_keyframe":
      jumpToGlobalKeyframe(1);
      break;
    case "toggle_auto_keyframe":
      toggleAutoGlobalKeyframe();
      return true;
    case "add_ytp_marker":
      actionCallbacks.addYtpMarkerAt(state.playheadSec);
      break;
    case "del_ytp_marker":
      actionCallbacks.deleteYtpMarkerAtPlayhead();
      break;
    case "prev_ytp_marker":
      actionCallbacks.jumpToYtpMarker(-1);
      break;
    case "next_ytp_marker":
      actionCallbacks.jumpToYtpMarker(1);
      break;
    case "ytp_pingpong":
      actionCallbacks.applyYtpSnippetAtPlayhead("pingpong");
      break;
    case "ytp_stutter3":
      actionCallbacks.applyYtpSnippetAtPlayhead("stutter3");
      break;
    case "ytp_earrape":
      actionCallbacks.applyYtpSnippetAtPlayhead("earrape");
      break;
    case "ytp_expand":
      actionCallbacks.expandV1Repeats();
      break;
    case "toggle_loop":
      actionCallbacks.toggleLoop();
      break;
    case "toggle_live_fx":
      actionCallbacks.toggleLiveFx();
      break;
    case "toggle_sync_ab":
      actionCallbacks.toggleSyncAB();
      break;
    case "toggle_snap":
      actionCallbacks.toggleSnap();
      break;
    case "zoom_in":
      actionCallbacks.adjustTimelineZoom(1.25);
      break;
    case "zoom_out":
      actionCallbacks.adjustTimelineZoom(1 / 1.25);
      break;
    case "zoom_reset":
      actionCallbacks.resetTimelineZoom();
      break;
    case "save_project":
      actionCallbacks.promptAndSaveProject();
      break;
    case "save_project_as":
      actionCallbacks.saveProjectAs?.();
      return true;
    case "dock_inspector":
      actionCallbacks.switchDockTab("inspector");
      break;
    case "dock_hooks":
      actionCallbacks.switchDockTab("hooks");
      break;
    case "dock_elf":
      actionCallbacks.switchDockTab("elf");
      break;
    case "dock_ytp":
      actionCallbacks.switchDockTab("ytp");
      break;
    case "duplicate":
      actionCallbacks.duplicateSelected();
      break;
    case "delete":
      actionCallbacks.deleteSelected(false);
      break;
    case "ripple_delete":
      actionCallbacks.deleteSelected(true);
      break;
    case "undo":
      undo();
      break;
    case "redo":
      redo();
      break;
    case "render": {
      const btn = el("run-transcode-btn");
      if (!btn || !btn.disabled) actionCallbacks.runTranscode();
      break;
    }
    case "help": {
      const tabHelp = el("tab-help");
      const helpActive = Boolean(tabHelp && tabHelp.classList.contains("active"));
      actionCallbacks.switchTab(helpActive ? "transcode" : "help");
      break;
    }
    default:
      break;
  }
}

export function setupKeyboardShortcuts() {
  const TEXT_INPUT_TYPES = new Set(["text", "search", "number", "email", "password", "url"]);
  const HISTORY_COMBOS = new Set(["Ctrl+KeyZ", "Ctrl+Shift+KeyZ", "Ctrl+KeyY"]);

  window.addEventListener(
    "keydown",
    (e) => {
      if (listeningKeybindId) {
        e.preventDefault();
        e.stopPropagation();
        if (e.code === "Escape") {
          listeningKeybindId = null;
          renderKeybindsEditor();
          return;
        }
        const newCombo = eventToCombo(e);
        if (!newCombo) return;
        const targetId = listeningKeybindId;
        listeningKeybindId = null;
        setKeybindCombo(targetId, newCombo);
        renderKeybindsEditor();
        return;
      }

      const openModal = document.querySelector(".modal-backdrop:not(.hidden)");
      if (openModal) {
        if (e.key === "Escape") {
          if (openModal.id === "fx-duration-modal") {
            e.preventDefault();
            e.stopPropagation();
            actionCallbacks.closeFxDurationModal?.();
          } else if (openModal.id === "media-preview-modal") {
            e.preventDefault();
            e.stopPropagation();
            actionCallbacks.closeMediaPreviewModal?.();
          } else if (openModal.id === "theme-modal") {
            e.preventDefault();
            e.stopPropagation();
            actionCallbacks.closeThemeModal?.();
          }
        }
        return;
      }

      if (e.key === "Escape") {
        actionCallbacks.closeAllMenus?.();
        actionCallbacks.closeContextMenu?.();
        return;
      }

      const combo = eventToCombo(e);
      if (!combo) return;

      const target = e.target;
      const isHiddenTarget = Boolean(target && target.closest?.(".hidden"));
      const tag = !isHiddenTarget && target && target.tagName ? target.tagName.toUpperCase() : "";
      const inputType = tag === "INPUT" ? String(target.type || "text").toLowerCase() : "";
      const isRangeInput = tag === "INPUT" && inputType === "range";
      const isArrowKey =
        e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown";
      if (isRangeInput && isArrowKey) return;
      const isTextInput =
        !isHiddenTarget &&
        (tag === "TEXTAREA" ||
          (tag === "INPUT" && TEXT_INPUT_TYPES.has(inputType)) ||
          Boolean(target && target.isContentEditable));
      const isBlockedControl = !isHiddenTarget && (isTextInput || tag === "SELECT");

      if (isBlockedControl) {
        const allowCtrlEnter = combo === "Ctrl+Enter";
        const allowCtrlSave = combo === "Ctrl+KeyS" || combo === "Ctrl+Shift+KeyS";
        const allowHistory = HISTORY_COMBOS.has(combo) && !isTextInput;
        if (!allowCtrlEnter && !allowCtrlSave && !allowHistory) {
          return;
        }
      }

      const overrides = loadKeybindOverrides();
      let matchedId = null;
      for (const def of KEYBIND_DEFS) {
        if (getKeybindCombo(def.id, overrides) === combo) {
          matchedId = def.id;
          break;
        }
      }

      if (!matchedId) {
        if (combo === "Backspace" && getKeybindCombo("delete", overrides) === "Delete") {
          matchedId = "delete";
        } else if (combo === "Shift+Backspace" && getKeybindCombo("ripple_delete", overrides) === "Shift+Delete") {
          matchedId = "ripple_delete";
        } else if (combo === "Ctrl+KeyY" && getKeybindCombo("redo", overrides) === "Ctrl+Shift+KeyZ") {
          matchedId = "redo";
        }
      }

      if (!matchedId) return;
      e.preventDefault();
      e.stopPropagation();
      runKeybindAction(matchedId);
    },
    { capture: true },
  );
}
