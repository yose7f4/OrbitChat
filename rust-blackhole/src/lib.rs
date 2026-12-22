//! OrbitChat Relativistic Black Hole Engine (Rust / WASM)
//!
//! Computes exact Schwarzschild black hole camera basis vectors, Halton 2,3 TAA
//! sub-pixel jitter, linear-space accretion disk colors, adaptive FPS/step/scale
//! governing, and portrait/desktop mode switching in compiled WebAssembly.
//!
//! Zero external dependencies: compiles to a tiny (~8 KB) `.wasm` module and
//! passes a flat `f32` frame state buffer to WebGL2/WebGL1 with zero JS GC churn.

use core::f32::consts::PI;

const RAD: f32 = PI / 180.0;

pub const HALTON: [[f32; 2]; 8] = [
    [0.5, 0.333],
    [0.25, 0.667],
    [0.75, 0.111],
    [0.125, 0.444],
    [0.625, 0.778],
    [0.375, 0.222],
    [0.875, 0.556],
    [0.0625, 0.889],
];

/// Mode IDs shared with JS host
pub const MODE_FULL: u32 = 0;
pub const MODE_PHONE: u32 = 1;
pub const MODE_OFF: u32 = 2;

/// Number of `f32` entries in the exported frame uniform buffer.
pub const FRAME_BUF_LEN: usize = 32;

/// Frame buffer slot indices (ABI contract with `public/js/blackhole-renderer.js`)
/// 0: time, 1..4: camPos(xyz), 4..7: right(xyz), 7..10: up(xyz), 10..13: fwd(xyz),
/// 13: steps, 14..16: jitter(xy), 16: seed, 17: blendAlpha, 18: tanHalf,
/// 19..21: focus(xy), 21: ditherSeed, 22: scale, 23: maxDpr, 24: minFrameMs,
/// 25: needsResize(0/1), 26: doSecondBlur(0/1), 27..32: reserved.

#[derive(Clone, Copy, Debug)]
pub struct Profile {
    pub steps: f32,
    pub min_steps: f32,
    pub max_steps: f32,
    pub resolution: f32,
    pub min_scale: f32,
    pub max_scale: f32,
    pub max_dpr: f32,
    pub min_frame_ms: f32,
    pub fov: f32,
    pub focus: [f32; 2],
}

pub const PROFILE_FULL: Profile = Profile {
    steps: 150.0,
    min_steps: 100.0,
    max_steps: 160.0,
    resolution: 0.55,
    min_scale: 0.36,
    max_scale: 0.60,
    max_dpr: 1.5,
    min_frame_ms: 0.0,
    fov: 44.0,
    focus: [0.65, 0.45],
};

pub const PROFILE_PHONE: Profile = Profile {
    steps: 96.0,
    min_steps: 68.0,
    max_steps: 112.0,
    resolution: 0.40,
    min_scale: 0.30,
    max_scale: 0.46,
    max_dpr: 1.0,
    min_frame_ms: 32.0,
    fov: 54.0,
    focus: [0.50, 0.46],
};

/// Exact sRGB -> linear light conversion matching original `hexToLinear`.
#[inline]
pub fn srgb_to_linear(v: f32) -> f32 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

#[inline]
pub fn rgb_u8_to_linear(r: u8, g: u8, b: u8) -> [f32; 3] {
    [
        srgb_to_linear(r as f32 / 255.0),
        srgb_to_linear(g as f32 / 255.0),
        srgb_to_linear(b as f32 / 255.0),
    ]
}

pub struct Engine {
    pub mode: u32,
    pub software: bool,
    pub distance: f32,
    pub elevation: f32,
    pub azimuth: f32,
    pub orbit_speed: f32,
    pub roll: f32,
    pub paused: bool,
    pub clock: f32,
    pub settled: u32,
    pub dynamic_scale: f32,
    pub dynamic_steps: f32,
    pub ema_dt: f32,
    pub slow_frames: u32,
    pub fast_frames: u32,
    pub last_adapt_time: f32,
    pub pointer_x: f32,
    pub pointer_y: f32,
    pub target_pointer_x: f32,
    pub target_pointer_y: f32,
    pub drag_azimuth: f32,
    pub drag_elevation: f32,
    pub viewport_w: f32,
    pub viewport_h: f32,
    pub cos_roll: f32,
    pub sin_roll: f32,
    pub hot_linear: [f32; 3],
    pub mid_linear: [f32; 3],
    pub cool_linear: [f32; 3],
    pub out: [f32; FRAME_BUF_LEN],
}

