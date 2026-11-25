-- 0032_stream_overlay — the stream overlay for voice drops.
--
-- `stream_overlays`: one row per streamer, gone with the profile. `link_hash` is the SHA-256 of
-- the overlay secret, `NULL` until a link is made; the secret itself is never stored.
--
-- `stream_played`: the clips an overlay has played, one row per streamer and drop, gone with the
-- drop and with the profile.

CREATE TABLE IF NOT EXISTS stream_overlays (
  x_user_id   TEXT          PRIMARY KEY REFERENCES profiles (x_user_id) ON DELETE CASCADE,
  link_hash   TEXT          UNIQUE,
  min_usd     NUMERIC       NOT NULL DEFAULT 0,
  blocked     JSONB         NOT NULL DEFAULT '[]'::jsonb,
  qr          TEXT          NOT NULL DEFAULT 'off',
  paused      BOOLEAN       NOT NULL DEFAULT false,
  created_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ   NOT NULL DEFAULT now(),
  CONSTRAINT stream_overlays_qr_check
    CHECK (qr IN ('off', 'top-left', 'top-right', 'bottom-left', 'bottom-right')),
  CONSTRAINT stream_overlays_min_usd_check CHECK (min_usd >= 0 AND min_usd <= 10000)
);

CREATE TABLE IF NOT EXISTS stream_played (
  x_user_id    TEXT        NOT NULL REFERENCES profiles (x_user_id) ON DELETE CASCADE,
  drop_address TEXT        NOT NULL REFERENCES drops (address) ON DELETE CASCADE,
  played_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (x_user_id, drop_address)
);
