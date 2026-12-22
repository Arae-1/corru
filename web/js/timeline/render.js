/**
 * Zero-thrash timeline renderer for ruler, V2, V1 (with datamosh seams),
 * A1-A3, dynamic FX tracks (with in-segment ramp SVGs & keyframe diamonds), and mute buttons.
 * All clip/handle/seam/diamond interactions are handled via event delegation in interactions.js.
 */

import { el, svgIcon, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  ALL_TRACKS,
  AUDIO_TRACKS,
  isAudioTrack,
  EASE_LABELS,
  normalizeEase,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  sortV1,
  getTimelineDuration,
  getAudioTrackArray,
  hasCrop,
  interpolateFxSegmentHooks,
  interpolateFxTrackHooks,
  scheduleAutosave,
} from "../state.js";
import {
  HOOK_DEFS,
  countActiveSegmentHooks,
  updateGlobalKeyframeControlsState,
  getFxTrackDisplayName,
  setActiveFxTrack,
  addFxTrack,
  deleteFxTrack,
  toggleFxTrackMuted,
} from "../hooks.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function sortSegments() {
  state.segments.sort((a, b) => a.start - b.start);
}

function formatCompactMultiplier(val) {
  return `${Number(val).toFixed(2).replace(/\.?0+$/, "")}\u00D7`;
}

function makeClipBadge(iconName, text = "", title = "", extraClass = "") {
  const badge = document.createElement("span");
  badge.className = extraClass ? `nle-clip-badge ${extraClass}` : "nle-clip-badge";
  if (title) badge.title = title;
  if (iconName) badge.appendChild(svgIcon(iconName, 12));
  if (text) {
    const span = document.createElement("span");
    span.textContent = text;
    badge.appendChild(span);
  }
  return badge;
}

function buildClipBadges(trackType, c) {
  const wrap = document.createElement("div");
  wrap.className = "clip-badges";
  const crashDur = Number(c.crash_dur) || 0;
  const isCrash = crashDur > 0;

  if (trackType === "v2") {
    wrap.appendChild(makeClipBadge(null, `${c.blend} \u00B7 ${Math.round((c.opacity ?? 1) * 100)}%`));
  }

  if (c.mute) {
    wrap.appendChild(makeClipBadge("mute", "", "Muted"));
  } else if (Number(c.volume ?? 1) > 1.05) {
    wrap.appendChild(makeClipBadge("speaker", formatCompactMultiplier(c.volume), `Volume ${formatCompactMultiplier(c.volume)}`));
  }

  if (c.reverse) {
    wrap.appendChild(makeClipBadge("reverse", "", "Reversed"));
  }

  if ((trackType === "v1" || trackType === "v2") && (c.flip_h || c.flip_v)) {
    wrap.appendChild(makeClipBadge("flip", "", "Flipped"));
  }

  if ((trackType === "v1" || trackType === "v2") && hasCrop(c)) {
    wrap.appendChild(makeClipBadge("crop", "", "Cropped", "crop"));
  }

  if (isCrash) {
    const fragMs = Math.round(Number(c.crash_frag_ms) || 25);
    const mode = c.crash_mode || "both";
    wrap.appendChild(
      makeClipBadge(
        "crash",
        `CRASH ${crashDur.toFixed(2)}s`,
        `Crash Loop ${crashDur.toFixed(2)}s (${fragMs}ms, ${mode})`,
        "crash",
      ),
    );
  } else {
    if ((trackType === "v1" || isAudioTrack(trackType)) && (c.repeat || 1) > 1) {
      wrap.appendChild(makeClipBadge("repeat", `${c.repeat}\u00D7`, `Repeat ${c.repeat}\u00D7`));
    }

    if (trackType === "v1" && c.pingpong) {
      wrap.appendChild(makeClipBadge(null, "PP", "Ping-pong"));
    }
  }

  const spd = Number(c.speed) || 1;
  if (Math.abs(spd - 1.0) > 0.01) {
    wrap.appendChild(makeClipBadge(null, formatCompactMultiplier(spd), `Speed ${formatCompactMultiplier(spd)}`));
  }

  return wrap;
}

