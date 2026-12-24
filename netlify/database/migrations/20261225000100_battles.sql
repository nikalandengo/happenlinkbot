CREATE TABLE hl_users (
  telegram_id bigint PRIMARY KEY,
  premium boolean NOT NULL DEFAULT false,
  invites boolean NOT NULL DEFAULT true,
  last_seen timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE hl_battles (
  id uuid PRIMARY KEY,
  request_update bigint UNIQUE NOT NULL,
  initiator bigint NOT NULL,
  opponent bigint NOT NULL,
  state text NOT NULL CHECK (state IN ('confirm','waiting','invited','completed','cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  invited_at timestamptz,
  initiator_label text,
  opponent_label text,
  score_a jsonb,
  score_b jsonb,
  delivered_a boolean NOT NULL DEFAULT false,
  delivered_b boolean NOT NULL DEFAULT false,
  CHECK (initiator <> opponent)
);
CREATE INDEX hl_battles_sender ON hl_battles (initiator, created_at DESC);
CREATE INDEX hl_battles_receiver ON hl_battles (opponent, invited_at DESC);
CREATE INDEX hl_battles_expiry ON hl_battles (expires_at);
