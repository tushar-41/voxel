ALTER TABLE users
  ADD COLUMN display_name text NOT NULL,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

-- Only a SHA-256 of the cookie value is stored.
CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- Anyone signed in who has a code can join the room with that role.
ALTER TABLE rooms
  ADD COLUMN speaker_code text NOT NULL UNIQUE,
  ADD COLUMN viewer_code  text NOT NULL UNIQUE;

-- egress_id is filled in after the row is created, once LiveKit accepts the request.
ALTER TABLE recordings
  ALTER COLUMN egress_id DROP NOT NULL,
  ADD COLUMN source_key text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE recordings DROP COLUMN playlist_url;
CREATE UNIQUE INDEX recordings_one_active ON recordings (room_id) WHERE status = 'recording';

CREATE TABLE broadcasts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id    uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  egress_id  text UNIQUE,
  status     text NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'ended', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX broadcasts_one_active ON broadcasts (room_id) WHERE status = 'live';
