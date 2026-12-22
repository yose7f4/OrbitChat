-- OrbitChat Migration 001: Security Hardening & Private Rooms (PostgreSQL / Supabase)
-- Preserves all existing accounts, hashes legacy plaintext tokens with SHA-256,
-- clears plaintext secret_token values, adds verification columns, and creates
-- private room, membership, invitation, message, and reaction tables with atomic RPCs.

-- 1. Harden orbit_users: hashed tokens + server-side verification fields
ALTER TABLE public.orbit_users
  ADD COLUMN IF NOT EXISTS secret_token_hash TEXT,
  ADD COLUMN IF NOT EXISTS is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS verified_at BIGINT;

ALTER TABLE public.orbit_users
  ALTER COLUMN secret_token DROP NOT NULL;

UPDATE public.orbit_users
SET
  secret_token_hash = encode(sha256(convert_to(secret_token, 'UTF8')), 'hex'),
  secret_token = NULL
WHERE secret_token IS NOT NULL
  AND secret_token_hash IS NULL;

-- Ensure any row with both columns populated clears plaintext
UPDATE public.orbit_users
SET secret_token = NULL
WHERE secret_token IS NOT NULL
  AND secret_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_orbit_users_verified
  ON public.orbit_users(is_verified);

-- 2. Extend orbit_messages for soft deletion and anti-spam verification tracking
ALTER TABLE public.orbit_messages
  ADD COLUMN IF NOT EXISTS deleted_at BIGINT,
  ADD COLUMN IF NOT EXISTS counts_for_verification BOOLEAN NOT NULL DEFAULT TRUE;

CREATE INDEX IF NOT EXISTS idx_orbit_messages_username_ts
  ON public.orbit_messages(username, timestamp DESC);

CREATE INDEX IF NOT EXISTS idx_orbit_messages_active
  ON public.orbit_messages(id DESC)
  WHERE deleted_at IS NULL;

-- 3. Reaction lookup index for fast verification recalculation
CREATE INDEX IF NOT EXISTS idx_orbit_reactions_username
  ON public.orbit_reactions(username);

-- 4. Private rooms
CREATE TABLE IF NOT EXISTS public.orbit_rooms (
  id TEXT PRIMARY KEY,
  owner_username TEXT NOT NULL REFERENCES public.orbit_users(username) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 40),
  max_capacity INTEGER NOT NULL DEFAULT 5 CHECK (max_capacity BETWEEN 2 AND 20),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleted')),
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orbit_rooms_owner
  ON public.orbit_rooms(owner_username, status);

-- 5. Room memberships
CREATE TABLE IF NOT EXISTS public.orbit_room_members (
  room_id TEXT NOT NULL REFERENCES public.orbit_rooms(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES public.orbit_users(username) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'kicked', 'left')),
  joined_at BIGINT NOT NULL,
  PRIMARY KEY (room_id, username)
);

CREATE INDEX IF NOT EXISTS idx_orbit_room_members_user_status
  ON public.orbit_room_members(username, status);

CREATE INDEX IF NOT EXISTS idx_orbit_room_members_room_status
  ON public.orbit_room_members(room_id, status);

