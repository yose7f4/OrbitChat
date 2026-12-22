import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import loggerModule from '../src/logger';

const { createLogger } = loggerModule;

describe('blackhole shader config & structured logger', () => {
  it('loads browser blackhole shader config and converts hex colors to linear RGB', () => {
    const filePath = path.join(__dirname, '..', 'public', 'js', 'blackhole-shaders.js');
    const code = fs.readFileSync(filePath, 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(code, sandbox);

    const bh = sandbox.window.OrbitBlackhole;
    expect(bh).toBeTruthy();
    expect(bh.SCENE_FRAG).toContain('MAX_STEPS 180');
    expect(bh.HALTON.length).toBe(8);
    expect(bh.hexToLinear('#000000')).toEqual([0, 0, 0]);
    const white = bh.hexToLinear('#FFFFFF');
    expect(white[0]).toBeCloseTo(1, 5);
    expect(white[1]).toBeCloseTo(1, 5);
    expect(white[2]).toBeCloseTo(1, 5);
    const shortRed = bh.hexToLinear('#F00');
    expect(shortRed[0]).toBeCloseTo(1, 5);
    expect(shortRed[1]).toBe(0);
    expect(shortRed[2]).toBe(0);
    expect(bh.profiles.phone.maxDpr).toBe(1.0);
    expect(bh.profiles.phone.steps).toBeLessThan(bh.profiles.full.steps);
    expect(bh.profiles.phone.resolution).toBeLessThan(bh.profiles.full.resolution);
    expect(bh.profiles.phone.minFrameMs).toBeGreaterThanOrEqual(30);
  });

  it('writes valid JSON log entries and respects log threshold', () => {
    const lines = [];
    const stream = { write: (s) => lines.push(s) };
    const log = createLogger({ service: 'test-svc', level: 'warn', stream });

    log.info('ignored_event', { ok: true });
    expect(lines).toHaveLength(0);

    log.warn('warn_event', { reason: 'bad_payload' });
    log.error('err_event', { error: new Error('boom') });
    expect(lines).toHaveLength(2);

    const warnObj = JSON.parse(lines[0]);
    expect(warnObj.service).toBe('test-svc');
    expect(warnObj.level).toBe('warn');
    expect(warnObj.event).toBe('warn_event');
    expect(warnObj.meta.reason).toBe('bad_payload');

    const errObj = JSON.parse(lines[1]);
    expect(errObj.meta.error.message).toBe('boom');
  });
});