export function formatKfTooltip(kf) {
  const easeLabel = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
  const active = HOOK_DEFS
    .map((cfg) => {
      const def = Number(cfg.default ?? 0);
      const val = Number(kf.hooks?.[cfg.key] ?? def);
      return { label: cfg.label, val, dev: Math.abs(val - def) };
    })
    .filter((item) => item.dev > 0.005)
    .sort((a, b) => b.dev - a.dev)
    .slice(0, 3)
    .map((item) => `${item.label} ${item.val.toFixed(2)}`);
  const hooksText = active.length > 0 ? active.join(", ") : "All default";
  return `${kf.t.toFixed(2)}s [${easeLabel}] \u00B7 ${hooksText}`;
}

export function formatV2KfTooltip(kf) {
  const easeLbl = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
  return `${kf.t.toFixed(2)}s [${easeLbl}] \u00B7 X:${kf.x.toFixed(2)} Y:${kf.y.toFixed(2)} Op:${kf.opacity.toFixed(2)}`;
}

function getHooksNormalizedLevel(hooks) {
  if (!hooks) return 0;
  const master = clamp(Number(hooks.intensity ?? 1.0), 0, 2.0);
  let peak = 0;
  let sum = 0;
  let active = 0;
  for (const cfg of HOOK_DEFS) {
    const def = Number(cfg.default ?? 0);
    const raw = Number(hooks[cfg.key] ?? def);
    const dev = Math.abs(raw - def);
    if (dev > 1e-4) {
      const span = Math.max(Math.abs((cfg.max ?? 1) - def), Math.abs(def - (cfg.min ?? 0)), 1e-6);
      const norm = clamp(dev / span, 0, 1);
      if (norm > peak) peak = norm;
      sum += norm;
      active++;
    }
  }
  if (active === 0) return 0;
  const avg = sum / active;
  return clamp((peak * 0.65 + avg * 0.35) * Math.min(1, master), 0, 1);
}

export function resolveYtpMarkerPair(t = state.playheadSec) {
  const markers = Array.isArray(state.ytpMarkers) ? state.ytpMarkers : [];
  if (markers.length < 2) return { kA: null, kB: null };
  if (t <= markers[0].t) return { kA: markers[0], kB: markers[1] };
  const n = markers.length;
  if (t >= markers[n - 1].t) return { kA: markers[n - 2], kB: markers[n - 1] };
  for (let i = 0; i < n - 1; i++) {
    if (t >= markers[i].t && t <= markers[i + 1].t) {
      return { kA: markers[i], kB: markers[i + 1] };
    }
  }
  return { kA: markers[0], kB: markers[1] };
}

export function renderRuler() {
  const ruler = el("nle-ruler");
  if (!ruler) return;
  ruler.querySelectorAll(".nle-tick, .ytp-marker-pin, .ytp-kf-bracket").forEach((node) => node.remove());

  const dur = getTimelineDuration();
  const effDur = dur / Math.max(1, state.zoom);
  const step = effDur <= 0.8 ? 0.1 : effDur <= 1.5 ? 0.25 : effDur <= 3 ? 0.5 : effDur <= 10 ? 1 : effDur <= 30 ? 2 : 5;
  const decimals = step < 0.25 ? 2 : step < 1 ? 1 : 0;

  const frag = document.createDocumentFragment();
  for (let t = 0; t <= dur + 0.0001; t += step) {
    const tick = document.createElement("div");
    tick.className = "nle-tick";
    tick.style.left = `${((t / dur) * 100).toFixed(3)}%`;
    tick.textContent = `${t.toFixed(decimals)}s`;
    frag.appendChild(tick);
  }

  const { kA, kB } = resolveYtpMarkerPair(state.playheadSec);
  if (kA && kB && kB.t > kA.t) {
    const bracket = document.createElement("div");
    bracket.className = "ytp-kf-bracket";
    bracket.style.left = `${clamp((kA.t / dur) * 100, 0, 100).toFixed(3)}%`;
    bracket.style.width = `${clamp(((kB.t - kA.t) / dur) * 100, 0, 100).toFixed(3)}%`;
    frag.appendChild(bracket);
  }

  for (const m of state.ytpMarkers || []) {
    const pin = document.createElement("div");
    pin.className = "ytp-marker-pin";
    if ((kA && m.id === kA.id) || (kB && m.id === kB.id)) {
      pin.classList.add("in-range");
    }
    if (state.selectedKeyframe?.kind === "ytp" && state.selectedKeyframe.id === m.id) {
      pin.classList.add("selected-kf");
    }
    pin.dataset.ytpKfId = String(m.id);
    pin.style.left = `${clamp((m.t / dur) * 100, 0, 100).toFixed(3)}%`;
    pin.title = `YTP Keyframe @ ${m.t.toFixed(2)}s (drag to move, click to seek)`;
    frag.appendChild(pin);
  }

  ruler.appendChild(frag);
}

