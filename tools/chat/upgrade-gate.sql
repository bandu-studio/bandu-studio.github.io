-- 回话页改成密码登录用的新表。先跑这一份，再部署新程序。
-- 只加表，不改、不删旧的。旧程序在加过表的库上照常跑。跑两遍也没事。
--   npx wrangler d1 execute <库名> --remote --file upgrade-gate.sql -c <部署用的配置>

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
