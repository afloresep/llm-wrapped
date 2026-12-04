-- LLM Wrapped Community Matrix — D1 (SQLite) schema.
-- Apply with: npx wrangler d1 execute llm-wrapped-matrix --remote --file=./schema.sql
--
-- Privacy notes:
--   * client_hash is SHA-256(client_id). The raw client token never reaches the database; it only
--     lets the browser that created a row update or delete it.
--   * rate_limits.ip_hash is '<action>:' + SHA-256(RATE_LIMIT_SALT + ':' + bucket + ':' + IP), with
--     action 'post' or 'del'. The hour bucket is part of the digest, so the same IP cannot be linked
--     across hours. Raw IP addresses are never stored.

CREATE TABLE IF NOT EXISTS submissions (
  id                TEXT PRIMARY KEY,
  client_hash       TEXT UNIQUE NOT NULL,
  year              INTEGER NOT NULL,
  handle            TEXT,
  source            TEXT NOT NULL CHECK (source IN ('cli', 'export', 'memory')),

  command_x         REAL NOT NULL,
  command_y         REAL NOT NULL,
  command_archetype TEXT NOT NULL,
  scale_x           REAL NOT NULL,
  scale_y           REAL NOT NULL,
  scale_archetype   TEXT NOT NULL,
  loyalty_x         REAL NOT NULL,
  loyalty_y         REAL NOT NULL,
  loyalty_archetype TEXT NOT NULL,

  spend_usd         REAL NOT NULL,
  tokens_m          REAL NOT NULL,
  prompts           INTEGER NOT NULL,
  swears            INTEGER NOT NULL,
  swear_per_100     REAL NOT NULL,
  please_count      INTEGER NOT NULL,
  impatient_count   INTEGER NOT NULL,
  politeness_ratio  REAL NOT NULL,
  night_pct         REAL NOT NULL,
  subagents         INTEGER NOT NULL,
  models_tried      INTEGER NOT NULL,
  survival_pct      REAL NOT NULL,
  top_provider      TEXT NOT NULL,

  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

-- GET /api/matrix: per-source counts, the latest 2,500 dots, and six LIMIT 10 leaderboards.
CREATE INDEX IF NOT EXISTS idx_submissions_year_source         ON submissions (year, source);
CREATE INDEX IF NOT EXISTS idx_submissions_year_updated        ON submissions (year, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_source_updated ON submissions (year, source, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_swear          ON submissions (year, swear_per_100 DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_polite         ON submissions (year, politeness_ratio DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_spend          ON submissions (year, spend_usd DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_night          ON submissions (year, night_pct DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_year_subagents      ON submissions (year, subagents DESC);
CREATE INDEX IF NOT EXISTS idx_sub_lb_tokens ON submissions (year, tokens_m DESC, spend_usd DESC, updated_at ASC) WHERE tokens_m > 0;
CREATE INDEX IF NOT EXISTS idx_submissions_handle_lower ON submissions (LOWER(handle)) WHERE handle IS NOT NULL;

CREATE TABLE IF NOT EXISTS rate_limits (
  ip_hash TEXT    NOT NULL,  -- 'post:<sha256>' or 'del:<sha256>'
  bucket  INTEGER NOT NULL,  -- floor(epoch_ms / 3_600_000): one bucket per UTC hour
  hits    INTEGER NOT NULL,
  PRIMARY KEY (ip_hash, bucket)
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_bucket ON rate_limits (bucket);
