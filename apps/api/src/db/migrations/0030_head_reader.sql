-- 0030_head_reader — the api's own log reader for the chain head.
--
-- `head_logs`: the logs the reader kept, one row per log, only above the indexer's block.
-- `head_reader_cursor`: per chain, the last block read and the time of the last good round.

CREATE TABLE IF NOT EXISTS head_logs (
  chain_key TEXT NOT NULL,
  block_number BIGINT NOT NULL,
  block_hash TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  log_index INTEGER NOT NULL,
  address TEXT NOT NULL,
  event_name TEXT NOT NULL,
  args JSONB NOT NULL,
  PRIMARY KEY (chain_key, tx_hash, log_index)
);

CREATE INDEX IF NOT EXISTS head_logs_block ON head_logs (chain_key, block_number);

CREATE TABLE IF NOT EXISTS head_reader_cursor (
  chain_key TEXT PRIMARY KEY,
  block_number BIGINT NOT NULL,
  read_at TIMESTAMPTZ NOT NULL
);