impl Engine {
    pub fn new() -> Self {
        let roll_rad = -20.0 * RAD;
        let mut engine = Self {
            mode: MODE_FULL,
            software: false,
            distance: 24.0,
            elevation: -5.5,
            azimuth: 0.0,
            orbit_speed: 3.5,
            roll: -20.0,
            paused: false,
            clock: 0.0,
            settled: 0,
            dynamic_scale: PROFILE_FULL.resolution,
            dynamic_steps: PROFILE_FULL.steps,
            ema_dt: 16.7,
            slow_frames: 0,
            fast_frames: 0,
            last_adapt_time: 0.0,
            pointer_x: 0.0,
            pointer_y: 0.0,
            target_pointer_x: 0.0,
            target_pointer_y: 0.0,
            drag_azimuth: 0.0,
            drag_elevation: 0.0,
            viewport_w: 1280.0,
            viewport_h: 800.0,
            cos_roll: roll_rad.cos(),
            sin_roll: roll_rad.sin(),
            hot_linear: rgb_u8_to_linear(0xFF, 0xF3, 0xDE),
            mid_linear: rgb_u8_to_linear(0xFF, 0x98, 0x38),
            cool_linear: rgb_u8_to_linear(0x8E, 0x3A, 0x0B),
            out: [0.0; FRAME_BUF_LEN],
        };
        engine.write_framing();
        engine
    }

    #[inline]
    pub fn profile(&self) -> Profile {
        if self.mode == MODE_PHONE {
            PROFILE_PHONE
        } else {
            PROFILE_FULL
        }
    }

    pub fn set_mode(&mut self, mode: u32) {
        self.mode = if mode == MODE_PHONE || mode == MODE_OFF {
            mode
        } else {
            MODE_FULL
        };
        let p = self.profile();
        self.dynamic_scale = p.resolution;
        self.dynamic_steps = p.steps;
        self.ema_dt = if self.mode == MODE_PHONE { 33.3 } else { 16.7 };
        self.slow_frames = 0;
        self.fast_frames = 0;
        self.settled = 0;
        if self.mode == MODE_PHONE {
            self.pointer_x = 0.0;
            self.pointer_y = 0.0;
            self.target_pointer_x = 0.0;
            self.target_pointer_y = 0.0;
        }
        self.write_framing();
    }

    pub fn set_viewport(&mut self, w: f32, h: f32) {
        self.viewport_w = if w > 1.0 { w } else { 1.0 };
        self.viewport_h = if h > 1.0 { h } else { 1.0 };
        self.write_framing();
    }

    pub fn write_framing(&mut self) {
        let p = self.profile();
        let is_portrait = self.viewport_w < self.viewport_h;
        let fov = if is_portrait { 54.0 } else { p.fov };
        let focus = if is_portrait {
            PROFILE_PHONE.focus
        } else {
            p.focus
        };
        let clamped_fov = fov.clamp(8.0, 110.0);
        self.out[18] = (clamped_fov * 0.5 * RAD).tan();
        self.out[19] = focus[0];
        self.out[20] = 1.0 - focus[1];
        self.out[22] = if self.software {
            0.30
        } else {
            self.dynamic_scale.clamp(p.min_scale, 0.75)
        };
        self.out[23] = if self.software { 1.0 } else { p.max_dpr };
        self.out[24] = p.min_frame_ms;
        self.out[26] = if self.mode == MODE_PHONE { 0.0 } else { 1.0 };
    }

