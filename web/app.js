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
      // Ignore storage errors in restricted contexts
    }
  }

  const MIN_SEG_LEN = 0.05;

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
    clips: [],
    selectedClipId: null,
    selectedSeamClipId: null,
    nextClipId: 1,
    segments: [],
    selectedSegmentId: null,
    nextSegmentId: 1,
    playheadSec: 0,
    pendingSeekOffset: null,
    pendingAutoPlay: false,
    syncAB: false,
    loop: false,
  };

  const $ = (id) => document.getElementById(id);

  function setStatus(text, kind = "") {
    const badge = $("status-badge");
    badge.textContent = text;
    badge.className = `status-badge ${kind}`.trim();
  }

  function setBusy(isBusy, label = "idle") {
    state.busy = isBusy;
    $("run-transcode-btn").disabled = isBusy;
    $("reset-btn").disabled = isBusy;
    $("upload-btn").disabled = isBusy;
    setStatus(label, isBusy ? "busy" : "");
  }

  function formatBytes(bytes) {
    if (bytes == null || Number.isNaN(bytes)) return "-";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function updateHookCounts() {
    const counts = { all: 0, video: 0, audio: 0, stream: 0, active: 0 };
    for (const cfg of HOOK_CONFIG) {
      const el = $(`hook-${cfg.key}`);
      const isNonZero = el && Number(el.value) > 0;
      if (isNonZero) {
        counts.all += 1;
        counts.active += 1;
        counts[cfg.group] += 1;
      }
    }
    for (const badge of document.querySelectorAll("#hook-filters .pill-count")) {
      const key = badge.dataset.count;
      badge.textContent = `(${counts[key] ?? 0})`;
    }
  }

  function updateRangePct(input) {
    if (!input) return;
    const min = Number(input.min || 0);
    const max = Number(input.max || 1);
    const val = Number(input.value || 0);
    const pct = max > min ? clamp(((val - min) / (max - min)) * 100, 0, 100) : 0;
    input.style.setProperty("--pct", `${pct.toFixed(2)}%`);
  }

  function getHookLabel(cfg) {
    if (!cfg) return "";
    return state.friendlyNames ? (cfg.label || cfg.key) : cfg.key;
  }

  function getElfModeLabel(mode) {
    return state.friendlyNames ? (ELF_MODE_LABELS[mode] || mode) : mode;
  }

  function getPresetLabel(name) {
    return state.friendlyNames ? (PRESET_LABELS[name] || name) : name;
  }

  function updateFriendlyLabels() {
    const container = $("hook-sliders");
    if (container) {
      for (const row of container.querySelectorAll(".slider-row")) {
        const cfg = HOOK_BY_KEY[row.dataset.key];
        const label = row.querySelector(".slider-head label");
        if (cfg && label) {
          label.textContent = getHookLabel(cfg);
          label.title = `${cfg.key} — ${cfg.desc}`;
        }
      }
    }

    const elfSel = $("elf-mode-select");
    if (elfSel) {
      for (const opt of elfSel.options) {
        opt.textContent = getElfModeLabel(opt.value);
        opt.title = opt.value;
      }
    }

    const presetSel = $("preset-select");
    if (presetSel) {
      for (const opt of presetSel.options) {
        if (opt.value) {
          opt.textContent = getPresetLabel(opt.value);
          opt.title = opt.value;
        }
      }
    }

    renderHelpHooks();
  }

  function applyHookFilter() {
    const filter = state.hookFilter;
    const query = state.hookSearch.trim().toLowerCase();
    const container = $("hook-sliders");
    for (const row of container.querySelectorAll(".slider-row")) {
      const key = row.dataset.key;
      const group = row.dataset.group;
      const input = $(`hook-${key}`);
      const isActive = input && Number(input.value) > 0;
      let visible = true;
      if (filter === "active") {
        visible = isActive;
      } else if (filter !== "all") {
        visible = group === filter;
      }
      if (visible && query) {
        const cfg = HOOK_BY_KEY[key];
        const label = cfg && cfg.label ? cfg.label.toLowerCase() : "";
        visible = key.toLowerCase().includes(query) || label.includes(query);
      }
      row.classList.toggle("hidden", !visible);
    }
  }

  function setHookSliderValue(key, val) {
    const num = Number(val) || 0;
    const input = $(`hook-${key}`);
    const out = $(`val-${key}`);
    if (!input || !out) return;
    input.value = String(num);
    out.textContent = num.toFixed(2);
    updateRangePct(input);
    const row = input.closest(".slider-row");
    if (row) row.classList.toggle("is-active", num > 0);
  }

  function getSelectedSegment() {
    if (state.selectedSegmentId === null) return null;
    return state.segments.find((s) => s.id === state.selectedSegmentId) || null;
  }

  function getActiveTargetHooks() {
    const seg = getSelectedSegment();
    return seg ? seg.hooks : state.globalHooks;
  }

  function countActiveHooks(hooks) {
    let count = 0;
    for (const cfg of HOOK_CONFIG) {
      if (Number(hooks[cfg.key] ?? 0) > 0) count += 1;
    }
    return count;
  }

  function loadHooksIntoUI(hooks, forceDisable = false) {
    const gInt = Number(hooks.intensity ?? 1.0);
    const intensityInput = $("hook-intensity");
    intensityInput.value = String(gInt);
    $("val-intensity").textContent = gInt.toFixed(2);
    updateRangePct(intensityInput);

    for (const cfg of HOOK_CONFIG) {
      setHookSliderValue(cfg.key, hooks[cfg.key] ?? 0);
    }
    const disabled = !$("use-hooks-input").checked || forceDisable;
    $("hook-sliders").classList.toggle("disabled", disabled);
    updateHookCounts();
    applyHookFilter();
  }

  function markSelectedSegmentCustom() {
    const seg = getSelectedSegment();
    if (!seg) return false;
    seg.mode = "custom";
    seg.label = "custom";
    return true;
  }

  function zeroAllHooks() {
    const target = getActiveTargetHooks();
    for (const cfg of HOOK_CONFIG) {
      target[cfg.key] = 0;
      setHookSliderValue(cfg.key, 0);
    }
    updateHookCounts();
    applyHookFilter();
    if (markSelectedSegmentCustom()) {
      renderTimeline();
      renderInspector();
    }
  }

  function buildHookSliders() {
    const container = $("hook-sliders");
    const intensityInput = $("hook-intensity");
    updateRangePct(intensityInput);
    intensityInput.addEventListener("input", () => {
      const num = Number(intensityInput.value);
      $("val-intensity").textContent = num.toFixed(2);
      updateRangePct(intensityInput);
      getActiveTargetHooks().intensity = num;
      if (markSelectedSegmentCustom()) {
        renderTimeline();
      }
    });
    intensityInput.addEventListener("dblclick", () => {
      intensityInput.value = "1.0";
      $("val-intensity").textContent = "1.00";
      updateRangePct(intensityInput);
      getActiveTargetHooks().intensity = 1.0;
      if (markSelectedSegmentCustom()) {
        renderTimeline();
      }
    });

    for (const cfg of HOOK_CONFIG) {
      const row = document.createElement("div");
      row.className = "slider-row";
      row.dataset.group = cfg.group;
      row.dataset.key = cfg.key;

      const head = document.createElement("div");
      head.className = "slider-head";

      const label = document.createElement("label");
      label.htmlFor = `hook-${cfg.key}`;
      label.textContent = getHookLabel(cfg);
      label.title = `${cfg.key} — ${cfg.desc}`;

      const out = document.createElement("output");
      out.id = `val-${cfg.key}`;
      out.textContent = "0.00";

      head.append(label, out);

      const input = document.createElement("input");
      input.type = "range";
      input.id = `hook-${cfg.key}`;
      input.dataset.hook = cfg.key;
      input.min = "0";
      input.max = String(cfg.max);
      input.step = "0.01";
      input.value = "0";
      updateRangePct(input);

      const applyHookChange = (num) => {
        out.textContent = num.toFixed(2);
        updateRangePct(input);
        row.classList.toggle("is-active", num > 0);
        getActiveTargetHooks()[cfg.key] = num;
        updateHookCounts();
        applyHookFilter();
        if (markSelectedSegmentCustom()) {
          renderTimeline();
        }
      };

      input.addEventListener("input", () => applyHookChange(Number(input.value)));
      input.addEventListener("dblclick", () => {
        input.value = "0";
        applyHookChange(0);
      });

      row.append(head, input);
      container.appendChild(row);
    }

    $("use-hooks-input").addEventListener("change", () => {
      const seg = getSelectedSegment();
      const disabled = !$("use-hooks-input").checked || Boolean(seg && seg.mode === "none");
      container.classList.toggle("disabled", disabled);
    });

    $("zero-hooks-btn").addEventListener("click", zeroAllHooks);

    for (const pill of document.querySelectorAll("#hook-filters .filter-pill")) {
      pill.addEventListener("click", () => {
        state.hookFilter = pill.dataset.filter;
        for (const p of document.querySelectorAll("#hook-filters .filter-pill")) {
          p.classList.toggle("active", p === pill);
        }
        applyHookFilter();
      });
    }

    const searchInput = $("hook-search");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        state.hookSearch = searchInput.value;
        applyHookFilter();
      });
    }

    updateHookCounts();
    applyHookFilter();
  }

  function renderLibCheckboxes(containerId, libs) {
    const container = $(containerId);
    container.innerHTML = "";
    for (const lib of libs) {
      const label = document.createElement("label");
      label.className = "check-item";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = lib;
      cb.checked = true;
      const span = document.createElement("span");
      span.textContent = lib;
      label.append(cb, span);
      container.appendChild(label);
    }
  }

  function getCheckedLibs(containerId) {
    return Array.from($(containerId).querySelectorAll("input[type=checkbox]:checked")).map((el) => el.value);
  }

  function setCheckedLibs(containerId, selected) {
    const useAll = !selected || selected.length === 0;
    for (const cb of $(containerId).querySelectorAll("input[type=checkbox]")) {
      cb.checked = useAll || selected.includes(cb.value);
    }
  }

  function setElfModeValue(modeStr) {
    const sel = $("elf-mode-select");
    if (!Array.from(sel.options).some((opt) => opt.value === modeStr)) {
      const opt = document.createElement("option");
      opt.value = modeStr;
      opt.textContent = getElfModeLabel(modeStr);
      opt.title = modeStr;
      sel.appendChild(opt);
    }
    sel.value = modeStr;
  }

  function applyPreset(name) {
    const preset = state.presets[name];
    if (!preset) return;

    const hooks = preset.hooks || {};
    const nextHooks = {
      intensity: Number(hooks.CORRU_INTENSITY ?? 1.0),
    };
    for (const cfg of HOOK_CONFIG) {
      nextHooks[cfg.key] = Number(hooks[cfg.env] ?? 0);
    }

    const seg = getSelectedSegment();
    if (seg) {
      seg.hooks = nextHooks;
      seg.mode = "custom";
      seg.label = name;
      loadHooksIntoUI(seg.hooks, false);
      renderTimeline();
      renderInspector();
      return;
    }

    const rawMode = preset.elf_mode;
    const modeStr = Array.isArray(rawMode) ? rawMode.join(",") : (rawMode || "none");
    setElfModeValue(modeStr);

    const elfInt = preset.elf_intensity ?? 0.25;
    $("elf-intensity-input").value = String(elfInt);
    $("elf-intensity-val").textContent = Number(elfInt).toFixed(2);
    updateRangePct($("elf-intensity-input"));

    setCheckedLibs("elf-libs-list", preset.elf_libs || []);

    const useHooks = preset.use_hooks !== false;
    $("use-hooks-input").checked = useHooks;

    state.globalHooks = nextHooks;
    loadHooksIntoUI(state.globalHooks, false);
  }

  function getInputMetaByPath(path) {
    if (!path) return null;
    return state.inputs.find((x) => x.path === path) || null;
  }

  function createClipFromInput(path, durationOverride = 0) {
    const meta = getInputMetaByPath(path);
    const probedDur = Number(durationOverride) || (meta && Number(meta.duration)) || 0;
    const fullDuration = probedDur > 0 ? round2(probedDur) : 3.0;
    return {
      id: state.nextClipId++,
      path,
      name: meta ? meta.name : path.split("/").pop() || "clip",
      url: meta ? meta.url : `/${path.replace(/^\/+/, "")}`,
      size: meta ? Number(meta.size) || 0 : 0,
      fullDuration,
      in_sec: 0,
      out_sec: fullDuration,
      mosh_after: false,
      bloom: 0.75,
    };
  }

  function renderMediaBin(selectedPath) {
    const list = $("media-bin-list");
    if (!list) return;

    const candidate = selectedPath || state.selectedMediaPath;
    const valid = candidate && state.inputs.some((item) => item.path === candidate);
    state.selectedMediaPath = valid ? candidate : (state.inputs[0] ? state.inputs[0].path : null);

    list.innerHTML = "";
    for (const item of state.inputs) {
      const chip = document.createElement("div");
      chip.className = "media-item";
      if (item.path === state.selectedMediaPath) {
        chip.classList.add("selected");
      }
      chip.draggable = true;
      chip.dataset.path = item.path;
      chip.title = `${item.name} (${formatBytes(item.size)}) — drag to Clips or click +`;

      const nameEl = document.createElement("span");
      nameEl.className = "media-item-name";
      nameEl.textContent = item.name;

      const durEl = document.createElement("span");
      durEl.className = "media-item-dur";
      durEl.textContent = item.duration != null
        ? `${Number(item.duration).toFixed(1)}s`
        : formatBytes(item.size);

      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "media-item-add";
      addBtn.textContent = "+";
      addBtn.title = `Append ${item.name} to Clips`;
      addBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        state.selectedMediaPath = item.path;
        renderMediaBin(item.path);
        addClipToSequence(item.path);
      });

      let delBtn = null;
      if (item.path.startsWith("samples/uploads/")) {
        delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "media-del-btn";
        delBtn.textContent = "×";
        delBtn.title = "Delete upload";
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          if (state.busy) return;
          try {
            const res = await fetch("/api/media/delete", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ path: item.path }),
            });
            const data = await res.json();
            if (!res.ok || !data.ok) {
              $("log-output").textContent = data.error || "Delete failed";
              setStatus("failed", "err");
              return;
            }
            state.inputs = state.inputs.filter((entry) => entry.path !== item.path);
            state.clips = state.clips.filter((clip) => clip.path !== item.path);
            if (state.selectedClipId !== null && !state.clips.some((clip) => clip.id === state.selectedClipId)) {
              state.selectedClipId = null;
            }
            if (state.selectedSeamClipId !== null && !state.clips.some((clip) => clip.id === state.selectedSeamClipId)) {
              state.selectedSeamClipId = null;
            }
            if (state.selectedMediaPath === item.path) {
              state.selectedMediaPath = state.inputs[0] ? state.inputs[0].path : null;
            }
            if (state.clips.length === 0 && state.inputs[0]) {
              state.clips.push(createClipFromInput(state.inputs[0].path));
            }
            renderMediaBin(state.selectedMediaPath);
          } catch (err) {
            $("log-output").textContent = String(err);
            setStatus("error", "err");
          }
        });
      }

      chip.addEventListener("click", () => {
        state.selectedMediaPath = item.path;
        for (const el of list.querySelectorAll(".media-item")) {
          el.classList.toggle("selected", el.dataset.path === item.path);
        }
      });

      chip.addEventListener("dblclick", () => {
        state.selectedMediaPath = item.path;
        addClipToSequence(item.path);
      });

      chip.addEventListener("dragstart", (e) => {
        if (!e.dataTransfer) return;
        e.dataTransfer.setData("application/x-corru-media", item.path);
        e.dataTransfer.setData("text/plain", item.path);
        e.dataTransfer.effectAllowed = "copy";
      });

      if (delBtn) {
        chip.append(nameEl, durEl, addBtn, delBtn);
      } else {
        chip.append(nameEl, durEl, addBtn);
      }
      list.appendChild(chip);
    }

    if (state.clips.length === 0 && state.selectedMediaPath) {
      state.clips.push(createClipFromInput(state.selectedMediaPath));
    }
    renderSequence();
    syncSourcePreviewToPlayhead(false);
  }

  function replaceSingleUntrimmedClip(path) {
    if (!path) return;
    let changed = false;
    if (state.clips.length === 0) {
      state.clips.push(createClipFromInput(path));
      changed = true;
    } else if (state.clips.length === 1) {
      const only = state.clips[0];
      const untrimmed = only.in_sec <= 0.01 && Math.abs(only.out_sec - only.fullDuration) <= 0.02;
      if (untrimmed) {
        const nextClip = createClipFromInput(path);
        nextClip.id = only.id;
        state.clips[0] = nextClip;
        changed = true;
      }
    }
    if (changed) {
      state.segments = [];
      state.selectedSegmentId = null;
      state.playheadSec = 0;
      loadHooksIntoUI(state.globalHooks, false);
    }
    renderSequence();
    syncSourcePreviewToPlayhead(false);
  }

  function switchTab(tabName) {
    for (const btn of document.querySelectorAll(".tab")) {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    }
    for (const panel of document.querySelectorAll(".tab-content")) {
      panel.classList.toggle("active", panel.id === `tab-${tabName}`);
    }
  }

  async function loadState(selectedInput) {
    const res = await fetch("/api/state");
    const data = await res.json();
    state.presets = data.presets || {};
    state.inputs = data.inputs || [];
    state.elfModes = data.elf_modes || [];
    state.libs = data.libs || [];

    const presetSel = $("preset-select");
    const currentPreset = presetSel.value;
    presetSel.innerHTML = '<option value="">-- custom --</option>';
    for (const name of Object.keys(state.presets)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = getPresetLabel(name);
      opt.title = name;
      presetSel.appendChild(opt);
    }
    if (currentPreset && state.presets[currentPreset]) {
      presetSel.value = currentPreset;
    }

    const elfSel = $("elf-mode-select");
    if (elfSel.options.length === 0) {
      for (const m of state.elfModes) {
        const opt = document.createElement("option");
        opt.value = m;
        opt.textContent = getElfModeLabel(m);
        opt.title = m;
        elfSel.appendChild(opt);
      }
      renderLibCheckboxes("elf-libs-list", state.libs);
      presetSel.value = "";
      setElfModeValue(state.elfModes.includes("none") ? "none" : (state.elfModes[0] || "none"));
      state.globalHooks = createDefaultHooks(1.0);
      loadHooksIntoUI(state.globalHooks, false);
    }

    renderMediaBin(selectedInput);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function totalDuration() {
    const sum = state.clips.reduce((acc, c) => acc + Math.max(0.05, c.out_sec - c.in_sec), 0);
    return sum > 0 ? sum : 3.0;
  }

  function getTimelineDuration() {
    return totalDuration();
  }

  function getSelectedClip() {
    if (state.selectedClipId === null) return null;
    return state.clips.find((c) => c.id === state.selectedClipId) || null;
  }

  function getSelectedSeamClip() {
    if (state.selectedSeamClipId === null) return null;
    const idx = state.clips.findIndex((c) => c.id === state.selectedSeamClipId);
    if (idx < 0 || idx >= state.clips.length - 1) return null;
    return state.clips[idx];
  }

  function getClipWindow(clipId) {
    let cursor = 0;
    for (let i = 0; i < state.clips.length; i += 1) {
      const clip = state.clips[i];
      const dur = Math.max(0.05, clip.out_sec - clip.in_sec);
      const start = cursor;
      const end = cursor + dur;
      if (clip.id === clipId) {
        return { clip, index: i, start, end, dur };
      }
      cursor = end;
    }
    return null;
  }

  function getClipAtTime(t) {
    if (state.clips.length === 0) return null;
    const total = totalDuration();
    const clamped = clamp(t, 0, total);
    let cursor = 0;
    for (let i = 0; i < state.clips.length; i += 1) {
      const clip = state.clips[i];
      const dur = Math.max(0.05, clip.out_sec - clip.in_sec);
      const start = cursor;
      const end = cursor + dur;
      if (clamped <= end + 1e-6 || i === state.clips.length - 1) {
        const localOffset = clamp(clamped - start + clip.in_sec, clip.in_sec, clip.out_sec);
        return { clip, index: i, start, end, localOffset };
      }
      cursor = end;
    }
    return null;
  }

  function syncSourcePreviewToPlayhead(autoPlay = false) {
    const video = $("source-video");
    const meta = $("source-meta");
    const hit = getClipAtTime(state.playheadSec);
    if (!hit) {
      video.removeAttribute("src");
      delete video.dataset.clipPath;
      meta.textContent = "";
      updatePlayheadUI();
      return;
    }

    const { clip, localOffset } = hit;
    meta.textContent = `${clip.name} (${formatBytes(clip.size)})`;

    if (video.dataset.clipPath !== clip.path) {
      state.pendingSeekOffset = localOffset;
      state.pendingAutoPlay = autoPlay;
      video.dataset.clipPath = clip.path;
      video.src = clip.url;
    } else if (video.readyState >= 1) {
      if (Math.abs((video.currentTime || 0) - localOffset) > 0.02) {
        video.currentTime = localOffset;
      }
      if (autoPlay && video.paused) {
        video.play().catch(() => {});
      }
    } else {
      state.pendingSeekOffset = localOffset;
      state.pendingAutoPlay = autoPlay;
    }
    updatePlayheadUI();
  }

  function seekSequenceTo(t, autoPlay = false) {
    const dur = totalDuration();
    state.playheadSec = clamp(t, 0, dur);
    syncSourcePreviewToPlayhead(autoPlay);
  }

  function getSegmentLabel(seg) {
    if (seg.mode === "none") return "Clean";
    if (seg.label && seg.label !== "custom") return seg.label;
    const count = countActiveHooks(seg.hooks);
    return count > 0 ? `${count} hook${count === 1 ? "" : "s"}` : "custom";
  }

  function updateHooksTargetUI() {
    const badge = $("hooks-target-badge");
    const doneBtn = $("hooks-done-btn");
    const globalBtn = $("nle-global-btn");
    const seg = getSelectedSegment();

    if (!seg) {
      badge.textContent = "Editing: Global";
      badge.classList.remove("is-segment");
      doneBtn.classList.add("hidden");
      globalBtn.classList.add("active");
      return;
    }

    const idx = state.segments.indexOf(seg) + 1;
    badge.textContent = `Seg #${idx} (${seg.start.toFixed(2)}–${seg.end.toFixed(2)}s)`;
    badge.classList.add("is-segment");
    doneBtn.classList.remove("hidden");
    globalBtn.classList.remove("active");
  }

  function formatTimecode(sec) {
    const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    const whole = Math.floor(rem);
    const cs = Math.floor((rem - whole + 1e-6) * 100) % 100;
    return `${String(mins).padStart(2, "0")}:${String(whole).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
  }

  function updatePlayheadUI() {
    const dur = totalDuration();
    const t = clamp(state.playheadSec, 0, dur);
    const pct = dur > 0 ? (t / dur) * 100 : 0;
    const tcStr = `${formatTimecode(t)} / ${formatTimecode(dur)}`;
    $("nle-playhead").style.left = `${pct}%`;
    $("nle-playhead-readout").textContent = tcStr;
    const tc = $("transport-timecode");
    if (tc) {
      tc.textContent = tcStr;
    }
  }

  function renderRuler() {
    const ruler = $("nle-ruler");
    const dur = totalDuration();
    ruler.innerHTML = "";

    const targetTicks = 6;
    const rawStep = dur / targetTicks;
    const niceSteps = [0.25, 0.5, 1, 2, 5, 10, 15, 30, 60];
    const step = niceSteps.find((s) => s >= rawStep) || Math.ceil(rawStep);
    const minorStep = step / 4;

    for (let t = 0; t <= dur + 1e-6; t += step) {
      const pct = (t / dur) * 100;
      if (pct <= 99.5) {
        const tick = document.createElement("div");
        tick.className = "nle-tick nle-tick-major";
        tick.style.left = `${pct}%`;
        const lbl = document.createElement("span");
        lbl.className = "nle-tick-label";
        lbl.textContent = `${Number(t.toFixed(2))}s`;
        tick.appendChild(lbl);
        ruler.appendChild(tick);
      }

      for (let m = 1; m < 4; m += 1) {
        const mt = t + minorStep * m;
        if (mt >= dur - 1e-6) break;
        const mpct = (mt / dur) * 100;
        if (mpct > 99.5) break;
        const mtick = document.createElement("div");
        mtick.className = "nle-tick nle-tick-minor";
        mtick.style.left = `${mpct}%`;
        ruler.appendChild(mtick);
      }
    }
  }

  function renderClipsTrack() {
    const track = $("nle-clips-track");
    if (!track) return;
    const dur = totalDuration();
    track.innerHTML = "";

    let cursor = 0;
    state.clips.forEach((clip, idx) => {
      const clipDur = Math.max(0.05, clip.out_sec - clip.in_sec);
      const leftPct = clamp((cursor / dur) * 100, 0, 100);
      const widthPct = clamp((clipDur / dur) * 100, 0, 100 - leftPct);

      const el = document.createElement("div");
      el.className = "nle-clip";
      if (clip.id === state.selectedClipId) {
        el.classList.add("selected");
      }
      el.dataset.id = String(clip.id);
      el.style.left = `${leftPct}%`;
      el.style.width = `${widthPct}%`;
      el.title = `${clip.name} (${clip.in_sec.toFixed(2)}s - ${clip.out_sec.toFixed(2)}s)`;

      const nameEl = document.createElement("span");
      nameEl.className = "nle-clip-name";
      nameEl.textContent = clip.name;

      const durEl = document.createElement("span");
      durEl.className = "nle-clip-dur";
      durEl.textContent = `${clipDur.toFixed(2)}s`;

      el.append(nameEl, durEl);
      track.appendChild(el);

      cursor += clipDur;

      if (idx < state.clips.length - 1) {
        const seamPct = clamp((cursor / dur) * 100, 0, 100);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `nle-seam-btn ${clip.mosh_after ? "mosh" : ""}`.trim();
        if (clip.id === state.selectedSeamClipId) {
          btn.classList.add("selected");
        }
        btn.dataset.clipId = String(clip.id);
        btn.style.left = `${seamPct}%`;
        btn.textContent = clip.mosh_after ? "\u26A1" : "\u2702";
        btn.title = clip.mosh_after
          ? `Datamosh Cut (Bloom ${clip.bloom.toFixed(2)})`
          : "Clean Cut";
        track.appendChild(btn);
      }
    });
  }

  function renderClipInspector() {
    const insp = $("clip-inspector");
    if (!insp) return;
    const clip = getSelectedClip();
    if (!clip) {
      insp.classList.add("hidden");
      return;
    }
    const idx = state.clips.indexOf(clip);
    insp.classList.remove("hidden");
    $("clip-inspector-label").textContent = `Clip #${idx + 1}: ${clip.name}`;
    const inEl = $("clip-in-input");
    const outEl = $("clip-out-input");
    inEl.min = "0";
    inEl.max = Math.max(0, clip.out_sec - 0.05).toFixed(2);
    inEl.value = clip.in_sec.toFixed(2);
    outEl.min = Math.min(clip.fullDuration, clip.in_sec + 0.05).toFixed(2);
    outEl.max = clip.fullDuration.toFixed(2);
    outEl.value = clip.out_sec.toFixed(2);
    $("clip-move-left-btn").disabled = idx <= 0;
    $("clip-move-right-btn").disabled = idx >= state.clips.length - 1;
    $("clip-delete-btn").disabled = state.clips.length <= 1;
  }

  function renderSeamInspector() {
    const insp = $("seam-inspector");
    if (!insp) return;
    const clip = getSelectedSeamClip();
    if (!clip) {
      insp.classList.add("hidden");
      return;
    }
    const idx = state.clips.indexOf(clip);
    insp.classList.remove("hidden");
    $("seam-inspector-label").textContent = `Cut #${idx + 1} \u2192 #${idx + 2}`;
    $("seam-mosh-toggle").checked = Boolean(clip.mosh_after);
    const slider = $("seam-bloom-slider");
    slider.value = String(clip.bloom);
    $("seam-bloom-val").textContent = Number(clip.bloom).toFixed(2);
    updateRangePct(slider);
  }

  function renderInspector() {
    const insp = $("nle-inspector");
    const seg = getSelectedSegment();
    if (!seg) {
      insp.classList.add("hidden");
      return;
    }
    const idx = state.segments.indexOf(seg) + 1;
    const dur = totalDuration();
    const { prevEnd, nextStart } = getNeighborBounds(seg, dur);
    insp.classList.remove("hidden");
    $("nle-inspector-label").textContent = `Seg #${idx}`;
    const startInput = $("nle-seg-start");
    const endInput = $("nle-seg-end");
    startInput.min = prevEnd.toFixed(2);
    startInput.max = Math.max(prevEnd, seg.end - MIN_SEG_LEN).toFixed(2);
    startInput.value = seg.start.toFixed(2);
    endInput.min = Math.min(nextStart, seg.start + MIN_SEG_LEN).toFixed(2);
    endInput.max = nextStart.toFixed(2);
    endInput.value = seg.end.toFixed(2);
    $("nle-seg-clean").checked = seg.mode === "none";
  }

  function renderTimeline() {
    const track = $("nle-track");
    const dur = totalDuration();
    track.innerHTML = "";

    for (const seg of state.segments) {
      const leftPct = clamp((seg.start / dur) * 100, 0, 100);
      const widthPct = clamp(((seg.end - seg.start) / dur) * 100, 0, 100 - leftPct);

      const el = document.createElement("div");
      el.className = `nle-segment ${seg.mode === "none" ? "clean" : "corrupt"}`;
      if (seg.id === state.selectedSegmentId) {
        el.classList.add("selected");
      }
      el.dataset.id = String(seg.id);
      el.style.left = `${leftPct}%`;
      el.style.width = `${widthPct}%`;

      const handleL = document.createElement("div");
      handleL.className = "nle-handle nle-handle-l";
      handleL.dataset.action = "resize-l";

      const label = document.createElement("span");
      label.className = "nle-seg-label";
      label.textContent = getSegmentLabel(seg);

      const handleR = document.createElement("div");
      handleR.className = "nle-handle nle-handle-r";
      handleR.dataset.action = "resize-r";

      el.append(handleL, label, handleR);
      track.appendChild(el);
    }

    updatePlayheadUI();
  }

  function clampSegmentsToDuration() {
    const dur = totalDuration();
    const next = [];
    let droppedSelected = false;
    for (const seg of state.segments) {
      const start = round2(clamp(seg.start, 0, dur));
      const end = round2(clamp(seg.end, 0, dur));
      if (end - start < MIN_SEG_LEN) {
        if (state.selectedSegmentId === seg.id) {
          droppedSelected = true;
        }
        continue;
      }
      seg.start = start;
      seg.end = end;
      next.push(seg);
    }
    state.segments = next;
    if (droppedSelected) {
      state.selectedSegmentId = null;
      loadHooksIntoUI(state.globalHooks, false);
    }
  }

  function renderSequence() {
    clampSegmentsToDuration();
    const dur = totalDuration();
    state.playheadSec = clamp(state.playheadSec, 0, dur);
    renderRuler();
    renderClipsTrack();
    renderTimeline();
    renderClipInspector();
    renderSeamInspector();
    renderInspector();
    updateHooksTargetUI();
  }

  function selectClip(id) {
    const found = id === null ? null : state.clips.find((c) => c.id === id) || null;
    state.selectedClipId = found ? found.id : null;
    state.selectedSeamClipId = null;
    state.selectedSegmentId = null;
    loadHooksIntoUI(state.globalHooks, false);
    if (found) {
      const win = getClipWindow(found.id);
      if (win) {
        state.playheadSec = win.start;
        syncSourcePreviewToPlayhead(false);
      }
    }
    renderSequence();
  }

  function selectSeam(clipId) {
    const idx = state.clips.findIndex((c) => c.id === clipId);
    const found = idx >= 0 && idx < state.clips.length - 1 ? state.clips[idx] : null;
    state.selectedSeamClipId = found ? found.id : null;
    state.selectedClipId = null;
    state.selectedSegmentId = null;
    loadHooksIntoUI(state.globalHooks, false);
    renderSequence();
  }

  function selectSegment(id) {
    const found = id === null ? null : state.segments.find((s) => s.id === id) || null;
    state.selectedSegmentId = found ? found.id : null;
    state.selectedClipId = null;
    state.selectedSeamClipId = null;
    if (found) {
      loadHooksIntoUI(found.hooks, found.mode === "none");
    } else {
      loadHooksIntoUI(state.globalHooks, false);
    }
    renderSequence();
  }

  function addClipToSequence(path, durationOverride = 0) {
    if (!path) return;
    const clip = createClipFromInput(path, durationOverride);
    state.clips.push(clip);
    selectClip(clip.id);
  }

  function sortSegments() {
    state.segments.sort((a, b) => a.start - b.start || a.id - b.id);
  }

  function getNeighborBounds(seg, dur) {
    sortSegments();
    const idx = state.segments.indexOf(seg);
    const prevEnd = idx > 0 ? state.segments[idx - 1].end : 0;
    const nextStart = idx >= 0 && idx < state.segments.length - 1 ? state.segments[idx + 1].start : dur;
    return { prevEnd, nextStart };
  }

  function findFreeGaps(dur) {
    const sorted = state.segments.slice().sort((a, b) => a.start - b.start);
    const gaps = [];
    let cursor = 0;
    for (const s of sorted) {
      if (s.start >= cursor + MIN_SEG_LEN) {
        gaps.push([cursor, s.start]);
      }
      cursor = Math.max(cursor, s.end);
    }
    if (dur >= cursor + MIN_SEG_LEN) {
      gaps.push([cursor, dur]);
    }
    return gaps;
  }

  function addSegment() {
    const dur = totalDuration();
    const t = clamp(state.playheadSec, 0, dur);
    const gaps = findFreeGaps(dur);

    if (gaps.length === 0) {
      const longest = state.segments
        .filter((s) => s.end - s.start >= 2 * MIN_SEG_LEN)
        .sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
      if (!longest) return;
      const mid = round2((longest.start + longest.end) / 2);
      const right = {
        id: state.nextSegmentId++,
        start: mid,
        end: longest.end,
        mode: longest.mode,
        label: longest.label,
        hooks: cloneHooks(longest.hooks),
      };
      longest.end = mid;
      state.segments.push(right);
      sortSegments();
      selectSegment(right.id);
      return;
    }

    const defaultLen = Math.max(0.5, dur * 0.25);
    const containing = gaps.find(([gs, ge]) => t >= gs && t <= ge);
    let start;
    let end;
    if (containing) {
      const [gs, ge] = containing;
      const segLen = Math.min(ge - gs, defaultLen);
      start = round2(clamp(t, gs, ge - segLen));
      end = round2(Math.min(ge, start + segLen));
      if (end < start + MIN_SEG_LEN) end = round2(ge);
    } else {
      const largest = gaps.reduce((best, g) => ((g[1] - g[0]) > (best[1] - best[0]) ? g : best), gaps[0]);
      start = round2(largest[0]);
      end = round2(Math.min(largest[1], start + defaultLen));
      if (end < start + MIN_SEG_LEN) end = round2(largest[1]);
    }

    const seg = {
      id: state.nextSegmentId++,
      start,
      end,
      mode: "custom",
      label: "custom",
      hooks: cloneHooks(state.globalHooks),
    };
    state.segments.push(seg);
    sortSegments();
    selectSegment(seg.id);
  }

  function splitAtPlayhead() {
    const dur = totalDuration();
    const t = round2(clamp(state.playheadSec, 0, dur));

    const target = state.segments.find((s) => t >= s.start + MIN_SEG_LEN && t <= s.end - MIN_SEG_LEN);
    if (target) {
      const right = {
        id: state.nextSegmentId++,
        start: t,
        end: target.end,
        mode: target.mode,
        label: target.label,
        hooks: cloneHooks(target.hooks),
      };
      target.end = t;
      state.segments.push(right);
      sortSegments();
      selectSegment(right.id);
      return;
    }

    const insideSeg = state.segments.find((s) => t > s.start && t < s.end);
    if (insideSeg) {
      if (insideSeg.end - insideSeg.start < 2 * MIN_SEG_LEN) return;
      const splitT = round2(clamp(t, insideSeg.start + MIN_SEG_LEN, insideSeg.end - MIN_SEG_LEN));
      const right = {
        id: state.nextSegmentId++,
        start: splitT,
        end: insideSeg.end,
        mode: insideSeg.mode,
        label: insideSeg.label,
        hooks: cloneHooks(insideSeg.hooks),
      };
      insideSeg.end = splitT;
      state.segments.push(right);
      sortSegments();
      selectSegment(right.id);
      return;
    }

    sortSegments();
    const prevSeg = [...state.segments].reverse().find((s) => s.end <= t + 1e-6);
    const nextSeg = state.segments.find((s) => s.start >= t - 1e-6);
    const gapStart = prevSeg ? prevSeg.end : 0;
    const gapEnd = nextSeg ? nextSeg.start : dur;
    if (gapEnd - gapStart < MIN_SEG_LEN) return;

    const defaultLen = Math.max(0.5, dur * 0.25);
    const segLen = Math.min(gapEnd - gapStart, defaultLen);

    let segStart;
    let segEnd;
    if (t - gapStart < MIN_SEG_LEN) {
      segStart = round2(gapStart);
      segEnd = round2(Math.min(gapEnd, gapStart + segLen));
    } else if (gapEnd - t < MIN_SEG_LEN) {
      segEnd = round2(gapEnd);
      segStart = round2(Math.max(gapStart, gapEnd - segLen));
    } else {
      segStart = round2(gapStart);
      segEnd = round2(t);
    }

    const seg = {
      id: state.nextSegmentId++,
      start: segStart,
      end: segEnd,
      mode: "custom",
      label: "custom",
      hooks: cloneHooks(state.globalHooks),
    };
    state.segments.push(seg);
    sortSegments();
    selectSegment(seg.id);
  }

  function clearSegments() {
    state.segments = [];
    selectSegment(null);
  }

  function deleteSelectedSegment() {
    const seg = getSelectedSegment();
    if (!seg) return;
    state.segments = state.segments.filter((s) => s.id !== seg.id);
    selectSegment(null);
  }

  function setupTimelineInteractions() {
    const video = $("source-video");
    const ruler = $("nle-ruler");
    const clipsTrack = $("nle-clips-track");
    const track = $("nle-track");

    const onMetadataReady = () => {
      const loadedPath = video.dataset.clipPath;
      if (loadedPath && Number.isFinite(video.duration) && video.duration > 0) {
        const probed = round2(video.duration);
        let changed = false;
        for (const c of state.clips) {
          if (c.path === loadedPath && c.fullDuration !== probed) {
            const wasUntrimmed = Math.abs(c.out_sec - c.fullDuration) <= 0.05;
            c.fullDuration = probed;
            if (wasUntrimmed || c.out_sec > probed) {
              c.out_sec = probed;
            }
            if (c.in_sec >= c.out_sec) {
              c.in_sec = Math.max(0, round2(c.out_sec - 0.1));
            }
            changed = true;
          }
        }
        if (changed) {
          renderSequence();
        }
      }

      if (state.pendingSeekOffset !== null) {
        const maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : state.pendingSeekOffset;
        video.currentTime = clamp(state.pendingSeekOffset, 0, maxT);
        state.pendingSeekOffset = null;
      }
      if (state.pendingAutoPlay) {
        state.pendingAutoPlay = false;
        video.play().catch(() => {});
      }
      updatePlayheadUI();
    };

    video.addEventListener("loadedmetadata", onMetadataReady);
    video.addEventListener("durationchange", updatePlayheadUI);
    video.addEventListener("timeupdate", () => {
      const hit = getClipAtTime(state.playheadSec);
      if (hit && video.dataset.clipPath === hit.clip.path && Number.isFinite(video.currentTime)) {
        const localClamped = clamp(video.currentTime, hit.clip.in_sec, hit.clip.out_sec);
        state.playheadSec = hit.start + (localClamped - hit.clip.in_sec);
        if (!video.paused && video.currentTime >= hit.clip.out_sec - 0.04) {
          if (hit.index < state.clips.length - 1) {
            seekSequenceTo(hit.end + 0.001, true);
            return;
          }
          if (state.loop) {
            seekSequenceTo(0, true);
            return;
          }
          video.pause();
        }
      }
      updatePlayheadUI();
    });

    const seekFromClientX = (clientX) => {
      const rect = ruler.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      seekSequenceTo(frac * totalDuration(), false);
    };

    ruler.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      seekFromClientX(e.clientX);
      const onMove = (ev) => seekFromClientX(ev.clientX);
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    clipsTrack.addEventListener("click", (e) => {
      const seamBtn = e.target.closest(".nle-seam-btn");
      if (seamBtn) {
        e.stopPropagation();
        const clipId = Number(seamBtn.dataset.clipId);
        const clip = state.clips.find((c) => c.id === clipId);
        if (clip) {
          clip.mosh_after = !clip.mosh_after;
          selectSeam(clipId);
        }
        return;
      }

      const clipEl = e.target.closest(".nle-clip");
      if (clipEl) {
        selectClip(Number(clipEl.dataset.id));
        return;
      }

      seekFromClientX(e.clientX);
    });

    track.addEventListener("pointerdown", (e) => {
      const segEl = e.target.closest(".nle-segment");
      if (!segEl) {
        seekFromClientX(e.clientX);
        return;
      }

      e.preventDefault();
      const id = Number(segEl.dataset.id);
      selectSegment(id);
      const seg = getSelectedSegment();
      if (!seg) return;

      const handleEl = e.target.closest(".nle-handle");
      const mode = handleEl ? handleEl.dataset.action : "move";
      const startX = e.clientX;
      const origStart = seg.start;
      const origEnd = seg.end;
      const dur = totalDuration();
      const trackWidth = track.getBoundingClientRect().width || 1;
      const { prevEnd, nextStart } = getNeighborBounds(seg, dur);

      const onMove = (ev) => {
        const dt = ((ev.clientX - startX) / trackWidth) * dur;
        const playheadTime = clamp(state.playheadSec, 0, dur);
        const snapThreshold = dur * 0.015;
        if (mode === "resize-l") {
          let nextStart = round2(clamp(origStart + dt, prevEnd, origEnd - MIN_SEG_LEN));
          if (Math.abs(nextStart - playheadTime) <= snapThreshold && playheadTime >= prevEnd && playheadTime <= origEnd - MIN_SEG_LEN) {
            nextStart = round2(playheadTime);
          }
          seg.start = nextStart;
        } else if (mode === "resize-r") {
          let nextEnd = round2(clamp(origEnd + dt, origStart + MIN_SEG_LEN, nextStart));
          if (Math.abs(nextEnd - playheadTime) <= snapThreshold && playheadTime >= origStart + MIN_SEG_LEN && playheadTime <= nextStart) {
            nextEnd = round2(playheadTime);
          }
          seg.end = nextEnd;
        } else {
          const len = origEnd - origStart;
          const maxStart = Math.max(prevEnd, nextStart - len);
          let nextSegStart = round2(clamp(origStart + dt, prevEnd, maxStart));
          if (Math.abs(nextSegStart - playheadTime) <= snapThreshold && playheadTime >= prevEnd && playheadTime <= maxStart) {
            nextSegStart = round2(playheadTime);
          } else if (Math.abs(nextSegStart + len - playheadTime) <= snapThreshold && playheadTime - len >= prevEnd && playheadTime - len <= maxStart) {
            nextSegStart = round2(playheadTime - len);
          }
          seg.start = nextSegStart;
          seg.end = round2(Math.min(nextStart, nextSegStart + len));
        }

        const activeEl = track.querySelector(`.nle-segment[data-id="${seg.id}"]`);
        if (activeEl) {
          activeEl.style.left = `${(seg.start / dur) * 100}%`;
          activeEl.style.width = `${((seg.end - seg.start) / dur) * 100}%`;
        }
        renderInspector();
        updateHooksTargetUI();
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        sortSegments();
        renderTimeline();
        renderInspector();
        updateHooksTargetUI();
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    });

    $("nle-add-clip-btn").addEventListener("click", () => {
      addClipToSequence(state.selectedMediaPath || (state.inputs[0] && state.inputs[0].path));
    });
    $("nle-global-btn").addEventListener("click", () => selectSegment(null));
    $("hooks-done-btn").addEventListener("click", () => selectSegment(null));
    $("nle-add-btn").addEventListener("click", addSegment);
    $("nle-split-btn").addEventListener("click", splitAtPlayhead);
    $("nle-clear-btn").addEventListener("click", clearSegments);

    $("clip-in-input").addEventListener("change", (e) => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.in_sec = round2(clamp(Number(e.target.value) || 0, 0, clip.out_sec - 0.05));
      renderSequence();
      syncSourcePreviewToPlayhead(false);
    });

    $("clip-out-input").addEventListener("change", (e) => {
      const clip = getSelectedClip();
      if (!clip) return;
      clip.out_sec = round2(clamp(Number(e.target.value) || clip.fullDuration, clip.in_sec + 0.05, clip.fullDuration));
      renderSequence();
      syncSourcePreviewToPlayhead(false);
    });

    $("clip-move-left-btn").addEventListener("click", () => {
      const clip = getSelectedClip();
      if (!clip) return;
      const idx = state.clips.indexOf(clip);
      if (idx <= 0) return;
      [state.clips[idx - 1], state.clips[idx]] = [state.clips[idx], state.clips[idx - 1]];
      renderSequence();
    });

    $("clip-move-right-btn").addEventListener("click", () => {
      const clip = getSelectedClip();
      if (!clip) return;
      const idx = state.clips.indexOf(clip);
      if (idx < 0 || idx >= state.clips.length - 1) return;
      [state.clips[idx], state.clips[idx + 1]] = [state.clips[idx + 1], state.clips[idx]];
      renderSequence();
    });

    $("clip-dup-btn").addEventListener("click", () => {
      const clip = getSelectedClip();
      if (!clip) return;
      const idx = state.clips.indexOf(clip);
      const copy = {
        ...clip,
        id: state.nextClipId++,
        mosh_after: false,
      };
      state.clips.splice(idx + 1, 0, copy);
      selectClip(copy.id);
    });

    $("clip-delete-btn").addEventListener("click", () => {
      const clip = getSelectedClip();
      if (!clip || state.clips.length <= 1) return;
      state.clips = state.clips.filter((c) => c.id !== clip.id);
      state.selectedClipId = null;
      renderSequence();
      syncSourcePreviewToPlayhead(false);
    });

    $("seam-mosh-toggle").addEventListener("change", (e) => {
      const clip = getSelectedSeamClip();
      if (!clip) return;
      clip.mosh_after = Boolean(e.target.checked);
      renderSequence();
    });

    const bloomSlider = $("seam-bloom-slider");
    updateRangePct(bloomSlider);
    bloomSlider.addEventListener("input", () => {
      const clip = getSelectedSeamClip();
      const val = clamp(Number(bloomSlider.value) || 0, 0, 1);
      $("seam-bloom-val").textContent = val.toFixed(2);
      updateRangePct(bloomSlider);
      if (clip) {
        clip.bloom = val;
        renderClipsTrack();
      }
    });

    $("nle-seg-start").addEventListener("change", (e) => {
      const seg = getSelectedSegment();
      if (!seg) return;
      const dur = totalDuration();
      const { prevEnd } = getNeighborBounds(seg, dur);
      seg.start = round2(clamp(Number(e.target.value) || 0, prevEnd, seg.end - MIN_SEG_LEN));
      sortSegments();
      renderTimeline();
      renderInspector();
      updateHooksTargetUI();
    });

    $("nle-seg-end").addEventListener("change", (e) => {
      const seg = getSelectedSegment();
      if (!seg) return;
      const dur = totalDuration();
      const { nextStart } = getNeighborBounds(seg, dur);
      seg.end = round2(clamp(Number(e.target.value) || 0, seg.start + MIN_SEG_LEN, nextStart));
      sortSegments();
      renderTimeline();
      renderInspector();
      updateHooksTargetUI();
    });

    $("nle-seg-clean").addEventListener("change", (e) => {
      const seg = getSelectedSegment();
      if (!seg) return;
      if (e.target.checked) {
        seg.mode = "none";
        seg.label = "Clean";
      } else {
        seg.mode = "custom";
        if (seg.label === "Clean") seg.label = "custom";
      }
      loadHooksIntoUI(seg.hooks, seg.mode === "none");
      renderTimeline();
    });

    $("nle-seg-delete").addEventListener("click", deleteSelectedSegment);

    renderSequence();
  }

  async function handleUpload(file, mode = "replace") {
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
      if (mode === "append") {
        addClipToSequence(data.path, probedDur);
      } else {
        replaceSingleUntrimmedClip(data.path);
      }
      $("log-output").textContent = `Uploaded ${data.filename} (${formatBytes(data.size)})`;
      setStatus("ok", "ok");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      $("run-transcode-btn").disabled = false;
      $("reset-btn").disabled = false;
      $("upload-btn").disabled = false;
      state.busy = false;
    }
  }

  function formatProgressStage(stage) {
    const text = String(stage || "preparing").trim();
    if (!text) return "Preparing";
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  function setTranscodeProgress(visible, progress = 0, stage = "preparing") {
    const bar = $("transcode-progress");
    const fill = $("transcode-progress-fill");
    const label = $("transcode-progress-label");
    if (!bar || !fill || !label) return;

    const pct = Math.max(0, Math.min(100, Math.round((Number(progress) || 0) * 100)));
    bar.classList.toggle("hidden", !visible);
    bar.setAttribute("aria-valuenow", String(pct));
    fill.style.width = `${pct}%`;
    label.textContent = `${formatProgressStage(stage)} ${pct}%`;
  }

  async function runTranscode() {
    if (state.clips.length === 0) return;

    const hooks = cloneHooks(state.globalHooks);

    const selectedLibs = getCheckedLibs("elf-libs-list");
    const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;

    const clips = state.clips.map((c) => ({
      path: c.path,
      in_sec: c.in_sec,
      out_sec: c.out_sec,
      mosh_after: Boolean(c.mosh_after),
      bloom: Number(c.bloom),
    }));

    const segments = state.segments
      .slice()
      .sort((a, b) => a.start - b.start)
      .map((s) => ({
        start: s.start,
        end: s.end,
        mode: s.mode === "none" ? "none" : "custom",
        hooks: cloneHooks(s.hooks),
      }));

    const payload = {
      clips,
      preset: $("preset-select").value || null,
      codec: $("codec-select").value,
      seed: Number($("seed-input").value || 42),
      elf_mode: $("elf-mode-select").value,
      elf_intensity: Number($("elf-intensity-input").value),
      elf_libs: elfLibs,
      use_hooks: $("use-hooks-input").checked,
      hooks,
    };
    if (segments.length > 0) {
      payload.segments = segments;
    }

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

      const jobId = startData.job_id;
      let job = null;
      while (true) {
        const jobRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
        job = await jobRes.json();
        if (!jobRes.ok || !job.ok) {
          $("log-output").textContent = job.error || `Failed to poll job ${jobId}`;
          setStatus("failed", "err");
          return;
        }
        setTranscodeProgress(true, job.progress, job.stage);
        if (job.status === "done" || job.status === "error") {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      const data = job.result || {};
      $("log-output").textContent = data.stderr || data.error || "";

      if (job.status === "error" || !data.ok) {
        setStatus("failed", "err");
        return;
      }

      const outVideo = $("output-video");
      outVideo.src = data.output_url;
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
      $("reset-btn").disabled = false;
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
      $("reset-btn").disabled = false;
      $("upload-btn").disabled = false;
    }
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
    const next = createDefaultHooks(Number((0.50 + Math.random() * 1.50).toFixed(2)));
    for (const cfg of HOOK_CONFIG) {
      next[cfg.key] = Number((Math.random() * cfg.max).toFixed(2));
    }
    return next;
  }

  function applyRandomizedHooks(buildHooksFn) {
    $("use-hooks-input").checked = true;

    const seg = getSelectedSegment();
    if (seg) {
      seg.hooks = buildHooksFn();
      seg.mode = "custom";
      seg.label = "custom";
      loadHooksIntoUI(seg.hooks, false);
      renderTimeline();
      renderInspector();
      return;
    }

    $("preset-select").value = "";

    const modePool = state.elfModes.filter((m) => m !== "none");
    const useElf = modePool.length > 0 && Math.random() > 0.15;
    const chosenMode = useElf
      ? modePool[Math.floor(Math.random() * modePool.length)]
      : (state.elfModes.includes("none") ? "none" : (state.elfModes[0] || "none"));
    setElfModeValue(chosenMode);

    const libBoxes = Array.from(document.querySelectorAll("#elf-libs-list input[type=checkbox]"));
    if (libBoxes.length > 0) {
      if (Math.random() < 0.2) {
        for (const cb of libBoxes) cb.checked = true;
      } else {
        const count = 1 + Math.floor(Math.random() * Math.min(3, libBoxes.length));
        const pickedLibs = new Set(
          [...libBoxes].sort(() => Math.random() - 0.5).slice(0, count).map((cb) => cb.value)
        );
        for (const cb of libBoxes) cb.checked = pickedLibs.has(cb.value);
      }
    }

    const elfInt = (0.08 + Math.random() * 0.32).toFixed(2);
    const elfInput = $("elf-intensity-input");
    elfInput.value = elfInt;
    $("elf-intensity-val").textContent = elfInt;
    updateRangePct(elfInput);
    $("seed-input").value = String(Math.floor(1 + Math.random() * 999999));

    state.globalHooks = buildHooksFn();
    loadHooksIntoUI(state.globalHooks, false);
  }

  function randomizeTranscode() {
    applyRandomizedHooks(buildRandomHooks);
  }

  function chaosTranscode() {
    applyRandomizedHooks(buildChaosHooks);
  }

  function setupDropZone(dropZone, onFile, onMediaPath = null) {
    if (!dropZone) return;

    let dragDepth = 0;

    dropZone.addEventListener("dragenter", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth += 1;
      dropZone.classList.add("drag-over");
    });

    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    });

    dropZone.addEventListener("dragleave", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) {
        dropZone.classList.remove("drag-over");
      }
    });

    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragDepth = 0;
      dropZone.classList.remove("drag-over");
      if (state.busy) return;
      if (onMediaPath && e.dataTransfer) {
        const mediaPath = e.dataTransfer.getData("application/x-corru-media");
        if (mediaPath) {
          onMediaPath(mediaPath);
          return;
        }
      }
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) onFile(file);
    });
  }

  function setupDragAndDrop() {
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());
    setupDropZone($("source-player-card"), (file) => handleUpload(file, "replace"));
    setupDropZone($("media-bin"), (file) => handleUpload(file, "append"));
    setupDropZone(
      $("nle-clips-track"),
      (file) => handleUpload(file, "append"),
      (mediaPath) => addClipToSequence(mediaPath)
    );
  }

  function syncOutputVideo(forceSeek = false) {
    if (!state.syncAB) return;
    const out = $("output-video");
    if (!out || !out.src || out.readyState < 1) return;
    const targetT = clamp(state.playheadSec, 0, Number.isFinite(out.duration) && out.duration > 0 ? out.duration : state.playheadSec);
    const tolerance = !forceSeek && !out.paused ? 0.35 : 0.08;
    if (forceSeek || Math.abs(out.currentTime - targetT) > tolerance) {
      out.currentTime = targetT;
    }
  }

  function togglePlayPause() {
    const src = $("source-video");
    if (!src || !src.src) return;
    if (src.paused) {
      src.play().catch(() => {});
    } else {
      src.pause();
    }
  }

  function stepFrames(delta) {
    const src = $("source-video");
    if (!src || !src.src) return;
    src.pause();
    seekSequenceTo(state.playheadSec + delta / 30, false);
    syncOutputVideo(true);
  }

  function setupTransportBar() {
    const src = $("source-video");
    const out = $("output-video");
    const playBtn = $("transport-play-btn");
    const syncBtn = $("transport-sync-btn");
    const loopBtn = $("transport-loop-btn");

    const updatePlayLabel = () => {
      playBtn.textContent = src.paused ? "Play" : "Pause";
    };

    src.addEventListener("play", () => {
      updatePlayLabel();
      if (state.syncAB && out.src && out.readyState >= 1) {
        syncOutputVideo(true);
        out.play().catch(() => {});
      }
    });
    src.addEventListener("pause", () => {
      updatePlayLabel();
      if (state.syncAB && out.src) out.pause();
    });
    src.addEventListener("seeked", () => syncOutputVideo(true));
    src.addEventListener("timeupdate", () => syncOutputVideo(false));

    playBtn.addEventListener("click", togglePlayPause);
    $("transport-step-back-btn").addEventListener("click", () => stepFrames(-1));
    $("transport-step-fwd-btn").addEventListener("click", () => stepFrames(1));

    syncBtn.addEventListener("click", () => {
      state.syncAB = !state.syncAB;
      syncBtn.classList.toggle("active", state.syncAB);
      if (state.syncAB) {
        syncOutputVideo(true);
        if (!src.paused && out.src && out.readyState >= 1) {
          out.play().catch(() => {});
        }
      }
    });

    loopBtn.addEventListener("click", () => {
      state.loop = !state.loop;
      loopBtn.classList.toggle("active", state.loop);
      src.loop = state.loop;
      out.loop = state.loop;
    });
  }

  function setupKeyboardShortcuts() {
    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) {
        return;
      }
      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === "s" || e.key === "S") {
        e.preventDefault();
        splitAtPlayhead();
      } else if (e.key === "Delete" || e.key === "Backspace") {
        if (getSelectedSegment()) {
          e.preventDefault();
          deleteSelectedSegment();
        }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        stepFrames(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        stepFrames(1);
      }
    });
  }

  function renderHelpHooks() {
    const container = $("help-hooks-list");
    if (!container) return;
    container.innerHTML = "";
    const groups = [
      { id: "video", title: "Video" },
      { id: "audio", title: "Audio" },
      { id: "stream", title: "Stream / Bitstream" },
    ];
    for (const grp of groups) {
      const hooks = HOOK_CONFIG.filter((cfg) => cfg.group === grp.id);
      const box = document.createElement("div");
      box.className = "help-hooks-group";

      const title = document.createElement("div");
      title.className = "help-hooks-group-title";
      title.textContent = `${grp.title} (${hooks.length})`;

      const table = document.createElement("table");
      table.className = "help-table help-hooks-table";
      const tbody = document.createElement("tbody");

      for (const cfg of hooks) {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        if (state.friendlyNames && cfg.label) {
          const strong = document.createElement("strong");
          strong.textContent = cfg.label;
          const code = document.createElement("code");
          code.className = "help-hook-key";
          code.textContent = cfg.key;
          tdName.append(strong, code);
        } else {
          const code = document.createElement("code");
          code.textContent = cfg.key;
          tdName.appendChild(code);
        }

        const tdDesc = document.createElement("td");
        tdDesc.textContent = cfg.desc || cfg.env;

        tr.append(tdName, tdDesc);
        tbody.appendChild(tr);
      }

      table.appendChild(tbody);
      box.append(title, table);
      container.appendChild(box);
    }
  }

  function init() {
    const friendlyToggle = $("friendly-names-input");
    if (friendlyToggle) {
      friendlyToggle.checked = state.friendlyNames;
      friendlyToggle.addEventListener("change", () => {
        state.friendlyNames = friendlyToggle.checked;
        saveFriendlyNamesPref(state.friendlyNames);
        updateFriendlyLabels();
      });
    }

    buildHookSliders();
    renderHelpHooks();
    setupTimelineInteractions();
    setupTransportBar();
    setupKeyboardShortcuts();

    for (const tab of document.querySelectorAll(".tab")) {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab));
    }

    $("preset-select").addEventListener("change", (e) => {
      if (e.target.value) applyPreset(e.target.value);
    });
    const elfInput = $("elf-intensity-input");
    updateRangePct(elfInput);
    elfInput.addEventListener("input", (e) => {
      $("elf-intensity-val").textContent = Number(e.target.value).toFixed(2);
      updateRangePct(elfInput);
    });

    $("upload-btn").addEventListener("click", () => $("upload-input").click());
    $("upload-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      handleUpload(file);
    });
    setupDragAndDrop();

    $("reset-btn").addEventListener("click", resetLibs);
    $("run-transcode-btn").addEventListener("click", runTranscode);
    $("randomize-btn").addEventListener("click", randomizeTranscode);
    $("chaos-btn").addEventListener("click", chaosTranscode);

    loadState().catch((err) => {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