-- 6. Room invitations (stores SHA-256 token_hash only; raw invite code never persisted)
CREATE TABLE IF NOT EXISTS public.orbit_room_invitations (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES public.orbit_rooms(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL REFERENCES public.orbit_users(username) ON DELETE CASCADE,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_orbit_room_invitations_room
  ON public.orbit_room_invitations(room_id);

-- 7. Room messages (isolated from global orbit_messages)
CREATE TABLE IF NOT EXISTS public.orbit_room_messages (
  id BIGSERIAL PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES public.orbit_rooms(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES public.orbit_users(username) ON DELETE CASCADE,
  text TEXT NOT NULL CHECK (char_length(btrim(text)) BETWEEN 1 AND 1000),
  timestamp BIGINT NOT NULL,
  reply_to_id BIGINT,
  reply_to_username TEXT,
  reply_to_text TEXT,
  deleted_at BIGINT
);

CREATE INDEX IF NOT EXISTS idx_orbit_room_messages_room_id
  ON public.orbit_room_messages(room_id, id DESC);

-- 8. Room reactions (unique per message, user, emoji)
CREATE TABLE IF NOT EXISTS public.orbit_room_reactions (
  message_id BIGINT NOT NULL REFERENCES public.orbit_room_messages(id) ON DELETE CASCADE,
  username TEXT NOT NULL REFERENCES public.orbit_users(username) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK (char_length(btrim(emoji)) BETWEEN 1 AND 16),
  PRIMARY KEY (message_id, username, emoji)
);

CREATE INDEX IF NOT EXISTS idx_orbit_room_reactions_message_id
  ON public.orbit_room_reactions(message_id);

-- 9. Atomic server-side verification recalculation RPC
CREATE OR REPLACE FUNCTION public.orbit_recalc_verification(
  p_username TEXT,
  p_min_messages INTEGER,
  p_min_reactions INTEGER,
  p_now BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_msg_count BIGINT;
  v_rx_count BIGINT;
  v_currently_verified BOOLEAN;
  v_should_verify BOOLEAN;
BEGIN
  SELECT is_verified INTO v_currently_verified
  FROM public.orbit_users
  WHERE username = p_username;

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT COUNT(*) INTO v_msg_count
  FROM public.orbit_messages
  WHERE username = p_username
    AND deleted_at IS NULL
    AND counts_for_verification = TRUE;

  -- Unique (message_id, reacting_username), excluding self-reactions and deleted messages
  SELECT COUNT(DISTINCT (r.message_id, r.username)) INTO v_rx_count
  FROM public.orbit_reactions r
  INNER JOIN public.orbit_messages m ON m.id = r.message_id
  INNER JOIN public.orbit_users u ON u.username = r.username
  WHERE m.username = p_username
    AND m.deleted_at IS NULL
    AND r.username <> m.username;

  v_should_verify := (v_msg_count >= p_min_messages AND v_rx_count >= p_min_reactions);

  IF v_should_verify IS DISTINCT FROM v_currently_verified THEN
    UPDATE public.orbit_users
    SET
      is_verified = v_should_verify,
      verified_at = CASE WHEN v_should_verify THEN p_now ELSE NULL END
    WHERE username = p_username;
  END IF;

  RETURN v_should_verify;
END;
$$;

-- 10. Atomic room join by hashed invite token (row-locked to prevent capacity races)
CREATE OR REPLACE FUNCTION public.orbit_join_room_by_invite(
  p_token_hash TEXT,
  p_username TEXT,
  p_now BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_invite RECORD;
  v_room RECORD;
  v_existing RECORD;
  v_active_count INTEGER;
BEGIN
  SELECT * INTO v_invite
  FROM public.orbit_room_invitations
  WHERE token_hash = p_token_hash;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'Invalid invitation code.');
  END IF;

  IF v_invite.revoked_at IS NOT NULL THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'This invitation has been revoked.');
  END IF;

  IF v_invite.expires_at <= p_now THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'This invitation has expired.');
  END IF;

  SELECT * INTO v_room
  FROM public.orbit_rooms
  WHERE id = v_invite.room_id
  FOR UPDATE;

  IF NOT FOUND OR v_room.status <> 'active' THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'This room is no longer available.');
  END IF;

  SELECT * INTO v_existing
  FROM public.orbit_room_members
  WHERE room_id = v_room.id AND username = p_username;

  IF FOUND AND v_existing.status = 'active' THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'You are already a member of this room.');
  END IF;

  IF FOUND AND v_existing.status = 'kicked' THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'You have been removed from this room.');
  END IF;

  SELECT COUNT(*) INTO v_active_count
  FROM public.orbit_room_members
  WHERE room_id = v_room.id AND status = 'active';

  IF v_active_count >= v_room.max_capacity THEN
    RETURN jsonb_build_object('success', FALSE, 'error', 'This room is currently full.');
  END IF;

  IF FOUND THEN
    UPDATE public.orbit_room_members
    SET status = 'active', role = 'member', joined_at = p_now
    WHERE room_id = v_room.id AND username = p_username;
  ELSE
    INSERT INTO public.orbit_room_members (room_id, username, role, status, joined_at)
    VALUES (v_room.id, p_username, 'member', 'active', p_now);
  END IF;

  RETURN jsonb_build_object(
    'success', TRUE,
    'room', jsonb_build_object(
      'id', v_room.id,
      'name', v_room.name,
      'ownerUsername', v_room.owner_username,
      'maxCapacity', v_room.max_capacity,
      'memberCount', v_active_count + 1,
      'role', 'member',
      'status', v_room.status,
      'createdAt', v_room.created_at
    )
  );
END;
$$;
