/**
 * Zero-thrash timeline renderer for ruler, V2, V1 (with datamosh seams),
 * A1-A3, FX (trapezoid fade ramps), G-FX (#fx-ramp-svg + diamonds), and mute buttons.
 * All clip/handle/seam/diamond interactions are handled via event delegation in interactions.js.
 */

import { el, svgIcon, clamp, round2 } from "../dom.js";
import { emit } from "../bus.js";
import {
  state,
  ALL_TRACKS,
  AUDIO_TRACKS,
  EASE_LABELS,
  normalizeEase,
  v1EffDur,
  v2EffDur,
  a1EffDur,
  v1ClipStart,
  sortV1,
  getTimelineDuration,
  getAudioTrackArray,
  interpolateGlobalKeyframes,
  interpolateFxRamp,
} from "../state.js";
import {
  HOOK_DEFS,
  HOOK_BY_KEY,
  countActiveHooks,
  updateGlobalKeyframeControlsState,
  getSelectedFxRamp,
  addFxRamp,
  deleteFxRamp,
  toggleFxRampEnabled,
  renameFxRamp,
} from "../hooks.js";

const SVG_NS = "http://www.w3.org/2000/svg";

export function sortSegments() {
  state.segments.sort((a, b) => a.start - b.start);
}

function formatCompactMultiplier(val) {
  return `${Number(val).toFixed(2).replace(/\.?0+$/, "")}\u00D7`;
}

