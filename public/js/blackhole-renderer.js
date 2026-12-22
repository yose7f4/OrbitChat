// OrbitChat — High-Performance Relativistic WebGL Black Hole Renderer (Desktop + Fast Phone Live)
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
    RAD,
    HALTON,
    props,
    profiles,
    getSavedMode,
    hexToLinear
  } = bh;

  const hotLinear = hexToLinear(props.hotColor);
  const midLinear = hexToLinear(props.midColor);
  const coolLinear = hexToLinear(props.coolColor);
  const diskOuterVal = Math.max(props.diskInner + 0.5, props.diskOuter);
  const diskInnerVal = Math.max(1.05, props.diskInner);
  const distVal = Math.max(2.2, props.distance);
  const skyRVal = Math.max(distVal * 1.35, diskOuterVal * 2.4);
  const rollRad = props.roll * RAD;
  const cosRoll = Math.cos(rollRad);
  const sinRoll = Math.sin(rollRad);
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

  let activeMode = getSavedMode();
  let activeProfile = activeMode === 'phone' ? profiles.phone : profiles.full;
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
  let settled = 0;

  let width = 0;
  let height = 0;
  let sceneW = 0;
  let sceneH = 0;
  let dynamicScale = activeProfile.resolution;
  let dynamicSteps = activeProfile.steps;
  let emaDt = 16.7;
  let slowFrames = 0;
  let fastFrames = 0;
  let lastAdaptTime = 0;
  let clock = 0;
  let lastFrame = 0;
  let raf = 0;
  let resizeRaf = 0;
  let initialized = false;

  let pointerX = 0;
  let pointerY = 0;
  let targetPointerX = 0;
  let targetPointerY = 0;
  let dragAzimuth = 0;
  let dragElevation = 0;
  let isDragging = false;
  let startX = 0;
  let startY = 0;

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

  function updateFramingUniforms() {
    if (!gl || !sceneProg) return;
    const isPortrait = window.innerWidth < window.innerHeight;
    const fov = isPortrait ? 54 : activeProfile.fov;
    const focus = isPortrait ? profiles.phone.focus : activeProfile.focus;
    const tanHalfVal = Math.tan(Math.max(8, Math.min(110, fov)) * 0.5 * RAD);
    gl.useProgram(sceneProg.program);
    gl.uniform1f(sceneProg.u.uTanHalf, tanHalfVal);
    gl.uniform2f(sceneProg.u.uFocus, focus[0], 1 - focus[1]);
  }

  function uploadStaticUniforms() {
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
    gl.uniform3f(su.uHot, hotLinear[0], hotLinear[1], hotLinear[2]);
    gl.uniform3f(su.uMid, midLinear[0], midLinear[1], midLinear[2]);
    gl.uniform3f(su.uCool, coolLinear[0], coolLinear[1], coolLinear[2]);
    gl.uniform1f(su.uStars, Math.max(0, props.starBrightness));
    gl.uniform1f(su.uEncode, hdr ? 0 : 1);
    updateFramingUniforms();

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
    scene = histA = histB = bloomA = bloomB = null;
    settled = 0;
  }

  function resize(force = false) {
    if (!gl || !sceneProg || activeMode === 'off') return;
    const dpr = software
      ? 1
      : Math.min(window.devicePixelRatio || 1, Math.max(1, activeProfile.maxDpr));
    const cssW = Math.max(1, Math.round(window.innerWidth));
    const cssH = Math.max(1, Math.round(window.innerHeight));
    const scale = software ? 0.3 : Math.min(0.75, Math.max(activeProfile.minScale, dynamicScale));
    const w = Math.max(2, Math.round(cssW * dpr));
    const h = Math.max(2, Math.round(cssH * dpr));
    const sw = Math.max(2, Math.round(w * scale));
    const sh = Math.max(2, Math.round(h * scale));
    updateFramingUniforms();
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

  function draw() {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function bind(tex, unit) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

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
      if (activeMode === 'off' || e.pointerType === 'touch' || isUiTarget(e.target)) return;
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
    },
    { passive: true }
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (activeMode === 'off' || activeMode === 'phone') return;
      targetPointerX = (e.clientX / window.innerWidth - 0.5) * 2;
      targetPointerY = (e.clientY / window.innerHeight - 0.5) * 2;
      if (isDragging) {
        dragAzimuth += (e.clientX - startX) * 0.4;
        dragElevation -= (e.clientY - startY) * 0.25;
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

  function render(t) {
    if (!sceneProg || !blendProg || !brightProg || !blurProg || !compProg) return;
    if (!scene || !histA || !histB || !bloomA || !bloomB) return;

    pointerX += (targetPointerX - pointerX) * 0.05;
    pointerY += (targetPointerY - pointerY) * 0.05;
    const az = (props.azimuth + dragAzimuth + pointerX * 18 + props.orbitSpeed * t) * RAD;
    const el = Math.max(-85, Math.min(85, props.elevation + dragElevation + pointerY * 12)) * RAD;
    const ce = Math.cos(el);
    const camX = distVal * ce * Math.cos(az);
    const camY = distVal * Math.sin(el);
    const camZ = distVal * ce * Math.sin(az);
    const fx = -camX / distVal;
    const fy = -camY / distVal;
    const fz = -camZ / distVal;
    let rx = fz;
    let rz = -fx;
    const rl = Math.hypot(rx, 0, rz) || 1;
    rx /= rl;
    rz /= rl;
    const ux = -rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy;
    const RX = rx * cosRoll + ux * sinRoll;
    const RY = uy * sinRoll;
    const RZ = rz * cosRoll + uz * sinRoll;
    const UX = -rx * sinRoll + ux * cosRoll;
    const UY = uy * cosRoll;
    const UZ = -rz * sinRoll + uz * cosRoll;

    pass(sceneProg, scene);
    const u = sceneProg.u;
    gl.uniform1f(u.uTime, t);
    gl.uniform3f(u.uCamPos, camX, camY, camZ);
    gl.uniform3f(u.uRight, RX, RY, RZ);
    gl.uniform3f(u.uUp, UX, UY, UZ);
    gl.uniform3f(u.uFwd, fx, fy, fz);
    gl.uniform1f(u.uSteps, software ? 72 : Math.max(60, Math.min(180, Math.round(dynamicSteps))));
    const h = HALTON[settled % HALTON.length];
    gl.uniform2f(u.uJitter, h[0] - 0.5, h[1] - 0.5);
    gl.uniform1f(u.uSeed, (settled % 64) * 17.13);
    draw();

    const alpha = settled === 0 ? 1 : activeMode === 'phone' ? 0.24 : 0.18;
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
    if (activeMode !== 'phone') {
      blurStep(bloomA, bloomB, 2.6, 0);
      blurStep(bloomB, bloomA, 0, 2.6);
    }

    pass(compProg, null);
    bind(shown.tex, 0);
    bind(bloomA.tex, 1);
    gl.uniform1f(compProg.u.uSeed, (t * 60) % 1000);
    draw();
  }

  function adaptQuality(now, frameMs) {
    if (software || frameMs <= 0 || frameMs > 250) return;
    emaDt = emaDt * 0.9 + frameMs * 0.1;
    const slowThresh = activeMode === 'phone' ? 48 : 24;
    const fastThresh = activeMode === 'phone' ? 35 : 17.5;
    if (emaDt > slowThresh) {
      slowFrames++;
      fastFrames = 0;
    } else if (emaDt < fastThresh) {
      fastFrames++;
      slowFrames = 0;
    } else {
      slowFrames = fastFrames = 0;
    }
    if (now - lastAdaptTime < 1500) return;
    if (slowFrames >= 12) {
      lastAdaptTime = now;
      slowFrames = 0;
      dynamicSteps = Math.max(activeProfile.minSteps, dynamicSteps - 14);
      const nextScale = Math.max(
        activeProfile.minScale,
        Math.round((dynamicScale - 0.06) * 100) / 100
      );
      if (nextScale !== dynamicScale) {
        dynamicScale = nextScale;
        resize();
      }
    } else if (
      fastFrames >= 75 &&
      (dynamicScale < activeProfile.maxScale || dynamicSteps < activeProfile.maxSteps)
    ) {
      lastAdaptTime = now;
      fastFrames = 0;
      dynamicSteps = Math.min(activeProfile.maxSteps, dynamicSteps + 8);
      const nextScale = Math.min(
        activeProfile.maxScale,
        Math.round((dynamicScale + 0.04) * 100) / 100
      );
      if (nextScale !== dynamicScale) {
        dynamicScale = nextScale;
        resize();
      }
    }
  }

  function stopLoop() {
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    lastFrame = 0;
  }

  function tick(now) {
    if (activeMode === 'off' || document.hidden) {
      raf = 0;
      return;
    }
    raf = requestAnimationFrame(tick);
    const frameMs = lastFrame ? now - lastFrame : 0;
    if (activeProfile.minFrameMs > 0 && lastFrame && frameMs < activeProfile.minFrameMs) return;
    const dt = frameMs ? Math.min(0.08, frameMs / 1000) : 0;
    lastFrame = now;
    if (frameMs > 0) adaptQuality(now, frameMs);
    if (!props.paused) clock += dt;
    render(clock);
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

  function init() {
    if (initialized) return true;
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

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
    software = /swiftshader|llvmpipe|softpipe|software|microsoft basic/i.test(renderer);
    isGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    hdr = true;
    texType = gl.UNSIGNED_BYTE;
    internal = gl.RGBA;
    if (isGL2) {
      const ok =
        gl.getExtension('EXT_color_buffer_half_float') || gl.getExtension('EXT_color_buffer_float');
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
    if (!build()) return false;
    initialized = true;
    window.addEventListener('resize', scheduleResize, { passive: true });
    resize(true);
    return true;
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
    activeProfile = activeMode === 'phone' ? profiles.phone : profiles.full;
    dynamicScale = activeProfile.resolution;
    dynamicSteps = activeProfile.steps;
    emaDt = activeMode === 'phone' ? 33.3 : 16.7;
    slowFrames = fastFrames = 0;
    if (activeMode === 'phone') {
      pointerX = targetPointerX = pointerY = targetPointerY = 0;
    }
    if (initialized || init()) {
      resize(true);
      startLoop();
    }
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
    if (activeMode !== 'off' && init()) startLoop();
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(boot, 0));
  } else {
    setTimeout(boot, 0);
  }
})(window.OrbitBlackhole);
