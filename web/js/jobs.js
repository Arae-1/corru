/**
 * Async render & sanitize job submission, job polling, progress bars,
 * FFmpeg log drawer, and output metrics display.
 */

import { el, clamp, formatBytes, setStatus, showToast } from "./dom.js";
import { emit } from "./bus.js";
import {
  state,
  v1ClipStart,
  normalizeClipCrop,
  cloneV2Keyframes,
  cloneKeyframes,
  cloneHooks,
  cloneFxTracks,
} from "./state.js";
import { getCheckedLibs } from "./hooks.js";

function setJobControlsBusy(isBusy, label = "idle", kind = "") {
  state.busy = isBusy;
  const runBtn = el("run-transcode-btn");
  const upBtn = el("upload-btn");
  const sanBtn = el("output-sanitize-btn");
  if (runBtn) runBtn.disabled = isBusy;
  if (upBtn) upBtn.disabled = isBusy;
  if (sanBtn) sanBtn.disabled = isBusy;
  if (label) setStatus(label, kind);
}

export function setTranscodeProgress(visible, progress = 0, stage = "preparing", target = "both") {
  const pct = clamp(Math.round((Number(progress) || 0) * 100), 0, 100);
  const st = String(stage || "preparing").trim();
  const labelText = `${st.charAt(0).toUpperCase() + st.slice(1)} ${pct}%`;
  const prefixes = target === "output" ? ["output"] : target === "transcode" ? ["transcode"] : ["transcode", "output"];
  for (const prefix of prefixes) {
    const bar = el(`${prefix}-progress`);
    const fill = el(`${prefix}-progress-fill`);
    const label = el(`${prefix}-progress-label`);
    if (!bar || !fill || !label) continue;
    bar.classList.toggle("hidden", !visible);
    bar.setAttribute("aria-valuenow", String(pct));
    fill.style.width = `${pct}%`;
    label.textContent = labelText;
  }
}

