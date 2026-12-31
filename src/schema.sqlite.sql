-- 食堂电子饭卡系统 · SQLite 本地演示模式建表脚本（与 MySQL 表结构保持一致）

CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  phone         TEXT NOT NULL UNIQUE,
  employee_no   TEXT,
  address       TEXT,
  password_hash TEXT NOT NULL,
  balance       NUMERIC NOT NULL DEFAULT 0 CHECK (balance >= 0),
  version       INTEGER NOT NULL DEFAULT 1,
  status        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_users_employee_no ON users(employee_no);

CREATE TABLE IF NOT EXISTS admins (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL,
  status        INTEGER NOT NULL DEFAULT 1,
  last_login_at TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);

CREATE TABLE IF NOT EXISTS dishes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  price       NUMERIC NOT NULL CHECK (price >= 0),
  image       TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  status      INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_dishes_category_status ON dishes(category, status, sort_order);

CREATE TABLE IF NOT EXISTS orders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_no     TEXT NOT NULL UNIQUE,
  request_id   TEXT NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL,
  address      TEXT NOT NULL DEFAULT '',
  total_amount NUMERIC NOT NULL CHECK (total_amount >= 0),
  status       INTEGER NOT NULL DEFAULT 1,
  created_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  paid_at      TEXT,
  updated_at   TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_user_created ON orders(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders(status, created_at);

CREATE TABLE IF NOT EXISTS order_items (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id  INTEGER NOT NULL,
  dish_id   INTEGER NOT NULL,
  dish_name TEXT NOT NULL,
  price     NUMERIC NOT NULL,
  quantity  INTEGER NOT NULL,
  subtotal  NUMERIC NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);

CREATE TABLE IF NOT EXISTS account_logs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL,
  type          INTEGER NOT NULL,
  amount        NUMERIC NOT NULL CHECK (amount > 0),
  direction     INTEGER NOT NULL,
  balance_after NUMERIC NOT NULL CHECK (balance_after >= 0),
  pay_method    TEXT NOT NULL,
  operator_id   INTEGER,
  order_id      INTEGER UNIQUE,
  idempotent_no TEXT NOT NULL UNIQUE,
  remark        TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_logs_user_created ON account_logs(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_logs_operator_created ON account_logs(operator_id, created_at);

CREATE TABLE IF NOT EXISTS audit_logs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type  TEXT NOT NULL,
  actor_id    INTEGER NOT NULL,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   INTEGER,
  detail      TEXT,
  ip          TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
);
CREATE INDEX IF NOT EXISTS idx_audit_actor_created ON audit_logs(actor_type, actor_id, created_at);
