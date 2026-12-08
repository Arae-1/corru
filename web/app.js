(() => {
  const HOOK_CONFIG = [
    { key: "chroma_shift", env: "CORRU_CHROMA_SHIFT", max: 2.0, group: "video" },
    { key: "luma_quant", env: "CORRU_LUMA_QUANT", max: 1.0, group: "video" },
    { key: "color_matrix", env: "CORRU_COLOR_MATRIX", max: 1.0, group: "video" },
    { key: "slice_jitter", env: "CORRU_SLICE_JITTER", max: 1.0, group: "video" },
    { key: "temporal_echo", env: "CORRU_TEMPORAL_ECHO", max: 1.0, group: "video" },
    { key: "bitplane_rot", env: "CORRU_BITPLANE_ROT", max: 1.0, group: "video" },
    { key: "block_scramble", env: "CORRU_BLOCK_SCRAMBLE", max: 1.0, group: "video" },
    { key: "scanline_tear", env: "CORRU_SCANLINE_TEAR", max: 1.0, group: "video" },
    { key: "frame_chaos", env: "CORRU_FRAME_CHAOS", max: 1.0, group: "video" },
    { key: "header_pts", env: "CORRU_HEADER_PTS", max: 1.0, group: "stream" },
    { key: "header_meta", env: "CORRU_HEADER_META", max: 1.0, group: "stream" },
    { key: "audio_drift", env: "CORRU_AUDIO_DRIFT", max: 1.0, group: "audio" },
    { key: "audio_crush", env: "CORRU_AUDIO_CRUSH", max: 1.0, group: "audio" },
    { key: "audio_packet", env: "CORRU_AUDIO_PACKET", max: 1.0, group: "audio" },
    { key: "audio_stutter", env: "CORRU_AUDIO_STUTTER", max: 1.0, group: "audio" },
    { key: "audio_feedback", env: "CORRU_AUDIO_FEEDBACK", max: 1.0, group: "audio" },
    { key: "audio_fold", env: "CORRU_AUDIO_FOLD", max: 1.0, group: "audio" },
    { key: "audio_stereo", env: "CORRU_AUDIO_STEREO", max: 1.0, group: "audio" },
    { key: "audio_pitch", env: "CORRU_AUDIO_PITCH", max: 1.0, group: "audio" },
    { key: "packet_nibble", env: "CORRU_PACKET_NIBBLE", max: 1.0, group: "stream" },
    { key: "chroma_swap", env: "CORRU_CHROMA_SWAP", max: 1.0, group: "video" },
    { key: "feedback_trail", env: "CORRU_FEEDBACK_TRAIL", max: 1.0, group: "video" },
    { key: "edge_ring", env: "CORRU_EDGE_RING", max: 1.0, group: "video" },
    { key: "pixel_melt", env: "CORRU_PIXEL_MELT", max: 1.0, group: "video" },
    { key: "interlace_hell", env: "CORRU_INTERLACE_HELL", max: 1.0, group: "video" },
    { key: "audio_robot", env: "CORRU_AUDIO_ROBOT", max: 1.0, group: "audio" },
    { key: "audio_reverse", env: "CORRU_AUDIO_REVERSE", max: 1.0, group: "audio" },
    { key: "audio_clip", env: "CORRU_AUDIO_CLIP", max: 1.0, group: "audio" },
    { key: "demux_rot", env: "CORRU_DEMUX_ROT", max: 1.0, group: "stream" },
    { key: "decode_skip", env: "CORRU_DECODE_SKIP", max: 1.0, group: "stream" },
    { key: "nal_smash", env: "CORRU_NAL_SMASH", max: 1.0, group: "stream" },
    { key: "ref_desync", env: "CORRU_REF_DESYNC", max: 1.0, group: "stream" },
    { key: "bitstream_chop", env: "CORRU_BITSTREAM_CHOP", max: 1.0, group: "stream" },
    { key: "mem_poison", env: "CORRU_MEM_POISON", max: 1.0, group: "stream" },
  ];

  const state = {
    presets: {},
    inputs: [],
    manifests: [],
    elfModes: [],
    libs: [],
    busy: false,
    hookFilter: "all",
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

  function applyHookFilter() {
    const filter = state.hookFilter;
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
    const row = input.closest(".slider-row");
    if (row) row.classList.toggle("is-active", num > 0);
  }

  function zeroAllHooks() {
    for (const cfg of HOOK_CONFIG) {
      setHookSliderValue(cfg.key, 0);
    }
    updateHookCounts();
    applyHookFilter();
  }

  function buildHookSliders() {
    const container = $("hook-sliders");
    const intensityInput = $("hook-intensity");
    intensityInput.addEventListener("input", () => {
      $("val-intensity").textContent = Number(intensityInput.value).toFixed(2);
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

      input.addEventListener("input", () => {
        const num = Number(input.value);
        out.textContent = num.toFixed(2);
        row.classList.toggle("is-active", num > 0);
        updateHookCounts();
      });

      row.append(head, input);
      container.appendChild(row);
    }

    $("use-hooks-input").addEventListener("change", () => {
      container.classList.toggle("disabled", !$("use-hooks-input").checked);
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

    $("manifest-select").value = "";

    const rawMode = preset.elf_mode;
    const modeStr = Array.isArray(rawMode) ? rawMode.join(",") : (rawMode || "none");
    setElfModeValue(modeStr);

    const elfInt = preset.elf_intensity ?? 0.25;
    $("elf-intensity-input").value = String(elfInt);
    $("elf-intensity-val").textContent = Number(elfInt).toFixed(2);

    setCheckedLibs("elf-libs-list", preset.elf_libs || []);

    const useHooks = preset.use_hooks !== false;
    $("use-hooks-input").checked = useHooks;
    $("hook-sliders").classList.toggle("disabled", !useHooks);

    const hooks = preset.hooks || {};
    const gInt = hooks.CORRU_INTENSITY ?? 1.0;
    $("hook-intensity").value = String(gInt);
    $("val-intensity").textContent = Number(gInt).toFixed(2);

    for (const cfg of HOOK_CONFIG) {
      const val = hooks[cfg.env] ?? 0;
      setHookSliderValue(cfg.key, val);
    }
    updateHookCounts();
    applyHookFilter();
  }

  function renderInputs(selectedPath) {
    const sel = $("input-select");
    const prev = selectedPath || sel.value;
    sel.innerHTML = "";
    for (const item of state.inputs) {
      const opt = document.createElement("option");
      opt.value = item.path;
      opt.textContent = `${item.name} (${formatBytes(item.size)})`;
      opt.dataset.url = item.url;
      opt.dataset.size = String(item.size);
      sel.appendChild(opt);
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
      sel.value = prev;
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
      return;
    }
    video.src = opt.dataset.url;
    meta.textContent = formatBytes(Number(opt.dataset.size));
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

  async function loadState(selectedInput) {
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
      if (state.presets["subtle-rot"]) {
        presetSel.value = "subtle-rot";
        applyPreset("subtle-rot");
      }
    }

    renderInputs(selectedInput);
    renderManifests();
    refreshSegmentPresetOptions();
  }

  function populateSegmentTargetSelect(sel, selectedVal = "none") {
    sel.innerHTML = "";
    const optNone = document.createElement("option");
    optNone.value = "none";
    optNone.textContent = "Clean (None)";
    sel.appendChild(optNone);

    const optSliders = document.createElement("option");
    optSliders.value = "sliders";
    optSliders.textContent = "Current Sliders";
    sel.appendChild(optSliders);

    for (const name of Object.keys(state.presets)) {
      const opt = document.createElement("option");
      opt.value = `preset:${name}`;
      opt.textContent = `Preset: ${name}`;
      sel.appendChild(opt);
    }

    if ([...sel.options].some((o) => o.value === selectedVal)) {
      sel.value = selectedVal;
    }
  }

  function refreshSegmentPresetOptions() {
    for (const sel of document.querySelectorAll("#segments-list .segment-target")) {
      populateSegmentTargetSelect(sel, sel.value || "none");
    }
  }

  function addSegmentRow(startVal = null, endVal = null, targetVal = "none") {
    const list = $("segments-list");
    const rows = list.querySelectorAll(".segment-row");
    let defaultStart = 0;
    if (rows.length > 0) {
      const prevEnd = Number(rows[rows.length - 1].querySelector(".segment-end").value);
      if (Number.isFinite(prevEnd)) defaultStart = prevEnd;
    }
    const start = startVal !== null ? startVal : defaultStart;
    const end = endVal !== null ? endVal : Number((start + 1.5).toFixed(2));

    const row = document.createElement("div");
    row.className = "segment-row";

    const startLabel = document.createElement("label");
    startLabel.className = "segment-field";
    startLabel.innerHTML = '<span>Start (s)</span><input type="number" class="segment-start" min="0" step="0.1" />';
    startLabel.querySelector("input").value = String(start);

    const endLabel = document.createElement("label");
    endLabel.className = "segment-field";
    endLabel.innerHTML = '<span>End (s)</span><input type="number" class="segment-end" min="0" step="0.1" />';
    endLabel.querySelector("input").value = String(end);

    const targetLabel = document.createElement("label");
    targetLabel.className = "segment-field";
    targetLabel.innerHTML = '<span>Target</span><select class="segment-target"></select>';
    const targetSel = targetLabel.querySelector("select");
    populateSegmentTargetSelect(targetSel, targetVal);

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-sm segment-remove";
    removeBtn.textContent = "×";
    removeBtn.setAttribute("aria-label", "Remove segment");
    removeBtn.addEventListener("click", () => row.remove());

    row.appendChild(startLabel);
    row.appendChild(endLabel);
    row.appendChild(targetLabel);
    row.appendChild(removeBtn);
    list.appendChild(row);
  }

  function collectSegments() {
    const segments = [];
    for (const row of document.querySelectorAll("#segments-list .segment-row")) {
      const start = Number(row.querySelector(".segment-start").value);
      const end = Number(row.querySelector(".segment-end").value);
      const target = row.querySelector(".segment-target").value;
      if (target === "none") {
        segments.push({ start, end, mode: "none" });
      } else if (target === "sliders") {
        segments.push({ start, end, mode: "sliders" });
      } else if (target.startsWith("preset:")) {
        segments.push({ start, end, mode: "preset", preset: target.slice("preset:".length) });
      }
    }
    return segments;
  }

  async function handleUpload(file) {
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

    const hooks = {
      intensity: Number($("hook-intensity").value),
    };
    for (const cfg of HOOK_CONFIG) {
      hooks[cfg.key] = Number($(`hook-${cfg.key}`).value);
    }

    const selectedLibs = getCheckedLibs("elf-libs-list");
    const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;

    const segments = collectSegments();
    const payload = {
      input,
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

  function randomizeTranscode() {
    $("preset-select").value = "";
    $("use-hooks-input").checked = true;
    $("hook-sliders").classList.remove("disabled");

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
    $("elf-intensity-input").value = elfInt;
    $("elf-intensity-val").textContent = elfInt;
    $("seed-input").value = String(Math.floor(1 + Math.random() * 999999));

    const hookInt = (0.70 + Math.random() * 0.80).toFixed(2);
    $("hook-intensity").value = hookInt;
    $("val-intensity").textContent = hookInt;

    const shuffled = [...HOOK_CONFIG].sort(() => Math.random() - 0.5);
    const activeCount = Math.min(HOOK_CONFIG.length, 4 + Math.floor(Math.random() * 7));
    const activeKeys = new Set(shuffled.slice(0, activeCount).map((c) => c.key));

    for (const cfg of HOOK_CONFIG) {
      const v = activeKeys.has(cfg.key)
        ? Math.min(cfg.max, 0.15 + Math.random() * 0.60)
        : 0;
      setHookSliderValue(cfg.key, v.toFixed(2));
    }
    updateHookCounts();
    applyHookFilter();
  }

  function setupDragAndDrop() {
    const dropZone = $("source-player-card");
    if (!dropZone) return;

    let dragDepth = 0;

    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", (e) => e.preventDefault());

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
      if (file) handleUpload(file);
    });
  }

  function init() {
    buildHookSliders();

    for (const tab of document.querySelectorAll(".tab")) {
      tab.addEventListener("click", () => switchTab(tab.dataset.tab));
    }

    $("input-select").addEventListener("change", updateSourcePlayer);
    $("preset-select").addEventListener("change", (e) => {
      if (e.target.value) applyPreset(e.target.value);
    });
    $("elf-intensity-input").addEventListener("input", (e) => {
      $("elf-intensity-val").textContent = Number(e.target.value).toFixed(2);
    });

    $("upload-btn").addEventListener("click", () => $("upload-input").click());
    $("upload-input").addEventListener("change", (e) => {
      const file = e.target.files[0];
      e.target.value = "";
      handleUpload(file);
    });
    setupDragAndDrop();

    $("reset-btn").addEventListener("click", resetLibs);
    $("add-segment-btn").addEventListener("click", () => addSegmentRow());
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
