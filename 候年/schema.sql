-- 候春 · 数据表
-- 执行：npx wrangler d1 execute xinnian --remote --file=./schema.sql
-- 本地：npx wrangler d1 execute xinnian --local  --file=./schema.sql

CREATE TABLE IF NOT EXISTS users (
  no           INTEGER PRIMARY KEY AUTOINCREMENT, -- 新年号，1 → 显示 0001
  nickname     TEXT    NOT NULL,
  nickname_ci  TEXT    NOT NULL UNIQUE,           -- 小写化后的昵称，唯一，防大小写冒充
  token_hash   TEXT    NOT NULL UNIQUE,           -- 设备令牌的 sha256
  recover_code TEXT    NOT NULL,                  -- 8 位恢复码，换设备时用
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_token ON users (token_hash);
CREATE INDEX IF NOT EXISTS idx_users_code  ON users (no, recover_code);

CREATE TABLE IF NOT EXISTS messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  from_no    INTEGER NOT NULL,
  to_no      INTEGER NOT NULL,
  body       TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  opened_at  INTEGER
);

CREATE INDEX IF NOT EXISTS idx_msg_to   ON messages (to_no, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_from ON messages (from_no, created_at DESC);

-- 新年签：一天一签，每人每天只落一条，签号由服务端算
CREATE TABLE IF NOT EXISTS draws (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_no    INTEGER NOT NULL,
  day        TEXT    NOT NULL,         -- 北京时间日期，如 2027-02-06
  sign_id    INTEGER NOT NULL,         -- 1..64
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_draw_user_day ON draws (user_no, day);

-- 烟火：每人每天一次，累计次数上榜
CREATE TABLE IF NOT EXISTS fireworks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_no    INTEGER NOT NULL,
  day        TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_fw_user_day ON fireworks (user_no, day);

-- 打年兽成绩：每一局都存，总榜取每人最高分
CREATE TABLE IF NOT EXISTS scores (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_no    INTEGER NOT NULL,
  game       TEXT    NOT NULL,         -- 'nian'
  score      INTEGER NOT NULL,
  hits       INTEGER NOT NULL DEFAULT 0,
  misses     INTEGER NOT NULL DEFAULT 0,
  day        TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_score_game ON scores (game, score DESC);
CREATE INDEX IF NOT EXISTS idx_score_user ON scores (game, user_no);

-- 在线心跳：每次进站/定时上报，2 分钟内算在线（旧记录不用清，查询按时间过滤）
CREATE TABLE IF NOT EXISTS presence (
  user_no INTEGER PRIMARY KEY,
  seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_presence_seen ON presence (seen_at);

-- 公共聊天：所有人的大房间，只有这一间
CREATE TABLE IF NOT EXISTS chat (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_no    INTEGER NOT NULL,
  body       TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_id ON chat (id);
CREATE INDEX IF NOT EXISTS idx_chat_user ON chat (user_no, created_at);
