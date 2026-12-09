/**
 * Custom CSS theming, built-in theme presets, custom hex accent computation,
 * early <style id="corru-custom-theme"> injection, and Theme Editor modal.
 */

import { el, showToast, showConfirm } from "./dom.js";

export const CUSTOM_CSS_STORAGE_KEY = "corru_custom_css_v1";
export const CUSTOM_ACCENT_STORAGE_KEY = "corru_custom_accent_v1";
export const THEME_PRESET_STORAGE_KEY = "corru_theme_preset_v1";
export const ACCENT_STORAGE_KEY = "corru_accent";
export const CUSTOM_THEME_STYLE_ID = "corru-custom-theme";

export const THEME_PRESETS = new Set(["default", "oled", "slate", "light", "phosphor"]);
export const ACCENT_PRESETS = new Set(["cyan", "amber", "crimson", "emerald", "violet", "grey"]);
export const ACCENT_HEX_MAP = {
  cyan: "#38bdf8",
  amber: "#f59e0b",
  crimson: "#f43f5e",
  emerald: "#34d399",
  violet: "#a78bfa",
  grey: "#a1a1aa",
};

export const DEFAULT_CSS_TEMPLATE = `/* Custom CSS overrides for corru.
 * Uncomment or add rules below. Saved locally in your browser.
 *
 * :root {
 *   --seam: #080808;
 *   --bg-well: #111111;
 *   --bg-panel: #191919;
 *   --bg-elevated: #222222;
 *   --bg-hover: #2a2a2a;
 *   --border-ctrl: #2e2e2e;
 *   --border-hover: #454545;
 *   --text-main: #d8d8d8;
 *   --text-muted: #8a8a8a;
 *   --text-dim: #5c5c5c;
 *   --radius: 2px;
 * }
 */
`;

let modalSnapshot = null;
let previewDebounceTimer = null;

/**
 * Normalize a hex color string to lowercase `#rrggbb`, or return null if invalid.
 * @param {string} value
 * @returns {string | null}
 */
