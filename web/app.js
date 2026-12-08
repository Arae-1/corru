(() => {
  const HOOK_CONFIG = [
    { key: "chroma_shift", env: "CORRU_CHROMA_SHIFT", max: 2.0, group: "video", desc: "Chroma plane horizontal/vertical offset shift." },
    { key: "luma_quant", env: "CORRU_LUMA_QUANT", max: 1.0, group: "video", desc: "Luma quantization bitcrush." },
    { key: "color_matrix", env: "CORRU_COLOR_MATRIX", max: 1.0, group: "video", desc: "YUV color matrix warp and channel skew." },
    { key: "slice_jitter", env: "CORRU_SLICE_JITTER", max: 1.0, group: "video", desc: "Horizontal slice displacement jitter." },
    { key: "temporal_echo", env: "CORRU_TEMPORAL_ECHO", max: 1.0, group: "video", desc: "Previous-frame echo blend." },
    { key: "bitplane_rot", env: "CORRU_BITPLANE_ROT", max: 1.0, group: "video", desc: "Bitplane XOR and bitmask corruption." },
    { key: "block_scramble", env: "CORRU_BLOCK_SCRAMBLE", max: 1.0, group: "video", desc: "Macroblock spatial swap and scramble." },
    { key: "scanline_tear", env: "CORRU_SCANLINE_TEAR", max: 1.0, group: "video", desc: "Horizontal scanline wave and tear." },
    { key: "frame_chaos", env: "CORRU_FRAME_CHAOS", max: 1.0, group: "video", desc: "Video frame freeze and drop/skip." },
    { key: "header_pts", env: "CORRU_HEADER_PTS", max: 1.0, group: "stream", desc: "Packet and frame PTS timestamp jitter." },
    { key: "header_meta", env: "CORRU_HEADER_META", max: 1.0, group: "stream", desc: "Color metadata, container metadata, and keyframe flag skew." },
    { key: "audio_drift", env: "CORRU_AUDIO_DRIFT", max: 1.0, group: "audio", desc: "Audio sample timing and phase drift." },
    { key: "audio_crush", env: "CORRU_AUDIO_CRUSH", max: 1.0, group: "audio", desc: "Audio sample-hold and bit-depth crush." },
    { key: "audio_packet", env: "CORRU_AUDIO_PACKET", max: 1.0, group: "audio", desc: "Encoded audio packet payload nudge." },
    { key: "audio_stutter", env: "CORRU_AUDIO_STUTTER", max: 1.0, group: "audio", desc: "Micro-buffer stutter, skip, and reverse-grain." },
    { key: "audio_feedback", env: "CORRU_AUDIO_FEEDBACK", max: 1.0, group: "audio", desc: "Comb-filter feedback delay." },
    { key: "audio_fold", env: "CORRU_AUDIO_FOLD", max: 1.0, group: "audio", desc: "Wavefolder, asymmetric overdrive, and bit-XOR." },
    { key: "audio_stereo", env: "CORRU_AUDIO_STEREO", max: 1.0, group: "audio", desc: "Stereo phase wobble, cross-bleed, and delay skew." },
    { key: "audio_pitch", env: "CORRU_AUDIO_PITCH", max: 1.0, group: "audio", desc: "Varispeed pitch wobble." },
    { key: "packet_nibble", env: "CORRU_PACKET_NIBBLE", max: 1.0, group: "stream", desc: "Encoded packet nibble flip." },
    { key: "chroma_swap", env: "CORRU_CHROMA_SWAP", max: 1.0, group: "video", desc: "Chroma plane swap, rotation, and luma bleed." },
    { key: "feedback_trail", env: "CORRU_FEEDBACK_TRAIL", max: 1.0, group: "video", desc: "Nonlinear bright-pixel feedback persistence and smear." },
    { key: "edge_ring", env: "CORRU_EDGE_RING", max: 1.0, group: "video", desc: "8x8 block boundary discontinuity and edge ringing." },
    { key: "pixel_melt", env: "CORRU_PIXEL_MELT", max: 1.0, group: "video", desc: "Luma-driven pixel gravity drip." },
    { key: "interlace_hell", env: "CORRU_INTERLACE_HELL", max: 1.0, group: "video", desc: "Alternating row temporal mixing and field jitter." },
    { key: "audio_robot", env: "CORRU_AUDIO_ROBOT", max: 1.0, group: "audio", desc: "Periodic ring modulation and square-wave gating." },
    { key: "audio_reverse", env: "CORRU_AUDIO_REVERSE", max: 1.0, group: "audio", desc: "Intermittent reverse-tape burst and stereo ping-pong echo." },
    { key: "audio_clip", env: "CORRU_AUDIO_CLIP", max: 1.0, group: "audio", desc: "Asymmetric clipping and sub-harmonic rectifier." },
    { key: "demux_rot", env: "CORRU_DEMUX_ROT", max: 1.0, group: "stream", desc: "Incoming non-keyframe video packet payload corruption." },
    { key: "decode_skip", env: "CORRU_DECODE_SKIP", max: 1.0, group: "stream", desc: "Decoded video frame slice shift and frame hold." },
    { key: "nal_smash", env: "CORRU_NAL_SMASH", max: 1.0, group: "stream", desc: "Encoded NAL unit payload corruption." },
    { key: "ref_desync", env: "CORRU_REF_DESYNC", max: 1.0, group: "stream", desc: "Reference frame and packet timestamp desync." },
    { key: "bitstream_chop", env: "CORRU_BITSTREAM_CHOP", max: 1.0, group: "stream", desc: "Compressed bitstream packet truncation and bitflip." },
    { key: "mem_poison", env: "CORRU_MEM_POISON", max: 1.0, group: "stream", desc: "Decoded frame buffer memory poison." },
    { key: "datamosh", env: "CORRU_DATAMOSH", max: 1.0, group: "stream", desc: "Keyframe removal and P-frame motion bloom." },
  ];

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
    manifests: [],
    elfModes: [],
    libs: [],
    busy: false,
    hookFilter: "all",
    hookSearch: "",
    globalHooks: createDefaultHooks(1.0),
    segments: [],
    selectedSegmentId: null,
    nextSegmentId: 1,
    duration: 0,
    durA: 0,
    durB: 0,
    moshB: "",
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
    $("run-mutate-btn").disabled = isBusy;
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
        visible = key.toLowerCase().includes(query);
      }
      row.classList.toggle("hidden", !visible);
    }
  }

  function syncMoshQuickFromTarget() {
    const quick = $("mosh-quick-slider");
    const out = $("mosh-quick-val");
    if (!quick || !out) return;
    const val = Number(getActiveTargetHooks().datamosh ?? 0);
    quick.value = String(val);
    out.textContent = val.toFixed(2);
    updateRangePct(quick);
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
    syncMoshQuickFromTarget();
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
    syncMoshQuickFromTarget();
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
      label.textContent = cfg.key;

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
        if (cfg.key === "datamosh") {
          syncMoshQuickFromTarget();
        }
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
      opt.textContent = modeStr;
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

    $("manifest-select").value = "";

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

  function getInputDurationByPath(path) {
    if (!path) return 0;
    const item = state.inputs.find((x) => x.path === path);
    return item && Number.isFinite(Number(item.duration)) ? Number(item.duration) : 0;
  }

  function renderInputs(selectedPath, selectedMoshB) {
    const sel = $("input-select");
    const prev = selectedPath || sel.value;
    sel.innerHTML = "";

    const moshSel = $("mosh-b-select");
    const prevMosh = selectedMoshB !== undefined ? selectedMoshB : (moshSel ? moshSel.value : "");
    if (moshSel) {
      moshSel.innerHTML = '<option value="">None (Single Clip)</option>';
    }

    for (const item of state.inputs) {
      const opt = document.createElement("option");
      opt.value = item.path;
      opt.textContent = `${item.name} (${formatBytes(item.size)})`;
      opt.dataset.url = item.url;
      opt.dataset.size = String(item.size);
      opt.dataset.duration = item.duration != null ? String(item.duration) : "";
      sel.appendChild(opt);

      if (moshSel) {
        const bOpt = document.createElement("option");
        bOpt.value = item.path;
        bOpt.textContent = `${item.name} (${formatBytes(item.size)})`;
        bOpt.dataset.duration = item.duration != null ? String(item.duration) : "";
        moshSel.appendChild(bOpt);
      }
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
    }
    if (moshSel && prevMosh && Array.from(moshSel.options).some((o) => o.value === prevMosh)) {
      moshSel.value = prevMosh;
    }
    updateSourcePlayer();
  }

  function updateSourcePlayer() {
    const sel = $("input-select");
    const opt = sel.selectedOptions[0];
    const video = $("source-video");
    const meta = $("source-meta");
    if (!opt) {
      video.removeAttribute("src");
      meta.textContent = "";
      state.durA = 0;
      updateMoshState();
      return;
    }
    video.src = opt.dataset.url;
    meta.textContent = formatBytes(Number(opt.dataset.size));
    state.durA = Number(opt.dataset.duration) || 0;
    updateMoshState();
  }

  function updateMoshState() {
    const moshSel = $("mosh-b-select");
    const moshPath = moshSel ? moshSel.value : "";
    const video = $("source-video");
    const durA = state.durA > 0
      ? state.durA
      : (Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0);
    const durB = moshPath ? getInputDurationByPath(moshPath) : 0;

    state.moshB = moshPath;
    state.durB = durB;
    if (durA > 0) {
      state.duration = durA + (moshPath ? durB : 0);
    }

    const readout = $("mosh-cut-readout");
    const cutBtn = $("mosh-cut-only-btn");
    const marker = $("nle-cut-marker");
    if (moshPath && durA > 0) {
      if (readout) {
        readout.textContent = `Cut @ ${durA.toFixed(2)}s`;
        readout.classList.add("is-active");
      }
      if (cutBtn) cutBtn.disabled = false;
      if (marker) {
        const total = getTimelineDuration();
        const pct = total > 0 ? clamp((durA / total) * 100, 0, 100) : 0;
        marker.style.left = `${pct}%`;
        marker.classList.remove("hidden");
      }
    } else {
      if (readout) {
        readout.textContent = "Single Clip";
        readout.classList.remove("is-active");
      }
      if (cutBtn) cutBtn.disabled = true;
      if (marker) marker.classList.add("hidden");
    }

    renderRuler();
    renderTimeline();
  }

  function renderManifests() {
    const sel = $("manifest-select");
    const prev = sel.value;
    sel.innerHTML = '<option value="">none</option>';

    const list = $("manifest-list");
    list.innerHTML = "";

    for (const m of state.manifests) {
      const opt = document.createElement("option");
      opt.value = m.path;
      opt.textContent = `${m.name} (${m.mutation_count})`;
      sel.appendChild(opt);

      const item = document.createElement("div");
      item.className = "manifest-item";

      const info = document.createElement("div");
      info.className = "manifest-info";
      const nameEl = document.createElement("span");
      nameEl.className = "manifest-name";
      nameEl.textContent = m.name;
      const subEl = document.createElement("span");
      subEl.className = "manifest-sub";
      subEl.textContent = `${m.mutation_count} mutations | seed=${m.seed ?? "?"}`;
      info.append(nameEl, subEl);

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "btn btn-sm";
      loadBtn.textContent = "Load in Transcode";
      loadBtn.addEventListener("click", () => {
        $("manifest-select").value = m.path;
        $("preset-select").value = "";
        switchTab("transcode");
      });

      item.append(info, loadBtn);
      list.appendChild(item);
    }

    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
    }
  }

  function switchTab(tabName) {
    for (const btn of document.querySelectorAll(".tab")) {
      btn.classList.toggle("active", btn.dataset.tab === tabName);
    }
    for (const panel of document.querySelectorAll(".tab-content")) {
      panel.classList.toggle("active", panel.id === `tab-${tabName}`);
    }
  }

  async function loadState(selectedInput, selectedMoshB) {
    const res = await fetch("/api/state");
    const data = await res.json();
    state.presets = data.presets || {};
    state.inputs = data.inputs || [];
    state.manifests = data.manifests || [];
    state.elfModes = data.elf_modes || [];
    state.libs = data.libs || [];

    const presetSel = $("preset-select");
    const currentPreset = presetSel.value;
    presetSel.innerHTML = '<option value="">-- custom --</option>';
    for (const name of Object.keys(state.presets)) {
      const opt = document.createElement("option");
      opt.value = name;
      opt.textContent = name;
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
        opt.textContent = m;
        elfSel.appendChild(opt);
      }
      renderLibCheckboxes("elf-libs-list", state.libs);
      renderLibCheckboxes("mutate-libs-list", state.libs);
      presetSel.value = "";
      setElfModeValue(state.elfModes.includes("none") ? "none" : (state.elfModes[0] || "none"));
      state.globalHooks = createDefaultHooks(1.0);
      loadHooksIntoUI(state.globalHooks, false);
    }

    renderInputs(selectedInput, selectedMoshB);
    renderManifests();
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function getTimelineDuration() {
    return state.duration > 0 ? state.duration : 3.0;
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
    const video = $("source-video");
    const dur = getTimelineDuration();
    const t = clamp(Number.isFinite(video.currentTime) ? video.currentTime : 0, 0, dur);
    const pct = dur > 0 ? (t / dur) * 100 : 0;
    $("nle-playhead").style.left = `${pct}%`;
    $("nle-playhead-readout").textContent = `${t.toFixed(2)}s / ${dur.toFixed(2)}s`;
    const tc = $("transport-timecode");
    if (tc) {
      tc.textContent = `${formatTimecode(t)} / ${formatTimecode(dur)}`;
    }
  }

  function renderRuler() {
    const ruler = $("nle-ruler");
    const dur = getTimelineDuration();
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

  function renderInspector() {
    const insp = $("nle-inspector");
    const seg = getSelectedSegment();
    if (!seg) {
      insp.classList.add("hidden");
      return;
    }
    const idx = state.segments.indexOf(seg) + 1;
    const dur = getTimelineDuration();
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
    const dur = getTimelineDuration();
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

  function selectSegment(id) {
    const found = id === null ? null : state.segments.find((s) => s.id === id) || null;
    state.selectedSegmentId = found ? found.id : null;
    if (found) {
      loadHooksIntoUI(found.hooks, found.mode === "none");
    } else {
      loadHooksIntoUI(state.globalHooks, false);
    }
    updateHooksTargetUI();
    renderTimeline();
    renderInspector();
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
    const dur = getTimelineDuration();
    const video = $("source-video");
    const t = clamp(Number.isFinite(video.currentTime) ? video.currentTime : 0, 0, dur);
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
      start = round2(clamp(t, gs, ge - MIN_SEG_LEN));
      end = round2(Math.min(ge, start + defaultLen));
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
    const dur = getTimelineDuration();
    const video = $("source-video");
    const t = round2(clamp(Number.isFinite(video.currentTime) ? video.currentTime : 0, 0, dur));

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

    const insideAny = state.segments.some((s) => t > s.start && t < s.end);
    if (insideAny) return;

    sortSegments();
    const prevSeg = [...state.segments].reverse().find((s) => s.end <= t + 1e-6);
    const nextSeg = state.segments.find((s) => s.start >= t - 1e-6);
    const gapStart = prevSeg ? prevSeg.end : 0;
    const gapEnd = nextSeg ? nextSeg.start : dur;

    let segStart;
    let segEnd;
    if (t - gapStart >= MIN_SEG_LEN) {
      segStart = round2(gapStart);
      segEnd = round2(t);
    } else if (gapEnd - t >= MIN_SEG_LEN) {
      segStart = round2(t);
      segEnd = round2(gapEnd);
    } else {
      return;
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
    const track = $("nle-track");

    const syncDuration = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) {
        if (state.durA <= 0) state.durA = video.duration;
        updateMoshState();
      } else {
        updatePlayheadUI();
      }
    };

    video.addEventListener("loadedmetadata", syncDuration);
    video.addEventListener("durationchange", syncDuration);
    video.addEventListener("timeupdate", updatePlayheadUI);
    video.addEventListener("seeking", updatePlayheadUI);
    video.addEventListener("seeked", updatePlayheadUI);

    const seekFromClientX = (clientX) => {
      const rect = ruler.getBoundingClientRect();
      if (rect.width <= 0) return;
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      const dur = getTimelineDuration();
      const targetTime = frac * dur;
      if (Number.isFinite(video.duration) && video.duration > 0) {
        video.currentTime = targetTime;
      }
      $("nle-playhead").style.left = `${frac * 100}%`;
      $("nle-playhead-readout").textContent = `${targetTime.toFixed(2)}s / ${dur.toFixed(2)}s`;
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
      const dur = getTimelineDuration();
      const trackWidth = track.getBoundingClientRect().width || 1;
      const { prevEnd, nextStart } = getNeighborBounds(seg, dur);

      const onMove = (ev) => {
        const dt = ((ev.clientX - startX) / trackWidth) * dur;
        const playheadTime = clamp(Number.isFinite(video.currentTime) ? video.currentTime : 0, 0, dur);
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

    $("nle-global-btn").addEventListener("click", () => selectSegment(null));
    $("hooks-done-btn").addEventListener("click", () => selectSegment(null));
    $("nle-add-btn").addEventListener("click", addSegment);
    $("nle-split-btn").addEventListener("click", splitAtPlayhead);
    $("nle-clear-btn").addEventListener("click", clearSegments);

    $("nle-seg-start").addEventListener("change", (e) => {
      const seg = getSelectedSegment();
      if (!seg) return;
      const dur = getTimelineDuration();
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
      const dur = getTimelineDuration();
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

    renderRuler();
    renderTimeline();
    updateHooksTargetUI();
  }

  async function handleUpload(file, target = "a") {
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
      if (target === "b") {
        await loadState(undefined, data.path);
      } else {
        await loadState(data.path);
      }
      $("log-output").textContent = `Uploaded ${data.filename} (${formatBytes(data.size)})`;
      setStatus("ok", "ok");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      $("run-transcode-btn").disabled = false;
      $("run-mutate-btn").disabled = false;
      $("reset-btn").disabled = false;
      $("upload-btn").disabled = false;
      state.busy = false;
    }
  }

  async function runTranscode() {
    const input = $("input-select").value;
    if (!input) return;

    const hooks = cloneHooks(state.globalHooks);

    const selectedLibs = getCheckedLibs("elf-libs-list");
    const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;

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
      input,
      mosh_b: $("mosh-b-select").value || "",
      preset: $("preset-select").value || null,
      codec: $("codec-select").value,
      seed: Number($("seed-input").value || 42),
      elf_mode: $("elf-mode-select").value,
      elf_intensity: Number($("elf-intensity-input").value),
      elf_libs: elfLibs,
      manifest: $("manifest-select").value || null,
      use_hooks: $("use-hooks-input").checked,
      hooks,
    };
    if (segments.length > 0) {
      payload.segments = segments;
    }

    setBusy(true, "transcoding");
    try {
      const res = await fetch("/api/transcode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      $("log-output").textContent = data.stderr || data.error || "";

      if (!data.ok) {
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
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("run-mutate-btn").disabled = false;
      $("reset-btn").disabled = false;
      $("upload-btn").disabled = false;
    }
  }

  async function runMutate() {
    const payload = {
      libs: getCheckedLibs("mutate-libs-list"),
      mode: $("mutate-mode-select").value,
      target: $("mutate-target-select").value,
      trials: Number($("mutate-trials").value || 16),
      keep: Number($("mutate-keep").value || 4),
      max_psnr: Number($("mutate-max-psnr").value || 42.0),
      min_aud_rms: Number($("mutate-min-aud-rms").value || 0.002),
      seed: Number($("mutate-seed").value || 42),
      save_name: $("mutate-save-name").value || "latest.json",
    };

    setBusy(true, "mutating");
    try {
      const res = await fetch("/api/mutate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      $("log-output").textContent = [data.stdout, data.stderr, data.error].filter(Boolean).join("\n");
      await loadState();
      setStatus(data.ok ? "ok" : "failed", data.ok ? "ok" : "err");
    } catch (err) {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    } finally {
      state.busy = false;
      $("run-transcode-btn").disabled = false;
      $("run-mutate-btn").disabled = false;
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
      $("run-mutate-btn").disabled = false;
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

  function randomizeTranscode() {
    const seg = getSelectedSegment();
    if (seg) {
      seg.hooks = buildRandomHooks();
      seg.mode = "custom";
      seg.label = "custom";
      loadHooksIntoUI(seg.hooks, false);
      renderTimeline();
      renderInspector();
      return;
    }

    $("preset-select").value = "";
    $("use-hooks-input").checked = true;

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

    state.globalHooks = buildRandomHooks();
    loadHooksIntoUI(state.globalHooks, false);
  }

  function setupDropZone(dropZone, onFile) {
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
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) onFile(file);
    });
  }

  function setupDragAndDrop() {
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());
    setupDropZone($("source-player-card"), (file) => handleUpload(file, "a"));
    setupDropZone($("mosh-b-drop"), (file) => handleUpload(file, "b"));
  }

  function syncOutputVideo(forceSeek = false) {
    if (!state.syncAB) return;
    const src = $("source-video");
    const out = $("output-video");
    if (!out || !out.src || out.readyState < 1) return;
    if (forceSeek || Math.abs(out.currentTime - src.currentTime) > 0.08) {
      const maxT = Number.isFinite(out.duration) && out.duration > 0 ? out.duration : src.currentTime;
      out.currentTime = clamp(src.currentTime, 0, maxT);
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
    const maxT = Number.isFinite(src.duration) && src.duration > 0 ? src.duration : getTimelineDuration();
    src.currentTime = clamp((src.currentTime || 0) + delta / 30, 0, maxT);
    syncOutputVideo(true);
    updatePlayheadUI();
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

  function setupMoshDeck() {
    const moshSel = $("mosh-b-select");
    const quick = $("mosh-quick-slider");
    const cutOnlyBtn = $("mosh-cut-only-btn");

    moshSel.addEventListener("change", updateMoshState);
    updateRangePct(quick);

    const applyQuickDatamosh = (val) => {
      const num = clamp(Number(val) || 0, 0, 1);
      quick.value = String(num);
      $("mosh-quick-val").textContent = num.toFixed(2);
      updateRangePct(quick);
      getActiveTargetHooks().datamosh = num;
      setHookSliderValue("datamosh", num);
      updateHookCounts();
      applyHookFilter();
      if (markSelectedSegmentCustom()) {
        renderTimeline();
      }
    };

    quick.addEventListener("input", () => applyQuickDatamosh(quick.value));
    quick.addEventListener("dblclick", () => applyQuickDatamosh(0));

    cutOnlyBtn.addEventListener("click", () => {
      if (!state.moshB || state.durA <= 0) return;
      const dur = getTimelineDuration();
      const start = round2(Math.max(0, state.durA - 0.15));
      const end = round2(Math.min(dur, state.durA + 1.5));
      if (end <= start) return;

      $("use-hooks-input").checked = true;
      const hooks = createDefaultHooks(1.0);
      hooks.datamosh = 0.85;
      const seg = {
        id: state.nextSegmentId++,
        start,
        end,
        mode: "custom",
        label: "Mosh Cut",
        hooks,
      };
      state.segments = [seg];
      selectSegment(seg.id);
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
        const code = document.createElement("code");
        code.textContent = cfg.key;
        tdName.appendChild(code);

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
    buildHookSliders();
    renderHelpHooks();
    setupTimelineInteractions();
    setupTransportBar();
    setupMoshDeck();
    setupKeyboardShortcuts();

    for (const tab of document.querySelectorAll(".tab")) {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab));
    }

    $("input-select").addEventListener("change", updateSourcePlayer);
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
    $("run-mutate-btn").addEventListener("click", runMutate);

    loadState().catch((err) => {
      $("log-output").textContent = String(err);
      setStatus("error", "err");
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
