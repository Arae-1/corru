/**
 * Context-sensitive Inspector coordinator and barrel exports.
 */

import { el } from "../dom.js";
import { state, isAudioTrack, getAudioTrackArray } from "../state.js";
import { getSelectedFxSegment } from "../hooks.js";
import {
  renderV1Inspector,
  renderAudioInspector,
  renderSeamInspector,
  renderYtpDock,
  bindClipInspectorEvents,
} from "./clipInspector.js";
import {
  getV2LocalTime,
  upsertV2KeyframeAtPlayhead,
  updateV2KeyframeControlsState,
  syncV2InspectorToPlayhead,
  renderV2Inspector,
  bindTransformInspectorEvents,
} from "./transformInspector.js";
import {
  openFxDurationModal,
  closeFxDurationModal,
  confirmFxDurationModal,
  addFxSegment,
  renderFxInspector,
  bindSegmentInspectorEvents,
} from "./segmentInspector.js";

export {
  openFxDurationModal,
  closeFxDurationModal,
  confirmFxDurationModal,
  addFxSegment,
  getV2LocalTime,
  upsertV2KeyframeAtPlayhead,
  updateV2KeyframeControlsState,
  syncV2InspectorToPlayhead,
  renderV1Inspector,
  renderV2Inspector,
  renderAudioInspector,
  renderSeamInspector,
  renderFxInspector,
  renderYtpDock,
};

export function renderInspector() {
  el("inspector-empty")?.classList.add("hidden");
  el("v1-inspector")?.classList.add("hidden");
  el("v2-inspector")?.classList.add("hidden");
  el("a1-inspector")?.classList.add("hidden");
  el("seam-inspector")?.classList.add("hidden");
  el("fx-inspector")?.classList.add("hidden");
  el("fx-dock-bar")?.classList.add("hidden");

  const { type, id } = state.selection;
  if (type === "v1") {
    const c = state.v1.find((x) => x.id === id);
    if (c) {
      el("v1-inspector")?.classList.remove("hidden");
      renderV1Inspector(c);
      renderYtpDock();
      return;
    }
  } else if (type === "v2") {
    const c = state.v2.find((x) => x.id === id);
    if (c) {
      el("v2-inspector")?.classList.remove("hidden");
      renderV2Inspector(c);
      renderYtpDock();
      return;
    }
  } else if (isAudioTrack(type)) {
    const c = getAudioTrackArray(type).find((x) => x.id === id);
    if (c) {
      el("a1-inspector")?.classList.remove("hidden");
      renderAudioInspector(type, c);
      renderYtpDock();
      return;
    }
  } else if (type === "seam") {
    const c = state.v1.find((x) => x.id === id);
    if (c) {
      el("seam-inspector")?.classList.remove("hidden");
      renderSeamInspector(c);
      renderYtpDock();
      return;
    }
  } else if (type === "fx") {
    const s = getSelectedFxSegment();
    if (s) {
      el("fx-inspector")?.classList.remove("hidden");
      renderFxInspector();
      renderYtpDock();
      return;
    }
  }
  el("inspector-empty")?.classList.remove("hidden");
  renderYtpDock();
}

export function bindInspectorEvents() {
  bindSegmentInspectorEvents();
  bindClipInspectorEvents();
  bindTransformInspectorEvents();
}