export function setTimelineZoom(newZoom, anchorClientX = null) {
  const clamped = Math.round(clamp(newZoom, 1.0, 10.0) * 100) / 100;
  const scrollEl = el("nle-tracks-scroll");
  const innerEl = el("nle-tracks-inner");
  let ratio = null;
  let offsetX = 0;

  if (anchorClientX !== null && scrollEl && innerEl) {
    const scrollRect = scrollEl.getBoundingClientRect();
    offsetX = anchorClientX - scrollRect.left;
    const contentX = scrollEl.scrollLeft + offsetX;
    ratio = contentX / Math.max(1, innerEl.offsetWidth);
  }

  state.zoom = clamped;
  if (innerEl) {
    innerEl.style.width = `${state.zoom * 100}%`;
  }
  const zoomVal = el("nle-zoom-val");
  if (zoomVal) {
    zoomVal.textContent = `${state.zoom.toFixed(1)}\u00D7`;
  }

  if (ratio !== null && scrollEl && innerEl) {
    scrollEl.scrollLeft = Math.max(0, ratio * innerEl.offsetWidth - offsetX);
  }

  renderRuler();
}

export function renderTrackMuteStates() {
  for (const track of ALL_TRACKS) {
    const muted = Boolean(state.mutedTracks[track]);
    const btn = document.querySelector(`.track-mute-btn[data-track-mute="${track}"]`);
    if (btn) {
      const iconKey = track === "fx" ? (muted ? "bypass" : "fx") : (muted ? "mute" : "speaker");
      if (btn.dataset.iconKey !== iconKey) {
        btn.dataset.iconKey = iconKey;
        btn.replaceChildren(svgIcon(iconKey, 12));
      }
      btn.classList.toggle("muted", muted);
      btn.setAttribute("aria-pressed", String(muted));
      btn.title = track === "fx"
        ? (muted ? "Enable FX" : "Bypass FX")
        : (muted ? `Unmute ${track.toUpperCase()}` : `Mute ${track.toUpperCase()}`);
    }
    const lane = el(`nle-${track}-track`);
    if (lane) lane.classList.toggle("track-muted", muted);
  }
}

function appendV2KeyframeDiamonds(clipEl, clip, eff) {
  const v2Kfs = Array.isArray(clip.keyframes) ? clip.keyframes : [];
  if (v2Kfs.length === 0) return;
  const start = Math.max(0, Number(clip.timeline_start) || 0);
  for (const kf of v2Kfs) {
    const kfEl = document.createElement("div");
    kfEl.className = "v2-kf-diamond";
    const absT = round2(start + kf.t);
    if (Math.abs(absT - state.playheadSec) <= 0.05) kfEl.classList.add("active");
    if (
      state.selectedKeyframe &&
      state.selectedKeyframe.kind === "v2" &&
      state.selectedKeyframe.v2Id === clip.id &&
      Math.abs(kf.t - state.selectedKeyframe.t) <= 0.02
    ) {
      kfEl.classList.add("selected-kf");
    }
    const kfPct = eff > 0 ? clamp((kf.t / eff) * 100, 0, 100) : 0;
    kfEl.style.left = `${kfPct.toFixed(3)}%`;
    kfEl.dataset.v2Id = String(clip.id);
    kfEl.dataset.v2KfT = String(kf.t);
    kfEl.title = formatV2KfTooltip(kf);
    clipEl.appendChild(kfEl);
  }
}

