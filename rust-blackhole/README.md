# `orbit-blackhole` (Rust / WebAssembly)

Compiled Rust simulation kernel powering OrbitChat's relativistic black hole background.

- Zero external crates (`no_std`-style pure math + C ABI)
- Computes Schwarzschild camera basis vectors, Halton 2,3 TAA jitter, linear RGB accretion-disk colors, portrait/phone framing, and adaptive FPS/step/resolution governance in WebAssembly.
- Compiled artifact lives at `../public/wasm/orbit_blackhole.wasm` so Vercel serves it statically with zero Rust build step required on deployment.

## Rebuild & Test

```bash
rustup target add wasm32-unknown-unknown
cargo test
cargo build --target wasm32-unknown-unknown --release
cp target/wasm32-unknown-unknown/release/orbit_blackhole.wasm ../public/wasm/orbit_blackhole.wasm
```
