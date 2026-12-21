/**
 * Media Bin state & rendering, file upload/delete, media preview modal,
 * and server-side/JSON project CRUD.
 */

import { el, svgIcon, formatBytes, setStatus, showToast, showConfirm, showPrompt } from "./dom.js";
import { emit } from "./bus.js";
import {
  state,
  MIN_CLIP_LEN,
  AUDIO_TRACKS,
  isAudioTrack,
  loadState,
  buildProjectPayload,
  restoreProjectPayload,
} from "./state.js";

let previewMediaItem = null;
let lastMediaBinKey = null;
let mediaSearchQuery = "";
let mediaTypeFilter = "all";

const VALID_MEDIA_FILTERS = new Set(["all", "video", "audio", "image"]);

function getFilteredMediaInputs() {
  const q = mediaSearchQuery.trim().toLowerCase();
  return state.inputs.filter((item) => {
    if (mediaTypeFilter !== "all" && (item.media_type || "video") !== mediaTypeFilter) {
      return false;
    }
    if (q) {
      const name = String(item.name || "").toLowerCase();
      const path = String(item.path || "").toLowerCase();
      if (!name.includes(q) && !path.includes(q)) return false;
    }
    return true;
  });
}

function syncMediaBinFilterUI() {
  const searchIn = el("media-bin-search");
  if (searchIn && searchIn.value !== mediaSearchQuery) {
    searchIn.value = mediaSearchQuery;
  }
  const clearBtn = el("media-bin-search-clear");
  if (clearBtn) {
    clearBtn.classList.toggle("hidden", !mediaSearchQuery);
  }
  const filters = el("media-bin-filters");
  if (filters) {
    for (const pill of filters.querySelectorAll(".filter-pill[data-media-filter]")) {
      pill.classList.toggle("active", pill.dataset.mediaFilter === mediaTypeFilter);
    }
  }
}

function clearMediaBinFilters() {
  mediaSearchQuery = "";
  mediaTypeFilter = "all";
  syncMediaBinFilterUI();
  renderMediaBin();
}

export function initMediaBinControls() {
  const searchIn = el("media-bin-search");
  const clearBtn = el("media-bin-search-clear");
  const filters = el("media-bin-filters");

  if (searchIn) {
    searchIn.addEventListener("input", () => {
      mediaSearchQuery = searchIn.value;
      if (clearBtn) clearBtn.classList.toggle("hidden", !mediaSearchQuery);
      renderMediaBin();
    });
    searchIn.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && mediaSearchQuery) {
        e.preventDefault();
        mediaSearchQuery = "";
        searchIn.value = "";
        if (clearBtn) clearBtn.classList.add("hidden");
        renderMediaBin();
      }
    });
  }

  if (clearBtn) {
    clearBtn.classList.toggle("hidden", !mediaSearchQuery);
    clearBtn.addEventListener("click", () => {
      mediaSearchQuery = "";
      if (searchIn) {
        searchIn.value = "";
        searchIn.focus();
      }
      clearBtn.classList.add("hidden");
      renderMediaBin();
    });
  }

  if (filters) {
    filters.addEventListener("click", (e) => {
      const pill = e.target.closest(".filter-pill[data-media-filter]");
      if (!pill) return;
      const next = pill.dataset.mediaFilter;
      if (!VALID_MEDIA_FILTERS.has(next)) return;
      mediaTypeFilter = next;
      syncMediaBinFilterUI();
      renderMediaBin();
    });
  }
}

function updateMediaBinCounts(filteredCount) {
  const filters = el("media-bin-filters");
  if (filters) {
    const counts = { all: state.inputs.length, video: 0, audio: 0, image: 0 };
    for (const item of state.inputs) {
      const t = item.media_type || "video";
      if (t === "audio" || t === "image") counts[t] += 1;
      else counts.video += 1;
    }
    for (const node of filters.querySelectorAll(".pill-count[data-media-count]")) {
      const key = node.dataset.mediaCount;
      if (key in counts) node.textContent = String(counts[key]);
    }
  }
  const countEl = el("media-bin-count");
  if (countEl) {
    const isFiltered = mediaTypeFilter !== "all" || mediaSearchQuery.trim().length > 0;
    countEl.textContent = isFiltered
      ? `${filteredCount}/${state.inputs.length}`
      : String(state.inputs.length);
  }
}

export function getPreviewMediaItem() {
  return previewMediaItem;
}

export function getInputMetaByPath(path) {
  return state.inputs.find((i) => i.path === path) || null;
}

