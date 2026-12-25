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
