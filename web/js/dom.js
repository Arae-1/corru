/**
 * Cached DOM lookup, SVG icon cloning, and shared formatting/utility helpers.
 */

const domCache = new Map();
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Cached `document.getElementById(id)` lookup.
 * Caches found elements so repeated queries avoid DOM traversal.
 * @param {string} id
 * @returns {HTMLElement | null}
 */
export function el(id) {
  if (!id) return null;
  const cached = domCache.get(id);
  if (cached && cached.isConnected) return cached;
  const node = document.getElementById(id);
  if (node) domCache.set(id, node);
  else domCache.delete(id);
  return node;
}

export const $ = el;

/**
 * Clear a single entry or the entire DOM lookup cache.
 * @param {string} [id]
 */
export function clearDomCache(id) {
  if (id) domCache.delete(id);
  else domCache.clear();
}

const ICON_SPECS = {
  speaker: [
    ["polygon", { points: "2,4.2 4.4,4.2 7,2 7,10 4.4,7.8 2,7.8" }],
    ["path", { d: "M8.8 4.1a2.6 2.6 0 0 1 0 3.8" }],
  ],
  mute: [
    ["polygon", { points: "2,4.2 4.4,4.2 7,2 7,10 4.4,7.8 2,7.8" }],
    ["path", { d: "M8.6 4.4l2.2 3.2M10.8 4.4l-2.2 3.2" }],
  ],
  reverse: [["path", { d: "M9.5 6H2.5M5.2 3.3L2.5 6l2.7 2.7" }]],
  flip: [["path", { d: "M6 1.8v8.4M2 4l2.4 2L2 8zM10 4L7.6 6 10 8z" }]],
  repeat: [
    ["path", { d: "M2.5 4.6A3.4 3.4 0 0 1 8.8 3.6l.7.7M9.5 2.4v2h-2M9.5 7.4A3.4 3.4 0 0 1 3.2 8.4l-.7-.7M2.5 9.6v-2h2" }],
  ],
  fx: [["polygon", { points: "6.8,1.5 2.6,6.7 5.8,6.7 5.2,10.5 9.4,5.3 6.2,5.3" }]],
  bypass: [
    ["circle", { cx: "6", cy: "6", r: "4.2" }],
    ["path", { d: "M3 9L9 3" }],
  ],
  cut: [["path", { d: "M3.2 2.5L8.8 9.5M8.8 2.5L3.2 9.5" }]],
  play: [["polygon", { points: "3,2 10,6 3,10", fill: "currentColor", stroke: "none" }]],
  crash: [["path", { d: "M7 1.5L3 6.5h3L5 10.5l4-5H6l1-4z" }]],
  crop: [
    ["path", { d: "M3.2 1.4v7.4h7.4" }],
    ["path", { d: "M1.4 3.2h7.4v7.4" }],
  ],
  search: [
    ["circle", { cx: "5.2", cy: "5.2", r: "3.2" }],
    ["path", { d: "M7.6 7.6l2.8 2.8" }],
  ],
};

const iconTemplateCache = new Map();

function buildIconTemplate(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("corru-icon");

  const shapes = ICON_SPECS[name];
  if (shapes) {
    for (const [tag, attrs] of shapes) {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, v);
      }
      svg.appendChild(node);
    }
  }
  return svg;
}

/**
 * Clone a cached SVG icon template node.
 * Accepts either `svgIcon(name, "extra-class", 12)` or `svgIcon(name, 12)`.
 * @param {string} name
 * @param {string | number} [cls=""]
 * @param {number} [size=12]
 * @returns {SVGElement}
 */
export function svgIcon(name, cls = "", size = 12) {
  let classNames = "";
  let px = size;
  if (typeof cls === "number") {
    px = cls;
  } else if (typeof cls === "string" && cls.trim()) {
    classNames = cls.trim();
  }

  let tpl = iconTemplateCache.get(name);
  if (!tpl) {
    tpl = buildIconTemplate(name);
    iconTemplateCache.set(name, tpl);
  }
  const clone = tpl.cloneNode(true);
  if (px !== 12) {
    clone.setAttribute("width", String(px));
    clone.setAttribute("height", String(px));
  }
  if (classNames) {
    for (const c of classNames.split(/\s+/)) {
      if (c) clone.classList.add(c);
    }
  }
  return clone;
}

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function round2(v) {
  return Math.round(v * 100) / 100;
}

