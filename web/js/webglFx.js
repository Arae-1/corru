/**
 * WebGL2 Live-FX Renderer with automatic 2D Canvas fallback.
 *
 * Aligns real-time browser preview with Corru's C DSP in src/corru_dsp.c,
 * src/corru_hooks.c, and src/corru_internal.h:
 * - fast_corru_eff strength curve
 * - YUV-space plane separation (Y-only vs U/V-only vs reduced chroma factors)
 * - C execution order and per-hook math
 * - Ping-pong framebuffers for temporal effects
 */

export const LIVE_FX_HOOK_KEYS = new Set([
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
  "frame_chaos",
  "video_brightness",
  "video_contrast",
  "video_saturation",
  "video_blur",
  "video_grayscale",
]);

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

function normalizeLayerCrop(crop) {
  if (!crop) return { l: 0, r: 0, t: 0, b: 0 };
  let l = clamp(Number(crop.l) || 0, 0, 0.92);
  let r = clamp(Number(crop.r) || 0, 0, 0.92);
  let t = clamp(Number(crop.t) || 0, 0, 0.92);
  let b = clamp(Number(crop.b) || 0, 0, 0.92);
  if (l + r > 0.92) {
    const s = 0.92 / (l + r);
    l *= s;
    r *= s;
  }
  if (t + b > 0.92) {
    const s = 0.92 / (t + b);
    t *= s;
    b *= s;
  }
  return { l, r, t, b };
}

function drawCropped2D(ctx, source, crop, dx, dy, dw, dh) {
  const c = normalizeLayerCrop(crop);
  if (c.l > 0 || c.r > 0 || c.t > 0 || c.b > 0) {
    const swFull = source.videoWidth || source.naturalWidth || source.width || 0;
    const shFull = source.videoHeight || source.naturalHeight || source.height || 0;
    if (swFull > 0 && shFull > 0) {
      const sx = swFull * c.l;
      const sy = shFull * c.t;
      const sw = Math.max(1, swFull * (1 - c.l - c.r));
      const sh = Math.max(1, shFull * (1 - c.t - c.b));
      ctx.drawImage(source, sx, sy, sw, sh, dx, dy, dw, dh);
      return;
    }
  }
  ctx.drawImage(source, dx, dy, dw, dh);
}

export function effHookStrength(raw, intensity = 1.0) {
  const x = clamp((Number(raw) || 0) * (Number(intensity) || 0), 0, 1);
  if (x <= 0) return 0;
  return x * (0.13 + 0.87 * Math.sqrt(x));
}

function hasAnyActiveHook(hooks, intensity) {
  if (!hooks) return false;
  if (Math.abs(Number(hooks.video_brightness) || 0) > 1e-4) return true;
  if (Math.abs(Number(hooks.video_contrast ?? 1) - 1) > 1e-4) return true;
  if (Math.abs(Number(hooks.video_saturation ?? 1) - 1) > 1e-4) return true;
  if (intensity <= 0) return false;
  for (const key of LIVE_FX_HOOK_KEYS) {
    if (key === "video_brightness" || key === "video_contrast" || key === "video_saturation") {
      continue;
    }
    if ((Number(hooks[key]) || 0) > 0) return true;
  }
  return false;
}

