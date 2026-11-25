-- 0029_voice — the voice message on a drop.
--
-- `voice_clips`: one row per drop, gone with the drop. `audio` and `words` are set only while
-- `made`. A `deleted` or `removed` row keeps no `text`, `audio` or `words`. `delete_at` is the
-- drop's `claimDeadline`, set once the drop is live.
--
-- `voice_samples`: one fixed sample per voice, made once, made again when the voice id changes.

CREATE TABLE IF NOT EXISTS voice_clips (
  drop_address TEXT        PRIMARY KEY REFERENCES drops (address) ON DELETE CASCADE,
  chain_key    TEXT        NOT NULL,
  x_id         TEXT        NOT NULL,
  voice_key    TEXT        NOT NULL,
  text         TEXT,
  state        TEXT        NOT NULL DEFAULT 'waiting',
  audio        BYTEA,
  words        JSONB,
  tries        INTEGER     NOT NULL DEFAULT 0,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  made_at      TIMESTAMPTZ,
  delete_at    TIMESTAMPTZ,
  CONSTRAINT voice_clips_state_check
    CHECK (state IN ('waiting', 'made', 'failed', 'deleted', 'removed')),
  CONSTRAINT voice_clips_audio_check
    CHECK (
      (state = 'made' AND audio IS NOT NULL AND words IS NOT NULL)
      OR (state <> 'made' AND audio IS NULL AND words IS NULL)
    ),
  CONSTRAINT voice_clips_text_check
    CHECK ((state IN ('deleted', 'removed')) = (text IS NULL)),
  CONSTRAINT voice_clips_tries_check CHECK (tries >= 0)
);

CREATE TABLE IF NOT EXISTS voice_samples (
  voice_key TEXT        PRIMARY KEY,
  voice_id  TEXT        NOT NULL,
  audio     BYTEA       NOT NULL,
  words     JSONB       NOT NULL,
  made_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