export function openMediaPreviewModal(item) {
  const modal = el("media-preview-modal");
  if (!modal || !item) return;
  previewMediaItem = item;
  const titleEl = el("media-preview-title");
  if (titleEl) {
    const durStr = item.duration > 0 ? ` (${item.duration.toFixed(2)}s)` : "";
    titleEl.textContent = `${item.name}${durStr}`;
  }
  const vid = el("media-preview-video");
  const aud = el("media-preview-audio");
  const img = el("media-preview-image");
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
  if (img) {
    img.removeAttribute("src");
    img.alt = "";
  }
  const isAudio = item.media_type === "audio";
  const isImage = item.media_type === "image";
  if (isImage) {
    if (vid) vid.classList.add("hidden");
    if (aud) aud.classList.add("hidden");
    let imgEl = img;
    if (!imgEl) {
      const body = modal.querySelector(".media-preview-body");
      if (body) {
        imgEl = document.createElement("img");
        imgEl.id = "media-preview-image";
        body.appendChild(imgEl);
      }
    }
    if (imgEl) {
      imgEl.classList.remove("hidden");
      imgEl.alt = item.name || "";
      if (item.url) imgEl.src = item.url;
    }
  } else if (isAudio) {
    if (vid) vid.classList.add("hidden");
    if (img) img.classList.add("hidden");
    if (aud) {
      aud.classList.remove("hidden");
      if (item.url) {
        aud.src = item.url;
        aud.play().catch(() => {});
      }
    }
  } else {
    if (aud) aud.classList.add("hidden");
    if (img) img.classList.add("hidden");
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

export function closeMediaPreviewModal() {
  const modal = el("media-preview-modal");
  if (!modal) return;
  const vid = el("media-preview-video");
  const aud = el("media-preview-audio");
  const img = el("media-preview-image");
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
  if (img) {
    img.removeAttribute("src");
    img.alt = "";
    img.classList.add("hidden");
  }
  modal.classList.add("hidden");
  previewMediaItem = null;
}

function setControlsBusy(isBusy, statusLabel = "idle", statusKind = "") {
  state.busy = isBusy;
  const runBtn = el("run-transcode-btn");
  const upBtn = el("upload-btn");
  const sanBtn = el("output-sanitize-btn");
  if (runBtn) runBtn.disabled = isBusy;
  if (upBtn) upBtn.disabled = isBusy;
  if (sanBtn) sanBtn.disabled = isBusy;
  if (statusLabel) setStatus(statusLabel, statusKind);
}

export async function deleteMediaItem(path) {
  if (!path) return false;
  try {
    const res = await fetch("/api/media/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data = await res.json();
    if (data.ok) {
      state.v1 = state.v1.filter((c) => c.path !== path);
      state.v2 = state.v2.filter((c) => c.path !== path);
      for (const track of AUDIO_TRACKS) {
        state[track] = state[track].filter((c) => c.path !== path);
      }
      await loadState(null, false);
      emit("render:all");
      return true;
    }
  } catch {
    // Ignore delete error
  }
  return false;
}

function updateMediaBinSelectionInPlace(list) {
  for (const row of list.children) {
    row.classList.toggle("selected", row.dataset.path === state.selectedMediaPath);
  }
}

export function renderMediaBin() {
  const list = el("media-bin-list");
  if (!list) return;

  if (state.inputs.length === 0) {
    updateMediaBinCounts(0);
    if (lastMediaBinKey === "__empty__" && list.querySelector(".media-bin-empty")) return;
    lastMediaBinKey = "__empty__";
    list.innerHTML = '<div class="media-bin-empty">No media loaded</div>';
    return;
  }

  const filtered = getFilteredMediaInputs();
  updateMediaBinCounts(filtered.length);

  if (filtered.length === 0) {
    const emptyKey = `__nomatch__|${mediaTypeFilter}|${mediaSearchQuery}`;
    if (lastMediaBinKey === emptyKey && list.querySelector(".media-bin-empty")) return;
    lastMediaBinKey = emptyKey;
    list.innerHTML = "";
    const empty = document.createElement("div");
    empty.className = "media-bin-empty";
    const msg = document.createElement("span");
    msg.textContent = "No matching media";
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "btn btn-sm";
    clear.textContent = "Clear";
    clear.addEventListener("click", clearMediaBinFilters);
    empty.append(msg, clear);
    list.appendChild(empty);
    return;
  }

  const listKey = [
    mediaTypeFilter,
    mediaSearchQuery,
    ...filtered.map((i) => `${i.path}|${i.name}|${i.duration || 0}|${i.media_type || ""}`),
  ].join("\n");

  if (lastMediaBinKey === listKey && list.children.length === filtered.length) {
    updateMediaBinSelectionInPlace(list);
    return;
  }
  lastMediaBinKey = listKey;
  list.innerHTML = "";

  for (const item of filtered) {
    const row = document.createElement("div");
    row.className = "media-bin-item";
    row.dataset.path = item.path;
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
        mediaType: item.media_type || "video",
      };
    });
    row.addEventListener("dragend", () => {
      state.draggingMedia = null;
      emit("drag:cleanup");
    });

    row.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      state.selectedMediaPath = item.path;
      updateMediaBinSelectionInPlace(list);
    });

    const top = document.createElement("div");
    top.className = "media-bin-item-top";

    if (item.media_type === "audio") {
      const typeBadge = document.createElement("span");
      typeBadge.className = "media-bin-badge";
      typeBadge.textContent = "\u266A";
      typeBadge.title = "Audio";
      top.append(typeBadge);
    } else if (item.media_type === "image") {
      const typeBadge = document.createElement("span");
      typeBadge.className = "media-bin-badge is-image";
      typeBadge.textContent = "IMG";
      typeBadge.title = "Image";
      top.append(typeBadge);
    }

    const previewBtn = document.createElement("button");
    previewBtn.type = "button";
    previewBtn.className = "media-preview-btn";
    previewBtn.title = "Preview clip";
    previewBtn.setAttribute("aria-label", `Preview ${item.name}`);
    previewBtn.appendChild(svgIcon("play", 12));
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
    btnV1.addEventListener("click", () => emit("clip:addV1", { path: item.path }));

    const btnV2 = document.createElement("button");
    btnV2.type = "button";
    btnV2.className = "media-bin-track-btn btn-v2";
    btnV2.textContent = "V2";
    btnV2.title = "Add to V2 Overlay at playhead";
    btnV2.addEventListener("click", () => emit("clip:addV2", { path: item.path, timelineStart: state.playheadSec }));

    const audioBtns = AUDIO_TRACKS.map((track) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `media-bin-track-btn btn-${track}`;
      btn.textContent = track.toUpperCase();
      btn.title = `Add to ${track.toUpperCase()} Audio at playhead`;
      btn.addEventListener("click", () => emit("clip:addAudio", { track, path: item.path, timelineStart: state.playheadSec }));
      return btn;
    });

    actions.append(btnV1, btnV2, ...audioBtns);

    if (item.path.startsWith("samples/uploads/")) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "media-bin-del";
      del.textContent = "\u00D7";
      del.title = "Delete uploaded file";
      del.addEventListener("click", () => deleteMediaItem(item.path));
      actions.appendChild(del);
    }

    row.append(top, actions);
    list.appendChild(row);
  }
}

