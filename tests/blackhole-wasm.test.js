import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';

const WASM_PATH = path.join(__dirname, '..', 'public', 'wasm', 'orbit_blackhole.wasm');

describe('Rust/WASM black hole simulation kernel', () => {
  let wasm;
  let frameLen;

  beforeEach(async () => {
    const bytes = fs.readFileSync(WASM_PATH);
    const { instance } = await WebAssembly.instantiate(bytes, {});
    wasm = instance.exports;
    frameLen = wasm.bh_buf_len();
  });

  const readFrame = (ptr) => new Float32Array(wasm.memory.buffer, ptr, frameLen);

  it('exports linearized disk colors matching OrbitChat palette', () => {
    const colorsPtr = wasm.bh_colors_ptr();
    const colors = new Float32Array(wasm.memory.buffer, colorsPtr, 9);
    // hotColor #FFF3DE -> R = 1.0, G > 0.85, B > 0.70
    expect(colors[0]).toBeCloseTo(1.0, 4);
    expect(colors[1]).toBeGreaterThan(0.85);
    expect(colors[2]).toBeGreaterThan(0.7);
    // coolColor #8E3A0B -> R > G > B
    expect(colors[6]).toBeGreaterThan(colors[7]);
    expect(colors[7]).toBeGreaterThan(colors[8]);
  });

  it('computes orthonormal camera basis vectors and Halton TAA jitter', () => {
    const ptr = wasm.bh_init(0, 0, 1280, 800);
    wasm.bh_step(0, 0);
    const f0 = Array.from(readFrame(ptr));
    expect(f0[17]).toBe(1.0); // first frame full blend
    expect(f0[14]).toBeCloseTo(0.0, 5); // HALTON[0][0] - 0.5

    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const r = f0.slice(4, 7);
    const u = f0.slice(7, 10);
    const fwd = f0.slice(10, 13);
    expect(dot(r, r)).toBeCloseTo(1.0, 4);
    expect(dot(u, u)).toBeCloseTo(1.0, 4);
    expect(dot(fwd, fwd)).toBeCloseTo(1.0, 4);
    expect(dot(r, u)).toBeCloseTo(0.0, 4);
    expect(dot(r, fwd)).toBeCloseTo(0.0, 4);
    expect(dot(u, fwd)).toBeCloseTo(0.0, 4);

    wasm.bh_step(16.7, 16.7);
    const f1 = readFrame(ptr);
    expect(f1[17]).toBeCloseTo(0.18, 4);
    expect(f1[14]).toBeCloseTo(-0.25, 5); // HALTON[1][0] - 0.5
  });

  it('applies portrait phone framing, 30 FPS cap, and single-pass bloom', () => {
    const ptr = wasm.bh_init(1, 0, 390, 844);
    const f = readFrame(ptr);
    expect(f[19]).toBeCloseTo(0.5, 4); // centered X focus
    expect(f[23]).toBeCloseTo(1.0, 4); // maxDpr = 1.0
    expect(f[24]).toBeGreaterThanOrEqual(30); // 30 FPS cap
    expect(f[26]).toBe(0.0); // skip second blur pass
  });

  it('adapts steps and resolution down under sustained slow frames', () => {
    const ptr = wasm.bh_init(0, 0, 1280, 800);
    wasm.bh_step(0, 0);
    const before = Array.from(readFrame(ptr));
    let triggeredResize = false;
    for (let i = 1; i <= 25; i++) {
      wasm.bh_step(1600 + i * 45, 45);
      const cur = readFrame(ptr);
      if (cur[25] > 0.5) {
        triggeredResize = true;
        expect(cur[13]).toBeLessThan(before[13]);
        expect(cur[22]).toBeLessThan(before[22]);
        break;
      }
    }
    expect(triggeredResize).toBe(true);
  });

  it('generates a seamless 256x256 packed 3D noise texture', () => {
    const size = wasm.bh_noise_size();
    expect(size).toBe(256);
    const ptr = wasm.bh_noise_ptr();
    const tex = new Uint8Array(wasm.memory.buffer, ptr, size * size * 4);
    for (const [x, y] of [
      [0, 0],
      [40, 20],
      [255, 255]
    ]) {
      const idx = (y * size + x) * 4;
      const sx = (x + size - 37) & 255;
      const sy = (y + size - 17) & 255;
      const shiftedIdx = (sy * size + sx) * 4;
      expect(tex[idx + 1]).toBe(tex[shiftedIdx]);
      expect(tex[idx + 3]).toBe(255);
    }
  });
});
