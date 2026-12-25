-- 一次会话一行。邮箱和聊天内容只在这两张表里，删会话时消息跟着删。
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,      -- 最后一条消息的时间，90 天清理看它
  polled_at INTEGER NOT NULL,       -- 客人最后一次来取消息
  sent_scripts INTEGER NOT NULL DEFAULT 0,  -- 哪几份稿子发过了，按位记
  said_fallback INTEGER NOT NULL DEFAULT 0,
  woke_at INTEGER NOT NULL DEFAULT 0,      -- 上一次为这个会话叫醒我们的时间
  wake_pending INTEGER NOT NULL DEFAULT 0  -- 有话还没叫成：15 秒内又来的、到了上限的、叫失败的
);
CREATE INDEX IF NOT EXISTS conversations_updated ON conversations (updated_at);
CREATE INDEX IF NOT EXISTS conversations_email ON conversations (email);

CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('guest', 'auto', 'us')),
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  handled INTEGER NOT NULL DEFAULT 0,
  mail TEXT                         -- 只给 us：通知了、通知过了、不用发、没发成、跟进信
);
CREATE INDEX IF NOT EXISTS messages_conversation ON messages (conversation_id, seq);
CREATE INDEX IF NOT EXISTS messages_todo ON messages (handled, role, seq);

-- 限量计数。key 里的邮箱和来源地址都是加盐的哈希
CREATE TABLE IF NOT EXISTS counters (
  day TEXT NOT NULL,
  key TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (day, key)
);
-- 盐每天换一个，旧的删掉，旧哈希就再也对不出来源
CREATE TABLE IF NOT EXISTS salts (day TEXT PRIMARY KEY, salt TEXT NOT NULL);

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
-- 下面两张是旧登录方式的，不再用，先留着
CREATE TABLE IF NOT EXISTS desk_logins (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS desk_devices (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

-- 回话页的密码。只有一行。只存哈希
CREATE TABLE IF NOT EXISTS desk_password (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  rounds INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- 设密码的一次性链接，和局域网登录过的浏览器。只存哈希
CREATE TABLE IF NOT EXISTS desk_setups (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS desk_sessions (
  hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
-- 密码错在什么时候，限次数用
CREATE TABLE IF NOT EXISTS desk_fails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL
);