function makePrng(seedInt) {
  let a = seedInt >>> 0;
  return function nextRand() {
    a = (a + 0x6d2b79f5) | 0;
    let z = Math.imul(a ^ (a >>> 15), 1 | a);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

function makeFramePrng(timeSec, baseSeed = 42) {
  const frameIdx = Math.floor((Number(timeSec) || 0) * 30);
  return makePrng((frameIdx + (baseSeed | 0)) | 0);
}

function computeColorMatrixParams(seed, eColor) {
  if (eColor <= 0) {
    return { bright: 0, contrast: 1, sat: 1, skewU: 0, skewV: 0 };
  }
  const rng = makePrng(((seed | 0) ^ 0x55aa55aa) | 0);
  const bOff = (rng() * 2 - 1) * eColor * 0.1875;
  const cOff = eColor * 0.15625;
  const sSign = rng() < 0.5 ? 1.0 : -0.6;
  const sOff = eColor * 0.375 * sSign;
  const skewU = (rng() * 2 - 1) * eColor * 0.18;
  const skewV = (rng() * 2 - 1) * eColor * 0.18;
  return {
    bright: bOff,
    contrast: 1.0 + cOff,
    sat: Math.max(0, 1.0 + sOff),
    skewU,
    skewV,
  };
}

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_pos;
out vec2 v_uv;

void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;
precision highp int;

in vec2 v_uv;
out vec4 outColor;

uniform sampler2D u_sourceTex;
uniform sampler2D u_prevTex;
uniform sampler2D u_v1Tex;
uniform sampler2D u_v2Tex;

uniform vec2 u_resolution;
uniform float u_frameSeed;
uniform int u_frameIdx;
uniform int u_hasPrev;
uniform int u_freeze;
uniform int u_compositeMode;

// V1 + V2 GPU compositing uniforms
uniform int u_hasV1;
uniform vec4 u_v1Rect;       // normalized top-down: x, y, w, h
uniform vec2 u_v1Flip;       // flipH, flipV
uniform vec4 u_v1Crop;       // source-space margins: l, r, t, b

uniform int u_hasV2;
uniform vec4 u_v2Rect;       // normalized top-down: x, y, w, h
uniform vec2 u_v2Flip;       // flipH, flipV
uniform vec4 u_v2Crop;       // source-space margins: l, r, t, b
uniform float u_v2Rotation;  // radians
uniform float u_v2Opacity;
uniform int u_v2Blend;       // 0=normal,1=diff,2=screen,3=mult,4=add,5=overlay,6=excl

uniform int u_showV2Sel;
uniform vec4 u_v2SelRect;    // pixel top-down: x, y, w, h
uniform vec2 u_snapGuides;   // xGuide, yGuide

// Effective hook strengths (0..1)
uniform float u_eColor;
uniform float u_eSwap;
uniform float u_eShift;
uniform float u_eQuant;
uniform float u_eBit;
uniform float u_eTear;
uniform float u_eSlice;
uniform float u_eBlock;
uniform float u_eMelt;
uniform float u_eEdge;
uniform float u_eEcho;
uniform float u_eTrail;
uniform float u_eInterlace;
uniform float u_ePoison;

// Standard video effects
uniform float u_vBright;
uniform float u_vContrast;
uniform float u_vSat;
uniform float u_vBlur;
uniform float u_vGray;

// Stable seeded color_matrix parameters
uniform vec3 u_cmBCS;        // bright, contrast, sat
uniform vec2 u_cmSkew;       // skewU, skewV

// Per-frame parameters
uniform float u_tearPhase;
uniform float u_tearFreq;
uniform float u_tearAmp;
uniform float u_tearMod;

uniform vec2 u_trailDrift;   // dx, dy in pixels

uniform int u_poisonCount;
uniform vec4 u_poisonDst[16]; // dx0, dx1, dy, dstPlane (0=Y,1=U,2=V)
uniform vec4 u_poisonSrc[16]; // sx0, sy, srcPlane, unused

float hash11(float p) {
  p = fract(p * 0.1031);
  p *= p + 33.33;
  p *= p + p;
  return fract(p);
}

float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 rgbToYuv(vec3 rgb) {
  float y = dot(rgb, vec3(0.299, 0.587, 0.114));
  float u = (rgb.b - y) * 0.56433408;
  float v = (rgb.r - y) * 0.71326676;
  return vec3(y, u, v);
}

vec3 yuvToRgb(vec3 yuv) {
  float y = yuv.x;
  float u = yuv.y;
  float v = yuv.z;
  float r = y + 1.402 * v;
  float g = y - 0.344136 * u - 0.714136 * v;
  float b = y + 1.772 * u;
  return clamp(vec3(r, g, b), 0.0, 1.0);
}

vec3 blendV2(vec3 base, vec3 top, int mode) {
  if (mode == 1) return abs(base - top);
  if (mode == 2) return 1.0 - (1.0 - base) * (1.0 - top);
  if (mode == 3) return base * top;
  if (mode == 4) return min(base + top, 1.0);
  if (mode == 5) {
    return mix(
      2.0 * base * top,
      1.0 - 2.0 * (1.0 - base) * (1.0 - top),
      step(0.5, base)
    );
  }
  if (mode == 6) return base + top - 2.0 * base * top;
  return top;
}

vec3 sampleComposite(vec2 uv) {
  if (u_compositeMode == 0) {
    return texture(u_sourceTex, uv).rgb;
  }

  vec3 col = vec3(0.0);
  float topY = 1.0 - uv.y;

  if (u_hasV1 == 1 && u_v1Rect.z > 0.0 && u_v1Rect.w > 0.0) {
    float lx = (uv.x - u_v1Rect.x) / u_v1Rect.z;
    float ly = (topY - u_v1Rect.y) / u_v1Rect.w;
    if (lx >= 0.0 && lx <= 1.0 && ly >= 0.0 && ly <= 1.0) {
      if (u_v1Flip.x > 0.5) lx = 1.0 - lx;
      if (u_v1Flip.y > 0.5) ly = 1.0 - ly;
      float sx = u_v1Crop.x + lx * (1.0 - u_v1Crop.x - u_v1Crop.y);
      float sy = u_v1Crop.z + ly * (1.0 - u_v1Crop.z - u_v1Crop.w);
      col = texture(u_v1Tex, vec2(sx, 1.0 - sy)).rgb;
    }
  }

  if (u_hasV2 == 1 && u_v2Rect.z > 0.0 && u_v2Rect.w > 0.0 && u_v2Opacity > 0.0) {
    float lx = (uv.x - u_v2Rect.x) / u_v2Rect.z;
    float ly = (topY - u_v2Rect.y) / u_v2Rect.w;
    if (abs(u_v2Rotation) > 0.0001) {
      float aspect = (u_v2Rect.z * u_resolution.x) / max(1.0, u_v2Rect.w * u_resolution.y);
      vec2 p = vec2((lx - 0.5) * aspect, ly - 0.5);
      float c = cos(-u_v2Rotation);
      float s = sin(-u_v2Rotation);
      vec2 rp = vec2(p.x * c - p.y * s, p.x * s + p.y * c);
      lx = rp.x / aspect + 0.5;
      ly = rp.y + 0.5;
    }
    if (lx >= 0.0 && lx <= 1.0 && ly >= 0.0 && ly <= 1.0) {
      if (u_v2Flip.x > 0.5) lx = 1.0 - lx;
      if (u_v2Flip.y > 0.5) ly = 1.0 - ly;
      float sx = u_v2Crop.x + lx * (1.0 - u_v2Crop.x - u_v2Crop.y);
      float sy = u_v2Crop.z + ly * (1.0 - u_v2Crop.z - u_v2Crop.w);
      vec4 v2Sample = texture(u_v2Tex, vec2(sx, 1.0 - sy));
      float alpha = clamp(u_v2Opacity, 0.0, 1.0) * v2Sample.a;
      vec3 blended = blendV2(col, v2Sample.rgb, u_v2Blend);
      col = mix(col, blended, alpha);
    }
  }

  if (u_showV2Sel == 1) {
    float px = uv.x * u_resolution.x;
    float py = topY * u_resolution.y;
    float x0 = u_v2SelRect.x;
    float y0 = u_v2SelRect.y;
    float x1 = x0 + u_v2SelRect.z;
    float y1 = y0 + u_v2SelRect.w;
    bool onH = (abs(py - y0) <= 1.0 || abs(py - y1) <= 1.0) && px >= x0 && px <= x1 && mod(floor(px), 9.0) < 5.0;
    bool onV = (abs(px - x0) <= 1.0 || abs(px - x1) <= 1.0) && py >= y0 && py <= y1 && mod(floor(py), 9.0) < 5.0;
    if (onH || onV) {
      col = mix(col, vec3(0.22, 0.74, 0.97), 0.85);
    }
    if (u_snapGuides.x > 0.5 && abs(px - u_resolution.x * 0.5) <= 0.75 && mod(floor(py), 6.0) < 3.0) {
      col = mix(col, vec3(0.98, 0.80, 0.08), 0.65);
    }
    if (u_snapGuides.y > 0.5 && abs(py - u_resolution.y * 0.5) <= 0.75 && mod(floor(px), 6.0) < 3.0) {
      col = mix(col, vec3(0.98, 0.80, 0.08), 0.65);
    }
  }

  return col;
}

// Non-wrapping spatial warps (slice_jitter, scanline_tear, local block_scramble)
// Applied in reverse order of C's forward memmove/swap so inverse sampling matches C.
vec2 warpPlanePixel(float px, float pyTop, float eSlice, float eTear, float eBlock, float maxBs, float seedOff) {
  float w = u_resolution.x;
  float h = u_resolution.y;
  float seed = u_frameSeed + seedOff;

  // 3. Local pairwise block_scramble
  if (eBlock > 0.0 && w >= 32.0 && h >= 32.0) {
    float bs = (eBlock > 0.45 && maxBs >= 16.0) ? 16.0 : 8.0;
    float cols = floor(w / bs);
    float rows = floor(h / bs);
    if (cols >= 2.0 && rows >= 2.0) {
      float bx = floor(px / bs);
      float by = floor(pyTop / bs);
      if (bx < cols && by < rows) {
        float hSwap = hash21(vec2(bx + seed * 7.13, by + seed * 3.71));
        if (hSwap < eBlock * 0.28) {
          float dx = floor(hash21(vec2(bx * 1.9 + seed, by * 2.3)) * 9.0) - 4.0;
          float dy = floor(hash21(vec2(by * 3.1 + seed, bx * 1.3)) * 7.0) - 3.0;
          float tx = clamp(bx + dx, 0.0, cols - 1.0);
          float ty = clamp(by + dy, 0.0, rows - 1.0);
          px = tx * bs + mod(px, bs);
          pyTop = ty * bs + mod(pyTop, bs);
        }
      }
    }
  }

  // 2. scanline_tear (sine + periodic bursts, non-wrapping)
  if (eTear > 0.0 && w >= 16.0 && h >= 8.0) {
    float maxShift = min(floor(w / 3.0), 256.0);
    float shift = floor(sin(pyTop * u_tearFreq + u_tearPhase) * (eTear * 32.0) + 0.5);
    float modIdx = floor(pyTop / u_tearMod);
    float posInMod = mod(pyTop, u_tearMod);
    if (hash11(modIdx + seed * 11.7) < eTear * 0.45) {
      float burstLen = 2.0 + floor(hash11(modIdx * 2.1 + seed) * 6.0);
      if (posInMod < burstLen) {
        float mag = 1.0 + floor(hash11(modIdx * 3.7 + seed) * maxShift);
        float sgn = hash11(modIdx * 5.3 + seed) < 0.5 ? -1.0 : 1.0;
        shift += sgn * mag;
      }
    }
    shift = clamp(shift, -maxShift, maxShift);
    px = clamp(px - shift, 0.0, w - 1.0);
  }

  // 1. slice_jitter (variable-height bands, non-wrapping)
  if (eSlice > 0.0 && w >= 16.0 && h >= 4.0) {
    float maxShift = min(floor(w / 4.0), max(1.0, ceil(eSlice * 18.0)));
    float sliceIdx = floor(pyTop / 13.0);
    if (hash11(sliceIdx + seed * 17.3) < eSlice * 0.55) {
      float mag = 1.0 + floor(hash11(sliceIdx * 1.7 + seed * 31.1) * maxShift);
      float sgn = hash11(sliceIdx * 2.9 + seed * 19.7) < 0.5 ? -1.0 : 1.0;
      px = clamp(px - sgn * mag, 0.0, w - 1.0);
    }
  }

  return vec2(px, pyTop);
}

vec2 pixToUv(float px, float pyTop) {
  return vec2((clamp(px, 0.0, u_resolution.x - 1.0) + 0.5) / u_resolution.x,
              1.0 - (clamp(pyTop, 0.0, u_resolution.y - 1.0) + 0.5) / u_resolution.y);
}

float sampleYWarped(float px, float pyTop) {
  vec2 wp = warpPlanePixel(px, pyTop, u_eSlice, u_eTear, u_eBlock, 16.0, 0.0);
  return rgbToYuv(sampleComposite(pixToUv(wp.x, wp.y))).x;
}

vec2 sampleChromaWarped(float px, float pyTop) {
  vec2 wp = warpPlanePixel(px, pyTop, u_eSlice * 0.5, u_eTear * 0.7, u_eBlock * 0.7, 8.0, 41.7);
  return rgbToYuv(sampleComposite(pixToUv(wp.x, wp.y))).yz;
}

int applyBitplaneByte(int v, float strength, int px, int pyTop, int planeId, float seedOff) {
  int solarThresh = max(64, 256 - int(floor(strength * 180.0)));
  int solarXor = 0x80 | (((u_frameIdx + planeId) & 1) == 1 ? 0x40 : 0x20);
  if (v >= solarThresh) {
    v ^= solarXor;
  }

  float seed = u_frameSeed + seedOff;
  float bandIdx = floor(float(pyTop) / 14.0);
  if (hash11(bandIdx + seed * 23.1) < strength * 0.65) {
    int keepMask = strength > 0.7 ? 0xF3 : 0xFF;
    int rIdx = int(floor(hash11(bandIdx * 3.1 + seed) * 4.0)) & 3;
    int bandMask = (rIdx == 0) ? 0x15 : (rIdx == 1) ? 0x2A : (rIdx == 2) ? 0x0F : 0x33;
    if (hash11(bandIdx * 5.7 + seed) < 0.5) {
      v = (v & keepMask) ^ bandMask;
    } else if (((px + pyTop) & 3) == 0) {
      v ^= (bandMask << 1) & 0xFF;
    }
  }

  if (hash21(vec2(float(px) + seed * 11.3, float(pyTop) + seed * 7.9)) < strength * 0.18) {
    int bit = int(floor(hash21(vec2(float(px) * 1.7 + seed, float(pyTop) * 2.3)) * 7.0));
    v ^= (1 << bit);
  }
  return clamp(v, 0, 255);
}

void main() {
  if (u_freeze == 1 && u_hasPrev == 1) {
    outColor = texture(u_prevTex, v_uv);
    return;
  }

  float w = u_resolution.x;
  float h = u_resolution.y;
  float fpx = clamp(floor(v_uv.x * w), 0.0, w - 1.0);
  float fpy = clamp(floor((1.0 - v_uv.y) * h), 0.0, h - 1.0);
  int px = int(fpx);
  int pyTop = int(fpy);

  // Sample Y plane (with optional interlace_hell horizontal jitter)
  float yReadX = fpx;
  if (u_eInterlace > 0.0 && h >= 2.0) {
    int targetParity = u_frameIdx & 1;
    if ((pyTop & 1) != targetParity || u_eInterlace > 0.5) {
      float maxJit = min(w - 1.0, floor(u_eInterlace * 16.0 + 0.5));
      if (maxJit > 0.0) {
        float jit = floor(hash11(fpy + u_frameSeed * 29.3) * (maxJit + 1.0));
        if ((pyTop & 1) == 1) jit = -jit;
        yReadX = mod(fpx - jit + w, w);
      }
    }
  }

  float y = sampleYWarped(yReadX, fpy);

  // 8. edge_ring on Y (5-tap horizontal kernel + 8x8 DC offset)
  if (u_eEdge > 0.0 && w >= 8.0 && h >= 8.0) {
    float l2 = sampleYWarped(max(0.0, yReadX - 2.0), fpy);
    float r2 = sampleYWarped(min(w - 1.0, yReadX + 2.0), fpy);
    float l4 = sampleYWarped(max(0.0, yReadX - 4.0), fpy);
    float r4 = sampleYWarped(min(w - 1.0, yReadX + 4.0), fpy);
    float edge = 2.0 * y - l2 - r2;
    float ring = (l2 + r2) - (l4 + r4);

    float bx = floor(fpx / 8.0);
    float by = floor(fpy / 8.0);
    float bh = hash21(vec2(bx + u_frameSeed * 13.1, by + u_frameSeed * 7.7));
    float dcBase = (bh * 2.0 - 1.0) * (u_eEdge * 40.0 / 255.0);
    float boundDc = (u_eEdge * 28.0 / 255.0) * (hash21(vec2(bx * 3.1 + u_frameSeed, by * 2.7)) < 0.5 ? -1.0 : 1.0);
    float dc = ((px & 7) == 0 || (pyTop & 7) == 0) ? (dcBase + boundDc) : dcBase;

    y = clamp(y + edge * (u_eEdge * 1.15) - ring * (u_eEdge * 0.70) + dc, 0.0, 1.0);
  }

  // 9. pixel_melt on Y (downward bright column propagation)
  if (u_eMelt > 0.0 && h >= 2.0) {
    float thresh = max(24.0, 248.0 - floor(u_eMelt * 216.0)) / 255.0;
    float maxDrip = clamp(u_eMelt * 0.96, 0.0, 0.96);
    float decay = maxDrip;
    for (int d = 1; d <= 16; d++) {
      float ay = fpy - float(d);
      if (ay < 0.0) break;
      float xShift = 0.0;
      if (u_eMelt > 0.30 && hash11(ay + u_frameSeed * 43.1) < u_eMelt * 0.35) {
        xShift = hash11(ay * 2.3 + u_frameSeed) < 0.5 ? -1.0 : 1.0;
      }
      float aboveY = sampleYWarped(clamp(yReadX + xShift, 0.0, w - 1.0), ay);
      if (aboveY > thresh && aboveY > y) {
        float a = clamp(maxDrip * aboveY * pow(decay, float(d - 1) * 0.35), 0.0, 0.96);
        y = mix(y, aboveY, a);
      }
    }
  }

  // 4. luma_quant on Y (bitmask + spatial dither)
  if (u_eQuant > 0.0) {
    float shiftBits = clamp(1.0 + floor(u_eQuant * 4.5), 1.0, 5.0);
    float qStep = exp2(shiftBits);
    float halfStep = qStep * 0.5;
    float y255 = floor(y * 255.0 + 0.5);
    float qBase = floor(y255 / qStep) * qStep + halfStep;
    float ditherAmp = floor(u_eQuant * 8.0);
    float dither = (hash21(vec2(fpx + u_frameSeed * 5.3, fpy + u_frameSeed * 9.7)) * 2.0 - 1.0) * ditherAmp;
    float qMix = clamp(u_eQuant * 0.95, 0.0, 1.0);
    y = clamp(mix(y255, qBase + dither, qMix) / 255.0, 0.0, 1.0);
  }

  // 5. bitplane_rot on Y
  if (u_eBit > 0.0) {
    int y8 = clamp(int(floor(y * 255.0 + 0.5)), 0, 255);
    y8 = applyBitplaneByte(y8, u_eBit, px, pyTop, 0, 0.0);
    y = float(y8) / 255.0;
  }

  // 6, 7, 10. Temporal hooks on Y (temporal_echo, feedback_trail, interlace_hell comb)
  if (u_hasPrev == 1) {
    if (u_eEcho > 0.0) {
      vec2 echoUv = pixToUv(max(0.0, fpx - 2.0), fpy);
      float prevY = rgbToYuv(texture(u_prevTex, echoUv).rgb).x;
      float alpha = clamp(u_eEcho * 0.72, 0.0, 0.78);
      y = mix(y, prevY, alpha);
    }
    if (u_eTrail > 0.0) {
      vec2 trailUv = pixToUv(clamp(fpx - u_trailDrift.x, 0.0, w - 1.0),
                             clamp(fpy - u_trailDrift.y, 0.0, h - 1.0));
      float prevY = rgbToYuv(texture(u_prevTex, trailUv).rgb).x;
      float decay = 0.35 + 0.62 * u_eTrail;
      float persisted = clamp(prevY * (0.45 + 0.52 * prevY * prevY) * decay, 0.0, 1.0);
      float nextT = max(y, persisted);
      float tBlend = clamp(u_eTrail * 0.88, 0.0, 0.88);
      y = mix(y, nextT, tBlend);
    }
    if (u_eInterlace > 0.0 && (pyTop & 1) == (u_frameIdx & 1)) {
      float prevY = rgbToYuv(texture(u_prevTex, v_uv).rgb).x;
      y = mix(y, prevY, clamp(u_eInterlace, 0.0, 1.0));
    }
  }

  // Sample U/V planes (chroma_shift applies opposite U/V shifts + gain/bias)
  float uX = fpx;
  float vX = fpx;
  if (u_eShift > 0.0 && w >= 8.0) {
    float maxDx = floor(w / 4.0);
    float baseDx = clamp(floor(u_eShift * 14.0 + 0.5), 0.0, maxDx);
    float uJit = hash11(fpy + u_frameSeed * 3.7) < u_eShift ? (floor(hash11(fpy * 2.1 + u_frameSeed) * 3.0) - 1.0) : 0.0;
    float vJit = hash11(fpy + u_frameSeed * 7.3) < u_eShift ? (floor(hash11(fpy * 3.1 + u_frameSeed) * 3.0) - 1.0) : 0.0;
    uX = clamp(fpx - (baseDx + uJit), 0.0, w - 1.0);
    vX = clamp(fpx + (baseDx + vJit), 0.0, w - 1.0);
  }

  float u = sampleChromaWarped(uX, fpy).x;
  float v = sampleChromaWarped(vX, fpy).y;

  // chroma_shift gain & bias
  if (u_eShift > 0.0) {
    float fid = float(u_frameIdx);
    float gainU = 1.0 + 0.22 * u_eShift * sin(fid * 0.09);
    float gainV = 1.0 - 0.22 * u_eShift * sin(fid * 0.09);
    float biasU = (14.0 / 255.0) * u_eShift * cos(fid * 0.05);
    float biasV = -(14.0 / 255.0) * u_eShift * cos(fid * 0.05);
    u = clamp(u * gainU + biasU, -0.5, 0.5);
    v = clamp(v * gainV + biasV, -0.5, 0.5);
  }

  // chroma_swap (time-varying UV rotation + axis swap + luma-to-chroma bleed)
  if (u_eSwap > 0.0) {
    float angle = u_eSwap * 2.4 + mod(float(u_frameIdx), 360.0) * 0.02 * u_eSwap;
    float ca = cos(angle);
    float sa = sin(angle);
    float swapMix = u_eSwap > 0.35 ? clamp((u_eSwap - 0.35) / 0.65, 0.0, 1.0) : 0.0;
    float oneM = 1.0 - swapMix;
    float m00 = oneM * ca - swapMix * sa;
    float m01 = -oneM * sa - swapMix * ca;
    float m10 = oneM * sa - swapMix * ca;
    float m11 = oneM * ca + swapMix * sa;
    float lumaBleed = u_eSwap > 0.25 ? (u_eSwap - 0.25) * 0.70 : 0.0;
    float ln = y - 0.5;
    float nu = u * m00 + v * m01 + ln * (lumaBleed * ca);
    float nv = u * m10 + v * m11 + ln * (-lumaBleed * sa);
    u = clamp(nu, -0.5, 0.5);
    v = clamp(nv, -0.5, 0.5);
  }

  // bitplane_rot on U/V (0.45x)
  if (u_eBit > 0.0) {
    int u8 = clamp(int(floor(u * 255.0 + 128.0 + 0.5)), 0, 255);
    int v8 = clamp(int(floor(v * 255.0 + 128.0 + 0.5)), 0, 255);
    u8 = applyBitplaneByte(u8, u_eBit * 0.45, px, pyTop, 1, 17.3);
    v8 = applyBitplaneByte(v8, u_eBit * 0.45, px, pyTop, 2, 31.9);
    u = (float(u8) - 128.0) / 255.0;
    v = (float(v8) - 128.0) / 255.0;
  }

  // mem_poison (copy slices/rows from other frame locations across Y/U/V planes)
  if (u_ePoison > 0.0 && u_poisonCount > 0) {
    for (int s = 0; s < 16; s++) {
      if (s >= u_poisonCount) break;
      vec4 dst = u_poisonDst[s];
      if (pyTop == int(dst.z) && fpx >= dst.x && fpx < dst.y) {
        vec4 src = u_poisonSrc[s];
        float sx = src.x + (fpx - dst.x);
        vec3 srcYuv = rgbToYuv(sampleComposite(pixToUv(sx, src.y)));
        int sp = int(src.z);
        int dp = int(dst.w);
        float srcByte = (sp == 0) ? srcYuv.x : (sp == 1) ? (srcYuv.y + 0.5) : (srcYuv.z + 0.5);
        if (dp == 0) {
          y = clamp(srcByte, 0.0, 1.0);
        } else if (dp == 1) {
          u = clamp(srcByte - 0.5, -0.5, 0.5);
        } else {
          v = clamp(srcByte - 0.5, -0.5, 0.5);
        }
      }
    }
  }

  // color_matrix (stable seeded YUV transform)
  if (u_eColor > 0.0) {
    y = clamp((y - 0.5) * u_cmBCS.y + 0.5 + u_cmBCS.x, 0.0, 1.0);
    float cu = u * u_cmBCS.z + v * u_cmSkew.x;
    float cv = v * u_cmBCS.z + u * u_cmSkew.y;
    u = clamp(cu, -0.5, 0.5);
    v = clamp(cv, -0.5, 0.5);
  }

  // Standard video blur (compact 5x5 box sample matching radius feel)
  if (u_vBlur > 0.0) {
    float stepPx = 1.0 + u_vBlur * 3.0;
    vec3 accYuv = vec3(y, u, v);
    float wSum = 1.0;
    for (int dy = -2; dy <= 2; dy++) {
      for (int dx = -2; dx <= 2; dx++) {
        if (dx == 0 && dy == 0) continue;
        vec2 suv = pixToUv(clamp(fpx + float(dx) * stepPx, 0.0, w - 1.0),
                           clamp(fpy + float(dy) * stepPx, 0.0, h - 1.0));
        accYuv += rgbToYuv(sampleComposite(suv));
        wSum += 1.0;
      }
    }
    vec3 blurred = accYuv / wSum;
    float bMix = clamp(u_vBlur, 0.0, 1.0);
    y = mix(y, blurred.x, bMix);
    u = mix(u, blurred.y, bMix);
    v = mix(v, blurred.z, bMix);
  }

  // Standard video brightness, contrast, saturation, grayscale
  if (abs(u_vBright) > 0.0001 || abs(u_vContrast - 1.0) > 0.0001) {
    y = clamp((y - 0.5) * u_vContrast + 0.5 + u_vBright * 0.5, 0.0, 1.0);
  }
  if (abs(u_vSat - 1.0) > 0.0001 || u_vGray > 0.0) {
    float cScale = u_vSat * (1.0 - clamp(u_vGray, 0.0, 1.0));
    u = clamp(u * cScale, -0.5, 0.5);
    v = clamp(v * cScale, -0.5, 0.5);
  }

  outColor = vec4(yuvToRgb(vec3(y, u, v)), 1.0);
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL2 shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl, vsSrc, fsSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog);
    gl.deleteProgram(prog);
    throw new Error(`WebGL2 program link error: ${info}`);
  }
  return prog;
}

