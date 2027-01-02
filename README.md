# 食堂电子饭卡系统 v1.1

线下现金充值 + 扫码进入登录页（手机号 + 密码验证）+ H5 余额点餐。

## 技术栈

Node.js 16.2+ / Express / MySQL 8（mysql2）/ bcryptjs / JWT / 原生 HTML+CSS+JS（H5 与管理后台，无构建步骤）。SQLite 演示模式在 Node 22.5+ 使用内置 `node:sqlite`，在 Node 16.2 等旧版自动回退到可选依赖 `better-sqlite3@8.7.0`（提供 Node 16 预编译包）。
MySQL 连接地址通过 `.env` 预留；内置 SQLite 演示模式，方便在 MySQL 安装前直接验收。

## 快速开始（SQLite 演示模式，零配置）

```bash
npm install
npm run init-db      # 建表并写入演示账号
npm start
```

打开：
- 用户点餐 H5：<http://localhost:3000/h5.html>
- 管理后台：<http://localhost:3000/admin.html>

## 统一配置文件（`.env`）

**所有需要改的账号、密码、数据库地址都集中在项目根目录的 `.env` 一个文件内，不用修改代码。** 改完按下面规则执行：

| 改了什么 | 生效方式 |
|---|---|
| 后台管理账户 `ADMIN_ACCOUNTS`、测试用户 `TEST_USER_*` | `npm run apply-config`（同步到数据库，删数据、不清空余额） |
| 数据库地址 `DB_*`、端口 `PORT`、二维码 `QR_URL`、`ALLOW_REGISTER`、`JWT_*` | 重启服务：`npm start` |

- `.env.example` 是空白模板；`.env` 是当前生效配置，已被 `.gitignore` 忽略。
- `ADMIN_ACCOUNTS` 格式：`账号:密码:显示名:角色,账号:密码:显示名:角色`，角色为 `admin`（系统管理员）/ `front_desk`（前台）/ `kitchen`（后厨）。
- `TEST_USER_*` 按手机号同步：已存在则更新姓名、密码、默认地址，**不覆盖现有余额**；仅首次创建时按 `TEST_USER_BALANCE` 写入初始余额及等额充值流水。
- 密码含 `#` 或空格时用英文双引号包起来；正式使用前建议修改 `JWT_SECRET`。

## 切换 MySQL

MySQL 安装并建好用户后：

```bash
copy .env.example .env
# 编辑 .env：DB_DRIVER=mysql，并填写 DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME
npm run init-db        # 仅首次建表；已初始化则不要重复执行
npm run migrate        # 在线补加新字段，不删数据
npm start
```

首次初始化自动建库建表（`src/schema.mysql.sql`）并写入固定后台账号；`npm run init-db:force` 会清空重建，**正式启用后切勿执行**。后续版本升级字段统一用 `npm run migrate`（幂等，可重复执行）。

## 登录凭据

| 端 | 账号 | 密码 | 角色 |
|---|---|---|---|
| 用户 H5（测试账号） | `13800138000` | `123456` | 用户 |
| 管理后台 | `admin` | `Admin@123` | 系统管理员 |
| 管理后台 | `frontdesk` | `Front@123` | 前台管理员 |
| 管理后台 | `kitchen` | `Kitchen@123` | 后厨/出餐员 |

演示业务数据已清空，仅保留 1 个专用测试用户与固定后台账号；其他用户由用户端「立即注册」自助创建，或由后台「用户管理」新增。后台密码可在 `.env` 中通过 `ADMIN_PASSWORD` / `FRONTDESK_PASSWORD` / `KITCHEN_PASSWORD` 覆盖；初始化后如需变更，请更新 `admins` 表中的 bcrypt 哈希。

## 登录规则与统一点餐码

- **全场共用一张二维码**：后台左侧第二项「统一点餐码（打印）」提供海报式预览、下载 PNG（`/qrcode.png?download=1`）与「打印张贴」；二维码指向 `QR_URL`（默认 `APP_BASE_URL/h5.html`），扫码直接进入登录页。
- 手机扫码要能访问本机服务，需在 `.env` 中设置 `QR_URL` 为电脑局域网 IP 或域名，例如 `QR_URL=http://192.168.1.10:3000/h5.html`（仅本机测试可用默认 `localhost`）。
- **用户自助注册**：登录页「立即注册」可填写姓名、手机号、密码、可选「地址/房号」自助注册（余额 0，注册后直接登录，需前台现金充值）；可通过 `.env` 的 `ALLOW_REGISTER=0` 关闭。
- 用户输入手机号 + 密码，经 bcrypt 校验通过后才签发 JWT；不设个人二维码，也不自动登录。
- 管理后台使用固定账号密码登录，JWT 中携带角色，所有接口按 `config.js` 的错误码与权限矩阵鉴权。
- 后台用户列表与充值选人会自动分页拉取全量用户，适配 100 人以上规模。

## 目录结构

```
config.js               环境变量、MySQL 预留配置、错误码
src/db.js               MySQL / SQLite 双驱动、事务与行锁封装
src/schema.mysql.sql    MySQL 建表脚本（设计文档第 5 章）
src/schema.sqlite.sql   本地演示模式建表脚本
src/init-db.js          建表与种子数据初始化
src/auth.js             bcrypt 密码、JWT、RBAC、审计
src/services.js         下单/充值/冲正/状态机/对账核心事务逻辑
src/routes/user.js      用户端 /api/*
src/routes/admin.js     管理端 /admin/*
src/server.js           Express 入口与统一错误处理
public/h5.*             点餐 H5（登录、菜品、购物车、订单、流水）
public/admin.*          管理后台（充值、出餐、菜品图片、统一点餐码、用户、对账、审计）
```

## 核心实现对照设计文档

- **原子扣款**：`services.createOrder` 在单事务内完成行锁（`SELECT ... FOR UPDATE`）、服务端核价、条件更新（`balance >= amount AND version = ?`）、订单与明细写入、消费流水；`Idempotency-Key` + 唯一索引保证重复请求只扣一次。
- **订单状态机**：仅允许 `1 → 2 → 3 → 4` 顺序推进，无「待支付」；非法跃迁返回 `40904`。
- **充值留痕与冲正**：`operator_id` 由后台登录态写入，流水只追加；冲正新增 `type=3` 红字记录，不删改原流水。
- **对账**：`/admin/reconcile` 校验消费流水合计 = 订单总额合计、全量余额 = 全量流水净额。
- **菜品图片**：管理后台「菜品管理 → 新增/编辑菜品」可上传本地图片（PNG/JPG/WEBP/GIF，≤2MB，保存到 `public/uploads/`）或填写图片 URL；H5 点餐页优先显示图片，留空或加载失败时回退为分类色占位图。
- **地址/房号**：`users.address` 保存用户默认地址（注册可填、用户端可改、管理员/前台可代改）；`orders.address` 保存下单时地址快照，避免后续改地址影响历史订单。下单时结算栏可当次修改地址且必填，为空返回 `40001 请填写地址/房号`；后台订单列表、订单详情与用户列表均展示地址。
