'use client';

import * as React from 'react';
import { useEffect, useRef } from 'react';
import {
  BLEND_FRAG,
  BLUR_FRAG,
  BRIGHT_FRAG,
  COMPOSITE_FRAG,
  SCENE_FRAG
} from './blackhole/shaders';
import type { BlackHoleHeroSectionProps } from './blackhole/types';
import {
  HALTON,
  RAD,
  createRenderTarget,
  detectRenderFormat,
  hexToLinear,
  linkProgram,
  type GLContext,
  type Prog,
  type Target
} from './blackhole/webgl-utils';

export type { BlackHoleHeroSectionProps } from './blackhole/types';

export function BlackHoleHeroSection({
  distance = 24,
  elevation = -5.5,
  azimuth = 0,
  orbitSpeed = 0,
  roll = -20,
  fov = 42,
  diskInner = 3,
  diskOuter = 15,
  diskThickness = 0.26,
  diskDensity = 1,
  brightness = 1,
  spinSpeed = 0.06,
  grain = 0.48,
  doppler = 0.35,
  hotColor = '#FFF3DE',
  midColor = '#FF9838',
  coolColor = '#8E3A0B',
  starBrightness = 0,
  glow = 1,
  exposure = 0.9,
  vignette = 0.28,
  steps = 300,
  resolution = 0.7,
  maxDpr = 1.75,
  focus = [0.72, 0.46],
  scrim = 'none',
  scrimStrength = 0.9,
  paused = false,
  className = '',
  children,
  ...rest
}: BlackHoleHeroSectionProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const props = useRef({
    distance,
    elevation,
    azimuth,
    orbitSpeed,
    roll,
    fov,
    diskInner,
    diskOuter,
    diskThickness,
    diskDensity,
    brightness,
    spinSpeed,
    grain,
    doppler,
    hotColor,
    midColor,
    coolColor,
    starBrightness,
    glow,
    exposure,
    vignette,
    steps,
    resolution,
    maxDpr,
    focus,
    scrim,
    scrimStrength,
    paused
  });
  props.current = {
    distance,
    elevation,
    azimuth,
    orbitSpeed,
    roll,
    fov,
    diskInner,
    diskOuter,
    diskThickness,
    diskDensity,
    brightness,
    spinSpeed,
    grain,
    doppler,
    hotColor,
    midColor,
    coolColor,
    starBrightness,
    glow,
    exposure,
    vignette,
    steps,
    resolution,
    maxDpr,
    focus,
    scrim,
    scrimStrength,
    paused
  };

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    if (!host || !canvas) return;

    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const opts: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false
    };
    const gl = (canvas.getContext('webgl2', opts) ||
      canvas.getContext('webgl', opts)) as GLContext | null;

    function giveUp(why: string) {
      host!.dataset.webgl = why;
      canvas!.style.display = 'none';
    }

    if (!gl) {
      giveUp('unsupported');
      return;
    }

    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter((dbg as any).UNMASKED_RENDERER_WEBGL) || '') : '';
    const software = /swiftshader|llvmpipe|softpipe|software|microsoft basic/i.test(renderer);
    const isGL2 =
      typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    const { hdr, texType, internal, filter, pack } = detectRenderFormat(gl, isGL2);

    const makeTarget = (w: number, h: number) =>
      createRenderTarget(gl, w, h, internal, texType, filter);

    let sceneProg: Prog | null = null;
    let blendProg: Prog | null = null;
    let brightProg: Prog | null = null;
    let blurProg: Prog | null = null;
    let compProg: Prog | null = null;
    let vbo: WebGLBuffer | null = null;
    let scene: Target | null = null;
    let histA: Target | null = null;
    let histB: Target | null = null;
    let bloomA: Target | null = null;
    let bloomB: Target | null = null;
    let settled = 0;

    let width = 0;
    let height = 0;
    let sceneW = 0;
    let sceneH = 0;

    function build(): boolean {
      sceneProg = linkProgram(gl!, SCENE_FRAG);
      blendProg = linkProgram(gl!, BLEND_FRAG);
      brightProg = linkProgram(gl!, BRIGHT_FRAG);
      blurProg = linkProgram(gl!, BLUR_FRAG);
      compProg = linkProgram(gl!, COMPOSITE_FRAG);
      if (!sceneProg || !blendProg || !brightProg || !blurProg || !compProg) return false;

      vbo = gl!.createBuffer();
      gl!.bindBuffer(gl!.ARRAY_BUFFER, vbo);
      gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl!.STATIC_DRAW);
      gl!.enableVertexAttribArray(0);
      gl!.vertexAttribPointer(0, 2, gl!.FLOAT, false, 0, 0);
      gl!.disable(gl!.DEPTH_TEST);
      gl!.disable(gl!.BLEND);
      return true;
    }

    function dropTargets() {
      for (const t of [scene, histA, histB, bloomA, bloomB]) {
        if (!t) continue;
        gl!.deleteTexture(t.tex);
        gl!.deleteFramebuffer(t.fb);
      }
      scene = null;
      histA = null;
      histB = null;
      bloomA = null;
      bloomB = null;
      settled = 0;
    }

    function resize() {
      const rect = host!.getBoundingClientRect();
      const dpr = software
        ? 1
        : Math.min(window.devicePixelRatio || 1, Math.max(1, props.current.maxDpr));
      const cssW = Math.max(1, Math.round(rect.width));
      const cssH = Math.max(1, Math.round(rect.height));
      const scale = software ? 0.34 : Math.min(1, Math.max(0.4, props.current.resolution));
      const w = Math.max(2, Math.round(cssW * dpr));
      const h = Math.max(2, Math.round(cssH * dpr));
      const sw = Math.max(2, Math.round(w * scale));
      const sh = Math.max(2, Math.round(h * scale));
      if (w === width && h === height && sw === sceneW && sh === sceneH) return;
      width = w;
      height = h;
      sceneW = sw;
      sceneH = sh;
      canvas!.width = w;
      canvas!.height = h;
      canvas!.style.width = `${cssW}px`;
      canvas!.style.height = `${cssH}px`;
      dropTargets();
      scene = makeTarget(sw, sh);
      histA = makeTarget(sw, sh);
      histB = makeTarget(sw, sh);
      const bw = Math.max(2, sw >> 2);
      const bh = Math.max(2, sh >> 2);
      bloomA = makeTarget(bw, bh);
      bloomB = makeTarget(bw, bh);
    }

    let clock = reduced ? 6 : 0;
    let lastFrame = 0;
    let running = true;
    let visible = true;
    let raf = 0;

    function pass(prog: Prog, target: Target | null) {
      gl!.useProgram(prog.program);
      gl!.bindFramebuffer(gl!.FRAMEBUFFER, target ? target.fb : null);
      gl!.viewport(0, 0, target ? target.w : width, target ? target.h : height);
    }

    function draw() {
      gl!.drawArrays(gl!.TRIANGLES, 0, 3);
    }

    function bind(tex: WebGLTexture, unit: number) {
      gl!.activeTexture(gl!.TEXTURE0 + unit);
      gl!.bindTexture(gl!.TEXTURE_2D, tex);
    }

    function render(t: number) {
      if (!sceneProg || !blendProg || !brightProg || !blurProg || !compProg) return;
      if (!scene || !histA || !histB || !bloomA || !bloomB) return;
      const C = props.current;

      const az = (C.azimuth + C.orbitSpeed * t) * RAD;
      const el = Math.max(-88, Math.min(88, C.elevation)) * RAD;
      const dist = Math.max(2.2, C.distance);
      const ce = Math.cos(el);
      const camX = dist * ce * Math.cos(az);
      const camY = dist * Math.sin(el);
      const camZ = dist * ce * Math.sin(az);

      const fx = -camX / dist;
      const fy = -camY / dist;
      const fz = -camZ / dist;
      let rx = fz;
      const ry = 0;
      let rz = -fx;
      const rl = Math.hypot(rx, ry, rz) || 1;
      rx /= rl;
      rz /= rl;
      const ux = ry * fz - rz * fy;
      const uy = rz * fx - rx * fz;
      const uz = rx * fy - ry * fx;
      const cr = Math.cos(C.roll * RAD);
      const sr = Math.sin(C.roll * RAD);
      const RX = rx * cr + ux * sr;
      const RY = ry * cr + uy * sr;
      const RZ = rz * cr + uz * sr;
      const UX = -rx * sr + ux * cr;
      const UY = -ry * sr + uy * cr;
      const UZ = -rz * sr + uz * cr;

      const hot = hexToLinear(C.hotColor);
      const mid = hexToLinear(C.midColor);
      const cool = hexToLinear(C.coolColor);
      const outer = Math.max(C.diskInner + 0.5, C.diskOuter);

      pass(sceneProg, scene);
      const u = sceneProg.u;
      gl!.uniform2f(u.uRes!, scene.w, scene.h);
      gl!.uniform1f(u.uTime!, t);
      gl!.uniform3f(u.uCamPos!, camX, camY, camZ);
      gl!.uniform3f(u.uRight!, RX, RY, RZ);
      gl!.uniform3f(u.uUp!, UX, UY, UZ);
      gl!.uniform3f(u.uFwd!, fx, fy, fz);
      gl!.uniform1f(u.uTanHalf!, Math.tan(Math.max(8, Math.min(110, C.fov)) * 0.5 * RAD));
      gl!.uniform2f(u.uFocus!, C.focus[0], 1 - C.focus[1]);
      gl!.uniform1f(u.uSteps!, software ? 130 : Math.max(60, Math.min(460, Math.round(C.steps))));
      gl!.uniform1f(u.uSkyR!, Math.max(dist * 1.35, outer * 2.4));
      gl!.uniform1f(u.uDiskIn!, Math.max(1.05, C.diskInner));
      gl!.uniform1f(u.uDiskOut!, outer);
      gl!.uniform1f(u.uThick!, Math.max(0.02, C.diskThickness));
      gl!.uniform1f(u.uDensity!, Math.max(0, C.diskDensity));
      gl!.uniform1f(u.uSpin!, C.spinSpeed * 6.2831853);
      gl!.uniform1f(u.uGrain!, Math.max(0.02, C.grain));
      gl!.uniform1f(u.uBright!, Math.max(0, C.brightness));
      gl!.uniform1f(u.uDoppler!, Math.max(0, Math.min(1, C.doppler)));
      gl!.uniform3f(u.uHot!, hot[0], hot[1], hot[2]);
      gl!.uniform3f(u.uMid!, mid[0], mid[1], mid[2]);
      gl!.uniform3f(u.uCool!, cool[0], cool[1], cool[2]);
      gl!.uniform1f(u.uStars!, Math.max(0, C.starBrightness));
      gl!.uniform1f(u.uEncode!, hdr ? 0 : 1);
      const h = HALTON[settled % HALTON.length];
      gl!.uniform2f(u.uJitter!, h[0] - 0.5, h[1] - 0.5);
      gl!.uniform1f(u.uSeed!, (settled % 64) * 17.13);
      draw();

      const alpha = settled === 0 ? 1 : 0.14;
      pass(blendProg, histB);
      bind(scene.tex, 0);
      bind(histA.tex, 1);
      gl!.uniform1i(blendProg.u.uCur!, 0);
      gl!.uniform1i(blendProg.u.uPrev!, 1);
      gl!.uniform1f(blendProg.u.uAlpha!, alpha);
      draw();
      const shown = histB;
      const tmp = histA;
      histA = histB;
      histB = tmp;
      settled++;

      pass(brightProg, bloomA);
      bind(shown.tex, 0);
      gl!.uniform1i(brightProg.u.uTex!, 0);
      gl!.uniform2f(brightProg.u.uTexel!, 1 / shown.w, 1 / shown.h);
      gl!.uniform1f(brightProg.u.uDecode!, hdr ? 0 : 1);
      gl!.uniform1f(brightProg.u.uPack!, pack);
      gl!.uniform1f(brightProg.u.uThreshold!, 0.85);
      draw();

      const blurStep = (src: Target, dst: Target, dx: number, dy: number) => {
        pass(blurProg!, dst);
        bind(src.tex, 0);
        gl!.uniform1i(blurProg!.u.uTex!, 0);
        gl!.uniform2f(blurProg!.u.uStep!, dx / dst.w, dy / dst.h);
        draw();
      };
      blurStep(bloomA, bloomB, 1, 0);
      blurStep(bloomB, bloomA, 0, 1);
      blurStep(bloomA, bloomB, 2.6, 0);
      blurStep(bloomB, bloomA, 0, 2.6);

      pass(compProg, null);
      bind(shown.tex, 0);
      bind(bloomA.tex, 1);
      gl!.uniform1i(compProg.u.uScene!, 0);
      gl!.uniform1i(compProg.u.uBloom!, 1);
      gl!.uniform2f(compProg.u.uRes!, width, height);
      gl!.uniform1f(compProg.u.uDecode!, hdr ? 0 : 1);
      gl!.uniform1f(compProg.u.uPack!, pack);
      gl!.uniform1f(compProg.u.uGlow!, Math.max(0, C.glow) * 0.26);
      gl!.uniform1f(compProg.u.uExposure!, Math.max(0.05, C.exposure));
      gl!.uniform1f(compProg.u.uVignette!, Math.max(0, Math.min(1, C.vignette)));
      gl!.uniform1f(
        compProg.u.uScrimDir!,
        C.scrim === 'left'
          ? 1
          : C.scrim === 'right'
            ? 2
            : C.scrim === 'top'
              ? 3
              : C.scrim === 'bottom'
                ? 4
                : 0
      );
      gl!.uniform1f(compProg.u.uScrimAmt!, Math.max(0, Math.min(1, C.scrimStrength)));
      gl!.uniform1f(compProg.u.uSeed!, (t * 60) % 1000);
      draw();
    }

    function settle(passes: number) {
      for (let i = 0; i < passes; i++) render(clock);
    }

    function tick(now: number) {
      if (!running) return;
      raf = requestAnimationFrame(tick);
      if (!visible) {
        lastFrame = now;
        return;
      }
      const dt = lastFrame ? Math.min(0.05, (now - lastFrame) / 1000) : 0;
      lastFrame = now;
      if (!props.current.paused && !reduced) clock += dt;
      render(clock);
    }

    if (!build()) {
      giveUp('build-failed');
      return;
    }
    resize();
    settle(reduced ? 16 : 1);
    if (!reduced) raf = requestAnimationFrame(tick);

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced || props.current.paused) settle(16);
    });
    ro.observe(host);

    const io = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true;
      },
      { threshold: 0 }
    );
    io.observe(host);

    const onVisibility = () => {
      visible = !document.hidden;
      lastFrame = 0;
    };
    const onLost = (e: Event) => {
      e.preventDefault();
      running = false;
      cancelAnimationFrame(raf);
      canvas.style.display = 'none';
    };
    const onRestored = () => {
      width = height = sceneW = sceneH = 0;
      if (!build()) {
        giveUp('lost');
        return;
      }
      canvas.style.display = '';
      host.dataset.webgl = '';
      resize();
      running = true;
      lastFrame = 0;
      settle(reduced ? 16 : 1);
      if (!reduced) raf = requestAnimationFrame(tick);
    };

    document.addEventListener('visibilitychange', onVisibility);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      dropTargets();
      if (vbo) gl.deleteBuffer(vbo);
      for (const p of [sceneProg, blendProg, brightProg, blurProg, compProg]) {
        if (p) gl.deleteProgram(p.program);
      }
    };
  }, []);

  return (
    <div
      ref={hostRef}
      className={`relative isolate h-full w-full overflow-hidden bg-black ${className}`}
      {...rest}
    >
      <canvas ref={canvasRef} aria-hidden="true" className="absolute inset-0 h-full w-full" />
      {children ? <div className="relative z-10 h-full w-full">{children}</div> : null}
    </div>
  );
}

export default BlackHoleHeroSection;