export function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, "0")}:${rem.toFixed(2).padStart(5, "0")}`;
}

export const formatTimecode = fmtTime;

export function fmtTimeShort(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s >= 60) {
    const mins = Math.floor(s / 60);
    const rem = Math.floor(s - mins * 60);
    return `${mins}:${String(rem).padStart(2, "0")}`;
  }
  return `${s.toFixed(2)}s`;
}

export function formatBytes(bytes) {
  if (!bytes) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function setStatus(text, kind = "") {
  const badge = el("status-badge");
  if (!badge) return;
  badge.textContent = text;
  badge.className = `status-badge ${kind}`.trim();
}

let toastTimer = null;

export function showToast(message, kind = "", durationMs = 2400) {
  setStatus(message, kind);
  let toast = el("corru-toast");
  if (!toast && document.body) {
    toast = document.createElement("div");
    toast.id = "corru-toast";
    toast.className = "corru-toast hidden";
    toast.setAttribute("role", "status");
    toast.setAttribute("aria-live", "polite");
    document.body.appendChild(toast);
    domCache.set("corru-toast", toast);
  }
  if (!toast) return;
  toast.textContent = message;
  toast.className = `corru-toast ${kind}`.trim();
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add("hidden");
    toastTimer = null;
  }, durationMs);
}

let activeModalCleanup = null;

function closeActiveDialog() {
  if (typeof activeModalCleanup === "function") {
    const fn = activeModalCleanup;
    activeModalCleanup = null;
    fn();
  }
}

/**
 * Show an in-app confirmation modal.
 * @param {object} opts
 * @returns {Promise<boolean>}
 */
export function showConfirm({
  title = "Confirm",
  message = "",
  confirmText = "Confirm",
  cancelText = "Cancel",
  danger = false,
} = {}) {
  closeActiveDialog();
  return new Promise((resolve) => {
    let modal = el("corru-confirm-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "corru-confirm-modal";
      modal.className = "modal-backdrop hidden";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "corru-confirm-title");
      modal.innerHTML = `
        <div class="modal-card corru-dialog-card">
          <div class="modal-header">
            <h3 id="corru-confirm-title" class="modal-title"></h3>
          </div>
          <div class="modal-body">
            <p id="corru-confirm-message" class="corru-dialog-message"></p>
          </div>
          <div class="modal-footer">
            <button type="button" id="corru-confirm-cancel" class="btn btn-sm"></button>
            <button type="button" id="corru-confirm-ok" class="btn btn-sm"></button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      domCache.set("corru-confirm-modal", modal);
    }

    const titleEl = el("corru-confirm-title");
    const msgEl = el("corru-confirm-message");
    const cancelBtn = el("corru-confirm-cancel");
    const okBtn = el("corru-confirm-ok");

    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    if (cancelBtn) cancelBtn.textContent = cancelText;
    if (okBtn) {
      okBtn.textContent = confirmText;
      okBtn.className = `btn btn-sm ${danger ? "btn-danger" : "btn-primary"}`.trim();
    }

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      modal.classList.add("hidden");
      modal.removeEventListener("click", onBackdrop);
      okBtn?.removeEventListener("click", onOk);
      cancelBtn?.removeEventListener("click", onCancel);
      window.removeEventListener("keydown", onKey, true);
      if (activeModalCleanup === cleanup) activeModalCleanup = null;
      resolve(result);
    };

    const cleanup = () => finish(false);
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => {
      if (e.target === modal) finish(false);
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      } else if (e.key === "Enter" && document.activeElement !== cancelBtn) {
        e.preventDefault();
        e.stopPropagation();
        finish(true);
      }
    };

    activeModalCleanup = cleanup;
    modal.addEventListener("click", onBackdrop);
    okBtn?.addEventListener("click", onOk);
    cancelBtn?.addEventListener("click", onCancel);
    window.addEventListener("keydown", onKey, true);

    modal.classList.remove("hidden");
    requestAnimationFrame(() => {
      if (danger) cancelBtn?.focus();
      else okBtn?.focus();
    });
  });
}

