# OrbitChat ⚡

> A quiet, terminal-adjacent, real-time chat tool with permanent handle reservation, dual-backend persistence (Supabase or native SQLite), and zero registration.

OrbitChat is an open-source real-time broadcast and chat workspace with a custom WebGL relativistic black hole backdrop, permanent username reservation, device-bound private keys, real-time emoji reactions, message replies with jump-to-original highlighting, and Tasteful Dark System styling.

---

## ✨ Features

- **Permanent Handle Reservation**: Claim any handle from 1 to 20 characters (letters, numbers, symbols, spaces, and emojis). Once claimed, it is permanently locked under a cryptographic private token.
- **Zero Registration / Device-Bound Auth**: No passwords or email signups. Auto-login on return visits via `localStorage`, plus a copyable private key for signing in from another device.
- **Real-Time Log Stream**: Instant bidirectional messaging via Socket.io with message grouping, optimistic sends, and a left-gutter acid-lime marker (`#C6FF3D`) for own messages.
- **Emoji Picker & Persisted Reactions**: Insert emojis at the cursor in the composer, toggle quick preset reactions (`👍`, `⚡`), or pick from the full reaction popover — persisted in SQLite or Supabase.
- **Message Replies**: Reply to any message with a composer preview bar and jump-to-original scroll highlight.
- **Relativistic WebGL Backdrop**: Multi-pass Schwarzschild ray-marched accretion disk with Halton TAA, bloom, adaptive quality governor, and tab-visibility pause.
- **Web Audio Cues**: Lightweight synthesized chime using a shared `AudioContext`.

---

## 🏗️ Architecture

```mermaid
flowchart LR
    Browser["Browser Client\n(public/index.html + public/js/*)"] -->|POST /api/auth + Socket.io| App["Express & Socket.io App\n(server.js -> src/chat-server.js)"]
    App --> Validation["Zod Boundary Schemas\n(src/validation.js)"]
    App --> Logger["Structured JSON Logger\n(src/logger.js)"]
    App --> DB["Database Facade\n(db.js)"]
    DB -->|SUPABASE_URL + KEY set| Supa["Supabase Adapter\n(src/db/supabase-adapter.js)"]
    DB -->|Fallback| SQLite["SQLite Adapter\n(src/db/sqlite-adapter.js)"]
```

### Directory Structure

```text
├── server.js                      # Process entrypoint (local & Vercel)
├── db.js                          # Database facade (createDbClient + singleton exports)
├── src/
│   ├── chat-server.js             # Express + Socket.io app factory, compression, security headers
│   ├── logger.js                  # Structured JSON logger
│   ├── validation.js              # Zod schemas for /api/auth and socket events
│   └── db/
│       ├── normalize.js           # Shared message/reaction formatting & bounded cache helpers
│       ├── sqlite-adapter.js      # node:sqlite adapter with WAL pragmas & safe migrations
│       └── supabase-adapter.js    # @supabase/supabase-js adapter
├── public/
│   ├── index.html                 # Application markup
│   ├── style.css                  # Taste v2 dark stylesheet
│   └── js/
│       ├── chat-utils.js          # Shared DOM refs, state, formatting & audio helpers
│       ├── chat-ui.js             # Message rendering, reactions, replies, modals & drawer
│       ├── chat-socket.js         # Socket.io lifecycle, auth & composer handling
│       ├── blackhole-shaders.js   # GLSL shader programs & simulation config
│       └── blackhole-renderer.js  # WebGL pipeline, adaptive quality & input loop
├── components/ui/
│   ├── blackhole-hero-section.tsx # Standalone React hero component
│   ├── demo.tsx                   # Hero demo wrapper
│   └── blackhole/                 # Extracted types, shaders & WebGL helpers
└── tests/
    ├── validation.test.js         # Schema validation unit tests
    ├── db-sqlite.test.js          # Isolated SQLite persistence tests
    ├── server-integration.test.js # HTTP + Socket.io end-to-end integration tests
    └── blackhole-utils.test.js    # Shader helper & logger tests
```

---

## ⚙️ Environment Variables

Copy `.env.example` to `.env` for local overrides (none are required for local SQLite mode):

| Variable            | Default      | Description                                                                           |
| ------------------- | ------------ | ------------------------------------------------------------------------------------- |
| `PORT`              | `3000`       | Port for HTTP and Socket.io server                                                    |
| `LOG_LEVEL`         | `info`       | Structured log level (`debug`, `info`, `warn`, `error`, `silent`)                     |
| `SUPABASE_URL`      | _(unset)_    | Optional Supabase project URL (enables Supabase persistence when paired with key)     |
| `SUPABASE_KEY`      | _(unset)_    | Optional Supabase key (falls back to `SUPABASE_ANON_KEY`)                             |
| `SUPABASE_ANON_KEY` | _(unset)_    | Optional alternate Supabase key variable                                              |
| `VERCEL`            | _(platform)_ | Set automatically by Vercel deployments (disables process-local recent-message cache) |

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