async function pollJobFetchFallback(jobId, target = "both") {
  while (true) {
    const jobRes = await fetch(`/api/jobs/${encodeURIComponent(jobId)}`);
    const job = await jobRes.json();
    if (!jobRes.ok || !job.ok) {
      throw new Error(job.error || "Failed to poll job");
    }
    setTranscodeProgress(true, job.progress, job.stage, target);
    if (job.status === "done" || job.status === "error") {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export async function pollJob(jobId, target = "both") {
  if (typeof EventSource === "undefined") {
    return pollJobFetchFallback(jobId, target);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const url = `/api/jobs/${encodeURIComponent(jobId)}/events`;
    let es;
    try {
      es = new EventSource(url);
    } catch {
      pollJobFetchFallback(jobId, target).then(resolve, reject);
      return;
    }

    const fallbackToPoll = () => {
      if (settled) return;
      settled = true;
      es.close();
      pollJobFetchFallback(jobId, target).then(resolve, reject);
    };

    es.onmessage = (ev) => {
      if (settled) return;
      let job;
      try {
        job = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (!job || !job.ok) {
        settled = true;
        es.close();
        reject(new Error(job?.error || "Failed to stream job events"));
        return;
      }
      setTranscodeProgress(true, job.progress, job.stage, target);
      if (job.status === "done" || job.status === "error") {
        settled = true;
        es.close();
        resolve(job);
      }
    };

    es.onerror = () => {
      fallbackToPoll();
    };
  });
}

function mapAudioClipPayload(c) {
  return {
    path: c.path,
    timeline_start: c.timeline_start,
    in_sec: c.in_sec,
    out_sec: c.out_sec,
    speed: c.speed,
    repeat: Math.max(1, Math.round(Number(c.repeat) || 1)),
    volume: c.volume,
    reverse: Boolean(c.reverse),
    mute: Boolean(c.mute),
    earrape: Number(c.earrape) || 0,
    crash_dur: Number(c.crash_dur) || 0,
    crash_frag_ms: Number(c.crash_frag_ms) || 25,
    crash_mode: c.crash_mode || "audio",
  };
}

export function buildTranscodePayload() {
  const selectedLibs = getCheckedLibs();
  const elfLibs = selectedLibs.length === state.libs.length ? [] : selectedLibs;
  const elfSel = el("elf-mode-select");
  const elfInt = el("elf-intensity-input");
  const seedIn = el("seed-input");
  const codecSel = el("codec-select");
  const useHooksIn = el("use-hooks-input");
  const sanitizeIn = el("sanitize-output-input");
  const presetSel = el("preset-select");

  return {
    v1: state.v1.map((c) => ({
      path: c.path,
      is_image: Boolean(c.is_image),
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
      ...normalizeClipCrop(c),
      mute: Boolean(c.mute),
      mosh_after: Boolean(c.mosh_after),
      bloom: Number(c.bloom),
      earrape: Number(c.earrape) || 0,
      crash_dur: Number(c.crash_dur) || 0,
      crash_frag_ms: Number(c.crash_frag_ms) || 25,
      crash_mode: c.crash_mode || "both",
    })),
    v2: state.v2.map((c) => ({
      path: c.path,
      is_image: Boolean(c.is_image),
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
      ...normalizeClipCrop(c),
      mute: Boolean(c.mute),
      earrape: Number(c.earrape) || 0,
      keyframes: cloneV2Keyframes(c.keyframes),
    })),
    a1: state.a1.map(mapAudioClipPayload),
    a2: state.a2.map(mapAudioClipPayload),
    a3: state.a3.map(mapAudioClipPayload),
    muted_tracks: { ...state.mutedTracks },
    fx_tracks: state.mutedTracks?.fx ? [] : cloneFxTracks(state.fxTracks).filter((t) => !t.muted),
    segments: (state.mutedTracks?.fx ? [] : state.segments)
      .filter((s) => {
        const track = Array.isArray(state.fxTracks)
          ? state.fxTracks.find((t) => t.id === s.trackId)
          : null;
        return !(track && track.muted);
      })
      .slice()
      .sort((a, b) => a.start - b.start)
      .map((s) => ({
        start: s.start,
        end: s.end,
        mode: s.mode === "none" ? "none" : "custom",
        fade_in: Math.max(0, Number(s.fade_in) || 0),
        fade_out: Math.max(0, Number(s.fade_out) || 0),
        hooks: cloneHooks(s.hooks),
        keyframes: Array.isArray(s.keyframes) ? cloneKeyframes(s.keyframes) : [],
      })),
    hooks: cloneHooks(state.globalHooks),
    elf_mode: elfSel ? elfSel.value : "none",
    elf_intensity: elfInt ? Number(elfInt.value) : 0.25,
    elf_libs: elfLibs,
    seed: Number((seedIn && seedIn.value) || 42),
    codec: codecSel ? codecSel.value : "libx264",
    use_hooks: useHooksIn ? Boolean(useHooksIn.checked) : true,
    sanitize: Boolean(sanitizeIn && sanitizeIn.checked),
    preset: (presetSel && presetSel.value) || null,
  };
}

function updateOutputMetrics(data, includeQuality = true) {
  if (includeQuality) {
    const m = data.metrics || {};
    const psnrEl = el("metric-psnr");
    const ssimEl = el("metric-ssim");
    const audEl = el("metric-audrms");
    if (psnrEl) psnrEl.textContent = m.psnr_db != null ? `${m.psnr_db.toFixed(2)} dB` : "-";
    if (ssimEl) ssimEl.textContent = m.ssim != null ? m.ssim.toFixed(5) : "-";
    if (audEl) audEl.textContent = m.aud_rms != null ? m.aud_rms.toFixed(5) : "-";
  }
  const sizeEl = el("metric-size");
  const durEl = el("metric-duration");
  if (sizeEl) sizeEl.textContent = formatBytes(data.size);
  if (durEl) durEl.textContent = data.duration != null ? `${data.duration} s` : "-";
}

function applyOutputResult(data) {
  const outVid = el("output-video");
  if (outVid && data.output_url) outVid.src = data.output_url;
  const abVid = el("ab-output-video");
  if (abVid && data.output_url) abVid.src = data.output_url;
  const outEmpty = el("output-empty");
  if (outEmpty && data.output_url) outEmpty.classList.add("hidden");

  const dl = el("download-link");
  if (dl && data.output_url) {
    dl.href = data.output_url;
    dl.download = data.filename || "";
    dl.classList.remove("hidden");
  }

  state.lastOutputFilename = data.filename || "";
  const sanBtn = el("output-sanitize-btn");
  if (sanBtn) sanBtn.classList.toggle("hidden", !state.lastOutputFilename);
}

export async function runTranscode() {
  if (state.v1.length === 0 && state.v2.length === 0 && state.a1.length === 0) return null;

  const payload = buildTranscodePayload();
  const logOut = el("log-output");

  setJobControlsBusy(true, "transcoding", "busy");
  setTranscodeProgress(true, 0, "preparing", "both");
  try {
    const res = await fetch("/api/transcode", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const startData = await res.json();
    if (!res.ok || !startData.ok || !startData.job_id) {
      if (logOut) logOut.textContent = startData.stderr || startData.error || "Failed to start transcode";
      setStatus("failed", "err");
      return null;
    }

    const job = await pollJob(startData.job_id, "both");
    const data = job.result || {};
    if (logOut) logOut.textContent = data.stderr || data.error || "";
    if (job.status === "error" || !data.ok) {
      setStatus("failed", "err");
      return null;
    }

    applyOutputResult(data);
    const readyBadge = el("output-ready-badge");
    if (readyBadge) readyBadge.classList.remove("hidden");
    emit("tab:switch", "output");
    updateOutputMetrics(data, true);
    showToast("Render complete", "ok");
    return data;
  } catch (err) {
    if (logOut) logOut.textContent = String(err);
    setStatus("error", "err");
    return null;
  } finally {
    setTranscodeProgress(false, 0, "preparing", "both");
    setJobControlsBusy(false, "");
  }
}

export async function sanitizeOutput() {
  if (state.busy || !state.lastOutputFilename) return null;
  const logOut = el("log-output");

  setJobControlsBusy(true, "sanitizing", "busy");
  setTranscodeProgress(true, 0, "sanitizing", "output");
  try {
    const res = await fetch("/api/sanitize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: state.lastOutputFilename }),
    });
    const startData = await res.json();
    if (!res.ok || !startData.ok || !startData.job_id) {
      if (logOut) logOut.textContent = startData.stderr || startData.error || "Failed to start sanitize";
      setStatus("failed", "err");
      return null;
    }

    const job = await pollJob(startData.job_id, "output");
    const data = job.result || {};
    if (logOut) logOut.textContent = data.stderr || data.error || "";
    if (job.status === "error" || !data.ok) {
      setStatus("failed", "err");
      return null;
    }

    applyOutputResult(data);
    updateOutputMetrics(data, false);
    showToast("Output sanitized", "ok");
    return data;
  } catch (err) {
    if (logOut) logOut.textContent = String(err);
    setStatus("error", "err");
    return null;
  } finally {
    setTranscodeProgress(false, 0, "preparing", "output");
    setJobControlsBusy(false, "");
  }
}

export async function resetLibs() {
  const logOut = el("log-output");
  setJobControlsBusy(true, "resetting", "busy");
  try {
    const res = await fetch("/api/reset", { method: "POST" });
    const data = await res.json();
    if (logOut) {
      logOut.textContent = [data.stdout, data.stderr].filter(Boolean).join("\n") || "work/patched/ restored.";
    }
    showToast(data.ok ? "Libraries reset" : "Reset failed", data.ok ? "ok" : "err");
    return data;
  } catch (err) {
    if (logOut) logOut.textContent = String(err);
    setStatus("error", "err");
    return null;
  } finally {
    setJobControlsBusy(false, "");
  }
}

export function toggleLogDrawer() {
  const det = el("log-details");
  const btn = el("log-toggle-btn");
  if (state.activeTab !== "output") {
    emit("tab:switch", "output");
    if (det) det.open = true;
  } else if (det) {
    det.open = !det.open;
  }
  if (det && btn) {
    btn.classList.toggle("active", state.activeTab === "output" && det.open);
  }
}