/**
 * Show an in-app text prompt modal.
 * @param {object} opts
 * @returns {Promise<string | null>}
 */
export function showPrompt({
  title = "Input",
  label = "",
  defaultValue = "",
  placeholder = "",
  confirmText = "Save",
  cancelText = "Cancel",
} = {}) {
  closeActiveDialog();
  return new Promise((resolve) => {
    let modal = el("corru-prompt-modal");
    if (!modal) {
      modal = document.createElement("div");
      modal.id = "corru-prompt-modal";
      modal.className = "modal-backdrop hidden";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "corru-prompt-title");
      modal.innerHTML = `
        <div class="modal-card corru-dialog-card">
          <div class="modal-header">
            <h3 id="corru-prompt-title" class="modal-title"></h3>
          </div>
          <div class="modal-body">
            <label class="corru-prompt-field" for="corru-prompt-input">
              <span id="corru-prompt-label" class="modal-label"></span>
              <input type="text" id="corru-prompt-input" class="corru-prompt-input" />
            </label>
          </div>
          <div class="modal-footer">
            <button type="button" id="corru-prompt-cancel" class="btn btn-sm"></button>
            <button type="button" id="corru-prompt-ok" class="btn btn-sm btn-primary"></button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      domCache.set("corru-prompt-modal", modal);
    }

    const titleEl = el("corru-prompt-title");
    const labelEl = el("corru-prompt-label");
    const inputEl = el("corru-prompt-input");
    const cancelBtn = el("corru-prompt-cancel");
    const okBtn = el("corru-prompt-ok");

    if (titleEl) titleEl.textContent = title;
    if (labelEl) {
      labelEl.textContent = label;
      labelEl.classList.toggle("hidden", !label);
    }
    if (inputEl) {
      inputEl.value = defaultValue;
      inputEl.placeholder = placeholder;
    }
    if (cancelBtn) cancelBtn.textContent = cancelText;
    if (okBtn) okBtn.textContent = confirmText;

    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      modal.classList.add("hidden");
      modal.removeEventListener("click", onBackdrop);
      okBtn?.removeEventListener("click", onOk);
      cancelBtn?.removeEventListener("click", onCancel);
      inputEl?.removeEventListener("keydown", onInputKey);
      window.removeEventListener("keydown", onKey, true);
      if (activeModalCleanup === cleanup) activeModalCleanup = null;
      resolve(result);
    };

    const cleanup = () => finish(null);
    const onOk = () => finish(inputEl ? inputEl.value : "");
    const onCancel = () => finish(null);
    const onBackdrop = (e) => {
      if (e.target === modal) finish(null);
    };
    const onInputKey = (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        onOk();
      }
    };
    const onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      }
    };

    activeModalCleanup = cleanup;
    modal.addEventListener("click", onBackdrop);
    okBtn?.addEventListener("click", onOk);
    cancelBtn?.addEventListener("click", onCancel);
    inputEl?.addEventListener("keydown", onInputKey);
    window.addEventListener("keydown", onKey, true);

    modal.classList.remove("hidden");
    requestAnimationFrame(() => {
      if (inputEl) {
        inputEl.focus();
        inputEl.select();
      }
    });
  });
}

export function basename(path) {
  const s = String(path || "");
  if (!s) return "";
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s;
}

const AUDIO_EXT_RE = /\.(mp3|wav|ogg|flac|aac|m4a|opus|wma|aiff|aif)$/i;

export function isAudioFile(pathOrItem) {
  if (!pathOrItem) return false;
  if (typeof pathOrItem === "object") {
    if (pathOrItem.media_type === "audio") return true;
    return AUDIO_EXT_RE.test(String(pathOrItem.path || pathOrItem.name || ""));
  }
  return AUDIO_EXT_RE.test(String(pathOrItem));
}
