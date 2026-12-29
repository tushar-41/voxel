CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE rooms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  owner_id   uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  status     text NOT NULL DEFAULT 'idle' CHECK (status IN ('idle', 'live', 'ended')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  room_id uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role    text NOT NULL CHECK (role IN ('host', 'speaker', 'viewer')),
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX memberships_user_id_idx ON memberships (user_id);

CREATE TABLE recordings (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id      uuid NOT NULL REFERENCES rooms (id) ON DELETE CASCADE,
  egress_id    text NOT NULL UNIQUE,
  status       text NOT NULL DEFAULT 'recording'
               CHECK (status IN ('recording', 'processing', 'ready', 'failed')),
  playlist_url text
);
CREATE INDEX recordings_room_id_idx ON recordings (room_id);