export function renderV2Track() {
  const track = el("nle-v2-track");
  if (!track) return;
  if (state.v2.length === 0) {
    track.innerHTML = '<div class="nle-track-empty">Empty</div>';
    return;
  }
  const dur = getTimelineDuration();
  const frag = document.createDocumentFragment();
  for (const c of state.v2) {
    const start = Math.max(0, c.timeline_start || 0);
    const eff = v2EffDur(c);
    const clipEl = document.createElement("div");
    clipEl.className = "nle-clip nle-clip-v2";
    clipEl.dataset.clipTrack = "v2";
    clipEl.dataset.clipId = String(c.id);
    if (state.selection.type === "v2" && state.selection.id === c.id) clipEl.classList.add("selected");
    clipEl.style.left = `${((start / dur) * 100).toFixed(3)}%`;
    clipEl.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

    const lbl = document.createElement("span");
    lbl.className = "nle-clip-label";
    lbl.textContent = c.name;

    const badges = buildClipBadges("v2", c);

    const hL = document.createElement("div");
    hL.className = "nle-handle-l";
    hL.title = "Trim In";

    const hR = document.createElement("div");
    hR.className = "nle-handle-r";
    hR.title = "Trim Out";

    clipEl.append(hL, lbl);
    if (badges.childElementCount > 0) clipEl.appendChild(badges);
    appendV2KeyframeDiamonds(clipEl, c, eff);
    clipEl.appendChild(hR);
    frag.appendChild(clipEl);
  }
  track.replaceChildren(frag);
}

export function renderV1Track() {
  const track = el("nle-v1-track");
  if (!track) return;
  if (state.v1.length === 0) {
    track.innerHTML = '<div class="nle-track-empty">Empty</div>';
    return;
  }
  sortV1();
  const dur = getTimelineDuration();
  const frag = document.createDocumentFragment();

  state.v1.forEach((c, idx) => {
    const start = v1ClipStart(c);
    const eff = v1EffDur(c);
    const clipEnd = start + eff;
    const isCrash = (Number(c.crash_dur) || 0) > 0;
    const clipEl = document.createElement("div");
    clipEl.className = "nle-clip nle-clip-v1";
    if (isCrash) clipEl.classList.add("clip-crash");
    clipEl.dataset.clipTrack = "v1";
    clipEl.dataset.clipId = String(c.id);
    if (state.selection.type === "v1" && state.selection.id === c.id) clipEl.classList.add("selected");
    clipEl.style.left = `${((start / dur) * 100).toFixed(3)}%`;
    clipEl.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

    const lbl = document.createElement("span");
    lbl.className = "nle-clip-label";
    lbl.textContent = c.name;

    const badges = buildClipBadges("v1", c);

    const hL = document.createElement("div");
    hL.className = "nle-handle-l";
    hL.title = "Trim In";

    const hR = document.createElement("div");
    hR.className = "nle-handle-r";
    hR.title = "Trim Out";

    clipEl.append(hL, lbl);
    if (badges.childElementCount > 0) clipEl.appendChild(badges);
    if (!isCrash && ((Number(c.repeat) || 1) > 1 || c.pingpong)) {
      const passes = (c.pingpong ? 2 : 1) * Math.max(1, Math.round(Number(c.repeat) || 1));
      for (let i = 1; i < passes; i++) {
        const tick = document.createElement("span");
        tick.className = "clip-repeat-tick";
        tick.style.left = `${((i / passes) * 100).toFixed(3)}%`;
        clipEl.appendChild(tick);
      }
    }
    clipEl.appendChild(hR);
    frag.appendChild(clipEl);

    if (idx < state.v1.length - 1) {
      const nextStart = v1ClipStart(state.v1[idx + 1]);
      if (nextStart - clipEnd <= 0.08) {
        const seam = document.createElement("button");
        seam.type = "button";
        seam.className = "nle-cut-seam nle-seam-btn";
        seam.dataset.seamId = String(c.id);
        if (c.mosh_after) seam.classList.add("mosh");
        if (state.selection.type === "seam" && state.selection.id === c.id) seam.classList.add("selected");
        seam.style.left = `${((clipEnd / dur) * 100).toFixed(3)}%`;
        seam.appendChild(svgIcon(c.mosh_after ? "fx" : "cut", 11));
        seam.title = c.mosh_after ? "Datamosh Cut" : "Clean Cut";
        frag.appendChild(seam);
      }
    }
  });
  track.replaceChildren(frag);
}

