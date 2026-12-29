CREATE TABLE IF NOT EXISTS people (
  uid INTEGER PRIMARY KEY, name TEXT NOT NULL, seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grants (
  uid INTEGER PRIMARY KEY REFERENCES people(uid), issued INTEGER NOT NULL, issuer INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES people(uid), expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_uid ON sessions(uid);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY, time INTEGER NOT NULL, actor INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS printer (
  id INTEGER PRIMARY KEY CHECK(id=1), binding TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0, device TEXT,
  seen INTEGER NOT NULL DEFAULT 0, healthy INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '未配对'
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL UNIQUE,
  label TEXT NOT NULL, binding TEXT NOT NULL, added INTEGER NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0, healthy INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '等待连接'
);
CREATE TABLE IF NOT EXISTS invitations (
  code TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  binding TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER NOT NULL REFERENCES people(uid), owner TEXT NOT NULL,
  name TEXT NOT NULL, pages INTEGER NOT NULL, faces INTEGER NOT NULL, sheets INTEGER NOT NULL,
  settings TEXT NOT NULL, destination TEXT NOT NULL, device_version INTEGER NOT NULL,
  request_id TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('waiting','printing','turn','done','canceled','uncertain')),
  manual INTEGER NOT NULL, back INTEGER NOT NULL DEFAULT 0,
  ticket TEXT, message TEXT NOT NULL DEFAULT '',
  UNIQUE(uid, request_id)
);
CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(uid,id DESC);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs(state,id);
CREATE TABLE IF NOT EXISTS frames (
  job INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL, content BLOB NOT NULL, PRIMARY KEY(job,idx)
);

BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS library_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK(length(name) BETWEEN 1 AND 30)
);
CREATE TABLE IF NOT EXISTS library_materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL REFERENCES people(uid),
  category_id INTEGER NOT NULL REFERENCES library_categories(id),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
  description TEXT NOT NULL CHECK(length(description)<=500),
  status TEXT NOT NULL CHECK(status IN ('pending','published','rejected','hidden')),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=300),
  pages INTEGER NOT NULL CHECK(pages BETWEEN 1 AND 500),
  size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 20971520),
  created INTEGER NOT NULL, updated INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1)
);
CREATE TABLE IF NOT EXISTS library_files (
  material INTEGER PRIMARY KEY REFERENCES library_materials(id) ON DELETE CASCADE,
  content BLOB NOT NULL
);
-- 未获批准的改动与共享版本分开保存，避免影响读者的打印和检索。
CREATE TABLE IF NOT EXISTS library_proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  material INTEGER NOT NULL UNIQUE REFERENCES library_materials(id) ON DELETE CASCADE,
  category_id INTEGER NOT NULL REFERENCES library_categories(id),
  title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 80),
  description TEXT NOT NULL CHECK(length(description)<=500),
  status TEXT NOT NULL CHECK(status IN ('pending','rejected')),
  reason TEXT NOT NULL DEFAULT '' CHECK(length(reason)<=300),
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS library_proposal_status ON library_proposals(status,material);
CREATE INDEX IF NOT EXISTS library_proposal_category ON library_proposals(category_id);
CREATE INDEX IF NOT EXISTS library_status ON library_materials(status,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS library_owner ON library_materials(uid,status,updated DESC,id DESC);
CREATE INDEX IF NOT EXISTS library_category ON library_materials(category_id,status,updated DESC,id DESC);

-- 用户删除、重命名的默认分类不能在重启时重新出现。
CREATE TABLE IF NOT EXISTS library_migrations (name TEXT PRIMARY KEY);
WITH defaults(name) AS (VALUES
  ('软件工程'), ('计算机组成原理'), ('数据结构与算法'), ('操作系统'), ('计算机网络'),
  ('数据库原理'), ('程序设计'), ('数学基础'), ('竞赛训练'), ('其他')
)
INSERT OR IGNORE INTO library_categories(name)
  SELECT name FROM defaults WHERE NOT EXISTS
  (SELECT 1 FROM library_migrations WHERE name='default_categories');
INSERT OR IGNORE INTO library_migrations VALUES('default_categories');
COMMIT;

-- 管理员已批准的 clients 记录即为信任依据，旧版无需补写或替换凭据。
BEGIN IMMEDIATE;
CREATE TABLE IF NOT EXISTS fleet (
  client INTEGER PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  version TEXT NOT NULL DEFAULT '',
  target TEXT NOT NULL DEFAULT '',
  stage TEXT NOT NULL DEFAULT 'idle'
    CHECK(stage IN ('idle','queued','downloading','ready','installing','failed','current')),
  installing_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS fleet_links (
  client INTEGER PRIMARY KEY REFERENCES clients(id) ON DELETE CASCADE,
  digest TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL
);
COMMIT;