export async function handleUpload(file, targetTrack = null, dropTime = 0) {
  if (!file) return null;
  const results = await uploadFiles([file], targetTrack, dropTime);
  return results[0] || null;
}

export async function uploadFiles(files, targetTrack = null, dropTime = 0) {
  if (!files || state.busy) return [];
  const list = Array.from(files).filter(Boolean);
  if (list.length === 0) return [];

  const total = list.length;
  setControlsBusy(true, total > 1 ? `uploading 1/${total}` : "uploading", "busy");
  const logOut = el("log-output");
  const uploaded = [];
  let lastError = null;

  try {
    for (let i = 0; i < total; i++) {
      const file = list[i];
      if (total > 1) {
        setStatus(`uploading ${i + 1}/${total}`, "busy");
      }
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
          lastError = data.error || `Upload failed (${file.name})`;
          if (logOut) logOut.textContent = lastError;
          continue;
        }
        uploaded.push(data);
      } catch (err) {
        lastError = String(err);
        if (logOut) logOut.textContent = lastError;
      }
    }

    if (uploaded.length === 0) {
      setStatus("error", "err");
      return [];
    }

    const lastUploaded = uploaded[uploaded.length - 1];
    await loadState(lastUploaded.path, false);

    const addToV1 = targetTrack === "v1" || (targetTrack === null && state.v1.length === 0);
    let nextDropTime = dropTime;

    for (const data of uploaded) {
      const probedDur = data.media_type === "image"
        ? 3.0
        : (Number(data.probe && data.probe.format && data.probe.format.duration) || 0);
      if (targetTrack === "v2") {
        emit("clip:addV2", { path: data.path, timelineStart: nextDropTime, duration: probedDur });
        nextDropTime += Math.max(MIN_CLIP_LEN, probedDur || 3.0);
      } else if (isAudioTrack(targetTrack)) {
        emit("clip:addAudio", { track: targetTrack, path: data.path, timelineStart: nextDropTime, duration: probedDur });
        nextDropTime += Math.max(MIN_CLIP_LEN, probedDur || 3.0);
      } else if (addToV1) {
        emit("clip:addV1", { path: data.path, duration: probedDur });
      }
    }

    if (!addToV1 && targetTrack !== "v2" && !isAudioTrack(targetTrack)) {
      renderMediaBin();
    }

    const totalBytes = uploaded.reduce((sum, d) => sum + (Number(d.size) || 0), 0);
    if (uploaded.length === 1 && total === 1) {
      const data = uploaded[0];
      if (logOut) logOut.textContent = `Uploaded ${data.filename} (${formatBytes(data.size)})`;
    } else if (uploaded.length === total) {
      if (logOut) logOut.textContent = `Uploaded ${uploaded.length} files (${formatBytes(totalBytes)})`;
    } else if (logOut) {
      logOut.textContent = `Uploaded ${uploaded.length}/${total} files (${formatBytes(totalBytes)})${lastError ? `: ${lastError}` : ""}`;
    }

    const partialFail = Boolean(lastError && uploaded.length < total);
    setStatus(partialFail ? "partial" : "ok", partialFail ? "err" : "ok");
    return uploaded;
  } finally {
    setControlsBusy(false, "");
  }
}

