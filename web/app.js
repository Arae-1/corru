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
  const MIN_SEG_LEN = 0.05;
  const MIN_CLIP_LEN = 0.05;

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
    v1: [],
    v2: [],
    a1: [],
    segments: [],
    selection: { type: null, id: null }, // type: 'v1' | 'v2' | 'a1' | 'seam' | 'fx'
    nextId: 1,
    playheadSec: 0,
    pendingSeekOffset: null,
    pendingAutoPlay: false,
    syncAB: false,
    loop: false,
    dragState: null,
    outputFilename: "",
  };

  const $ = (id) => document.getElementById(id);

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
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

  function v1Duration() {
    return state.v1.reduce((acc, c) => acc + v1EffDur(c), 0);
  }

  function totalDuration() {
    const d1 = v1Duration();
    const d2 = state.v2.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + v2EffDur(c)), 0);
    const d3 = state.a1.reduce((m, c) => Math.max(m, (c.timeline_start || 0) + a1EffDur(c)), 0);
    return Math.max(d1, d2, d3);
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
      if (lbl) lbl.textContent = getHookLabel(cfg);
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
  }

  function handleMenuAction(action) {
    switch (action) {
      case "upload-media":
        $("upload-input").click();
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
      case "split-fx":
        splitFxAtPlayhead();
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
        loadHooksIntoUI(buildRandomHooks());
        markSelectedSegmentCustom();
        break;
      case "chaos-hooks":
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
        if (state.selectedMediaPath) addA1Clip(state.selectedMediaPath, state.playheadSec);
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
        const det = $("log-details");
        if (det) det.open = !det.open;
        break;
      }
      case "open-help":
        switchTab("help");
        break;
      default:
        break;
    }
  }

  // --- Tabs ---

  function switchTab(tabName) {
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-content").forEach((el) => {
      el.classList.toggle("active", el.id === `tab-${tabName}`);
    });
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

  function loadHooksIntoUI(hooks, forceDisable = false) {
    const target = getActiveTargetHooks();
    const src = cloneHooks(hooks);
    target.intensity = src.intensity;
    setHookSliderValue("intensity", src.intensity);
    for (const cfg of HOOK_CONFIG) {
      target[cfg.key] = src[cfg.key];
      setHookSliderValue(cfg.key, src[cfg.key]);
    }
    if (forceDisable) {
      $("use-hooks-input").checked = false;
    }
    updateHookCounts();
    applyHookFilter();
    renderFxTrack();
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
    intensityInput.addEventListener("input", () => {
      const v = Number(intensityInput.value);
      $("val-intensity").textContent = v.toFixed(2);
      updateRangePct(intensityInput);
      getActiveTargetHooks().intensity = v;
      markSelectedSegmentCustom();
    });
    intensityInput.addEventListener("dblclick", () => {
      setHookSliderValue("intensity", 1.0);
      getActiveTargetHooks().intensity = 1.0;
      markSelectedSegmentCustom();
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

      input.addEventListener("input", () => {
        const v = Number(input.value);
        out.textContent = v.toFixed(2);
        updateRangePct(input);
        item.classList.toggle("active", v > 0);
        getActiveTargetHooks()[cfg.key] = v;
        markSelectedSegmentCustom();
        updateHookCounts();
        if (state.hookFilter === "active") applyHookFilter();
        renderFxTrack();
      });

      input.addEventListener("dblclick", () => {
        setHookSliderValue(cfg.key, 0);
        getActiveTargetHooks()[cfg.key] = 0;
        markSelectedSegmentCustom();
        updateHookCounts();
        if (state.hookFilter === "active") applyHookFilter();
        renderFxTrack();
      });

      item.append(top, input);
      grid.appendChild(item);

      if (helpList) {
        const hi = document.createElement("div");
        hi.className = "help-hook-item";
        hi.innerHTML = `<div><strong>${cfg.label}</strong> (<code>${cfg.env}</code>)</div><div class="meta-text">${cfg.desc}</div>`;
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
      badge.textContent = `Editing: FX Seg #${idx}`;
      badge.classList.add("segment-mode");
      doneBtn.classList.remove("hidden");
      globalBtn.classList.remove("active");
    } else {
      badge.textContent = "Editing: Global";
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
    const set = new Set(selected || []);
    document.querySelectorAll('#elf-libs-list input[type="checkbox"]').forEach((cb) => {
      cb.checked = all || set.has(cb.value);
    });
  }

  function applyPreset(name) {
    if (!name || !state.presets[name]) return;
    const p = state.presets[name];
    if (p.codec) $("codec-select").value = p.codec;
    if (p.seed !== undefined) $("seed-input").value = String(p.seed);
    if (p.elf_mode) $("elf-mode-select").value = p.elf_mode;
    if (p.elf_intensity !== undefined) {
      $("elf-intensity-input").value = String(p.elf_intensity);
      $("elf-intensity-val").textContent = Number(p.elf_intensity).toFixed(2);
      updateRangePct($("elf-intensity-input"));
    }
    setCheckedLibs(p.elf_libs || []);
    const merged = createDefaultHooks(p.hooks && p.hooks.intensity !== undefined ? p.hooks.intensity : 1.0);
    if (p.hooks) {
      for (const [k, v] of Object.entries(p.hooks)) {
        if (k in merged) merged[k] = Number(v);
      }
    }
    $("use-hooks-input").checked = true;
    loadHooksIntoUI(merged);
    markSelectedSegmentCustom();
  }

  // --- Media Bin ---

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

      const nameEl = document.createElement("span");
      nameEl.className = "media-bin-name";
      nameEl.textContent = item.name;
      nameEl.title = item.path;

      const durEl = document.createElement("span");
      durEl.className = "media-bin-dur";
      durEl.textContent = item.duration > 0 ? `${item.duration.toFixed(2)}s` : "-";

      top.append(nameEl, durEl);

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

      const btnA1 = document.createElement("button");
      btnA1.type = "button";
      btnA1.className = "media-bin-track-btn btn-a1";
      btnA1.textContent = "A1";
      btnA1.title = "Add to A1 Audio at playhead";
      btnA1.addEventListener("click", () => addA1Clip(item.path, state.playheadSec));

      actions.append(btnV1, btnV2, btnA1);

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
              state.a1 = state.a1.filter((c) => c.path !== item.path);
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
    const base = makeBaseClipData(path, durationOverride);
    const clip = {
      ...base,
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
    };
    state.v2.push(clip);
    selectItem("v2", clip.id);
    renderAll();
  }

  function addA1Clip(path, timelineStart = 0, durationOverride = 0) {
    const base = makeBaseClipData(path, durationOverride);
    const clip = {
      ...base,
      timeline_start: round2(Math.max(0, timelineStart)),
    };
    state.a1.push(clip);
    selectItem("a1", clip.id);
    renderAll();
  }

  function sortSegments() {
    state.segments.sort((a, b) => a.start - b.start);
  }

  function addFxSegment() {
    const dur = getTimelineDuration();
    sortSegments();
    let start = clamp(state.playheadSec, 0, Math.max(0, dur - MIN_SEG_LEN));
    let end = Math.min(dur, start + Math.max(0.5, dur * 0.25));

    for (const seg of state.segments) {
      if (start >= seg.start && start < seg.end) {
        start = seg.end;
      }
    }
    if (start >= dur - MIN_SEG_LEN) {
      start = 0;
      for (const seg of state.segments) {
        if (seg.start - start >= MIN_SEG_LEN) break;
        start = seg.end;
      }
    }
    if (start >= dur - MIN_SEG_LEN) return;
    const nextSeg = state.segments.find((s) => s.start > start);
    end = Math.min(dur, nextSeg ? nextSeg.start : dur, start + Math.max(0.5, dur * 0.25));
    if (end - start < MIN_SEG_LEN) return;

    const seg = {
      id: state.nextId++,
      start: round2(start),
      end: round2(end),
      mode: "custom",
      hooks: cloneHooks(state.globalHooks),
    };
    state.segments.push(seg);
    sortSegments();
    selectItem("fx", seg.id);
    renderAll();
  }

  function splitFxAtPlayhead() {
    const dur = getTimelineDuration();
    const t = clamp(state.playheadSec, 0, dur);
    const existing = state.segments.find((s) => t > s.start + MIN_SEG_LEN && t < s.end - MIN_SEG_LEN);
    if (existing) {
      const right = {
        id: state.nextId++,
        start: round2(t),
        end: existing.end,
        mode: existing.mode,
        hooks: cloneHooks(existing.hooks),
      };
      existing.end = round2(t);
      state.segments.push(right);
      sortSegments();
      selectItem("fx", right.id);
      renderAll();
    } else {
      addFxSegment();
    }
  }

  function clearSequence() {
    state.v1 = [];
    state.v2 = [];
    state.a1 = [];
    state.segments = [];
    state.selection = { type: null, id: null };
    state.playheadSec = 0;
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

    const count = 5 + Math.floor(Math.random() * 3); // 5-7 chunks
    const chunks = [];
    const speeds = [0.6, 0.75, 1.0, 1.25, 1.5, 1.8, 2.2];

    for (let i = 0; i < count; i++) {
      const chunkLen = clamp(0.18 + Math.random() * 0.47, 0.18, Math.min(0.65, span));
      const maxStart = Math.max(src.in_sec, src.out_sec - chunkLen);
      const startOffset = src.in_sec + Math.random() * (maxStart - src.in_sec);
      const inSec = round2(startOffset);
      const outSec = round2(Math.min(src.out_sec, inSec + chunkLen));
      if (outSec - inSec < MIN_CLIP_LEN) continue;

      const speed = speeds[Math.floor(Math.random() * speeds.length)];
      const repeat = Math.random() < 0.35 ? 1 + Math.floor(Math.random() * 3) : 1;
      const reverse = Math.random() < 0.35;
      const flipH = Math.random() < 0.25;
      const moshAfter = i < count - 1 && Math.random() < 0.35;

      chunks.push({
        id: state.nextId++,
        path: src.path,
        name: src.name,
        maxDur: src.maxDur,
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
        bloom: 0.75,
      });
    }

    if (chunks.length === 0) return;
    chunks[chunks.length - 1].mosh_after = src.mosh_after;
    state.v1.splice(targetIdx, 1, ...chunks);
    selectItem("v1", chunks[0].id);
    renderAll();
  }

  // --- Selection, Duplicate, Delete ---

  function selectItem(type, id) {
    state.selection = { type, id };
    if (type === "fx") {
      const seg = getSelectedFxSegment();
      if (seg) loadHooksIntoUI(seg.hooks);
    } else {
      loadHooksIntoUI(state.globalHooks);
    }
    updateHooksTargetUI();
    renderInspector();
    renderTimeline();
  }

  function duplicateSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    if (type === "v1") {
      const idx = state.v1.findIndex((c) => c.id === id);
      if (idx < 0) return;
      const copy = { ...state.v1[idx], id: state.nextId++ };
      state.v1.splice(idx + 1, 0, copy);
      selectItem("v1", copy.id);
    } else if (type === "v2") {
      const src = state.v2.find((c) => c.id === id);
      if (!src) return;
      const copy = { ...src, id: state.nextId++, timeline_start: round2(src.timeline_start + v2EffDur(src)) };
      state.v2.push(copy);
      selectItem("v2", copy.id);
    } else if (type === "a1") {
      const src = state.a1.find((c) => c.id === id);
      if (!src) return;
      const copy = { ...src, id: state.nextId++, timeline_start: round2(src.timeline_start + a1EffDur(src)) };
      state.a1.push(copy);
      selectItem("a1", copy.id);
    }
    renderAll();
  }

  function deleteSelected() {
    const { type, id } = state.selection;
    if (!type || id === null) return;
    if (type === "v1") {
      state.v1 = state.v1.filter((c) => c.id !== id);
    } else if (type === "v2") {
      state.v2 = state.v2.filter((c) => c.id !== id);
    } else if (type === "a1") {
      state.a1 = state.a1.filter((c) => c.id !== id);
    } else if (type === "fx") {
      state.segments = state.segments.filter((s) => s.id !== id);
    } else {
      return;
    }
    state.selection = { type: null, id: null };
    loadHooksIntoUI(state.globalHooks);
    updateHooksTargetUI();
    renderAll();
  }

  // --- Playhead & Transport ---

  function getV1ClipWindow(clipId) {
    let cursor = 0;
    for (const c of state.v1) {
      const d = v1EffDur(c);
      if (c.id === clipId) return { start: cursor, end: cursor + d, clip: c };
      cursor += d;
    }
    return null;
  }

  function getV1ClipAtTime(t) {
    let cursor = 0;
    for (const c of state.v1) {
      const d = v1EffDur(c);
      if (t >= cursor && t <= cursor + d) {
        return { clip: c, localOffset: t - cursor };
      }
      cursor += d;
    }
    return null;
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
  }

  function seekSequenceTo(t, autoPlay = false) {
    state.playheadSec = clamp(t, 0, getTimelineDuration());
    updatePlayheadUI();

    const hit = getV1ClipAtTime(state.playheadSec);
    const srcVid = $("source-video");
    if (hit && srcVid) {
      const meta = getInputMetaByPath(hit.clip.path);
      const targetUrl = meta ? meta.url : `/${hit.clip.path}`;
      const targetSec = clamp(hit.clip.in_sec + hit.localOffset * (hit.clip.speed || 1), 0, hit.clip.maxDur);
      if (!srcVid.src.endsWith(targetUrl)) {
        state.pendingSeekOffset = targetSec;
        state.pendingAutoPlay = autoPlay;
        srcVid.src = targetUrl;
      } else {
        srcVid.currentTime = targetSec;
        if (autoPlay && srcVid.paused) srcVid.play().catch(() => {});
      }
    }

    if (state.syncAB) {
      const outVid = $("output-video");
      if (outVid && outVid.src && isFinite(outVid.duration)) {
        outVid.currentTime = clamp(state.playheadSec, 0, outVid.duration);
      }
    }
  }

  function toggleSyncAB() {
    state.syncAB = !state.syncAB;
    $("transport-sync-btn").classList.toggle("active", state.syncAB);
  }

  function toggleLoop() {
    state.loop = !state.loop;
    $("transport-loop-btn").classList.toggle("active", state.loop);
    $("source-video").loop = state.loop;
    $("output-video").loop = state.loop;
  }

  // --- Timeline Rendering ---

  function renderRuler() {
    const ruler = $("nle-ruler");
    ruler.innerHTML = "";
    const dur = getTimelineDuration();
    const step = dur <= 3 ? 0.5 : dur <= 10 ? 1 : dur <= 30 ? 2 : 5;
    for (let t = 0; t <= dur + 0.001; t += step) {
      const tick = document.createElement("div");
      tick.className = "nle-tick";
      tick.style.left = `${((t / dur) * 100).toFixed(3)}%`;
      tick.textContent = `${t.toFixed(step < 1 ? 1 : 0)}s`;
      ruler.appendChild(tick);
    }
  }

  function renderV2Track() {
    const track = $("nle-v2-track");
    track.innerHTML = "";
    if (state.v2.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Drop media for V2 Overlay</div>';
      return;
    }
    const dur = getTimelineDuration();
    for (const c of state.v2) {
      const start = Math.max(0, c.timeline_start || 0);
      const eff = v2EffDur(c);
      const el = document.createElement("div");
      el.className = "nle-clip nle-clip-v2";
      if (state.selection.type === "v2" && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const badge = document.createElement("span");
      badge.className = "nle-clip-badge";
      badge.textContent = `${c.blend} \u00B7 ${Math.round((c.opacity ?? 1) * 100)}%`;

      el.append(lbl, badge);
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
      track.innerHTML = '<div class="nle-track-empty">Drop media or click + V1</div>';
      return;
    }
    const dur = getTimelineDuration();
    let cursor = 0;
    state.v1.forEach((c, idx) => {
      const eff = v1EffDur(c);
      const el = document.createElement("div");
      el.className = "nle-clip nle-clip-v1";
      if (state.selection.type === "v1" && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((cursor / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const meta = [];
      if (c.speed !== 1) meta.push(`${c.speed}x`);
      if (c.reverse) meta.push("REV");
      if (c.repeat > 1) meta.push(`x${c.repeat}`);
      if (c.pingpong) meta.push("PP");

      el.appendChild(lbl);
      if (meta.length > 0) {
        const badge = document.createElement("span");
        badge.className = "nle-clip-badge";
        badge.textContent = meta.join(" ");
        el.appendChild(badge);
      }

      el.addEventListener("click", (e) => {
        e.stopPropagation();
        selectItem("v1", c.id);
      });
      track.appendChild(el);

      cursor += eff;

      if (idx < state.v1.length - 1) {
        const seam = document.createElement("button");
        seam.type = "button";
        seam.className = "nle-cut-seam";
        if (c.mosh_after) seam.classList.add("mosh");
        if (state.selection.type === "seam" && state.selection.id === c.id) seam.classList.add("selected");
        seam.style.left = `${((cursor / dur) * 100).toFixed(3)}%`;
        seam.textContent = c.mosh_after ? "\u26A1" : "\u2702";
        seam.title = c.mosh_after ? "Datamosh Cut (click to edit)" : "Clean Cut (click to enable datamosh)";
        seam.addEventListener("click", (e) => {
          e.stopPropagation();
          selectItem("seam", c.id);
        });
        track.appendChild(seam);
      }
    });
  }

  function renderA1Track() {
    const track = $("nle-a1-track");
    track.innerHTML = "";
    if (state.a1.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Drop media for A1 Audio</div>';
      return;
    }
    const dur = getTimelineDuration();
    for (const c of state.a1) {
      const start = Math.max(0, c.timeline_start || 0);
      const eff = a1EffDur(c);
      const el = document.createElement("div");
      el.className = "nle-clip nle-clip-a1";
      if (state.selection.type === "a1" && state.selection.id === c.id) el.classList.add("selected");
      el.style.left = `${((start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.2, (eff / dur) * 100).toFixed(3)}%`;

      const lbl = document.createElement("span");
      lbl.className = "nle-clip-label";
      lbl.textContent = c.name;

      const badge = document.createElement("span");
      badge.className = "nle-clip-badge";
      badge.textContent = `${Math.round((c.volume ?? 1) * 100)}%`;

      el.append(lbl, badge);
      el.addEventListener("mousedown", (e) => {
        e.stopPropagation();
        selectItem("a1", c.id);
        startClipSlideDrag(e, "a1", c);
      });
      track.appendChild(el);
    }
  }

  function renderFxTrack() {
    const track = $("nle-fx-track");
    track.innerHTML = "";
    if (state.segments.length === 0) {
      track.innerHTML = '<div class="nle-track-empty">Clean pass-through (click + FX or press S)</div>';
      return;
    }
    const dur = getTimelineDuration();
    sortSegments();
    state.segments.forEach((seg, idx) => {
      const el = document.createElement("div");
      el.className = "nle-segment";
      if (seg.mode === "none") el.classList.add("clean");
      if (state.selection.type === "fx" && state.selection.id === seg.id) el.classList.add("selected");
      el.style.left = `${((seg.start / dur) * 100).toFixed(3)}%`;
      el.style.width = `${Math.max(1.0, ((seg.end - seg.start) / dur) * 100).toFixed(3)}%`;

      const activeN = countActiveHooks(seg.hooks);
      el.textContent = seg.mode === "none" ? `FX #${idx + 1} (Clean)` : `FX #${idx + 1} (${activeN})`;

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

  function renderTimeline() {
    renderRuler();
    renderV2Track();
    renderV1Track();
    renderA1Track();
    renderFxTrack();
    updatePlayheadUI();
  }

  // --- Timeline Dragging & Dropping ---

  function timeFromClientX(clientX) {
    const area = $("nle-tracks-area");
    const rect = area.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return ratio * getTimelineDuration();
  }

  function startClipSlideDrag(e, trackType, clip) {
    const area = $("nle-tracks-area");
    const rect = area.getBoundingClientRect();
    const dur = getTimelineDuration();
    state.dragState = {
      kind: "clip-slide",
      trackType,
      clip,
      startX: e.clientX,
      origStart: clip.timeline_start || 0,
      pxPerSec: rect.width / Math.max(0.1, dur),
    };
  }

  function startFxDrag(e, seg, mode) {
    const area = $("nle-tracks-area");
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
    };
  }

  function setupTimelineInteractions() {
    const ruler = $("nle-ruler");
    ruler.addEventListener("mousedown", (e) => {
      state.dragState = { kind: "scrub" };
      seekSequenceTo(timeFromClientX(e.clientX));
    });

    document.addEventListener("mousemove", (e) => {
      const d = state.dragState;
      if (!d) return;
      if (d.kind === "scrub") {
        seekSequenceTo(timeFromClientX(e.clientX));
        return;
      }
      const dx = e.clientX - d.startX;
      const dt = dx / d.pxPerSec;

      if (d.kind === "clip-slide") {
        d.clip.timeline_start = round2(Math.max(0, d.origStart + dt));
        renderTimeline();
        renderInspector();
        return;
      }

      if (d.kind === "fx") {
        const dur = getTimelineDuration();
        const snapDist = Math.max(0.06, dur * 0.012);
        const others = state.segments.filter((s) => s.id !== d.seg.id).sort((a, b) => a.start - b.start);
        const prev = others.filter((s) => s.end <= d.origStart + 0.001).pop();
        const next = others.find((s) => s.start >= d.origEnd - 0.001);
        const minBound = prev ? prev.end : 0;
        const maxBound = next ? next.start : dur;

        if (d.mode === "move") {
          const len = d.origEnd - d.origStart;
          let ns = clamp(d.origStart + dt, minBound, maxBound - len);
          if (Math.abs(ns - state.playheadSec) < snapDist) ns = clamp(state.playheadSec, minBound, maxBound - len);
          d.seg.start = round2(ns);
          d.seg.end = round2(ns + len);
        } else if (d.mode === "resize-l") {
          let ns = clamp(d.origStart + dt, minBound, d.seg.end - MIN_SEG_LEN);
          if (Math.abs(ns - state.playheadSec) < snapDist) ns = clamp(state.playheadSec, minBound, d.seg.end - MIN_SEG_LEN);
          d.seg.start = round2(ns);
        } else if (d.mode === "resize-r") {
          let ne = clamp(d.origEnd + dt, d.seg.start + MIN_SEG_LEN, maxBound);
          if (Math.abs(ne - state.playheadSec) < snapDist) ne = clamp(state.playheadSec, d.seg.start + MIN_SEG_LEN, maxBound);
          d.seg.end = round2(ne);
        }
        renderFxTrack();
        renderFxInspector();
        updatePlayheadUI();
      }
    });

    document.addEventListener("mouseup", () => {
      state.dragState = null;
    });

    bindTrackDrop($("nle-v1-track"), "v1");
    bindTrackDrop($("nle-v2-track"), "v2");
    bindTrackDrop($("nle-a1-track"), "a1");
  }

  function bindTrackDrop(trackEl, trackType) {
    trackEl.addEventListener("dragover", (e) => {
      e.preventDefault();
      trackEl.classList.add("drag-over");
    });
    trackEl.addEventListener("dragleave", () => {
      trackEl.classList.remove("drag-over");
    });
    trackEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      trackEl.classList.remove("drag-over");
      const dropTime = timeFromClientX(e.clientX);
      const mediaPath = e.dataTransfer && e.dataTransfer.getData("application/x-corru-media");
      if (mediaPath) {
        if (trackType === "v1") addV1Clip(mediaPath);
        else if (trackType === "v2") addV2Clip(mediaPath, dropTime);
        else if (trackType === "a1") addA1Clip(mediaPath, dropTime);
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
  }

  function renderA1Inspector(clip) {
    const idx = state.a1.findIndex((c) => c.id === clip.id) + 1;
    $("a1-inspector-label").textContent = `A1 #${idx} \u00B7 ${clip.name}`;
    $("a1-start-input").value = String(clip.timeline_start);
    $("a1-in-input").value = String(clip.in_sec);
    $("a1-out-input").value = String(clip.out_sec);
    $("a1-speed-input").value = String(clip.speed);
    $("a1-volume-input").value = String(clip.volume);
    $("a1-reverse-input").checked = Boolean(clip.reverse);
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
    if (!seg) return;
    const idx = state.segments.slice().sort((a, b) => a.start - b.start).findIndex((s) => s.id === seg.id) + 1;
    $("fx-inspector-label").textContent = `FX Seg #${idx}`;
    $("fx-seg-start").value = String(seg.start);
    $("fx-seg-end").value = String(seg.end);
    $("fx-seg-clean").checked = seg.mode === "none";
  }

  function renderInspector() {
    $("inspector-empty").classList.add("hidden");
    $("v1-inspector").classList.add("hidden");
    $("v2-inspector").classList.add("hidden");
    $("a1-inspector").classList.add("hidden");
    $("seam-inspector").classList.add("hidden");
    $("fx-inspector").classList.add("hidden");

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
    } else if (type === "a1") {
      const c = state.a1.find((x) => x.id === id);
      if (c) {
        $("a1-inspector").classList.remove("hidden");
        renderA1Inspector(c);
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
      c.in_sec = round2(clamp(Number($("v1-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("v1-out-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.out_sec = round2(clamp(Number($("v1-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("v1-speed-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.speed = round2(clamp(Number($("v1-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("v1-repeat-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.repeat = clamp(Math.round(Number($("v1-repeat-input").value) || 1), 1, 12);
      renderAll();
    });
    $("v1-volume-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.volume = round2(clamp(Number($("v1-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("v1-reverse-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.reverse = $("v1-reverse-input").checked;
      renderAll();
    });
    $("v1-pingpong-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.pingpong = $("v1-pingpong-input").checked;
      renderAll();
    });
    $("v1-fliph-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.flip_h = $("v1-fliph-input").checked;
      renderAll();
    });
    $("v1-flipv-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.flip_v = $("v1-flipv-input").checked;
      renderAll();
    });
    $("v1-mute-input").addEventListener("change", () => {
      const c = getV1();
      if (!c) return;
      c.mute = $("v1-mute-input").checked;
      renderAll();
    });
    $("v1-move-left-btn").addEventListener("click", () => {
      const idx = state.v1.findIndex((c) => c.id === state.selection.id);
      if (idx > 0) {
        [state.v1[idx - 1], state.v1[idx]] = [state.v1[idx], state.v1[idx - 1]];
        renderAll();
      }
    });
    $("v1-move-right-btn").addEventListener("click", () => {
      const idx = state.v1.findIndex((c) => c.id === state.selection.id);
      if (idx >= 0 && idx < state.v1.length - 1) {
        [state.v1[idx], state.v1[idx + 1]] = [state.v1[idx + 1], state.v1[idx]];
        renderAll();
      }
    });
    $("v1-dup-btn").addEventListener("click", duplicateSelected);
    $("v1-ytp-btn").addEventListener("click", () => autoYtpChop(state.selection.id));
    $("v1-delete-btn").addEventListener("click", deleteSelected);

    // V2
    const getV2 = () => (state.selection.type === "v2" ? state.v2.find((c) => c.id === state.selection.id) : null);
    $("v2-start-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.timeline_start = round2(Math.max(0, Number($("v2-start-input").value) || 0));
      renderAll();
    });
    $("v2-in-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.in_sec = round2(clamp(Number($("v2-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("v2-out-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.out_sec = round2(clamp(Number($("v2-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("v2-blend-select").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.blend = $("v2-blend-select").value;
      renderAll();
    });
    $("v2-opacity-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.opacity = round2(clamp(Number($("v2-opacity-input").value) || 0, 0, 1));
      renderAll();
    });
    $("v2-scale-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.scale = round2(clamp(Number($("v2-scale-input").value) || 1, 0.1, 2));
      renderAll();
    });
    $("v2-x-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.x = round2(clamp(Number($("v2-x-input").value) ?? 0.5, 0, 1));
      renderAll();
    });
    $("v2-y-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.y = round2(clamp(Number($("v2-y-input").value) ?? 0.5, 0, 1));
      renderAll();
    });
    $("v2-speed-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.speed = round2(clamp(Number($("v2-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("v2-volume-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.volume = round2(clamp(Number($("v2-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("v2-reverse-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.reverse = $("v2-reverse-input").checked;
      renderAll();
    });
    $("v2-fliph-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.flip_h = $("v2-fliph-input").checked;
      renderAll();
    });
    $("v2-flipv-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.flip_v = $("v2-flipv-input").checked;
      renderAll();
    });
    $("v2-mute-input").addEventListener("change", () => {
      const c = getV2();
      if (!c) return;
      c.mute = $("v2-mute-input").checked;
      renderAll();
    });
    $("v2-dup-btn").addEventListener("click", duplicateSelected);
    $("v2-delete-btn").addEventListener("click", deleteSelected);

    // A1
    const getA1 = () => (state.selection.type === "a1" ? state.a1.find((c) => c.id === state.selection.id) : null);
    $("a1-start-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.timeline_start = round2(Math.max(0, Number($("a1-start-input").value) || 0));
      renderAll();
    });
    $("a1-in-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.in_sec = round2(clamp(Number($("a1-in-input").value) || 0, 0, c.out_sec - MIN_CLIP_LEN));
      renderAll();
    });
    $("a1-out-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.out_sec = round2(clamp(Number($("a1-out-input").value) || c.maxDur, c.in_sec + MIN_CLIP_LEN, c.maxDur));
      renderAll();
    });
    $("a1-speed-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.speed = round2(clamp(Number($("a1-speed-input").value) || 1, 0.25, 4.0));
      renderAll();
    });
    $("a1-volume-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.volume = round2(clamp(Number($("a1-volume-input").value) || 0, 0, 4.0));
      renderAll();
    });
    $("a1-reverse-input").addEventListener("change", () => {
      const c = getA1();
      if (!c) return;
      c.reverse = $("a1-reverse-input").checked;
      renderAll();
    });
    $("a1-dup-btn").addEventListener("click", duplicateSelected);
    $("a1-delete-btn").addEventListener("click", deleteSelected);

    // Seam
    $("seam-mosh-toggle").addEventListener("change", () => {
      if (state.selection.type !== "seam") return;
      const c = state.v1.find((x) => x.id === state.selection.id);
      if (!c) return;
      c.mosh_after = $("seam-mosh-toggle").checked;
      renderTimeline();
    });
    $("seam-bloom-slider").addEventListener("input", () => {
      if (state.selection.type !== "seam") return;
      const c = state.v1.find((x) => x.id === state.selection.id);
      if (!c) return;
      c.bloom = Number($("seam-bloom-slider").value);
      $("seam-bloom-val").textContent = c.bloom.toFixed(2);
      updateRangePct($("seam-bloom-slider"));
    });

    // FX Segment
    $("fx-seg-start").addEventListener("change", () => {
      const s = getSelectedFxSegment();
      if (!s) return;
      s.start = round2(clamp(Number($("fx-seg-start").value) || 0, 0, s.end - MIN_SEG_LEN));
      renderAll();
    });
    $("fx-seg-end").addEventListener("change", () => {
      const s = getSelectedFxSegment();
      if (!s) return;
      s.end = round2(clamp(Number($("fx-seg-end").value) || getTimelineDuration(), s.start + MIN_SEG_LEN, getTimelineDuration()));
      renderAll();
    });
    $("fx-seg-clean").addEventListener("change", () => {
      const s = getSelectedFxSegment();
      if (!s) return;
      s.mode = $("fx-seg-clean").checked ? "none" : "custom";
      renderAll();
    });
    $("fx-delete-btn").addEventListener("click", deleteSelected);
  }

  function renderAll() {
    renderMediaBin();
    renderTimeline();
    renderInspector();
    updateHooksTargetUI();
  }

  // --- Backend API ---

  async function loadState(selectedInput) {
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

    if (state.v1.length === 0 && state.v2.length === 0 && state.a1.length === 0 && state.inputs.length > 0) {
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
    if (!file) return;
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
      await loadState(data.path);
      const probedDur = Number(data.probe && data.probe.format && data.probe.format.duration) || 0;
      if (targetTrack === "v2") {
        addV2Clip(data.path, dropTime, probedDur);
      } else if (targetTrack === "a1") {
        addA1Clip(data.path, dropTime, probedDur);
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

  function setTranscodeProgress(visible, progress = 0, stage = "preparing") {
    const bar = $("transcode-progress");
    const fill = $("transcode-progress-fill");
    const label = $("transcode-progress-label");
    if (!bar || !fill || !label) return;
    const pct = clamp(Math.round((Number(progress) || 0) * 100), 0, 100);
    bar.classList.toggle("hidden", !visible);
    bar.setAttribute("aria-valuenow", String(pct));
    fill.style.width = `${pct}%`;
    const st = String(stage || "preparing").trim();
    label.textContent = `${st.charAt(0).toUpperCase() + st.slice(1)} ${pct}%`;
  }

  async function runTranscode() {
    if (state.v1.length === 0 && state.v2.length === 0 && state.a1.length === 0) return;

    const selectedLibs = getCheckedLibs();
    const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;

    const payload = {
      v1: state.v1.map((c) => ({
        path: c.path,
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
      })),
      a1: state.a1.map((c) => ({
        path: c.path,
        timeline_start: c.timeline_start,
        in_sec: c.in_sec,
        out_sec: c.out_sec,
        speed: c.speed,
        volume: c.volume,
        reverse: Boolean(c.reverse),
      })),
      segments: state.segments
        .slice()
        .sort((a, b) => a.start - b.start)
        .map((s) => ({
          start: s.start,
          end: s.end,
          mode: s.mode === "none" ? "none" : "custom",
          hooks: cloneHooks(s.hooks),
        })),
      hooks: cloneHooks(state.globalHooks),
      elf_mode: $("elf-mode-select").value,
      elf_intensity: Number($("elf-intensity-input").value),
      elf_libs: elfLibs,
      seed: Number($("seed-input").value || 42),
      codec: $("codec-select").value,
      use_hooks: $("use-hooks-input").checked,
      preset: $("preset-select").value || null,
    };

    setBusy(true, "transcoding");
    setTranscodeProgress(true, 0, "preparing");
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
        setTranscodeProgress(true, job.progress, job.stage);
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
      setTranscodeProgress(false, 0, "preparing");
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("upload-btn").disabled = false;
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

  function setupTransportAndVideos() {
    const srcVid = $("source-video");
    const outVid = $("output-video");

    srcVid.addEventListener("loadedmetadata", () => {
      if (state.pendingSeekOffset !== null) {
        srcVid.currentTime = clamp(state.pendingSeekOffset, 0, srcVid.duration || state.pendingSeekOffset);
        state.pendingSeekOffset = null;
        if (state.pendingAutoPlay) {
          state.pendingAutoPlay = false;
          srcVid.play().catch(() => {});
        }
      }
    });

    srcVid.addEventListener("play", () => {
      $("transport-play-btn").textContent = "Pause";
      if (state.syncAB && outVid.src && outVid.paused) outVid.play().catch(() => {});
    });
    srcVid.addEventListener("pause", () => {
      $("transport-play-btn").textContent = "Play";
      if (state.syncAB && !outVid.paused) outVid.pause();
    });
    srcVid.addEventListener("timeupdate", () => {
      const hit = getV1ClipAtTime(state.playheadSec);
      if (!srcVid.paused && hit) {
        const win = getV1ClipWindow(hit.clip.id);
        if (win) {
          const local = (srcVid.currentTime - hit.clip.in_sec) / (hit.clip.speed || 1);
          state.playheadSec = clamp(win.start + local, 0, getTimelineDuration());
          updatePlayheadUI();
        }
      }
    });

    $("transport-play-btn").addEventListener("click", () => {
      if (srcVid.paused) srcVid.play().catch(() => {});
      else srcVid.pause();
    });
    $("transport-step-back-btn").addEventListener("click", () => {
      seekSequenceTo(state.playheadSec - 1 / 30);
    });
    $("transport-step-fwd-btn").addEventListener("click", () => {
      seekSequenceTo(state.playheadSec + 1 / 30);
    });
    $("transport-sync-btn").addEventListener("click", toggleSyncAB);
    $("transport-loop-btn").addEventListener("click", toggleLoop);

    const dropCard = $("source-player-card");
    dropCard.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropCard.classList.add("drag-over");
    });
    dropCard.addEventListener("dragleave", () => dropCard.classList.remove("drag-over"));
    dropCard.addEventListener("drop", async (e) => {
      e.preventDefault();
      dropCard.classList.remove("drag-over");
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) await handleUpload(file, "v1");
    });
  }

  function setupKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        closeAllMenus();
        return;
      }
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      if (e.code === "Space") {
        e.preventDefault();
        const srcVid = $("source-video");
        if (srcVid.paused) srcVid.play().catch(() => {});
        else srcVid.pause();
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        splitFxAtPlayhead();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekSequenceTo(state.playheadSec - 1 / 30);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekSequenceTo(state.playheadSec + 1 / 30);
      } else if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        deleteSelected();
      }
    });
  }

  async function init() {
    setupMenubar();
    buildHookSliders();
    bindInspectorEvents();
    setupTimelineInteractions();
    setupTransportAndVideos();
    setupKeyboardShortcuts();

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("upload-btn").addEventListener("click", () => $("upload-input").click());
    $("upload-input").addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await handleUpload(file);
      e.target.value = "";
    });

    $("run-transcode-btn").addEventListener("click", runTranscode);

    // Timeline toolbar buttons
    $("nle-add-v1-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addV1Clip(state.selectedMediaPath);
    });
    $("nle-add-v2-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addV2Clip(state.selectedMediaPath, state.playheadSec);
    });
    $("nle-add-a1-btn").addEventListener("click", () => {
      if (state.selectedMediaPath) addA1Clip(state.selectedMediaPath, state.playheadSec);
    });
    $("nle-ytp-chop-btn").addEventListener("click", () => {
      autoYtpChop(state.selection.type === "v1" ? state.selection.id : null);
    });
    $("nle-global-btn").addEventListener("click", () => selectItem(null, null));
    $("hooks-done-btn").addEventListener("click", () => selectItem(null, null));
    $("nle-add-fx-btn").addEventListener("click", addFxSegment);
    $("nle-split-fx-btn").addEventListener("click", splitFxAtPlayhead);
    $("nle-clear-fx-btn").addEventListener("click", () => {
      state.segments = [];
      if (state.selection.type === "fx") state.selection = { type: null, id: null };
      loadHooksIntoUI(state.globalHooks);
      renderAll();
    });

    // Codec & ELF + Hook rack controls
    $("preset-select").addEventListener("change", () => applyPreset($("preset-select").value));
    const elfInt = $("elf-intensity-input");
    updateRangePct(elfInt);
    elfInt.addEventListener("input", () => {
      $("elf-intensity-val").textContent = Number(elfInt.value).toFixed(2);
      updateRangePct(elfInt);
    });

    $("zero-hooks-btn").addEventListener("click", zeroAllHooks);
    $("randomize-btn").addEventListener("click", () => {
      loadHooksIntoUI(buildRandomHooks());
      markSelectedSegmentCustom();
    });
    $("chaos-btn").addEventListener("click", () => {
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
    renderAll();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
