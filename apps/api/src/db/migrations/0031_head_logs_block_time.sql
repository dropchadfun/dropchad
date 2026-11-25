-- 0031_head_logs_block_time — the block time of each head reader row.
--
-- Unix seconds of the row's block, read once per block with a kept log. The boards window by a
-- drop's creation time, so a drop only the reader knows needs it. Empty on a row from before.

ALTER TABLE head_logs ADD COLUMN IF NOT EXISTS block_time BIGINT;
