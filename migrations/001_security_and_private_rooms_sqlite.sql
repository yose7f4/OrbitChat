-- OrbitChat Migration 001: Security Hardening & Private Rooms (SQLite / local dev)
-- Executed automatically & idempotently by src/db/sqlite-adapter.js on startup.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;

CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,
  secret_token TEXT,
  secret_token_hash TEXT,
  is_verified INTEGER NOT NULL DEFAULT 0,
  verified_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  text TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  reply_to_id INTEGER,
  reply_to_username TEXT,
  reply_to_text TEXT,
  deleted_at INTEGER,
  counts_for_verification INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS reactions (
  message_id INTEGER NOT NULL,
  username TEXT NOT NULL,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, username, emoji)
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  owner_username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  name TEXT NOT NULL,
  max_capacity INTEGER NOT NULL DEFAULT 5 CHECK (max_capacity >= 2 AND max_capacity <= 20),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'kicked', 'left')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, username)
);

CREATE TABLE IF NOT EXISTS room_invitations (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS room_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  text TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  reply_to_id INTEGER,
  reply_to_username TEXT,
  reply_to_text TEXT,
  deleted_at INTEGER
);

CREATE TABLE IF NOT EXISTS room_reactions (
  message_id INTEGER NOT NULL REFERENCES room_messages(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  emoji TEXT NOT NULL,
  PRIMARY KEY (message_id, username, emoji)
);

CREATE INDEX IF NOT EXISTS idx_messages_username_ts ON messages(username, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_reactions_message_id ON reactions(message_id);
CREATE INDEX IF NOT EXISTS idx_reactions_username ON reactions(username);
CREATE INDEX IF NOT EXISTS idx_rooms_owner ON rooms(owner_username, status);
CREATE INDEX IF NOT EXISTS idx_room_members_user_status ON room_members(username, status);
CREATE INDEX IF NOT EXISTS idx_room_members_room_status ON room_members(room_id, status);
CREATE INDEX IF NOT EXISTS idx_room_invitations_room ON room_invitations(room_id);
CREATE INDEX IF NOT EXISTS idx_room_messages_room_id ON room_messages(room_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_room_reactions_message_id ON room_reactions(message_id);
