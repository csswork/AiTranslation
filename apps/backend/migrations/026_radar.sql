-- 推广机会雷达（见 docs/backend/opportunity-radar.md）：公开社区里相关讨论的收件箱与每次运行记录。
-- 只存帖子链接、标题与摘要，不存发帖人资料；不保存任何社区账号凭据，系统不会发帖。

CREATE TABLE radar_items (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source      text NOT NULL,
  external_id text NOT NULL,
  url         text NOT NULL,
  title       text,
  excerpt     text,
  lang        text,
  topic       text,
  posted_at   timestamptz,
  relevance   smallint,
  intent      text,
  mention_ok  boolean,
  angle       text,
  draft       text,
  scored_at   timestamptz,
  status      text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'replied', 'ignored')),
  sent_text   text,
  acted_at    timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (source, external_id)
);
CREATE INDEX radar_items_inbox ON radar_items (status, relevance DESC, created_at DESC);
CREATE INDEX radar_items_pending ON radar_items (created_at) WHERE scored_at IS NULL;

CREATE TABLE radar_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source      text NOT NULL,
  cursor      text,
  fetched     int NOT NULL DEFAULT 0,
  kept        int NOT NULL DEFAULT 0,
  drafted     int NOT NULL DEFAULT 0,
  tokens_in   int NOT NULL DEFAULT 0,
  tokens_out  int NOT NULL DEFAULT 0,
  error       text,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX radar_runs_source ON radar_runs (source, started_at DESC);