    pub fn adapt_quality(&mut self, now_ms: f32, frame_ms: f32) -> bool {
        if self.software || frame_ms <= 0.0 || frame_ms > 250.0 {
            return false;
        }
        self.ema_dt = self.ema_dt * 0.9 + frame_ms * 0.1;
        let slow_thresh = if self.mode == MODE_PHONE { 48.0 } else { 24.0 };
        let fast_thresh = if self.mode == MODE_PHONE { 35.0 } else { 17.5 };

        if self.ema_dt > slow_thresh {
            self.slow_frames += 1;
            self.fast_frames = 0;
        } else if self.ema_dt < fast_thresh {
            self.fast_frames += 1;
            self.slow_frames = 0;
        } else {
            self.slow_frames = 0;
            self.fast_frames = 0;
        }

        if now_ms - self.last_adapt_time < 1500.0 {
            return false;
        }

        let p = self.profile();
        if self.slow_frames >= 12 {
            self.last_adapt_time = now_ms;
            self.slow_frames = 0;
            self.dynamic_steps = (self.dynamic_steps - 14.0).max(p.min_steps);
            let next_scale = ((self.dynamic_scale - 0.06) * 100.0).round() / 100.0;
            let clamped = next_scale.max(p.min_scale);
            if (clamped - self.dynamic_scale).abs() > 1e-4 {
                self.dynamic_scale = clamped;
                self.write_framing();
                return true;
            }
        } else if self.fast_frames >= 75
            && (self.dynamic_scale < p.max_scale || self.dynamic_steps < p.max_steps)
        {
            self.last_adapt_time = now_ms;
            self.fast_frames = 0;
            self.dynamic_steps = (self.dynamic_steps + 8.0).min(p.max_steps);
            let next_scale = ((self.dynamic_scale + 0.04) * 100.0).round() / 100.0;
            let clamped = next_scale.min(p.max_scale);
            if (clamped - self.dynamic_scale).abs() > 1e-4 {
                self.dynamic_scale = clamped;
                self.write_framing();
                return true;
            }
        }
        false
    }

    pub fn step(&mut self, now_ms: f32, frame_ms: f32) {
        let mut needs_resize = false;
        if frame_ms > 0.0 {
            needs_resize = self.adapt_quality(now_ms, frame_ms);
            let dt = (frame_ms / 1000.0).min(0.08);
            if !self.paused {
                self.clock += dt;
            }
        }

        let t = self.clock;
        self.pointer_x += (self.target_pointer_x - self.pointer_x) * 0.05;
        self.pointer_y += (self.target_pointer_y - self.pointer_y) * 0.05;

        let dist = self.distance.max(2.2);
        let az = (self.azimuth + self.drag_azimuth + self.pointer_x * 18.0 + self.orbit_speed * t)
            * RAD;
        let el = (self.elevation + self.drag_elevation + self.pointer_y * 12.0)
            .clamp(-85.0, 85.0)
            * RAD;
        let ce = el.cos();
        let cam_x = dist * ce * az.cos();
        let cam_y = dist * el.sin();
        let cam_z = dist * ce * az.sin();

        let fx = -cam_x / dist;
        let fy = -cam_y / dist;
        let fz = -cam_z / dist;
        let mut rx = fz;
        let mut rz = -fx;
        let rl = rx.hypot(rz).max(1e-6);
        rx /= rl;
        rz /= rl;
        let ux = -rz * fy;
        let uy = rz * fx - rx * fz;
        let uz = rx * fy;

        let cr = self.cos_roll;
        let sr = self.sin_roll;
        let r_x = rx * cr + ux * sr;
        let r_y = uy * sr;
        let r_z = rz * cr + uz * sr;
        let u_x = -rx * sr + ux * cr;
        let u_y = uy * cr;
        let u_z = -rz * sr + uz * cr;

        let steps = if self.software {
            72.0
        } else {
            self.dynamic_steps.round().clamp(60.0, 180.0)
        };
        let h = HALTON[(self.settled as usize) % HALTON.len()];
        let blend_alpha = if self.settled == 0 {
            1.0
        } else if self.mode == MODE_PHONE {
            0.24
        } else {
            0.18
        };

        self.out[0] = t;
        self.out[1] = cam_x;
        self.out[2] = cam_y;
        self.out[3] = cam_z;
        self.out[4] = r_x;
        self.out[5] = r_y;
        self.out[6] = r_z;
        self.out[7] = u_x;
        self.out[8] = u_y;
        self.out[9] = u_z;
        self.out[10] = fx;
        self.out[11] = fy;
        self.out[12] = fz;
        self.out[13] = steps;
        self.out[14] = h[0] - 0.5;
        self.out[15] = h[1] - 0.5;
        self.out[16] = ((self.settled % 64) as f32) * 17.13;
        self.out[17] = blend_alpha;
        self.out[21] = (t * 60.0) % 1000.0;
        self.out[25] = if needs_resize { 1.0 } else { 0.0 };
        self.out[27] = self.hot_linear[0];
        self.out[28] = self.hot_linear[1];
        self.out[29] = self.hot_linear[2];

        self.settled = self.settled.wrapping_add(1);
    }
}

impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}

// ---------------------------------------------------------------------------
// Single-threaded WASM C ABI (zero wasm-bindgen glue bloat)
// ---------------------------------------------------------------------------

static mut ENGINE: Option<Engine> = None;

#[allow(static_mut_refs)]
#[inline]
fn engine_mut() -> &'static mut Engine {
    unsafe {
        if ENGINE.is_none() {
            ENGINE = Some(Engine::new());
        }
        ENGINE.as_mut().unwrap()
    }
}

#[no_mangle]
pub extern "C" fn bh_init(mode: u32, software: u32, width: f32, height: f32) -> *const f32 {
    let e = engine_mut();
    e.software = software != 0;
    e.set_viewport(width, height);
    e.set_mode(mode);
    e.out.as_ptr()
}

#[no_mangle]
pub extern "C" fn bh_set_mode(mode: u32) {
    engine_mut().set_mode(mode);
}

#[no_mangle]
pub extern "C" fn bh_set_viewport(width: f32, height: f32) {
    engine_mut().set_viewport(width, height);
}

#[no_mangle]
pub extern "C" fn bh_reset_settled() {
    engine_mut().settled = 0;
}

#[no_mangle]
pub extern "C" fn bh_set_pointer(target_x: f32, target_y: f32) {
    let e = engine_mut();
    e.target_pointer_x = target_x;
    e.target_pointer_y = target_y;
}

#[no_mangle]
pub extern "C" fn bh_add_drag(dx: f32, dy: f32) {
    let e = engine_mut();
    e.drag_azimuth += dx * 0.4;
    e.drag_elevation -= dy * 0.25;
}

#[no_mangle]
pub extern "C" fn bh_step(now_ms: f32, frame_ms: f32) -> *const f32 {
    let e = engine_mut();
    e.step(now_ms, frame_ms);
    e.out.as_ptr()
}

#[no_mangle]
pub extern "C" fn bh_buf_ptr() -> *const f32 {
    engine_mut().out.as_ptr()
}

#[no_mangle]
pub extern "C" fn bh_buf_len() -> usize {
    FRAME_BUF_LEN
}

#[no_mangle]
pub extern "C" fn bh_colors_ptr() -> *const f32 {
    static mut COLORS: [f32; 9] = [0.0; 9];
    let e = engine_mut();
    unsafe {
        COLORS[0..3].copy_from_slice(&e.hot_linear);
        COLORS[3..6].copy_from_slice(&e.mid_linear);
        COLORS[6..9].copy_from_slice(&e.cool_linear);
        core::ptr::addr_of!(COLORS) as *const f32
    }
}

/// Generates a tileable 256x256 RGBA8 noise lookup texture for O(1) 3D value noise.
/// R stores lattice value at (x, y); G stores lattice value at (x - 37, y - 17) mod 256
/// so a single bilinear fetch yields both z-slices: `mix(rg.x, rg.y, fract(z))`.
pub const NOISE_SIZE: usize = 256;
pub const NOISE_BYTES: usize = NOISE_SIZE * NOISE_SIZE * 4;

#[inline]
fn hash_u32(x: u32, y: u32) -> u8 {
    let mut h = x.wrapping_mul(374761393).wrapping_add(y.wrapping_mul(668265263));
    h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    h = h ^ (h >> 16);
    (h & 0xFF) as u8
}

