-- A Decision run can exist before an analysis and survives its replacement.
-- The validated document includes probabilities, defects and usage for replay.
CREATE TABLE video_qa_runs (
  account_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  run_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  run_json TEXT NOT NULL CHECK (json_valid(run_json)),
  PRIMARY KEY (account_id, asset_id, version, run_key)
);
