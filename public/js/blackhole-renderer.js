// OrbitChat — Relativistic WebGL Black Hole Renderer (driven by Rust/WASM kernel)
(function (bh) {
  'use strict';

  const canvas = document.getElementById('blackhole-canvas');
  if (!canvas || !bh) return;

  const {
    VERT,
    SCENE_FRAG,
    BLEND_FRAG,
    BRIGHT_FRAG,
    BLUR_FRAG,
    COMPOSITE_FRAG,
    props,
    getSavedMode
  } = bh;

  const WASM_URL = '/wasm/orbit_blackhole.wasm';
  const MODE_FULL = 0;
  const MODE_PHONE = 1;
  const MODE_OFF = 2;

  const modeToId = (m) => (m === 'phone' ? MODE_PHONE : m === 'off' ? MODE_OFF : MODE_FULL);
  const scrimDirVal =
    props.scrim === 'left'
      ? 1
      : props.scrim === 'right'
        ? 2
        : props.scrim === 'top'
          ? 3
          : props.scrim === 'bottom'
            ? 4
            : 0;
  const diskOuterVal = Math.max(props.diskInner + 0.5, props.diskOuter);
  const diskInnerVal = Math.max(1.05, props.diskInner);
  const distVal = Math.max(2.2, props.distance);
  const skyRVal = Math.max(distVal * 1.35, diskOuterVal * 2.4);

  let wasm = null;
  let framePtr = 0;
  let frameLen = 32;
  let colorsPtr = 0;
  let noiseTex = null;

  let activeMode = getSavedMode();
  let gl = null;
  let software = false;
  let isGL2 = false;
  let hdr = true;
  let texType = 0;
  let internal = 0;
  let filter = 0;
  let pack = 1;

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

  let width = 0;
  let height = 0;
  let sceneW = 0;
  let sceneH = 0;
  let lastFrame = 0;
  let raf = 0;
  let resizeRaf = 0;
  let initialized = false;
  let booting = false;
  let isDragging = false;
  let startX = 0;
  let startY = 0;

  const frameView = () => new Float32Array(wasm.memory.buffer, framePtr, frameLen);

  function compile(type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error('blackhole: shader failed —', gl.getShaderInfoLog(sh));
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
    gl.bindAttribLocation(program, 0, 'aPos');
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

  function uploadFramingUniforms(f) {
    if (!gl || !sceneProg) return;
    gl.useProgram(sceneProg.program);
    gl.uniform1f(sceneProg.u.uTanHalf, f[18]);
    gl.uniform2f(sceneProg.u.uFocus, f[19], f[20]);
  }

  function uploadStaticUniforms() {
    const colors = new Float32Array(wasm.memory.buffer, colorsPtr, 9);
    const f = frameView();
    const su = sceneProg.u;
    gl.useProgram(sceneProg.program);
    gl.uniform1f(su.uSkyR, skyRVal);
    gl.uniform1f(su.uDiskIn, diskInnerVal);
    gl.uniform1f(su.uDiskOut, diskOuterVal);
    gl.uniform1f(su.uThick, Math.max(0.02, props.diskThickness));
    gl.uniform1f(su.uDensity, Math.max(0, props.diskDensity));
    gl.uniform1f(su.uSpin, props.spinSpeed * 6.2831853);
    gl.uniform1f(su.uGrain, Math.max(0.02, props.grain));
    gl.uniform1f(su.uBright, Math.max(0, props.brightness));
    gl.uniform1f(su.uDoppler, Math.max(0, Math.min(1, props.doppler)));
    gl.uniform3f(su.uHot, colors[0], colors[1], colors[2]);
    gl.uniform3f(su.uMid, colors[3], colors[4], colors[5]);
    gl.uniform3f(su.uCool, colors[6], colors[7], colors[8]);
    gl.uniform1f(su.uStars, Math.max(0, props.starBrightness));
    gl.uniform1f(su.uEncode, hdr ? 0 : 1);
    gl.uniform1i(su.uNoise, 2);
    uploadFramingUniforms(f);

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
    createNoiseTexture();
    uploadStaticUniforms();
    return true;
  }

  function createNoiseTexture() {
    if (noiseTex) gl.deleteTexture(noiseTex);
    const size = wasm.bh_noise_size();
    const ptr = wasm.bh_noise_ptr();
    const data = new Uint8Array(wasm.memory.buffer, ptr, size * size * 4);
    noiseTex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, noiseTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.activeTexture(gl.TEXTURE0);
  }

  function dropTargets() {
    for (const t of [scene, histA, histB, bloomA, bloomB]) {
      if (!t) continue;
      gl.deleteTexture(t.tex);
      gl.deleteFramebuffer(t.fb);
    }
    scene = histA = histB = bloomA = bloomB = null;
    if (wasm) wasm.bh_reset_settled();
  }

  function resize(force = false) {
    if (!gl || !sceneProg || !wasm || activeMode === 'off') return;
    const cssW = Math.max(1, Math.round(window.innerWidth));
    const cssH = Math.max(1, Math.round(window.innerHeight));
    wasm.bh_set_viewport(cssW, cssH);
    const f = frameView();
    uploadFramingUniforms(f);

    const scale = f[22];
    const maxDpr = f[23];
    const dpr = software ? 1 : Math.min(window.devicePixelRatio || 1, Math.max(1, maxDpr));
    const w = Math.max(2, Math.round(cssW * dpr));
    const h = Math.max(2, Math.round(cssH * dpr));
    const sw = Math.max(2, Math.round(w * scale));
    const sh = Math.max(2, Math.round(h * scale));
    if (!force && w === width && h === height && sw === sceneW && sh === sceneH) return;

    width = w;
    height = h;
    sceneW = sw;
    sceneH = sh;
    canvas.width = w;
    canvas.height = h;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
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

  function pass(prog, target) {
    gl.useProgram(prog.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
    gl.viewport(0, 0, target ? target.w : width, target ? target.h : height);
  }

  const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3);
  const bind = (tex, unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  };

  function isUiTarget(el) {
    if (!el || !el.closest) return false;
    return !!(
      el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.tagName === 'BUTTON' ||
      el.tagName === 'A' ||
      el.closest('#messages-container, #sidebar, .composer-dock, .modal-box')
    );
  }

  window.addEventListener(
    'pointerdown',
    (e) => {
      if (!wasm || activeMode === 'off' || e.pointerType === 'touch' || isUiTarget(e.target))
        return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
    },
    { passive: true }
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (!wasm || activeMode === 'off' || activeMode === 'phone') return;
      const tx = (e.clientX / window.innerWidth - 0.5) * 2;
      const ty = (e.clientY / window.innerHeight - 0.5) * 2;
      wasm.bh_set_pointer(tx, ty);
      if (isDragging) {
        wasm.bh_add_drag(e.clientX - startX, e.clientY - startY);
        startX = e.clientX;
        startY = e.clientY;
      }
    },
    { passive: true }
  );

  const stopDrag = () => {
    isDragging = false;
  };
  window.addEventListener('pointerup', stopDrag, { passive: true });
  window.addEventListener('pointercancel', stopDrag, { passive: true });

  function renderFrame(now, frameMs) {
    if (!scene || !histA || !histB || !bloomA || !bloomB) return;

    // Run simulation step, camera basis, TAA jitter, and adaptive governor in Rust/WASM
    wasm.bh_step(now, frameMs);
    const f = frameView();
    if (f[25] > 0.5) resize(true);

    pass(sceneProg, scene);
    bind(noiseTex, 2);
    const u = sceneProg.u;
    gl.uniform1f(u.uTime, f[0]);
    gl.uniform3f(u.uCamPos, f[1], f[2], f[3]);
    gl.uniform3f(u.uRight, f[4], f[5], f[6]);
    gl.uniform3f(u.uUp, f[7], f[8], f[9]);
    gl.uniform3f(u.uFwd, f[10], f[11], f[12]);
    gl.uniform1f(u.uSteps, f[13]);
    gl.uniform2f(u.uJitter, f[14], f[15]);
    gl.uniform1f(u.uSeed, f[16]);
    draw();

    pass(blendProg, histB);
    bind(scene.tex, 0);
    bind(histA.tex, 1);
    gl.uniform1f(blendProg.u.uAlpha, f[17]);
    draw();
    const shown = histB;
    const tmp = histA;
    histA = histB;
    histB = tmp;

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
    if (f[26] > 0.5) {
      blurStep(bloomA, bloomB, 2.6, 0);
      blurStep(bloomB, bloomA, 0, 2.6);
    }

    pass(compProg, null);
    bind(shown.tex, 0);
    bind(bloomA.tex, 1);
    gl.uniform1f(compProg.u.uSeed, f[21]);
    draw();
  }

  function stopLoop() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    lastFrame = 0;
  }

  function tick(now) {
    if (activeMode === 'off' || document.hidden || !wasm) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(tick);
    const frameMs = lastFrame ? now - lastFrame : 0;
    const minFrameMs = frameView()[24];
    if (minFrameMs > 0 && lastFrame && frameMs < minFrameMs) return;
    lastFrame = now;
    renderFrame(now, frameMs);
  }

  function startLoop() {
    if (!initialized || activeMode === 'off' || document.hidden || raf) return;
    lastFrame = 0;
    raf = requestAnimationFrame(tick);
  }

  function scheduleResize() {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      resize();
    });
  }

  async function loadWasmKernel() {
    const resp = await fetch(WASM_URL);
    if (!resp.ok) throw new Error(`WASM load failed: ${resp.status}`);
    if (WebAssembly.instantiateStreaming) {
      try {
        const res = await WebAssembly.instantiateStreaming(resp.clone(), {});
        return res.instance.exports;
      } catch {
        // Fallback if server MIME header is not application/wasm
      }
    }
    const bytes = await resp.arrayBuffer();
    const res = await WebAssembly.instantiate(bytes, {});
    return res.instance.exports;
  }

  async function init() {
    if (initialized) return true;
    if (booting) return false;
    booting = true;
    try {
      const opts = {
        alpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: activeMode === 'phone' ? 'low-power' : 'high-performance',
        preserveDrawingBuffer: false
      };
      gl = canvas.getContext('webgl2', opts) || canvas.getContext('webgl', opts);
      if (!gl) return false;

      wasm = await loadWasmKernel();
      frameLen = wasm.bh_buf_len();
      colorsPtr = wasm.bh_colors_ptr();

      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
      software = /swiftshader|llvmpipe|softpipe|software|microsoft basic/i.test(renderer);
      isGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
      hdr = true;
      texType = gl.UNSIGNED_BYTE;
      internal = gl.RGBA;
      if (isGL2) {
        const ok =
          gl.getExtension('EXT_color_buffer_half_float') ||
          gl.getExtension('EXT_color_buffer_float');
        if (ok) {
          texType = gl.HALF_FLOAT;
          internal = gl.RGBA16F;
        } else hdr = false;
      } else {
        const hf = gl.getExtension('OES_texture_half_float');
        const cb = gl.getExtension('EXT_color_buffer_half_float');
        if (hf && cb) texType = hf.HALF_FLOAT_OES;
        else hdr = false;
      }
      if (!hdr) {
        texType = gl.UNSIGNED_BYTE;
        internal = gl.RGBA;
      }
      const linearOK = isGL2 || !!gl.getExtension('OES_texture_half_float_linear') || !hdr;
      filter = linearOK ? gl.LINEAR : gl.NEAREST;
      pack = hdr ? 1 : 0.12;

      framePtr = wasm.bh_init(
        modeToId(activeMode),
        software ? 1 : 0,
        window.innerWidth,
        window.innerHeight
      );
      if (!build()) return false;
      initialized = true;
      window.addEventListener('resize', scheduleResize, { passive: true });
      resize(true);
      bh.engine = 'rust-wasm';
      return true;
    } catch (err) {
      console.error('blackhole: wasm init failed —', err);
      return false;
    } finally {
      booting = false;
    }
  }

  function applyMode(nextMode) {
    activeMode = nextMode === 'off' || nextMode === 'full' ? nextMode : 'phone';
    document.body.classList.toggle('mobile-mode', activeMode === 'phone');
    document.body.classList.toggle('bg-off', activeMode === 'off');
    if (activeMode === 'off') {
      stopLoop();
      if (gl) dropTargets();
      return;
    }
    if (initialized && wasm) {
      wasm.bh_set_mode(modeToId(activeMode));
      resize(true);
      startLoop();
      return;
    }
    init().then((ok) => {
      if (ok && activeMode !== 'off') startLoop();
    });
  }

  bh.getMode = () => activeMode;
  bh.setMode = (mode) => {
    try {
      localStorage.setItem('orbit_chat_bg_mode', mode);
    } catch {
      // Ignore storage errors
    }
    applyMode(mode);
  };

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopLoop();
    else startLoop();
  });
  window.addEventListener('pagehide', stopLoop, { passive: true });

  document.body.classList.toggle('mobile-mode', activeMode === 'phone');
  document.body.classList.toggle('bg-off', activeMode === 'off');

  const boot = () => {
    if (activeMode === 'off') return;
    init().then((ok) => {
      if (ok && activeMode !== 'off') startLoop();
    });
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(boot, 0));
  } else {
    setTimeout(boot, 0);
  }
})(window.OrbitBlackhole);
