/**
 * Timeline context menu builder and popup positioning.
 */

import { el, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  undoStack,
  redoStack,
  undo,
  redo,
  MIN_CLIP_LEN,
  MIN_SEG_LEN,
  AUDIO_TRACKS,
  VALID_EASES,
  EASE_LABELS,
  isAudioTrack,
  getAudioTrackArray,
  normalizeEase,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  v1ClipEnd,
  sortV1,
  totalDuration,
  getTimelineDuration,
  cloneHooks,
  cloneV2Keyframes,
  sortKeyframes,
  interpolateGlobalKeyframes,
  pushHistory,
  scheduleAutosave,
} from "../state.js";
import {
  HOOK_DEFS,
  getSelectedFxSegment,
  deleteFxRamp,
  renameFxRamp,
  syncHooksUI,
  updateHooksTargetUI,
  syncSlidersToPlayhead,
  addOrUpdateGlobalKeyframe,
  deleteGlobalKeyframeAtPlayhead,
  upsertGlobalKeyframeAt,
  updateGlobalKeyframeControlsState,
  zeroAllHooks,
  buildRandomHooks,
  buildChaosHooks,
  loadHooksIntoUI,
  markSelectedSegmentCustom,
} from "../hooks.js";
import { getV1ClipWindow, seekSequenceTo, syncAllTracksToPlayhead, renderPreviewFrame } from "../playback.js";
import { sortSegments, renderRuler, renderV2Track, renderFxTrack } from "./render.js";
import { addYtpMarkerAt, deleteYtpMarker, autoYtpChop, expandV1Repeats } from "./ytpActions.js";
import {
  addV1Clip,
  addV2Clip,
  addAudioClip,
  splitClipAtTime,
  splitAtPlayhead,
  getJoinableNeighbor,
  joinClipWithNeighbor,
  toggleReverseSelected,
  toggleMuteSelected,
  toggleFlipHSelected,
  toggleFlipVSelected,
  toggleMoshSeam,
  selectItem,
  duplicateSelected,
  deleteSelected,
} from "./interactions.js";

export function closeContextMenu() {
  const menu = el("nle-context-menu");
  if (!menu) return;
  menu.classList.add("hidden");
  menu.innerHTML = "";
}

