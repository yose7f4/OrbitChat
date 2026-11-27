// OrbitChat — High-Performance Relativistic WebGL Black Hole Background
// Integrated directly from components/ui/blackhole-hero-section.tsx
(function() {
  'use strict';

  const canvas = document.getElementById('blackhole-canvas');
  if (!canvas) return;

  const VERT = `attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;
  const SCENE_FRAG = `precision highp float;

#define MAX_STEPS 180

/**
 * Seconds before the wound-up gas pattern hands over to a fresh copy. What
 * matters is how far the gas winds in one of these, which is this times the
 * spin — so a slow disc can afford a long cycle, and a long cycle is what you
 * want: every handover costs a little contrast while the two copies overlap.
 */
#define WIND_CYCLE 46.0

varying vec2 vUv;

uniform vec2  uRes;
uniform float uTime;
uniform vec3  uCamPos;
uniform vec3  uRight;
uniform vec3  uUp;
uniform vec3  uFwd;
uniform float uTanHalf;
uniform vec2  uFocus;
uniform float uSteps;
uniform float uSkyR;
uniform float uDiskIn;
uniform float uDiskOut;
uniform float uThick;
uniform float uDensity;
uniform float uSpin;
uniform float uGrain;
uniform float uBright;
uniform float uDoppler;
uniform vec3  uHot;
uniform vec3  uMid;
uniform vec3  uCool;
uniform float uStars;
uniform float uEncode;
uniform vec2  uJitter;
uniform float uSeed;

/* --- noise ---------------------------------------------------------------- */

float hash13(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

/** lod fades the finest octave out, for rays whose steps are too long to see it. */
float fbm(vec3 p, float lod) {
  float a = 0.5;
  float s = 0.0;
  for (int i = 0; i < 3; i++) {
    s += a * vnoise(p);
    p = p * 2.03 + vec3(11.3, 7.1, 3.7);
    a *= 0.5;
  }
  if (lod > 0.01) {
    s += (a * lod) * vnoise(p);
  }
  return s;
}

/* --- the gas -------------------------------------------------------------- */

/**
 * Density and colour of the disc at a point.
 *
 * The gas runs on Kepler orbits, so the inner rim laps the outer edge many
 * times over. Reading the turbulence in a frame that turns with the gas, at
 * each radius its own rate, is what shears the clouds into the trailing
 * spirals — nothing draws a spiral.
 */
void gasAt(vec3 p, float rd, float dt, out float dens, out vec3 tint, out float heat) {
  tint = vec3(0.0);
  heat = 0.0;
  float rn = clamp((rd - uDiskIn) / max(0.001, uDiskOut - uDiskIn), 0.0, 1.0);

  // A thin sheet at the rim, flaring outward.
  float tk = uThick * (0.35 + 1.25 * rn);
  float v = p.y / tk;
  float sheet = exp(-v * v);

  // Bright at the rim, gone by the outer edge, gone again just inside it.
  float invRd = uDiskIn / rd;
  float inner = smoothstep(0.0, 0.07, rn);
  float outer = 1.0 - smoothstep(0.45, 1.0, rn);
  float prof = inner * outer * (invRd * invRd);

  // Mathematically lossless early-out: max possible density is < 9.24 * sheet * prof * uDensity
  float preDens = sheet * prof * uDensity;
  if (preDens < 0.00010) {
    dens = 0.0;
    return;
  }

  // Detail the ray cannot resolve is detail it should not be asking for.
  float lod = clamp(1.0 - dt * uGrain * 14.0, 0.0, 1.0);

  float phi = atan(p.z, p.x);
  // Kepler: omega goes as r^-3/2.
  float omega = uSpin * invRd * sqrt(invRd);
  float lr = log(rd) * 1.1 + uSpin * uTime * 0.05;

  float u = uTime / WIND_CYCLE;
  float fA = fract(u);
  float fB = fract(u + 0.5);
  float w = abs(2.0 * fA - 1.0);

  float rdGrain = rd * uGrain;
  float clouds;
  if (w < 0.005) {
    float angA = phi + omega * fA * WIND_CYCLE;
    clouds = fbm(vec3(vec2(cos(angA), sin(angA)) * rdGrain, lr), lod);
  } else if (w > 0.995) {
    float angB = phi + omega * fB * WIND_CYCLE;
    clouds = fbm(vec3(vec2(cos(angB), sin(angB)) * rdGrain, lr + 40.0), lod);
  } else {
    float angA = phi + omega * fA * WIND_CYCLE;
    float angB = phi + omega * fB * WIND_CYCLE;
    float cloudsA = fbm(vec3(vec2(cos(angA), sin(angA)) * rdGrain, lr), lod);
    float cloudsB = fbm(vec3(vec2(cos(angB), sin(angB)) * rdGrain, lr + 40.0), lod);
    clouds = mix(cloudsA, cloudsB, w);
  }

  // Squared for the density only, so the gaps between the filaments go
  // properly dark instead of filling in as haze.
  float filaments = clouds * clouds * 1.75;

  dens = max(0.0, filaments * 1.5 - 0.30) * preDens * 4.6;
  if (dens <= 0.001) return;

  // Shakura–Sunyaev: T falls as r^-3/4. The colour ramp rides it.
  heat = pow(invRd, 0.8) * (0.72 + 0.55 * clouds);
  tint = mix(uCool, uMid, smoothstep(0.10, 0.52, heat));
  tint = mix(tint, uHot, smoothstep(0.52, 1.05, heat));
}

/* --- stars ---------------------------------------------------------------- */

vec3 starField(vec3 d) {
  vec3 a = abs(d);
  vec2 uv;
  float face;
  if (a.x >= a.y && a.x >= a.z)      { uv = d.yz / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z)               { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else                               { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }

  vec3 col = vec3(0.0);
  float layerScale = 90.0;
  float layerDecay = 1.0;
  for (int k = 0; k < 3; k++) {
    vec2 p = uv * layerScale;
    vec2 id = floor(p);
    vec2 f = fract(p) - 0.5;
    float h = hash13(vec3(id, face * 19.0));
    if (h > 0.965) {
      vec2 off = vec2(hash13(vec3(id, face + 11.0)), hash13(vec3(id, face + 23.0)));
      float dd = length(f - (off - 0.5) * 0.7);
      float s = smoothstep(0.055, 0.0, dd);
      float warm = hash13(vec3(id, face + 51.0));
      col += s * (0.6 + 4.5 * fract(h * 97.0))
           * mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.88, 0.72), warm)
           * layerDecay;
    }
    layerScale *= 2.2;
    layerDecay /= 2.2;
  }
  // A breath of dust, so the sky is not flat black between the points.
  col += vec3(0.013, 0.017, 0.030) * fbm(d * 2.6, 0.0);
  return col;
}

/* --- march ---------------------------------------------------------------- */

void main() {
  vec2 uv = (gl_FragCoord.xy + uJitter - uFocus * uRes) / uRes.y;
  vec3 dir = normalize(uFwd + (uv.x * uRight + uv.y * uUp) * 2.0 * uTanHalf);

  vec3 pos = uCamPos;
  vec3 vel = dir;

  // Angular momentum. Conserved, so it is read once and carried.
  vec3 hv = cross(pos, vel);
  float h2 = dot(hv, hv);
  float h = sqrt(h2);
  float swept = 0.0;

  vec3 col = vec3(0.0);
  float transmit = 1.0;
  bool captured = false;

  float diskIn2 = uDiskIn * uDiskIn;
  float diskOut2 = uDiskOut * uDiskOut;
  float diskRange = max(0.001, uDiskOut - uDiskIn);
  float skyR2 = uSkyR * uSkyR;
  float diskCheckR = uDiskOut * 1.25;
  float thick5 = uThick * 5.0;

  float jitter = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);

  for (int i = 0; i < MAX_STEPS; i++) {
    if (float(i) >= uSteps) break;

    float r2 = dot(pos, pos);
    if (r2 < 1.0) { captured = true; break; }          // through the horizon
    if (r2 > skyR2 && dot(pos, vel) > 0.0) break;     // gone, and not coming back
    if (transmit < 0.004) break;                      // nothing behind this is visible

    float invR = inversesqrt(r2);
    float r = r2 * invR;
    float dt = clamp(0.14 * (r - 1.0), 0.025, 1.1);

    // Never step more than half the way to the disc plane while the disc is
    // still in radial reach, or a grazing ray tunnels clean through it.
    if (r < diskCheckR) {
      float rn = clamp((r - uDiskIn) / diskRange, 0.0, 1.0);
      float tk = uThick * (0.35 + 1.25 * rn);
      dt = min(dt, max(tk * 0.38, abs(pos.y) * 0.5));
    }

    swept += h * dt / r2;
    float deep = exp(-1.3 * max(0.0, swept - 4.6));

    jitter = fract(jitter + 0.6180339887);
    vec3 mid = pos + vel * (dt * jitter);

    if (abs(mid.y) < thick5) {
      float rd2 = dot(mid.xz, mid.xz);
      if (rd2 > diskIn2 && rd2 < diskOut2) {
        float rd = sqrt(rd2);
        float dens;
        float heat;
        vec3 tint;
        gasAt(mid, rd, dt, dens, tint, heat);

        if (dens > 0.001) {
          vec3 tang = vec3(-mid.z, 0.0, mid.x) / rd;
          float beta = min(0.85, sqrt(0.5 / max(rd, 1.5)));
          float gam = inversesqrt(max(1e-4, 1.0 - beta * beta));
          vec3 toObs = -normalize(vel);
          float g = 1.0 / (gam * (1.0 - beta * dot(tang, toObs)));
          g *= sqrt(max(0.05, 1.0 - 1.0 / rd));
          float boost = pow(max(g, 0.02), 3.0 * uDoppler);

          vec3 shift = mix(
            vec3(1.0),
            g > 1.0 ? vec3(0.86, 0.94, 1.14) : vec3(1.15, 0.82, 0.62),
            clamp(abs(g - 1.0) * 1.6, 0.0, 1.0) * uDoppler
          );

          float emit = uBright * (0.26 + 2.0 * heat * heat);
          col += tint * shift * (emit * boost * dens * transmit * dt * deep);
          transmit *= exp(-dens * 0.30 * dt);
        }
      }
    }

    // u'' + u = 3M u², in Cartesian form.
    float invR2 = invR * invR;
    vec3 acc = (-1.5 * h2 * invR2 * invR2 * invR) * pos;
    vel += acc * dt;
    pos += vel * dt;
  }

  if (!captured && uStars > 0.001) {
    vec3 toHole = normalize(-uCamPos);
    float sI = length(cross(dir, toHole));
    float sS = length(cross(normalize(vel), toHole));
    float stretch = clamp(sI / max(1e-3, sS), 1.0, 40.0);
    col += starField(normalize(vel)) * uStars * transmit / stretch;
  }

  if (uEncode > 0.5) col = col / (1.0 + col);
  gl_FragColor = vec4(col, 1.0);
}`;
  const BLEND_FRAG = `precision highp float;
varying vec2 vUv;
uniform sampler2D uCur;
uniform sampler2D uPrev;
uniform float uAlpha;

void main() {
  vec3 c = texture2D(uCur, vUv).rgb;
  vec3 p = texture2D(uPrev, vUv).rgb;
  gl_FragColor = vec4(mix(p, c, uAlpha), 1.0);
}`;
  const BRIGHT_FRAG = `precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform float uDecode;
uniform float uPack;
uniform float uThreshold;

void main() {
  vec3 s = texture2D(uTex, vUv + uTexel * vec2(-1.0, -1.0)).rgb
         + texture2D(uTex, vUv + uTexel * vec2( 1.0, -1.0)).rgb
         + texture2D(uTex, vUv + uTexel * vec2(-1.0,  1.0)).rgb
         + texture2D(uTex, vUv + uTexel * vec2( 1.0,  1.0)).rgb;
  s *= 0.25;
  if (uDecode > 0.5) s = s / max(vec3(0.002), 1.0 - s);
  float l = max(s.r, max(s.g, s.b));
  s *= max(0.0, l - uThreshold) / max(0.0001, l);
  gl_FragColor = vec4(s * uPack, 1.0);
}`;
  const BLUR_FRAG = `precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uStep;

void main() {
  vec3 s = texture2D(uTex, vUv).rgb * 0.2270270;
  s += (texture2D(uTex, vUv + uStep * 1.3846154).rgb
      + texture2D(uTex, vUv - uStep * 1.3846154).rgb) * 0.3162162;
  s += (texture2D(uTex, vUv + uStep * 3.2307692).rgb
      + texture2D(uTex, vUv - uStep * 3.2307692).rgb) * 0.0702702;
  gl_FragColor = vec4(s, 1.0);
}`;
  const COMPOSITE_FRAG = `precision highp float;
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform vec2  uRes;
uniform float uDecode;
uniform float uPack;
uniform float uGlow;
uniform float uExposure;
uniform float uVignette;
uniform float uScrimDir;
uniform float uScrimAmt;
uniform float uSeed;

vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec3 scene = texture2D(uScene, vUv).rgb;
  if (uDecode > 0.5) scene = scene / max(vec3(0.002), 1.0 - scene);
  vec3 bloom = texture2D(uBloom, vUv).rgb / uPack;

  vec3 c = scene + bloom * uGlow;
  c = aces(c * uExposure);
  c = pow(max(c, 0.0), vec3(0.4545));

  // Corners down.
  vec2 d = vUv - 0.5;
  c *= 1.0 - uVignette * dot(d, d) * 1.9;

  // The edge the copy sits on: heavy at the edge, off quickly, so the middle
  // of the frame keeps its contrast instead of going grey.
  if (uScrimDir > 0.5) {
    float x = uScrimDir < 1.5 ? vUv.x
            : uScrimDir < 2.5 ? 1.0 - vUv.x
            : uScrimDir < 3.5 ? 1.0 - vUv.y
            : vUv.y;
    c *= 1.0 - uScrimAmt * pow(1.0 - clamp(x, 0.0, 1.0), 2.4);
  }

  // A grain of dither. Without it these long dark ramps band into rings.
  float n = fract(sin(dot(gl_FragCoord.xy + uSeed, vec2(12.9898, 78.233))) * 43758.5453);
  c += (n - 0.5) / 255.0;

  gl_FragColor = vec4(c, 1.0);
}`;

  const RAD = Math.PI / 180;

  function hexToLinear(hex) {
    const h = hex.trim().replace("#", "");
    const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h.slice(0, 6);
    const n = parseInt(full, 16);
    const srgb = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    return srgb.map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  }

  // Simulation props with smooth auto-orbit & interactive controls
  const props = {
    distance: 24,
    elevation: -5.5,
    azimuth: 0,
    orbitSpeed: 3.5,     // Gentle continuous rotation around hole
    roll: -20,
    fov: 44,
    diskInner: 3,
    diskOuter: 15,
    diskThickness: 0.26,
    diskDensity: 1.15,
    brightness: 1.25,
    spinSpeed: 0.065,
    grain: 0.48,
    doppler: 0.35,
    hotColor: "#FFF3DE",
    midColor: "#FF9838",
    coolColor: "#8E3A0B",
    starBrightness: 0.8,
    glow: 1.35,
    exposure: 1.0,
    vignette: 0.25,
    steps: 150,          // Balanced high-quality steps (TAA smooths edges)
    resolution: 0.55,    // Lower internal scale recovered cleanly via Halton TAA + Bloom
    maxDpr: 1.5,
    focus: [0.65, 0.45], // Positioned nicely behind chat feed
    scrim: "none",
    scrimStrength: 0.85,
    paused: false,
  };

  // Precompute static shader constants once
  const hotLinear = hexToLinear(props.hotColor);
  const midLinear = hexToLinear(props.midColor);
  const coolLinear = hexToLinear(props.coolColor);
  const diskOuterVal = Math.max(props.diskInner + 0.5, props.diskOuter);
  const diskInnerVal = Math.max(1.05, props.diskInner);
  const tanHalfVal = Math.tan(Math.max(8, Math.min(110, props.fov)) * 0.5 * RAD);
  const distVal = Math.max(2.2, props.distance);
  const skyRVal = Math.max(distVal * 1.35, diskOuterVal * 2.4);
  const rollRad = props.roll * RAD;
  const cosRoll = Math.cos(rollRad);
  const sinRoll = Math.sin(rollRad);
  const scrimDirVal = props.scrim === "left" ? 1 : props.scrim === "right" ? 2 : props.scrim === "top" ? 3 : props.scrim === "bottom" ? 4 : 0;

  let gl = null;
  let software = false;
  let isGL2 = false;
  let hdr = true;
  let texType = 0;
  let internal = 0;
  let filter = 0;
  let pack = 1;

  function compile(type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error("blackhole: shader failed —", gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function link(fragSrc) {
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return null;
    const program = gl.createProgram();
    if (!program) return null;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, "aPos");
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error(gl.getProgramInfoLog(program));
      return null;
    }
    const u = {};
    const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(program, i);
      if (info) u[info.name] = gl.getUniformLocation(program, info.name);
    }
    return { program, u };
  }

  function makeTarget(w, h) {
    const tex = gl.createTexture();
    const fb = gl.createFramebuffer();
    if (!tex || !fb) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, texType, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fb);
      return null;
    }
    return { fb, tex, w, h };
  }

  let sceneProg = null;
  let blendProg = null;
  let brightProg = null;
  let blurProg = null;
  let compProg = null;
  let vbo = null;
  let scene = null;
  let histA = null;
  let histB = null;
  let bloomA = null;
  let bloomB = null;
  let settled = 0;

  let width = 0;
  let height = 0;
  let sceneW = 0;
  let sceneH = 0;

  // Adaptive quality state (prevents GPU overload on slower devices)
  let dynamicScale = props.resolution;
  let dynamicSteps = props.steps;
  let emaDt = 16.7;
  let slowFrames = 0;
  let fastFrames = 0;
  let lastAdaptTime = 0;

  function uploadStaticUniforms() {
    const su = sceneProg.u;
    gl.useProgram(sceneProg.program);
    gl.uniform1f(su.uTanHalf, tanHalfVal);
    gl.uniform2f(su.uFocus, props.focus[0], 1 - props.focus[1]);
    gl.uniform1f(su.uSkyR, skyRVal);
    gl.uniform1f(su.uDiskIn, diskInnerVal);
    gl.uniform1f(su.uDiskOut, diskOuterVal);
    gl.uniform1f(su.uThick, Math.max(0.02, props.diskThickness));
    gl.uniform1f(su.uDensity, Math.max(0, props.diskDensity));
    gl.uniform1f(su.uSpin, props.spinSpeed * 6.2831853);
    gl.uniform1f(su.uGrain, Math.max(0.02, props.grain));
    gl.uniform1f(su.uBright, Math.max(0, props.brightness));
    gl.uniform1f(su.uDoppler, Math.max(0, Math.min(1, props.doppler)));
    gl.uniform3f(su.uHot, hotLinear[0], hotLinear[1], hotLinear[2]);
    gl.uniform3f(su.uMid, midLinear[0], midLinear[1], midLinear[2]);
    gl.uniform3f(su.uCool, coolLinear[0], coolLinear[1], coolLinear[2]);
    gl.uniform1f(su.uStars, Math.max(0, props.starBrightness));
    gl.uniform1f(su.uEncode, hdr ? 0 : 1);

    gl.useProgram(blendProg.program);
    gl.uniform1i(blendProg.u.uCur, 0);
    gl.uniform1i(blendProg.u.uPrev, 1);

    gl.useProgram(brightProg.program);
    gl.uniform1i(brightProg.u.uTex, 0);
    gl.uniform1f(brightProg.u.uDecode, hdr ? 0 : 1);
    gl.uniform1f(brightProg.u.uPack, pack);
    gl.uniform1f(brightProg.u.uThreshold, 0.82);

    gl.useProgram(blurProg.program);
    gl.uniform1i(blurProg.u.uTex, 0);

    const cu = compProg.u;
    gl.useProgram(compProg.program);
    gl.uniform1i(cu.uScene, 0);
    gl.uniform1i(cu.uBloom, 1);
    gl.uniform1f(cu.uDecode, hdr ? 0 : 1);
    gl.uniform1f(cu.uPack, pack);
    gl.uniform1f(cu.uGlow, Math.max(0, props.glow) * 0.28);
    gl.uniform1f(cu.uExposure, Math.max(0.05, props.exposure));
    gl.uniform1f(cu.uVignette, Math.max(0, Math.min(1, props.vignette)));
    gl.uniform1f(cu.uScrimDir, scrimDirVal);
    gl.uniform1f(cu.uScrimAmt, Math.max(0, Math.min(1, props.scrimStrength)));
  }

  function build() {
    sceneProg = link(SCENE_FRAG);
    blendProg = link(BLEND_FRAG);
    brightProg = link(BRIGHT_FRAG);
    blurProg = link(BLUR_FRAG);
    compProg = link(COMPOSITE_FRAG);
    if (!sceneProg || !blendProg || !brightProg || !blurProg || !compProg) return false;

    vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    uploadStaticUniforms();
    return true;
  }

  function dropTargets() {
    for (const t of [scene, histA, histB, bloomA, bloomB]) {
      if (!t) continue;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    scene = null;
    histA = null;
    histB = null;
    bloomA = null;
    bloomB = null;
    settled = 0;
  }

  function resize() {
    if (!gl || !sceneProg) return;
    const dpr = software ? 1 : Math.min(window.devicePixelRatio || 1, Math.max(1, props.maxDpr));
    const cssW = Math.max(1, Math.round(window.innerWidth));
    const cssH = Math.max(1, Math.round(window.innerHeight));
    const scale = software ? 0.34 : Math.min(0.75, Math.max(0.34, dynamicScale));
    const w = Math.max(2, Math.round(cssW * dpr));
    const h = Math.max(2, Math.round(cssH * dpr));
    const sw = Math.max(2, Math.round(w * scale));
    const sh = Math.max(2, Math.round(h * scale));
    if (w === width && h === height && sw === sceneW && sh === sceneH) return;
    width = w;
    height = h;
    sceneW = sw;
    sceneH = sh;
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = cssW + "px";
    canvas.style.height = cssH + "px";
    dropTargets();
    scene = makeTarget(sw, sh);
    histA = makeTarget(sw, sh);
    histB = makeTarget(sw, sh);
    const bw = Math.max(2, sw >> 2);
    const bh = Math.max(2, sh >> 2);
    bloomA = makeTarget(bw, bh);
    bloomB = makeTarget(bw, bh);

    if (scene && histA && histB && bloomA && bloomB) {
      gl.useProgram(sceneProg.program);
      gl.uniform2f(sceneProg.u.uRes, scene.w, scene.h);
      gl.useProgram(brightProg.program);
      gl.uniform2f(brightProg.u.uTexel, 1 / histB.w, 1 / histB.h);
      gl.useProgram(compProg.program);
      gl.uniform2f(compProg.u.uRes, width, height);
    }
  }

  let clock = 0;
  let lastFrame = 0;
  let running = true;
  let raf = 0;

  function pass(prog, target) {
    gl.useProgram(prog.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : width, target ? target.h : height);
  }

  function draw() {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function bind(tex, unit) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  const HALTON = [
    [0.5, 0.333], [0.25, 0.667], [0.75, 0.111], [0.125, 0.444],
    [0.625, 0.778], [0.375, 0.222], [0.875, 0.556], [0.0625, 0.889],
  ];

  // Mouse & Pointer interactivity
  let pointerX = 0, pointerY = 0;
  let targetPointerX = 0, targetPointerY = 0;
  let dragAzimuth = 0, dragElevation = 0;
  let isDragging = false;
  let startX = 0, startY = 0;

  window.addEventListener("pointerdown", (e) => {
    const tag = e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return;
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
  }, { passive: true });

  window.addEventListener("pointermove", (e) => {
    targetPointerX = (e.clientX / window.innerWidth - 0.5) * 2;
    targetPointerY = (e.clientY / window.innerHeight - 0.5) * 2;
    if (isDragging) {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      dragAzimuth += dx * 0.4;
      dragElevation -= dy * 0.25;
      startX = e.clientX;
      startY = e.clientY;
    }
  }, { passive: true });

  window.addEventListener("pointerup", () => { isDragging = false; }, { passive: true });
  window.addEventListener("pointercancel", () => { isDragging = false; }, { passive: true });

  function render(t) {
    if (!sceneProg || !blendProg || !brightProg || !blurProg || !compProg) return;
    if (!scene || !histA || !histB || !bloomA || !bloomB) return;

    pointerX += (targetPointerX - pointerX) * 0.05;
    pointerY += (targetPointerY - pointerY) * 0.05;

    const C = props;
    const az = (C.azimuth + dragAzimuth + pointerX * 18 + C.orbitSpeed * t) * RAD;
    const el = Math.max(-85, Math.min(85, C.elevation + dragElevation + pointerY * 12)) * RAD;
    const ce = Math.cos(el);
    const camX = distVal * ce * Math.cos(az);
    const camY = distVal * Math.sin(el);
    const camZ = distVal * ce * Math.sin(az);

    const fx = -camX / distVal, fy = -camY / distVal, fz = -camZ / distVal;
    let rx = fz, ry = 0, rz = -fx;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;
    const RX = rx * cosRoll + ux * sinRoll, RY = ry * cosRoll + uy * sinRoll, RZ = rz * cosRoll + uz * sinRoll;
    const UX = -rx * sinRoll + ux * cosRoll, UY = -ry * sinRoll + uy * cosRoll, UZ = -rz * sinRoll + uz * cosRoll;

    pass(sceneProg, scene);
    const u = sceneProg.u;
    gl.uniform1f(u.uTime, t);
    gl.uniform3f(u.uCamPos, camX, camY, camZ);
    gl.uniform3f(u.uRight, RX, RY, RZ);
    gl.uniform3f(u.uUp, UX, UY, UZ);
    gl.uniform3f(u.uFwd, fx, fy, fz);
    gl.uniform1f(u.uSteps, software ? 96 : Math.max(60, Math.min(180, Math.round(dynamicSteps))));
    const h = HALTON[settled % HALTON.length];
    gl.uniform2f(u.uJitter, h[0] - 0.5, h[1] - 0.5);
    gl.uniform1f(u.uSeed, (settled % 64) * 17.13);
    draw();

    const alpha = settled === 0 ? 1 : 0.18;
    pass(blendProg, histB);
    bind(scene.tex, 0);
    bind(histA.tex, 1);
    gl.uniform1f(blendProg.u.uAlpha, alpha);
    draw();
    const shown = histB;
    const tmp = histA;
    histA = histB;
    histB = tmp;
    settled++;

    pass(brightProg, bloomA);
    bind(shown.tex, 0);
    draw();

    const blurStep = (src, dst, dx, dy) => {
      pass(blurProg, dst);
      bind(src.tex, 0);
      gl.uniform2f(blurProg.u.uStep, dx / dst.w, dy / dst.h);
      draw();
    };
    blurStep(bloomA, bloomB, 1, 0);
    blurStep(bloomB, bloomA, 0, 1);
    blurStep(bloomA, bloomB, 2.6, 0);
    blurStep(bloomB, bloomA, 0, 2.6);

    pass(compProg, null);
    bind(shown.tex, 0);
    bind(bloomA.tex, 1);
    gl.uniform1f(compProg.u.uSeed, (t * 60) % 1000);
    draw();
  }

  function adaptQuality(now, frameMs) {
    if (software || frameMs <= 0 || frameMs > 200) return;
    emaDt = emaDt * 0.9 + frameMs * 0.1;

    if (emaDt > 24) {
      slowFrames++;
      fastFrames = 0;
    } else if (emaDt < 17.5) {
      fastFrames++;
      slowFrames = 0;
    } else {
      slowFrames = 0;
      fastFrames = 0;
    }

    if (now - lastAdaptTime < 1500) return;

    if (slowFrames >= 18) {
      lastAdaptTime = now;
      slowFrames = 0;
      const nextSteps = Math.max(100, dynamicSteps - 20);
      const nextScale = Math.max(0.36, Math.round((dynamicScale - 0.08) * 100) / 100);
      if (nextSteps !== dynamicSteps || nextScale !== dynamicScale) {
        dynamicSteps = nextSteps;
        if (nextScale !== dynamicScale) {
          dynamicScale = nextScale;
          resize();
        }
      }
    } else if (fastFrames >= 90 && (dynamicScale < 0.6 || dynamicSteps < 160)) {
      lastAdaptTime = now;
      fastFrames = 0;
      const nextSteps = Math.min(160, dynamicSteps + 10);
      const nextScale = Math.min(0.6, Math.round((dynamicScale + 0.05) * 100) / 100);
      if (nextSteps !== dynamicSteps || nextScale !== dynamicScale) {
        dynamicSteps = nextSteps;
        if (nextScale !== dynamicScale) {
          dynamicScale = nextScale;
          resize();
        }
      }
    }
  }

  function tick(now) {
    if (!running || document.hidden) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(tick);
    const frameMs = lastFrame ? (now - lastFrame) : 0;
    const dt = frameMs ? Math.min(0.05, frameMs / 1000) : 0;
    lastFrame = now;
    if (frameMs > 0) adaptQuality(now, frameMs);
    if (!props.paused) clock += dt;
    render(clock);
  }

  let resizeRaf = 0;
  function scheduleResize() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      resize();
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
      lastFrame = 0;
    } else if (running && !raf && sceneProg) {
      lastFrame = 0;
      raf = requestAnimationFrame(tick);
    }
  });

  function init() {
    const opts = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    };

    gl = canvas.getContext("webgl2", opts) || canvas.getContext("webgl", opts);
    if (!gl) return;

    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || "") : "";
    software = /swiftshader|llvmpipe|softpipe|software|microsoft basic/i.test(renderer);
    isGL2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;

    hdr = true;
    texType = gl.UNSIGNED_BYTE;
    internal = gl.RGBA;
    if (isGL2) {
      const ok = gl.getExtension("EXT_color_buffer_half_float") || gl.getExtension("EXT_color_buffer_float");
      if (ok) {
        texType = gl.HALF_FLOAT;
        internal = gl.RGBA16F;
      } else hdr = false;
    } else {
      const hf = gl.getExtension("OES_texture_half_float");
      const cb = gl.getExtension("EXT_color_buffer_half_float");
      if (hf && cb) texType = hf.HALF_FLOAT_OES;
      else hdr = false;
    }
    if (!hdr) {
      texType = gl.UNSIGNED_BYTE;
      internal = gl.RGBA;
    }
    const linearOK = isGL2 || !!gl.getExtension("OES_texture_half_float_linear") || !hdr;
    filter = linearOK ? gl.LINEAR : gl.NEAREST;
    pack = hdr ? 1 : 0.12;

    if (!build()) return;
    window.addEventListener("resize", scheduleResize, { passive: true });
    resize();
    if (!document.hidden) {
      raf = requestAnimationFrame(tick);
    }
  }

  // Defer WebGL initialization slightly so initial HTML paint & chat socket connect immediately
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => setTimeout(init, 0));
  } else {
    setTimeout(init, 0);
  }
})();