export class LiveFxRenderer {
  constructor(canvas, opts = {}) {
    if (!canvas) {
      throw new Error("LiveFxRenderer requires a target canvas element.");
    }
    this.canvas = canvas;
    this.baseSeed = Number.isFinite(opts.seed) ? opts.seed : 42;
    this.isWebGL = false;
    this.gl = null;
    this.ctx2d = null;

    this._program = null;
    this._vao = null;
    this._vbo = null;
    this._sourceTex = null;
    this._v1Tex = null;
    this._v2Tex = null;
    this._hasV1Tex = false;
    this._hasV2Tex = false;
    this._fboTex = [null, null];
    this._fbos = [null, null];
    this._uniforms = {};
    this._readIdx = 0;
    this._hasPrev = false;
    this._fboWidth = 0;
    this._fboHeight = 0;
    this._freezeRem = 0;

    // 2D fallback buffers
    this._prev2dData = null;
    this._prev2dY = null;
    this._trail2dY = null;
    this._interlace2dY = null;
    this._y2d = null;
    this._u2d = null;
    this._v2d = null;
    this._scratchPlane = null;
    this._prev2dW = 0;
    this._prev2dH = 0;
    this._fallbackCompositeCanvas = null;
    this._fallbackCompositeCtx = null;

    this._onContextLost = (e) => {
      e.preventDefault();
      this._hasPrev = false;
      this._hasV1Tex = false;
      this._hasV2Tex = false;
      this._freezeRem = 0;
    };
    this._onContextRestored = () => {
      if (this.isWebGL) {
        this._initWebGLResources();
      }
    };

    if (!opts.force2d && this._tryInitWebGL()) {
      this.isWebGL = true;
      if (typeof canvas.addEventListener === "function") {
        canvas.addEventListener("webglcontextlost", this._onContextLost, false);
        canvas.addEventListener("webglcontextrestored", this._onContextRestored, false);
      }
    } else {
      this.ctx2d = canvas.getContext("2d");
      if (!this.ctx2d) {
        throw new Error("LiveFxRenderer could not acquire WebGL2 or 2D context.");
      }
    }
  }

