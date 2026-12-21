import { VERT } from './shaders';

export const RAD = Math.PI / 180;

export const HALTON: Array<[number, number]> = [
  [0.5, 0.333],
  [0.25, 0.667],
  [0.75, 0.111],
  [0.125, 0.444],
  [0.625, 0.778],
  [0.375, 0.222],
  [0.875, 0.556],
  [0.0625, 0.889]
];

export type GLContext = WebGL2RenderingContext | WebGLRenderingContext;

export type Prog = {
  program: WebGLProgram;
  u: Record<string, WebGLUniformLocation | null>;
};

export type Target = {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
};

export function hexToLinear(hex: string): [number, number, number] {
  const h = hex.trim().replace('#', '');
  const full = h.length === 3 ? h[0] + h[0] + h[1] + h[1] + h[2] + h[2] : h.slice(0, 6);
  const n = parseInt(full, 16);
  const srgb = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  return srgb.map((v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4))) as [
    number,
    number,
    number
  ];
}

export function compileShader(gl: GLContext, type: number, src: string): WebGLShader | null {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    console.error(
      'blackhole: shader failed —',
      gl.getShaderInfoLog(sh) || 'no log (context lost?)'
    );
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export function linkProgram(gl: GLContext, fragSrc: string): Prog | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERT);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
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
  const u: Record<string, WebGLUniformLocation | null> = {};
  const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const info = gl.getActiveUniform(program, i);
    if (info) u[info.name] = gl.getUniformLocation(program, info.name);
  }
  return { program, u };
}

export function createRenderTarget(
  gl: GLContext,
  w: number,
  h: number,
  internal: number,
  texType: number,
  filter: number
): Target | null {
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

export function detectRenderFormat(gl: GLContext, isGL2: boolean) {
  let hdr = true;
  let texType: number = gl.UNSIGNED_BYTE;
  let internal: number = gl.RGBA;
  if (isGL2) {
    const g2 = gl as WebGL2RenderingContext;
    const ok =
      g2.getExtension('EXT_color_buffer_half_float') || g2.getExtension('EXT_color_buffer_float');
    if (ok) {
      texType = g2.HALF_FLOAT;
      internal = g2.RGBA16F;
    } else hdr = false;
  } else {
    const hf = gl.getExtension('OES_texture_half_float');
    const cb = gl.getExtension('EXT_color_buffer_half_float');
    if (hf && cb) texType = (hf as any).HALF_FLOAT_OES;
    else hdr = false;
  }
  if (!hdr) {
    texType = gl.UNSIGNED_BYTE;
    internal = gl.RGBA;
  }
  const linearOK = isGL2 || !!gl.getExtension('OES_texture_half_float_linear') || !hdr;
  const filter = linearOK ? gl.LINEAR : gl.NEAREST;
  const pack = hdr ? 1 : 0.12;
  return { hdr, texType, internal, filter, pack };
}
