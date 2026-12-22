# OrbitChat ⚡

> A quiet, terminal-adjacent, real-time chat tool with permanent handle reservation, hashed device-bound auth, private invite-only rooms, dual-backend persistence (Supabase or native SQLite), and zero registration.

OrbitChat is an open-source real-time broadcast and chat workspace with a custom WebGL relativistic black hole backdrop (with a Rust/WASM noise kernel and automatic Phone Mode), permanent username reservation, SHA-256 hashed private keys, private invite-only rooms, real-time emoji reactions, message replies with jump-to-original highlighting, and Tasteful Dark System styling.

---

## ✨ Features

- **Permanent Handle Reservation**: Claim any handle from 1 to 20 characters (letters, numbers, symbols, spaces, and emojis). Once claimed, it is permanently locked under a cryptographic private token stored **only as a SHA-256 hash** (with constant-time comparison and automatic legacy plaintext migration).
- **Zero Registration & Hardened Auth**: No passwords or email signups. Auto-login on return visits via `localStorage`, plus a copyable private key returned **once** at creation. Protected by sliding-window rate limiting with cooldown lockouts on HTTP and Socket.IO endpoints, explicit CORS origin allowlists, and strict Zod payload validation.
- **Private Invite-Only Rooms**: Community-verified accounts can create private rooms (2 to 20 members, default 5, including the owner) with owner controls (rename, adjust capacity, generate/revoke random invitation codes/links, kick members with immediate socket eviction, delete room with confirmation dialogs) and completely isolated room message/reaction histories. Verification happens automatically based on genuine community participation in the global chat.
- **Real-Time Log Stream**: Instant bidirectional messaging via Socket.io with message grouping, optimistic sends, soft deletion, typing indicators, and a left-gutter acid-lime marker (`#C6FF3D`) for own messages.
- **Emoji Picker & Persisted Reactions**: Insert emojis at the cursor in the composer, toggle quick preset reactions (`👍`, `⚡`), or pick from the full reaction popover — persisted in SQLite or Supabase.
- **Message Replies**: Reply to any message with a composer preview bar and jump-to-original scroll highlight.
- **Relativistic WebGL Backdrop**: Multi-pass Schwarzschild ray-marched accretion disk accelerated by a Rust/WASM dual-slice noise LUT, Halton TAA, bloom, adaptive quality governor, tab-visibility pause, and `LITE`/`FULL`/`OFF` Phone Mode toggle.
- **Web Audio Cues**: Lightweight synthesized chime using a shared `AudioContext`.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    Browser["Browser Client\n(public/index.html + public/js/*)"] -->|POST /api/auth + Socket.io| App["Express & Socket.io App\n(server.js -> src/chat-server.js)"]
    App --> Security["Security Helpers\n(src/security.js)"]
    App --> Rooms["Private Room Handlers\n(src/room-handlers.js)"]
    App --> Validation["Zod Boundary Schemas\n(src/validation.js)"]
    App --> Logger["Redacting JSON Logger\n(src/logger.js)"]
    App --> DB["Database Facade\n(db.js)"]
    DB -->|SUPABASE_URL + KEY set| Supa["Supabase Adapter\n(src/db/supabase-adapter.js\n+ supabase-rooms.js)"]
    DB -->|Local dev fallback| SQLite["SQLite Adapter\n(src/db/sqlite-adapter.js\n+ sqlite-rooms.js)"]
```

### Directory Structure

```text
├── server.js                      # Process entrypoint (local & Vercel)
├── db.js                          # Database facade (createDbClient, auth, verification, rooms)
├── migrations/
│   ├── 001_security_and_private_rooms_sqlite.sql
│   └── 001_security_and_private_rooms_supabase.sql
├── rust-blackhole/                # Rust/WASM kernel compiling to public/wasm/orbit_blackhole.wasm
├── src/
│   ├── chat-server.js             # Express + Socket.io app factory, CORS allowlist, CSP, rate limits
│   ├── room-handlers.js           # Private room Socket.IO handlers & presence tracking
│   ├── security.js                # SHA-256 hashing, safeEqualHex, rate limiter, origin allowlist
│   ├── logger.js                  # Structured JSON logger with secret/token redaction
│   ├── validation.js              # Zod schemas for /api/auth, global chat, and room events
│   └── db/
│       ├── normalize.js           # Shared message/room/reaction formatting & bounded cache helpers
│       ├── sqlite-adapter.js      # node:sqlite adapter with WAL pragmas & safe migrations
│       ├── sqlite-rooms.js        # Transactional SQLite private rooms & verification ops
│       ├── supabase-adapter.js    # @supabase/supabase-js adapter
│       └── supabase-rooms.js      # Supabase private rooms & RPC wrappers
├── public/
│   ├── index.html                 # Application markup & room modals
│   ├── style.css                  # Taste v2 dark stylesheet
│   ├── wasm/orbit_blackhole.wasm  # Compiled Rust/WASM noise texture generator
│   └── js/
│       ├── chat-utils.js          # Shared DOM refs, state, formatting & audio helpers
│       ├── chat-ui.js             # Message rendering, reactions, replies, modals & drawer
│       ├── chat-socket.js         # Socket.io lifecycle, auth & composer handling
│       ├── rooms-ui.js            # Channel bar, room banner, settings/invite/confirm modals
│       ├── rooms-socket.js        # Room Socket.io events & isolated channel state switching
│       ├── blackhole-shaders.js   # GLSL shader programs & simulation config
│       └── blackhole-renderer.js  # WebGL pipeline, WASM loader, Phone Mode & input loop
├── components/ui/
│   ├── blackhole-hero-section.tsx # Standalone React hero component
│   ├── demo.tsx                   # Hero demo wrapper
│   └── blackhole/                 # Extracted types, shaders & WebGL helpers
└── tests/
    ├── validation.test.js         # Schema validation unit tests
    ├── db-sqlite.test.js          # Isolated SQLite persistence tests
    ├── supabase-adapter.test.js   # Supabase adapter unit tests
    ├── security.test.js           # Hashing, migration, CORS, rate limit & Vercel DB guard tests
    ├── verification-and-rooms.test.js # Verification anti-abuse & private room lifecycle tests
    ├── server-integration.test.js # HTTP + Socket.io end-to-end integration tests
    ├── blackhole-utils.test.js    # Shader helper & logger tests
    └── blackhole-wasm.test.js     # Compiled WASM noise kernel tests
