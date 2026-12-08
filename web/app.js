(() => {
  const HOOK_CONFIG = [
    { key: "chroma_shift", label: "Chroma Shift", env: "CORRU_CHROMA_SHIFT", max: 2.0, group: "video", desc: "Chroma plane horizontal/vertical offset shift." },
    { key: "luma_quant", label: "Luma Posterize", env: "CORRU_LUMA_QUANT", max: 1.0, group: "video", desc: "Luma quantization bitcrush." },
    { key: "color_matrix", label: "Color Matrix Skew", env: "CORRU_COLOR_MATRIX", max: 1.0, group: "video", desc: "YUV color matrix warp and channel skew." },
    { key: "slice_jitter", label: "Slice Jitter", env: "CORRU_SLICE_JITTER", max: 1.0, group: "video", desc: "Horizontal slice displacement jitter." },
    { key: "temporal_echo", label: "Temporal Echo", env: "CORRU_TEMPORAL_ECHO", max: 1.0, group: "video", desc: "Previous-frame echo blend." },
    { key: "bitplane_rot", label: "Bitplane Rot", env: "CORRU_BITPLANE_ROT", max: 1.0, group: "video", desc: "Bitplane XOR and bitmask corruption." },
    { key: "block_scramble", label: "Macroblock Scramble", env: "CORRU_BLOCK_SCRAMBLE", max: 1.0, group: "video", desc: "Macroblock spatial swap and scramble." },
    { key: "scanline_tear", label: "VHS Scanline Tear", env: "CORRU_SCANLINE_TEAR", max: 1.0, group: "video", desc: "Horizontal scanline wave and tear." },
    { key: "frame_chaos", label: "Frame Drop/Freeze", env: "CORRU_FRAME_CHAOS", max: 1.0, group: "video", desc: "Video frame freeze and drop/skip." },
    { key: "header_pts", label: "Timestamp Jitter", env: "CORRU_HEADER_PTS", max: 1.0, group: "stream", desc: "Packet and frame PTS timestamp jitter." },
    { key: "header_meta", label: "Header & Color Tags", env: "CORRU_HEADER_META", max: 1.0, group: "stream", desc: "Color metadata, container metadata, and keyframe flag skew." },
    { key: "audio_drift", label: "Audio Wow/Flutter", env: "CORRU_AUDIO_DRIFT", max: 1.0, group: "audio", desc: "Audio sample timing and phase drift." },
    { key: "audio_crush", label: "Audio Bitcrush", env: "CORRU_AUDIO_CRUSH", max: 1.0, group: "audio", desc: "Audio sample-hold and bit-depth crush." },
    { key: "audio_stutter", label: "Tape Stutter", env: "CORRU_AUDIO_STUTTER", max: 1.0, group: "audio", desc: "Micro-buffer stutter, skip, and reverse-grain." },
    { key: "audio_feedback", label: "Resonant Comb Delay", env: "CORRU_AUDIO_FEEDBACK", max: 1.0, group: "audio", desc: "Comb-filter feedback delay." },
    { key: "audio_fold", label: "Wavefolder Overdrive", env: "CORRU_AUDIO_FOLD", max: 1.0, group: "audio", desc: "Wavefolder, asymmetric overdrive, and bit-XOR." },
    { key: "audio_stereo", label: "Stereo Phase Skew", env: "CORRU_AUDIO_STEREO", max: 1.0, group: "audio", desc: "Stereo phase wobble, cross-bleed, and delay skew." },
    { key: "audio_pitch", label: "Tape Chew Pitch", env: "CORRU_AUDIO_PITCH", max: 1.0, group: "audio", desc: "Varispeed pitch wobble." },
    { key: "packet_nibble", label: "Packet Byte Nibble", env: "CORRU_PACKET_NIBBLE", max: 1.0, group: "stream", desc: "Encoded packet nibble flip." },
    { key: "chroma_swap", label: "Chroma Swap", env: "CORRU_CHROMA_SWAP", max: 1.0, group: "video", desc: "Chroma plane swap, rotation, and luma bleed." },
    { key: "feedback_trail", label: "Feedback Trail", env: "CORRU_FEEDBACK_TRAIL", max: 1.0, group: "video", desc: "Nonlinear bright-pixel feedback persistence and smear." },
    { key: "edge_ring", label: "DCT Edge Ring", env: "CORRU_EDGE_RING", max: 1.0, group: "video", desc: "8x8 block boundary discontinuity and edge ringing." },
    { key: "pixel_melt", label: "Gravity Pixel Melt", env: "CORRU_PIXEL_MELT", max: 1.0, group: "video", desc: "Luma-driven pixel gravity drip." },
    { key: "interlace_hell", label: "Interlace Comb", env: "CORRU_INTERLACE_HELL", max: 1.0, group: "video", desc: "Alternating row temporal mixing and field jitter." },
    { key: "audio_robot", label: "Robot Vocoder", env: "CORRU_AUDIO_ROBOT", max: 1.0, group: "audio", desc: "Periodic ring modulation and square-wave gating." },
    { key: "audio_reverse", label: "Backwards Tape", env: "CORRU_AUDIO_REVERSE", max: 1.0, group: "audio", desc: "Intermittent reverse-tape burst and stereo ping-pong echo." },
    { key: "audio_clip", label: "Sub-Harmonic Clip", env: "CORRU_AUDIO_CLIP", max: 1.0, group: "audio", desc: "Asymmetric clipping and sub-harmonic rectifier." },
    { key: "demux_rot", label: "Demuxer Datamosh", env: "CORRU_DEMUX_ROT", max: 1.0, group: "stream", desc: "Incoming non-keyframe video packet payload corruption." },
    { key: "decode_skip", label: "Decoder Slice Skip", env: "CORRU_DECODE_SKIP", max: 1.0, group: "stream", desc: "Decoded video frame slice shift and frame hold." },
    { key: "nal_smash", label: "NAL Slice Smash", env: "CORRU_NAL_SMASH", max: 1.0, group: "stream", desc: "Encoded NAL unit payload corruption." },
    { key: "ref_desync", label: "Reference Desync", env: "CORRU_REF_DESYNC", max: 1.0, group: "stream", desc: "Reference frame and packet timestamp desync." },
    { key: "bitstream_chop", label: "Bitstream Chop", env: "CORRU_BITSTREAM_CHOP", max: 1.0, group: "stream", desc: "Compressed bitstream packet truncation and bitflip." },
    { key: "mem_poison", label: "Decoder Memory Poison", env: "CORRU_MEM_POISON", max: 1.0, group: "stream", desc: "Decoded frame buffer memory poison." },
    { key: "datamosh", label: "I-Frame Datamosh", env: "CORRU_DATAMOSH", max: 1.0, group: "stream", desc: "Keyframe removal and P-frame motion bloom." },
  ];

  const HOOK_BY_KEY = Object.fromEntries(HOOK_CONFIG.map((cfg) => [cfg.key, cfg]));

  const ELF_MODE_LABELS = {
    none: "None (Clean)",
    "quant-skew": "Quantization Skew",
    "zigzag-swap": "Zigzag Scan Swap",
    "float-drift": "DCT Float Drift",
    "rodata-nudge": "Lookup Table Nudge",
    "raw-rodata": "Raw .rodata Fuzz",
    "text-nudge": "x86 Instruction Nudge",
    "simd-warp": "SIMD Vector Warp",
    all: "All ELF Tables",
  };

  const PRESET_LABELS = {
    "subtle-rot": "Subtle Rot",
    "chroma-bleed": "Chroma Bleed",
    "quant-melt": "Quantization Melt",
    "tape-ghost": "Tape Ghost",
    "codec-bruise": "Codec Bruise",
    "audio-warp": "Audio Warp",
    "full-spectrum": "Full Spectrum",
    "tape-chew": "Tape Chew",
    "vhs-tear": "VHS Tear",
    "bit-rot": "Bit Rot",
    "header-crime": "Header Crime",
    datamosh: "Datamosh",
    "datamosh-rot": "Datamosh Rot",
    "acid-melt": "Acid Melt",
    "interlace-cursed": "Interlace Cursed",
    "bitstream-rot": "Bitstream Rot",
    nuclear: "Nuclear",
  };

  const FRIENDLY_NAMES_STORAGE_KEY = "corru_friendly_names";
  const ACCENT_STORAGE_KEY = "corru_accent";
  const SNAP_STORAGE_KEY = "corru_snap";
  const LIVE_FX_STORAGE_KEY = "corru_live_fx";
  const LIVE_FX_KEYS = [
    "color_matrix",
    "chroma_swap",
    "chroma_shift",
    "luma_quant",
    "bitplane_rot",
    "scanline_tear",
    "slice_jitter",
    "block_scramble",
    "pixel_melt",
    "edge_ring",
    "temporal_echo",
    "feedback_trail",
    "interlace_hell",
    "mem_poison",
  ];
  let prevCanvasData = null;
  let fxScratchData = null;
  const ACCENT_PRESETS = new Set(["cyan", "amber", "crimson", "emerald", "violet", "grey"]);
  const MIN_SEG_LEN = 0.05;
  const MIN_CLIP_LEN = 0.05;
  const MAX_HISTORY = 50;
  const undoStack = [];
  const redoStack = [];
  let sliderDragPushed = false;
  let autosaveTimer = null;
  let autosaveDirty = false;
  let isRestoring = false;
  let autosaveReady = false;

  function loadFriendlyNamesPref() {
    try {
      const val = localStorage.getItem(FRIENDLY_NAMES_STORAGE_KEY);
      return val === null ? true : val === "true";
    } catch {
      return true;
    }
  }

  function saveFriendlyNamesPref(enabled) {
    try {
      localStorage.setItem(FRIENDLY_NAMES_STORAGE_KEY, String(Boolean(enabled)));
    } catch {
      // Ignore storage errors
    }
  }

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

  function loadSnapPref() {
    try {
      const val = localStorage.getItem(SNAP_STORAGE_KEY);
      return val === null ? true : val === "true";
    } catch {
      return true;
    }
  }

  function applySnapState(enabled, persist = true) {
    state.snap = Boolean(enabled);
    const btn = $("nle-snap-btn");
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

  function loadLiveFxPref() {
    try {
      const val = localStorage.getItem(LIVE_FX_STORAGE_KEY);
      return val === null ? true : val === "true";
    } catch {
      return true;
    }
  }

  function applyLiveFxState(enabled, persist = true) {
    state.liveFx = Boolean(enabled);
    const btn = $("transport-live-fx-btn");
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

  function createDefaultHooks(intensity = 1.0) {
    const hooks = { intensity };
    for (const cfg of HOOK_CONFIG) {
      hooks[cfg.key] = 0;
    }
    return hooks;
  }

  function cloneHooks(hooks) {
    const src = hooks || {};
    const out = { intensity: Number(src.intensity ?? 1.0) };
    for (const cfg of HOOK_CONFIG) {
      out[cfg.key] = Number(src[cfg.key] ?? 0);
    }
    return out;
  }

  const VALID_EASES = ["linear", "ease_in", "ease_out", "hold"];
  const EASE_LABELS = {
    linear: "Linear",
    ease_in: "Ease In",
    ease_out: "Ease Out",
    hold: "Hold",
  };

  function normalizeEase(ease) {
    const s = String(ease || "linear").trim().toLowerCase();
    return VALID_EASES.includes(s) ? s : "linear";
  }

  function applyEase(u, ease) {
    const c = clamp(u, 0, 1);
    if (ease === "ease_in") return c * c;
    if (ease === "ease_out") return 1 - (1 - c) * (1 - c);
    if (ease === "hold") return c >= 0.9999 ? 1 : 0;
    return c;
  }

  function cloneKeyframes(kfs) {
    if (!Array.isArray(kfs)) return [];
    return kfs
      .filter((kf) => kf && typeof kf === "object")
      .map((kf) => ({
        t: round2(Number(kf.t) || 0),
        ease: normalizeEase(kf.ease),
        hooks: cloneHooks(kf.hooks),
      }))
      .sort((a, b) => a.t - b.t);
  }

  function cloneV2Keyframes(kfs) {
    if (!Array.isArray(kfs)) return [];
    return kfs
      .filter((kf) => kf && typeof kf === "object")
      .map((kf) => ({
        t: round2(Math.max(0, Number(kf.t) || 0)),
        x: round2(clamp(Number(kf.x ?? 0.5), 0, 1)),
        y: round2(clamp(Number(kf.y ?? 0.5), 0, 1)),
        opacity: round2(clamp(Number(kf.opacity ?? 1), 0, 1)),
        ease: normalizeEase(kf.ease),
      }))
      .sort((a, b) => a.t - b.t);
  }

  function cloneV2Clip(c) {
    return {
      ...c,
      keyframes: cloneV2Keyframes(c.keyframes),
    };
  }

  function cloneSegment(s) {
    return {
      ...s,
      fade_in: Math.max(0, Number(s.fade_in) || 0),
      fade_out: Math.max(0, Number(s.fade_out) || 0),
      hooks: cloneHooks(s.hooks),
    };
  }

  function interpolateV2Transform(clip, localT) {
    const base = {
      x: clamp(Number(clip.x ?? 0.5), 0, 1),
      y: clamp(Number(clip.y ?? 0.5), 0, 1),
      opacity: clamp(Number(clip.opacity ?? 1), 0, 1),
    };
    const kfs = Array.isArray(clip.keyframes) ? clip.keyframes : [];
    if (kfs.length === 0) return base;
    const sorted = kfs.slice().sort((a, b) => a.t - b.t);
    if (sorted.length === 1 || localT <= sorted[0].t) {
      return { x: sorted[0].x, y: sorted[0].y, opacity: sorted[0].opacity };
    }
    const last = sorted[sorted.length - 1];
    if (localT >= last.t) {
      return { x: last.x, y: last.y, opacity: last.opacity };
    }
    let a = sorted[0];
    let b = last;
    for (let i = 0; i < sorted.length - 1; i++) {
      if (localT >= sorted[i].t && localT <= sorted[i + 1].t) {
        a = sorted[i];
        b = sorted[i + 1];
        break;
      }
    }
    const span = b.t - a.t;
    if (span <= 1e-6) return { x: a.x, y: a.y, opacity: a.opacity };
    const alpha = applyEase(clamp((localT - a.t) / span, 0, 1), normalizeEase(a.ease));
    return {
      x: a.x + (b.x - a.x) * alpha,
      y: a.y + (b.y - a.y) * alpha,
      opacity: a.opacity + (b.opacity - a.opacity) * alpha,
    };
  }

  function interpolateGlobalKeyframes(t) {
    const kfs = state.globalKeyframes;
    if (!Array.isArray(kfs) || kfs.length === 0) return state.globalHooks;
    if (kfs.length === 1) return kfs[0].hooks;
    const sorted = kfs.slice().sort((a, b) => a.t - b.t);
    if (t <= sorted[0].t) return sorted[0].hooks;
    if (t >= sorted[sorted.length - 1].t) return sorted[sorted.length - 1].hooks;
    let a = sorted[0];
    let b = sorted[sorted.length - 1];
    for (let i = 0; i < sorted.length - 1; i++) {
      if (t >= sorted[i].t && t <= sorted[i + 1].t) {
        a = sorted[i];
        b = sorted[i + 1];
        break;
      }
    }
    const span = b.t - a.t;
    if (span <= 1e-6) return a.hooks;
    const alpha = applyEase(clamp((t - a.t) / span, 0, 1), normalizeEase(a.ease));
    const intA = Number(a.hooks.intensity ?? 1.0);
    const intB = Number(b.hooks.intensity ?? 1.0);
    const out = { intensity: intA + (intB - intA) * alpha };
    for (const cfg of HOOK_CONFIG) {
      const va = Number(a.hooks[cfg.key] ?? 0);
      const vb = Number(b.hooks[cfg.key] ?? 0);
      out[cfg.key] = va + (vb - va) * alpha;
    }
    return out;
  }

  const AUDIO_TRACKS = ["a1", "a2", "a3"];
  const ALL_TRACKS = ["v2", "v1", "a1", "a2", "a3", "fx"];
  const SVG_NS = "http://www.w3.org/2000/svg";

  function createDefaultMutedTracks() {
    return { v2: false, v1: false, a1: false, a2: false, a3: false, fx: false };
  }

  function isAudioTrack(track) {
    return AUDIO_TRACKS.includes(track);
  }

  function getAudioTrackArray(track) {
    return isAudioTrack(track) ? state[track] : state.a1;
  }

  function getAudioPreviewEl(track) {
    return $(`${track}-preview-audio`);
  }

  function svgIcon(name, size = 12) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 12 12");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.classList.add("corru-icon");

    const add = (tag, attrs) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
      svg.appendChild(node);
    };

    switch (name) {
      case "speaker":
        add("polygon", { points: "2,4.2 4.4,4.2 7,2 7,10 4.4,7.8 2,7.8" });
        add("path", { d: "M8.8 4.1a2.6 2.6 0 0 1 0 3.8" });
        break;
      case "mute":
        add("polygon", { points: "2,4.2 4.4,4.2 7,2 7,10 4.4,7.8 2,7.8" });
        add("path", { d: "M8.6 4.4l2.2 3.2M10.8 4.4l-2.2 3.2" });
        break;
      case "reverse":
        add("path", { d: "M9.5 6H2.5M5.2 3.3L2.5 6l2.7 2.7" });
        break;
      case "flip":
        add("path", { d: "M6 1.8v8.4M2 4l2.4 2L2 8zM10 4L7.6 6 10 8z" });
        break;
      case "repeat":
        add("path", { d: "M2.5 4.6A3.4 3.4 0 0 1 8.8 3.6l.7.7M9.5 2.4v2h-2M9.5 7.4A3.4 3.4 0 0 1 3.2 8.4l-.7-.7M2.5 9.6v-2h2" });
        break;
      case "fx":
        add("polygon", { points: "6.8,1.5 2.6,6.7 5.8,6.7 5.2,10.5 9.4,5.3 6.2,5.3" });
        break;
      case "bypass":
        add("circle", { cx: "6", cy: "6", r: "4.2" });
        add("path", { d: "M3 9L9 3" });
        break;
      case "cut":
        add("path", { d: "M3.2 2.5L8.8 9.5M8.8 2.5L3.2 9.5" });
        break;
      default:
        break;
    }
    return svg;
  }

  const state = {
    presets: {},
    inputs: [],
    selectedMediaPath: null,
    elfModes: [],
    libs: [],
    busy: false,
    friendlyNames: loadFriendlyNamesPref(),
    hookFilter: "all",
    hookSearch: "",
    globalHooks: createDefaultHooks(1.0),
    globalKeyframes: [],
    defaultGlobalEase: "linear",
    defaultV2Ease: "linear",
    v1: [],
    v2: [],
    a1: [],
    a2: [],
    a3: [],
    mutedTracks: createDefaultMutedTracks(),
    segments: [],
    selection: { type: null, id: null }, // type: 'v1' | 'v2' | 'a1' | 'a2' | 'a3' | 'seam' | 'fx'
    selectedKeyframe: null, // { kind: 'global' | 'v2', t, v2Id }
    lastClickedTrack: null,
    nextId: 1,
    playheadSec: 0,
    isPlaying: false,
    lastTickTs: null,
    pendingSeekOffset: null,
    pendingV2SeekOffset: null,
    pendingAudioSeekOffsets: { a1: null, a2: null, a3: null },
    previewRafId: null,
    canvasSnapGuide: null,
    syncAB: false,
    loop: false,
    zoom: 1.0,
    snap: loadSnapPref(),
    liveFx: loadLiveFxPref(),
    dragState: null,
    draggingMedia: null,
    outputFilename: "",
    lastOutputFilename: "",
    activeTab: "transcode",
    lastFxDuration: 2.0,
  };

  const $ = (id) => document.getElementById(id);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function captureSnapshot() {
    return {
      v1: state.v1.map((c) => ({ ...c })),
      v2: state.v2.map(cloneV2Clip),
      a1: state.a1.map((c) => ({ ...c })),
      a2: state.a2.map((c) => ({ ...c })),
      a3: state.a3.map((c) => ({ ...c })),
      mutedTracks: { ...state.mutedTracks },
      segments: state.segments.map(cloneSegment),
      globalHooks: cloneHooks(state.globalHooks),
      globalKeyframes: cloneKeyframes(state.globalKeyframes),
      elfMode: $("elf-mode-select") ? $("elf-mode-select").value : "none",
      elfIntensity: $("elf-intensity-input") ? Number($("elf-intensity-input").value) : 0.25,
      elfLibs: getCheckedLibs(),
      codec: $("codec-select") ? $("codec-select").value : "libx264",
      seed: $("seed-input") ? $("seed-input").value : "42",
      selected: { ...state.selection },
      nextId: state.nextId,
    };
  }

  function restoreSnapshot(snap) {
    state.v1 = snap.v1.map((c) => ({ ...c }));
    state.v2 = snap.v2.map(cloneV2Clip);
    state.a1 = (snap.a1 || []).map((c) => ({ ...c }));
    state.a2 = (snap.a2 || []).map((c) => ({ ...c }));
    state.a3 = (snap.a3 || []).map((c) => ({ ...c }));
    state.mutedTracks = { ...createDefaultMutedTracks(), ...(snap.mutedTracks || {}) };
    state.segments = (snap.segments || []).map(cloneSegment);
    state.globalHooks = cloneHooks(snap.globalHooks);
    state.globalKeyframes = cloneKeyframes(snap.globalKeyframes);
    state.selection = snap.selected ? { ...snap.selected } : { type: null, id: null };
    state.selectedKeyframe = null;
    state.nextId = Math.max(state.nextId, snap.nextId || 1);

    if ($("elf-mode-select") && snap.elfMode !== undefined) $("elf-mode-select").value = snap.elfMode;
    if ($("elf-intensity-input") && snap.elfIntensity !== undefined) {
      $("elf-intensity-input").value = String(snap.elfIntensity);
      $("elf-intensity-val").textContent = Number(snap.elfIntensity).toFixed(2);
      updateRangePct($("elf-intensity-input"));
    }
    if (snap.elfLibs) setCheckedLibs(snap.elfLibs);
    if ($("codec-select") && snap.codec !== undefined) $("codec-select").value = snap.codec;
    if ($("seed-input") && snap.seed !== undefined) $("seed-input").value = String(snap.seed);

    if (state.selection.type === "fx") {
      const seg = getSelectedFxSegment();
      syncHooksUI(seg ? seg.hooks : state.globalHooks);
    } else {
      syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
    }
    renderAll();
  }

  function updateHistoryButtons() {
    const canUndo = undoStack.length > 0;
    const canRedo = redoStack.length > 0;
    const uBtn = $("nle-undo-btn");
    const rBtn = $("nle-redo-btn");
    const muBtn = $("menu-undo-btn");
    const mrBtn = $("menu-redo-btn");
    if (uBtn) uBtn.disabled = !canUndo;
    if (rBtn) rBtn.disabled = !canRedo;
    if (muBtn) muBtn.disabled = !canUndo;
    if (mrBtn) mrBtn.disabled = !canRedo;
  }

  function pushHistory() {
    undoStack.push(captureSnapshot());
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    redoStack.length = 0;
    updateHistoryButtons();
    scheduleAutosave();
  }

  function undo() {
    if (undoStack.length === 0) return;
    redoStack.push(captureSnapshot());
    if (redoStack.length > MAX_HISTORY) redoStack.shift();
    const snap = undoStack.pop();
    restoreSnapshot(snap);
    updateHistoryButtons();
  }

  function redo() {
    if (redoStack.length === 0) return;
    undoStack.push(captureSnapshot());
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    const snap = redoStack.pop();
    restoreSnapshot(snap);
    updateHistoryButtons();
  }

  function formatBytes(bytes) {
    if (!bytes) return "-";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatTimecode(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
  }

  function setStatus(text, kind = "") {
    const badge = $("status-badge");
    if (!badge) return;
    badge.textContent = text;
    badge.className = `status-badge ${kind}`.trim();
  }

  function setBusy(isBusy, label = "idle") {
    state.busy = isBusy;
    $("run-transcode-btn").disabled = isBusy;
    $("upload-btn").disabled = isBusy;
    const sanBtn = $("output-sanitize-btn");
    if (sanBtn) sanBtn.disabled = isBusy;
    setStatus(label, isBusy ? "busy" : "");
  }

  // --- Track Duration Helpers ---

  function v1EffDur(c) {
    const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
    const mult = (c.pingpong ? 2 : 1) * (Number(c.repeat) || 1);
    const spd = clamp(Number(c.speed) || 1, 0.25, 4.0);
    return Math.max(MIN_CLIP_LEN, (seg * mult) / spd);
  }

  function v2EffDur(c) {
    const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
    const spd = clamp(Number(c.speed) || 1, 0.25, 4.0);
    return Math.max(MIN_CLIP_LEN, seg / spd);
  }

  function a1EffDur(c) {
    const seg = Math.max(MIN_CLIP_LEN, (Number(c.out_sec) || 0) - (Number(c.in_sec) || 0));
    const spd = clamp(Number(c.speed) || 1, 0.25, 4.0);
    return Math.max(MIN_CLIP_LEN, seg / spd);
  }

  function v1ClipStart(c) {
    return Math.max(0, Number(c.timeline_start) || 0);
  }

  function v1ClipEnd(c) {
    return v1ClipStart(c) + v1EffDur(c);
  }

  function sortV1() {
    state.v1.sort((a, b) => v1ClipStart(a) - v1ClipStart(b));
  }

  function v1Duration() {
    return state.v1.reduce((m, c) => Math.max(m, v1ClipEnd(c)), 0);
  }

  function totalDuration() {
    const d1 = v1Duration();
    const d2 = state.v2.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + v2EffDur(c)), 0);
    let dAudio = 0;
    for (const track of AUDIO_TRACKS) {
      const list = getAudioTrackArray(track);
      const d = list.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + a1EffDur(c)), 0);
      if (d > dAudio) dAudio = d;
    }
    return Math.max(d1, d2, dAudio);
  }

  function getTimelineDuration() {
    return Math.max(1.0, totalDuration());
  }

  // --- Friendly Names & Labels ---

  function getHookLabel(cfg) {
    return state.friendlyNames ? cfg.label : cfg.env;
  }

  function getElfModeLabel(mode) {
    return state.friendlyNames && ELF_MODE_LABELS[mode] ? ELF_MODE_LABELS[mode] : mode;
  }

  function getPresetLabel(name) {
    return state.friendlyNames && PRESET_LABELS[name] ? PRESET_LABELS[name] : name;
  }

  function renderPresetsMenu() {
    const menu = $("menu-presets-dropdown");
    if (!menu) return;
    menu.innerHTML = "";
    const names = Object.keys(state.presets);
    for (const name of names) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "menu-action";
      btn.setAttribute("role", "menuitem");
      btn.textContent = getPresetLabel(name);
      btn.addEventListener("click", () => {
        closeAllMenus();
        $("preset-select").value = name;
        applyPreset(name);
      });
      menu.appendChild(btn);
    }
  }

  function updateFriendlyLabels() {
    for (const cfg of HOOK_CONFIG) {
      const lbl = $(`label-${cfg.key}`);
      if (lbl) {
        if (lbl.firstChild && lbl.firstChild.nodeType === Node.TEXT_NODE) {
          lbl.firstChild.textContent = getHookLabel(cfg);
        } else {
          lbl.textContent = getHookLabel(cfg);
        }
      }
    }

    const elfSel = $("elf-mode-select");
    if (elfSel) {
      for (const opt of elfSel.options) {
        opt.textContent = getElfModeLabel(opt.value);
      }
    }

    const presetSel = $("preset-select");
    if (presetSel) {
      for (const opt of presetSel.options) {
        if (opt.value) opt.textContent = getPresetLabel(opt.value);
      }
    }

    const checkEl = $("menu-friendly-check");
    const toggleBtn = $("menu-friendly-toggle");
    if (checkEl) checkEl.textContent = state.friendlyNames ? "\u2713" : "";
    if (toggleBtn) toggleBtn.setAttribute("aria-checked", String(state.friendlyNames));

    renderPresetsMenu();
  }

  // --- Top Menubar Dropdowns ---

  function closeAllMenus() {
    document.querySelectorAll(".menu-item.open").forEach((el) => {
      el.classList.remove("open");
      const trig = el.querySelector(".menu-trigger");
      if (trig) trig.setAttribute("aria-expanded", "false");
    });
    closeContextMenu();
  }

  function closeContextMenu() {
    const menu = $("nle-context-menu");
    if (!menu) return;
    menu.classList.add("hidden");
    menu.innerHTML = "";
  }

  function openContextMenu(x, y, items) {
    const menu = $("nle-context-menu");
    if (!menu || !items || items.length === 0) return;
    closeAllMenus();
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

  function openMenu(item) {
    closeAllMenus();
    item.classList.add("open");
    const trig = item.querySelector(".menu-trigger");
    if (trig) trig.setAttribute("aria-expanded", "true");
  }

  function isAnyMenuOpen() {
    return Boolean(document.querySelector(".menu-item.open"));
  }

  function setupMenubar() {
    const items = document.querySelectorAll(".menu-item");
    items.forEach((item) => {
      const trig = item.querySelector(".menu-trigger");
      if (!trig) return;
      trig.addEventListener("click", (e) => {
        e.stopPropagation();
        const wasOpen = item.classList.contains("open");
        if (wasOpen) {
          closeAllMenus();
        } else {
          openMenu(item);
        }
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

  function handleMenuAction(action) {
    switch (action) {
      case "upload-media":
        $("upload-input").click();
        break;
      case "save-project":
        promptAndSaveProject();
        break;
      case "open-projects":
        switchTab("projects");
        break;
      case "import-project":
        if ($("import-project-input")) $("import-project-input").click();
        break;
      case "export-project":
        exportCurrentProjectJson();
        break;
      case "clear-sequence":
        clearSequence();
        break;
      case "download-output": {
        const dl = $("download-link");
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
        deleteSelected();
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
      case "toggle-log": {
        toggleLogDrawer();
        break;
      }
      case "open-keybinds":
        switchTab("help");
        break;
      case "open-help":
        switchTab("help");
        break;
      default:
        break;
    }
  }

  function toggleLogDrawer() {
    const det = $("log-details");
    if (!det) return;
    if (state.activeTab !== "output") {
      switchTab("output");
      det.open = true;
    } else {
      det.open = !det.open;
    }
    const btn = $("log-toggle-btn");
    if (btn) btn.classList.toggle("active", state.activeTab === "output" && det.open);
  }

  // --- Tabs ---

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-content").forEach((el) => {
      el.classList.toggle("active", el.id === `tab-${tabName}`);
    });
    if (tabName === "output") {
      const readyDot = $("output-ready-dot");
      if (readyDot) readyDot.classList.add("hidden");
    }
    let playLabel = state.isPlaying ? "Pause" : "Play";
    if (tabName === "output") {
      const outVid = $("output-video");
      playLabel = outVid && !outVid.paused && !outVid.ended ? "Pause" : "Play";
    }
    const playBtn = $("transport-play-btn");
    if (playBtn) playBtn.textContent = playLabel;
    const outPlayBtn = $("output-play-btn");
    if (outPlayBtn) {
      const outVid = $("output-video");
      outPlayBtn.textContent = outVid && !outVid.paused && !outVid.ended ? "Pause" : "Play";
    }
    if (tabName === "transcode") {
      renderPreviewFrame();
    } else if (tabName === "projects") {
      loadProjectsList();
    }
  }

  function switchDockTab(dockName) {
    document.querySelectorAll("#dock-tabs .dock-tab").forEach((btn) => {
      const active = btn.dataset.dock === dockName;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".dock-panel").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `dock-${dockName}`);
    });
  }

  function togglePlayPause() {
    if (state.activeTab === "output") {
      const vid = $("output-video");
      if (!vid || !vid.src) return;
      if (vid.paused || vid.ended) {
        vid.play().catch(() => {});
      } else {
        vid.pause();
      }
      return;
    }
    if (state.isPlaying) {
      pauseSequence();
    } else {
      startSequencePlay();
    }
  }

  // --- Hooks Rack (34 Hooks) ---

  function getSelectedFxSegment() {
    if (state.selection.type !== "fx" || state.selection.id === null) return null;
    return state.segments.find((s) => s.id === state.selection.id) || null;
  }

  function getActiveTargetHooks() {
    const seg = getSelectedFxSegment();
    return seg ? seg.hooks : state.globalHooks;
  }

  function countActiveHooks(hooks) {
    let count = 0;
    for (const cfg of HOOK_CONFIG) {
      if ((Number(hooks[cfg.key]) || 0) > 0) count += 1;
    }
    return count;
  }

  function updateRangePct(input) {
    const min = Number(input.min || 0);
    const max = Number(input.max || 1);
    const val = Number(input.value || 0);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    input.style.setProperty("--pct", `${pct.toFixed(1)}%`);
  }

  function updateHookCounts() {
    const counts = { all: HOOK_CONFIG.length, video: 0, audio: 0, stream: 0, active: 0 };
    const hooks = getActiveTargetHooks();
    for (const cfg of HOOK_CONFIG) {
      counts[cfg.group] += 1;
      if ((Number(hooks[cfg.key]) || 0) > 0) counts.active += 1;
    }
    for (const [key, n] of Object.entries(counts)) {
      const span = document.querySelector(`.pill-count[data-count="${key}"]`);
      if (span) span.textContent = `(${n})`;
    }
  }

  function applyHookFilter() {
    const q = state.hookSearch.trim().toLowerCase();
    for (const cfg of HOOK_CONFIG) {
      const card = $(`item-${cfg.key}`);
      const slider = $(`hook-${cfg.key}`);
      if (!card || !slider) continue;
      const val = Number(slider.value) || 0;
      const groupOk =
        state.hookFilter === "all" ||
        (state.hookFilter === "active" ? val > 0 : cfg.group === state.hookFilter);
      const searchOk =
        !q ||
        cfg.label.toLowerCase().includes(q) ||
        cfg.key.toLowerCase().includes(q) ||
        cfg.env.toLowerCase().includes(q) ||
        cfg.desc.toLowerCase().includes(q);
      card.classList.toggle("hidden", !(groupOk && searchOk));
    }
  }

  function setHookSliderValue(key, val) {
    const input = $(`hook-${key}`);
    const out = $(`val-${key}`);
    if (!input || !out) return;
    input.value = String(val);
    out.textContent = Number(val).toFixed(2);
    updateRangePct(input);
    const card = $(`item-${key}`);
    if (card) card.classList.toggle("active", Number(val) > 0);
  }

  function syncHooksUI(hooks, forceDisable = false) {
    const src = cloneHooks(hooks);
    setHookSliderValue("intensity", src.intensity);
    for (const cfg of HOOK_CONFIG) {
      setHookSliderValue(cfg.key, src[cfg.key]);
    }
    if (forceDisable) {
      $("use-hooks-input").checked = false;
    }
    updateHookCounts();
    applyHookFilter();
  }

  function upsertGlobalKeyframeAt(t, hooks, ease) {
    if (!Array.isArray(state.globalKeyframes)) state.globalKeyframes = [];
    const dur = Math.max(0, totalDuration());
    const clampedT = round2(clamp(t, 0, dur));
    let kf = state.globalKeyframes.find((k) => Math.abs(k.t - clampedT) <= 0.05);
    if (kf) {
      kf.hooks = cloneHooks(hooks);
      if (ease !== undefined) kf.ease = normalizeEase(ease);
    } else {
      kf = {
        t: clampedT,
        ease: normalizeEase(ease !== undefined ? ease : state.defaultGlobalEase),
        hooks: cloneHooks(hooks),
      };
      state.globalKeyframes.push(kf);
      state.globalKeyframes.sort((a, b) => a.t - b.t);
    }
    return kf;
  }

  function applySingleHookEdit(key, value) {
    const seg = getSelectedFxSegment();
    if (seg) {
      seg.hooks[key] = value;
      renderFxTrack();
      renderFxInspector();
      return;
    }
    state.globalHooks[key] = value;
    if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
      const dur = Math.max(0, totalDuration());
      const t = round2(clamp(state.playheadSec, 0, dur));
      let kf = state.globalKeyframes.find((k) => Math.abs(k.t - t) <= 0.05);
      if (!kf) {
        kf = {
          t,
          ease: normalizeEase(state.defaultGlobalEase),
          hooks: cloneHooks(interpolateGlobalKeyframes(t)),
        };
        state.globalKeyframes.push(kf);
        state.globalKeyframes.sort((a, b) => a.t - b.t);
      }
      kf.hooks[key] = value;
      renderFxTrack();
      updateGlobalKeyframeControlsState();
    }
  }

  function updateGlobalKeyframeDiamondsActive() {
    const track = $("nle-gfx-track");
    if (!track) return;
    track.querySelectorAll(".fx-kf-diamond").forEach((el) => {
      const kfT = Number(el.dataset.kfT);
      el.classList.toggle("active", Number.isFinite(kfT) && Math.abs(kfT - state.playheadSec) <= 0.05);
    });
  }

  function findNearestGlobalKeyframe(t) {
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    if (kfs.length === 0) return null;
    const at = kfs.find((k) => Math.abs(k.t - t) <= 0.05);
    if (at) return at;
    let best = kfs[0];
    let bestDist = Math.abs(kfs[0].t - t);
    for (let i = 1; i < kfs.length; i++) {
      const d = Math.abs(kfs[i].t - t);
      if (d < bestDist) {
        bestDist = d;
        best = kfs[i];
      }
    }
    return best;
  }

  function updateGlobalKeyframeControlsState() {
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    const countText = `${kfs.length} kf`;
    if ($("global-kf-count")) $("global-kf-count").textContent = countText;
    const hasPrev = kfs.some((k) => k.t < state.playheadSec - 0.05);
    const hasNext = kfs.some((k) => k.t > state.playheadSec + 0.05);
    const hasAt = kfs.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
    if ($("global-kf-prev-btn")) $("global-kf-prev-btn").disabled = !hasPrev;
    if ($("global-kf-next-btn")) $("global-kf-next-btn").disabled = !hasNext;
    if ($("global-kf-del-btn")) $("global-kf-del-btn").disabled = !hasAt;
    const easeSel = $("global-kf-ease");
    if (easeSel) {
      const targetKf = findNearestGlobalKeyframe(state.playheadSec);
      easeSel.value = targetKf ? normalizeEase(targetKf.ease) : normalizeEase(state.defaultGlobalEase);
    }
  }

  function syncSlidersToPlayhead() {
    if (!getSelectedFxSegment() && Array.isArray(state.globalKeyframes) && state.globalKeyframes.length > 0) {
      syncHooksUI(interpolateGlobalKeyframes(state.playheadSec));
    }
    updateGlobalKeyframeDiamondsActive();
    updateGlobalKeyframeControlsState();
  }

  function addOrUpdateGlobalKeyframe() {
    const dur = Math.max(0, totalDuration());
    const t = round2(clamp(state.playheadSec, 0, dur));
    pushHistory();
    const baseHooks = state.globalKeyframes.length === 0 ? state.globalHooks : interpolateGlobalKeyframes(t);
    upsertGlobalKeyframeAt(t, baseHooks);
    if (state.selection.type === "fx") {
      state.selection = { type: null, id: null };
      updateHooksTargetUI();
      renderInspector();
    }
    renderFxTrack();
    syncSlidersToPlayhead();
    renderPreviewFrame();
    scheduleAutosave();
  }

  function deleteGlobalKeyframeAtPlayhead() {
    if (!Array.isArray(state.globalKeyframes) || state.globalKeyframes.length === 0) return;
    const idx = state.globalKeyframes.findIndex((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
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
  }

  function jumpToGlobalKeyframe(dir) {
    if (!Array.isArray(state.globalKeyframes) || state.globalKeyframes.length === 0) return;
    const sorted = state.globalKeyframes.slice().sort((a, b) => a.t - b.t);
    let target = null;
    if (dir < 0) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (sorted[i].t < state.playheadSec - 0.05) {
          target = sorted[i];
          break;
        }
      }
    } else {
      for (let i = 0; i < sorted.length; i++) {
        if (sorted[i].t > state.playheadSec + 0.05) {
          target = sorted[i];
          break;
        }
      }
    }
    if (target) seekSequenceTo(target.t);
  }

  function loadHooksIntoUI(hooks, forceDisable = false) {
    const seg = getSelectedFxSegment();
    const src = cloneHooks(hooks);
    if (seg) {
      seg.hooks.intensity = src.intensity;
      for (const cfg of HOOK_CONFIG) {
        seg.hooks[cfg.key] = src[cfg.key];
      }
    } else {
      state.globalHooks.intensity = src.intensity;
      for (const cfg of HOOK_CONFIG) {
        state.globalHooks[cfg.key] = src[cfg.key];
      }
      if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
        upsertGlobalKeyframeAt(state.playheadSec, src);
      }
    }
    syncHooksUI(src, forceDisable);
    renderFxTrack();
    renderFxInspector();
    updateGlobalKeyframeControlsState();
    renderPreviewFrame();
  }

  function markSelectedSegmentCustom() {
    const seg = getSelectedFxSegment();
    if (seg && seg.mode === "none") {
      seg.mode = "custom";
      renderFxInspector();
      renderFxTrack();
    }
  }

  function zeroAllHooks() {
    pushHistory();
    const zero = createDefaultHooks(1.0);
    loadHooksIntoUI(zero);
    markSelectedSegmentCustom();
  }

  function buildRandomHooks() {
    const next = createDefaultHooks(Number((0.70 + Math.random() * 0.80).toFixed(2)));
    const shuffled = [...HOOK_CONFIG].sort(() => Math.random() - 0.5);
    const activeCount = Math.min(HOOK_CONFIG.length, 4 + Math.floor(Math.random() * 7));
    const activeKeys = new Set(shuffled.slice(0, activeCount).map((c) => c.key));
    for (const cfg of HOOK_CONFIG) {
      next[cfg.key] = activeKeys.has(cfg.key)
        ? Number(Math.min(cfg.max, 0.15 + Math.random() * 0.60).toFixed(2))
        : 0;
    }
    return next;
  }

  function buildChaosHooks() {
    const next = createDefaultHooks(Number((1.0 + Math.random() * 1.4).toFixed(2)));
    for (const cfg of HOOK_CONFIG) {
      next[cfg.key] = Number(Math.min(cfg.max, 0.20 + Math.random() * 0.80).toFixed(2));
    }
    return next;
  }

  function buildHookSliders() {
    const grid = $("hook-sliders");
    grid.innerHTML = "";
    const helpList = $("help-hooks-list");
    if (helpList) helpList.innerHTML = "";

    const intensityInput = $("hook-intensity");
    updateRangePct(intensityInput);
    intensityInput.addEventListener("pointerdown", () => {
      sliderDragPushed = false;
    });
    intensityInput.addEventListener("input", () => {
      if (!sliderDragPushed) {
        pushHistory();
        sliderDragPushed = true;
      }
      const v = Number(intensityInput.value);
      $("val-intensity").textContent = v.toFixed(2);
      updateRangePct(intensityInput);
      applySingleHookEdit("intensity", v);
      markSelectedSegmentCustom();
      scheduleAutosave();
      renderPreviewFrame();
    });
    intensityInput.addEventListener("dblclick", () => {
      pushHistory();
      setHookSliderValue("intensity", 1.0);
      applySingleHookEdit("intensity", 1.0);
      markSelectedSegmentCustom();
      renderPreviewFrame();
    });

    for (const cfg of HOOK_CONFIG) {
      const item = document.createElement("div");
      item.className = "slider-item";
      item.id = `item-${cfg.key}`;

      const top = document.createElement("div");
      top.className = "slider-top";

      const label = document.createElement("label");
      label.id = `label-${cfg.key}`;
      label.setAttribute("for", `hook-${cfg.key}`);
      label.textContent = getHookLabel(cfg);
      label.title = `${cfg.env}: ${cfg.desc}`;
      if (LIVE_FX_KEYS.includes(cfg.key)) {
        const dot = document.createElement("span");
        dot.className = "live-fx-dot";
        dot.title = "Live preview supported";
        label.appendChild(dot);
      }

      const out = document.createElement("output");
      out.id = `val-${cfg.key}`;
      out.textContent = "0.00";

      top.append(label, out);

      const input = document.createElement("input");
      input.type = "range";
      input.id = `hook-${cfg.key}`;
      input.min = "0";
      input.max = String(cfg.max);
      input.step = "0.01";
      input.value = "0";
      input.title = cfg.desc;
      updateRangePct(input);

      input.addEventListener("pointerdown", () => {
        sliderDragPushed = false;
      });

      input.addEventListener("input", () => {
        if (!sliderDragPushed) {
          pushHistory();
          sliderDragPushed = true;
        }
        const v = Number(input.value);
        out.textContent = v.toFixed(2);
        updateRangePct(input);
        item.classList.toggle("active", v > 0);
        applySingleHookEdit(cfg.key, v);
        markSelectedSegmentCustom();
        updateHookCounts();
        if (state.hookFilter === "active") applyHookFilter();
        renderFxTrack();
        scheduleAutosave();
        renderPreviewFrame();
      });

      input.addEventListener("dblclick", () => {
        pushHistory();
        setHookSliderValue(cfg.key, 0);
        applySingleHookEdit(cfg.key, 0);
        markSelectedSegmentCustom();
        updateHookCounts();
        if (state.hookFilter === "active") applyHookFilter();
        renderFxTrack();
        scheduleAutosave();
        renderPreviewFrame();
      });

      item.append(top, input);
      grid.appendChild(item);

      if (helpList) {
        const hi = document.createElement("div");
        hi.className = "help-hook-item";
        const dotHtml = LIVE_FX_KEYS.includes(cfg.key)
          ? '<span class="live-fx-dot" title="Live preview supported"></span>'
          : "";
        hi.innerHTML = `<div><strong>${cfg.label}</strong>${dotHtml} (<code>${cfg.env}</code>)</div><div class="meta-text">${cfg.desc}</div>`;
        helpList.appendChild(hi);
      }
    }

    updateHookCounts();
  }

  function updateHooksTargetUI() {
    const seg = getSelectedFxSegment();
    const badge = $("hooks-target-badge");
    const doneBtn = $("hooks-done-btn");
    const globalBtn = $("nle-global-btn");

    if (seg) {
      const idx = state.segments.slice().sort((a, b) => a.start - b.start).findIndex((s) => s.id === seg.id) + 1;
      badge.textContent = `FX Seg #${idx}`;
      badge.classList.add("segment-mode");
      doneBtn.classList.remove("hidden");
      globalBtn.classList.remove("active");
    } else {
      badge.textContent = "Global";
      badge.classList.remove("segment-mode");
      doneBtn.classList.add("hidden");
      globalBtn.classList.add("active");
    }
  }

  // --- Codec & ELF Helpers ---

  function renderLibCheckboxes(libs) {
    const box = $("elf-libs-list");
    box.innerHTML = "";
    for (const lib of libs) {
      const lbl = document.createElement("label");
      lbl.className = "pill-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = lib;
      cb.checked = true;
      const span = document.createElement("span");
      span.textContent = lib;
      lbl.append(cb, span);
      box.appendChild(lbl);
    }
  }

  function getCheckedLibs() {
    return Array.from(document.querySelectorAll('#elf-libs-list input[type="checkbox"]:checked')).map((cb) => cb.value);
  }

  function setCheckedLibs(selected) {
    const all = !selected || selected.length === 0;
    const list = selected || [];
    const exact = new Set(list);
    const prefixes = new Set(list.map((s) => String(s).split(".so")[0]));
    document.querySelectorAll('#elf-libs-list input[type="checkbox"]').forEach((cb) => {
      const val = cb.value;
      const prefix = val.split(".so")[0];
      cb.checked = all || exact.has(val) || prefixes.has(prefix);
    });
  }

  function applyPreset(name) {
    if (!name || !state.presets[name]) return;
    pushHistory();
    const p = state.presets[name];
    if ($("preset-select")) $("preset-select").value = name;
    if (p.codec) $("codec-select").value = p.codec;
    if (p.seed !== undefined) $("seed-input").value = String(p.seed);
    if (p.elf_mode !== undefined) {
      const mode = Array.isArray(p.elf_mode)
        ? (p.elf_mode.length > 1 ? "all" : (p.elf_mode[0] || "none"))
        : p.elf_mode;
      $("elf-mode-select").value = mode;
    }
    if (p.elf_intensity !== undefined) {
      $("elf-intensity-input").value = String(p.elf_intensity);
      $("elf-intensity-val").textContent = Number(p.elf_intensity).toFixed(2);
      updateRangePct($("elf-intensity-input"));
    }
    setCheckedLibs(p.elf_libs || []);
    const rawIntensity = p.hooks
      ? (p.hooks.intensity !== undefined ? p.hooks.intensity : p.hooks.CORRU_INTENSITY)
      : undefined;
    const merged = createDefaultHooks(rawIntensity !== undefined ? Number(rawIntensity) : 1.0);
    if (p.hooks) {
      for (const [k, v] of Object.entries(p.hooks)) {
        const normKey = k.replace(/^CORRU_/, "").toLowerCase();
        if (normKey in merged) merged[normKey] = Number(v);
      }
    }
    $("use-hooks-input").checked = p.use_hooks !== false;
    loadHooksIntoUI(merged);
    const seg = getSelectedFxSegment();
    if (seg) seg.label = name;
    markSelectedSegmentCustom();
    if (seg) renderFxInspector();
  }

  // --- Media Bin ---

  let previewMediaItem = null;

  function openMediaPreviewModal(item) {
    const modal = $("media-preview-modal");
    if (!modal || !item) return;
    previewMediaItem = item;
    const titleEl = $("media-preview-title");
    if (titleEl) {
      const durStr = item.duration > 0 ? ` (${item.duration.toFixed(2)}s)` : "";
      titleEl.textContent = `${item.name}${durStr}`;
    }
    const vid = $("media-preview-video");
    const aud = $("media-preview-audio");
    if (vid) {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    }
    if (aud) {
      aud.pause();
      aud.removeAttribute("src");
      aud.load();
    }
    const isAudio = item.media_type === "audio";
    if (isAudio) {
      if (vid) vid.classList.add("hidden");
      if (aud) {
        aud.classList.remove("hidden");
        if (item.url) {
          aud.src = item.url;
          aud.play().catch(() => {});
        }
      }
    } else {
      if (aud) aud.classList.add("hidden");
      if (vid) {
        vid.classList.remove("hidden");
        if (item.url) {
          vid.src = item.url;
          vid.play().catch(() => {});
        }
      }
    }
    modal.classList.remove("hidden");
  }

  function closeMediaPreviewModal() {
    const modal = $("media-preview-modal");
    if (!modal) return;
    const vid = $("media-preview-video");
    const aud = $("media-preview-audio");
    if (vid) {
      vid.pause();
      vid.removeAttribute("src");
      vid.load();
    }
    if (aud) {
      aud.pause();
      aud.removeAttribute("src");
      aud.load();
    }
    modal.classList.add("hidden");
    previewMediaItem = null;
  }

  function getInputMetaByPath(path) {
    return state.inputs.find((i) => i.path === path) || null;
  }

  function renderMediaBin() {
    const list = $("media-bin-list");
    list.innerHTML = "";
    for (const item of state.inputs) {
      const row = document.createElement("div");
      row.className = "media-bin-item";
      if (item.path === state.selectedMediaPath) row.classList.add("selected");
      row.draggable = true;

      row.addEventListener("dragstart", (e) => {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData("application/x-corru-media", item.path);
        e.dataTransfer.effectAllowed = "copy";
        state.draggingMedia = {
          path: item.path,
          name: item.name || item.path.split("/").pop(),
          duration: Math.max(MIN_CLIP_LEN, Number(item.duration) || 3.0),
        };
      });
      row.addEventListener("dragend", () => {
        state.draggingMedia = null;
        clearDropGhosts();
        hideSnapLine();
        hideDragTooltip();
      });

      row.addEventListener("click", (e) => {
        if (e.target.closest("button")) return;
        state.selectedMediaPath = item.path;
        renderMediaBin();
        const vid = $("source-video");
        if (vid && item.url) {
          vid.src = item.url;
          $("source-meta").textContent = `${item.name} · ${(item.duration || 0).toFixed(2)}s`;
        }
      });

      const top = document.createElement("div");
      top.className = "media-bin-item-top";

      if (item.media_type === "audio") {
        const typeBadge = document.createElement("span");
        typeBadge.className = "media-bin-badge";
        typeBadge.textContent = "\u266A";
        typeBadge.title = "Audio";
        top.append(typeBadge);
      }

      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "media-preview-btn";
      previewBtn.title = "Preview clip";
      previewBtn.setAttribute("aria-label", `Preview ${item.name}`);
      previewBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><polygon points="3,2 10,6 3,10"/></svg>';
      previewBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        openMediaPreviewModal(item);
      });

      const nameEl = document.createElement("span");
      nameEl.className = "media-bin-name";
      nameEl.textContent = item.name;
      nameEl.title = item.path;

      const durEl = document.createElement("span");
      durEl.className = "media-bin-dur";
      durEl.textContent = item.duration > 0 ? `${item.duration.toFixed(2)}s` : "-";

      top.append(previewBtn, nameEl, durEl);

      const actions = document.createElement("div");
      actions.className = "media-bin-actions";

      const btnV1 = document.createElement("button");
      btnV1.type = "button";
      btnV1.className = "media-bin-track-btn btn-v1";
      btnV1.textContent = "V1";
      btnV1.title = "Append to V1";
      btnV1.addEventListener("click", () => addV1Clip(item.path));

      const btnV2 = document.createElement("button");
      btnV2.type = "button";
      btnV2.className = "media-bin-track-btn btn-v2";
      btnV2.textContent = "V2";
      btnV2.title = "Add to V2 Overlay at playhead";
      btnV2.addEventListener("click", () => addV2Clip(item.path, state.playheadSec));

      const audioBtns = AUDIO_TRACKS.map((track) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `media-bin-track-btn btn-${track}`;
        btn.textContent = track.toUpperCase();
        btn.title = `Add to ${track.toUpperCase()} Audio at playhead`;
        btn.addEventListener("click", () => addAudioClip(track, item.path, state.playheadSec));
        return btn;
      });

      actions.append(btnV1, btnV2, ...audioBtns);

      if (item.path.startsWith("samples/uploads/")) {
        const del = document.createElement("button");
        del.type = "button";
        del.className = "media-bin-del";
        del.textContent = "\u00D7";
        del.title = "Delete uploaded file";
        del.addEventListener("click", async () => {
          try {
            const res = await fetch("/api/media/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ path: item.path }),
            });
            const data = await res.json();
            if (data.ok) {
              state.v1 = state.v1.filter((c) => c.path !== item.path);
              state.v2 = state.v2.filter((c) => c.path !== item.path);
              for (const track of AUDIO_TRACKS) {
                state[track] = state[track].filter((c) => c.path !== item.path);
              }
              await loadState();
              renderAll();
            }
          } catch {
            // Ignore delete error
          }
        });
        actions.appendChild(del);
      }

      row.append(top, actions);
      list.appendChild(row);
    }
  }

  // --- Clip & Segment Creators ---

  function makeBaseClipData(path, durationOverride = 0) {
    const meta = getInputMetaByPath(path);
    const maxDur = Math.max(MIN_CLIP_LEN, Number(durationOverride || (meta && meta.duration) || 3.0));
    const name = meta ? meta.name : path.split("/").pop();
    return {
      id: state.nextId++,
      path,
      name,
      maxDur,
      in_sec: 0,
      out_sec: round2(maxDur),
      speed: 1.0,
      volume: 1.0,
      reverse: false,
    };
  }

  function addV1Clip(path, durationOverride = 0) {
    pushHistory();
    const base = makeBaseClipData(path, durationOverride);
    const timelineStart = state.v1.length === 0 ? 0 : round2(v1Duration());
    const clip = {
      ...base,
      timeline_start: timelineStart,
      repeat: 1,
      pingpong: false,
      flip_h: false,
      flip_v: false,
      mute: false,
      mosh_after: false,
      bloom: 0.75,
    };
    state.v1.push(clip);
    selectItem("v1", clip.id);
    renderAll();
  }

  function addV2Clip(path, timelineStart = 0, durationOverride = 0) {
    pushHistory();
    const base = makeBaseClipData(path, durationOverride);
    const clip = {
      ...base,
      timeline_start: round2(Math.max(0, timelineStart)),
      blend: "difference",
      opacity: 0.8,
      scale: 1.0,
      x: 0.5,
      y: 0.5,
      flip_h: false,
      flip_v: false,
      mute: true,
      keyframes: [],
    };
    state.v2.push(clip);
    selectItem("v2", clip.id);
    renderAll();
  }

  function addAudioClip(track, path, timelineStart = 0, durationOverride = 0) {
    if (!isAudioTrack(track)) return;
    pushHistory();
    const base = makeBaseClipData(path, durationOverride);
    const clip = {
      ...base,
      timeline_start: round2(Math.max(0, timelineStart)),
      mute: false,
    };
    getAudioTrackArray(track).push(clip);
    selectItem(track, clip.id);
    renderAll();
  }

  function sortSegments() {
    state.segments.sort((a, b) => a.start - b.start);
  }

  let pendingFxTarget = null;

  function findFreeFxGaps(dur) {
    const gaps = [];
    let cursor = 0;
    for (const seg of state.segments) {
      const s = clamp(seg.start, 0, dur);
      const e = clamp(seg.end, 0, dur);
      if (s - cursor >= MIN_SEG_LEN) {
        gaps.push({ start: cursor, end: s });
      }
      cursor = Math.max(cursor, e);
    }
    if (dur - cursor >= MIN_SEG_LEN) {
      gaps.push({ start: cursor, end: dur });
    }
    return gaps;
  }

  function resolveFxTarget(anchorSec) {
    const dur = getTimelineDuration();
    if (dur < MIN_SEG_LEN) return null;
    sortSegments();
    const t = clamp(anchorSec, 0, dur);
    const gaps = findFreeFxGaps(dur);
    if (gaps.length === 0) {
      return { splitLongest: true, t };
    }
    const containing = gaps.find((g) => t >= g.start && t <= g.end);
    const chosen = containing || gaps.find((g) => g.start >= t) || gaps[0];
    const anchor = containing ? t : chosen.start;
    return {
      gapStart: chosen.start,
      gapEnd: chosen.end,
      anchor,
      maxGap: round2(chosen.end - chosen.start),
    };
  }

  function splitLongestFxSegment(t) {
    let longest = null;
    let longestLen = 0;
    for (const seg of state.segments) {
      const len = seg.end - seg.start;
      if (len >= MIN_SEG_LEN * 2 && len > longestLen) {
        longest = seg;
        longestLen = len;
      }
    }
    if (!longest) return;
    const splitAt = (t > longest.start + MIN_SEG_LEN && t < longest.end - MIN_SEG_LEN)
      ? round2(t)
      : round2((longest.start + longest.end) / 2);
    pushHistory();
    const right = {
      id: state.nextId++,
      start: splitAt,
      end: longest.end,
      mode: longest.mode,
      hooks: cloneHooks(longest.hooks),
    };
    longest.end = splitAt;
    state.segments.push(right);
    sortSegments();
    selectItem("fx", right.id);
    renderAll();
  }

  function computeFxRangeInTarget(target, requestedDur) {
    if (!target) return null;
    const segDur = round2(clamp(requestedDur, MIN_SEG_LEN, target.maxGap));
    let segStart = target.anchor;
    if (segStart + segDur > target.gapEnd) {
      segStart = target.gapEnd - segDur;
    }
    segStart = round2(Math.max(target.gapStart, segStart));
    const segEnd = round2(Math.min(target.gapEnd, segStart + segDur));
    if (segEnd - segStart < MIN_SEG_LEN) return null;
    return { start: segStart, end: segEnd, dur: segDur };
  }

  function createFxSegmentRange(segStart, segEnd) {
    const start = round2(segStart);
    const end = round2(segEnd);
    if (end - start < MIN_SEG_LEN) return;

    pushHistory();
    const seg = {
      id: state.nextId++,
      start,
      end,
      mode: "custom",
      fade_in: 0,
      fade_out: 0,
      hooks: cloneHooks(state.globalHooks),
    };
    state.segments.push(seg);
    sortSegments();
    selectItem("fx", seg.id);
    renderAll();
  }

  function createFxSegmentInTarget(target, requestedDur) {
    const range = computeFxRangeInTarget(target, requestedDur);
    if (!range) return;
    state.lastFxDuration = range.dur;
    createFxSegmentRange(range.start, range.end);
  }

  function getClipBoundsForMatch() {
    const { type, id } = state.selection || {};
    if (type === "v1") {
      const c = state.v1.find((x) => x.id === id);
      if (c) return [v1ClipStart(c), v1ClipEnd(c)];
    } else if (type === "v2") {
      const c = state.v2.find((x) => x.id === id);
      if (c) {
        const s = Math.max(0, Number(c.timeline_start) || 0);
        return [s, s + v2EffDur(c)];
      }
    } else if (isAudioTrack(type)) {
      const c = getAudioTrackArray(type).find((x) => x.id === id);
      if (c) {
        const s = Math.max(0, Number(c.timeline_start) || 0);
        return [s, s + a1EffDur(c)];
      }
    }

    const t = state.playheadSec;
    const eps = 1e-6;
    const tracks = [
      state.v1.map((c) => [v1ClipStart(c), v1ClipEnd(c)]),
      state.v2.map((c) => {
        const s = Math.max(0, Number(c.timeline_start) || 0);
        return [s, s + v2EffDur(c)];
      }),
      ...AUDIO_TRACKS.map((track) =>
        getAudioTrackArray(track).map((c) => {
          const s = Math.max(0, Number(c.timeline_start) || 0);
          return [s, s + a1EffDur(c)];
        })
      ),
    ];
    for (const windows of tracks) {
      for (const [s, e] of windows) {
        if (t >= s - eps && t <= e + eps) return [s, e];
      }
    }
    return null;
  }

  function getFxFillRanges(target) {
    if (!target) return { clip: null, left: null, right: null, gap: null };
    let clipRange = null;
    const clipBounds = getClipBoundsForMatch();
    if (clipBounds) {
      const start = round2(Math.max(target.gapStart, clipBounds[0]));
      const end = round2(Math.min(target.gapEnd, clipBounds[1]));
      if (end - start >= MIN_SEG_LEN) {
        clipRange = { start, end };
      }
    }

    const playhead = round2(state.playheadSec);
    const left = (playhead <= target.gapEnd + 1e-6 && playhead - target.gapStart >= MIN_SEG_LEN)
      ? { start: round2(target.gapStart), end: round2(Math.min(target.gapEnd, playhead)) }
      : null;
    const right = (playhead >= target.gapStart - 1e-6 && target.gapEnd - playhead >= MIN_SEG_LEN)
      ? { start: round2(Math.max(target.gapStart, playhead)), end: round2(target.gapEnd) }
      : null;
    const gap = (target.gapEnd - target.gapStart >= MIN_SEG_LEN)
      ? { start: round2(target.gapStart), end: round2(target.gapEnd) }
      : null;

    const sortedKfs = (Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [])
      .slice()
      .sort((a, b) => a.t - b.t);
    let prevKfObj = null;
    let nextKfObj = null;
    for (const kf of sortedKfs) {
      if (kf.t < playhead - 1e-6) prevKfObj = kf;
      if (!nextKfObj && kf.t > playhead + 1e-6) nextKfObj = kf;
    }
    let nextKf = null;
    if (nextKfObj) {
      const s = round2(Math.max(target.gapStart, playhead));
      const e = round2(Math.min(target.gapEnd, nextKfObj.t));
      if (e - s >= MIN_SEG_LEN) nextKf = { start: s, end: e };
    }
    let prevKf = null;
    if (prevKfObj) {
      const s = round2(Math.max(target.gapStart, prevKfObj.t));
      const e = round2(Math.min(target.gapEnd, playhead));
      if (e - s >= MIN_SEG_LEN) prevKf = { start: s, end: e };
    }
    let betweenKf = null;
    if (prevKfObj && nextKfObj) {
      const s = round2(Math.max(target.gapStart, prevKfObj.t));
      const e = round2(Math.min(target.gapEnd, nextKfObj.t));
      if (e - s >= MIN_SEG_LEN) betweenKf = { start: s, end: e };
    }

    return { clip: clipRange, left, right, gap, nextKf, prevKf, betweenKf };
  }

  function updateFxDurationRangePreview() {
    const rangeEl = $("fx-dur-range");
    if (!rangeEl || !pendingFxTarget) return;
    const input = $("fx-dur-input");
    const raw = input ? Number(input.value) : NaN;
    const reqDur = Number.isFinite(raw) && raw > 0 ? raw : (state.lastFxDuration || 2.0);
    const range = computeFxRangeInTarget(pendingFxTarget, reqDur);
    rangeEl.textContent = range
      ? `${range.start.toFixed(2)}s – ${range.end.toFixed(2)}s`
      : "—";
  }

  function updateFxFillButtons(target) {
    const ranges = getFxFillRanges(target);
    const clipBtn = $("fx-fill-clip-btn");
    const leftBtn = $("fx-fill-left-btn");
    const rightBtn = $("fx-fill-right-btn");
    const gapBtn = $("fx-fill-gap-btn");
    const nextKfBtn = $("fx-fill-next-kf-btn");
    const prevKfBtn = $("fx-fill-prev-kf-btn");
    const betweenKfBtn = $("fx-fill-between-kf-btn");

    if (clipBtn) {
      clipBtn.disabled = !ranges.clip;
      clipBtn.title = ranges.clip
        ? `Match clip (${ranges.clip.start.toFixed(2)}s – ${ranges.clip.end.toFixed(2)}s)`
        : "No V1/V2/A1 clip selected or under playhead in this gap";
    }
    if (leftBtn) {
      leftBtn.disabled = !ranges.left;
      leftBtn.title = ranges.left
        ? `Fill gap start to playhead (${ranges.left.start.toFixed(2)}s – ${ranges.left.end.toFixed(2)}s)`
        : `Playhead must be at least ${MIN_SEG_LEN.toFixed(2)}s after gap start`;
    }
    if (rightBtn) {
      rightBtn.disabled = !ranges.right;
      rightBtn.title = ranges.right
        ? `Fill playhead to gap end (${ranges.right.start.toFixed(2)}s – ${ranges.right.end.toFixed(2)}s)`
        : `Playhead must be at least ${MIN_SEG_LEN.toFixed(2)}s before gap end`;
    }
    if (gapBtn) {
      gapBtn.disabled = !ranges.gap;
      gapBtn.textContent = `Entire Gap (${target.maxGap.toFixed(2)}s)`;
      gapBtn.title = ranges.gap
        ? `Fill entire gap (${ranges.gap.start.toFixed(2)}s – ${ranges.gap.end.toFixed(2)}s)`
        : "No free gap available";
    }
    if (nextKfBtn) {
      nextKfBtn.disabled = !ranges.nextKf;
      nextKfBtn.title = ranges.nextKf
        ? `Fill playhead to next keyframe (${ranges.nextKf.start.toFixed(2)}s – ${ranges.nextKf.end.toFixed(2)}s)`
        : "No next global keyframe in this gap";
    }
    if (prevKfBtn) {
      prevKfBtn.disabled = !ranges.prevKf;
      prevKfBtn.title = ranges.prevKf
        ? `Fill previous keyframe to playhead (${ranges.prevKf.start.toFixed(2)}s – ${ranges.prevKf.end.toFixed(2)}s)`
        : "No previous global keyframe in this gap";
    }
    if (betweenKfBtn) {
      betweenKfBtn.disabled = !ranges.betweenKf;
      betweenKfBtn.title = ranges.betweenKf
        ? `Fill between bracketing keyframes (${ranges.betweenKf.start.toFixed(2)}s – ${ranges.betweenKf.end.toFixed(2)}s)`
        : "Requires bracketing global keyframes around playhead in this gap";
    }
  }

  function openFxDurationModal(target) {
    pendingFxTarget = target;
    const modal = $("fx-duration-modal");
    const input = $("fx-dur-input");
    const maxHint = $("fx-dur-max");
    if (!modal || !input) {
      createFxSegmentInTarget(target, state.lastFxDuration || 2.0);
      return;
    }
    if (maxHint) maxHint.textContent = `Max: ${target.maxGap.toFixed(2)}s`;
    input.max = String(target.maxGap);
    const initial = round2(clamp(state.lastFxDuration || 2.0, MIN_SEG_LEN, target.maxGap));
    input.value = initial.toFixed(2);
    updateFxDurationRangePreview();
    updateFxFillButtons(target);
    modal.classList.remove("hidden");
    input.focus();
    input.select();
  }

  function closeFxDurationModal() {
    pendingFxTarget = null;
    const modal = $("fx-duration-modal");
    if (modal) modal.classList.add("hidden");
  }

  function confirmFxDurationModal() {
    if (!pendingFxTarget) {
      closeFxDurationModal();
      return;
    }
    const target = pendingFxTarget;
    const input = $("fx-dur-input");
    const raw = input ? Number(input.value) : NaN;
    const reqDur = Number.isFinite(raw) && raw > 0 ? raw : (state.lastFxDuration || 2.0);
    closeFxDurationModal();
    createFxSegmentInTarget(target, reqDur);
  }

  function addFxSegment(anchorSec) {
    const t = typeof anchorSec === "number" && Number.isFinite(anchorSec)
      ? anchorSec
      : state.playheadSec;
    const target = resolveFxTarget(t);
    if (!target) return;
    if (target.splitLongest) {
      splitLongestFxSegment(target.t);
      return;
    }
    openFxDurationModal(target);
  }

  function splitClipAtTime(trackType, clip, t) {
    let winStart = 0;
    let eff = 0;
    if (trackType === "v1") {
      const win = getV1ClipWindow(clip.id);
      if (!win) return false;
      winStart = win.start;
      eff = win.end - win.start;
    } else if (trackType === "v2") {
      winStart = Math.max(0, clip.timeline_start || 0);
      eff = v2EffDur(clip);
    } else if (isAudioTrack(trackType)) {
      winStart = Math.max(0, clip.timeline_start || 0);
      eff = a1EffDur(clip);
    } else {
      return false;
    }

    const winEnd = winStart + eff;
    if (t <= winStart + MIN_CLIP_LEN || t >= winEnd - MIN_CLIP_LEN) return false;

    const relTimeline = t - winStart;
    const speed = Math.max(0.25, clip.speed || 1);
    const srcSpan = clip.out_sec - clip.in_sec;
    if (srcSpan < MIN_CLIP_LEN * 2) return false;

    const rawDelta = trackType === "v1"
      ? (relTimeline * speed) % srcSpan || (relTimeline * speed)
      : relTimeline * speed;
    const splitSrc = clip.reverse
      ? round2(clamp(clip.out_sec - rawDelta, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN))
      : round2(clamp(clip.in_sec + rawDelta, clip.in_sec + MIN_CLIP_LEN, clip.out_sec - MIN_CLIP_LEN));

    pushHistory();

    if (trackType === "v1") {
      const idx = state.v1.findIndex((c) => c.id === clip.id);
      if (idx < 0) return false;
      const right = {
        ...clip,
        id: state.nextId++,
        timeline_start: round2(t),
        in_sec: clip.reverse ? clip.in_sec : splitSrc,
        out_sec: clip.reverse ? splitSrc : clip.out_sec,
        repeat: 1,
        pingpong: false,
      };
      if (clip.reverse) {
        clip.in_sec = splitSrc;
      } else {
        clip.out_sec = splitSrc;
      }
      clip.repeat = 1;
      clip.pingpong = false;
      clip.mosh_after = false;
      state.v1.splice(idx + 1, 0, right);
      selectItem("v1", right.id);
      renderAll();
      return true;
    }

    const list = trackType === "v2" ? state.v2 : getAudioTrackArray(trackType);
    const right = {
      ...clip,
      id: state.nextId++,
      timeline_start: round2(t),
      in_sec: clip.reverse ? clip.in_sec : splitSrc,
      out_sec: clip.reverse ? splitSrc : clip.out_sec,
    };
    if (clip.reverse) {
      clip.in_sec = splitSrc;
    } else {
      clip.out_sec = splitSrc;
    }
    list.push(right);
    selectItem(trackType, right.id);
    renderAll();
    return true;
  }

  function splitAtPlayhead() {
    const dur = getTimelineDuration();
    const t = clamp(state.playheadSec, 0, dur);

    // 1. If FX segment is selected or FX track was last clicked, split FX segment
    if (state.selection.type === "fx" || state.lastClickedTrack === "fx") {
      const existing = state.segments.find((s) => t > s.start + MIN_SEG_LEN && t < s.end - MIN_SEG_LEN);
      if (existing) {
        pushHistory();
        const splitT = round2(t);
        const right = {
          id: state.nextId++,
          start: splitT,
          end: existing.end,
          mode: existing.mode,
          hooks: cloneHooks(existing.hooks),
        };
        existing.end = splitT;
        state.segments.push(right);
        sortSegments();
        selectItem("fx", right.id);
        renderAll();
        return;
      }
      if (state.lastClickedTrack === "fx") {
        addFxSegment();
        return;
      }
    }

    // 2. If a V1, V2, or A1-A3 clip is selected under the playhead, split it
    const { type, id } = state.selection;
    if (type === "v1") {
      const c = state.v1.find((x) => x.id === id);
      if (c && splitClipAtTime("v1", c, t)) return;
    } else if (type === "v2") {
      const c = state.v2.find((x) => x.id === id);
      if (c && splitClipAtTime("v2", c, t)) return;
    } else if (isAudioTrack(type)) {
      const c = getAudioTrackArray(type).find((x) => x.id === id);
      if (c && splitClipAtTime(type, c, t)) return;
    }

    // 3. Otherwise split whichever V1 clip is under the playhead
    const v1Under = getV1ClipAtTime(t);
    if (v1Under && splitClipAtTime("v1", v1Under.clip, t)) return;

    // 4. Fallback: split V2 or A1-A3 clip under the playhead
    const v2Under = getV2ClipAtTime(t);
    if (v2Under && splitClipAtTime("v2", v2Under, t)) return;

    for (const track of AUDIO_TRACKS) {
      const audioUnder = getAudioClipAtTime(track, t);
      if (audioUnder && splitClipAtTime(track, audioUnder, t)) return;
    }

    // 5. Fallback: split FX segment under playhead if present
    const existingFx = state.segments.find((s) => t > s.start + MIN_SEG_LEN && t < s.end - MIN_SEG_LEN);
    if (existingFx) {
      pushHistory();
      const splitT = round2(t);
      const right = {
        id: state.nextId++,
        start: splitT,
        end: existingFx.end,
        mode: existingFx.mode,
        hooks: cloneHooks(existingFx.hooks),
      };
      existingFx.end = splitT;
      state.segments.push(right);
      sortSegments();
      selectItem("fx", right.id);
      renderAll();
    }
  }

  function clearSequence() {
    const hasAudio = AUDIO_TRACKS.some((t) => state[t].length > 0);
    const hasGlobalHooks = HOOK_CONFIG.some((cfg) => Number(state.globalHooks?.[cfg.key] || 0) !== 0);
    const hasMutedTrack = Object.values(state.mutedTracks || {}).some(Boolean);
    const elfSel = $("elf-mode-select");
    const hasElfMode = Boolean(elfSel && elfSel.value && elfSel.value !== "none");
    if (
      state.v1.length === 0 &&
      state.v2.length === 0 &&
      !hasAudio &&
      state.segments.length === 0 &&
      state.globalKeyframes.length === 0 &&
      !hasGlobalHooks &&
      !hasMutedTrack &&
      !hasElfMode
    ) {
      return;
    }
    pushHistory();
    state.v1 = [];
    state.v2 = [];
    for (const track of AUDIO_TRACKS) state[track] = [];
    state.segments = [];
    state.globalKeyframes = [];
    state.globalHooks = createDefaultHooks(1.0);
    state.selectedKeyframe = null;
    state.mutedTracks = createDefaultMutedTracks();
    state.selection = { type: null, id: null };
    state.playheadSec = 0;
    if ($("preset-select")) $("preset-select").value = "";
    if (elfSel && Array.from(elfSel.options).some((o) => o.value === "none")) {
      elfSel.value = "none";
    }
    if ($("use-hooks-input")) $("use-hooks-input").checked = true;
    syncHooksUI(state.globalHooks);
    renderAll();
  }

  // --- Auto-YTP Chop ---

  function autoYtpChop(clipId) {
    if (state.v1.length === 0) return;
    const idx = clipId !== null && clipId !== undefined
      ? state.v1.findIndex((c) => c.id === clipId)
      : 0;
    const targetIdx = idx >= 0 ? idx : 0;
    const src = state.v1[targetIdx];
    const span = src.out_sec - src.in_sec;
    if (span < 0.25) return;

    pushHistory();
    const count = 5 + Math.floor(Math.random() * 3); // 5-7 chunks
    const chunks = [];
    const speeds = [0.6, 0.75, 1.0, 1.25, 1.5, 1.8, 2.2];
    const maxMosh = 1 + Math.floor(Math.random() * 2); // at most 1-2 mosh cuts
    let moshCount = 0;

    for (let i = 0; i < count; i++) {
      const chunkLen = clamp(0.25 + Math.random() * 0.50, 0.25, Math.min(0.75, span));
      const maxStart = Math.max(src.in_sec, round2(src.out_sec - chunkLen));
      const startOffset = src.in_sec + Math.random() * (maxStart - src.in_sec);
      const inSec = round2(startOffset);
      const outSec = round2(Math.min(src.out_sec, inSec + chunkLen));
      if (outSec - inSec < 0.20) continue;

      const speed = speeds[Math.floor(Math.random() * speeds.length)];
      const repeat = Math.random() < 0.35 ? 2 : 1;
      const reverse = Math.random() < 0.35;
      const flipH = Math.random() < 0.25;
      const moshAfter = moshCount < maxMosh && i < count - 1 && Math.random() < 0.35;
      if (moshAfter) moshCount++;

      chunks.push({
        id: state.nextId++,
        path: src.path,
        name: src.name,
        maxDur: src.maxDur,
        timeline_start: 0,
        in_sec: inSec,
        out_sec: outSec,
        speed,
        repeat,
        volume: src.volume,
        reverse,
        pingpong: false,
        flip_h: flipH,
        flip_v: false,
        mute: src.mute,
        mosh_after: moshAfter,
        bloom: 0.45,
      });
    }

    if (chunks.length === 0) return;
    let cursor = v1ClipStart(src);
    for (const chunk of chunks) {
      chunk.timeline_start = round2(cursor);
      cursor = round2(chunk.timeline_start + v1EffDur(chunk));
    }
    if (targetIdx < state.v1.length - 1) {
      const nextStart = v1ClipStart(state.v1[targetIdx + 1]);
      if (cursor > nextStart) {
        const shift = round2(cursor - nextStart);
        for (let i = targetIdx + 1; i < state.v1.length; i++) {
          state.v1[i].timeline_start = round2(v1ClipStart(state.v1[i]) + shift);
        }
      }
    }
    chunks[chunks.length - 1].mosh_after = src.mosh_after;
    state.v1.splice(targetIdx, 1, ...chunks);
    selectItem("v1", chunks[0].id);
    renderAll();
    syncSourcePreviewToPlayhead(false);
  }

  // --- Selection, Duplicate, Delete ---

  function toggleMoshSeam() {
    if (state.v1.length < 2) return;
    let targetClip = null;
    const { type, id } = state.selection;
    if (type === "seam" || type === "v1") {
      const idx = state.v1.findIndex((c) => c.id === id);
      if (idx >= 0 && idx < state.v1.length - 1) {
        targetClip = state.v1[idx];
      } else if (idx === state.v1.length - 1) {
        targetClip = state.v1[idx - 1];
      }
    }
    if (!targetClip) {
      let bestDist = Infinity;
      for (let i = 0; i < state.v1.length - 1; i++) {
        const clipEnd = v1ClipEnd(state.v1[i]);
        const nextStart = v1ClipStart(state.v1[i + 1]);
        if (nextStart - clipEnd > 0.08) continue;
        const dist = Math.abs(clipEnd - state.playheadSec);
        if (dist < bestDist) {
          bestDist = dist;
          targetClip = state.v1[i];
        }
      }
    }
    if (!targetClip) return;
    pushHistory();
    targetClip.mosh_after = !targetClip.mosh_after;
    selectItem("seam", targetClip.id);
    renderAll();
  }

  function toggleReverseSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    let clip = null;
    if (type === "v1") clip = state.v1.find((c) => c.id === id);
    else if (type === "v2") clip = state.v2.find((c) => c.id === id);
    else if (isAudioTrack(type)) clip = getAudioTrackArray(type).find((c) => c.id === id);
    if (!clip) return;
    pushHistory();
    clip.reverse = !clip.reverse;
    renderAll();
  }

  function toggleMuteSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    let clip = null;
    if (type === "v1") clip = state.v1.find((c) => c.id === id);
    else if (type === "v2") clip = state.v2.find((c) => c.id === id);
    else if (isAudioTrack(type)) clip = getAudioTrackArray(type).find((c) => c.id === id);
    if (!clip) return;
    pushHistory();
    clip.mute = !clip.mute;
    renderAll();
  }

  function toggleFlipHSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    let clip = null;
    if (type === "v1") clip = state.v1.find((c) => c.id === id);
    else if (type === "v2") clip = state.v2.find((c) => c.id === id);
    if (!clip) return;
    pushHistory();
    clip.flip_h = !clip.flip_h;
    renderAll();
  }

  function jumpToV1Clip(direction) {
    if (!state.v1.length) return;
    const sorted = [...state.v1].sort((a, b) => v1ClipStart(a) - v1ClipStart(b));
    const t = state.playheadSec;
    let target = null;
    if (direction < 0) {
      for (let i = sorted.length - 1; i >= 0; i--) {
        if (v1ClipStart(sorted[i]) < t - 0.02) {
          target = sorted[i];
          break;
        }
      }
      if (!target) target = sorted[0];
    } else {
      for (let i = 0; i < sorted.length; i++) {
        if (v1ClipStart(sorted[i]) > t + 0.02) {
          target = sorted[i];
          break;
        }
      }
    }
    if (!target) return;
    selectItem("v1", target.id);
    seekSequenceTo(v1ClipStart(target));
  }

  function getSelectedItemWindow() {
    const { type, id } = state.selection || {};
    if (!type || id === null || id === undefined) return null;
    if (type === "v1") {
      const c = state.v1.find((x) => x.id === id);
      return c ? [v1ClipStart(c), v1ClipEnd(c)] : null;
    }
    if (type === "v2") {
      const c = state.v2.find((x) => x.id === id);
      if (!c) return null;
      const s = Math.max(0, Number(c.timeline_start) || 0);
      return [s, s + v2EffDur(c)];
    }
    if (isAudioTrack(type)) {
      const c = getAudioTrackArray(type).find((x) => x.id === id);
      if (!c) return null;
      const s = Math.max(0, Number(c.timeline_start) || 0);
      return [s, s + a1EffDur(c)];
    }
    if (type === "fx") {
      const seg = state.segments.find((x) => x.id === id);
      if (!seg) return null;
      return [Math.max(0, Number(seg.start) || 0), Math.max(0, Number(seg.end) || 0)];
    }
    if (type === "seam") {
      const c = state.v1.find((x) => x.id === id);
      if (!c) return null;
      const seamEnd = v1ClipEnd(c);
      return [seamEnd, seamEnd];
    }
    return null;
  }

  function findItemWindowAtTime(t) {
    const eps = 1e-6;
    const tracks = [
      state.v1.map((c) => [v1ClipStart(c), v1ClipEnd(c)]),
      state.v2.map((c) => {
        const s = Math.max(0, Number(c.timeline_start) || 0);
        return [s, s + v2EffDur(c)];
      }),
      ...AUDIO_TRACKS.map((track) =>
        getAudioTrackArray(track).map((c) => {
          const s = Math.max(0, Number(c.timeline_start) || 0);
          return [s, s + a1EffDur(c)];
        })
      ),
      state.segments.map((seg) => [
        Math.max(0, Number(seg.start) || 0),
        Math.max(0, Number(seg.end) || 0),
      ]),
    ];
    for (const windows of tracks) {
      for (const [s, e] of windows) {
        if (t >= s - eps && t <= e + eps) return [s, e];
      }
    }
    return null;
  }

  function jumpToCurrentItemEdge(which) {
    const t = state.playheadSec;
    const win = getSelectedItemWindow() || findItemWindowAtTime(t);
    let target = null;
    if (win) {
      target = which === "start" ? win[0] : win[1];
    } else {
      const pts = getSnapPoints({ playhead: true });
      let bestDist = Infinity;
      for (const p of pts) {
        const dist = Math.abs(p - t);
        if (dist < bestDist) {
          bestDist = dist;
          target = p;
        }
      }
    }
    if (target !== null && Number.isFinite(target)) {
      seekSequenceTo(target, state.isPlaying);
    }
  }

  function selectItem(type, id) {
    state.selection = { type, id };
    state.selectedKeyframe = null;
    if (type === "v1" || type === "seam") state.lastClickedTrack = "v1";
    else if (type === "v2") state.lastClickedTrack = "v2";
    else if (isAudioTrack(type)) state.lastClickedTrack = type;
    else if (type === "fx") state.lastClickedTrack = "fx";
    if (type === "fx") {
      const seg = getSelectedFxSegment();
      if (seg) {
        syncHooksUI(seg.hooks);
      }
    } else {
      syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
    }
    updateHooksTargetUI();
    renderInspector();
    renderTimeline();
    if (type === "fx") {
      switchDockTab("hooks");
    } else if (type === "v1" || type === "v2" || isAudioTrack(type) || type === "seam") {
      switchDockTab("inspector");
    }
  }

  function duplicateSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    if (type === "v1") {
      const idx = state.v1.findIndex((c) => c.id === id);
      if (idx < 0) return;
      pushHistory();
      const src = state.v1[idx];
      const srcEnd = round2(v1ClipEnd(src));
      const copyEff = v1EffDur(src);
      if (idx < state.v1.length - 1) {
        const nextStart = v1ClipStart(state.v1[idx + 1]);
        const gap = nextStart - srcEnd;
        if (gap < copyEff - 0.01) {
          const shift = round2(copyEff - gap);
          for (let i = idx + 1; i < state.v1.length; i++) {
            state.v1[i].timeline_start = round2(v1ClipStart(state.v1[i]) + shift);
          }
        }
      }
      const copy = { ...src, id: state.nextId++, timeline_start: srcEnd };
      state.v1.splice(idx + 1, 0, copy);
      selectItem("v1", copy.id);
    } else if (type === "v2") {
      const src = state.v2.find((c) => c.id === id);
      if (!src) return;
      pushHistory();
      const copy = {
        ...cloneV2Clip(src),
        id: state.nextId++,
        timeline_start: round2(src.timeline_start + v2EffDur(src)),
      };
      state.v2.push(copy);
      selectItem("v2", copy.id);
    } else if (isAudioTrack(type)) {
      const list = getAudioTrackArray(type);
      const src = list.find((c) => c.id === id);
      if (!src) return;
      pushHistory();
      const copy = { ...src, id: state.nextId++, timeline_start: round2(src.timeline_start + a1EffDur(src)) };
      list.push(copy);
      selectItem(type, copy.id);
    }
    renderAll();
  }

  function deleteSelected(ripple = false) {
    if (state.selectedKeyframe) {
      const sk = state.selectedKeyframe;
      if (sk.kind === "global" && Array.isArray(state.globalKeyframes)) {
        const idx = state.globalKeyframes.findIndex((k) => Math.abs(k.t - sk.t) <= 0.02);
        if (idx >= 0) {
          pushHistory();
          state.globalKeyframes.splice(idx, 1);
          state.selectedKeyframe = null;
          if (state.globalKeyframes.length === 0) {
            if (!getSelectedFxSegment()) syncHooksUI(state.globalHooks);
          } else {
            syncSlidersToPlayhead();
          }
          renderAll();
          return;
        }
      } else if (sk.kind === "v2") {
        const clip = state.v2.find((c) => c.id === sk.v2Id);
        const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
        const idx = kfs.findIndex((k) => Math.abs(k.t - sk.t) <= 0.02);
        if (idx >= 0) {
          pushHistory();
          kfs.splice(idx, 1);
          state.selectedKeyframe = null;
          renderAll();
          return;
        }
      }
      state.selectedKeyframe = null;
    }

    const { type, id } = state.selection;
    if (type === null && Array.isArray(state.globalKeyframes)) {
      const hasAtPlayhead = state.globalKeyframes.some((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
      if (hasAtPlayhead) {
        deleteGlobalKeyframeAtPlayhead();
        return;
      }
    }
    if (!type || id === null) return;
    if (type !== "v1" && type !== "v2" && !isAudioTrack(type) && type !== "fx") return;
    pushHistory();
    if (type === "v1") {
      if (ripple) {
        const idx = state.v1.findIndex((c) => c.id === id);
        if (idx >= 0) {
          const removedStart = v1ClipStart(state.v1[idx]);
          const nextStart = idx < state.v1.length - 1 ? v1ClipStart(state.v1[idx + 1]) : removedStart;
          const shift = Math.max(0, nextStart - removedStart);
          state.v1.splice(idx, 1);
          for (let i = idx; i < state.v1.length; i++) {
            state.v1[i].timeline_start = round2(Math.max(0, v1ClipStart(state.v1[i]) - shift));
          }
        }
      } else {
        state.v1 = state.v1.filter((c) => c.id !== id);
      }
    } else if (type === "v2") {
      state.v2 = state.v2.filter((c) => c.id !== id);
    } else if (isAudioTrack(type)) {
      state[type] = getAudioTrackArray(type).filter((c) => c.id !== id);
    } else if (type === "fx") {
      state.segments = state.segments.filter((s) => s.id !== id);
    }
    state.selection = { type: null, id: null };
    syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
    updateHooksTargetUI();
    renderAll();
  }

  // --- Playhead & Transport ---

  function getV1ClipWindow(clipId) {
    const c = state.v1.find((x) => x.id === clipId);
    if (!c) return null;
    const start = v1ClipStart(c);
    return { start, end: start + v1EffDur(c), clip: c };
  }

  function getV1ClipAtTime(t) {
    for (const c of state.v1) {
      const start = v1ClipStart(c);
      const end = start + v1EffDur(c);
      if (t >= start && t <= end) {
        return { clip: c, localOffset: t - start };
      }
    }
    return null;
  }

  function getV2ClipAtTime(t) {
    const isCovering = (c) => {
      const start = Math.max(0, Number(c.timeline_start) || 0);
      const end = start + v2EffDur(c);
      return t >= start && t <= end;
    };
    if (state.selection.type === "v2") {
      const sel = state.v2.find((c) => c.id === state.selection.id);
      if (sel && isCovering(sel)) return sel;
    }
    for (let i = state.v2.length - 1; i >= 0; i--) {
      if (isCovering(state.v2[i])) return state.v2[i];
    }
    return null;
  }

  function getAudioClipAtTime(track, t) {
    const list = getAudioTrackArray(track);
    const isCovering = (c) => {
      const start = Math.max(0, Number(c.timeline_start) || 0);
      const end = start + a1EffDur(c);
      return t >= start && t <= end;
    };
    if (state.selection.type === track) {
      const sel = list.find((c) => c.id === state.selection.id);
      if (sel && isCovering(sel)) return sel;
    }
    for (let i = list.length - 1; i >= 0; i--) {
      if (isCovering(list[i])) return list[i];
    }
    return null;
  }

  function snapCoord(v) {
    const c = clamp(v, 0, 1);
    for (const target of [0.0, 0.5, 1.0]) {
      if (Math.abs(c - target) <= 0.03) return target;
    }
    return round2(c);
  }

  function snapScale(v) {
    const c = clamp(v, 0.1, 2.0);
    for (const target of [0.25, 0.5, 1.0, 1.5, 2.0]) {
      if (Math.abs(c - target) <= 0.03) return target;
    }
    return round2(c);
  }

  const BLEND_TO_COMPOSITE = {
    normal: "source-over",
    difference: "difference",
    screen: "screen",
    multiply: "multiply",
    addition: "lighter",
    overlay: "overlay",
    exclusion: "exclusion",
  };

  function getV2DrawRect(v2, v2Vid, canvasW, canvasH) {
    const vw = (v2Vid && v2Vid.videoWidth) || 640;
    const vh = (v2Vid && v2Vid.videoHeight) || 360;
    const dw = canvasW * clamp(Number(v2.scale ?? 1), 0.1, 2.0);
    const dh = dw * (vh / vw);
    const dx = (canvasW - dw) * clamp(Number(v2.x ?? 0.5), 0, 1);
    const dy = (canvasH - dh) * clamp(Number(v2.y ?? 0.5), 0, 1);
    return { dx, dy, dw, dh };
  }

  function syncV2PreviewVideo(v2, isPlaying, forceSeek = false) {
    const v2Vid = $("v2-preview-video");
    if (!v2Vid) return;
    if (!v2) {
      if (!v2Vid.paused) v2Vid.pause();
      return;
    }
    const localOffset = Math.max(0, state.playheadSec - (Number(v2.timeline_start) || 0));
    const spd = clamp(Number(v2.speed) || 1, 0.25, 4.0);
    const rawTarget = v2.reverse
      ? (Number(v2.out_sec) || 0) - localOffset * spd
      : (Number(v2.in_sec) || 0) + localOffset * spd;
    const maxD = Number(v2.maxDur) || rawTarget;
    const targetSec = clamp(rawTarget, 0, maxD);
    const meta = getInputMetaByPath(v2.path);
    const targetUrl = meta ? meta.url : `/${v2.path}`;

    if (v2Vid.dataset.clipSrc !== targetUrl) {
      v2Vid.dataset.clipSrc = targetUrl;
      state.pendingV2SeekOffset = targetSec;
      v2Vid.src = targetUrl;
      return;
    }

    if (v2Vid.readyState >= 1) {
      const threshold = forceSeek ? 0.03 : 0.15;
      const clampedTarget = clamp(targetSec, 0, v2Vid.duration || targetSec);
      if ((forceSeek || !v2Vid.seeking) && Math.abs(v2Vid.currentTime - clampedTarget) > threshold) {
        v2Vid.currentTime = clampedTarget;
      }
      v2Vid.playbackRate = v2.reverse ? 1.0 : spd;
      v2Vid.volume = clamp(Number(v2.volume ?? 1), 0, 1);
      v2Vid.muted = Boolean(v2.mute) || Boolean(state.mutedTracks.v2);
      if (isPlaying) {
        if (v2Vid.paused) v2Vid.play().catch(() => {});
      } else if (!v2Vid.paused) {
        v2Vid.pause();
      }
    }
  }

  function syncV1PreviewVideo(hit, isPlaying, forceSeek = false) {
    const srcVid = $("source-video");
    if (!srcVid) return;
    if (!hit) {
      if (!srcVid.paused) srcVid.pause();
      srcVid.style.opacity = "0";
      return;
    }
    srcVid.style.opacity = "";
    const c = hit.clip;
    const spd = clamp(Number(c.speed) || 1, 0.25, 4.0);
    const rawTarget = c.reverse
      ? (Number(c.out_sec) || 0) - hit.localOffset * spd
      : (Number(c.in_sec) || 0) + hit.localOffset * spd;
    const maxD = Number(c.maxDur) || rawTarget;
    const targetSec = clamp(rawTarget, 0, maxD);
    const meta = getInputMetaByPath(c.path);
    const targetUrl = meta ? meta.url : `/${c.path}`;

    if (srcVid.dataset.clipSrc !== targetUrl) {
      srcVid.dataset.clipSrc = targetUrl;
      state.pendingSeekOffset = targetSec;
      srcVid.src = targetUrl;
      return;
    }

    if (srcVid.readyState >= 1) {
      const threshold = forceSeek ? 0.03 : 0.15;
      const clampedTarget = clamp(targetSec, 0, srcVid.duration || targetSec);
      if ((forceSeek || !srcVid.seeking) && Math.abs(srcVid.currentTime - clampedTarget) > threshold) {
        srcVid.currentTime = clampedTarget;
      }
      srcVid.playbackRate = c.reverse ? 1.0 : spd;
      srcVid.volume = clamp(Number(c.volume ?? 1), 0, 1);
      srcVid.muted = Boolean(c.mute) || Boolean(state.mutedTracks.v1);
      if (isPlaying) {
        if (srcVid.paused) srcVid.play().catch(() => {});
      } else if (!srcVid.paused) {
        srcVid.pause();
      }
    }
  }

  function syncAudioPreview(track, t, isPlaying = state.isPlaying) {
    const aud = getAudioPreviewEl(track);
    if (!aud) return;
    const clip = getAudioClipAtTime(track, t);
    if (!clip) {
      if (!aud.paused) aud.pause();
      return;
    }
    const localOffset = Math.max(0, t - (Number(clip.timeline_start) || 0));
    const spd = clamp(Number(clip.speed) || 1, 0.25, 4.0);
    const rawTarget = clip.reverse
      ? (Number(clip.out_sec) || 0) - localOffset * spd
      : (Number(clip.in_sec) || 0) + localOffset * spd;
    const maxD = Number(clip.maxDur) || rawTarget;
    const targetSec = clamp(rawTarget, 0, maxD);
    const meta = getInputMetaByPath(clip.path);
    const targetUrl = meta ? meta.url : `/${clip.path}`;

    if (aud.dataset.clipSrc !== targetUrl) {
      aud.dataset.clipSrc = targetUrl;
      state.pendingAudioSeekOffsets[track] = targetSec;
      aud.src = targetUrl;
      return;
    }

    if (aud.readyState >= 1) {
      const threshold = isPlaying ? 0.15 : 0.03;
      const clampedTarget = clamp(targetSec, 0, aud.duration || targetSec);
      if (Math.abs(aud.currentTime - clampedTarget) > threshold) {
        aud.currentTime = clampedTarget;
      }
      aud.playbackRate = clip.reverse ? 1.0 : spd;
      aud.volume = clamp(Number(clip.volume ?? 1), 0, 1);
      aud.muted = Boolean(clip.mute) || Boolean(state.mutedTracks[track]);
      if (isPlaying) {
        if (aud.paused) aud.play().catch(() => {});
      } else if (!aud.paused) {
        aud.pause();
      }
    }
  }

  function syncAllTracksToPlayhead(isPlaying, forceSeek = false) {
    syncV1PreviewVideo(getV1ClipAtTime(state.playheadSec), isPlaying, forceSeek);
    syncV2PreviewVideo(getV2ClipAtTime(state.playheadSec), isPlaying, forceSeek);
    for (const track of AUDIO_TRACKS) {
      syncAudioPreview(track, state.playheadSec, isPlaying);
    }
  }

  function getActiveHooksAtTime(t) {
    const useHooksEl = $("use-hooks-input");
    if (!useHooksEl || !useHooksEl.checked) return null;
    const seg = state.segments.find((s) => t >= s.start && t <= s.end);
    if (seg) {
      if (seg.mode === "none") return null;
      if (seg.mode === "custom") {
        const segLen = Math.max(0.0001, seg.end - seg.start);
        let fi = Math.max(0, Number(seg.fade_in) || 0);
        let fo = Math.max(0, Number(seg.fade_out) || 0);
        if (fi + fo > segLen) {
          const scale = segLen / (fi + fo);
          fi *= scale;
          fo *= scale;
        }
        let env = 1;
        if (fi > 0 && t < seg.start + fi) {
          env = clamp((t - seg.start) / fi, 0, 1);
        } else if (fo > 0 && t > seg.end - fo) {
          env = clamp((seg.end - t) / fo, 0, 1);
        }
        if (env >= 0.9999) return seg.hooks;
        const scaled = {};
        for (const [k, v] of Object.entries(seg.hooks || {})) {
          scaled[k] = k === "intensity" ? v : (Number(v) || 0) * env;
        }
        return scaled;
      }
    }
    if (Array.isArray(state.globalKeyframes) && state.globalKeyframes.length >= 1) {
      return interpolateGlobalKeyframes(t);
    }
    return state.globalHooks;
  }

  function hasActiveVisualHooks(hooks) {
    if (!hooks) return false;
    const intensity = Number(hooks.intensity ?? 1.0);
    if (intensity <= 0) return false;
    for (const k of LIVE_FX_KEYS) {
      if ((Number(hooks[k]) || 0) > 0) return true;
    }
    return false;
  }

  function effHookStrength(raw, intensity) {
    return Math.pow(clamp(raw * intensity, 0, 1), 1.45);
  }

  function makeFramePrng(t) {
    const seedEl = $("seed-input");
    const baseSeed = seedEl ? (parseInt(seedEl.value, 10) || 42) : 42;
    let a = ((Math.floor(t * 30) + baseSeed) | 0) >>> 0;
    return function nextRand() {
      a = (a + 0x6d2b79f5) | 0;
      let z = Math.imul(a ^ (a >>> 15), 1 | a);
      z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
      return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
    };
  }

  function applyLiveCanvasFx(ctx, w, h, hooks, t) {
    if (!hasActiveVisualHooks(hooks) || w <= 0 || h <= 0) return;

    const intensity = Number(hooks.intensity ?? 1.0);
    const eColor = effHookStrength(Number(hooks.color_matrix) || 0, intensity);
    const eSwap = effHookStrength(Number(hooks.chroma_swap) || 0, intensity);
    const eShift = effHookStrength(Number(hooks.chroma_shift) || 0, intensity);
    const eQuant = effHookStrength(Number(hooks.luma_quant) || 0, intensity);
    const eBit = effHookStrength(Number(hooks.bitplane_rot) || 0, intensity);
    const eTear = effHookStrength(Number(hooks.scanline_tear) || 0, intensity);
    const eSlice = effHookStrength(Number(hooks.slice_jitter) || 0, intensity);
    const eBlock = effHookStrength(Number(hooks.block_scramble) || 0, intensity);
    const eMelt = effHookStrength(Number(hooks.pixel_melt) || 0, intensity);
    const eEdge = effHookStrength(Number(hooks.edge_ring) || 0, intensity);
    const eEcho = effHookStrength(Number(hooks.temporal_echo) || 0, intensity);
    const eTrail = effHookStrength(Number(hooks.feedback_trail) || 0, intensity);
    const eInterlace = effHookStrength(Number(hooks.interlace_hell) || 0, intensity);
    const ePoison = effHookStrength(Number(hooks.mem_poison) || 0, intensity);

    const rand = makeFramePrng(t);
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const len = data.length;
    const rowStride = w * 4;

    const needsScratch = eTear > 0 || eSlice > 0 || eBlock > 0 || eMelt > 0 || eShift > 0 || eEdge > 0;
    if (needsScratch && (!fxScratchData || fxScratchData.length !== len)) {
      fxScratchData = new Uint8ClampedArray(len);
    }

    // 1. Macroblock scramble (16x16 blocks)
    if (eBlock > 0) {
      fxScratchData.set(data);
      const bw = 16;
      const bh = 16;
      const cols = Math.floor(w / bw);
      const rows = Math.floor(h / bh);
      const totalBlocks = cols * rows;
      if (totalBlocks > 1) {
        const swaps = Math.max(1, Math.floor(totalBlocks * eBlock * 0.45));
        for (let s = 0; s < swaps; s++) {
          const b1 = Math.floor(rand() * totalBlocks);
          const b2 = Math.floor(rand() * totalBlocks);
          const x1 = (b1 % cols) * bw;
          const y1 = Math.floor(b1 / cols) * bh;
          const x2 = (b2 % cols) * bw;
          const y2 = Math.floor(b2 / cols) * bh;
          for (let py = 0; py < bh; py++) {
            const off1 = ((y1 + py) * w + x1) * 4;
            const off2 = ((y2 + py) * w + x2) * 4;
            for (let px = 0; px < bw * 4; px++) {
              data[off1 + px] = fxScratchData[off2 + px];
            }
          }
        }
      }
    }

    // 2. Horizontal slice jitter
    if (eSlice > 0) {
      fxScratchData.set(data);
      const sliceCount = Math.max(6, Math.floor(10 + eSlice * 28));
      const sliceH = Math.max(2, Math.floor(h / sliceCount));
      const maxShift = Math.max(1, Math.floor(w * 0.18 * eSlice));
      for (let sy = 0; sy < h; sy += sliceH) {
        if (rand() > 0.25 + eSlice * 0.65) continue;
        const dx = Math.round((rand() * 2 - 1) * maxShift);
        if (dx === 0) continue;
        const yEnd = Math.min(h, sy + sliceH);
        for (let y = sy; y < yEnd; y++) {
          const rowOff = y * rowStride;
          for (let x = 0; x < w; x++) {
            let sx = (x - dx) % w;
            if (sx < 0) sx += w;
            const dst = rowOff + x * 4;
            const src = rowOff + sx * 4;
            data[dst] = fxScratchData[src];
            data[dst + 1] = fxScratchData[src + 1];
            data[dst + 2] = fxScratchData[src + 2];
          }
        }
      }
    }

    // 3. VHS scanline tear (sinusoidal wave + random tear bands)
    if (eTear > 0) {
      fxScratchData.set(data);
      const phase = rand() * Math.PI * 2;
      const freq = 0.04 + eTear * 0.14;
      const amp = eTear * w * 0.06;
      const tearBandY = Math.floor(rand() * h);
      const tearBandH = Math.max(4, Math.floor(h * (0.04 + eTear * 0.12)));
      const tearBandShift = Math.round((rand() * 2 - 1) * w * 0.2 * eTear);
      for (let y = 0; y < h; y++) {
        let shift = Math.round(Math.sin(y * freq + phase) * amp);
        if (y >= tearBandY && y < tearBandY + tearBandH) {
          shift += tearBandShift;
        } else if (rand() < eTear * 0.08) {
          shift += Math.round((rand() * 2 - 1) * w * 0.08 * eTear);
        }
        if (shift === 0) continue;
        const rowOff = y * rowStride;
        for (let x = 0; x < w; x++) {
          let sx = (x - shift) % w;
          if (sx < 0) sx += w;
          const dst = rowOff + x * 4;
          const src = rowOff + sx * 4;
          data[dst] = fxScratchData[src];
          data[dst + 1] = fxScratchData[src + 1];
          data[dst + 2] = fxScratchData[src + 2];
        }
      }
    }

    // 4. Gravity pixel melt (luma-driven downward drip)
    if (eMelt > 0) {
      fxScratchData.set(data);
      const maxDrip = Math.max(2, Math.floor(eMelt * 28));
      const colStep = eMelt > 0.4 ? 1 : 2;
      for (let x = 0; x < w; x += colStep) {
        if (rand() > 0.35 + eMelt * 0.65) continue;
        let carryR = fxScratchData[x * 4];
        let carryG = fxScratchData[x * 4 + 1];
        let carryB = fxScratchData[x * 4 + 2];
        let dripLeft = 0;
        for (let y = 0; y < h; y++) {
          const idx = (y * w + x) * 4;
          const r = fxScratchData[idx];
          const g = fxScratchData[idx + 1];
          const b = fxScratchData[idx + 2];
          const luma = (r * 77 + g * 150 + b * 29) >> 8;
          if (luma > 140 && dripLeft === 0) {
            carryR = r;
            carryG = g;
            carryB = b;
            dripLeft = Math.floor(((luma - 140) / 115) * maxDrip);
          } else if (dripLeft > 0) {
            data[idx] = (r + carryR * 3) >> 2;
            data[idx + 1] = (g + carryG * 3) >> 2;
            data[idx + 2] = (b + carryB * 3) >> 2;
            dripLeft -= 1;
          }
        }
      }
    }

    // 5. Chroma shift (horizontal R/B separation)
    if (eShift > 0) {
      fxScratchData.set(data);
      const shiftPx = Math.max(1, Math.round(eShift * 18));
      for (let y = 0; y < h; y++) {
        const rowOff = y * rowStride;
        for (let x = 0; x < w; x++) {
          const rx = Math.min(w - 1, x + shiftPx);
          const bx = Math.max(0, x - shiftPx);
          const dst = rowOff + x * 4;
          data[dst] = fxScratchData[rowOff + rx * 4];
          data[dst + 2] = fxScratchData[rowOff + bx * 4 + 2];
        }
      }
    }

    // 6. DCT 8x8 block edge ringing
    if (eEdge > 0) {
      fxScratchData.set(data);
      const ringGain = eEdge * 1.45;
      for (let y = 0; y < h; y++) {
        const isRowEdge = (y & 7) === 0;
        const rowOff = y * rowStride;
        const prevRowOff = Math.max(0, y - 1) * rowStride;
        for (let x = 0; x < w; x++) {
          if (!isRowEdge && (x & 7) !== 0) continue;
          const idx = rowOff + x * 4;
          const nIdx = isRowEdge ? prevRowOff + x * 4 : rowOff + Math.max(0, x - 1) * 4;
          for (let c = 0; c < 3; c++) {
            const diff = fxScratchData[idx + c] - fxScratchData[nIdx + c];
            data[idx + c] = clamp(Math.round(fxScratchData[idx + c] + diff * ringGain), 0, 255);
          }
        }
      }
    }

    // 7. Single-pass per-pixel & temporal effects
    const hasPrev = prevCanvasData !== null && prevCanvasData.length === len;
    const hasPerPixel =
      eColor > 0 ||
      eSwap > 0 ||
      eQuant > 0 ||
      eBit > 0 ||
      (hasPrev && (eEcho > 0 || eTrail > 0 || eInterlace > 0));

    if (hasPerPixel) {
      const quantStep = eQuant > 0 ? Math.max(1, Math.round(eQuant * 64)) : 1;
      const xorMask = eBit > 0 ? ((Math.floor(rand() * 255) & Math.min(255, Math.floor(eBit * 192))) | (eBit > 0.5 ? 0x24 : 0x08)) : 0;
      const bitProb = eBit * 0.65;
      const echoAlpha = eEcho * 0.72;
      const trailWeight = eTrail * 0.88;
      const interlaceMix = eInterlace * 0.85;
      const interlaceJitter = eInterlace > 0 ? Math.round((rand() * 2 - 1) * eInterlace * 10) : 0;

      // Color matrix skew weights
      const cA = (rand() * 2 - 1) * eColor * 0.75;
      const cB = (rand() * 2 - 1) * eColor * 0.75;

      for (let y = 0; y < h; y++) {
        const isOddRow = (y & 1) === 1;
        const rowOff = y * rowStride;
        for (let x = 0; x < w; x++) {
          const i = rowOff + x * 4;
          let r = data[i];
          let g = data[i + 1];
          let b = data[i + 2];

          if (eColor > 0) {
            const nr = r * (1 - Math.abs(cA) * 0.4) + g * cA - b * cB * 0.5;
            const ng = g * (1 - Math.abs(cB) * 0.4) + b * cB - r * cA * 0.5;
            const nb = b * (1 - Math.abs(cA + cB) * 0.25) + r * (cA - cB) * 0.5;
            r = nr;
            g = ng;
            b = nb;
          }

          if (eSwap > 0) {
            // Rotate/swap chroma relative to luma
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            const sr = luma + (b - luma) * 1.1;
            const sg = luma + (r - luma) * 0.8;
            const sb = luma + (g - luma) * 1.1;
            r = r + (sr - r) * eSwap;
            g = g + (sg - g) * eSwap;
            b = b + (sb - b) * eSwap;
          }

          if (eQuant > 0) {
            r = Math.round(r / quantStep) * quantStep;
            g = Math.round(g / quantStep) * quantStep;
            b = Math.round(b / quantStep) * quantStep;
          }

          if (eBit > 0 && ((x ^ y) & 7) < bitProb * 8) {
            r = (r | 0) ^ xorMask;
            g = (g | 0) ^ (xorMask >> 1);
            b = (b | 0) ^ ((xorMask << 1) & 255);
          }

          if (hasPrev) {
            if (eEcho > 0) {
              r = r * (1 - echoAlpha) + prevCanvasData[i] * echoAlpha;
              g = g * (1 - echoAlpha) + prevCanvasData[i + 1] * echoAlpha;
              b = b * (1 - echoAlpha) + prevCanvasData[i + 2] * echoAlpha;
            }
            if (eTrail > 0) {
              const pr = prevCanvasData[i] * trailWeight;
              const pg = prevCanvasData[i + 1] * trailWeight;
              const pb = prevCanvasData[i + 2] * trailWeight;
              if (pr > r) r = r * 0.35 + pr * 0.65;
              if (pg > g) g = g * 0.35 + pg * 0.65;
              if (pb > b) b = b * 0.35 + pb * 0.65;
            }
            if (eInterlace > 0 && isOddRow) {
              const jx = clamp(x + interlaceJitter, 0, w - 1);
              const pi = rowOff + jx * 4;
              r = r * (1 - interlaceMix) + prevCanvasData[pi] * interlaceMix;
              g = g * (1 - interlaceMix) + prevCanvasData[pi + 1] * interlaceMix;
              b = b * (1 - interlaceMix) + prevCanvasData[pi + 2] * interlaceMix;
            }
          }

          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
        }
      }
    }

    // 8. Decoder memory poison (corrupted byte streaks)
    if (ePoison > 0) {
      const streaks = Math.max(2, Math.floor(ePoison * 36));
      for (let s = 0; s < streaks; s++) {
        const sy = Math.floor(rand() * h);
        const sx = Math.floor(rand() * w);
        const runLen = Math.max(8, Math.floor(rand() * w * (0.1 + ePoison * 0.35)));
        const mode = rand();
        const fillR = Math.floor(rand() * 256);
        const fillG = Math.floor(rand() * 256);
        const fillB = Math.floor(rand() * 256);
        const endX = Math.min(w, sx + runLen);
        const rowOff = sy * rowStride;
        for (let x = sx; x < endX; x++) {
          const i = rowOff + x * 4;
          if (mode < 0.35) {
            data[i] ^= fillR;
            data[i + 1] ^= fillG;
            data[i + 2] ^= fillB;
          } else if (mode < 0.7) {
            data[i] = fillR;
            data[i + 1] = fillG;
            data[i + 2] = fillB;
          } else {
            data[i] = (data[i] + fillR) & 255;
            data[i + 1] = fillG;
            data[i + 2] = data[i + 2] ^ 0xff;
          }
        }
      }
    }

    ctx.putImageData(imgData, 0, 0);

    // Save frame for temporal / interlace effects
    if (!prevCanvasData || prevCanvasData.length !== len) {
      prevCanvasData = new Uint8ClampedArray(len);
    }
    prevCanvasData.set(data);
  }

  function renderPreviewFrame() {
    const canvas = $("sequence-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const W = canvas.width;
    const H = canvas.height;
    const srcVid = $("source-video");
    const v2Vid = $("v2-preview-video");
    const isPlaying = state.isPlaying;

    const v1Hit = getV1ClipAtTime(state.playheadSec);
    const v2 = getV2ClipAtTime(state.playheadSec);
    canvas.classList.toggle("can-drag", Boolean(v2));
    syncV2PreviewVideo(v2, isPlaying);

    if (v1Hit && (!srcVid || srcVid.readyState < 2 || srcVid.seeking)) return;
    if (!v1Hit && v2 && (!v2Vid || v2Vid.readyState < 2 || v2Vid.seeking)) return;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    if (v1Hit && srcVid && srcVid.readyState >= 2) {
      const vw = srcVid.videoWidth || W;
      const vh = srcVid.videoHeight || H;
      const scale = Math.min(W / vw, H / vh);
      const dw = vw * scale;
      const dh = vh * scale;
      const dx = (W - dw) / 2;
      const dy = (H - dh) / 2;

      ctx.save();
      ctx.translate(dx + dw / 2, dy + dh / 2);
      ctx.scale(v1Hit.clip.flip_h ? -1 : 1, v1Hit.clip.flip_v ? -1 : 1);
      ctx.drawImage(srcVid, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }

    if (v2 && v2Vid && v2Vid.readyState >= 2) {
      const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
      const v2Tr = interpolateV2Transform(v2, localT);
      const v2Render = { ...v2, x: v2Tr.x, y: v2Tr.y, opacity: v2Tr.opacity };
      const { dx, dy, dw, dh } = getV2DrawRect(v2Render, v2Vid, W, H);
      ctx.save();
      ctx.globalAlpha = clamp(Number(v2Render.opacity ?? 1), 0, 1);
      ctx.globalCompositeOperation = BLEND_TO_COMPOSITE[v2.blend] || "source-over";
      ctx.translate(dx + dw / 2, dy + dh / 2);
      ctx.scale(v2.flip_h ? -1 : 1, v2.flip_v ? -1 : 1);
      ctx.drawImage(v2Vid, -dw / 2, -dh / 2, dw, dh);
      ctx.restore();
    }

    if (state.liveFx && !state.mutedTracks.fx) {
      const activeHooks = getActiveHooksAtTime(state.playheadSec);
      if (hasActiveVisualHooks(activeHooks)) {
        applyLiveCanvasFx(ctx, W, H, activeHooks, state.playheadSec);
      }
    }

    if (v2 && v2Vid && v2Vid.readyState >= 2) {
      const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
      const v2Tr = interpolateV2Transform(v2, localT);
      const v2Render = { ...v2, x: v2Tr.x, y: v2Tr.y, opacity: v2Tr.opacity };
      const { dx, dy, dw, dh } = getV2DrawRect(v2Render, v2Vid, W, H);
      if (state.selection.type === "v2" && state.selection.id === v2.id) {
        ctx.save();
        ctx.strokeStyle = "rgba(56, 189, 248, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(dx + 0.5, dy + 0.5, Math.max(1, dw - 1), Math.max(1, dh - 1));
        if (state.canvasSnapGuide) {
          ctx.strokeStyle = "rgba(250, 204, 21, 0.65)";
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          if (state.canvasSnapGuide.x) {
            ctx.beginPath();
            ctx.moveTo(W / 2, 0);
            ctx.lineTo(W / 2, H);
            ctx.stroke();
          }
          if (state.canvasSnapGuide.y) {
            ctx.beginPath();
            ctx.moveTo(0, H / 2);
            ctx.lineTo(W, H / 2);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }
  }

  function startPreviewLoop() {
    if (state.previewRafId !== null) return;
    const tick = (now) => {
      if (!state.isPlaying) {
        state.previewRafId = null;
        return;
      }
      const prevTs = state.lastTickTs ?? now;
      state.lastTickTs = now;
      const dt = clamp((now - prevTs) / 1000.0, 0, 0.25);
      const dur = totalDuration();
      if (dur <= 0) {
        pauseSequence();
        return;
      }
      let nextT = state.playheadSec + dt;
      if (nextT >= dur) {
        if (state.loop) {
          nextT = nextT % dur;
        } else {
          state.playheadSec = dur;
          updatePlayheadUI();
          pauseSequence();
          return;
        }
      }
      state.playheadSec = nextT;
      updatePlayheadUI();
      syncAllTracksToPlayhead(true);
      renderPreviewFrame();
      if (state.isPlaying) {
        state.previewRafId = requestAnimationFrame(tick);
      } else {
        state.previewRafId = null;
      }
    };
    state.previewRafId = requestAnimationFrame(tick);
  }

  function stopPreviewLoop() {
    if (state.previewRafId !== null) {
      cancelAnimationFrame(state.previewRafId);
      state.previewRafId = null;
    }
  }

  function startSequencePlay() {
    const dur = totalDuration();
    if (dur <= 0) return;
    if (state.playheadSec >= dur - 0.005) {
      state.playheadSec = 0;
    }
    state.isPlaying = true;
    state.lastTickTs = performance.now();
    if (state.activeTab !== "output" && $("transport-play-btn")) {
      $("transport-play-btn").textContent = "Pause";
    }
    if (state.syncAB) {
      const outVid = $("output-video");
      if (outVid && outVid.src && outVid.paused) {
        outVid.currentTime = clamp(state.playheadSec, 0, outVid.duration || state.playheadSec);
        outVid.play().catch(() => {});
      }
    }
    syncAllTracksToPlayhead(true);
    renderPreviewFrame();
    startPreviewLoop();
  }

  function pauseSequence() {
    state.isPlaying = false;
    state.lastTickTs = null;
    stopPreviewLoop();
    const srcVid = $("source-video");
    const v2Vid = $("v2-preview-video");
    if (srcVid && !srcVid.paused) srcVid.pause();
    if (v2Vid && !v2Vid.paused) v2Vid.pause();
    for (const track of AUDIO_TRACKS) {
      const aud = getAudioPreviewEl(track);
      if (aud && !aud.paused) aud.pause();
    }
    if (state.syncAB) {
      const outVid = $("output-video");
      if (outVid && !outVid.paused) outVid.pause();
    }
    if (state.activeTab !== "output" && $("transport-play-btn")) {
      $("transport-play-btn").textContent = "Play";
    }
    renderPreviewFrame();
  }

  function updatePlayheadUI() {
    const dur = getTimelineDuration();
    const t = clamp(state.playheadSec, 0, dur);
    const pct = dur > 0 ? (t / dur) * 100 : 0;
    const ph = $("nle-playhead");
    if (ph) ph.style.left = `${pct.toFixed(3)}%`;
    const tc = `${formatTimecode(t)} / ${formatTimecode(totalDuration())}`;
    if ($("nle-playhead-readout")) $("nle-playhead-readout").textContent = tc;
    if ($("transport-timecode")) $("transport-timecode").textContent = tc;
    syncSlidersToPlayhead();
    syncV2InspectorToPlayhead();
  }

  function seekSequenceTo(t, autoPlay = false) {
    state.playheadSec = clamp(t, 0, getTimelineDuration());
    updatePlayheadUI();
    syncAllTracksToPlayhead(state.isPlaying || autoPlay, true);

    if (state.syncAB) {
      const outVid = $("output-video");
      if (outVid && outVid.src && isFinite(outVid.duration)) {
        outVid.currentTime = clamp(state.playheadSec, 0, outVid.duration);
      }
    }
    renderPreviewFrame();
    if (autoPlay && !state.isPlaying) {
      startSequencePlay();
    }
  }

  function syncSourcePreviewToPlayhead(autoPlay = false) {
    seekSequenceTo(state.playheadSec, autoPlay);
  }

  function toggleSyncAB() {
    state.syncAB = !state.syncAB;
    $("transport-sync-btn").classList.toggle("active", state.syncAB);
  }

  function toggleLoop() {
    state.loop = !state.loop;
    $("transport-loop-btn").classList.toggle("active", state.loop);
    $("output-video").loop = state.loop;
  }

  // --- Timeline Rendering ---

  function renderRuler() {
    const ruler = $("nle-ruler");
    ruler.querySelectorAll(".nle-tick").forEach((el) => el.remove());
    const dur = getTimelineDuration();
    const effDur = dur / Math.max(1, state.zoom);
    const step = effDur <= 0.8 ? 0.1 : effDur <= 1.5 ? 0.25 : effDur <= 3 ? 0.5 : effDur <= 10 ? 1 : effDur <= 30 ? 2 : 5;
    const decimals = step < 0.25 ? 2 : step < 1 ? 1 : 0;
    for (let t = 0; t <= dur + 0.0001; t += step) {
      const tick = document.createElement("div");
      tick.className = "nle-tick";
      tick.style.left = `${((t / dur) * 100).toFixed(3)}%`;
      tick.textContent = `${t.toFixed(decimals)}s`;
      ruler.appendChild(tick);
    }
  }

  function setTimelineZoom(newZoom, anchorClientX = null) {
    const clamped = Math.round(clamp(newZoom, 1.0, 10.0) * 100) / 100;
    const scrollEl = $("nle-tracks-scroll");
    const innerEl = $("nle-tracks-inner");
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
    if ($("nle-zoom-val")) {
      $("nle-zoom-val").textContent = `${state.zoom.toFixed(1)}\u00D7`;
    }

    if (ratio !== null && scrollEl && innerEl) {
      scrollEl.scrollLeft = Math.max(0, ratio * innerEl.offsetWidth - offsetX);
    }

    renderRuler();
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

  function renderTrackMuteStates() {
    for (const track of ALL_TRACKS) {
      const muted = Boolean(state.mutedTracks[track]);
      const btn = document.querySelector(`.track-mute-btn[data-track-mute="${track}"]`);
      if (btn) {
        btn.innerHTML = "";
        btn.appendChild(svgIcon(track === "fx" ? (muted ? "bypass" : "fx") : (muted ? "mute" : "speaker"), 12));
        btn.classList.toggle("muted", muted);
        btn.setAttribute("aria-pressed", String(muted));
        btn.title = track === "fx"
          ? (muted ? "Enable FX" : "Bypass FX")
          : (muted ? `Unmute ${track.toUpperCase()}` : `Mute ${track.toUpperCase()}`);
      }
      const lane = $(`nle-${track}-track`);
      if (lane) lane.classList.toggle("track-muted", muted);
    }
  }

  function renderV2Track() {
    const track = $("nle-v2-track");
    track.innerHTML = "";
    if (state.v2.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Empty</div>';
      return;
    }
    const dur = getTimelineDuration();
    for (const c of state.v2) {
      const start = Math.max(0, c.timeline_start || 0);
      const eff = v2EffDur(c);
      const el = document.createElement("div");
      el.className = "nle-clip nle-clip-v2";
      el.dataset.clipTrack = "v2";
      el.dataset.clipId = String(c.id);
      if (state.selection.type === "v2" && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const badges = buildClipBadges("v2", c);

      const hL = document.createElement("div");
      hL.className = "nle-handle-l";
      hL.title = "Trim In";
      hL.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v2", c.id);
        startClipTrimDrag(e, "v2", c, "left");
      });

      const hR = document.createElement("div");
      hR.className = "nle-handle-r";
      hR.title = "Trim Out";
      hR.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v2", c.id);
        startClipTrimDrag(e, "v2", c, "right");
      });

      el.append(hL, lbl);
      if (badges.childElementCount > 0) el.appendChild(badges);
      appendV2KeyframeDiamonds(el, c, start, eff);
      el.appendChild(hR);
      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v2", c.id);
        startClipSlideDrag(e, "v2", c);
      });
      track.appendChild(el);
    }
  }

  function renderV1Track() {
    const track = $("nle-v1-track");
    track.innerHTML = "";
    if (state.v1.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Empty</div>';
      return;
    }
    sortV1();
    const dur = getTimelineDuration();
    state.v1.forEach((c, idx) => {
      const start = v1ClipStart(c);
      const eff = v1EffDur(c);
      const clipEnd = start + eff;
      const el = document.createElement("div");
      el.className = "nle-clip nle-clip-v1";
      el.dataset.clipTrack = "v1";
      el.dataset.clipId = String(c.id);
      if (state.selection.type === "v1" && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const badges = buildClipBadges("v1", c);

      const hL = document.createElement("div");
      hL.className = "nle-handle-l";
      hL.title = "Trim In";
      hL.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v1", c.id);
        startClipTrimDrag(e, "v1", c, "left");
      });

      const hR = document.createElement("div");
      hR.className = "nle-handle-r";
      hR.title = "Trim Out";
      hR.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v1", c.id);
        startClipTrimDrag(e, "v1", c, "right");
      });

      el.appendChild(hL);
      el.appendChild(lbl);
      if (badges.childElementCount > 0) el.appendChild(badges);
      el.appendChild(hR);

      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("v1", c.id);
        startClipSlideDrag(e, "v1", c);
      });
      track.appendChild(el);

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
          seam.addEventListener("click", (e) => {
            e.stopPropagation();
            selectItem("seam", c.id);
          });
          track.appendChild(seam);
        }
      }
    });
  }

  function renderAudioTrack(trackType) {
    const track = $(`nle-${trackType}-track`);
    if (!track) return;
    track.innerHTML = "";
    const list = getAudioTrackArray(trackType);
    if (list.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Empty</div>';
      return;
    }
    const dur = getTimelineDuration();
    for (const c of list) {
      const start = Math.max(0, c.timeline_start || 0);
      const eff = a1EffDur(c);
      const el = document.createElement("div");
      el.className = `nle-clip nle-clip-${trackType}`;
      el.dataset.clipTrack = trackType;
      el.dataset.clipId = String(c.id);
      if (state.selection.type === trackType && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const badges = buildClipBadges(trackType, c);

      const hL = document.createElement("div");
      hL.className = "nle-handle-l";
      hL.title = "Trim In";
      hL.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem(trackType, c.id);
        startClipTrimDrag(e, trackType, c, "left");
      });

      const hR = document.createElement("div");
      hR.className = "nle-handle-r";
      hR.title = "Trim Out";
      hR.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem(trackType, c.id);
        startClipTrimDrag(e, trackType, c, "right");
      });

      el.append(hL, lbl);
      if (badges.childElementCount > 0) el.appendChild(badges);
      appendV2KeyframeDiamonds(el, c, start, eff);
      el.appendChild(hR);
      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem(trackType, c.id);
        startClipSlideDrag(e, trackType, c);
      });
      track.appendChild(el);
    }
  }

  function getHooksNormalizedLevel(hooks) {
    if (!hooks) return 0;
    const master = clamp(Number(hooks.intensity ?? 1.0), 0, 2.0);
    let peak = 0;
    let sum = 0;
    let active = 0;
    for (const cfg of HOOK_CONFIG) {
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

  function formatKfTooltip(kf) {
    const easeLabel = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
    const active = HOOK_CONFIG
      .map((cfg) => ({ label: cfg.label, val: Number(kf.hooks?.[cfg.key] ?? 0) }))
      .filter((item) => item.val > 0.005)
      .sort((a, b) => b.val - a.val)
      .slice(0, 3)
      .map((item) => `${item.label} ${item.val.toFixed(2)}`);
    const hooksText = active.length > 0 ? active.join(", ") : "All 0";
    return `${kf.t.toFixed(2)}s [${easeLabel}] \u00B7 ${hooksText}`;
  }

  function renderFxRampSvg() {
    const svg = $("fx-ramp-svg");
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

  function formatV2KfTooltip(kf) {
    const easeLbl = EASE_LABELS[normalizeEase(kf.ease)] || "Linear";
    return `${kf.t.toFixed(2)}s [${easeLbl}] \u00B7 X:${kf.x.toFixed(2)} Y:${kf.y.toFixed(2)} Op:${kf.opacity.toFixed(2)}`;
  }

  function appendV2KeyframeDiamonds(el, clip, start, eff) {
    const v2Kfs = Array.isArray(clip.keyframes) ? clip.keyframes.slice().sort((a, b) => a.t - b.t) : [];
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
      kfEl.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        selectItem("v2", clip.id);
        state.selectedKeyframe = { kind: "v2", t: kf.t, v2Id: clip.id };
        const freshEl = $("nle-v2-track")?.querySelector(`.v2-kf-diamond[data-v2-id="${clip.id}"][data-v2-kf-t="${kf.t}"]`) || kfEl;
        freshEl.classList.add("selected-kf");
        startV2KeyframeDrag(e, clip, kf, freshEl);
      });
      el.appendChild(kfEl);
    }
  }

  function startV2KeyframeDrag(e, clip, kf, diamond) {
    const startX = e.clientX;
    let moved = false;
    let pushedHistory = false;
    const clipStart = Math.max(0, Number(clip.timeline_start) || 0);
    const effDur = Math.max(0, v2EffDur(clip));

    const onMove = (me) => {
      if (!moved && Math.abs(me.clientX - startX) < 3) return;
      moved = true;
      if (!pushedHistory) {
        pushHistory();
        pushedHistory = true;
        diamond.classList.add("dragging");
      }
      let nextT = clamp(timeFromClientX(me.clientX) - clipStart, 0, effDur);
      if (state.snap && !me.altKey) {
        const pts = getSnapPoints({ trackType: "v2kf" });
        const snapped = snapTime(clipStart + nextT, pts, 10);
        nextT = clamp(snapped.time - clipStart, 0, effDur);
        if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
        else hideSnapLine();
      } else {
        hideSnapLine();
      }
      kf.t = round2(nextT);
      if (state.selectedKeyframe && state.selectedKeyframe.kind === "v2" && state.selectedKeyframe.v2Id === clip.id) {
        state.selectedKeyframe.t = kf.t;
      }
      const pct = effDur > 0 ? clamp((kf.t / effDur) * 100, 0, 100) : 0;
      diamond.style.left = `${pct.toFixed(3)}%`;
      diamond.dataset.v2KfT = String(kf.t);
      diamond.title = formatV2KfTooltip(kf);
      showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
      syncV2InspectorToPlayhead();
      renderPreviewFrame();
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      hideSnapLine();
      hideDragTooltip();
      diamond.classList.remove("dragging");
      if (!moved) {
        seekSequenceTo(round2(clipStart + kf.t));
        return;
      }
      if (Array.isArray(clip.keyframes)) clip.keyframes.sort((a, b) => a.t - b.t);
      renderV2Track();
      syncV2InspectorToPlayhead();
      renderPreviewFrame();
      scheduleAutosave();
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function startFxKeyframeDrag(e, kf, diamond) {
    const startX = e.clientX;
    let moved = false;
    let pushedHistory = false;
    const maxDur = Math.max(0, totalDuration());

    const onMove = (me) => {
      if (!moved && Math.abs(me.clientX - startX) < 3) return;
      moved = true;
      if (!pushedHistory) {
        pushHistory();
        pushedHistory = true;
        diamond.classList.add("dragging");
      }
      let nextT = clamp(timeFromClientX(me.clientX), 0, maxDur);
      if (state.snap && !me.altKey) {
        const pts = getSnapPoints({ trackType: "fxkf" });
        const snapped = snapTime(nextT, pts, 10);
        nextT = clamp(snapped.time, 0, maxDur);
        if (snapped.snappedTo !== null) showSnapLine(snapped.snappedTo);
        else hideSnapLine();
      } else {
        hideSnapLine();
      }
      kf.t = round2(nextT);
      if (state.selectedKeyframe && state.selectedKeyframe.kind === "global") {
        state.selectedKeyframe.t = kf.t;
      }
      const tlDur = Math.max(0.01, getTimelineDuration());
      const pct = clamp((kf.t / tlDur) * 100, 0, 100);
      diamond.style.left = `${pct.toFixed(3)}%`;
      diamond.dataset.kfT = String(kf.t);
      diamond.title = formatKfTooltip(kf);
      showDragTooltip(me.clientX, me.clientY, `\u25C6 ${kf.t.toFixed(2)}s`);
      renderFxRampSvg();
      syncSlidersToPlayhead();
      renderPreviewFrame();
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      hideSnapLine();
      hideDragTooltip();
      diamond.classList.remove("dragging");
      if (!moved) {
        seekSequenceTo(kf.t);
        return;
      }
      state.globalKeyframes.sort((a, b) => a.t - b.t);
      renderFxTrack();
      syncSlidersToPlayhead();
      renderPreviewFrame();
      scheduleAutosave();
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  function renderFxTrack() {
    const track = $("nle-fx-track");
    const gfxTrack = $("nle-gfx-track");
    track.innerHTML = "";
    const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
    const dur = getTimelineDuration();

    if (state.segments.length === 0) {
      const emptyEl = document.createElement("div");
      emptyEl.className = "nle-track-empty";
      emptyEl.textContent = "Pass-through";
      track.appendChild(emptyEl);
    } else {
      sortSegments();
      state.segments.forEach((seg, idx) => {
        const el = document.createElement("div");
        el.className = "nle-segment";
        el.dataset.segId = String(seg.id);
        if (seg.mode === "none") el.classList.add("clean");
        if (state.selection.type === "fx" && state.selection.id === seg.id) el.classList.add("selected");
        el.style.left = `${((seg.start / dur) * 100).toFixed(3)}%`;
        el.style.width = `${Math.max(1.0, ((seg.end - seg.start) / dur) * 100).toFixed(3)}%`;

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
          el.appendChild(rampEl);
        }

        const activeN = countActiveHooks(seg.hooks);
        const labelSpan = document.createElement("span");
        labelSpan.className = "nle-seg-label";
        labelSpan.textContent = seg.mode === "none" ? `FX #${idx + 1} (Clean)` : `FX #${idx + 1} (${activeN})`;
        el.appendChild(labelSpan);

        const hL = document.createElement("div");
        hL.className = "nle-handle-l";
        hL.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          selectItem("fx", seg.id);
          startFxDrag(e, seg, "resize-l");
        });

        const hR = document.createElement("div");
        hR.className = "nle-handle-r";
        hR.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          selectItem("fx", seg.id);
          startFxDrag(e, seg, "resize-r");
        });

        el.addEventListener("mousedown", (e) => {
          e.stopPropagation();
          selectItem("fx", seg.id);
          startFxDrag(e, seg, "move");
        });

        el.append(hL, hR);
        track.appendChild(el);
      });
    }

    if (gfxTrack) {
      let rampSvg = $("fx-ramp-svg");
      if (!rampSvg) {
        rampSvg = document.createElementNS(SVG_NS, "svg");
        rampSvg.id = "fx-ramp-svg";
        rampSvg.setAttribute("class", "fx-ramp-svg");
        rampSvg.setAttribute("viewBox", "0 0 1000 100");
        rampSvg.setAttribute("preserveAspectRatio", "none");
      }
      gfxTrack.innerHTML = "";
      gfxTrack.appendChild(rampSvg);

      if (kfs.length === 0) {
        rampSvg.innerHTML = "";
        const emptyEl = document.createElement("div");
        emptyEl.className = "nle-track-empty";
        emptyEl.textContent = "Global Keyframes";
        gfxTrack.appendChild(emptyEl);
      } else {
        renderFxRampSvg();
        const sortedKfs = kfs.slice().sort((a, b) => a.t - b.t);
        for (const kf of sortedKfs) {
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
          diamond.addEventListener("mousedown", (e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            selectItem(null, null);
            state.selectedKeyframe = { kind: "global", t: kf.t, v2Id: null };
            const freshEl = gfxTrack.querySelector(`.fx-kf-diamond[data-kf-t="${kf.t}"]`) || diamond;
            freshEl.classList.add("selected-kf");
            startFxKeyframeDrag(e, kf, freshEl);
          });
          gfxTrack.appendChild(diamond);
        }
      }
    }
    updateGlobalKeyframeControlsState();
  }

  function renderTimeline() {
    renderRuler();
    renderV2Track();
    renderV1Track();
    for (const track of AUDIO_TRACKS) renderAudioTrack(track);
    renderFxTrack();
    renderTrackMuteStates();
    updatePlayheadUI();
  }

  // --- Timeline Dragging & Dropping ---

  function timeFromClientX(clientX) {
    const area = $("nle-tracks-inner");
    const rect = area.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return ratio * getTimelineDuration();
  }

  function buildNleContextMenuItems(e, clickSec) {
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
        {
          label: "Jump Here",
          onClick: () => seekSequenceTo(round2(clipStart + kf.t)),
        },
        {
          label: "Duplicate to Playhead",
          onClick: () => {
            pushHistory();
            upsertV2KeyframeAtPlayhead(clip, {
              x: kf.x,
              y: kf.y,
              opacity: kf.opacity,
              ease: kf.ease,
            });
            renderV2Track();
            syncV2InspectorToPlayhead();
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
            syncV2InspectorToPlayhead();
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
            renderV2Inspector(clip);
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
        {
          label: "Jump Here",
          onClick: () => seekSequenceTo(kf.t),
        },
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
            renderAll();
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

      const items = [
        {
          label: `Split at ${clickSec.toFixed(2)}s`,
          kbd: "S",
          disabled: !canSplit,
          onClick: () => splitClipAtTime(trackType, clip, clickSec),
        },
        {
          label: "Duplicate",
          kbd: "Ctrl+D",
          onClick: () => duplicateSelected(),
        },
        {
          label: "Reverse",
          kbd: "R",
          checked: Boolean(clip.reverse),
          onClick: () => toggleReverseSelected(),
        },
        { sep: true },
        ...[0.5, 1, 2].map((spd) => ({
          label: `Speed ${spd}\u00D7`,
          checked: Math.abs((clip.speed || 1) - spd) < 0.01,
          onClick: () => {
            pushHistory();
            clip.speed = spd;
            renderAll();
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
              renderAll();
            },
          },
          {
            label: clip.mute ? "Unmute" : "Mute",
            onClick: () => {
              pushHistory();
              clip.mute = !clip.mute;
              renderAll();
            },
          }
        );
      } else if (isAudioTrack(trackType)) {
        items.push(
          { sep: true },
          {
            label: clip.mute ? "Unmute" : "Mute",
            onClick: () => {
              pushHistory();
              clip.mute = !clip.mute;
              renderAll();
            },
          }
        );
      }

      if (trackType === "v1") {
        items.push(
          { sep: true },
          {
            label: "Toggle Datamosh Seam",
            kbd: "M",
            onClick: () => toggleMoshSeam(),
          },
          {
            label: "Auto-YTP Chop",
            onClick: () => autoYtpChop(clip.id),
          }
        );
      }

      items.push(
        { sep: true },
        {
          label: "Delete",
          kbd: "Del",
          danger: true,
          onClick: () => deleteSelected(false),
        }
      );
      if (trackType === "v1") {
        items.push({
          label: "Ripple Delete",
          danger: true,
          onClick: () => deleteSelected(true),
        });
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
              hooks: cloneHooks(seg.hooks),
            };
            seg.end = splitT;
            state.segments.push(right);
            sortSegments();
            selectItem("fx", right.id);
            renderAll();
          },
        },
        {
          label: "Toggle Clean",
          checked: seg.mode === "none",
          onClick: () => {
            pushHistory();
            seg.mode = seg.mode === "none" ? "custom" : "none";
            renderFxInspector();
            renderFxTrack();
            updateHooksTargetUI();
          },
        },
        { sep: true },
        {
          label: "Zero Hooks",
          onClick: () => zeroAllHooks(),
        },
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
        {
          label: "Delete",
          kbd: "Del",
          danger: true,
          onClick: () => deleteSelected(false),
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
      {
        label: `Seek Here (${clickSec.toFixed(2)}s)`,
        onClick: () => seekSequenceTo(clickSec),
      },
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
          addFxSegment(clickSec);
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
          renderAll();
        },
      });
    }

    items.push(
      { sep: true },
      {
        label: "Undo",
        kbd: "Ctrl+Z",
        disabled: undoStack.length === 0,
        onClick: () => undo(),
      },
      {
        label: "Redo",
        kbd: "Ctrl+Y",
        disabled: redoStack.length === 0,
        onClick: () => redo(),
      }
    );

    return items;
  }

  const CLIP_LANE_TRACKS = ["v2", "v1", "a1", "a2", "a3"];

  function findTrackLaneAtClientY(clientY) {
    for (const t of CLIP_LANE_TRACKS) {
      const el = $(`nle-${t}-track`);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (clientY >= r.top && clientY <= r.bottom) return t;
    }
    return null;
  }

  function clearTrackDragOver() {
    for (const t of CLIP_LANE_TRACKS) {
      const el = $(`nle-${t}-track`);
      if (el) el.classList.remove("drag-over");
    }
  }

  function moveClipToTrack(sourceTrack, targetTrack, clip, targetStart) {
    if (!sourceTrack || !targetTrack || sourceTrack === targetTrack || !clip) return;
    if (sourceTrack === "v1") {
      state.v1 = state.v1.filter((c) => c.id !== clip.id);
    } else if (sourceTrack === "v2") {
      state.v2 = state.v2.filter((c) => c.id !== clip.id);
    } else if (isAudioTrack(sourceTrack)) {
      state[sourceTrack] = getAudioTrackArray(sourceTrack).filter((c) => c.id !== clip.id);
    }

    const startSec = round2(Math.max(0, Number(targetStart) || 0));
    const base = {
      id: clip.id,
      path: clip.path,
      name: clip.name,
      maxDur: clip.maxDur,
      in_sec: clip.in_sec,
      out_sec: clip.out_sec,
      speed: clip.speed ?? 1,
      reverse: Boolean(clip.reverse),
      volume: clip.volume ?? 1,
      mute: Boolean(clip.mute),
      flip_h: Boolean(clip.flip_h),
      flip_v: Boolean(clip.flip_v),
      timeline_start: startSec,
    };

    let newClip;
    if (targetTrack === "v1") {
      newClip = {
        ...base,
        repeat: Math.max(1, Number(clip.repeat) || 1),
        pingpong: Boolean(clip.pingpong),
        mosh_after: Boolean(clip.mosh_after),
        bloom: Number.isFinite(Number(clip.bloom)) ? Number(clip.bloom) : 0.75,
      };
      state.v1.push(newClip);
      sortV1();
      let cursor = 0;
      for (const c of state.v1) {
        const s = Math.max(cursor, v1ClipStart(c));
        c.timeline_start = round2(s);
        cursor = s + v1EffDur(c);
      }
    } else if (targetTrack === "v2") {
      newClip = {
        ...base,
        blend: clip.blend || "difference",
        opacity: Number.isFinite(Number(clip.opacity)) ? Number(clip.opacity) : 0.8,
        scale: Number.isFinite(Number(clip.scale)) ? Number(clip.scale) : 1.0,
        x: Number.isFinite(Number(clip.x)) ? Number(clip.x) : 0.5,
        y: Number.isFinite(Number(clip.y)) ? Number(clip.y) : 0.5,
        keyframes: cloneV2Keyframes(clip.keyframes),
      };
      state.v2.push(newClip);
    } else if (isAudioTrack(targetTrack)) {
      newClip = { ...base };
      getAudioTrackArray(targetTrack).push(newClip);
    } else {
      return;
    }

    selectItem(targetTrack, newClip.id);
    renderAll();
  }

  function startClipSlideDrag(e, trackType, clip) {
    if (e.button !== 0) return;
    const area = $("nle-tracks-inner");
    const rect = area.getBoundingClientRect();
    const dur = getTimelineDuration();
    state.dragState = {
      kind: "clip-slide",
      trackType,
      targetTrack: trackType,
      clip,
      startX: e.clientX,
      startY: e.clientY,
      origStart: clip.timeline_start || 0,
      pendingTargetStart: clip.timeline_start || 0,
      pxPerSec: rect.width / Math.max(0.1, dur),
      historyPushed: false,
    };
  }

  function startClipTrimDrag(e, trackType, clip, side) {
    if (e.button !== 0) return;
    const area = $("nle-tracks-inner");
    const rect = area.getBoundingClientRect();
    const dur = getTimelineDuration();
    state.dragState = {
      kind: "clip-trim",
      trackType,
      clip,
      side,
      startX: e.clientX,
      origIn: clip.in_sec,
      origOut: clip.out_sec,
      origStart: clip.timeline_start || 0,
      pxPerSec: rect.width / Math.max(0.1, dur),
      historyPushed: false,
    };
  }

  function startFxDrag(e, seg, mode) {
    if (e.button !== 0) return;
    const area = $("nle-tracks-inner");
    const rect = area.getBoundingClientRect();
    const dur = getTimelineDuration();
    state.dragState = {
      kind: "fx",
      mode,
      seg,
      startX: e.clientX,
      origStart: seg.start,
      origEnd: seg.end,
      pxPerSec: rect.width / Math.max(0.1, dur),
      historyPushed: false,
    };
  }

  function showSnapLine(sec) {
    const line = $("nle-snap-line");
    if (!line) return;
    if (sec === null || sec === undefined || !Number.isFinite(sec)) {
      line.classList.add("hidden");
      return;
    }
    const pct = clamp((sec / getTimelineDuration()) * 100, 0, 100);
    line.style.left = `${pct.toFixed(4)}%`;
    line.classList.remove("hidden");
  }

  function hideSnapLine() {
    const line = $("nle-snap-line");
    if (line) line.classList.add("hidden");
  }

  function showDragTooltip(clientX, clientY, text) {
    const tip = $("nle-drag-tooltip");
    if (!tip) return;
    tip.textContent = text;
    tip.classList.remove("hidden");
    const x = clamp(clientX + 12, 6, Math.max(6, window.innerWidth - 240));
    const y = clamp(clientY - 28, 6, Math.max(6, window.innerHeight - 32));
    tip.style.left = `${x}px`;
    tip.style.top = `${y}px`;
  }

  function hideDragTooltip() {
    const tip = $("nle-drag-tooltip");
    if (tip) tip.classList.add("hidden");
  }

  function clearDropGhosts(exceptTrackEl = null) {
    for (const ghost of document.querySelectorAll(".nle-drop-ghost")) {
      if (!exceptTrackEl || !exceptTrackEl.contains(ghost)) {
        ghost.remove();
      }
    }
  }

  function computeSnappedDropSec(e) {
    let dropSec = timeFromClientX(e.clientX);
    if (state.snap && !e.altKey) {
      const res = snapTime(dropSec, getSnapPoints());
      if (res.snappedTo !== null) {
        dropSec = res.time;
        showSnapLine(res.snappedTo);
      } else {
        hideSnapLine();
      }
    } else {
      hideSnapLine();
    }
    return round2(Math.max(0, dropSec));
  }

  function getSnapPoints(exclude = {}) {
    const pts = [0, totalDuration()];
    if (!exclude.playhead) {
      pts.push(state.playheadSec);
    }
    for (const c of state.v1) {
      if (exclude.trackType === "v1" && exclude.id === c.id) continue;
      pts.push(v1ClipStart(c), v1ClipEnd(c));
    }
    for (const c of state.v2) {
      if (exclude.trackType === "v2" && exclude.id === c.id) continue;
      const s = Math.max(0, Number(c.timeline_start) || 0);
      pts.push(s, s + v2EffDur(c));
    }
    for (const track of AUDIO_TRACKS) {
      for (const c of getAudioTrackArray(track)) {
        if (exclude.trackType === track && exclude.id === c.id) continue;
        const s = Math.max(0, Number(c.timeline_start) || 0);
        pts.push(s, s + a1EffDur(c));
      }
    }
    for (const seg of state.segments) {
      if (exclude.trackType === "fx" && exclude.id === seg.id) continue;
      pts.push(Number(seg.start) || 0, Number(seg.end) || 0);
    }
    return pts.filter((p) => Number.isFinite(p) && p >= 0);
  }

  function snapTime(t, points, pxTolerance = 10) {
    const inner = $("nle-tracks-inner");
    const width = inner ? inner.getBoundingClientRect().width : 1;
    const dur = getTimelineDuration();
    const tol = (pxTolerance / Math.max(1, width)) * dur;
    let best = null;
    let bestDist = tol;
    for (const p of points) {
      const dist = Math.abs(t - p);
      if (dist <= bestDist) {
        bestDist = dist;
        best = p;
      }
    }
    return { time: best !== null ? best : t, snappedTo: best };
  }

  function snapRange(start, len, points, pxTolerance = 10) {
    const sSnap = snapTime(start, points, pxTolerance);
    const eSnap = snapTime(start + len, points, pxTolerance);
    if (sSnap.snappedTo === null && eSnap.snappedTo === null) {
      return { start, snappedTo: null };
    }
    if (sSnap.snappedTo !== null && eSnap.snappedTo !== null) {
      const sDist = Math.abs(start - sSnap.snappedTo);
      const eDist = Math.abs(start + len - eSnap.snappedTo);
      if (eDist < sDist) {
        return { start: eSnap.time - len, snappedTo: eSnap.snappedTo };
      }
      return { start: sSnap.time, snappedTo: sSnap.snappedTo };
    }
    if (sSnap.snappedTo !== null) {
      return { start: sSnap.time, snappedTo: sSnap.snappedTo };
    }
    return { start: eSnap.time - len, snappedTo: eSnap.snappedTo };
  }

  function setupTimelineInteractions() {
    const scrollEl = $("nle-tracks-scroll");
    const labelsEl = document.querySelector(".nle-track-labels");
    if (scrollEl && labelsEl) {
      let syncingScroll = false;
      scrollEl.addEventListener("scroll", () => {
        if (syncingScroll) return;
        syncingScroll = true;
        labelsEl.scrollTop = scrollEl.scrollTop;
        syncingScroll = false;
      });
      labelsEl.addEventListener("scroll", () => {
        if (syncingScroll) return;
        syncingScroll = true;
        scrollEl.scrollTop = labelsEl.scrollTop;
        syncingScroll = false;
      });
    }
    if (scrollEl) {
      scrollEl.addEventListener(
        "wheel",
        (e) => {
          if (e.ctrlKey || e.altKey) {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
            setTimelineZoom(state.zoom * factor, e.clientX);
            return;
          }
          if (e.shiftKey && !e.target.closest("#nle-ruler") && scrollEl.scrollWidth > scrollEl.clientWidth) {
            e.preventDefault();
            const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
            scrollEl.scrollLeft += delta;
          }
        },
        { passive: false }
      );
    }

    const ruler = $("nle-ruler");
    const hoverTimeEl = $("nle-hover-time");
    ruler.addEventListener("mousemove", (e) => {
      if (!hoverTimeEl) return;
      const t = timeFromClientX(e.clientX);
      const pct = clamp((t / getTimelineDuration()) * 100, 0, 100);
      hoverTimeEl.textContent = formatTimecode(t);
      hoverTimeEl.style.left = `${pct.toFixed(3)}%`;
      hoverTimeEl.classList.remove("hidden");
    });
    ruler.addEventListener("mouseleave", () => {
      if (hoverTimeEl) hoverTimeEl.classList.add("hidden");
    });
    ruler.addEventListener(
      "wheel",
      (e) => {
        if (e.ctrlKey || e.altKey) return;
        e.preventDefault();
        e.stopPropagation();
        const dir = e.deltaY > 0 ? 1 : -1;
        const frames = e.shiftKey ? 3 : 1;
        seekSequenceTo(state.playheadSec + dir * (frames / 30));
      },
      { passive: false }
    );
    ruler.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      state.dragState = { kind: "scrub" };
      const rawT = timeFromClientX(e.clientX);
      if (state.snap && !e.altKey) {
        const { time, snappedTo } = snapTime(rawT, getSnapPoints({ playhead: true }));
        seekSequenceTo(time);
        if (snappedTo !== null) showSnapLine(snappedTo);
        else hideSnapLine();
      } else {
        seekSequenceTo(rawT);
        hideSnapLine();
      }
    });

    const tracksInner = $("nle-tracks-inner");
    if (tracksInner) {
      tracksInner.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        const rect = tracksInner.getBoundingClientRect();
        const ratio = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const clickSec = round2(ratio * Math.max(1.0, totalDuration()));
        const items = buildNleContextMenuItems(e, clickSec);
        if (items.length > 0) openContextMenu(e.clientX, e.clientY, items);
      });
    }

    document.addEventListener("pointerdown", (e) => {
      if (!e.target.closest("#nle-context-menu")) {
        closeContextMenu();
      }
    });
    window.addEventListener("blur", closeContextMenu);

    $("nle-v2-track").addEventListener("mousedown", () => { state.lastClickedTrack = "v2"; });
    $("nle-v1-track").addEventListener("mousedown", () => { state.lastClickedTrack = "v1"; });
    $("nle-a1-track").addEventListener("mousedown", () => { state.lastClickedTrack = "a1"; });
    $("nle-a2-track")?.addEventListener("mousedown", () => { state.lastClickedTrack = "a2"; });
    $("nle-a3-track")?.addEventListener("mousedown", () => { state.lastClickedTrack = "a3"; });
    $("nle-fx-track").addEventListener("mousedown", () => { state.lastClickedTrack = "fx"; });
    $("nle-gfx-track")?.addEventListener("mousedown", () => { state.lastClickedTrack = "gfx"; });

    document.querySelectorAll(".track-mute-btn[data-track-mute]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const track = btn.dataset.trackMute;
        if (!ALL_TRACKS.includes(track)) return;
        pushHistory();
        state.mutedTracks[track] = !state.mutedTracks[track];
        if (track === "fx") {
          applyLiveFxState(!state.mutedTracks.fx);
        }
        renderAll();
        syncAllTracksToPlayhead(state.isPlaying, false);
      });
    });

    document.addEventListener("mousemove", (e) => {
      const d = state.dragState;
      if (!d) return;
      if (d.kind === "scrub") {
        const rawT = timeFromClientX(e.clientX);
        if (state.snap && !e.altKey) {
          const { time, snappedTo } = snapTime(rawT, getSnapPoints({ playhead: true }));
          seekSequenceTo(time);
          if (snappedTo !== null) showSnapLine(snappedTo);
          else hideSnapLine();
        } else {
          seekSequenceTo(rawT);
          hideSnapLine();
        }
        return;
      }
      const dx = e.clientX - d.startX;
      const dy = d.startY !== undefined ? e.clientY - d.startY : 0;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      if (!d.historyPushed) {
        pushHistory();
        d.historyPushed = true;
      }
      const dt = dx / d.pxPerSec;
      const canSnap = state.snap && !e.altKey;

      if (d.kind === "clip-slide") {
        const hoveredTrack = findTrackLaneAtClientY(e.clientY);
        const targetTrack = hoveredTrack || d.trackType;
        d.targetTrack = targetTrack;
        clearTrackDragOver();

        const pts = canSnap ? getSnapPoints({ trackType: d.trackType, id: d.clip.id }) : null;
        if (targetTrack !== d.trackType) {
          const targetEl = $(`nle-${targetTrack}-track`);
          if (targetEl) targetEl.classList.add("drag-over");
          const eff = d.trackType === "v1" ? v1EffDur(d.clip) : (d.trackType === "v2" ? v2EffDur(d.clip) : a1EffDur(d.clip));
          let t = Math.max(0, d.origStart + dt);
          if (canSnap) {
            const res = snapRange(t, eff, pts);
            t = Math.max(0, res.start);
            if (res.snappedTo !== null && (Math.abs(t - res.snappedTo) < 0.005 || Math.abs(t + eff - res.snappedTo) < 0.005)) {
              showSnapLine(res.snappedTo);
            } else {
              hideSnapLine();
            }
          } else {
            hideSnapLine();
          }
          d.pendingTargetStart = round2(t);
          showDragTooltip(e.clientX, e.clientY, `Move to ${targetTrack.toUpperCase()} @ ${d.pendingTargetStart.toFixed(2)}s`);
          return;
        }

        if (d.trackType === "v1") {
          const idx = state.v1.findIndex((x) => x.id === d.clip.id);
          const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
          const eff = v1EffDur(d.clip);
          const maxStart = idx >= 0 && idx < state.v1.length - 1
            ? Math.max(prevEnd, v1ClipStart(state.v1[idx + 1]) - eff)
            : Infinity;
          let newStart = clamp(d.origStart + dt, prevEnd, maxStart);
          if (canSnap) {
            const res = snapRange(newStart, eff, pts);
            newStart = clamp(res.start, prevEnd, maxStart);
            if (res.snappedTo !== null && (Math.abs(newStart - res.snappedTo) < 0.005 || Math.abs(newStart + eff - res.snappedTo) < 0.005)) {
              showSnapLine(res.snappedTo);
            } else {
              hideSnapLine();
            }
          } else {
            hideSnapLine();
          }
          d.clip.timeline_start = round2(newStart);
        } else {
          const eff = d.trackType === "v2" ? v2EffDur(d.clip) : a1EffDur(d.clip);
          let newStart = Math.max(0, d.origStart + dt);
          if (canSnap) {
            const res = snapRange(newStart, eff, pts);
            newStart = Math.max(0, res.start);
            if (res.snappedTo !== null && (Math.abs(newStart - res.snappedTo) < 0.005 || Math.abs(newStart + eff - res.snappedTo) < 0.005)) {
              showSnapLine(res.snappedTo);
            } else {
              hideSnapLine();
            }
          } else {
            hideSnapLine();
          }
          d.clip.timeline_start = round2(newStart);
        }
        const slideStart = d.clip.timeline_start || 0;
        const slideEff = d.trackType === "v1" ? v1EffDur(d.clip) : (d.trackType === "v2" ? v2EffDur(d.clip) : a1EffDur(d.clip));
        showDragTooltip(e.clientX, e.clientY, `${slideStart.toFixed(2)}s \u2013 ${(slideStart + slideEff).toFixed(2)}s (${slideEff.toFixed(2)}s)`);
        renderTimeline();
        renderInspector();
        return;
      }

      if (d.kind === "clip-trim") {
        const c = d.clip;
        const speed = Math.max(0.25, c.speed || 1);
        const mult = d.trackType === "v1" ? Math.max(1, c.repeat || 1) * (c.pingpong ? 2 : 1) : 1;
        const maxDur = Math.max(MIN_CLIP_LEN, c.maxDur || c.out_sec);
        const pts = canSnap ? getSnapPoints({ trackType: d.trackType, id: c.id }) : null;
        if (d.side === "left") {
          let effectiveDt = dt;
          let snappedTo = null;
          if (canSnap) {
            const res = snapTime(d.origStart + dt, pts);
            if (res.snappedTo !== null) {
              effectiveDt = res.time - d.origStart;
              snappedTo = res.snappedTo;
            }
          }
          const dSrc = (effectiveDt * speed) / mult;
          let newIn = round2(clamp(d.origIn + dSrc, 0, d.origOut - MIN_CLIP_LEN));
          if (d.trackType === "v1") {
            const idx = state.v1.findIndex((x) => x.id === c.id);
            const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
            const maxExtendLeft = Math.max(0, d.origStart - prevEnd);
            const minInForStart = d.origIn - (maxExtendLeft * speed) / mult;
            newIn = round2(clamp(newIn, Math.max(0, minInForStart), d.origOut - MIN_CLIP_LEN));
            const actualDt = ((newIn - d.origIn) * mult) / speed;
            c.timeline_start = round2(Math.max(prevEnd, d.origStart + actualDt));
          } else if (d.trackType === "v2" || isAudioTrack(d.trackType)) {
            const minInForStart = d.origIn - d.origStart * speed;
            newIn = round2(clamp(newIn, Math.max(0, minInForStart), d.origOut - MIN_CLIP_LEN));
            const actualDt = (newIn - d.origIn) / speed;
            c.timeline_start = round2(Math.max(0, d.origStart + actualDt));
          }
          c.in_sec = newIn;
          if (snappedTo !== null && Math.abs((c.timeline_start || 0) - snappedTo) < 0.02) {
            showSnapLine(snappedTo);
          } else {
            hideSnapLine();
          }
        } else {
          const clipStart = d.trackType === "v1" ? v1ClipStart(c) : (c.timeline_start || 0);
          const origEff = ((d.origOut - d.origIn) * mult) / speed;
          let effectiveDt = dt;
          let snappedTo = null;
          if (canSnap) {
            const res = snapTime(clipStart + origEff + dt, pts);
            if (res.snappedTo !== null) {
              effectiveDt = res.time - (clipStart + origEff);
              snappedTo = res.snappedTo;
            }
          }
          const dSrc = (effectiveDt * speed) / mult;
          if (d.trackType === "v1") {
            const idx = state.v1.findIndex((x) => x.id === c.id);
            const nextStart = idx >= 0 && idx < state.v1.length - 1 ? v1ClipStart(state.v1[idx + 1]) : Infinity;
            const maxSegFromNext = Number.isFinite(nextStart)
              ? ((nextStart - v1ClipStart(c)) * speed) / mult
              : Infinity;
            const maxOut = Number.isFinite(maxSegFromNext)
              ? Math.min(maxDur, c.in_sec + maxSegFromNext)
              : maxDur;
            c.out_sec = round2(clamp(d.origOut + dSrc, c.in_sec + MIN_CLIP_LEN, Math.max(c.in_sec + MIN_CLIP_LEN, maxOut)));
          } else {
            c.out_sec = round2(clamp(d.origOut + dSrc, d.origIn + MIN_CLIP_LEN, maxDur));
          }
          const newEnd = clipStart + (((c.out_sec - c.in_sec) * mult) / speed);
          if (snappedTo !== null && Math.abs(newEnd - snappedTo) < 0.02) {
            showSnapLine(snappedTo);
          } else {
            hideSnapLine();
          }
        }
        const trimStart = d.trackType === "v1" ? v1ClipStart(c) : (c.timeline_start || 0);
        const trimEff = d.trackType === "v1" ? v1EffDur(c) : (d.trackType === "v2" ? v2EffDur(c) : a1EffDur(c));
        showDragTooltip(e.clientX, e.clientY, `${trimStart.toFixed(2)}s \u2013 ${(trimStart + trimEff).toFixed(2)}s (${trimEff.toFixed(2)}s)`);
        renderTimeline();
        renderInspector();
        return;
      }

      if (d.kind === "fx") {
        const dur = getTimelineDuration();
        const others = state.segments.filter((s) => s.id !== d.seg.id).sort((a, b) => a.start - b.start);
        const prev = others.filter((s) => s.end <= d.origStart + 0.001).pop();
        const next = others.find((s) => s.start >= d.origEnd - 0.001);
        const minBound = prev ? prev.end : 0;
        const maxBound = next ? next.start : dur;
        const pts = canSnap ? getSnapPoints({ trackType: "fx", id: d.seg.id }) : null;
        let snappedTo = null;

        if (d.mode === "move") {
          const len = d.origEnd - d.origStart;
          let ns = clamp(d.origStart + dt, minBound, maxBound - len);
          if (canSnap) {
            const res = snapRange(ns, len, pts);
            ns = clamp(res.start, minBound, maxBound - len);
            if (res.snappedTo !== null && (Math.abs(ns - res.snappedTo) < 0.005 || Math.abs(ns + len - res.snappedTo) < 0.005)) {
              snappedTo = res.snappedTo;
            }
          }
          d.seg.start = round2(ns);
          d.seg.end = round2(ns + len);
        } else if (d.mode === "resize-l") {
          let ns = clamp(d.origStart + dt, minBound, d.seg.end - MIN_SEG_LEN);
          if (canSnap) {
            const res = snapTime(ns, pts);
            ns = clamp(res.time, minBound, d.seg.end - MIN_SEG_LEN);
            if (res.snappedTo !== null && Math.abs(ns - res.snappedTo) < 0.005) {
              snappedTo = res.snappedTo;
            }
          }
          d.seg.start = round2(ns);
        } else if (d.mode === "resize-r") {
          let ne = clamp(d.origEnd + dt, d.seg.start + MIN_SEG_LEN, maxBound);
          if (canSnap) {
            const res = snapTime(ne, pts);
            ne = clamp(res.time, d.seg.start + MIN_SEG_LEN, maxBound);
            if (res.snappedTo !== null && Math.abs(ne - res.snappedTo) < 0.005) {
              snappedTo = res.snappedTo;
            }
          }
          d.seg.end = round2(ne);
        }
        if (snappedTo !== null) showSnapLine(snappedTo);
        else hideSnapLine();
        const fxLen = Math.max(0, d.seg.end - d.seg.start);
        showDragTooltip(e.clientX, e.clientY, `${d.seg.start.toFixed(2)}s \u2013 ${d.seg.end.toFixed(2)}s (${fxLen.toFixed(2)}s)`);
        renderFxTrack();
        renderFxInspector();
        updatePlayheadUI();
      }
    });

    const finishDrag = (commitCrossTrack) => {
      const d = state.dragState;
      clearTrackDragOver();
      if (commitCrossTrack && d && d.kind === "clip-slide" && d.targetTrack && d.targetTrack !== d.trackType) {
        state.dragState = null;
        hideSnapLine();
        hideDragTooltip();
        moveClipToTrack(d.trackType, d.targetTrack, d.clip, d.pendingTargetStart);
        return;
      }
      state.dragState = null;
      hideSnapLine();
      hideDragTooltip();
    };
    document.addEventListener("mouseup", () => finishDrag(true));
    document.addEventListener("pointerup", () => finishDrag(true));
    window.addEventListener("blur", () => {
      finishDrag(false);
      state.draggingMedia = null;
      clearDropGhosts();
    });
    document.addEventListener("dragend", () => {
      state.draggingMedia = null;
      clearDropGhosts();
      hideSnapLine();
      hideDragTooltip();
    });

    bindTrackDrop($("nle-v1-track"), "v1");
    bindTrackDrop($("nle-v2-track"), "v2");
    for (const track of AUDIO_TRACKS) {
      const el = $(`nle-${track}-track`);
      if (el) bindTrackDrop(el, track);
    }
  }

  function bindTrackDrop(trackEl, trackType) {
    trackEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      trackEl.classList.add("drag-over");
      clearDropGhosts(trackEl);
      const dropSec = computeSnappedDropSec(e);
      if (state.draggingMedia) {
        const dur = getTimelineDuration();
        const clipDur = Math.max(MIN_CLIP_LEN, state.draggingMedia.duration || 3.0);
        let ghost = trackEl.querySelector(".nle-drop-ghost");
        if (!ghost) {
          ghost = document.createElement("div");
          ghost.className = "nle-drop-ghost";
          trackEl.appendChild(ghost);
        }
        ghost.style.left = `${((dropSec / dur) * 100).toFixed(3)}%`;
        ghost.style.width = `${Math.max(1.2, (clipDur / dur) * 100).toFixed(3)}%`;
        ghost.textContent = `${state.draggingMedia.name} \u00B7 ${dropSec.toFixed(2)}s`;
        showDragTooltip(e.clientX, e.clientY, `+ ${state.draggingMedia.name} @ ${dropSec.toFixed(2)}s`);
      }
    });
    trackEl.addEventListener("dragleave", (e) => {
      if (e.relatedTarget && trackEl.contains(e.relatedTarget)) return;
      trackEl.classList.remove("drag-over");
      const ghost = trackEl.querySelector(".nle-drop-ghost");
      if (ghost) ghost.remove();
      hideSnapLine();
      hideDragTooltip();
    });
    trackEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      trackEl.classList.remove("drag-over");
      clearDropGhosts();
      const dropTime = computeSnappedDropSec(e);
      hideSnapLine();
      hideDragTooltip();
      const mediaPath = (e.dataTransfer && e.dataTransfer.getData("application/x-corru-media"))
        || (state.draggingMedia && state.draggingMedia.path);
      state.draggingMedia = null;
      if (mediaPath) {
        if (trackType === "v1") addV1Clip(mediaPath);
        else if (trackType === "v2") addV2Clip(mediaPath, dropTime);
        else if (isAudioTrack(trackType)) addAudioClip(trackType, mediaPath, dropTime);
        return;
      }
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) {
        await handleUpload(file, trackType, dropTime);
      }
    });
  }

  // --- Context-Sensitive Inspector ---

  function renderV1Inspector(clip) {
    const idx = state.v1.findIndex((c) => c.id === clip.id) + 1;
    $("v1-inspector-label").textContent = `V1 #${idx} \u00B7 ${clip.name}`;
    $("v1-in-input").value = String(clip.in_sec);
    $("v1-out-input").value = String(clip.out_sec);
    $("v1-speed-input").value = String(clip.speed);
    $("v1-repeat-input").value = String(clip.repeat);
    $("v1-volume-input").value = String(clip.volume);
    $("v1-reverse-input").checked = Boolean(clip.reverse);
    $("v1-pingpong-input").checked = Boolean(clip.pingpong);
    $("v1-fliph-input").checked = Boolean(clip.flip_h);
    $("v1-flipv-input").checked = Boolean(clip.flip_v);
    $("v1-mute-input").checked = Boolean(clip.mute);
  }

  function getV2LocalTime(clip) {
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

  function upsertV2KeyframeAtPlayhead(clip, patch = {}) {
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

  function updateV2KeyframeControlsState(clip) {
    const kfs = clip && Array.isArray(clip.keyframes) ? clip.keyframes : [];
    const localT = clip ? getV2LocalTime(clip) : 0;
    if ($("v2-kf-count")) $("v2-kf-count").textContent = `${kfs.length} kf`;
    const hasPrev = kfs.some((k) => k.t < localT - 0.05);
    const hasNext = kfs.some((k) => k.t > localT + 0.05);
    const hasAt = kfs.some((k) => Math.abs(k.t - localT) <= 0.05);
    if ($("v2-kf-prev-btn")) $("v2-kf-prev-btn").disabled = !clip || !hasPrev;
    if ($("v2-kf-next-btn")) $("v2-kf-next-btn").disabled = !clip || !hasNext;
    if ($("v2-kf-del-btn")) $("v2-kf-del-btn").disabled = !clip || !hasAt;
    if ($("v2-kf-add-btn")) $("v2-kf-add-btn").disabled = !clip;
    const easeSel = $("v2-kf-ease");
    if (easeSel) {
      const targetKf = clip ? findNearestV2Keyframe(clip, localT) : null;
      easeSel.value = targetKf ? normalizeEase(targetKf.ease) : normalizeEase(state.defaultV2Ease);
    }
  }

  function syncV2InspectorToPlayhead() {
    const track = $("nle-v2-track");
    if (track) {
      track.querySelectorAll(".v2-kf-diamond").forEach((el) => {
        const v2Id = Number(el.dataset.v2Id);
        const kfT = Number(el.dataset.v2KfT);
        const clip = state.v2.find((c) => c.id === v2Id);
        const absT = clip ? (Number(clip.timeline_start) || 0) + kfT : NaN;
        el.classList.toggle("active", Number.isFinite(absT) && Math.abs(absT - state.playheadSec) <= 0.05);
      });
    }
    if (state.selection.type !== "v2" || state.selection.id === null) return;
    const clip = state.v2.find((c) => c.id === state.selection.id);
    if (!clip) return;
    const localT = getV2LocalTime(clip);
    if (Array.isArray(clip.keyframes) && clip.keyframes.length >= 1) {
      const tr = interpolateV2Transform(clip, localT);
      if ($("v2-x-input")) $("v2-x-input").value = String(round2(tr.x));
      if ($("v2-y-input")) $("v2-y-input").value = String(round2(tr.y));
      if ($("v2-opacity-input")) $("v2-opacity-input").value = String(round2(tr.opacity));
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
    upsertV2KeyframeAtPlayhead(clip, {
      x: cur.x,
      y: cur.y,
      opacity: cur.opacity,
      ease: state.defaultV2Ease,
    });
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
    if (target) seekSequenceTo(round2((Number(clip.timeline_start) || 0) + target.t));
  }

  function renderV2Inspector(clip) {
    const idx = state.v2.findIndex((c) => c.id === clip.id) + 1;
    $("v2-inspector-label").textContent = `V2 #${idx} \u00B7 ${clip.name}`;
    $("v2-start-input").value = String(clip.timeline_start);
    $("v2-in-input").value = String(clip.in_sec);
    $("v2-out-input").value = String(clip.out_sec);
    $("v2-blend-select").value = clip.blend;
    $("v2-opacity-input").value = String(clip.opacity);
    $("v2-scale-input").value = String(clip.scale);
    $("v2-x-input").value = String(clip.x);
    $("v2-y-input").value = String(clip.y);
    $("v2-speed-input").value = String(clip.speed);
    $("v2-volume-input").value = String(clip.volume);
    $("v2-reverse-input").checked = Boolean(clip.reverse);
    $("v2-fliph-input").checked = Boolean(clip.flip_h);
    $("v2-flipv-input").checked = Boolean(clip.flip_v);
    $("v2-mute-input").checked = Boolean(clip.mute);
    syncV2InspectorToPlayhead();
  }

  function renderAudioInspector(track, clip) {
    const idx = getAudioTrackArray(track).findIndex((c) => c.id === clip.id) + 1;
    const lblEl = $("a1-inspector-label");
    lblEl.textContent = `${track.toUpperCase()} #${idx} \u00B7 ${clip.name}`;
    lblEl.className = `nle-inspector-id nle-${track}-id`;
    $("a1-start-input").value = String(clip.timeline_start);
    $("a1-in-input").value = String(clip.in_sec);
    $("a1-out-input").value = String(clip.out_sec);
    $("a1-speed-input").value = String(clip.speed);
    $("a1-volume-input").value = String(clip.volume);
    $("a1-reverse-input").checked = Boolean(clip.reverse);
    if ($("a1-mute-input")) $("a1-mute-input").checked = Boolean(clip.mute);
  }

  function renderSeamInspector(clip) {
    const idx = state.v1.findIndex((c) => c.id === clip.id) + 1;
    $("seam-inspector-label").textContent = `Cut #${idx} \u2192 #${idx + 1}`;
    $("seam-mosh-toggle").checked = Boolean(clip.mosh_after);
    $("seam-bloom-slider").value = String(clip.bloom);
    $("seam-bloom-val").textContent = Number(clip.bloom).toFixed(2);
    updateRangePct($("seam-bloom-slider"));
  }

  function renderFxInspector() {
    const seg = getSelectedFxSegment();
    const dockBar = $("fx-dock-bar");
    if (!seg) {
      if (dockBar) dockBar.classList.add("hidden");
      return;
    }
    const idx = state.segments.slice().sort((a, b) => a.start - b.start).findIndex((s) => s.id === seg.id) + 1;
    const label = `FX Seg #${idx}`;
    $("fx-inspector-label").textContent = label;
    $("fx-seg-start").value = String(seg.start);
    $("fx-seg-end").value = String(seg.end);
    if ($("fx-fade-in-input")) $("fx-fade-in-input").value = String(seg.fade_in || 0);
    if ($("fx-fade-out-input")) $("fx-fade-out-input").value = String(seg.fade_out || 0);
    $("fx-seg-clean").checked = seg.mode === "none";
    if (dockBar) {
      dockBar.classList.remove("hidden");
      $("fx-dock-label").textContent = label;
      $("fx-dock-start").value = String(seg.start);
      $("fx-dock-end").value = String(seg.end);
      if ($("fx-dock-fade-in")) $("fx-dock-fade-in").value = String(seg.fade_in || 0);
      if ($("fx-dock-fade-out")) $("fx-dock-fade-out").value = String(seg.fade_out || 0);
      $("fx-dock-clean").checked = seg.mode === "none";
    }
  }

  function renderInspector() {
    $("inspector-empty").classList.add("hidden");
    $("v1-inspector").classList.add("hidden");
    $("v2-inspector").classList.add("hidden");
    $("a1-inspector").classList.add("hidden");
    $("seam-inspector").classList.add("hidden");
    $("fx-inspector").classList.add("hidden");
    if ($("fx-dock-bar")) $("fx-dock-bar").classList.add("hidden");

    const { type, id } = state.selection;
    if (type === "v1") {
      const c = state.v1.find((x) => x.id === id);
      if (c) {
        $("v1-inspector").classList.remove("hidden");
        renderV1Inspector(c);
        return;
      }
    } else if (type === "v2") {
      const c = state.v2.find((x) => x.id === id);
      if (c) {
        $("v2-inspector").classList.remove("hidden");
        renderV2Inspector(c);
        return;
      }
    } else if (isAudioTrack(type)) {
      const c = getAudioTrackArray(type).find((x) => x.id === id);
      if (c) {
        $("a1-inspector").classList.remove("hidden");
        renderAudioInspector(type, c);
        return;
      }
    } else if (type === "seam") {
      const c = state.v1.find((x) => x.id === id);
      if (c) {
        $("seam-inspector").classList.remove("hidden");
        renderSeamInspector(c);
        return;
      }
    } else if (type === "fx") {
      const s = getSelectedFxSegment();
      if (s) {
        $("fx-inspector").classList.remove("hidden");
        renderFxInspector();
        return;
      }
    }
    $("inspector-empty").classList.remove("hidden");
  }

  function bindInspectorEvents() {
    // V1
    const getV1 = () => (state.selection.type === "v1" ? state.v1.find((c) => c.id === state.selection.id) : null);
    $("v1-in-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.in_sec = round2(clamp(Number($("v1-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("v1-out-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.out_sec = round2(clamp(Number($("v1-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("v1-speed-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.speed = round2(clamp(Number($("v1-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("v1-repeat-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.repeat = clamp(Math.round(Number($("v1-repeat-input").value) || 1), 1, 12);
      renderAll();
    });
    $("v1-volume-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.volume = round2(clamp(Number($("v1-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("v1-reverse-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.reverse = $("v1-reverse-input").checked;
      renderAll();
    });
    $("v1-pingpong-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.pingpong = $("v1-pingpong-input").checked;
      renderAll();
    });
    $("v1-fliph-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.flip_h = $("v1-fliph-input").checked;
      renderAll();
    });
    $("v1-flipv-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.flip_v = $("v1-flipv-input").checked;
      renderAll();
    });
    $("v1-mute-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.mute = $("v1-mute-input").checked;
      renderAll();
    });
    $("v1-snap-left-btn").addEventListener("click", () => {
      const idx = state.v1.findIndex((c) => c.id === state.selection.id);
      if (idx < 0) return;
      pushHistory();
      const prevEnd = idx > 0 ? v1ClipEnd(state.v1[idx - 1]) : 0;
      state.v1[idx].timeline_start = round2(prevEnd);
      renderAll();
    });
    $("v1-close-gaps-btn").addEventListener("click", () => {
      if (state.v1.length === 0) return;
      pushHistory();
      sortV1();
      let cursor = 0;
      for (const c of state.v1) {
        c.timeline_start = round2(cursor);
        cursor += v1EffDur(c);
      }
      renderAll();
    });
    $("v1-move-left-btn").addEventListener("click", () => {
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
        renderAll();
      }
    });
    $("v1-move-right-btn").addEventListener("click", () => {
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
        renderAll();
      }
    });
    $("v1-dup-btn").addEventListener("click", duplicateSelected);
    $("v1-ytp-btn").addEventListener("click", () => autoYtpChop(state.selection.id));
    $("v1-delete-btn").addEventListener("click", () => deleteSelected(false));

    // V1 Quick-Actions
    $("v1-qa-rev").addEventListener("click", toggleReverseSelected);
    $("v1-qa-half").addEventListener("click", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.speed = 0.5;
      renderAll();
    });
    $("v1-qa-double").addEventListener("click", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.speed = 2.0;
      renderAll();
    });
    $("v1-qa-stutter").addEventListener("click", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.repeat = 3;
      renderAll();
    });
    $("v1-qa-earrape").addEventListener("click", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.volume = 3.0;
      c.mute = false;
      renderAll();
    });
    $("v1-qa-fliph").addEventListener("click", () => {
      const c = getV1();
      if (!c) return;
      pushHistory();
      c.flip_h = !c.flip_h;
      renderAll();
    });
    $("v1-qa-chop").addEventListener("click", () => autoYtpChop(state.selection.id));

    // V2
    const getV2 = () => (state.selection.type === "v2" ? state.v2.find((c) => c.id === state.selection.id) : null);
    $("v2-start-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.timeline_start = round2(Math.max(0, Number($("v2-start-input").value) || 0));
      renderAll();
    });
    $("v2-in-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.in_sec = round2(clamp(Number($("v2-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("v2-out-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.out_sec = round2(clamp(Number($("v2-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("v2-blend-select").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.blend = $("v2-blend-select").value;
      renderAll();
    });
    $("v2-opacity-input").addEventListener("input", () => {
      const c = getV2();
      if (!c) return;
      const val = round2(clamp(Number($("v2-opacity-input").value) || 0, 0, 1));
      c.opacity = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { opacity: val });
        renderV2Track();
        updateV2KeyframeControlsState(c);
      }
      renderPreviewFrame();
    });
    $("v2-opacity-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      const val = round2(clamp(Number($("v2-opacity-input").value) || 0, 0, 1));
      c.opacity = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { opacity: val });
      }
      renderAll();
    });
    $("v2-scale-input").addEventListener("input", () => {
      const c = getV2();
      if (!c) return;
      c.scale = snapScale(Number($("v2-scale-input").value) || 1);
      renderPreviewFrame();
    });
    $("v2-scale-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.scale = snapScale(Number($("v2-scale-input").value) || 1);
      renderAll();
    });
    $("v2-x-input").addEventListener("input", () => {
      const c = getV2();
      if (!c) return;
      const val = snapCoord(Number($("v2-x-input").value) ?? 0.5);
      c.x = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { x: val });
        renderV2Track();
        updateV2KeyframeControlsState(c);
      }
      renderPreviewFrame();
    });
    $("v2-x-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      const val = snapCoord(Number($("v2-x-input").value) ?? 0.5);
      c.x = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { x: val });
      }
      renderAll();
    });
    $("v2-y-input").addEventListener("input", () => {
      const c = getV2();
      if (!c) return;
      const val = snapCoord(Number($("v2-y-input").value) ?? 0.5);
      c.y = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { y: val });
        renderV2Track();
        updateV2KeyframeControlsState(c);
      }
      renderPreviewFrame();
    });
    $("v2-y-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      const val = snapCoord(Number($("v2-y-input").value) ?? 0.5);
      c.y = val;
      if (Array.isArray(c.keyframes) && c.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(c, { y: val });
      }
      renderAll();
    });
    $("v2-snap-bar").querySelectorAll("button[data-snap]").forEach((btn) => {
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
        renderAll();
      });
    });
    $("v2-kf-prev-btn")?.addEventListener("click", () => jumpToV2Keyframe(-1));
    $("v2-kf-add-btn")?.addEventListener("click", addOrUpdateV2Keyframe);
    $("v2-kf-next-btn")?.addEventListener("click", () => jumpToV2Keyframe(1));
    $("v2-kf-del-btn")?.addEventListener("click", deleteV2KeyframeAtPlayhead);
    $("v2-kf-ease")?.addEventListener("change", () => {
      const ease = normalizeEase($("v2-kf-ease").value);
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
    $("v2-speed-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.speed = round2(clamp(Number($("v2-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("v2-volume-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.volume = round2(clamp(Number($("v2-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("v2-reverse-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.reverse = $("v2-reverse-input").checked;
      renderAll();
    });
    $("v2-fliph-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.flip_h = $("v2-fliph-input").checked;
      renderAll();
    });
    $("v2-flipv-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.flip_v = $("v2-flipv-input").checked;
      renderAll();
    });
    $("v2-mute-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.mute = $("v2-mute-input").checked;
      renderAll();
    });
    $("v2-dup-btn").addEventListener("click", duplicateSelected);
    $("v2-delete-btn").addEventListener("click", deleteSelected);

    // V2 Quick-Actions
    $("v2-qa-rev").addEventListener("click", toggleReverseSelected);
    $("v2-qa-half").addEventListener("click", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.speed = 0.5;
      renderAll();
    });
    $("v2-qa-double").addEventListener("click", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.speed = 2.0;
      renderAll();
    });
    $("v2-qa-earrape").addEventListener("click", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.volume = 3.0;
      c.mute = false;
      renderAll();
    });
    $("v2-qa-fliph").addEventListener("click", () => {
      const c = getV2();
      if (!c) return;
      pushHistory();
      c.flip_h = !c.flip_h;
      renderAll();
    });

    // A1-A3 Audio Inspector
    const getA1 = () => (isAudioTrack(state.selection.type)
      ? getAudioTrackArray(state.selection.type).find((c) => c.id === state.selection.id)
      : null);
    $("a1-start-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.timeline_start = round2(Math.max(0, Number($("a1-start-input").value) || 0));
      renderAll();
    });
    $("a1-in-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.in_sec = round2(clamp(Number($("a1-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("a1-out-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.out_sec = round2(clamp(Number($("a1-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("a1-speed-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.speed = round2(clamp(Number($("a1-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("a1-volume-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.volume = round2(clamp(Number($("a1-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("a1-reverse-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.reverse = $("a1-reverse-input").checked;
      renderAll();
    });
    if ($("a1-mute-input")) {
      $("a1-mute-input").addEventListener("change", () => {
        const c = getA1();
        if (!c) return;
        pushHistory();
        c.mute = $("a1-mute-input").checked;
        renderAll();
      });
    }
    $("a1-dup-btn").addEventListener("click", duplicateSelected);
    $("a1-delete-btn").addEventListener("click", deleteSelected);

    // A1 Quick-Actions
    $("a1-qa-rev").addEventListener("click", toggleReverseSelected);
    $("a1-qa-half").addEventListener("click", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.speed = 0.5;
      renderAll();
    });
    $("a1-qa-double").addEventListener("click", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.speed = 2.0;
      renderAll();
    });
    $("a1-qa-earrape").addEventListener("click", () => {
      const c = getA1();
      if (!c) return;
      pushHistory();
      c.volume = 3.0;
      renderAll();
    });

    // Seam
    $("seam-mosh-toggle").addEventListener("change", () => {
      if (state.selection.type !== "seam") return;
      const c = state.v1.find((x) => x.id === state.selection.id);
      if (!c) return;
      pushHistory();
      c.mosh_after = $("seam-mosh-toggle").checked;
      renderTimeline();
    });
    $("seam-bloom-slider").addEventListener("pointerdown", () => {
      sliderDragPushed = false;
    });
    $("seam-bloom-slider").addEventListener("input", () => {
      if (state.selection.type !== "seam") return;
      const c = state.v1.find((x) => x.id === state.selection.id);
      if (!c) return;
      if (!sliderDragPushed) {
        pushHistory();
        sliderDragPushed = true;
      }
      c.bloom = Number($("seam-bloom-slider").value);
      $("seam-bloom-val").textContent = c.bloom.toFixed(2);
      updateRangePct($("seam-bloom-slider"));
      scheduleAutosave();
    });

    // FX Segment
    const setFxStart = (val) => {
      const s = getSelectedFxSegment();
      if (!s) return;
      pushHistory();
      s.start = round2(clamp(Number(val) || 0, 0, s.end - MIN_SEG_LEN));
      clampSegmentKeyframes(s);
      renderAll();
    };
    const setFxEnd = (val) => {
      const s = getSelectedFxSegment();
      if (!s) return;
      pushHistory();
      s.end = round2(clamp(Number(val) || getTimelineDuration(), s.start + MIN_SEG_LEN, getTimelineDuration()));
      clampSegmentKeyframes(s);
      renderAll();
    };
    const setFxClean = (checked) => {
      const s = getSelectedFxSegment();
      if (!s) return;
      pushHistory();
      s.mode = checked ? "none" : "custom";
      renderAll();
    };
    const setFxFade = (which, val) => {
      const s = getSelectedFxSegment();
      if (!s) return;
      pushHistory();
      const maxFade = Math.max(0, s.end - s.start);
      s[which] = round2(clamp(Number(val) || 0, 0, maxFade));
      renderAll();
    };

    $("fx-seg-start").addEventListener("change", () => setFxStart($("fx-seg-start").value));
    $("fx-seg-end").addEventListener("change", () => setFxEnd($("fx-seg-end").value));
    $("fx-fade-in-input")?.addEventListener("change", () => setFxFade("fade_in", $("fx-fade-in-input").value));
    $("fx-fade-out-input")?.addEventListener("change", () => setFxFade("fade_out", $("fx-fade-out-input").value));
    $("fx-seg-clean").addEventListener("change", () => setFxClean($("fx-seg-clean").checked));
    $("fx-delete-btn").addEventListener("click", deleteSelected);
    $("fx-edit-hooks-btn").addEventListener("click", () => switchDockTab("hooks"));

    $("fx-dock-start").addEventListener("change", () => setFxStart($("fx-dock-start").value));
    $("fx-dock-end").addEventListener("change", () => setFxEnd($("fx-dock-end").value));
    $("fx-dock-fade-in")?.addEventListener("change", () => setFxFade("fade_in", $("fx-dock-fade-in").value));
    $("fx-dock-fade-out")?.addEventListener("change", () => setFxFade("fade_out", $("fx-dock-fade-out").value));
    $("fx-dock-clean").addEventListener("change", () => setFxClean($("fx-dock-clean").checked));
    $("fx-dock-delete-btn").addEventListener("click", deleteSelected);

    $("global-kf-prev-btn")?.addEventListener("click", () => jumpToGlobalKeyframe(-1));
    $("global-kf-add-btn")?.addEventListener("click", addOrUpdateGlobalKeyframe);
    $("global-kf-next-btn")?.addEventListener("click", () => jumpToGlobalKeyframe(1));
    $("global-kf-del-btn")?.addEventListener("click", deleteGlobalKeyframeAtPlayhead);
    $("global-kf-ease")?.addEventListener("change", () => {
      const ease = normalizeEase($("global-kf-ease").value);
      state.defaultGlobalEase = ease;
      const kfs = Array.isArray(state.globalKeyframes) ? state.globalKeyframes : [];
      const kf = kfs.find((k) => Math.abs(k.t - state.playheadSec) <= 0.05);
      if (kf) {
        pushHistory();
        kf.ease = ease;
        renderFxTrack();
        syncSlidersToPlayhead();
        renderPreviewFrame();
        scheduleAutosave();
      }
    });
  }

  function renderAll() {
    renderMediaBin();
    renderTimeline();
    renderInspector();
    updateHooksTargetUI();
    renderPreviewFrame();
    if (!isRestoring) scheduleAutosave();
  }

  // --- Backend API ---

  async function loadState(selectedInput, autoPopulate = true) {
    const res = await fetch("/api/state");
    const data = await res.json();
    if (!data.ok) return;

    state.presets = data.presets || {};
    state.inputs = data.inputs || [];
    state.elfModes = data.elf_modes || [];
    state.libs = data.libs || [];

    const presetSel = $("preset-select");
    const curPreset = presetSel.value;
    presetSel.innerHTML = '<option value="">-- custom --</option>';
    for (const name of Object.keys(state.presets)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = getPresetLabel(name);
      presetSel.appendChild(opt);
    }
    if (curPreset && state.presets[curPreset]) presetSel.value = curPreset;

    const elfSel = $("elf-mode-select");
    const curElf = elfSel.value;
    elfSel.innerHTML = "";
    for (const m of state.elfModes) {
      const opt = document.createElement("option");
      opt.value = m;
      opt.textContent = getElfModeLabel(m);
      elfSel.appendChild(opt);
    }
    if (curElf && state.elfModes.includes(curElf)) elfSel.value = curElf;

    if ($("elf-libs-list").children.length === 0) {
      renderLibCheckboxes(state.libs);
    }

    if (selectedInput) {
      state.selectedMediaPath = selectedInput;
    } else if (!state.selectedMediaPath && state.inputs.length > 0) {
      state.selectedMediaPath = state.inputs[0].path;
    }

    if (autoPopulate && state.v1.length === 0 && state.v2.length === 0 && state.a1.length === 0 && state.inputs.length > 0) {
      const first = state.inputs[0];
      addV1Clip(first.path, first.duration);
      const vid = $("source-video");
      if (vid && first.url) {
        vid.src = first.url;
        $("source-meta").textContent = `${first.name} \u00B7 ${(first.duration || 0).toFixed(2)}s`;
      }
    } else {
      renderMediaBin();
    }

    updateFriendlyLabels();
  }

  async function handleUpload(file, targetTrack = null, dropTime = 0) {
    if (!file || state.busy) return;
    setBusy(true, "uploading");
    try {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Filename": file.name,
        },
        body: file,
      });
      const data = await res.json();
      if (!data.ok) {
        $("log-output").textContent = data.error || "Upload failed";
        setStatus("error", "err");
        return;
      }
      await loadState(data.path, false);
      const probedDur = Number(data.probe && data.probe.format && data.probe.format.duration) || 0;
      if (targetTrack === "v2") {
        addV2Clip(data.path, dropTime, probedDur);
      } else if (isAudioTrack(targetTrack)) {
        addAudioClip(targetTrack, data.path, dropTime, probedDur);
      } else if (targetTrack === "v1" || state.v1.length === 0) {
        addV1Clip(data.path, probedDur);
      } else {
        renderMediaBin();
      }
      $("log-output").textContent = `Uploaded ${data.filename} (${formatBytes(data.size)})`;
      setStatus("ok", "ok");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("upload-btn").disabled = false;
    }
  }

  function setTranscodeProgress(visible, progress = 0, stage = "preparing", target = "both") {
    const pct = clamp(Math.round((Number(progress) || 0) * 100), 0, 100);
    const st = String(stage || "preparing").trim();
    const labelText = `${st.charAt(0).toUpperCase() + st.slice(1)} ${pct}%`;
    const prefixes = target === "output" ? ["output"] : target === "transcode" ? ["transcode"] : ["transcode", "output"];
    for (const prefix of prefixes) {
      const bar = $(`${prefix}-progress`);
      const fill = $(`${prefix}-progress-fill`);
      const label = $(`${prefix}-progress-label`);
      if (!bar || !fill || !label) continue;
      bar.classList.toggle("hidden", !visible);
      bar.setAttribute("aria-valuenow", String(pct));
      fill.style.width = `${pct}%`;
      label.textContent = labelText;
    }
  }

  async function runTranscode() {
    if (state.v1.length === 0 && state.v2.length === 0 && state.a1.length === 0) return;

    const selectedLibs = getCheckedLibs();
    const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;

    const payload = {
      v1: state.v1.map((c) => ({
        path: c.path,
        timeline_start: v1ClipStart(c),
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        speed: c.speed,
        repeat: c.repeat,
        volume: c.volume,
        reverse: Boolean(c.reverse),
        pingpong: Boolean(c.pingpong),
        flip_h: Boolean(c.flip_h),
        flip_v: Boolean(c.flip_v),
        mute: Boolean(c.mute),
        mosh_after: Boolean(c.mosh_after),
        bloom: Number(c.bloom),
      })),
      v2: state.v2.map((c) => ({
        path: c.path,
        timeline_start: c.timeline_start,
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        blend: c.blend,
        opacity: c.opacity,
        scale: c.scale,
        x: c.x,
        y: c.y,
        speed: c.speed,
        volume: c.volume,
        reverse: Boolean(c.reverse),
        flip_h: Boolean(c.flip_h),
        flip_v: Boolean(c.flip_v),
        mute: Boolean(c.mute),
        keyframes: cloneV2Keyframes(c.keyframes),
      })),
      a1: state.a1.map((c) => ({
        path: c.path,
        timeline_start: c.timeline_start,
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        speed: c.speed,
        volume: c.volume,
        reverse: Boolean(c.reverse),
        mute: Boolean(c.mute),
      })),
      a2: state.a2.map((c) => ({
        path: c.path,
        timeline_start: c.timeline_start,
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        speed: c.speed,
        volume: c.volume,
        reverse: Boolean(c.reverse),
        mute: Boolean(c.mute),
      })),
      a3: state.a3.map((c) => ({
        path: c.path,
        timeline_start: c.timeline_start,
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        speed: c.speed,
        volume: c.volume,
        reverse: Boolean(c.reverse),
        mute: Boolean(c.mute),
      })),
      muted_tracks: { ...state.mutedTracks },
      segments: state.segments
        .slice()
        .sort((a, b) => a.start - b.start)
        .map((s) => ({
          start: s.start,
          end: s.end,
          mode: s.mode === "none" ? "none" : "custom",
          fade_in: Math.max(0, Number(s.fade_in) || 0),
          fade_out: Math.max(0, Number(s.fade_out) || 0),
          hooks: cloneHooks(s.hooks),
        })),
      global_keyframes: cloneKeyframes(state.globalKeyframes),
      hooks: cloneHooks(state.globalHooks),
      elf_mode: $("elf-mode-select").value,
      elf_intensity: Number($("elf-intensity-input").value),
      elf_libs: elfLibs,
      seed: Number($("seed-input").value || 42),
      codec: $("codec-select").value,
      use_hooks: $("use-hooks-input").checked,
      sanitize: Boolean($("sanitize-output-input")?.checked),
      preset: $("preset-select").value || null,
    };

    setBusy(true, "transcoding");
    setTranscodeProgress(true, 0, "preparing", "both");
    try {
      const res = await fetch("/api/transcode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const startData = await res.json();
      if (!res.ok || !startData.ok || !startData.job_id) {
        $("log-output").textContent = startData.stderr || startData.error || "Failed to start transcode";
        setStatus("failed", "err");
        return;
      }

      let job = null;
      while (true) {
        const jobRes = await fetch(`/api/jobs/${encodeURIComponent(startData.job_id)}`);
        job = await jobRes.json();
        if (!jobRes.ok || !job.ok) {
          $("log-output").textContent = job.error || "Failed to poll job";
          setStatus("failed", "err");
          return;
        }
        setTranscodeProgress(true, job.progress, job.stage, "both");
        if (job.status === "done" || job.status === "error") break;
        await new Promise((r) => setTimeout(r, 250));
      }

      const data = job.result || {};
      $("log-output").textContent = data.stderr || data.error || "";
      if (job.status === "error" || !data.ok) {
        setStatus("failed", "err");
        return;
      }

      $("output-video").src = data.output_url;
      const readyDot = $("output-ready-dot");
      if (readyDot) readyDot.classList.remove("hidden");
      switchTab("output");
      const dl = $("download-link");
      dl.href = data.output_url;
      dl.download = data.filename;
      dl.classList.remove("hidden");
      state.lastOutputFilename = data.filename || "";
      const sanBtn = $("output-sanitize-btn");
      if (sanBtn) sanBtn.classList.toggle("hidden", !state.lastOutputFilename);

      const m = data.metrics || {};
      $("metric-psnr").textContent = m.psnr_db != null ? `${m.psnr_db.toFixed(2)} dB` : "-";
      $("metric-ssim").textContent = m.ssim != null ? m.ssim.toFixed(5) : "-";
      $("metric-audrms").textContent = m.aud_rms != null ? m.aud_rms.toFixed(5) : "-";
      $("metric-size").textContent = formatBytes(data.size);
      $("metric-duration").textContent = data.duration != null ? `${data.duration} s` : "-";
      setStatus("ok", "ok");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      setTranscodeProgress(false, 0, "preparing", "both");
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("upload-btn").disabled = false;
      const sanBtn = $("output-sanitize-btn");
      if (sanBtn) sanBtn.disabled = false;
    }
  }

  async function sanitizeOutput() {
    if (state.busy || !state.lastOutputFilename) return;
    setBusy(true, "sanitizing");
    setTranscodeProgress(true, 0, "sanitizing", "output");
    try {
      const res = await fetch("/api/sanitize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: state.lastOutputFilename }),
      });
      const startData = await res.json();
      if (!res.ok || !startData.ok || !startData.job_id) {
        $("log-output").textContent = startData.stderr || startData.error || "Failed to start sanitize";
        setStatus("failed", "err");
        return;
      }

      let job = null;
      while (true) {
        const jobRes = await fetch(`/api/jobs/${encodeURIComponent(startData.job_id)}`);
        job = await jobRes.json();
        if (!jobRes.ok || !job.ok) {
          $("log-output").textContent = job.error || "Failed to poll job";
          setStatus("failed", "err");
          return;
        }
        setTranscodeProgress(true, job.progress, job.stage, "output");
        if (job.status === "done" || job.status === "error") break;
        await new Promise((r) => setTimeout(r, 250));
      }

      const data = job.result || {};
      $("log-output").textContent = data.stderr || data.error || "";
      if (job.status === "error" || !data.ok) {
        setStatus("failed", "err");
        return;
      }

      $("output-video").src = data.output_url;
      const dl = $("download-link");
      dl.href = data.output_url;
      dl.download = data.filename;
      dl.classList.remove("hidden");
      state.lastOutputFilename = data.filename || "";
      const sanBtn = $("output-sanitize-btn");
      if (sanBtn) sanBtn.classList.toggle("hidden", !state.lastOutputFilename);

      $("metric-size").textContent = formatBytes(data.size);
      $("metric-duration").textContent = data.duration != null ? `${data.duration} s` : "-";
      setStatus("ok", "ok");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      setTranscodeProgress(false, 0, "preparing", "output");
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("upload-btn").disabled = false;
      const sanBtn = $("output-sanitize-btn");
      if (sanBtn) sanBtn.disabled = false;
    }
  }

  async function resetLibs() {
    setBusy(true, "resetting");
    try {
      const res = await fetch("/api/reset", { method: "POST" });
      const data = await res.json();
      $("log-output").textContent = [data.stdout, data.stderr].filter(Boolean).join("\n") || "work/patched/ restored.";
      setStatus(data.ok ? "ok" : "failed", data.ok ? "ok" : "err");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("upload-btn").disabled = false;
    }
  }

  // --- Initialization & Event Wiring ---

  function setupSequenceCanvasDrag() {
    const canvas = $("sequence-canvas");
    const v2Vid = $("v2-preview-video");
    if (!canvas) return;

    let drag = null;

    const clientToCanvas = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      const canvasAR = canvas.width / canvas.height;
      const rectAR = rect.width / Math.max(1, rect.height);
      let renderW = rect.width;
      let renderH = rect.height;
      let offX = 0;
      let offY = 0;
      if (rectAR > canvasAR) {
        renderW = rect.height * canvasAR;
        offX = (rect.width - renderW) / 2;
      } else {
        renderH = rect.width / canvasAR;
        offY = (rect.height - renderH) / 2;
      }
      return {
        x: ((clientX - rect.left - offX) / Math.max(1, renderW)) * canvas.width,
        y: ((clientY - rect.top - offY) / Math.max(1, renderH)) * canvas.height,
      };
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const v2 = getV2ClipAtTime(state.playheadSec);
      if (!v2) return;
      if (state.selection.type !== "v2" || state.selection.id !== v2.id) {
        selectItem("v2", v2.id);
        renderTimeline();
        renderInspector();
      }
      const pt = clientToCanvas(e.clientX, e.clientY);
      const localT = clamp(state.playheadSec - (Number(v2.timeline_start) || 0), 0, v2EffDur(v2));
      const curTr = interpolateV2Transform(v2, localT);
      const { dw, dh } = getV2DrawRect({ ...v2, x: curTr.x, y: curTr.y }, v2Vid, canvas.width, canvas.height);
      drag = {
        clipId: v2.id,
        startX: pt.x,
        startY: pt.y,
        origX: Number(curTr.x ?? 0.5),
        origY: Number(curTr.y ?? 0.5),
        dw,
        dh,
        pushedHistory: false,
      };
      canvas.classList.add("dragging");
      canvas.setPointerCapture(e.pointerId);
      renderPreviewFrame();
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const v2 = state.v2.find((c) => c.id === drag.clipId);
      if (!v2) return;
      if (!drag.pushedHistory) {
        pushHistory();
        drag.pushedHistory = true;
      }
      const pt = clientToCanvas(e.clientX, e.clientY);
      const dxCanvas = pt.x - drag.startX;
      const dyCanvas = pt.y - drag.startY;
      const spanX = canvas.width - drag.dw;
      const spanY = canvas.height - drag.dh;
      const rawX = Math.abs(spanX) > 2 ? drag.origX + dxCanvas / spanX : drag.origX + dxCanvas / canvas.width;
      const rawY = Math.abs(spanY) > 2 ? drag.origY + dyCanvas / spanY : drag.origY + dyCanvas / canvas.height;
      const nx = snapCoord(rawX);
      const ny = snapCoord(rawY);
      v2.x = nx;
      v2.y = ny;
      if (Array.isArray(v2.keyframes) && v2.keyframes.length >= 1) {
        upsertV2KeyframeAtPlayhead(v2, { x: nx, y: ny });
        renderV2Track();
        updateV2KeyframeControlsState(v2);
      }
      state.canvasSnapGuide = { x: nx === 0.5, y: ny === 0.5 };
      if ($("v2-x-input")) $("v2-x-input").value = String(nx);
      if ($("v2-y-input")) $("v2-y-input").value = String(ny);
      renderPreviewFrame();
    });

    const endDrag = (e) => {
      if (!drag) return;
      drag = null;
      state.canvasSnapGuide = null;
      canvas.classList.remove("dragging");
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      renderPreviewFrame();
    };

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);
  }

  function setupTransportAndVideos() {
    const srcVid = $("source-video");
    const v2Vid = $("v2-preview-video");
    const outVid = $("output-video");

    srcVid.addEventListener("loadedmetadata", () => {
      if (state.pendingSeekOffset !== null) {
        srcVid.currentTime = clamp(state.pendingSeekOffset, 0, srcVid.duration || state.pendingSeekOffset);
        state.pendingSeekOffset = null;
      }
      if (state.isPlaying) {
        const hit = getV1ClipAtTime(state.playheadSec);
        if (hit) {
          srcVid.playbackRate = hit.clip.reverse ? 1.0 : clamp(Number(hit.clip.speed) || 1, 0.25, 4.0);
          srcVid.volume = clamp(Number(hit.clip.volume ?? 1), 0, 1);
          srcVid.muted = Boolean(hit.clip.mute) || Boolean(state.mutedTracks.v1);
          srcVid.play().catch(() => {});
        }
      }
    });
    srcVid.addEventListener("loadeddata", renderPreviewFrame);
    srcVid.addEventListener("seeked", renderPreviewFrame);

    if (v2Vid) {
      v2Vid.addEventListener("loadedmetadata", () => {
        if (state.pendingV2SeekOffset !== null) {
          v2Vid.currentTime = clamp(state.pendingV2SeekOffset, 0, v2Vid.duration || state.pendingV2SeekOffset);
          state.pendingV2SeekOffset = null;
        }
        if (state.isPlaying) {
          const v2 = getV2ClipAtTime(state.playheadSec);
          if (v2) {
            v2Vid.playbackRate = v2.reverse ? 1.0 : clamp(Number(v2.speed) || 1, 0.25, 4.0);
            v2Vid.volume = clamp(Number(v2.volume ?? 1), 0, 1);
            v2Vid.muted = Boolean(v2.mute) || Boolean(state.mutedTracks.v2);
            v2Vid.play().catch(() => {});
          }
        }
      });
      v2Vid.addEventListener("loadeddata", renderPreviewFrame);
      v2Vid.addEventListener("seeked", renderPreviewFrame);
    }

    for (const track of AUDIO_TRACKS) {
      const aud = getAudioPreviewEl(track);
      if (!aud) continue;
      aud.addEventListener("loadedmetadata", () => {
        const pending = state.pendingAudioSeekOffsets[track];
        if (pending !== null && pending !== undefined) {
          aud.currentTime = clamp(pending, 0, aud.duration || pending);
          state.pendingAudioSeekOffsets[track] = null;
        }
        if (state.isPlaying) {
          const clip = getAudioClipAtTime(track, state.playheadSec);
          if (clip) {
            aud.playbackRate = clip.reverse ? 1.0 : clamp(Number(clip.speed) || 1, 0.25, 4.0);
            aud.volume = clamp(Number(clip.volume ?? 1), 0, 1);
            aud.muted = Boolean(clip.mute) || Boolean(state.mutedTracks[track]);
            aud.play().catch(() => {});
          }
        }
      });
    }

    outVid.addEventListener("play", () => {
      if (state.activeTab === "output") $("transport-play-btn").textContent = "Pause";
      if ($("output-play-btn")) $("output-play-btn").textContent = "Pause";
    });
    outVid.addEventListener("pause", () => {
      if (state.activeTab === "output") $("transport-play-btn").textContent = "Play";
      if ($("output-play-btn")) $("output-play-btn").textContent = "Play";
    });
    outVid.addEventListener("ended", () => {
      if (state.activeTab === "output") $("transport-play-btn").textContent = "Play";
      if ($("output-play-btn")) $("output-play-btn").textContent = "Play";
    });

    $("transport-play-btn").addEventListener("click", togglePlayPause);
    if ($("output-play-btn")) $("output-play-btn").addEventListener("click", togglePlayPause);
    $("transport-step-back-btn").addEventListener("click", () => {
      seekSequenceTo(state.playheadSec - 1 / 30);
    });
    $("transport-step-fwd-btn").addEventListener("click", () => {
      seekSequenceTo(state.playheadSec + 1 / 30);
    });
    $("transport-sync-btn").addEventListener("click", toggleSyncAB);
    $("transport-loop-btn").addEventListener("click", toggleLoop);
    applyLiveFxState(state.liveFx, false);
    $("transport-live-fx-btn")?.addEventListener("click", () => {
      applyLiveFxState(!state.liveFx);
      renderPreviewFrame();
    });

    const dropCard = $("source-player-card");
    dropCard.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropCard.classList.add("drag-over");
    });
    dropCard.addEventListener("dragleave", () => dropCard.classList.remove("drag-over"));
    dropCard.addEventListener("drop", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropCard.classList.remove("drag-over");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) await handleUpload(file, "v1");
    });
  }

  const KEYBINDS_STORAGE_KEY = "corru_keybinds";

  const KEYBIND_DEFS = [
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
    { id: "split", label: "Split at Playhead", defaultCombo: "KeyS" },
    { id: "mosh_seam", label: "Toggle Datamosh Seam", defaultCombo: "KeyM" },
    { id: "reverse", label: "Toggle Reverse", defaultCombo: "KeyR" },
    { id: "mute", label: "Toggle Mute", defaultCombo: "KeyU" },
    { id: "flip_h", label: "Toggle Flip H", defaultCombo: "KeyH" },
    { id: "add_fx", label: "Add FX Segment", defaultCombo: "KeyF" },
    { id: "add_keyframe", label: "Add Global Keyframe", defaultCombo: "KeyK" },
    { id: "delete_keyframe", label: "Delete Keyframe at Playhead", defaultCombo: "Shift+KeyK" },
    { id: "duplicate", label: "Duplicate Selected", defaultCombo: "Ctrl+KeyD" },
    { id: "delete", label: "Delete Selected", defaultCombo: "Delete" },
    { id: "ripple_delete", label: "Ripple Delete V1", defaultCombo: "Shift+Delete" },
    { id: "undo", label: "Undo", defaultCombo: "Ctrl+KeyZ" },
    { id: "redo", label: "Redo", defaultCombo: "Ctrl+Shift+KeyZ" },
    { id: "render", label: "Render / Transcode", defaultCombo: "Ctrl+Enter" },
    { id: "help", label: "Toggle Reference", defaultCombo: "Shift+Slash" },
  ];

  let listeningKeybindId = null;

  function loadKeybindOverrides() {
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

  function saveKeybindOverrides(overrides) {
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

  function getKeybindCombo(id, overrides = loadKeybindOverrides()) {
    if (Object.prototype.hasOwnProperty.call(overrides, id)) {
      return overrides[id];
    }
    const def = KEYBIND_DEFS.find((d) => d.id === id);
    return def ? def.defaultCombo : "";
  }

  function eventToCombo(e) {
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

  function formatKeyCode(code) {
    if (!code) return "";
    if (code.startsWith("Key")) return code.slice(3);
    if (code.startsWith("Digit")) return code.slice(5);
    const map = {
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
      Equal: "=",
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
    return map[code] || code;
  }

  function formatCombo(combo) {
    if (!combo) return "Unbound";
    return combo
      .split("+")
      .map((part) => (part === "Ctrl" || part === "Alt" || part === "Shift" ? part : formatKeyCode(part)))
      .join("+");
  }

  function setKeybindCombo(id, combo) {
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

  function resetKeybindCombo(id) {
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

  function resetAllKeybinds() {
    listeningKeybindId = null;
    saveKeybindOverrides({});
    renderKeybindsEditor();
  }

  function renderKeybindsEditor() {
    const container = $("keybinds-editor");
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

  function runKeybindAction(actionId) {
    switch (actionId) {
      case "play_pause":
        togglePlayPause();
        break;
      case "step_back":
        seekSequenceTo(state.playheadSec - 1 / 30);
        break;
      case "step_fwd":
        seekSequenceTo(state.playheadSec + 1 / 30);
        break;
      case "step_back_10":
        seekSequenceTo(state.playheadSec - 10 / 30);
        break;
      case "step_fwd_10":
        seekSequenceTo(state.playheadSec + 10 / 30);
        break;
      case "jump_back":
        seekSequenceTo(state.playheadSec - 1.0);
        break;
      case "jump_fwd":
        seekSequenceTo(state.playheadSec + 1.0);
        break;
      case "goto_start":
        seekSequenceTo(0);
        break;
      case "goto_end":
        seekSequenceTo(totalDuration());
        break;
      case "item_start":
        jumpToCurrentItemEdge("start");
        break;
      case "item_end":
        jumpToCurrentItemEdge("end");
        break;
      case "prev_clip":
        jumpToV1Clip(-1);
        break;
      case "next_clip":
        jumpToV1Clip(1);
        break;
      case "split":
        splitAtPlayhead();
        break;
      case "mosh_seam":
        toggleMoshSeam();
        break;
      case "reverse":
        toggleReverseSelected();
        break;
      case "mute":
        toggleMuteSelected();
        break;
      case "flip_h":
        toggleFlipHSelected();
        break;
      case "add_fx":
        addFxSegment();
        break;
      case "add_keyframe":
        addOrUpdateGlobalKeyframe();
        break;
      case "delete_keyframe":
        deleteGlobalKeyframeAtPlayhead();
        break;
      case "duplicate":
        duplicateSelected();
        break;
      case "delete":
        deleteSelected(false);
        break;
      case "ripple_delete":
        deleteSelected(true);
        break;
      case "undo":
        undo();
        break;
      case "redo":
        redo();
        break;
      case "render": {
        const btn = $("run-transcode-btn");
        if (!btn || !btn.disabled) runTranscode();
        break;
      }
      case "help": {
        const helpActive = $("tab-help").classList.contains("active");
        switchTab(helpActive ? "transcode" : "help");
        break;
      }
      default:
        break;
    }
  }

  function setupKeyboardShortcuts() {
    const TEXT_INPUT_TYPES = new Set(["text", "search", "number", "email", "password", "url"]);
    const HISTORY_COMBOS = new Set(["Ctrl+KeyZ", "Ctrl+Shift+KeyZ", "Ctrl+KeyY"]);

    window.addEventListener("keydown", (e) => {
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

      const fxModal = $("fx-duration-modal");
      if (fxModal && !fxModal.classList.contains("hidden")) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeFxDurationModal();
        }
        return;
      }

      const previewModal = $("media-preview-modal");
      if (previewModal && !previewModal.classList.contains("hidden")) {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeMediaPreviewModal();
        }
        return;
      }

      if (e.key === "Escape") {
        closeAllMenus();
        return;
      }

      const combo = eventToCombo(e);
      if (!combo) return;

      const target = e.target;
      const tag = (target && target.tagName) ? target.tagName.toUpperCase() : "";
      const inputType = tag === "INPUT" ? String(target.type || "text").toLowerCase() : "";
      const isTextInput =
        tag === "TEXTAREA" ||
        (tag === "INPUT" && TEXT_INPUT_TYPES.has(inputType)) ||
        Boolean(target && target.isContentEditable);
      const isBlockedControl = isTextInput || tag === "SELECT";

      if (isBlockedControl) {
        const allowCtrlEnter = combo === "Ctrl+Enter";
        const allowHistory = HISTORY_COMBOS.has(combo) && !isTextInput;
        if (!allowCtrlEnter && !allowHistory) {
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
    }, { capture: true });
  }

  // --- Server-Side Projects ---

  function buildProjectPayload() {
    const segs = state.segments.map(cloneSegment);
    return {
      v1: state.v1.map((c) => ({ ...c })),
      v2: state.v2.map(cloneV2Clip),
      a1: state.a1.map((c) => ({ ...c })),
      a2: state.a2.map((c) => ({ ...c })),
      a3: state.a3.map((c) => ({ ...c })),
      mutedTracks: { ...state.mutedTracks },
      segments: segs,
      fx: segs.map(cloneSegment),
      globalHooks: cloneHooks(state.globalHooks),
      globalKeyframes: cloneKeyframes(state.globalKeyframes),
      elfMode: $("elf-mode-select") ? $("elf-mode-select").value : "none",
      elfIntensity: $("elf-intensity-input") ? Number($("elf-intensity-input").value) : 0.25,
      elfLibs: getCheckedLibs(),
      codec: $("codec-select") ? $("codec-select").value : "libx264",
      seed: $("seed-input") ? Number($("seed-input").value || 42) : 42,
      useHooks: $("use-hooks-input") ? Boolean($("use-hooks-input").checked) : true,
      sanitize: $("sanitize-output-input") ? Boolean($("sanitize-output-input").checked) : false,
      duration: round2(totalDuration()),
    };
  }

  function applyProjectPayload(proj, projectName = "", { pushUndo = true } = {}) {
    if (!proj || typeof proj !== "object") return;
    isRestoring = true;
    try {
      if (pushUndo) pushHistory();

      const validPaths = new Set((state.inputs || []).map((inp) => inp && inp.path).filter(Boolean));
      const filterClips = (list) =>
        Array.isArray(list)
          ? list
              .filter((c) => c && typeof c === "object" && validPaths.has(c.path))
              .map((c) => ({ ...c }))
          : [];

      const segsSrc = Array.isArray(proj.segments)
        ? proj.segments
        : Array.isArray(proj.fx)
        ? proj.fx
        : [];

      state.v1 = filterClips(proj.v1);
      state.v2 = filterClips(proj.v2).map(cloneV2Clip);
      state.a1 = filterClips(proj.a1);
      state.a2 = filterClips(proj.a2);
      state.a3 = filterClips(proj.a3);
      state.mutedTracks = { ...createDefaultMutedTracks(), ...(proj.mutedTracks || proj.muted_tracks || {}) };
      state.segments = segsSrc.map(cloneSegment);
      state.globalHooks = cloneHooks(proj.globalHooks);
      state.globalKeyframes = cloneKeyframes(proj.globalKeyframes || proj.global_keyframes);
      state.selection = { type: null, id: null };

      let maxId = state.nextId - 1;
      for (const item of [...state.v1, ...state.v2, ...state.a1, ...state.a2, ...state.a3, ...state.segments]) {
        if (item && typeof item.id === "number" && item.id > maxId) maxId = item.id;
      }
      state.nextId = maxId + 1;

      if ($("elf-mode-select") && proj.elfMode !== undefined) $("elf-mode-select").value = proj.elfMode;
      if ($("elf-intensity-input") && proj.elfIntensity !== undefined) {
        $("elf-intensity-input").value = String(proj.elfIntensity);
        $("elf-intensity-val").textContent = Number(proj.elfIntensity).toFixed(2);
        updateRangePct($("elf-intensity-input"));
      }
      if (Array.isArray(proj.elfLibs)) setCheckedLibs(proj.elfLibs);
      if ($("codec-select") && proj.codec !== undefined) $("codec-select").value = proj.codec;
      if ($("seed-input") && proj.seed !== undefined) $("seed-input").value = String(proj.seed);
      if ($("use-hooks-input") && proj.useHooks !== undefined) $("use-hooks-input").checked = Boolean(proj.useHooks);
      if ($("sanitize-output-input") && proj.sanitize !== undefined) $("sanitize-output-input").checked = Boolean(proj.sanitize);

      if (projectName && $("project-name-input")) {
        $("project-name-input").value = projectName;
      }

      syncHooksUI(state.globalKeyframes.length >= 1 ? interpolateGlobalKeyframes(state.playheadSec) : state.globalHooks);
      renderAll();
      if (pushUndo) switchTab("transcode");
    } finally {
      isRestoring = false;
    }
  }

  function restoreProjectPayload(proj, projectName = "") {
    applyProjectPayload(proj, projectName, { pushUndo: true });
    scheduleAutosave();
  }

  function scheduleAutosave() {
    if (!autosaveReady || isRestoring) return;
    autosaveDirty = true;
    if (autosaveTimer) clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(() => {
      autosaveTimer = null;
      flushAutosave();
    }, 800);
  }

  async function flushAutosave() {
    if (!autosaveReady || !autosaveDirty) return;
    autosaveDirty = false;
    try {
      await fetch("/api/autosave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ project: buildProjectPayload() }),
      });
    } catch {
      autosaveDirty = true;
    }
  }

  async function loadAutosave() {
    try {
      const res = await fetch("/api/autosave", { cache: "no-store" });
      const data = await res.json();
      if (res.ok && data.ok && data.project && typeof data.project === "object") {
        applyProjectPayload(data.project, "", { pushUndo: false });
        undoStack.length = 0;
        redoStack.length = 0;
      }
    } catch {
      // Ignore autosave load errors on startup
    }
  }

  window.addEventListener("beforeunload", () => {
    if (!autosaveReady || !autosaveDirty) return;
    if (autosaveTimer) {
      clearTimeout(autosaveTimer);
      autosaveTimer = null;
    }
    autosaveDirty = false;
    const payload = JSON.stringify({ project: buildProjectPayload() });
    if (navigator.sendBeacon) {
      const blob = new Blob([payload], { type: "application/json" });
      navigator.sendBeacon("/api/autosave", blob);
    } else {
      fetch("/api/autosave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    }
  });

  function downloadJsonFile(filename, data) {
    const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCurrentProjectJson() {
    const rawName = $("project-name-input") ? $("project-name-input").value.trim() : "";
    const name = rawName || "corru-project";
    const safeName = name.endsWith(".json") ? name : `${name}.json`;
    downloadJsonFile(safeName, {
      name,
      updated_at: Date.now() / 1000,
      project: buildProjectPayload(),
    });
  }

  async function saveCurrentProject(explicitName = null) {
    const input = $("project-name-input");
    const name = (explicitName !== null ? explicitName : input ? input.value : "").trim();
    if (!name) {
      switchTab("projects");
      if (input) input.focus();
      setStatus("enter project name", "err");
      return;
    }
    if (input) input.value = name;
    setStatus("saving", "busy");
    try {
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, project: buildProjectPayload() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatus("save failed", "err");
        return;
      }
      setStatus("saved", "ok");
      await loadProjectsList();
    } catch {
      setStatus("save error", "err");
    }
  }

  function promptAndSaveProject() {
    const input = $("project-name-input");
    const existing = input ? input.value.trim() : "";
    if (existing) {
      saveCurrentProject(existing);
      return;
    }
    const entered = window.prompt("Project name:", "untitled");
    if (entered === null) return;
    const trimmed = entered.trim();
    if (!trimmed) return;
    if (input) input.value = trimmed;
    saveCurrentProject(trimmed);
  }

  async function loadServerProject(nameOrFile) {
    setStatus("loading", "busy");
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(nameOrFile)}`);
      const data = await res.json();
      if (!res.ok || !data.ok || !data.project) {
        setStatus("load failed", "err");
        return;
      }
      restoreProjectPayload(data.project, data.name || nameOrFile);
      setStatus("loaded", "ok");
    } catch {
      setStatus("load error", "err");
    }
  }

  async function exportServerProject(nameOrFile, displayName) {
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(nameOrFile)}`);
      const data = await res.json();
      if (!res.ok || !data.ok || !data.project) return;
      const base = (displayName || data.name || "project").replace(/\.json$/i, "");
      downloadJsonFile(`${base}.json`, {
        name: data.name || base,
        project: data.project,
      });
    } catch {
      // Ignore export errors
    }
  }

  async function deleteServerProject(nameOrFile) {
    try {
      const res = await fetch("/api/projects/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nameOrFile }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        await loadProjectsList();
      }
    } catch {
      // Ignore delete errors
    }
  }

  async function importProjectFile(file) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const proj = parsed && typeof parsed === "object" && parsed.project && typeof parsed.project === "object"
        ? parsed.project
        : parsed;
      const name = parsed && typeof parsed.name === "string" && parsed.name.trim()
        ? parsed.name.trim()
        : file.name.replace(/\.json$/i, "");
      restoreProjectPayload(proj, name);
      setStatus("imported", "ok");
    } catch {
      setStatus("invalid json", "err");
    }
  }

  function renderProjectsList(projects) {
    const list = $("projects-list");
    if (!list) return;
    list.innerHTML = "";
    if (!Array.isArray(projects) || projects.length === 0) {
      const empty = document.createElement("div");
      empty.className = "projects-empty";
      empty.textContent = "No projects";
      list.appendChild(empty);
      return;
    }

    for (const proj of projects) {
      const row = document.createElement("div");
      row.className = "project-row";

      const main = document.createElement("div");
      main.className = "project-row-main";

      const nameEl = document.createElement("div");
      nameEl.className = "project-row-name";
      nameEl.textContent = proj.name || proj.filename;

      const metaEl = document.createElement("div");
      metaEl.className = "project-row-meta";

      const ts = proj.updated_at ? new Date(proj.updated_at * 1000).toLocaleString() : "-";
      const dateSpan = document.createElement("span");
      dateSpan.textContent = `Updated: ${ts}`;

      const sumSpan = document.createElement("span");
      sumSpan.className = "project-row-summary";
      sumSpan.textContent = `V1: ${proj.v1_count ?? 0} \u00B7 V2: ${proj.v2_count ?? 0} \u00B7 A1: ${proj.a1_count ?? 0} \u00B7 FX: ${proj.fx_count ?? 0} \u00B7 ${Number(proj.duration || 0).toFixed(1)}s`;

      metaEl.append(dateSpan, sumSpan);
      main.append(nameEl, metaEl);

      const actions = document.createElement("div");
      actions.className = "project-row-actions";

      const targetKey = proj.filename || proj.name;

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "btn btn-primary btn-sm";
      loadBtn.textContent = "Load";
      loadBtn.addEventListener("click", () => loadServerProject(targetKey));

      const exportBtn = document.createElement("button");
      exportBtn.type = "button";
      exportBtn.className = "btn btn-sm";
      exportBtn.textContent = "Export";
      exportBtn.addEventListener("click", () => exportServerProject(targetKey, proj.name));

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-sm";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", () => deleteServerProject(targetKey));

      actions.append(loadBtn, exportBtn, delBtn);
      row.append(main, actions);
      list.appendChild(row);
    }
  }

  async function loadProjectsList() {
    try {
      const res = await fetch("/api/projects");
      const data = await res.json();
      if (res.ok && data.ok) {
        renderProjectsList(data.projects || []);
      }
    } catch {
      // Ignore fetch errors
    }
  }

  async function init() {
    applyAccent(loadAccentPref(), false);
    setupMenubar();
    buildHookSliders();
    bindInspectorEvents();
    setupTimelineInteractions();
    setupTransportAndVideos();
    setupSequenceCanvasDrag();
    renderKeybindsEditor();
    if ($("reset-keybinds-btn")) {
      $("reset-keybinds-btn").addEventListener("click", resetAllKeybinds);
    }
    setupKeyboardShortcuts();

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll("#dock-tabs .dock-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchDockTab(btn.dataset.dock));
    });

    $("log-toggle-btn").addEventListener("click", toggleLogDrawer);
    $("log-details").addEventListener("toggle", () => {
      const det = $("log-details");
      const btn = $("log-toggle-btn");
      if (det && btn) btn.classList.toggle("active", state.activeTab === "output" && det.open);
    });

    $("upload-btn").addEventListener("click", () => $("upload-input").click());
    $("upload-input").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await handleUpload(file);
      e.target.value = "";
    });

    $("run-transcode-btn").addEventListener("click", runTranscode);
    $("output-sanitize-btn")?.addEventListener("click", sanitizeOutput);

    // Timeline toolbar buttons
    $("nle-undo-btn").addEventListener("click", undo);
    $("nle-redo-btn").addEventListener("click", redo);
    $("nle-add-v1-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addV1Clip(state.selectedMediaPath);
    });
    $("nle-add-v2-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addV2Clip(state.selectedMediaPath, state.playheadSec);
    });
    $("nle-add-a1-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addA1Clip(state.selectedMediaPath, state.playheadSec);
    });
    $("nle-split-btn").addEventListener("click", splitAtPlayhead);
    $("nle-mosh-seam-btn").addEventListener("click", toggleMoshSeam);
    $("nle-global-btn").addEventListener("click", () => {
      selectItem(null, null);
      switchDockTab("hooks");
    });
    $("hooks-done-btn").addEventListener("click", () => selectItem(null, null));
    $("nle-add-fx-btn").addEventListener("click", () => addFxSegment());
    if ($("fx-dur-confirm-btn")) {
      $("fx-dur-confirm-btn").addEventListener("click", confirmFxDurationModal);
    }
    if ($("fx-dur-cancel-btn")) {
      $("fx-dur-cancel-btn").addEventListener("click", closeFxDurationModal);
    }
    if ($("fx-duration-modal")) {
      $("fx-duration-modal").addEventListener("click", (e) => {
        if (e.target === $("fx-duration-modal")) closeFxDurationModal();
      });
    }
    if ($("media-preview-close-btn")) {
      $("media-preview-close-btn").addEventListener("click", closeMediaPreviewModal);
    }
    if ($("media-preview-modal")) {
      $("media-preview-modal").addEventListener("click", (e) => {
        if (e.target === $("media-preview-modal")) closeMediaPreviewModal();
      });
    }
    if ($("media-preview-add-v1")) {
      $("media-preview-add-v1").addEventListener("click", () => {
        if (!previewMediaItem) return;
        addV1Clip(previewMediaItem.path);
        closeMediaPreviewModal();
      });
    }
    if ($("media-preview-add-v2")) {
      $("media-preview-add-v2").addEventListener("click", () => {
        if (!previewMediaItem) return;
        addV2Clip(previewMediaItem.path, state.playheadSec);
        closeMediaPreviewModal();
      });
    }
    if ($("media-preview-add-a1")) {
      $("media-preview-add-a1").addEventListener("click", () => {
        if (!previewMediaItem) return;
        addAudioClip("a1", previewMediaItem.path, state.playheadSec);
        closeMediaPreviewModal();
      });
    }
    if ($("fx-dur-input")) {
      $("fx-dur-input").addEventListener("input", updateFxDurationRangePreview);
      $("fx-dur-input").addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          confirmFxDurationModal();
        }
      });
    }
    document.querySelectorAll("#fx-duration-modal .fx-dur-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!pendingFxTarget) return;
        const val = Math.min(pendingFxTarget.maxGap, Number(btn.dataset.dur));
        if ($("fx-dur-input")) {
          $("fx-dur-input").value = round2(clamp(val, MIN_SEG_LEN, pendingFxTarget.maxGap)).toFixed(2);
          updateFxDurationRangePreview();
        }
        confirmFxDurationModal();
      });
    });
    [
      ["fx-fill-clip-btn", "clip"],
      ["fx-fill-left-btn", "left"],
      ["fx-fill-right-btn", "right"],
      ["fx-fill-gap-btn", "gap"],
      ["fx-fill-next-kf-btn", "nextKf"],
      ["fx-fill-prev-kf-btn", "prevKf"],
      ["fx-fill-between-kf-btn", "betweenKf"],
    ].forEach(([btnId, rangeKey]) => {
      const btn = $(btnId);
      if (!btn) return;
      btn.addEventListener("click", () => {
        if (!pendingFxTarget) return;
        const range = getFxFillRanges(pendingFxTarget)[rangeKey];
        if (!range) return;
        closeFxDurationModal();
        createFxSegmentRange(range.start, range.end);
      });
    });
    $("nle-clear-fx-btn").addEventListener("click", () => {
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
    $("nle-snap-btn").addEventListener("click", () => applySnapState(!state.snap));
    $("nle-zoom-out-btn").addEventListener("click", () => setTimelineZoom(state.zoom / 1.25));
    $("nle-zoom-in-btn").addEventListener("click", () => setTimelineZoom(state.zoom * 1.25));
    $("nle-zoom-fit-btn").addEventListener("click", () => setTimelineZoom(1.0));

    // Projects tab controls
    $("save-project-btn").addEventListener("click", () => saveCurrentProject());
    $("refresh-projects-btn").addEventListener("click", loadProjectsList);
    $("import-project-btn").addEventListener("click", () => $("import-project-input").click());
    $("import-project-input").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await importProjectFile(file);
      e.target.value = "";
    });

    // Codec & ELF + Hook rack controls
    $("preset-select").addEventListener("change", () => applyPreset($("preset-select").value));
    const elfInt = $("elf-intensity-input");
    updateRangePct(elfInt);
    elfInt.addEventListener("pointerdown", () => {
      sliderDragPushed = false;
    });
    elfInt.addEventListener("input", () => {
      if (!sliderDragPushed) {
        pushHistory();
        sliderDragPushed = true;
      }
      $("elf-intensity-val").textContent = Number(elfInt.value).toFixed(2);
      updateRangePct(elfInt);
      scheduleAutosave();
    });
    $("codec-select")?.addEventListener("change", () => scheduleAutosave());
    $("elf-mode-select")?.addEventListener("change", () => scheduleAutosave());
    $("seed-input")?.addEventListener("input", () => {
      scheduleAutosave();
      renderPreviewFrame();
    });
    $("seed-input")?.addEventListener("change", () => scheduleAutosave());
    $("use-hooks-input")?.addEventListener("change", () => {
      scheduleAutosave();
      renderPreviewFrame();
    });
    $("sanitize-output-input")?.addEventListener("change", () => scheduleAutosave());
    $("elf-libs-list")?.addEventListener("change", () => scheduleAutosave());

    $("zero-hooks-btn").addEventListener("click", zeroAllHooks);
    $("randomize-btn").addEventListener("click", () => {
      pushHistory();
      loadHooksIntoUI(buildRandomHooks());
      markSelectedSegmentCustom();
    });
    $("chaos-btn").addEventListener("click", () => {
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

    $("hook-search").addEventListener("input", (e) => {
      state.hookSearch = e.target.value;
      applyHookFilter();
    });

    await loadState();
    await loadAutosave();
    updateHistoryButtons();
    renderAll();
    autosaveReady = true;
  }

  document.addEventListener("DOMContentLoaded", init);
})();