  _tryInitWebGL() {
    try {
      const gl = this.canvas.getContext("webgl2", {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: true,
        powerPreference: "high-performance",
      });
      if (!gl) return false;
      this.gl = gl;
      this._initWebGLResources();
      return true;
    } catch (_err) {
      this._cleanupWebGLResources();
      this.gl = null;
      return false;
    }
  }

  _initWebGLResources() {
    const gl = this.gl;
    this._program = createProgram(gl, VERTEX_SHADER_SRC, FRAGMENT_SHADER_SRC);

    this._vao = gl.createVertexArray();
    gl.bindVertexArray(this._vao);

    this._vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this._sourceTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._sourceTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);

    this._v1Tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._v1Tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this._v2Tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this._v2Tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    const uniformNames = [
      "u_sourceTex", "u_prevTex", "u_v1Tex", "u_v2Tex",
      "u_resolution", "u_frameSeed", "u_frameIdx", "u_hasPrev", "u_freeze", "u_compositeMode",
      "u_hasV1", "u_v1Rect", "u_v1Flip", "u_v1Crop",
      "u_hasV2", "u_v2Rect", "u_v2Flip", "u_v2Crop", "u_v2Rotation", "u_v2Opacity", "u_v2Blend",
      "u_showV2Sel", "u_v2SelRect", "u_snapGuides",
      "u_eColor", "u_eSwap", "u_eShift", "u_eQuant", "u_eBit", "u_eTear",
      "u_eSlice", "u_eBlock", "u_eMelt", "u_eEdge", "u_eEcho", "u_eTrail",
      "u_eInterlace", "u_ePoison",
      "u_vBright", "u_vContrast", "u_vSat", "u_vBlur", "u_vGray",
      "u_cmBCS", "u_cmSkew",
      "u_tearPhase", "u_tearFreq", "u_tearAmp", "u_tearMod",
      "u_trailDrift",
      "u_poisonCount", "u_poisonDst[0]", "u_poisonSrc[0]",
    ];
    this._uniforms = {};
    for (const name of uniformNames) {
      this._uniforms[name] = gl.getUniformLocation(this._program, name);
    }

