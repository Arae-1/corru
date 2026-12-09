/**
 * WebGL2 Live-FX Renderer with automatic 2D Canvas fallback.
 *
 * Replaces the CPU getImageData/putImageData pixel loop for real-time preview
 * of Corru's visual glitch/corruption hooks using GPU fragment shaders and
 * ping-pong framebuffers for temporal effects.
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
]);

function clamp(v, min, max) {
  return v < min ? min : v > max ? max : v;
}

export function effHookStrength(raw, intensity = 1.0) {
  return Math.pow(clamp((Number(raw) || 0) * (Number(intensity) || 0), 0, 1), 1.45);
}

function hasAnyActiveHook(hooks, intensity) {
  if (!hooks || intensity <= 0) return false;
  for (const key of LIVE_FX_HOOK_KEYS) {
    if ((Number(hooks[key]) || 0) > 0) return true;
  }
  return false;
}

function makeFramePrng(timeSec, baseSeed = 42) {
  let a = ((Math.floor((Number(timeSec) || 0) * 30) + (baseSeed | 0)) | 0) >>> 0;
  return function nextRand() {
    a = (a + 0x6d2b79f5) | 0;
    let z = Math.imul(a ^ (a >>> 15), 1 | a);
    z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z;
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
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
uniform int u_hasPrev;
uniform int u_freeze;
uniform int u_compositeMode;

// V1 + V2 GPU compositing uniforms
uniform int u_hasV1;
uniform vec4 u_v1Rect;       // normalized top-down: x, y, w, h
uniform vec2 u_v1Flip;       // flipH, flipV

uniform int u_hasV2;
uniform vec4 u_v2Rect;       // normalized top-down: x, y, w, h
uniform vec2 u_v2Flip;       // flipH, flipV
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

// Per-frame PRNG parameters
uniform float u_tearPhase;
uniform float u_tearFreq;
uniform float u_tearAmp;
uniform float u_tearBandY;
uniform float u_tearBandH;
uniform float u_tearBandShift;

uniform float u_cA;
uniform float u_cB;
uniform int u_xorMask;
uniform float u_bitProb;
uniform float u_interlaceJitter;

uniform int u_poisonCount;
uniform vec4 u_poisonGeom[36];   // x0, x1, y, mode
uniform vec3 u_poisonColor[36];  // r, g, b (0..255)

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

// Compute warped UV coordinates (top-down pixel space -> UV space)
vec2 warpUV(vec2 uv) {
  float w = u_resolution.x;
  float h = u_resolution.y;
  float px = clamp(floor(uv.x * w), 0.0, w - 1.0);
  float pyTop = clamp(floor((1.0 - uv.y) * h), 0.0, h - 1.0);

  // 1. Macroblock scramble (16x16 blocks)
  if (u_eBlock > 0.0) {
    float cols = floor(w / 16.0);
    float rows = floor(h / 16.0);
    if (cols * rows > 1.0) {
      float bx = floor(px / 16.0);
      float by = floor(pyTop / 16.0);
      if (bx < cols && by < rows) {
        float hSwap = hash21(vec2(bx + u_frameSeed * 7.13, by + u_frameSeed * 3.71));
        if (hSwap < u_eBlock * 0.65) {
          float tx = floor(hash21(vec2(bx * 1.9 + u_frameSeed, by * 2.3)) * cols);
          float ty = floor(hash21(vec2(by * 3.1 + u_frameSeed, bx * 1.3)) * rows);
          px = tx * 16.0 + mod(px, 16.0);
          pyTop = ty * 16.0 + mod(pyTop, 16.0);
        }
      }
    }
  }

  // 2. Horizontal slice jitter
  if (u_eSlice > 0.0) {
    float sliceCount = max(6.0, floor(10.0 + u_eSlice * 28.0));
    float sliceH = max(2.0, floor(h / sliceCount));
    float sliceIdx = floor(pyTop / sliceH);
    float maxShift = max(1.0, floor(w * 0.18 * u_eSlice));
    if (hash11(sliceIdx + u_frameSeed * 17.3) <= 0.25 + u_eSlice * 0.65) {
      float dx = floor((hash11(sliceIdx * 1.7 + u_frameSeed * 31.1) * 2.0 - 1.0) * maxShift + 0.5);
      px = mod(px - dx + w, w);
    }
  }

  // 3. VHS scanline tear
  if (u_eTear > 0.0) {
    float shift = floor(sin(pyTop * u_tearFreq + u_tearPhase) * u_tearAmp + 0.5);
    if (pyTop >= u_tearBandY && pyTop < u_tearBandY + u_tearBandH) {
      shift += u_tearBandShift;
    } else if (hash11(pyTop + u_frameSeed * 13.7) < u_eTear * 0.08) {
      shift += floor((hash11(pyTop * 2.3 + u_frameSeed * 5.9) * 2.0 - 1.0) * w * 0.08 * u_eTear + 0.5);
    }
    px = mod(px - shift + w, w);
  }

  return vec2((px + 0.5) / w, 1.0 - (pyTop + 0.5) / h);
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
      col = texture(u_v1Tex, vec2(lx, 1.0 - ly)).rgb;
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
      vec4 v2Sample = texture(u_v2Tex, vec2(lx, 1.0 - ly));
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

vec3 sampleBase(vec2 uv) {
  vec2 wuv = warpUV(uv);
  vec3 rgb = sampleComposite(wuv);

  // 4. Gravity pixel melt (luma-driven downward drip)
  if (u_eMelt > 0.0) {
    float px = floor(uv.x * u_resolution.x);
    float colStep = u_eMelt > 0.4 ? 1.0 : 2.0;
    if (mod(px, colStep) < 0.5 && hash11(px + u_frameSeed * 19.1) <= 0.35 + u_eMelt * 0.65) {
      float maxDrip = max(2.0, floor(u_eMelt * 28.0));
      float dyStep = 1.0 / u_resolution.y;
      for (int d = 1; d <= 28; d++) {
        if (float(d) > maxDrip) break;
        vec2 aboveUv = vec2(uv.x, uv.y + float(d) * dyStep);
        if (aboveUv.y > 1.0) break;
        vec3 aboveRgb = sampleComposite(warpUV(aboveUv));
        float luma = dot(aboveRgb, vec3(0.299, 0.587, 0.114));
        if (luma > 0.549) {
          float dripLen = floor(((luma - 0.549) / 0.451) * maxDrip);
          if (dripLen >= float(d)) {
            rgb = mix(rgb, aboveRgb, 0.75);
            break;
          }
        }
      }
    }
  }

  return rgb;
}

vec3 sampleShifted(vec2 uv) {
  vec3 rgb = sampleBase(uv);
  if (u_eShift > 0.0) {
    float shiftUv = max(1.0, floor(u_eShift * 18.0 + 0.5)) / u_resolution.x;
    rgb.r = sampleBase(vec2(min(1.0 - 0.5 / u_resolution.x, uv.x + shiftUv), uv.y)).r;
    rgb.b = sampleBase(vec2(max(0.5 / u_resolution.x, uv.x - shiftUv), uv.y)).b;
  }
  return rgb;
}

void main() {
  if (u_freeze == 1 && u_hasPrev == 1) {
    outColor = texture(u_prevTex, v_uv);
    return;
  }

  vec3 rgb = sampleShifted(v_uv);
  float w = u_resolution.x;
  float h = u_resolution.y;
  int px = int(floor(v_uv.x * w));
  int pyTop = int(floor((1.0 - v_uv.y) * h));

  // 6. DCT 8x8 block edge ringing
  if (u_eEdge > 0.0) {
    bool isRowEdge = (pyTop & 7) == 0;
    bool isColEdge = (px & 7) == 0;
    if (isRowEdge || isColEdge) {
      vec2 nUv = isRowEdge
        ? vec2(v_uv.x, min(1.0 - 0.5 / h, v_uv.y + 1.0 / h))
        : vec2(max(0.5 / w, v_uv.x - 1.0 / w), v_uv.y);
      vec3 nRgb = sampleShifted(nUv);
      rgb = clamp(rgb + (rgb - nRgb) * (u_eEdge * 1.45), 0.0, 1.0);
    }
  }

  // 7a. Color matrix skew
  if (u_eColor > 0.0) {
    float nr = rgb.r * (1.0 - abs(u_cA) * 0.4) + rgb.g * u_cA - rgb.b * u_cB * 0.5;
    float ng = rgb.g * (1.0 - abs(u_cB) * 0.4) + rgb.b * u_cB - rgb.r * u_cA * 0.5;
    float nb = rgb.b * (1.0 - abs(u_cA + u_cB) * 0.25) + rgb.r * (u_cA - u_cB) * 0.5;
    rgb = clamp(vec3(nr, ng, nb), 0.0, 1.0);
  }

  // 7b. Chroma swap
  if (u_eSwap > 0.0) {
    float luma = dot(rgb, vec3(0.299, 0.587, 0.114));
    vec3 swapped = vec3(
      luma + (rgb.b - luma) * 1.1,
      luma + (rgb.r - luma) * 0.8,
      luma + (rgb.g - luma) * 1.1
    );
    rgb = clamp(mix(rgb, swapped, u_eSwap), 0.0, 1.0);
  }

  // 7c. Luma quantization
  if (u_eQuant > 0.0) {
    float quantStep = max(1.0, floor(u_eQuant * 64.0 + 0.5)) / 255.0;
    rgb = clamp(floor(rgb / quantStep + 0.5) * quantStep, 0.0, 1.0);
  }

  // 7d. Bitplane rotation / XOR
  if (u_eBit > 0.0 && ((px ^ pyTop) & 7) < int(u_bitProb * 8.0)) {
    ivec3 irgb = clamp(ivec3(floor(rgb * 255.0 + 0.5)), 0, 255);
    irgb.r ^= u_xorMask;
    irgb.g ^= (u_xorMask >> 1);
    irgb.b ^= ((u_xorMask << 1) & 255);
    rgb = vec3(irgb) / 255.0;
  }

  // 7e. Temporal effects using ping-pong previous frame texture
  if (u_hasPrev == 1) {
    if (u_eEcho > 0.0) {
      vec3 prevRgb = texture(u_prevTex, v_uv).rgb;
      rgb = mix(rgb, prevRgb, u_eEcho * 0.72);
    }
    if (u_eTrail > 0.0) {
      vec3 prevTrail = texture(u_prevTex, v_uv).rgb * (u_eTrail * 0.88);
      if (prevTrail.r > rgb.r) rgb.r = rgb.r * 0.35 + prevTrail.r * 0.65;
      if (prevTrail.g > rgb.g) rgb.g = rgb.g * 0.35 + prevTrail.g * 0.65;
      if (prevTrail.b > rgb.b) rgb.b = rgb.b * 0.35 + prevTrail.b * 0.65;
    }
    if (u_eInterlace > 0.0 && (pyTop & 1) == 1) {
      float jx = clamp(float(px) + u_interlaceJitter, 0.0, w - 1.0);
      vec3 prevInterlace = texture(u_prevTex, vec2((jx + 0.5) / w, v_uv.y)).rgb;
      rgb = mix(rgb, prevInterlace, u_eInterlace * 0.85);
    }
  }

  // 8. Decoder memory poison streaks
  if (u_ePoison > 0.0 && u_poisonCount > 0) {
    ivec3 irgb = clamp(ivec3(floor(rgb * 255.0 + 0.5)), 0, 255);
    bool poisoned = false;
    for (int s = 0; s < 36; s++) {
      if (s >= u_poisonCount) break;
      vec4 g = u_poisonGeom[s];
      if (pyTop == int(g.z) && float(px) >= g.x && float(px) < g.y) {
        ivec3 fill = ivec3(u_poisonColor[s]);
        if (g.w < 0.35) {
          irgb ^= fill;
        } else if (g.w < 0.7) {
          irgb = fill;
        } else {
          irgb.r = (irgb.r + fill.r) & 255;
          irgb.g = fill.g;
          irgb.b = irgb.b ^ 255;
        }
        poisoned = true;
      }
    }
    if (poisoned) {
      rgb = vec3(irgb) / 255.0;
    }
  }

  outColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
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

    // 2D fallback buffers
    this._prev2dData = null;
    this._scratch2dData = null;
    this._fallbackCompositeCanvas = null;
    this._fallbackCompositeCtx = null;

    this._onContextLost = (e) => {
      e.preventDefault();
      this._hasPrev = false;
      this._hasV1Tex = false;
      this._hasV2Tex = false;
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
      "u_resolution", "u_frameSeed", "u_hasPrev", "u_freeze", "u_compositeMode",
      "u_hasV1", "u_v1Rect", "u_v1Flip",
      "u_hasV2", "u_v2Rect", "u_v2Flip", "u_v2Rotation", "u_v2Opacity", "u_v2Blend",
      "u_showV2Sel", "u_v2SelRect", "u_snapGuides",
      "u_eColor", "u_eSwap", "u_eShift", "u_eQuant", "u_eBit", "u_eTear",
      "u_eSlice", "u_eBlock", "u_eMelt", "u_eEdge", "u_eEcho", "u_eTrail",
      "u_eInterlace", "u_ePoison",
      "u_tearPhase", "u_tearFreq", "u_tearAmp", "u_tearBandY", "u_tearBandH", "u_tearBandShift",
      "u_cA", "u_cB", "u_xorMask", "u_bitProb", "u_interlaceJitter",
      "u_poisonCount", "u_poisonGeom[0]", "u_poisonColor[0]",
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
        ctx.drawImage(v1.source, -dw / 2, -dh / 2, dw, dh);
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
        ctx.drawImage(v2.source, -dw / 2, -dh / 2, dw, dh);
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
    const eColor = active ? effHookStrength(hooks.color_matrix, intensity) : 0;
    const eSwap = active ? effHookStrength(hooks.chroma_swap, intensity) : 0;
    const eShift = active ? effHookStrength(hooks.chroma_shift, intensity) : 0;
    const eQuant = active ? effHookStrength(hooks.luma_quant, intensity) : 0;
    const eBit = active ? effHookStrength(hooks.bitplane_rot, intensity) : 0;
    const eTear = active ? effHookStrength(hooks.scanline_tear, intensity) : 0;
    const eSlice = active ? effHookStrength(hooks.slice_jitter, intensity) : 0;
    const eBlock = active ? effHookStrength(hooks.block_scramble, intensity) : 0;
    const eMelt = active ? effHookStrength(hooks.pixel_melt, intensity) : 0;
    const eEdge = active ? effHookStrength(hooks.edge_ring, intensity) : 0;
    const eEcho = active ? effHookStrength(hooks.temporal_echo, intensity) : 0;
    const eTrail = active ? effHookStrength(hooks.feedback_trail, intensity) : 0;
    const eInterlace = active ? effHookStrength(hooks.interlace_hell, intensity) : 0;
    const ePoison = active ? effHookStrength(hooks.mem_poison, intensity) : 0;
    const eChaos = active ? effHookStrength(hooks.frame_chaos, intensity) : 0;

    const rand = makeFramePrng(timeSec, seed);
    const freezeFrame = eChaos > 0 && this._hasPrev && rand() < eChaos * 0.72 ? 1 : 0;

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
        gl.uniform4f(this._uniforms.u_v1Rect, v1.rect.dx / w, v1.rect.dy / h, v1.rect.dw / w, v1.rect.dh / h);
        gl.uniform2f(this._uniforms.u_v1Flip, v1.flipH ? 1 : 0, v1.flipV ? 1 : 0);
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
        gl.uniform4f(this._uniforms.u_v2Rect, v2.rect.dx / w, v2.rect.dy / h, v2.rect.dw / w, v2.rect.dh / h);
        gl.uniform2f(this._uniforms.u_v2Flip, v2.flipH ? 1 : 0, v2.flipV ? 1 : 0);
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
    gl.uniform1f(this._uniforms.u_frameSeed, ((Math.floor(timeSec * 30) + seed) & 0xffff) * 0.01);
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

    if (eTear > 0) {
      gl.uniform1f(this._uniforms.u_tearPhase, rand() * Math.PI * 2);
      gl.uniform1f(this._uniforms.u_tearFreq, 0.04 + eTear * 0.14);
      gl.uniform1f(this._uniforms.u_tearAmp, eTear * w * 0.06);
      gl.uniform1f(this._uniforms.u_tearBandY, Math.floor(rand() * h));
      gl.uniform1f(this._uniforms.u_tearBandH, Math.max(4, Math.floor(h * (0.04 + eTear * 0.12))));
      gl.uniform1f(this._uniforms.u_tearBandShift, Math.round((rand() * 2 - 1) * w * 0.2 * eTear));
    }

    const xorMask =
      eBit > 0
        ? (Math.floor(rand() * 255) & Math.min(255, Math.floor(eBit * 192))) |
          (eBit > 0.5 ? 0x24 : 0x08)
        : 0;
    gl.uniform1i(this._uniforms.u_xorMask, xorMask);
    gl.uniform1f(this._uniforms.u_bitProb, eBit * 0.65);

    const interlaceJitter = eInterlace > 0 ? Math.round((rand() * 2 - 1) * eInterlace * 10) : 0;
    gl.uniform1f(this._uniforms.u_interlaceJitter, interlaceJitter);

    const cA = (rand() * 2 - 1) * eColor * 0.75;
    const cB = (rand() * 2 - 1) * eColor * 0.75;
    gl.uniform1f(this._uniforms.u_cA, cA);
    gl.uniform1f(this._uniforms.u_cB, cB);

    if (ePoison > 0) {
      const streaks = Math.min(36, Math.max(2, Math.floor(ePoison * 36)));
      const geom = new Float32Array(streaks * 4);
      const colors = new Float32Array(streaks * 3);
      for (let s = 0; s < streaks; s++) {
        const sy = Math.floor(rand() * h);
        const sx = Math.floor(rand() * w);
        const runLen = Math.max(8, Math.floor(rand() * w * (0.1 + ePoison * 0.35)));
        geom[s * 4] = sx;
        geom[s * 4 + 1] = Math.min(w, sx + runLen);
        geom[s * 4 + 2] = sy;
        geom[s * 4 + 3] = rand();
        colors[s * 3] = Math.floor(rand() * 256);
        colors[s * 3 + 1] = Math.floor(rand() * 256);
        colors[s * 3 + 2] = Math.floor(rand() * 256);
      }
      gl.uniform1i(this._uniforms.u_poisonCount, streaks);
      gl.uniform4fv(this._uniforms["u_poisonGeom[0]"], geom);
      gl.uniform3fv(this._uniforms["u_poisonColor[0]"], colors);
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

  _render2D(source, w, h, hooks, intensity, timeSec, seed) {
    const ctx = this.ctx2d;
    const active = hasAnyActiveHook(hooks, intensity);
    const rand = makeFramePrng(timeSec, seed);
    const eChaos = active ? effHookStrength(hooks.frame_chaos, intensity) : 0;

    if (eChaos > 0 && this._prev2dData && this._prev2dData.length === w * h * 4 && rand() < eChaos * 0.72) {
      const held = new ImageData(new Uint8ClampedArray(this._prev2dData), w, h);
      ctx.putImageData(held, 0, 0);
      return;
    }

    ctx.drawImage(source, 0, 0, w, h);
    if (!active) {
      const imgData = ctx.getImageData(0, 0, w, h);
      if (!this._prev2dData || this._prev2dData.length !== imgData.data.length) {
        this._prev2dData = new Uint8ClampedArray(imgData.data.length);
      }
      this._prev2dData.set(imgData.data);
      return;
    }

    const eColor = effHookStrength(hooks.color_matrix, intensity);
    const eSwap = effHookStrength(hooks.chroma_swap, intensity);
    const eShift = effHookStrength(hooks.chroma_shift, intensity);
    const eQuant = effHookStrength(hooks.luma_quant, intensity);
    const eBit = effHookStrength(hooks.bitplane_rot, intensity);
    const eTear = effHookStrength(hooks.scanline_tear, intensity);
    const eSlice = effHookStrength(hooks.slice_jitter, intensity);
    const eBlock = effHookStrength(hooks.block_scramble, intensity);
    const eMelt = effHookStrength(hooks.pixel_melt, intensity);
    const eEdge = effHookStrength(hooks.edge_ring, intensity);
    const eEcho = effHookStrength(hooks.temporal_echo, intensity);
    const eTrail = effHookStrength(hooks.feedback_trail, intensity);
    const eInterlace = effHookStrength(hooks.interlace_hell, intensity);
    const ePoison = effHookStrength(hooks.mem_poison, intensity);

    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const len = data.length;
    const rowStride = w * 4;

    if (eTear > 0 || eSlice > 0 || eBlock > 0 || eMelt > 0 || eShift > 0 || eEdge > 0) {
      if (!this._scratch2dData || this._scratch2dData.length !== len) {
        this._scratch2dData = new Uint8ClampedArray(len);
      }
    }
    const scratch = this._scratch2dData;

    if (eBlock > 0) {
      scratch.set(data);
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
              data[off1 + px] = scratch[off2 + px];
            }
          }
        }
      }
    }

    if (eSlice > 0) {
      scratch.set(data);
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
            data[dst] = scratch[src];
            data[dst + 1] = scratch[src + 1];
            data[dst + 2] = scratch[src + 2];
          }
        }
      }
    }

    if (eTear > 0) {
      scratch.set(data);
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
          data[dst] = scratch[src];
          data[dst + 1] = scratch[src + 1];
          data[dst + 2] = scratch[src + 2];
        }
      }
    }

    if (eMelt > 0) {
      scratch.set(data);
      const maxDrip = Math.max(2, Math.floor(eMelt * 28));
      const colStep = eMelt > 0.4 ? 1 : 2;
      for (let x = 0; x < w; x += colStep) {
        if (rand() > 0.35 + eMelt * 0.65) continue;
        let carryR = scratch[x * 4];
        let carryG = scratch[x * 4 + 1];
        let carryB = scratch[x * 4 + 2];
        let dripLeft = 0;
        for (let y = 0; y < h; y++) {
          const idx = (y * w + x) * 4;
          const r = scratch[idx];
          const g = scratch[idx + 1];
          const b = scratch[idx + 2];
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

    if (eShift > 0) {
      scratch.set(data);
      const shiftPx = Math.max(1, Math.round(eShift * 18));
      for (let y = 0; y < h; y++) {
        const rowOff = y * rowStride;
        for (let x = 0; x < w; x++) {
          const rx = Math.min(w - 1, x + shiftPx);
          const bx = Math.max(0, x - shiftPx);
          const dst = rowOff + x * 4;
          data[dst] = scratch[rowOff + rx * 4];
          data[dst + 2] = scratch[rowOff + bx * 4 + 2];
        }
      }
    }

    if (eEdge > 0) {
      scratch.set(data);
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
            const diff = scratch[idx + c] - scratch[nIdx + c];
            data[idx + c] = clamp(Math.round(scratch[idx + c] + diff * ringGain), 0, 255);
          }
        }
      }
    }

    const hasPrev = this._prev2dData !== null && this._prev2dData.length === len;
    if (
      eColor > 0 ||
      eSwap > 0 ||
      eQuant > 0 ||
      eBit > 0 ||
      (hasPrev && (eEcho > 0 || eTrail > 0 || eInterlace > 0))
    ) {
      const quantStep = eQuant > 0 ? Math.max(1, Math.round(eQuant * 64)) : 1;
      const xorMask =
        eBit > 0
          ? (Math.floor(rand() * 255) & Math.min(255, Math.floor(eBit * 192))) |
            (eBit > 0.5 ? 0x24 : 0x08)
          : 0;
      const bitProb = eBit * 0.65;
      const echoAlpha = eEcho * 0.72;
      const trailWeight = eTrail * 0.88;
      const interlaceMix = eInterlace * 0.85;
      const interlaceJitter = eInterlace > 0 ? Math.round((rand() * 2 - 1) * eInterlace * 10) : 0;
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
              r = r * (1 - echoAlpha) + this._prev2dData[i] * echoAlpha;
              g = g * (1 - echoAlpha) + this._prev2dData[i + 1] * echoAlpha;
              b = b * (1 - echoAlpha) + this._prev2dData[i + 2] * echoAlpha;
            }
            if (eTrail > 0) {
              const pr = this._prev2dData[i] * trailWeight;
              const pg = this._prev2dData[i + 1] * trailWeight;
              const pb = this._prev2dData[i + 2] * trailWeight;
              if (pr > r) r = r * 0.35 + pr * 0.65;
              if (pg > g) g = g * 0.35 + pg * 0.65;
              if (pb > b) b = b * 0.35 + pb * 0.65;
            }
            if (eInterlace > 0 && isOddRow) {
              const jx = clamp(x + interlaceJitter, 0, w - 1);
              const pi = rowOff + jx * 4;
              r = r * (1 - interlaceMix) + this._prev2dData[pi] * interlaceMix;
              g = g * (1 - interlaceMix) + this._prev2dData[pi + 1] * interlaceMix;
              b = b * (1 - interlaceMix) + this._prev2dData[pi + 2] * interlaceMix;
            }
          }

          data[i] = r;
          data[i + 1] = g;
          data[i + 2] = b;
        }
      }
    }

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
    if (!this._prev2dData || this._prev2dData.length !== len) {
      this._prev2dData = new Uint8ClampedArray(len);
    }
    this._prev2dData.set(data);
  }

  resetHistory() {
    this._hasPrev = false;
    this._prev2dData = null;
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
    this._scratch2dData = null;
    this._hasPrev = false;
  }
}