function makeClipBadge(iconName, text = "", title = "") {
  const badge = document.createElement("span");
  badge.className = "nle-clip-badge";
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

  if (trackType === "v1" && (c.repeat || 1) > 1) {
    wrap.appendChild(makeClipBadge("repeat", `${c.repeat}\u00D7`, `Repeat ${c.repeat}\u00D7`));
  }

  if (trackType === "v1" && c.pingpong) {
    wrap.appendChild(makeClipBadge(null, "PP", "Ping-pong"));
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
    .map((cfg) => ({ label: cfg.label, val: Number(kf.hooks?.[cfg.key] ?? 0) }))
    .filter((item) => item.val > 0.005)
    .sort((a, b) => b.val - a.val)
    .slice(0, 3)
    .map((item) => `${item.label} ${item.val.toFixed(2)}`);
  const hooksText = active.length > 0 ? active.join(", ") : "All 0";
  return `${kf.t.toFixed(2)}s [${easeLabel}] \u00B7 ${hooksText}`;
}

export function formatV2KfTooltip(kf) {
  const easeLbl = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
  return `${kf.t.toFixed(2)}s [${easeLbl}] \u00B7 X:${kf.x.toFixed(2)} Y:${kf.y.toFixed(2)} Op:${kf.opacity.toFixed(2)}`;
}

export function formatRampKfTooltip(ramp, kf) {
  const easeLabel = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
  const hooks = Array.isArray(ramp?.hooks) ? ramp.hooks : [];
  const active = hooks
    .map((key) => ({ label: HOOK_BY_KEY[key]?.label || key, val: Number(kf.values?.[key] ?? 0) }))
    .filter((item) => item.val > 0.005)
    .sort((a, b) => b.val - a.val)
    .slice(0, 3)
    .map((item) => `${item.label} ${item.val.toFixed(2)}`);
  const hooksText = active.length > 0 ? active.join(", ") : "All 0";
  return `${kf.t.toFixed(2)}s [${easeLabel}] \u00B7 ${hooksText}`;
}

function getRampNormalizedLevel(ramp, vals) {
  const hooks = Array.isArray(ramp?.hooks) ? ramp.hooks : [];
  if (hooks.length === 0 || !vals) return 0;
  let peak = 0;
  let sum = 0;
  let active = 0;
  for (const key of hooks) {
    const raw = Number(vals[key] ?? 0);
    if (raw > 0) {
      const max = HOOK_BY_KEY[key]?.max || 1;
      const norm = clamp(raw / max, 0, 1);
      if (norm > peak) peak = norm;
      sum += norm;
      active++;
    }
  }
  if (active === 0) return 0;
  const avg = sum / active;
  return clamp(peak * 0.65 + avg * 0.35, 0, 1);
}

function getHooksNormalizedLevel(hooks) {
  if (!hooks) return 0;
  const master = clamp(Number(hooks.intensity ?? 1.0), 0, 2.0);
  let peak = 0;
  let sum = 0;
  let active = 0;
  for (const cfg of HOOK_DEFS) {
    const raw = Number(hooks[cfg.key] ?? 0);
    if (raw > 0) {
      const norm = clamp(raw / (cfg.max || 1), 0, 1);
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
    const clipEl = document.createElement("div");
    clipEl.className = "nle-clip nle-clip-v1";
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
    if ((Number(c.repeat) || 1) > 1 || c.pingpong) {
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
    const clipEl = document.createElement("div");
    clipEl.className = `nle-clip nle-clip-${trackType}`;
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
    if ((Number(c.repeat) || 1) > 1 || c.pingpong) {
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

export function renderFxRampSvg() {
  const svg = el("fx-ramp-svg");
  if (!svg) return;
  const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  if (kfs.length < 2) {
    svg.innerHTML = "";
    return;
  }
  const dur = Math.max(0.01, getTimelineDuration());
  const samples = 120;
  let lineD = "";
  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const t = frac * dur;
    const x = (frac * 1000).toFixed(2);
    const lvl = getHooksNormalizedLevel(interpolateGlobalKeyframes(t));
    const y = (96 - lvl * 88).toFixed(2);
    lineD += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  const fillD = `M 0 100 ${lineD.replace(/^M /, "L ")} L 1000 100 Z`;
  svg.innerHTML = `<path class="fx-ramp-fill" d="${fillD}"></path><path class="fx-ramp-stroke" d="${lineD}"></path>`;
}

export function renderRampLaneSvg(ramp, svgEl) {
  if (!svgEl) return;
  const kfs = Array.isArray(ramp?.keyframes) ? ramp.keyframes : [];
  const hooks = Array.isArray(ramp?.hooks) ? ramp.hooks : [];
  if (kfs.length < 2 || hooks.length === 0) {
    svgEl.innerHTML = "";
    return;
  }
  const dur = Math.max(0.01, getTimelineDuration());
  const samples = 120;
  let lineD = "";
  for (let i = 0; i <= samples; i++) {
    const frac = i / samples;
    const t = frac * dur;
    const x = (frac * 1000).toFixed(2);
    const lvl = getRampNormalizedLevel(ramp, interpolateFxRamp(ramp, t));
    const y = (96 - lvl * 88).toFixed(2);
    lineD += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  const fillD = `M 0 100 ${lineD.replace(/^M /, "L ")} L 1000 100 Z`;
  const color = ramp.color || "var(--track-gfx)";
  svgEl.innerHTML = `<path class="fx-ramp-fill" style="fill: color-mix(in srgb, ${color} 24%, transparent)" d="${fillD}"></path><path class="fx-ramp-stroke" style="stroke: ${color}" d="${lineD}"></path>`;
}

export function renderFxTrack() {
  const track = el("nle-fx-track");
  const gfxTrack = el("nle-gfx-track");
  const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
  const dur = getTimelineDuration();

  if (track) {
    if (state.segments.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Pass-through</div>';
    } else {
      sortSegments();
      const frag = document.createDocumentFragment();
      state.segments.forEach((seg, idx) => {
        const segEl = document.createElement("div");
        segEl.className = "nle-segment";
        segEl.dataset.segId = String(seg.id);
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

        const activeN = countActiveHooks(seg.hooks);
        const labelSpan = document.createElement("span");
        labelSpan.className = "nle-seg-label";
        labelSpan.textContent = seg.mode === "none" ? `FX #${idx + 1} (Clean)` : `FX #${idx + 1} (${activeN})`;
        segEl.appendChild(labelSpan);

        const hL = document.createElement("div");
        hL.className = "nle-handle-l";
        const hR = document.createElement("div");
        hR.className = "nle-handle-r";

        segEl.append(hL, hR);
        frag.appendChild(segEl);
      });
      track.replaceChildren(frag);
    }
  }

  if (gfxTrack) {
    let rampSvg = el("fx-ramp-svg");
    if (!rampSvg) {
      rampSvg = document.createElementNS(SVG_NS, "svg");
      rampSvg.id = "fx-ramp-svg";
      rampSvg.setAttribute("class", "fx-ramp-svg");
      rampSvg.setAttribute("viewBox", "0 0 1000 100");
      rampSvg.setAttribute("preserveAspectRatio", "none");
    }
    const frag = document.createDocumentFragment();
    frag.appendChild(rampSvg);

    if (kfs.length === 0) {
      rampSvg.innerHTML = "";
      const emptyEl = document.createElement("div");
      emptyEl.className = "nle-track-empty";
      emptyEl.textContent = "Global Keyframes";
      frag.appendChild(emptyEl);
      gfxTrack.replaceChildren(frag);
    } else {
      gfxTrack.replaceChildren(frag);
      renderFxRampSvg();
      const kfFrag = document.createDocumentFragment();
      for (const kf of kfs) {
        const diamond = document.createElement("div");
        diamond.className = "fx-kf-diamond";
        if (Math.abs(kf.t - state.playheadSec) <= 0.05) {
          diamond.classList.add("active");
        }
        if (
          state.selectedKeyframe &&
          state.selectedKeyframe.kind === "global" &&
          Math.abs(kf.t - state.selectedKeyframe.t) <= 0.02
        ) {
          diamond.classList.add("selected-kf");
        }
        const pct = dur > 0 ? clamp((kf.t / dur) * 100, 0, 100) : 0;
        diamond.style.left = `${pct.toFixed(3)}%`;
        diamond.dataset.kfT = String(kf.t);
        diamond.title = formatKfTooltip(kf);
        kfFrag.appendChild(diamond);
      }
      gfxTrack.appendChild(kfFrag);
    }
  }

  const labelsContainer = document.querySelector(".nle-track-labels");
  const tracksInner = el("nle-tracks-inner");
  if (labelsContainer) {
    labelsContainer.querySelectorAll(".nle-label-ramp").forEach((node) => node.remove());
  }
  if (tracksInner) {
    tracksInner.querySelectorAll(".nle-ramp-track").forEach((node) => node.remove());
  }

  const ramps = Array.isArray(state.fxRamps) ? state.fxRamps : [];
  const collapseBtn = el("gfx-ramps-collapse-btn");
  if (collapseBtn) {
    collapseBtn.classList.toggle("hidden", ramps.length === 0);
    collapseBtn.textContent = state.fxRampsCollapsed ? "\u25B8" : "\u25BE";
  }

  if (!state.fxRampsCollapsed && ramps.length > 0) {
    let labelAnchor = labelsContainer?.querySelector(".nle-label-gfx") || null;
    let trackAnchor = gfxTrack || null;
    const selectedRamp = getSelectedFxRamp();

    for (const ramp of ramps) {
      const isSelected = Boolean(selectedRamp && selectedRamp.id === ramp.id);
      const hooks = Array.isArray(ramp.hooks) ? ramp.hooks : [];
      const rampKfs = Array.isArray(ramp.keyframes) ? ramp.keyframes : [];

      if (labelsContainer && labelAnchor) {
        const labelEl = document.createElement("div");
        labelEl.className = "nle-track-label nle-label-ramp";
        if (isSelected) labelEl.classList.add("selected");
        labelEl.dataset.rampId = String(ramp.id);
        labelEl.style.setProperty("--ramp-color", ramp.color || "var(--track-gfx)");
        labelEl.addEventListener("click", () => {
          emit("ramp:select", ramp.id);
        });

        const nameSpan = document.createElement("span");
        nameSpan.className = "ramp-label-name";
        nameSpan.textContent = ramp.name;
        nameSpan.title = `${ramp.name} (double-click to rename)`;
        nameSpan.addEventListener("dblclick", (e) => {
          e.stopPropagation();
          const next = window.prompt("Rename FX Ramp:", ramp.name);
          if (next !== null) renameFxRamp(ramp.id, next);
        });

        const countBadge = document.createElement("span");
        countBadge.className = "ramp-hook-count";
        countBadge.textContent = String(hooks.length);
        countBadge.title = `${hooks.length} hook${hooks.length === 1 ? "" : "s"} in cluster`;

        const bypassBtn = document.createElement("button");
        bypassBtn.type = "button";
        bypassBtn.className = "ramp-bypass-btn";
        if (!ramp.enabled) bypassBtn.classList.add("muted");
        bypassBtn.textContent = "FX";
        bypassBtn.title = ramp.enabled ? "Bypass FX Ramp" : "Enable FX Ramp";
        bypassBtn.setAttribute("aria-pressed", String(!ramp.enabled));
        bypassBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleFxRampEnabled(ramp.id);
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "ramp-del-btn";
        delBtn.textContent = "\u00D7";
        delBtn.title = "Delete FX Ramp";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          deleteFxRamp(ramp.id);
        });

        labelEl.append(nameSpan, countBadge, bypassBtn, delBtn);
        labelAnchor.after(labelEl);
        labelAnchor = labelEl;
      }

      if (tracksInner && trackAnchor) {
        const laneEl = document.createElement("div");
        laneEl.className = "nle-track nle-ramp-track";
        if (!ramp.enabled) laneEl.classList.add("ramp-disabled");
        if (isSelected) laneEl.classList.add("selected");
        laneEl.dataset.rampId = String(ramp.id);
        laneEl.style.setProperty("--ramp-color", ramp.color || "var(--track-gfx)");

        const svgEl = document.createElementNS(SVG_NS, "svg");
        svgEl.setAttribute("class", "fx-ramp-svg");
        svgEl.setAttribute("viewBox", "0 0 1000 100");
        svgEl.setAttribute("preserveAspectRatio", "none");
        laneEl.appendChild(svgEl);
        renderRampLaneSvg(ramp, svgEl);

        if (rampKfs.length === 0) {
          const emptyEl = document.createElement("div");
          emptyEl.className = "nle-track-empty";
          emptyEl.textContent = hooks.length > 0 ? `${ramp.name} (${hooks.length})` : `${ramp.name} (Empty)`;
          laneEl.appendChild(emptyEl);
        } else {
          for (const kf of rampKfs) {
            const diamond = document.createElement("div");
            diamond.className = "ramp-kf-diamond";
            if (Math.abs(kf.t - state.playheadSec) <= 0.05) {
              diamond.classList.add("active");
            }
            if (
              state.selectedKeyframe &&
              state.selectedKeyframe.kind === "ramp" &&
              state.selectedKeyframe.rampId === ramp.id &&
              Math.abs(kf.t - state.selectedKeyframe.t) <= 0.02
            ) {
              diamond.classList.add("selected-kf");
            }
            const pct = dur > 0 ? clamp((kf.t / dur) * 100, 0, 100) : 0;
            diamond.style.left = `${pct.toFixed(3)}%`;
            diamond.dataset.rampId = String(ramp.id);
            diamond.dataset.kfT = String(kf.t);
            diamond.title = formatRampKfTooltip(ramp, kf);
            laneEl.appendChild(diamond);
          }
        }

        trackAnchor.after(laneEl);
        trackAnchor = laneEl;
      }
    }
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