export function renderAudioTrack(trackType) {
  const track = el(`nle-${trackType}-track`);
  if (!track) return;
  const list = getAudioTrackArray(trackType);
  if (list.length === 0) {
    track.innerHTML = '<div class="nle-track-empty">Empty</div>';
    return;
  }
  const dur = getTimelineDuration();
  const frag = document.createDocumentFragment();
  for (const c of list) {
    const start = Math.max(0, c.timeline_start || 0);
    const eff = a1EffDur(c);
    const isCrash = (Number(c.crash_dur) || 0) > 0;
    const clipEl = document.createElement("div");
    clipEl.className = `nle-clip nle-clip-${trackType}`;
    if (isCrash) clipEl.classList.add("clip-crash");
    clipEl.dataset.clipTrack = trackType;
    clipEl.dataset.clipId = String(c.id);
    if (state.selection.type === trackType && state.selection.id === c.id) clipEl.classList.add("selected");
    clipEl.style.left = `${((start / dur) * 100).toFixed(3)}%`;
    clipEl.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

    const lbl = document.createElement("span");
    lbl.className = "nle-clip-label";
    lbl.textContent = c.name;

    const badges = buildClipBadges(trackType, c);

    const hL = document.createElement("div");
    hL.className = "nle-handle-l";
    hL.title = "Trim In";

    const hR = document.createElement("div");
    hR.className = "nle-handle-r";
    hR.title = "Trim Out";

    clipEl.append(hL, lbl);
    if (badges.childElementCount > 0) clipEl.appendChild(badges);
    if (!isCrash && ((Number(c.repeat) || 1) > 1 || c.pingpong)) {
      const passes = (c.pingpong ? 2 : 1) * Math.max(1, Math.round(Number(c.repeat) || 1));
      for (let i = 1; i < passes; i++) {
        const tick = document.createElement("span");
        tick.className = "clip-repeat-tick";
        tick.style.left = `${((i / passes) * 100).toFixed(3)}%`;
        clipEl.appendChild(tick);
      }
    }
    clipEl.appendChild(hR);
    frag.appendChild(clipEl);
  }
  track.replaceChildren(frag);
}

export function renderFxSegmentRampSvg(seg, svgEl) {
  if (!svgEl) return;
  const kfs = Array.isArray(seg?.keyframes) ? seg.keyframes : [];
  if (kfs.length < 1) {
    svgEl.innerHTML = "";
    return;
  }
  const segDur = Math.max(0.01, seg.end - seg.start);
  const samples = 40;
  let lineD = "";
  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const t = seg.start + frac * segDur;
    const x = (frac * 1000).toFixed(2);
    const lvl = getHooksNormalizedLevel(interpolateFxSegmentHooks(seg, t));
    const y = (96 - lvl * 88).toFixed(2);
    lineD += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  const fillD = `M 0 100 ${lineD.replace(/^M /, "L ")} L 1000 100 Z`;
  svgEl.innerHTML = `<path class="fx-ramp-fill" d="${fillD}"></path><path class="fx-ramp-stroke" d="${lineD}"></path>`;
}

