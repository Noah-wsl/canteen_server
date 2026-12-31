-- 食堂电子饭卡系统 · MySQL 8.0+ 建表脚本（对应《设计文档》v1.1 第 5 章）

CREATE TABLE IF NOT EXISTS users (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name          VARCHAR(50) NOT NULL COMMENT '姓名',
  phone         VARCHAR(20) NOT NULL COMMENT '手机号，登录账号',
  employee_no   VARCHAR(30) NULL COMMENT '工号/学号',
  address       VARCHAR(200) NULL COMMENT '默认地址/房号',
  password_hash VARCHAR(255) NOT NULL COMMENT '登录密码哈希（bcrypt）',
  balance       DECIMAL(10,2) UNSIGNED NOT NULL DEFAULT 0.00 COMMENT '账户余额',
  version       INT UNSIGNED NOT NULL DEFAULT 1 COMMENT '乐观锁版本号',
  status        TINYINT NOT NULL DEFAULT 1 COMMENT '1 正常 0 停用',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_phone (phone),
  KEY idx_employee_no (employee_no),
  CONSTRAINT chk_users_balance CHECK (balance >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admins (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username      VARCHAR(50) NOT NULL COMMENT '后台登录账号',
  password_hash VARCHAR(255) NOT NULL COMMENT '密码哈希（bcrypt）',
  display_name  VARCHAR(50) NOT NULL COMMENT '姓名',
  role          VARCHAR(30) NOT NULL COMMENT 'front_desk / kitchen / admin',
  status        TINYINT NOT NULL DEFAULT 1,
  last_login_at DATETIME NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS dishes (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(100) NOT NULL,
  category    VARCHAR(30) NOT NULL COMMENT '热菜 / 主食 / 汤品 / 饮品',
  price       DECIMAL(10,2) UNSIGNED NOT NULL,
  image       VARCHAR(255) NULL,
  sort_order  INT NOT NULL DEFAULT 0,
  status      TINYINT NOT NULL DEFAULT 1 COMMENT '1 上架 0 下架',
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_category_status (category, status, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS orders (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_no     VARCHAR(50) NOT NULL,
  request_id   VARCHAR(64) NOT NULL COMMENT '下单幂等键',
  user_id      BIGINT UNSIGNED NOT NULL,
  address      VARCHAR(200) NOT NULL COMMENT '下单时地址/房号快照',
  total_amount DECIMAL(10,2) UNSIGNED NOT NULL,
  status       TINYINT NOT NULL DEFAULT 1 COMMENT '1 已下单 2 制作中 3 待取餐 4 已完成',
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  paid_at      DATETIME NULL,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  UNIQUE KEY uk_order_no (order_no),
  UNIQUE KEY uk_request_id (request_id),
  KEY idx_user_created (user_id, created_at),
  KEY idx_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS order_items (
  id        BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id  BIGINT UNSIGNED NOT NULL,
  dish_id   BIGINT UNSIGNED NOT NULL,
  dish_name VARCHAR(100) NOT NULL COMMENT '下单时菜品名快照',
  price     DECIMAL(10,2) UNSIGNED NOT NULL COMMENT '下单时单价快照',
  quantity  INT UNSIGNED NOT NULL,
  subtotal  DECIMAL(10,2) UNSIGNED NOT NULL,
  KEY idx_order_id (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS account_logs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT UNSIGNED NOT NULL,
  type          TINYINT NOT NULL COMMENT '1 充值 2 消费 3 冲正',
  amount        DECIMAL(10,2) UNSIGNED NOT NULL COMMENT '绝对金额，始终为正',
  direction     TINYINT NOT NULL COMMENT '1 增加 -1 减少',
  balance_after DECIMAL(10,2) UNSIGNED NOT NULL,
  pay_method    VARCHAR(20) NOT NULL COMMENT '现金 / 余额',
  operator_id   BIGINT UNSIGNED NULL COMMENT '后台操作人 ID（充值/冲正必填）',
  order_id      BIGINT UNSIGNED NULL COMMENT '关联订单 ID（消费流水唯一）',
  idempotent_no VARCHAR(64) NOT NULL COMMENT '幂等键',
  remark        VARCHAR(200) NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_idempotent_no (idempotent_no),
  UNIQUE KEY uk_order_id (order_id),
  KEY idx_user_created (user_id, created_at),
  KEY idx_operator_created (operator_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_logs (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_type  VARCHAR(20) NOT NULL COMMENT 'user / admin',
  actor_id    BIGINT UNSIGNED NOT NULL,
  action      VARCHAR(60) NOT NULL,
  target_type VARCHAR(40) NULL,
  target_id   BIGINT UNSIGNED NULL,
  detail      VARCHAR(500) NULL,
  ip          VARCHAR(64) NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_actor_created (actor_type, actor_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
