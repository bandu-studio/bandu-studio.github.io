-- 回话页用的新表。线上的库已经有数据：先跑这一份，再部署新程序。
-- 只加表和索引，不改、不删旧的。旧程序在加过表的库上照常跑。跑两遍也没事。
--   npx wrangler d1 execute <库名> --remote --file upgrade-desk.sql -c <部署用的配置>

-- 拟好的稿子。一个会话最多一份「等着」的
CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  upto INTEGER NOT NULL,            -- 拟稿时看到第几条
  kind TEXT NOT NULL CHECK (kind IN ('价钱', '接不接', '交期', '见面', '寄信', '拿不准')),
  subject TEXT,                     -- 只给寄信
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT '等着' CHECK (status IN ('等着', '发了', '改过再发', '不回')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS drafts_waiting ON drafts (conversation_id) WHERE status = '等着';
CREATE INDEX IF NOT EXISTS drafts_conversation ON drafts (conversation_id);

-- 哪几条回话是在回话页上发的
CREATE TABLE IF NOT EXISTS desk_replies (
  seq INTEGER PRIMARY KEY REFERENCES messages (seq) ON DELETE CASCADE
);
-- 页面正在发哪个会话。两台设备同时点，只有一个占得到
CREATE TABLE IF NOT EXISTS desk_locks (
  conversation_id TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
-- 一次性登录链接和登录过的设备。只存哈希
CREATE TABLE IF NOT EXISTS desk_logins (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS desk_devices (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