export function openContextMenu(x, y, items) {
  const menu = el("nle-context-menu");
  if (!menu || !items || items.length === 0) return;
  emit("menus:close");
  menu.innerHTML = "";
  for (const item of items) {
    if (item.sep) {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      sep.setAttribute("role", "separator");
      menu.appendChild(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ctx-item";
    btn.setAttribute("role", "menuitem");
    if (item.danger) btn.classList.add("ctx-danger");
    if (item.disabled) btn.disabled = true;

    const labelSpan = document.createElement("span");
    labelSpan.textContent = item.checked ? `\u2713 ${item.label}` : item.label;
    btn.appendChild(labelSpan);

    if (item.kbd) {
      const kbd = document.createElement("kbd");
      kbd.className = "ctx-kbd";
      kbd.textContent = item.kbd;
      btn.appendChild(kbd);
    }

    btn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      closeContextMenu();
      if (item.onClick) item.onClick();
    });
    menu.appendChild(btn);
  }

  menu.style.left = "0px";
  menu.style.top = "0px";
  menu.classList.remove("hidden");

  const pad = 6;
  const rect = menu.getBoundingClientRect();
  const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

export function buildNleContextMenuItems(e, clickSec) {
  const ytpPin = e.target.closest(".ytp-marker-pin");
  if (ytpPin) {
    const kfId = Number(ytpPin.dataset.ytpKfId);
    const marker = (state.ytpMarkers || []).find((m) => m.id === kfId);
    if (!marker) return [];
    return [
      { label: `Jump Here (${marker.t.toFixed(2)}s)`, onClick: () => seekSequenceTo(marker.t) },
      { sep: true },
      {
        label: "Delete YTP Keyframe",
        danger: true,
        onClick: () => deleteYtpMarker(marker.id),
      },
    ];
  }

  const rulerEl = e.target.closest("#nle-ruler");
  if (rulerEl) {
    return [
      { label: `Seek Here (${clickSec.toFixed(2)}s)`, onClick: () => seekSequenceTo(clickSec) },
      {
        label: "Add YTP Keyframe",
        kbd: "Y",
        onClick: () => addYtpMarkerAt(clickSec),
      },
    ];
  }

  const v2KfEl = e.target.closest(".v2-kf-diamond");
  if (v2KfEl) {
    const v2Id = Number(v2KfEl.dataset.v2Id);
    const kfT = Number(v2KfEl.dataset.v2KfT);
    const clip = state.v2.find((c) => c.id === v2Id);
    const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - kfT) <= 0.02);
    if (!clip || !kf) return [];
    const clipStart = Math.max(0, Number(clip.timeline_start) || 0);
    const curEase = normalizeEase(kf.ease);
    return [
      { label: "Jump Here", onClick: () => seekSequenceTo(round2(clipStart + kf.t)) },
      {
        label: "Duplicate to Playhead",
        onClick: () => {
          pushHistory();
          emit("v2:upsertKeyframe", {
            clip,
            patch: {
              x: kf.x,
              y: kf.y,
              opacity: kf.opacity,
              ease: kf.ease,
            },
          });
          renderV2Track();
          emit("v2:syncToPlayhead");
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
      { sep: true },
      ...VALID_EASES.map((mode) => ({
        label: `Ease: ${EASE_LABELS[mode]}`,
        checked: curEase === mode,
        onClick: () => {
          pushHistory();
          kf.ease = mode;
          state.defaultV2Ease = mode;
          renderV2Track();
          emit("v2:syncToPlayhead");
          renderPreviewFrame();
          scheduleAutosave();
        },
      })),
      { sep: true },
      {
        label: "Delete Keyframe",
        danger: true,
        onClick: () => {
          const idx = clip.keyframes.indexOf(kf);
          if (idx < 0) return;
          pushHistory();
          clip.keyframes.splice(idx, 1);
          renderV2Track();
          emit("render:v2Inspector", clip);
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
    ];
  }

  const rampKfEl = e.target.closest(".ramp-kf-diamond");
  if (rampKfEl) {
    const rampId = Number(rampKfEl.dataset.rampId);
    const kfT = Number(rampKfEl.dataset.kfT);
    const ramp = Array.isArray(state.fxRamps) ? state.fxRamps.find((r) => r.id === rampId) : null;
    const kfs = ramp && Array.isArray(ramp.keyframes) ? ramp.keyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - kfT) <= 0.02);
    if (!ramp || !kf) return [];
    const curEase = normalizeEase(kf.ease);
    return [
      { label: "Jump Here", onClick: () => seekSequenceTo(kf.t) },
      {
        label: "Duplicate to Playhead",
        onClick: () => {
          pushHistory();
          const dur = Math.max(0, totalDuration());
          const t = round2(clamp(state.playheadSec, 0, dur));
          const values = { ...(kf.values || {}) };
          const existing = kfs.find((k) => Math.abs(k.t - t) <= 0.05);
          if (existing) {
            existing.values = values;
            existing.ease = normalizeEase(kf.ease);
          } else {
            kfs.push({ t, ease: normalizeEase(kf.ease), values });
            sortKeyframes(kfs);
          }
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
      { sep: true },
      ...VALID_EASES.map((mode) => ({
        label: `Ease: ${EASE_LABELS[mode]}`,
        checked: curEase === mode,
        onClick: () => {
          pushHistory();
          kf.ease = mode;
          state.defaultGlobalEase = mode;
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      })),
      { sep: true },
      {
        label: "Delete Keyframe",
        danger: true,
        onClick: () => {
          const idx = kfs.indexOf(kf);
          if (idx < 0) return;
          pushHistory();
          kfs.splice(idx, 1);
          if (
            state.selectedKeyframe &&
            state.selectedKeyframe.kind === "ramp" &&
            state.selectedKeyframe.rampId === ramp.id &&
            Math.abs(state.selectedKeyframe.t - kf.t) <= 0.02
          ) {
            state.selectedKeyframe = null;
          }
          syncSlidersToPlayhead();
          renderFxTrack();
          updateGlobalKeyframeControlsState();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
    ];
  }

  const kfEl = e.target.closest(".fx-kf-diamond");
  if (kfEl) {
    const kfT = Number(kfEl.dataset.kfT);
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    const kf = kfs.find((k) => Math.abs(k.t - kfT) <= 0.02);
    if (!kf) return [];
    const curEase = normalizeEase(kf.ease);
    return [
      { label: "Jump Here", onClick: () => seekSequenceTo(kf.t) },
      {
        label: "Duplicate to Playhead",
        onClick: () => {
          pushHistory();
          upsertGlobalKeyframeAt(state.playheadSec, kf.hooks, kf.ease);
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
      { sep: true },
      ...VALID_EASES.map((mode) => ({
        label: `Ease: ${EASE_LABELS[mode]}`,
        checked: curEase === mode,
        onClick: () => {
          pushHistory();
          kf.ease = mode;
          state.defaultGlobalEase = mode;
          renderFxTrack();
          syncSlidersToPlayhead();
          renderPreviewFrame();
          scheduleAutosave();
        },
      })),
      { sep: true },
      {
        label: "Delete Keyframe",
        danger: true,
        onClick: () => {
          const idx = state.globalKeyframes.indexOf(kf);
          if (idx < 0) return;
          pushHistory();
          state.globalKeyframes.splice(idx, 1);
          if (state.globalKeyframes.length === 0) {
            if (!getSelectedFxSegment()) syncHooksUI(state.globalHooks);
          } else {
            syncSlidersToPlayhead();
          }
          renderFxTrack();
          updateGlobalKeyframeControlsState();
          renderPreviewFrame();
          scheduleAutosave();
        },
      },
    ];
  }

  const seamBtn = e.target.closest(".nle-seam-btn, .nle-cut-seam");
  if (seamBtn) {
    const seamId = Number(seamBtn.dataset.seamId);
    const clip = state.v1.find((c) => c.id === seamId);
    if (!clip) return [];
    selectItem("seam", seamId);
    return [
      {
        label: "Toggle Datamosh",
        kbd: "M",
        checked: Boolean(clip.mosh_after),
        onClick: () => toggleMoshSeam(),
      },
      { sep: true },
      ...[0.35, 0.75, 1.0].map((val) => ({
        label: `Bloom ${val.toFixed(2)}`,
        checked: Math.abs((clip.bloom ?? 0.75) - val) < 0.01,
        onClick: () => {
          pushHistory();
          clip.bloom = val;
          emit("render:all");
        },
      })),
    ];
  }

  const clipEl = e.target.closest("[data-clip-track]");
  if (clipEl) {
    const trackType = clipEl.dataset.clipTrack;
    const clipId = Number(clipEl.dataset.clipId);
    const list = trackType === "v1" ? state.v1 : trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
    const clip = list.find((c) => c.id === clipId);
    if (!clip) return [];
    selectItem(trackType, clipId);

    let winStart = Math.max(0, clip.timeline_start || 0);
    let eff = 0;
    if (trackType === "v1") {
      const win = getV1ClipWindow(clip.id);
      if (win) {
        winStart = win.start;
        eff = win.end - win.start;
      }
    } else if (trackType === "v2") {
      eff = v2EffDur(clip);
    } else {
      eff = a1EffDur(clip);
    }
    const canSplit = clickSec > winStart + MIN_CLIP_LEN && clickSec < winStart + eff - MIN_CLIP_LEN;
    const nextJoin = getJoinableNeighbor(trackType, clip.id, "next");
    const prevJoin = getJoinableNeighbor(trackType, clip.id, "prev");

    const items = [
      {
        label: `Split at ${clickSec.toFixed(2)}s`,
        kbd: "S",
        disabled: !canSplit,
        onClick: () => splitClipAtTime(trackType, clip, clickSec),
      },
      {
        label: "Join with Next",
        kbd: "J",
        disabled: !nextJoin.canJoin,
        onClick: () => joinClipWithNeighbor(trackType, clip.id, "next"),
      },
      {
        label: "Join with Previous",
        disabled: !prevJoin.canJoin,
        onClick: () => joinClipWithNeighbor(trackType, clip.id, "prev"),
      },
      { label: "Duplicate", kbd: "Ctrl+D", onClick: () => duplicateSelected() },
      { label: "Reverse", kbd: "R", checked: Boolean(clip.reverse), onClick: () => toggleReverseSelected() },
      { sep: true },
      ...[0.5, 1, 2].map((spd) => ({
        label: `Speed ${spd}\u00D7`,
        checked: Math.abs((clip.speed || 1) - spd) < 0.01,
        onClick: () => {
          pushHistory();
          clip.speed = spd;
          emit("render:all");
        },
      })),
    ];

    if (trackType === "v1" || trackType === "v2") {
      items.push(
        { sep: true },
        {
          label: "Flip H",
          checked: Boolean(clip.flip_h),
          onClick: () => {
            pushHistory();
            clip.flip_h = !clip.flip_h;
            emit("render:all");
          },
        },
        {
          label: clip.mute ? "Unmute" : "Mute",
          onClick: () => {
            pushHistory();
            clip.mute = !clip.mute;
            emit("render:all");
          },
        },
      );
    } else if (isAudioTrack(trackType)) {
      items.push(
        { sep: true },
        {
          label: clip.mute ? "Unmute" : "Mute",
          onClick: () => {
            pushHistory();
            clip.mute = !clip.mute;
            emit("render:all");
          },
        },
      );
    }

    if (trackType === "v1") {
      items.push(
        { sep: true },
        { label: "Toggle Datamosh Seam", kbd: "M", onClick: () => toggleMoshSeam() },
        { label: "Add YTP Keyframe", kbd: "Y", onClick: () => addYtpMarkerAt(clickSec) },
        { label: "Auto-YTP Chop", onClick: () => autoYtpChop(clip.id) },
      );
      if ((Number(clip.repeat) || 1) > 1 || clip.pingpong) {
        items.push({ label: "Expand Repeats into Clips", onClick: () => expandV1Repeats(clip.id) });
      }
    }

    items.push(
      { sep: true },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    );
    if (trackType === "v1") {
      items.push({ label: "Ripple Delete", danger: true, onClick: () => deleteSelected(true) });
    }
    return items;
  }

  const segEl = e.target.closest(".nle-segment");
  if (segEl) {
    const segId = Number(segEl.dataset.segId);
    const seg = state.segments.find((s) => s.id === segId);
    if (!seg) return [];
    selectItem("fx", segId);
    const canSplitFx = clickSec > seg.start + MIN_SEG_LEN && clickSec < seg.end - MIN_SEG_LEN;
    return [
      {
        label: `Split FX at ${clickSec.toFixed(2)}s`,
        kbd: "S",
        disabled: !canSplitFx,
        onClick: () => {
          pushHistory();
          const splitT = round2(clickSec);
          const right = {
            id: state.nextId++,
            start: splitT,
            end: seg.end,
            mode: seg.mode,
            fade_in: seg.fade_in || 0,
            fade_out: seg.fade_out || 0,
            hooks: cloneHooks(seg.hooks),
          };
          seg.end = splitT;
          state.segments.push(right);
          sortSegments();
          selectItem("fx", right.id);
          emit("render:all");
        },
      },
      {
        label: "Toggle Clean",
        checked: seg.mode === "none",
        onClick: () => {
          pushHistory();
          seg.mode = seg.mode === "none" ? "custom" : "none";
          emit("render:fxInspector");
          renderFxTrack();
          updateHooksTargetUI();
        },
      },
      { sep: true },
      { label: "Zero Hooks", onClick: () => zeroAllHooks() },
      {
        label: "Randomize",
        onClick: () => {
          pushHistory();
          loadHooksIntoUI(buildRandomHooks());
          markSelectedSegmentCustom();
        },
      },
      {
        label: "Chaos",
        onClick: () => {
          pushHistory();
          loadHooksIntoUI(buildChaosHooks());
          markSelectedSegmentCustom();
        },
      },
      { sep: true },
      { label: "Delete", kbd: "Del", danger: true, onClick: () => deleteSelected(false) },
    ];
  }

  const rampTrackEl = e.target.closest(".nle-ramp-track");
  if (rampTrackEl) {
    const rampId = Number(rampTrackEl.dataset.rampId);
    const ramp = Array.isArray(state.fxRamps) ? state.fxRamps.find((r) => r.id === rampId) : null;
    if (!ramp) return [];
    return [
      { label: `Seek Here (${clickSec.toFixed(2)}s)`, onClick: () => seekSequenceTo(clickSec) },
      {
        label: "Add Ramp Keyframe Here",
        onClick: () => {
          selectItem("ramp", ramp.id);
          seekSequenceTo(clickSec);
          addOrUpdateGlobalKeyframe();
        },
      },
      { sep: true },
      {
        label: "Rename Ramp",
        onClick: () => {
          const next = window.prompt("Rename FX Ramp:", ramp.name);
          if (next !== null) renameFxRamp(ramp.id, next);
        },
      },
      {
        label: "Delete Ramp",
        danger: true,
        onClick: () => deleteFxRamp(ramp.id),
      },
    ];
  }

  const trackEl = e.target.closest("#nle-v2-track, #nle-v1-track, #nle-a1-track, #nle-a2-track, #nle-a3-track, #nle-fx-track, #nle-gfx-track");
  if (!trackEl) return [];

  const trackId = trackEl.id;
  const mediaItem = state.inputs.find((m) => m.path === state.selectedMediaPath);
  const mediaLabel = mediaItem
    ? mediaItem.name
    : state.selectedMediaPath
      ? state.selectedMediaPath.split("/").pop()
      : "Media";

  const items = [
    { label: `Seek Here (${clickSec.toFixed(2)}s)`, onClick: () => seekSequenceTo(clickSec) },
  ];

  if (
    trackId === "nle-v2-track" ||
    trackId === "nle-v1-track" ||
    trackId === "nle-a1-track" ||
    trackId === "nle-a2-track" ||
    trackId === "nle-a3-track"
  ) {
    items.push({
      label: `Add ${mediaLabel} Here`,
      disabled: !state.selectedMediaPath,
      onClick: () => {
        if (!state.selectedMediaPath) return;
        if (trackId === "nle-v1-track") addV1Clip(state.selectedMediaPath);
        else if (trackId === "nle-v2-track") addV2Clip(state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a1-track") addAudioClip("a1", state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a2-track") addAudioClip("a2", state.selectedMediaPath, clickSec);
        else if (trackId === "nle-a3-track") addAudioClip("a3", state.selectedMediaPath, clickSec);
      },
    });
  } else if (trackId === "nle-fx-track") {
    items.push({
      label: "Add FX Here",
      onClick: () => {
        seekSequenceTo(clickSec);
        emit("fx:addSegment", clickSec);
      },
    });
  } else if (trackId === "nle-gfx-track") {
    items.push({
      label: "Add Global Keyframe Here",
      onClick: () => {
        seekSequenceTo(clickSec);
        addOrUpdateGlobalKeyframe();
      },
    });
  }

  if (trackId === "nle-v1-track") {
    items.push({
      label: "Add YTP Keyframe",
      kbd: "Y",
      onClick: () => addYtpMarkerAt(clickSec),
    });
    items.push({
      label: "Close Gaps",
      disabled: state.v1.length === 0,
      onClick: () => {
        if (state.v1.length === 0) return;
        pushHistory();
        sortV1();
        let cursor = 0;
        for (const c of state.v1) {
          c.timeline_start = round2(cursor);
          cursor += v1EffDur(c);
        }
        emit("render:all");
      },
    });
  }

  items.push(
    { sep: true },
    { label: "Undo", kbd: "Ctrl+Z", disabled: undoStack.length === 0, onClick: () => undo() },
    { label: "Redo", kbd: "Ctrl+Y", disabled: redoStack.length === 0, onClick: () => redo() },
  );

  return items;
}