#[no_mangle]
pub extern "C" fn bh_noise_ptr() -> *const u8 {
    static mut NOISE_TEX: [u8; NOISE_BYTES] = [0; NOISE_BYTES];
    static mut NOISE_READY: bool = false;
    unsafe {
        if !NOISE_READY {
            for y in 0..NOISE_SIZE {
                for x in 0..NOISE_SIZE {
                    let r = hash_u32(x as u32, y as u32);
                    let sx = (x + NOISE_SIZE - 37) & 255;
                    let sy = (y + NOISE_SIZE - 17) & 255;
                    let g = hash_u32(sx as u32, sy as u32);
                    let idx = (y * NOISE_SIZE + x) * 4;
                    NOISE_TEX[idx] = r;
                    NOISE_TEX[idx + 1] = g;
                    NOISE_TEX[idx + 2] = hash_u32((x as u32) ^ 0x5A, (y as u32) ^ 0xA5);
                    NOISE_TEX[idx + 3] = 255;
                }
            }
            NOISE_READY = true;
        }
        core::ptr::addr_of!(NOISE_TEX) as *const u8
    }
}

#[no_mangle]
pub extern "C" fn bh_noise_size() -> u32 {
    NOISE_SIZE as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_srgb_colors_to_linear() {
        assert_eq!(rgb_u8_to_linear(0, 0, 0), [0.0, 0.0, 0.0]);
        let white = rgb_u8_to_linear(255, 255, 255);
        for c in white {
            assert!((c - 1.0).abs() < 1e-5);
        }
        let red = rgb_u8_to_linear(255, 0, 0);
        assert!((red[0] - 1.0).abs() < 1e-5);
        assert_eq!(red[1], 0.0);
        assert_eq!(red[2], 0.0);
    }

    #[test]
    fn computes_orthonormal_camera_basis() {
        let mut e = Engine::new();
        e.step(16.7, 16.7);
        let r = [e.out[4], e.out[5], e.out[6]];
        let u = [e.out[7], e.out[8], e.out[9]];
        let f = [e.out[10], e.out[11], e.out[12]];

        let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        assert!((dot(r, r) - 1.0).abs() < 1e-4);
        assert!((dot(u, u) - 1.0).abs() < 1e-4);
        assert!((dot(f, f) - 1.0).abs() < 1e-4);
        assert!(dot(r, u).abs() < 1e-4);
        assert!(dot(r, f).abs() < 1e-4);
        assert!(dot(u, f).abs() < 1e-4);
    }

    #[test]
    fn portrait_mode_centers_focus_and_caps_frame_rate() {
        let mut e = Engine::new();
        e.set_viewport(390.0, 844.0);
        e.set_mode(MODE_PHONE);
        assert!((e.out[19] - 0.50).abs() < 1e-5);
        assert!((e.out[23] - 1.0).abs() < 1e-5);
        assert!(e.out[24] >= 30.0);
        assert_eq!(e.out[26], 0.0);
    }

    #[test]
    fn adapts_quality_down_when_frames_are_slow() {
        let mut e = Engine::new();
        e.set_mode(MODE_FULL);
        let initial_steps = e.dynamic_steps;
        let initial_scale = e.dynamic_scale;
        let mut resized = false;
        for i in 1..=20 {
            if e.adapt_quality(1600.0 + i as f32 * 40.0, 45.0) {
                resized = true;
                break;
            }
        }
        assert!(resized);
        assert!(e.dynamic_steps < initial_steps);
        assert!(e.dynamic_scale < initial_scale);
    }

    #[test]
    fn uses_halton_sequence_and_first_frame_full_blend() {
        let mut e = Engine::new();
        e.step(0.0, 0.0);
        assert_eq!(e.out[17], 1.0);
        assert!((e.out[14] - (HALTON[0][0] - 0.5)).abs() < 1e-6);
        e.step(16.7, 16.7);
        assert!((e.out[17] - 0.18).abs() < 1e-5);
        assert!((e.out[14] - (HALTON[1][0] - 0.5)).abs() < 1e-6);
    }
}