    this._fboWidth = 0;
    this._fboHeight = 0;
    this._hasPrev = false;
    this._hasV1Tex = false;
    this._hasV2Tex = false;
  }

  _ensurePingPongFBOs(w, h) {
    if (this._fboWidth === w && this._fboHeight === h && this._fbos[0] && this._fbos[1]) {
      return;
    }
    const gl = this.gl;
    for (let i = 0; i < 2; i++) {
      if (this._fbos[i]) gl.deleteFramebuffer(this._fbos[i]);
      if (this._fboTex[i]) gl.deleteTexture(this._fboTex[i]);

      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);

      this._fboTex[i] = tex;
      this._fbos[i] = fbo;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this._fboWidth = w;
    this._fboHeight = h;
    this._hasPrev = false;
  }

  _cleanupWebGLResources() {
    const gl = this.gl;
    if (!gl) return;
    if (this._program) gl.deleteProgram(this._program);
    if (this._vao) gl.deleteVertexArray(this._vao);
    if (this._vbo) gl.deleteBuffer(this._vbo);
    if (this._sourceTex) gl.deleteTexture(this._sourceTex);
    if (this._v1Tex) gl.deleteTexture(this._v1Tex);
    if (this._v2Tex) gl.deleteTexture(this._v2Tex);
    for (let i = 0; i < 2; i++) {
      if (this._fbos[i]) gl.deleteFramebuffer(this._fbos[i]);
      if (this._fboTex[i]) gl.deleteTexture(this._fboTex[i]);
      this._fbos[i] = null;
      this._fboTex[i] = null;
    }
    this._program = null;
    this._vao = null;
    this._vbo = null;
    this._sourceTex = null;
    this._v1Tex = null;
    this._v2Tex = null;
    this._hasV1Tex = false;
    this._hasV2Tex = false;
  }

  _shouldHoldFrameChaos(eChaos, hasPrev, rand) {
    if (eChaos <= 0 || !hasPrev) {
      this._freezeRem = 0;
      return false;
    }
    if (this._freezeRem > 0) {
      this._freezeRem -= 1;
      return true;
    }
    if (rand() < eChaos * 0.18) {
      return true;
    }
    if (rand() < eChaos * 0.22) {
      this._freezeRem = 1 + Math.floor(rand() * (1 + Math.floor(eChaos * 4)));
    }
    return false;
  }

  renderFrame(sourceCanvasOrVideo, width, height, hooks = {}, timeSec = 0, opts = {}) {
    const w = Math.max(0, Math.floor(width));
    const h = Math.max(0, Math.floor(height));
    if (!sourceCanvasOrVideo || w <= 0 || h <= 0) return;
    if (typeof HTMLVideoElement !== "undefined" && sourceCanvasOrVideo instanceof HTMLVideoElement) {
      if (sourceCanvasOrVideo.readyState < 2) return;
    }

    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;

    const intensity = Number(opts.intensity ?? hooks?.intensity ?? 1.0);
    const seed = Number.isFinite(opts.seed) ? opts.seed : this.baseSeed;

    if (this.isWebGL) {
      this._renderWebGL(sourceCanvasOrVideo, w, h, hooks, intensity, timeSec, seed);
    } else {
      this._render2D(sourceCanvasOrVideo, w, h, hooks, intensity, timeSec, seed);
    }
  }

  renderCompositeFrame(layers, width, height, hooks = {}, timeSec = 0, opts = {}) {
    const w = Math.max(0, Math.floor(width));
    const h = Math.max(0, Math.floor(height));
    if (w <= 0 || h <= 0) return;

    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;

    const intensity = Number(opts.intensity ?? hooks?.intensity ?? 1.0);
    const seed = Number.isFinite(opts.seed) ? opts.seed : this.baseSeed;

    if (this.isWebGL) {
      this._renderWebGL(null, w, h, hooks, intensity, timeSec, seed, layers || {});
    } else {
      if (!this._fallbackCompositeCanvas) {
        this._fallbackCompositeCanvas = document.createElement("canvas");
        this._fallbackCompositeCtx = this._fallbackCompositeCanvas.getContext("2d");
      }
      if (this._fallbackCompositeCanvas.width !== w) this._fallbackCompositeCanvas.width = w;
      if (this._fallbackCompositeCanvas.height !== h) this._fallbackCompositeCanvas.height = h;
      const ctx = this._fallbackCompositeCtx;
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, w, h);
      const v1 = layers?.v1;
      if (v1?.source && v1.rect) {
        const { dx, dy, dw, dh } = v1.rect;
        ctx.save();
        ctx.translate(dx + dw / 2, dy + dh / 2);
        ctx.scale(v1.flipH ? -1 : 1, v1.flipV ? -1 : 1);
        drawCropped2D(ctx, v1.source, v1.crop, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }
      const v2 = layers?.v2;
      if (v2?.source && v2.rect) {
        const { dx, dy, dw, dh } = v2.rect;
        ctx.save();
        ctx.globalAlpha = clamp(Number(v2.opacity ?? 1), 0, 1);
        ctx.globalCompositeOperation = v2.blendComposite || "source-over";
        ctx.translate(dx + dw / 2, dy + dh / 2);
        if (v2.rotation) ctx.rotate(v2.rotation);
        ctx.scale(v2.flipH ? -1 : 1, v2.flipV ? -1 : 1);
        drawCropped2D(ctx, v2.source, v2.crop, -dw / 2, -dh / 2, dw, dh);
        ctx.restore();
      }
      this._render2D(this._fallbackCompositeCanvas, w, h, hooks, intensity, timeSec, seed);
    }
  }

  _renderWebGL(source, w, h, hooks, intensity, timeSec, seed, layers = null) {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;

    this._ensurePingPongFBOs(w, h);

    const active = hasAnyActiveHook(hooks, intensity);
    const effScale = intensity > 0 ? intensity : 0;
    const eColor = effScale > 0 ? effHookStrength(hooks.color_matrix, effScale) : 0;
    const eSwap = effScale > 0 ? effHookStrength(hooks.chroma_swap, effScale) : 0;
    const eShift = effScale > 0 ? effHookStrength(hooks.chroma_shift, effScale) : 0;
    const eQuant = effScale > 0 ? effHookStrength(hooks.luma_quant, effScale) : 0;
    const eBit = effScale > 0 ? effHookStrength(hooks.bitplane_rot, effScale) : 0;
    const eTear = effScale > 0 ? effHookStrength(hooks.scanline_tear, effScale) : 0;
    const eSlice = effScale > 0 ? effHookStrength(hooks.slice_jitter, effScale) : 0;
    const eBlock = effScale > 0 ? effHookStrength(hooks.block_scramble, effScale) : 0;
    const eMelt = effScale > 0 ? effHookStrength(hooks.pixel_melt, effScale) : 0;
    const eEdge = effScale > 0 ? effHookStrength(hooks.edge_ring, effScale) : 0;
    const eEcho = effScale > 0 ? effHookStrength(hooks.temporal_echo, effScale) : 0;
    const eTrail = effScale > 0 ? effHookStrength(hooks.feedback_trail, effScale) : 0;
    const eInterlace = effScale > 0 ? effHookStrength(hooks.interlace_hell, effScale) : 0;
    const ePoison = effScale > 0 ? effHookStrength(hooks.mem_poison, effScale) : 0;
    const eChaos = effScale > 0 ? effHookStrength(hooks.frame_chaos, effScale) : 0;
    const vBright = active ? clamp(Number(hooks.video_brightness) || 0, -1, 1) : 0;
    const vContrast = active ? clamp(Number(hooks.video_contrast ?? 1), 0, 2) : 1;
    const vSat = active ? clamp(Number(hooks.video_saturation ?? 1), 0, 2) : 1;
    const vBlur = effScale > 0 ? clamp((Number(hooks.video_blur) || 0) * effScale, 0, 1) : 0;
    const vGray = effScale > 0 ? clamp((Number(hooks.video_grayscale) || 0) * effScale, 0, 1) : 0;

    const frameIdx = Math.floor((Number(timeSec) || 0) * 30);
    const rand = makeFramePrng(timeSec, seed);
    const freezeFrame = this._shouldHoldFrameChaos(eChaos, this._hasPrev, rand) ? 1 : 0;

    const compositeMode = layers ? 1 : 0;
    const isVideoReady = (src) =>
      src && (typeof HTMLVideoElement === "undefined" || !(src instanceof HTMLVideoElement) || (src.readyState >= 2 && !src.seeking));

    if (!freezeFrame) {
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      if (compositeMode) {
        const v1 = layers.v1;
        if (v1 && isVideoReady(v1.source)) {
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, this._v1Tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v1.source);
          this._hasV1Tex = true;
        } else if (!v1 || !v1.holdLast) {
          this._hasV1Tex = false;
        }
        const v2 = layers.v2;
        if (v2 && isVideoReady(v2.source)) {
          gl.activeTexture(gl.TEXTURE3);
          gl.bindTexture(gl.TEXTURE_2D, this._v2Tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, v2.source);
          this._hasV2Tex = true;
        } else if (!v2 || !v2.holdLast) {
          this._hasV2Tex = false;
        }
      } else if (source) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this._sourceTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }

    const writeIdx = 1 - this._readIdx;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbos[writeIdx]);
    gl.viewport(0, 0, w, h);

    gl.useProgram(this._program);
    gl.bindVertexArray(this._vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._sourceTex);
    gl.uniform1i(this._uniforms.u_sourceTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._fboTex[this._readIdx]);
    gl.uniform1i(this._uniforms.u_prevTex, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this._v1Tex);
    gl.uniform1i(this._uniforms.u_v1Tex, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this._v2Tex);
    gl.uniform1i(this._uniforms.u_v2Tex, 3);

    gl.uniform1i(this._uniforms.u_compositeMode, compositeMode);
    if (compositeMode) {
      const v1 = layers.v1;
      const hasV1 = Boolean(v1 && this._hasV1Tex && v1.rect);
      gl.uniform1i(this._uniforms.u_hasV1, hasV1 ? 1 : 0);
      if (hasV1) {
        const v1Crop = normalizeLayerCrop(v1.crop);
        gl.uniform4f(this._uniforms.u_v1Rect, v1.rect.dx / w, v1.rect.dy / h, v1.rect.dw / w, v1.rect.dh / h);
        gl.uniform2f(this._uniforms.u_v1Flip, v1.flipH ? 1 : 0, v1.flipV ? 1 : 0);
        gl.uniform4f(this._uniforms.u_v1Crop, v1Crop.l, v1Crop.r, v1Crop.t, v1Crop.b);
      }

      const v2 = layers.v2;
      const hasV2 = Boolean(v2 && this._hasV2Tex && v2.rect);
      gl.uniform1i(this._uniforms.u_hasV2, hasV2 ? 1 : 0);
      if (hasV2) {
        const BLEND_INDEX = {
          normal: 0,
          difference: 1,
          screen: 2,
          multiply: 3,
          addition: 4,
          overlay: 5,
          exclusion: 6,
        };
        const v2Crop = normalizeLayerCrop(v2.crop);
        gl.uniform4f(this._uniforms.u_v2Rect, v2.rect.dx / w, v2.rect.dy / h, v2.rect.dw / w, v2.rect.dh / h);
        gl.uniform2f(this._uniforms.u_v2Flip, v2.flipH ? 1 : 0, v2.flipV ? 1 : 0);
        gl.uniform4f(this._uniforms.u_v2Crop, v2Crop.l, v2Crop.r, v2Crop.t, v2Crop.b);
        gl.uniform1f(this._uniforms.u_v2Rotation, Number(v2.rotation) || 0);
        gl.uniform1f(this._uniforms.u_v2Opacity, clamp(Number(v2.opacity ?? 1), 0, 1));
        gl.uniform1i(this._uniforms.u_v2Blend, BLEND_INDEX[v2.blend] ?? 0);
      }

      const sel = layers.selectionBox;
      gl.uniform1i(this._uniforms.u_showV2Sel, sel ? 1 : 0);
      if (sel) {
        gl.uniform4f(this._uniforms.u_v2SelRect, sel.dx, sel.dy, sel.dw, sel.dh);
        gl.uniform2f(
          this._uniforms.u_snapGuides,
          layers.snapGuides?.x ? 1 : 0,
          layers.snapGuides?.y ? 1 : 0
        );
      }
    } else {
      gl.uniform1i(this._uniforms.u_hasV1, 0);
      gl.uniform1i(this._uniforms.u_hasV2, 0);
      gl.uniform1i(this._uniforms.u_showV2Sel, 0);
    }

    gl.uniform2f(this._uniforms.u_resolution, w, h);
    gl.uniform1f(this._uniforms.u_frameSeed, ((frameIdx + seed) & 0xffff) * 0.01);
    gl.uniform1i(this._uniforms.u_frameIdx, frameIdx & 0x7fffffff);
    gl.uniform1i(this._uniforms.u_hasPrev, this._hasPrev ? 1 : 0);
    gl.uniform1i(this._uniforms.u_freeze, freezeFrame);

    gl.uniform1f(this._uniforms.u_eColor, eColor);
    gl.uniform1f(this._uniforms.u_eSwap, eSwap);
    gl.uniform1f(this._uniforms.u_eShift, eShift);
    gl.uniform1f(this._uniforms.u_eQuant, eQuant);
    gl.uniform1f(this._uniforms.u_eBit, eBit);
    gl.uniform1f(this._uniforms.u_eTear, eTear);
    gl.uniform1f(this._uniforms.u_eSlice, eSlice);
    gl.uniform1f(this._uniforms.u_eBlock, eBlock);
    gl.uniform1f(this._uniforms.u_eMelt, eMelt);
    gl.uniform1f(this._uniforms.u_eEdge, eEdge);
    gl.uniform1f(this._uniforms.u_eEcho, eEcho);
    gl.uniform1f(this._uniforms.u_eTrail, eTrail);
    gl.uniform1f(this._uniforms.u_eInterlace, eInterlace);
    gl.uniform1f(this._uniforms.u_ePoison, ePoison);
    gl.uniform1f(this._uniforms.u_vBright, vBright);
    gl.uniform1f(this._uniforms.u_vContrast, vContrast);
    gl.uniform1f(this._uniforms.u_vSat, vSat);
    gl.uniform1f(this._uniforms.u_vBlur, vBlur);
    gl.uniform1f(this._uniforms.u_vGray, vGray);

    const cm = computeColorMatrixParams(seed, eColor);
    gl.uniform3f(this._uniforms.u_cmBCS, cm.bright, cm.contrast, cm.sat);
    gl.uniform2f(this._uniforms.u_cmSkew, cm.skewU, cm.skewV);

    if (eTear > 0) {
      gl.uniform1f(this._uniforms.u_tearPhase, frameIdx * 0.41 + rand() * 1.5);
      gl.uniform1f(this._uniforms.u_tearFreq, 0.035 + eTear * 0.11);
      gl.uniform1f(this._uniforms.u_tearAmp, eTear * 32.0);
      gl.uniform1f(this._uniforms.u_tearMod, 13 + Math.floor(rand() * 19));
    }

    if (eTrail > 0) {
      const dx = Math.round(eTrail * 6.0 * Math.cos(frameIdx * 0.05));
      const dy = Math.round(eTrail * 5.0 * Math.sin(frameIdx * 0.04));
      gl.uniform2f(this._uniforms.u_trailDrift, dx, dy);
    } else {
      gl.uniform2f(this._uniforms.u_trailDrift, 0, 0);
    }

    if (ePoison > 0 && w >= 32 && h >= 4 && rand() < clamp(ePoison * 5.0, 0, 1)) {
      const nCopies = Math.min(16, 1 + Math.floor(ePoison * 12));
      const dstArr = new Float32Array(nCopies * 4);
      const srcArr = new Float32Array(nCopies * 4);
      const maxC = Math.min(256, Math.floor(w / 2));
      let count = 0;
      for (let s = 0; s < nCopies; s++) {
        if (maxC < 16) continue;
        const clen = 16 + Math.floor(rand() * (maxC - 15));
        const dp = Math.floor(rand() * 3);
        const sp = Math.floor(rand() * 3);
        const dy = Math.floor(rand() * h);
        const sy = Math.floor(rand() * h);
        const dx = w > clen ? Math.floor(rand() * (w - clen)) : 0;
        const sx = w > clen ? Math.floor(rand() * (w - clen)) : 0;
        dstArr[count * 4] = dx;
        dstArr[count * 4 + 1] = dx + clen;
        dstArr[count * 4 + 2] = dy;
        dstArr[count * 4 + 3] = dp;
        srcArr[count * 4] = sx;
        srcArr[count * 4 + 1] = sy;
        srcArr[count * 4 + 2] = sp;
        srcArr[count * 4 + 3] = 0;
        count++;
      }
      gl.uniform1i(this._uniforms.u_poisonCount, count);
      if (count > 0) {
        gl.uniform4fv(this._uniforms["u_poisonDst[0]"], dstArr.subarray(0, count * 4));
        gl.uniform4fv(this._uniforms["u_poisonSrc[0]"], srcArr.subarray(0, count * 4));
      }
    } else {
      gl.uniform1i(this._uniforms.u_poisonCount, 0);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // Blit ping-pong FBO to default framebuffer (canvas)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this._fbos[writeIdx]);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    this._readIdx = writeIdx;
    this._hasPrev = true;
  }

  _ensure2dBuffers(w, h) {
    const pxCount = w * h;
    if (this._prev2dW !== w || this._prev2dH !== h) {
      this._prev2dData = null;
      this._prev2dY = null;
      this._trail2dY = null;
      this._interlace2dY = null;
      this._prev2dW = w;
      this._prev2dH = h;
    }
    if (!this._y2d || this._y2d.length !== pxCount) {
      this._y2d = new Uint8Array(pxCount);
      this._u2d = new Uint8Array(pxCount);
      this._v2d = new Uint8Array(pxCount);
      this._scratchPlane = new Uint8Array(pxCount);
    }
  }

  _shiftPlaneRowNonWrap(plane, rowOff, w, shift) {
    if (shift === 0) return;
    if (shift > 0) {
      const s = Math.min(shift, w - 1);
      plane.copyWithin(rowOff + s, rowOff, rowOff + w - s);
    } else {
      const s = Math.min(-shift, w - 1);
      plane.copyWithin(rowOff, rowOff + s, rowOff + w);
    }
  }

  _applySliceJitter2D(plane, w, h, strength, rand) {
    if (w < 16 || h < 4 || strength <= 0) return;
    const maxShift = Math.min(Math.floor(w / 4), Math.max(1, Math.ceil(strength * 18)));
    const jitProb = clamp(strength * 0.55, 0, 1);
    let bandRem = 4 + Math.floor(rand() * 16);
    let curShift = 0;

    for (let y = 0; y < h; y++) {
      if (bandRem <= 0) {
        bandRem = 4 + Math.floor(rand() * 20);
        if (rand() < jitProb) {
          const mag = 1 + Math.floor(rand() * maxShift);
          curShift = rand() < 0.5 ? -mag : mag;
        } else {
          curShift = 0;
        }
      }
      bandRem--;
      if (curShift !== 0) {
        this._shiftPlaneRowNonWrap(plane, y * w, w, curShift);
      }
    }
  }

  _applyScanlineTear2D(plane, w, h, strength, frameIdx, rand) {
    if (w < 16 || h < 8 || strength <= 0) return;
    const maxShift = Math.min(Math.floor(w / 3), 256);
    if (maxShift < 2) return;

    let phase = frameIdx * 0.41 + rand() * 1.5;
    const freq = 0.035 + strength * 0.11;
    const amp = strength * 32.0;
    const tearRowMod = 13 + Math.floor(rand() * 19);
    const tearProb = clamp(strength * 0.45, 0, 1);
    let tearActive = 0;
    let tearShift = 0;
    let tearRem = 0;

    for (let y = 0; y < h; y++) {
      if (tearRem <= 0) {
        tearRem = tearRowMod;
        if (rand() < tearProb) {
          tearActive = 2 + Math.floor(rand() * 6);
          const mag = 1 + Math.floor(rand() * maxShift);
          tearShift = rand() < 0.5 ? -mag : mag;
        }
      }
      tearRem--;

      let shift = Math.round(Math.sin(phase) * amp);
      phase += freq;
      if (tearActive > 0) {
        shift += tearShift;
        tearActive--;
      }
      shift = clamp(shift, -maxShift, maxShift);
      if (shift !== 0) {
        this._shiftPlaneRowNonWrap(plane, y * w, w, shift);
      }
    }
  }

  _applyBlockScramble2D(plane, w, h, strength, maxBs, rand) {
    if (w < 32 || h < 32 || strength <= 0) return;
    const bs = clamp(strength > 0.45 && maxBs >= 16 ? 16 : 8, 8, maxBs);
    const cols = Math.floor(w / bs);
    const rows = Math.floor(h / bs);
    if (cols < 2 || rows < 2) return;

    const fSwaps = strength * cols * rows * 0.28;
    let nSwaps = Math.floor(fSwaps);
    if (rand() < fSwaps - nSwaps) nSwaps++;
    if (nSwaps > 512) nSwaps = 512;

    const tmp = new Uint8Array(bs);
    for (let i = 0; i < nSwaps; i++) {
      const bx1 = Math.floor(rand() * cols);
      const by1 = Math.floor(rand() * rows);
      const bx2 = clamp(bx1 + Math.floor(rand() * 9) - 4, 0, cols - 1);
      const by2 = clamp(by1 + Math.floor(rand() * 7) - 3, 0, rows - 1);
      if (bx1 === bx2 && by1 === by2) continue;

      const p1 = by1 * bs * w + bx1 * bs;
      const p2 = by2 * bs * w + bx2 * bs;
      for (let r = 0; r < bs; r++) {
        const o1 = p1 + r * w;
        const o2 = p2 + r * w;
        tmp.set(plane.subarray(o1, o1 + bs));
        plane.copyWithin(o1, o2, o2 + bs);
        plane.set(tmp, o2);
      }
    }
  }

  _applyLumaQuant2D(plane, w, h, strength, rand) {
    if (strength <= 0) return;
    const shiftBits = clamp(1 + Math.floor(strength * 4.5), 1, 5);
    const mask = (0xff << shiftBits) & 0xff;
    const halfStep = 1 << (shiftBits - 1);
    const ditherAmp = Math.floor(strength * 8.0);
    const mix = clamp(strength * 0.95, 0, 1);
    const inv = 1 - mix;
    const len = w * h;

    if (ditherAmp <= 0) {
      for (let i = 0; i < len; i++) {
        const v = plane[i];
        const q = (v & mask) + halfStep;
        plane[i] = clamp(Math.round(inv * v + mix * q), 0, 255);
      }
      return;
    }

    const ditherSpan = 2 * ditherAmp + 1;
    for (let i = 0; i < len; i++) {
      const v = plane[i];
      const q = (v & mask) + halfStep;
      const n = Math.floor(rand() * ditherSpan) - ditherAmp;
      plane[i] = clamp(Math.round(inv * v + mix * (q + n)), 0, 255);
    }
  }

  _applyBitplaneRot2D(plane, w, h, strength, frameIdx, rand) {
    if (strength <= 0) return;
    const solarThresh = Math.max(64, 256 - Math.floor(strength * 180));
    const solarXor = 0x80 | ((frameIdx & 1) ? 0x40 : 0x20);
    const rotMasks = [0x15, 0x2a, 0x0f, 0x33];
    const keepMask = strength > 0.7 ? 0xf3 : 0xff;
    const bandProb = clamp(strength * 0.65, 0, 1);
    const pixProb = clamp(strength * 0.18, 0, 1);

    let bandRem = 6 + Math.floor(rand() * 18);
    let bandMode = 0;
    let bandMask = 0;

    for (let y = 0; y < h; y++) {
      if (bandRem <= 0) {
        bandRem = 4 + Math.floor(rand() * 24);
        if (rand() < bandProb) {
          bandMode = 1 + (rand() < 0.5 ? 0 : 1);
          bandMask = rotMasks[Math.floor(rand() * 4)];
        } else {
          bandMode = 0;
          bandMask = 0;
        }
      }
      bandRem--;

      const rowOff = y * w;
      if (bandMode === 0) {
        for (let x = 0; x < w; x++) {
          let v = plane[rowOff + x];
          if (v >= solarThresh) v ^= solarXor;
          plane[rowOff + x] = v;
        }
      } else if (bandMode === 1) {
        for (let x = 0; x < w; x++) {
          let v = plane[rowOff + x];
          if (v >= solarThresh) v ^= solarXor;
          plane[rowOff + x] = (v & keepMask) ^ bandMask;
        }
      } else {
        const b2 = (bandMask << 1) & 0xff;
        const targetMod = (4 - (y & 3)) & 3;
        for (let x = 0; x < w; x++) {
          let v = plane[rowOff + x];
          if (v >= solarThresh) v ^= solarXor;
          if ((x & 3) === targetMod) v ^= b2;
          plane[rowOff + x] = v;
        }
      }

      if (pixProb > 0) {
        for (let x = 0; x < w; x++) {
          if (rand() < pixProb) {
            const bit = Math.floor(rand() * 7);
            plane[rowOff + x] ^= 1 << bit;
          }
        }
      }
    }
  }

  _applyTemporalEcho2D(plane, w, h, strength) {
    if (strength <= 0) return;
    const len = w * h;
    if (!this._prev2dY || this._prev2dY.length !== len) {
      this._prev2dY = new Uint8Array(plane);
      return;
    }
    const alpha = clamp(strength * 0.72, 0, 0.78);
    const inv = 1 - alpha;
    const ebuf = this._prev2dY;
    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      const xLim = Math.min(w, 2);
      for (let x = 0; x < xLim; x++) {
        const cv = Math.round(inv * plane[rowOff + x] + alpha * ebuf[rowOff + x]);
        plane[rowOff + x] = cv;
        ebuf[rowOff + x] = cv;
      }
      for (let x = 2; x < w; x++) {
        const cv = Math.round(inv * plane[rowOff + x] + alpha * ebuf[rowOff + x - 2]);
        plane[rowOff + x] = cv;
        ebuf[rowOff + x] = cv;
      }
    }
  }

  _applyFeedbackTrail2D(plane, w, h, strength, frameIdx) {
    if (strength <= 0) return;
    const len = w * h;
    if (!this._trail2dY || this._trail2dY.length !== len) {
      this._trail2dY = new Uint8Array(plane);
      return;
    }
    const dx = Math.round(strength * 6.0 * Math.cos(frameIdx * 0.05));
    const dy = Math.round(strength * 5.0 * Math.sin(frameIdx * 0.04));
    const decay = 0.35 + 0.62 * strength;
    const blend = clamp(strength * 0.88, 0, 0.88);
    const inv = 1 - blend;
    const tbuf = this._trail2dY;

    const yStart = dy >= 0 ? h - 1 : 0;
    const yEnd = dy >= 0 ? -1 : h;
    const yStep = dy >= 0 ? -1 : 1;
    const xStart = dx >= 0 ? w - 1 : 0;
    const xEnd = dx >= 0 ? -1 : w;
    const xStep = dx >= 0 ? -1 : 1;

    for (let y = yStart; y !== yEnd; y += yStep) {
      const py = clamp(y - dy, 0, h - 1);
      const rowOff = y * w;
      const srcOff = py * w;
      for (let x = xStart; x !== xEnd; x += xStep) {
        const px = clamp(x - dx, 0, w - 1);
        const cur = plane[rowOff + x];
        const p = tbuf[srcOff + px];
        const bw = (p / 255) * (p / 255);
        const persisted = clamp(Math.round(p * (0.45 + 0.52 * bw) * decay), 0, 255);
        const nextT = cur > persisted ? cur : persisted;
        tbuf[rowOff + x] = nextT;
        plane[rowOff + x] = Math.round(inv * cur + blend * nextT);
      }
    }
  }

  _applyEdgeRing2D(plane, w, h, strength, frameIdx, seed) {
    if (w < 8 || h < 8 || strength <= 0) return;
    const edgeGain = strength * 1.15;
    const ringGain = strength * 0.7;
    const dcScale = strength * 40.0;
    const boundDc = Math.floor(strength * 28.0);
    const frameSeed = ((frameIdx * 83492791) ^ (seed | 0)) | 0;
    const rowCopy = this._scratchPlane;

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      rowCopy.set(plane.subarray(rowOff, rowOff + w));
      const byHash = ((y >> 3) * 19349663) ^ frameSeed;
      const yBound = (y & 7) === 0;

      for (let x0 = 0; x0 < w; x0 += 8) {
        const bx = x0 >> 3;
        let bh = Math.imul(bx, 73856093) ^ byHash;
        bh ^= bh >>> 13;
        const dcBase = Math.trunc(((bh & 0xff) / 127.5 - 1.0) * dcScale);
        const boundOff = (bh & 0x100) !== 0 ? boundDc : -boundDc;
        const dcInner = dcBase + (yBound ? boundOff : 0);
        const dcFirst = dcBase + boundOff;

        const xEnd = Math.min(w, x0 + 8);
        for (let x = x0; x < xEnd; x++) {
          const l2 = rowCopy[x >= 2 ? x - 2 : 0];
          const r2 = rowCopy[x + 2 < w ? x + 2 : w - 1];
          const l4 = rowCopy[x >= 4 ? x - 4 : 0];
          const r4 = rowCopy[x + 4 < w ? x + 4 : w - 1];
          const c = rowCopy[x];
          const edge = 2 * c - l2 - r2;
          const ring = l2 + r2 - (l4 + r4);
          const dc = x === x0 ? dcFirst : dcInner;
          plane[rowOff + x] = clamp(Math.round(c + edge * edgeGain - ring * ringGain + dc), 0, 255);
        }
      }
    }
  }

  _applyPixelMelt2D(plane, w, h, strength, rand) {
    if (h < 2 || strength <= 0) return;
    const thresh = Math.max(24, 248 - Math.floor(strength * 216));
    const maxDrip = clamp(strength * 0.96, 0, 0.96);
    const shiftProb = strength > 0.3 ? strength * 0.35 : 0;

    for (let y = 1; y < h; y++) {
      const prevOff = (y - 1) * w;
      const curOff = y * w;
      let xShift = 0;
      if (shiftProb > 0 && rand() < shiftProb) {
        xShift = rand() < 0.5 ? -1 : 1;
      }
      for (let x = 0; x < w; x++) {
        const sx = clamp(x + xShift, 0, w - 1);
        const p = plane[prevOff + sx];
        const c = plane[curOff + x];
        if (p > thresh && p > c) {
          const a = maxDrip * (p / 255);
          plane[curOff + x] = Math.round((1 - a) * c + a * p);
        }
      }
    }
  }

  _applyInterlaceHell2D(plane, w, h, strength, frameIdx, rand) {
    if (h < 2 || strength <= 0) return;
    const len = w * h;
    const havePrev = this._interlace2dY !== null && this._interlace2dY.length === len;
    if (!havePrev) {
      this._interlace2dY = new Uint8Array(plane);
    }
    const ibuf = this._interlace2dY;
    const comb = clamp(strength, 0, 1);
    const invComb = 1 - comb;
    const targetParity = frameIdx & 1;
    const maxJit = Math.min(w - 1, Math.round(strength * 16));
    const tmp = this._scratchPlane;

    for (let y = 0; y < h; y++) {
      const rowOff = y * w;
      if (havePrev && (y & 1) === targetParity) {
        tmp.set(plane.subarray(rowOff, rowOff + w));
        for (let x = 0; x < w; x++) {
          plane[rowOff + x] = Math.round(invComb * plane[rowOff + x] + comb * ibuf[rowOff + x]);
        }
        ibuf.set(tmp.subarray(0, w), rowOff);
      } else {
        ibuf.set(plane.subarray(rowOff, rowOff + w), rowOff);
      }

      if (maxJit > 0 && ((y & 1) !== targetParity || strength > 0.5)) {
        let jit = Math.floor(rand() * (maxJit + 1));
        if (y & 1) jit = -jit;
        this._shiftPlaneRowNonWrap(plane, rowOff, w, jit);
      }
    }
  }

  _applyChromaSwap2D(uPlane, vPlane, yPlane, w, h, strength, frameIdx) {
    if (strength <= 0) return;
    const angle = strength * 2.4 + (frameIdx % 360) * 0.02 * strength;
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const swapMix = strength > 0.35 ? clamp((strength - 0.35) / 0.65, 0, 1) : 0;
    const oneM = 1 - swapMix;
    const m00 = oneM * ca - swapMix * sa;
    const m01 = -oneM * sa - swapMix * ca;
    const m10 = oneM * sa - swapMix * ca;
    const m11 = oneM * ca + swapMix * sa;
    const lumaBleed = strength > 0.25 ? (strength - 0.25) * 0.7 : 0;
    const lbU = lumaBleed * ca;
    const lbV = -lumaBleed * sa;
    const len = w * h;

    for (let i = 0; i < len; i++) {
      const u = uPlane[i] - 128;
      const v = vPlane[i] - 128;
      const ln = lumaBleed > 0 ? yPlane[i] - 128 : 0;
      uPlane[i] = clamp(Math.round(128 + u * m00 + v * m01 + ln * lbU), 0, 255);
      vPlane[i] = clamp(Math.round(128 + u * m10 + v * m11 + ln * lbV), 0, 255);
    }
  }

  _applyChromaShift2D(plane, w, h, strength, dir, frameIdx, rand) {
    if (w < 8 || h < 2 || strength <= 0) return;
    const dx = clamp(Math.round(strength * 14.0), 0, Math.floor(w / 4)) * dir;
    const gain = 1.0 + dir * 0.22 * strength * Math.sin(frameIdx * 0.09);
    const bias = Math.round(dir * 14.0 * strength * Math.cos(frameIdx * 0.05));
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      lut[v] = clamp(Math.round((v - 128) * gain) + 128 + bias, 0, 255);
    }
    for (let y = 0; y < h; y++) {
      let rowDx = dx;
      if (rand() < strength) {
        rowDx += Math.floor(rand() * 3) - 1;
      }
      const rowOff = y * w;
      this._shiftPlaneRowNonWrap(plane, rowOff, w, rowDx);
      for (let x = 0; x < w; x++) {
        plane[rowOff + x] = lut[plane[rowOff + x]];
      }
    }
  }

  _applyMemPoison2D(planes, w, h, strength, rand) {
    if (w < 32 || h < 4 || strength <= 0) return;
    if (rand() >= clamp(strength * 5.0, 0, 1)) return;
    const nCopies = 1 + Math.floor(strength * 12);
    const maxC = Math.min(256, Math.floor(w / 2));
    if (maxC < 16) return;

    for (let i = 0; i < nCopies; i++) {
      const dp = Math.floor(rand() * 3);
      const sp = Math.floor(rand() * 3);
      const clen = 16 + Math.floor(rand() * (maxC - 15));
      const dy = Math.floor(rand() * h);
      const sy = Math.floor(rand() * h);
      const dx = w > clen ? Math.floor(rand() * (w - clen)) : 0;
      const sx = w > clen ? Math.floor(rand() * (w - clen)) : 0;
      const dstOff = dy * w + dx;
      const srcOff = sy * w + sx;
      planes[dp].set(planes[sp].subarray(srcOff, srcOff + clen), dstOff);
    }
  }

  _render2D(source, w, h, hooks, intensity, timeSec, seed) {
    this._ensure2dBuffers(w, h);
    const ctx = this.ctx2d;
    const active = hasAnyActiveHook(hooks, intensity);
    const frameIdx = Math.floor((Number(timeSec) || 0) * 30);
    const rand = makeFramePrng(timeSec, seed);
    const eChaos = active ? effHookStrength(hooks.frame_chaos, intensity) : 0;
    const hasPrevFrame = this._prev2dData !== null && this._prev2dData.length === w * h * 4;

    if (this._shouldHoldFrameChaos(eChaos, hasPrevFrame, rand)) {
      const held = new ImageData(new Uint8ClampedArray(this._prev2dData), w, h);
      ctx.putImageData(held, 0, 0);
      return;
    }

    ctx.drawImage(source, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const len = data.length;

    if (!active) {
      if (!this._prev2dData || this._prev2dData.length !== len) {
        this._prev2dData = new Uint8ClampedArray(len);
      }
      this._prev2dData.set(data);
      return;
    }

    const effScale = intensity > 0 ? intensity : 0;
    const eColor = effScale > 0 ? effHookStrength(hooks.color_matrix, effScale) : 0;
    const eSwap = effScale > 0 ? effHookStrength(hooks.chroma_swap, effScale) : 0;
    const eShift = effScale > 0 ? effHookStrength(hooks.chroma_shift, effScale) : 0;
    const eQuant = effScale > 0 ? effHookStrength(hooks.luma_quant, effScale) : 0;
    const eBit = effScale > 0 ? effHookStrength(hooks.bitplane_rot, effScale) : 0;
    const eTear = effScale > 0 ? effHookStrength(hooks.scanline_tear, effScale) : 0;
    const eSlice = effScale > 0 ? effHookStrength(hooks.slice_jitter, effScale) : 0;
    const eBlock = effScale > 0 ? effHookStrength(hooks.block_scramble, effScale) : 0;
    const eMelt = effScale > 0 ? effHookStrength(hooks.pixel_melt, effScale) : 0;
    const eEdge = effScale > 0 ? effHookStrength(hooks.edge_ring, effScale) : 0;
    const eEcho = effScale > 0 ? effHookStrength(hooks.temporal_echo, effScale) : 0;
    const eTrail = effScale > 0 ? effHookStrength(hooks.feedback_trail, effScale) : 0;
    const eInterlace = effScale > 0 ? effHookStrength(hooks.interlace_hell, effScale) : 0;
    const ePoison = effScale > 0 ? effHookStrength(hooks.mem_poison, effScale) : 0;
    const vBright = clamp(Number(hooks.video_brightness) || 0, -1, 1);
    const vContrast = clamp(Number(hooks.video_contrast ?? 1), 0, 2);
    const vSat = clamp(Number(hooks.video_saturation ?? 1), 0, 2);
    const vBlur = effScale > 0 ? clamp((Number(hooks.video_blur) || 0) * effScale, 0, 1) : 0;
    const vGray = effScale > 0 ? clamp((Number(hooks.video_grayscale) || 0) * effScale, 0, 1) : 0;

    const yPlane = this._y2d;
    const uPlane = this._u2d;
    const vPlane = this._v2d;
    const pxCount = w * h;

    for (let i = 0, p = 0; p < pxCount; i += 4, p++) {
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const y = 0.299 * r + 0.587 * g + 0.114 * b;
      yPlane[p] = clamp(Math.round(y), 0, 255);
      uPlane[p] = clamp(Math.round((b - y) * 0.56433408 + 128), 0, 255);
      vPlane[p] = clamp(Math.round((r - y) * 0.71326676 + 128), 0, 255);
    }

    // Y plane hooks (exact C order)
    if (eSlice > 0) this._applySliceJitter2D(yPlane, w, h, eSlice, rand);
    if (eTear > 0) this._applyScanlineTear2D(yPlane, w, h, eTear, frameIdx, rand);
    if (eBlock > 0) this._applyBlockScramble2D(yPlane, w, h, eBlock, 16, rand);
    if (eQuant > 0) this._applyLumaQuant2D(yPlane, w, h, eQuant, rand);
    if (eBit > 0) this._applyBitplaneRot2D(yPlane, w, h, eBit, frameIdx, rand);
    if (eEcho > 0) this._applyTemporalEcho2D(yPlane, w, h, eEcho);
    if (eTrail > 0) this._applyFeedbackTrail2D(yPlane, w, h, eTrail, frameIdx);
    if (eEdge > 0) this._applyEdgeRing2D(yPlane, w, h, eEdge, frameIdx, seed);
    if (eMelt > 0) this._applyPixelMelt2D(yPlane, w, h, eMelt, rand);
    if (eInterlace > 0) this._applyInterlaceHell2D(yPlane, w, h, eInterlace, frameIdx, rand);

    // Chroma swap on U/V + Y bleed
    if (eSwap > 0) this._applyChromaSwap2D(uPlane, vPlane, yPlane, w, h, eSwap, frameIdx);

    // U/V plane hooks (exact C order & reduced factors)
    if (eShift > 0 || eSlice > 0 || eTear > 0 || eBlock > 0 || eBit > 0 || eMelt > 0) {
      const uvPlanes = [uPlane, vPlane];
      for (let p = 0; p < 2; p++) {
        const cp = uvPlanes[p];
        const dir = p === 0 ? 1 : -1;
        if (eShift > 0) this._applyChromaShift2D(cp, w, h, eShift, dir, frameIdx, rand);
        if (eSlice > 0) this._applySliceJitter2D(cp, w, h, eSlice * 0.5, rand);
        if (eTear > 0) this._applyScanlineTear2D(cp, w, h, eTear * 0.7, frameIdx, rand);
        if (eBlock > 0) this._applyBlockScramble2D(cp, w, h, eBlock * 0.7, 8, rand);
        if (eBit > 0) this._applyBitplaneRot2D(cp, w, h, eBit * 0.45, frameIdx + p + 1, rand);
        if (eMelt > 0) this._applyPixelMelt2D(cp, w, h, eMelt * 0.8, rand);
      }
    }

    // mem_poison across Y/U/V planes
    if (ePoison > 0) {
      this._applyMemPoison2D([yPlane, uPlane, vPlane], w, h, ePoison, rand);
    }

    const cm = computeColorMatrixParams(seed, eColor);
    const cmBright255 = cm.bright * 255;
    const vBright128 = vBright * 128;
    const doStdBC = Math.abs(vBright) > 1e-4 || Math.abs(vContrast - 1) > 1e-4;
    const doStdC = Math.abs(vSat - 1) > 1e-4 || vGray > 0;
    const stdCScale = vSat * (1 - vGray);

    if (vBlur > 0) {
      const rY = Math.max(1, 1 + Math.round(vBlur * 7));
      const tmp = this._scratchPlane;
      const boxBlur = (plane, rad) => {
        const diam = 2 * rad + 1;
        for (let yy = 0; yy < h; yy++) {
          const rowOff = yy * w;
          let sum = 0;
          for (let k = -rad; k <= rad; k++) sum += plane[rowOff + clamp(k, 0, w - 1)];
          for (let xx = 0; xx < w; xx++) {
            tmp[rowOff + xx] = Math.round(sum / diam);
            sum += plane[rowOff + clamp(xx + rad + 1, 0, w - 1)] - plane[rowOff + clamp(xx - rad, 0, w - 1)];
          }
        }
        for (let xx = 0; xx < w; xx++) {
          let sum = 0;
          for (let k = -rad; k <= rad; k++) sum += tmp[clamp(k, 0, h - 1) * w + xx];
          for (let yy = 0; yy < h; yy++) {
            plane[yy * w + xx] = Math.round(sum / diam);
            sum += tmp[clamp(yy + rad + 1, 0, h - 1) * w + xx] - tmp[clamp(yy - rad, 0, h - 1) * w + xx];
          }
        }
      };
      boxBlur(yPlane, rY);
      const rC = Math.max(1, Math.round((rY + 1) / 2));
      boxBlur(uPlane, rC);
      boxBlur(vPlane, rC);
    }

    for (let i = 0, p = 0; p < pxCount; i += 4, p++) {
      let y = yPlane[p];
      let u = uPlane[p] - 128;
      let v = vPlane[p] - 128;
      if (eColor > 0) {
        y = clamp((y - 128) * cm.contrast + 128 + cmBright255, 0, 255);
        const nu = u * cm.sat + v * cm.skewU;
        const nv = v * cm.sat + u * cm.skewV;
        u = clamp(nu, -128, 127);
        v = clamp(nv, -128, 127);
      }
      if (doStdBC) {
        y = clamp((y - 128) * vContrast + 128 + vBright128, 0, 255);
      }
      if (doStdC) {
        u = clamp(u * stdCScale, -128, 127);
        v = clamp(v * stdCScale, -128, 127);
      }
      data[i] = clamp(Math.round(y + 1.402 * v), 0, 255);
      data[i + 1] = clamp(Math.round(y - 0.344136 * u - 0.714136 * v), 0, 255);
      data[i + 2] = clamp(Math.round(y + 1.772 * u), 0, 255);
    }

    ctx.putImageData(imgData, 0, 0);
    if (!this._prev2dData || this._prev2dData.length !== len) {
      this._prev2dData = new Uint8ClampedArray(len);
    }
    this._prev2dData.set(data);
  }

  resetHistory() {
    this._hasPrev = false;
    this._freezeRem = 0;
    this._prev2dData = null;
    this._prev2dY = null;
    this._trail2dY = null;
    this._interlace2dY = null;
  }

  resetTemporal() {
    this.resetHistory();
  }

  destroy() {
    if (typeof this.canvas?.removeEventListener === "function") {
      this.canvas.removeEventListener("webglcontextlost", this._onContextLost, false);
      this.canvas.removeEventListener("webglcontextrestored", this._onContextRestored, false);
    }
    this._cleanupWebGLResources();
    this.gl = null;
    this.ctx2d = null;
    this._prev2dData = null;
    this._prev2dY = null;
    this._trail2dY = null;
    this._interlace2dY = null;
    this._y2d = null;
    this._u2d = null;
    this._v2d = null;
    this._scratchPlane = null;
    this._prev2dW = 0;
    this._prev2dH = 0;
    this._freezeRem = 0;
    this._hasPrev = false;
  }
}