// --- Projects CRUD ---

export function downloadJsonFile(filename, data) {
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

export function exportCurrentProjectJson() {
  const nameIn = el("project-name-input");
  const rawName = nameIn ? nameIn.value.trim() : "";
  const name = rawName || "corru-project";
  const safeName = name.endsWith(".json") ? name : `${name}.json`;
  downloadJsonFile(safeName, {
    name,
    updated_at: Date.now() / 1000,
    project: buildProjectPayload(),
  });
  showToast(`Exported ${safeName}`, "ok");
}

export async function saveCurrentProject(explicitName = null) {
  const input = el("project-name-input");
  const name = (explicitName !== null ? explicitName : input ? input.value : "").trim();
  if (!name) {
    emit("tab:switch", "projects");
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
    state.currentProjectName = name;
    showToast(`Saved "${name}"`, "ok");
    await loadProjectsList();
  } catch {
    setStatus("save error", "err");
  }
}

export async function promptAndSaveProject() {
  const input = el("project-name-input");
  const existing = input ? input.value.trim() : "";
  if (existing) {
    saveCurrentProject(existing);
    return;
  }
  const entered = await showPrompt({
    title: "Save Project",
    label: "Project name",
    defaultValue: "untitled",
    confirmText: "Save",
  });
  if (entered === null) return;
  const trimmed = entered.trim();
  if (!trimmed) return;
  if (input) input.value = trimmed;
  saveCurrentProject(trimmed);
}

export async function saveProjectAs() {
  const input = el("project-name-input");
  const currentName = state.currentProjectName || input?.value?.trim() || "";
  const entered = await showPrompt({
    title: "Save Project As",
    label: "New project name",
    defaultValue: currentName ? `${currentName} copy` : "untitled",
    confirmText: "Save As",
  });
  if (entered === null) return;
  const trimmed = entered.trim();
  if (!trimmed) return;
  if (input) input.value = trimmed;
  await saveCurrentProject(trimmed);
}

export async function loadServerProject(nameOrFile) {
  setStatus("loading", "busy");
  try {
    const res = await fetch(`/api/projects/${encodeURIComponent(nameOrFile)}`);
    const data = await res.json();
    if (!res.ok || !data.ok || !data.project) {
      setStatus("load failed", "err");
      return;
    }
    restoreProjectPayload(data.project, data.name || nameOrFile);
    showToast(`Loaded "${data.name || nameOrFile}"`, "ok");
  } catch {
    setStatus("load error", "err");
  }
}

export async function exportServerProject(nameOrFile, displayName) {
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

export async function deleteServerProject(nameOrFile, displayName = null) {
  const confirmed = await showConfirm({
    title: "Delete Project",
    message: `Delete "${displayName || nameOrFile}"? This cannot be undone.`,
    confirmText: "Delete",
    danger: true,
  });
  if (!confirmed) return;
  try {
    const res = await fetch("/api/projects/delete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: nameOrFile }),
    });
    const data = await res.json();
    if (res.ok && data.ok) {
      showToast("Project deleted", "ok");
      await loadProjectsList();
    } else {
      showToast("Delete failed", "err");
    }
  } catch {
    showToast("Delete error", "err");
  }
}

export async function importProjectFile(file) {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const proj =
      parsed && typeof parsed === "object" && parsed.project && typeof parsed.project === "object"
        ? parsed.project
        : parsed;
    const name =
      parsed && typeof parsed.name === "string" && parsed.name.trim()
        ? parsed.name.trim()
        : file.name.replace(/\.json$/i, "");
    restoreProjectPayload(proj, name);
    showToast(`Imported "${name}"`, "ok");
  } catch {
    setStatus("invalid json", "err");
  }
}

export function renderProjectsList(projects) {
  const list = el("projects-list");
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
    delBtn.addEventListener("click", () => deleteServerProject(targetKey, proj.name));

    actions.append(loadBtn, exportBtn, delBtn);
    row.append(main, actions);
    list.appendChild(row);
  }
}

export async function loadProjectsList() {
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