export function normalizeHex(value) {
  const raw = String(value || "").trim();
  const m6 = /^#?([0-9a-fA-F]{6})$/.exec(raw);
  if (m6) return `#${m6[1].toLowerCase()}`;
  const m3 = /^#?([0-9a-fA-F]{3})$/.exec(raw);
  if (m3) {
    const [r, g, b] = m3[1].toLowerCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function srgbToLinear(c) {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function mixChannel(a, b, t) {
  return Math.round(a * (1 - t) + b * t);
}

function toHexByte(n) {
  return Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0");
}

function rgbHex(r, g, b) {
  return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
}

/**
 * Compute `--accent`, `--accent-hover`, `--accent-bg`, and WCAG-readable `--accent-fg`
 * from a valid hex color.
 * @param {string} hex
 * @returns {{ accent: string, accentHover: string, accentBg: string, accentFg: string } | null}
 */
export function computeAccentTokens(hex) {
  const norm = normalizeHex(hex);
  if (!norm) return null;

  const r = parseInt(norm.slice(1, 3), 16);
  const g = parseInt(norm.slice(3, 5), 16);
  const b = parseInt(norm.slice(5, 7), 16);

  const lum = 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
  const contrastWhite = 1.05 / (lum + 0.05);
  // #080808 relative luminance is ~0.002431
  const contrastDark = (lum + 0.05) / 0.052431;
  const accentFg = contrastDark >= contrastWhite ? "#080808" : "#ffffff";

  const hoverTarget = lum > 0.72 ? 8 : 255;
  const hoverAmount = lum > 0.72 ? 0.18 : 0.2;
  const accentHover = rgbHex(
    mixChannel(r, hoverTarget, hoverAmount),
    mixChannel(g, hoverTarget, hoverAmount),
    mixChannel(b, hoverTarget, hoverAmount),
  );

  const accentBg = rgbHex(
    mixChannel(16, r, 0.18),
    mixChannel(16, g, 0.18),
    mixChannel(16, b, 0.18),
  );

  return { accent: norm, accentHover, accentBg, accentFg };
}

function readStorage(key, fallback = "") {
  try {
    const val = localStorage.getItem(key);
    return val === null ? fallback : val;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    if (value === null || value === undefined || value === "") {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, String(value));
    }
  } catch {
    // Ignore storage errors
  }
}

export function loadThemePrefs() {
  const rawPreset = readStorage(THEME_PRESET_STORAGE_KEY, "default");
  const preset = THEME_PRESETS.has(rawPreset) ? rawPreset : "default";
  const rawAccent = readStorage(ACCENT_STORAGE_KEY, "cyan");
  const accentPreset = ACCENT_PRESETS.has(rawAccent) ? rawAccent : "cyan";
  const customAccent = normalizeHex(readStorage(CUSTOM_ACCENT_STORAGE_KEY, "")) || "";
  const customCss = readStorage(CUSTOM_CSS_STORAGE_KEY, "");
  return { preset, accentPreset, customAccent, customCss };
}

function ensureThemeStyleEl() {
  let styleEl = document.getElementById(CUSTOM_THEME_STYLE_ID);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = CUSTOM_THEME_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  return styleEl;
}

export function buildThemeStyleText({ customAccent = "", customCss = "" } = {}) {
  const parts = [];
  const tokens = customAccent ? computeAccentTokens(customAccent) : null;
  if (tokens) {
    parts.push(
      `:root[data-accent="custom"] {\n` +
        `  --accent: ${tokens.accent};\n` +
        `  --accent-hover: ${tokens.accentHover};\n` +
        `  --accent-bg: ${tokens.accentBg};\n` +
        `  --accent-fg: ${tokens.accentFg};\n` +
        `}`,
    );
  }
  if (customCss && customCss.trim()) {
    parts.push(customCss);
  }
  return parts.join("\n");
}

function syncSwatchButtons(activeAccent) {
  document.querySelectorAll(".accent-swatch[data-accent]").forEach((btn) => {
    const active = btn.dataset.accent === activeAccent;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
  });
}

/**
 * Apply theme preset, accent (preset swatch or custom hex), and custom CSS.
 * @param {{ preset?: string, accentPreset?: string, customAccent?: string, customCss?: string }} cfg
 * @param {boolean} [persist=true]
 */
export function applyThemeState(cfg = {}, persist = true) {
  if (typeof document === "undefined") return;

  const preset = THEME_PRESETS.has(cfg.preset) ? cfg.preset : "default";
  const accentPreset = ACCENT_PRESETS.has(cfg.accentPreset) ? cfg.accentPreset : "cyan";
  const customAccent = normalizeHex(cfg.customAccent) || "";
  const customCss = typeof cfg.customCss === "string" ? cfg.customCss : "";

  if (preset === "default") {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = preset;
  }

  const effectiveAccent = customAccent ? "custom" : accentPreset;
  document.documentElement.dataset.accent = effectiveAccent;
  syncSwatchButtons(effectiveAccent);

  const cssText = buildThemeStyleText({ customAccent, customCss });
  const existing = document.getElementById(CUSTOM_THEME_STYLE_ID);
  if (cssText) {
    const styleEl = existing || ensureThemeStyleEl();
    styleEl.textContent = cssText;
  } else if (existing) {
    existing.textContent = "";
  }

  if (persist) {
    writeStorage(THEME_PRESET_STORAGE_KEY, preset === "default" ? "" : preset);
    writeStorage(ACCENT_STORAGE_KEY, accentPreset);
    writeStorage(CUSTOM_ACCENT_STORAGE_KEY, customAccent);
    writeStorage(CUSTOM_CSS_STORAGE_KEY, customCss);
  }
}

/**
 * Apply one of the 6 built-in accent swatches from the View menu.
 * Clears any active custom hex accent while preserving theme preset and custom CSS.
 * @param {string} name
 * @param {boolean} [persist=true]
 */
export function applyAccent(name, persist = true) {
  const prefs = loadThemePrefs();
  const accentPreset = ACCENT_PRESETS.has(name) ? name : "cyan";
  applyThemeState(
    {
      preset: prefs.preset,
      accentPreset,
      customAccent: "",
      customCss: prefs.customCss,
    },
    persist,
  );
}

function normalizeEditorCss(raw) {
  const val = String(raw || "");
  if (!val.trim() || val.trim() === DEFAULT_CSS_TEMPLATE.trim()) return "";
  return val;
}

function readModalDraft() {
  const preset = el("theme-preset-select")?.value || "default";
  const editorVal = el("custom-css-editor")?.value || "";
  const customCss = normalizeEditorCss(editorVal);

  const hexInput = el("theme-accent-hex");
  const activeSwatch = document.querySelector("#theme-modal .accent-swatch.active")?.dataset.accent || "";
  const typedHex = normalizeHex(hexInput?.value || "");

  let accentPreset = ACCENT_PRESETS.has(activeSwatch) ? activeSwatch : (modalSnapshot?.accentPreset || "cyan");
  let customAccent = "";

  if (!ACCENT_PRESETS.has(activeSwatch) && typedHex) {
    customAccent = typedHex;
  }

  return { preset, accentPreset, customAccent, customCss };
}

function populateModalFields(prefs) {
  const presetSel = el("theme-preset-select");
  const picker = el("theme-accent-picker");
  const hexInput = el("theme-accent-hex");
  const editor = el("custom-css-editor");

  if (presetSel) presetSel.value = prefs.preset || "default";

  const displayHex = prefs.customAccent || ACCENT_HEX_MAP[prefs.accentPreset] || ACCENT_HEX_MAP.cyan;
  if (picker) picker.value = displayHex;
  if (hexInput) hexInput.value = displayHex;

  const activeSwatch = prefs.customAccent ? "custom" : prefs.accentPreset;
  syncSwatchButtons(activeSwatch);

  if (editor) {
    editor.value = prefs.customCss && prefs.customCss.trim() ? prefs.customCss : DEFAULT_CSS_TEMPLATE;
  }
}

export function openThemeModal() {
  const modal = el("theme-modal");
  if (!modal) return;
  const prefs = loadThemePrefs();
  modalSnapshot = { ...prefs };
  populateModalFields(prefs);
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    el("theme-preset-select")?.focus();
  });
}