export function renderFxTrackRampSvg(track, svgEl) {
  if (!svgEl) return;
  const kfs = Array.isArray(track?.keyframes) ? track.keyframes : [];
  if (kfs.length < 1) {
    svgEl.innerHTML = "";
    return;
  }
  const dur = Math.max(0.01, getTimelineDuration());
  const samples = 80;
  let lineD = "";
  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const t = frac * dur;
    const x = (frac * 1000).toFixed(2);
    const lvl = getHooksNormalizedLevel(interpolateFxTrackHooks(track, t));
    const y = (96 - lvl * 88).toFixed(2);
    lineD += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  const fillD = `M 0 100 ${lineD.replace(/^M /, "L ")} L 1000 100 Z`;
  svgEl.innerHTML = `<path class="fx-ramp-fill" d="${fillD}"></path><path class="fx-ramp-stroke" d="${lineD}"></path>`;
}

export function renderFxTrack() {
  const labelsContainer = document.querySelector(".nle-track-labels");
  const tracksInner = el("nle-tracks-inner");
  if (labelsContainer) {
    labelsContainer
      .querySelectorAll(".nle-label-fx-master, .nle-label-fx")
      .forEach((node) => node.remove());
  }
  if (tracksInner) {
    tracksInner
      .querySelectorAll(".nle-fx-master-track, .nle-fx-track")
      .forEach((node) => node.remove());
  }

  const fxTracks =
    Array.isArray(state.fxTracks) && state.fxTracks.length > 0
      ? state.fxTracks
      : [{ id: 1, name: "FX 1", muted: false }];
  const dur = getTimelineDuration();
  sortSegments();

  let labelAnchor = labelsContainer?.querySelector(".nle-label-a3") || null;
  let trackAnchor = el("nle-a3-track");

  const masterMuted = Boolean(state.mutedTracks?.fx);
  const collapsed = Boolean(state.fxTracksCollapsed);

  if (labelsContainer && labelAnchor) {
    const masterLabelEl = document.createElement("div");
    masterLabelEl.className = "nle-track-label nle-label-fx-master";
    masterLabelEl.title = collapsed ? "Expand FX Tracks" : "Collapse FX Tracks";

    const toggleCollapse = (e) => {
      e.stopPropagation();
      state.fxTracksCollapsed = !state.fxTracksCollapsed;
      renderFxTrack();
    };

    const leftGroup = document.createElement("div");
    leftGroup.className = "fx-master-left";

    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "fx-lane-btn fx-collapse-btn";
    collapseBtn.textContent = collapsed ? "\u25B8" : "\u25BE";
    collapseBtn.title = collapsed ? "Expand FX Tracks" : "Collapse FX Tracks";
    collapseBtn.setAttribute("aria-expanded", String(!collapsed));
    collapseBtn.addEventListener("click", toggleCollapse);

    const titleSpan = document.createElement("span");
    titleSpan.className = "fx-track-name fx-master-title";
    titleSpan.textContent = "FX";
    titleSpan.addEventListener("click", toggleCollapse);

    leftGroup.append(collapseBtn, titleSpan);

    const btnsWrap = document.createElement("div");
    btnsWrap.className = "fx-label-btns";

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "fx-lane-btn fx-add-btn";
    addBtn.textContent = "+";
    addBtn.title = "Add FX Track";
    addBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      addFxTrack();
    });

    const masterMuteBtn = document.createElement("button");
    masterMuteBtn.type = "button";
    masterMuteBtn.className = "fx-lane-btn";
    if (masterMuted) masterMuteBtn.classList.add("muted");
    masterMuteBtn.textContent = "\u26A1";
    masterMuteBtn.title = masterMuted ? "Enable All FX" : "Bypass All FX";
    masterMuteBtn.setAttribute("aria-pressed", String(masterMuted));
    masterMuteBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.mutedTracks.fx = !state.mutedTracks.fx;
      renderFxTrack();
      emit("render:preview");
      scheduleAutosave();
    });

    btnsWrap.append(addBtn, masterMuteBtn);
    masterLabelEl.append(leftGroup, btnsWrap);
    labelAnchor.after(masterLabelEl);
    labelAnchor = masterLabelEl;
  }

  if (tracksInner && trackAnchor) {
    const masterTrackEl = document.createElement("div");
    masterTrackEl.className = "nle-track nle-fx-master-track";
    if (masterMuted) masterTrackEl.classList.add("fx-muted");
    trackAnchor.after(masterTrackEl);
    trackAnchor = masterTrackEl;
  }

  if (!collapsed) {
    const activeFxTrackId = state.activeFxTrackId || fxTracks[0]?.id;
    fxTracks.forEach((track, idx) => {
      const isActiveTrack = track.id === activeFxTrackId;
      if (labelsContainer && labelAnchor) {
        const labelEl = document.createElement("div");
        labelEl.className = "nle-track-label nle-label-fx nle-label-fx-baby";
        if (isActiveTrack) labelEl.classList.add("active-fx-track");
        labelEl.dataset.fxTrackId = String(track.id);
        labelEl.title = `FX ${idx + 1}`;
        labelEl.addEventListener("click", (e) => {
          if (e.target.closest(".fx-lane-btn")) return;
          setActiveFxTrack(track.id);
        });

        const nameSpan = document.createElement("span");
        nameSpan.className = "fx-track-name";
        nameSpan.textContent = `FX ${idx + 1}`;

        const btnsWrap = document.createElement("div");
        btnsWrap.className = "fx-label-btns";

        const muteBtn = document.createElement("button");
        muteBtn.type = "button";
        muteBtn.className = "fx-lane-btn";
        if (track.muted) muteBtn.classList.add("muted");
        muteBtn.textContent = "\u26A1";
        muteBtn.title = track.muted ? "Enable FX Track" : "Bypass FX Track";
        muteBtn.setAttribute("aria-pressed", String(Boolean(track.muted)));
        muteBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleFxTrackMuted(track.id);
        });
        btnsWrap.appendChild(muteBtn);

        if (fxTracks.length > 1) {
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "fx-lane-btn fx-lane-del-btn";
          delBtn.textContent = "\u00D7";
          delBtn.title = "Remove FX Track";
          delBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteFxTrack(track.id);
          });
          btnsWrap.appendChild(delBtn);
        }

        labelEl.append(nameSpan, btnsWrap);
        labelAnchor.after(labelEl);
        labelAnchor = labelEl;
      }

      if (tracksInner && trackAnchor) {
        const trackEl = document.createElement("div");
        trackEl.className = "nle-track nle-fx-track";
        trackEl.id = `nle-fx-track-${track.id}`;
        trackEl.dataset.fxTrackId = String(track.id);
        if (isActiveTrack) trackEl.classList.add("active-fx-track");
        if (track.muted || masterMuted) trackEl.classList.add("fx-muted");

        const trackSegs = state.segments.filter(
          (seg) =>
            seg.trackId === track.id ||
            (idx === 0 && (seg.trackId == null || !fxTracks.some((t) => t.id === seg.trackId))),
        );

        if (trackSegs.length === 0) {
          trackEl.innerHTML = '<div class="nle-track-empty">Pass-through</div>';
        } else {
          const frag = document.createDocumentFragment();
          trackSegs.forEach((seg) => {
            const segIdx = state.segments.indexOf(seg);
            const segEl = document.createElement("div");
            segEl.className = "nle-segment";
            segEl.dataset.segId = String(seg.id);
            segEl.dataset.fxTrackId = String(track.id);
            if (seg.mode === "none") segEl.classList.add("clean");
            if (state.selection.type === "fx" && state.selection.id === seg.id) segEl.classList.add("selected");
            segEl.style.left = `${((seg.start / dur) * 100).toFixed(3)}%`;
            segEl.style.width = `${Math.max(1.0, ((seg.end - seg.start) / dur) * 100).toFixed(3)}%`;

            const segLen = Math.max(0.0001, seg.end - seg.start);
            let fi = Math.max(0, Number(seg.fade_in) || 0);
            let fo = Math.max(0, Number(seg.fade_out) || 0);
            if (fi + fo > segLen) {
              const scale = segLen / (fi + fo);
              fi *= scale;
              fo *= scale;
            }
            if ((fi > 0 || fo > 0) && seg.mode !== "none") {
              const leftPct = ((fi / segLen) * 100).toFixed(2);
              const rightPct = (100 - (fo / segLen) * 100).toFixed(2);
              const rampEl = document.createElement("div");
              rampEl.className = "nle-seg-ramp";
              rampEl.style.clipPath = `polygon(0% 100%, ${leftPct}% 0%, ${rightPct}% 0%, 100% 100%)`;
              segEl.appendChild(rampEl);
            }

            if (Array.isArray(seg.keyframes) && seg.keyframes.length >= 1) {
              const svgEl = document.createElementNS(SVG_NS, "svg");
              svgEl.setAttribute("class", "fx-seg-ramp-svg");
              svgEl.setAttribute("viewBox", "0 0 1000 100");
              svgEl.setAttribute("preserveAspectRatio", "none");
              renderFxSegmentRampSvg(seg, svgEl);
              segEl.appendChild(svgEl);

              const segDur = Math.max(0.01, seg.end - seg.start);
              for (const kf of seg.keyframes) {
                const diamond = document.createElement("div");
                diamond.className = "fx-kf-diamond";
                if (Math.abs(seg.start + kf.t - state.playheadSec) <= 0.05) {
                  diamond.classList.add("active");
                }
                if (
                  state.selectedKeyframe &&
                  state.selectedKeyframe.kind === "fx" &&
                  state.selectedKeyframe.segId === seg.id &&
                  Math.abs(kf.t - state.selectedKeyframe.t) <= 0.02
                ) {
                  diamond.classList.add("selected-kf");
                }
                const pct = clamp((kf.t / segDur) * 100, 0, 100);
                diamond.style.left = `${pct.toFixed(3)}%`;
                diamond.dataset.segId = String(seg.id);
                diamond.dataset.kfT = String(kf.t);
                diamond.title = formatKfTooltip(kf);
                segEl.appendChild(diamond);
              }
            }

            const activeN = countActiveSegmentHooks(seg);
            const labelSpan = document.createElement("span");
            labelSpan.className = "nle-seg-label";
            labelSpan.textContent = seg.mode === "none" ? `FX #${segIdx + 1} (Clean)` : `FX #${segIdx + 1} (${activeN})`;
            segEl.appendChild(labelSpan);

            const hL = document.createElement("div");
            hL.className = "nle-handle-l";
            const hR = document.createElement("div");
            hR.className = "nle-handle-r";

            segEl.append(hL, hR);
            frag.appendChild(segEl);
          });
          trackEl.replaceChildren(frag);
        }

        if (Array.isArray(track.keyframes) && track.keyframes.length >= 1) {
          const svgEl = document.createElementNS(SVG_NS, "svg");
          svgEl.setAttribute("class", "fx-track-ramp-svg");
          svgEl.setAttribute("viewBox", "0 0 1000 100");
          svgEl.setAttribute("preserveAspectRatio", "none");
          renderFxTrackRampSvg(track, svgEl);
          trackEl.appendChild(svgEl);

          for (const kf of track.keyframes) {
            const diamond = document.createElement("div");
            diamond.className = "fx-track-kf-diamond";
            if (Math.abs(kf.t - state.playheadSec) <= 0.05) {
              diamond.classList.add("active");
            }
            if (
              state.selectedKeyframe?.kind === "fx-track" &&
              state.selectedKeyframe.trackId === track.id &&
              Math.abs(kf.t - state.selectedKeyframe.t) <= 0.02
            ) {
              diamond.classList.add("selected-kf");
            }
            const pct = clamp((kf.t / dur) * 100, 0, 100);
            diamond.style.left = `${pct.toFixed(3)}%`;
            diamond.dataset.fxTrackId = String(track.id);
            diamond.dataset.kfT = String(kf.t);
            diamond.title = formatKfTooltip(kf);
            trackEl.appendChild(diamond);
          }
        }

        trackAnchor.after(trackEl);
        trackAnchor = trackEl;
      }
    });
  }

  updateGlobalKeyframeControlsState();
}

export function renderTimeline() {
  renderRuler();
  renderV2Track();
  renderV1Track();
  for (const track of AUDIO_TRACKS) renderAudioTrack(track);
  renderFxTrack();
  renderTrackMuteStates();
  emit("playhead:update");
}
