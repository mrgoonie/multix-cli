-- One analysis per account and file version. The library owns file metadata and visibility.
CREATE TABLE video_analyses (
  account_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  summary TEXT NOT NULL,
  generation_json TEXT NOT NULL,
  analyzer_json TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  context_text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, asset_id, version)
);

CREATE TABLE video_segments (
  account_id TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  position INTEGER NOT NULL,
  start_s REAL NOT NULL,
  end_s REAL NOT NULL,
  verdict TEXT NOT NULL,
  segment_json TEXT NOT NULL,
  search_text TEXT NOT NULL,
  PRIMARY KEY (account_id, asset_id, version, position),
  FOREIGN KEY (account_id, asset_id, version)
    REFERENCES video_analyses (account_id, asset_id, version) ON DELETE CASCADE
);