```

---

## ⚙️ Environment Variables

Copy `.env.example` to `.env` for local overrides (none are required for local SQLite mode):

| Variable                        | Default      | Description                                                                                                |
| ------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| `PORT`                          | `3000`       | Port for HTTP and Socket.io server                                                                         |
| `LOG_LEVEL`                     | `info`       | Structured log level (`debug`, `info`, `warn`, `error`, `silent`)                                          |
| `ALLOWED_ORIGINS`               | _(prod URL)_ | Comma-separated explicit CORS origin allowlist for Socket.IO (e.g., `https://orbitchat-alpha.vercel.app`)  |
| `SUPABASE_URL`                  | _(unset)_    | **Required in production/Vercel.** Supabase project URL                                                    |
| `SUPABASE_KEY`                  | _(unset)_    | **Required in production/Vercel.** Server-only Supabase `service_role` key (never expose to browsers)      |
| `SUPABASE_ANON_KEY`             | _(unset)_    | Optional legacy fallback variable name (avoid privileged keys under anon-prefixed names)                   |
| `VERCEL`                        | _(platform)_ | Set automatically by Vercel deployments (enforces Supabase requirement and disables process-local caching) |
| `VERCEL_URL`                    | _(platform)_ | Set automatically by Vercel and appended to allowed CORS origins                                           |
| `VERCEL_PROJECT_PRODUCTION_URL` | _(platform)_ | Set automatically by Vercel and appended to allowed CORS origins                                           |

> **Production persistence:** On Vercel (`VERCEL=1`), OrbitChat refuses to start with an ephemeral `/tmp` SQLite database and requires `SUPABASE_URL` + `SUPABASE_KEY`.

---

## 🗄️ Database Migrations

- **Local SQLite (`chat.db`)**: Migrated automatically and idempotently on first DB access (creates room tables, adds verification/hash columns, rebuilds legacy `users` tables with `NOT NULL secret_token`, and hashes existing plaintext tokens to SHA-256). Reference SQL: `migrations/001_security_and_private_rooms_sqlite.sql`.
- **Supabase (PostgreSQL)**: Apply `migrations/001_security_and_private_rooms_supabase.sql` via the Supabase SQL Editor or CLI before deploying. It adds `secret_token_hash`, verification columns, all `orbit_room*` tables with foreign keys and indexes, migrates legacy plaintext tokens to SHA-256, and creates atomic PL/pgSQL RPCs (`orbit_recalc_verification`, `orbit_join_room_by_invite`).
- **Recommended hardening:** Ensure Vercel's `SUPABASE_KEY` uses the server-side `service_role` key (Supabase's `rls_auto_enable` trigger enables RLS with no policies on `orbit_reactions` and the five `orbit_room*` tables, which blocks `anon` keys), then enable Row Level Security (RLS) on `orbit_users` and `orbit_messages` and revoke `EXECUTE` from `PUBLIC`, `anon`, and `authenticated` on `orbit_recalc_verification` and `orbit_join_room_by_invite` so browsers cannot bypass the server.

---

## 🚀 Quick Start

### Prerequisites

- Node.js **v22.5.0** or later (v24 recommended for native `node:sqlite`).

### Install & Run

```bash
git clone https://github.com/yose7f4/OrbitChat.git
cd OrbitChat
npm ci
npm start
```

Open `http://localhost:3000` in your browser.

---

## 🧪 Testing, Linting & Build

```bash
npm test              # Run Vitest unit & integration test suites
npm run test:coverage # Run tests with V8 coverage report
npm run lint          # Run ESLint across JS/TS/TSX files
npm run format:check  # Verify Prettier formatting
npm run typecheck     # Run TypeScript type checks (tsc --noEmit)
npm run build         # Run full build verification
```

GitHub Actions (`.github/workflows/ci.yml`) automatically runs lint, format check, typecheck, tests with coverage, build check, and `npm audit --audit-level=high` on Node 22 and 24 for pushes and pull requests to `main`.

---

## 📄 License

MIT License. Feel free to fork, adapt, and build upon it!