export function closeThemeModal(revert = true) {
  const modal = el("theme-modal");
  if (!modal || modal.classList.contains("hidden")) return;
  if (previewDebounceTimer) {
    clearTimeout(previewDebounceTimer);
    previewDebounceTimer = null;
  }
  if (revert && modalSnapshot) {
    applyThemeState(modalSnapshot, false);
  }
  modalSnapshot = null;
  modal.classList.add("hidden");
}

function applyLivePreviewNow() {
  if (!el("theme-live-preview")?.checked) return;
  applyThemeState(readModalDraft(), false);
}

function scheduleLivePreview() {
  if (!el("theme-live-preview")?.checked) return;
  if (previewDebounceTimer) clearTimeout(previewDebounceTimer);
  previewDebounceTimer = setTimeout(() => {
    previewDebounceTimer = null;
    applyLivePreviewNow();
  }, 120);
}

export function setupThemeUI() {
  if (typeof document === "undefined") return;

  const prefs = loadThemePrefs();
  applyThemeState(prefs, false);

  const modal = el("theme-modal");
  if (!modal) return;

  const presetSel = el("theme-preset-select");
  const picker = el("theme-accent-picker");
  const hexInput = el("theme-accent-hex");
  const editor = el("custom-css-editor");
  const liveCheck = el("theme-live-preview");

  presetSel?.addEventListener("change", () => {
    applyLivePreviewNow();
  });

  picker?.addEventListener("input", () => {
    const hex = normalizeHex(picker.value);
    if (!hex) return;
    if (hexInput) hexInput.value = hex;
    syncSwatchButtons("custom");
    applyLivePreviewNow();
  });

  hexInput?.addEventListener("input", () => {
    const hex = normalizeHex(hexInput.value);
    if (!hex) return;
    if (picker) picker.value = hex;
    syncSwatchButtons("custom");
    applyLivePreviewNow();
  });

  hexInput?.addEventListener("blur", () => {
    const hex = normalizeHex(hexInput.value);
    if (hex) {
      hexInput.value = hex;
    } else if (picker) {
      hexInput.value = picker.value;
    }
  });

  modal.querySelectorAll(".accent-swatch[data-accent]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const name = btn.dataset.accent;
      if (!ACCENT_PRESETS.has(name)) return;
      const hex = ACCENT_HEX_MAP[name];
      if (picker) picker.value = hex;
      if (hexInput) hexInput.value = hex;
      syncSwatchButtons(name);
      applyLivePreviewNow();
    });
  });

  editor?.addEventListener("input", () => {
    scheduleLivePreview();
  });

  editor?.addEventListener("keydown", (e) => {
    if (e.key === "Tab") {
      e.preventDefault();
      const start = editor.selectionStart;
      const end = editor.selectionEnd;
      editor.value = editor.value.slice(0, start) + "  " + editor.value.slice(end);
      editor.selectionStart = editor.selectionEnd = start + 2;
      scheduleLivePreview();
    }
  });

  liveCheck?.addEventListener("change", () => {
    if (liveCheck.checked) {
      applyLivePreviewNow();
    } else if (modalSnapshot) {
      applyThemeState(modalSnapshot, false);
    }
  });

  el("theme-apply-btn")?.addEventListener("click", () => {
    const draft = readModalDraft();
    applyThemeState(draft, true);
    closeThemeModal(false);
    showToast("Theme applied", "ok");
  });

  el("theme-cancel-btn")?.addEventListener("click", () => closeThemeModal(true));
  el("theme-close-btn")?.addEventListener("click", () => closeThemeModal(true));
  modal.addEventListener("click", (e) => {
    if (e.target === modal) closeThemeModal(true);
  });

  el("theme-import-btn")?.addEventListener("click", () => el("theme-import-input")?.click());
  el("theme-import-input")?.addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      if (editor) editor.value = text;
      applyLivePreviewNow();
      showToast(`Imported ${file.name}`, "ok");
    } catch {
      showToast("Failed to read CSS file", "err");
    }
  });

  el("theme-export-btn")?.addEventListener("click", () => {
    const css = normalizeEditorCss(editor?.value || "");
    const content = css || DEFAULT_CSS_TEMPLATE;
    const blob = new Blob([content], { type: "text/css;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "corru-theme.css";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Theme CSS exported", "ok");
  });

  el("theme-reset-btn")?.addEventListener("click", async () => {
    const currentCss = normalizeEditorCss(editor?.value || "");
    const savedCss = loadThemePrefs().customCss;
    if (currentCss.trim() || savedCss.trim()) {
      const ok = await showConfirm({
        title: "Reset Theme",
        message: "Reset theme preset, custom accent, and custom CSS to defaults?",
        confirmText: "Reset",
        danger: true,
      });
      if (!ok) return;
    }

    const defaults = {
      preset: "default",
      accentPreset: "cyan",
      customAccent: "",
      customCss: "",
    };
    modalSnapshot = { ...defaults };
    applyThemeState(defaults, true);
    populateModalFields(defaults);
    showToast("Theme reset to default", "ok");
  });
}
