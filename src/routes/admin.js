const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const QRCode = require('qrcode');
const config = require('../../config');
const db = require('../db');
const { ok, fail, asyncHandler, money, todayStr, idempotentFromReq, pageOf } = require('../utils');
const { signAdminToken, authAdmin, requireRoles, audit } = require('../auth');
const { recharge, reverseRecharge, advanceStatus, reconcile, getOrderDetail } = require('../services');

const router = express.Router();
const C = config.codes;
const FD = requireRoles('front_desk', 'admin');
const KITCHEN = requireRoles('kitchen', 'admin');
const ADMIN = requireRoles('admin');
const FD_KITCHEN_ADMIN = requireRoles('front_desk', 'kitchen', 'admin');

// 菜品图片上传：保存到 public/uploads，返回可供 H5 访问的静态路径
const UPLOAD_DIR = path.join(__dirname, '..', '..', 'public', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const ALLOWED_EXT = { '.png': '.png', '.jpg': '.jpg', '.jpeg': '.jpg', '.webp': '.webp', '.gif': '.gif' };
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = ALLOWED_EXT[path.extname(file.originalname).toLowerCase()] || '.png';
      cb(null, `dish_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_EXT[path.extname(file.originalname).toLowerCase()] || !/^image\//.test(file.mimetype)) {
      return cb(Object.assign(new Error('仅支持 PNG / JPG / WEBP / GIF 图片'), { code: C.PARAM }));
    }
    cb(null, true);
  },
});

function uploadImage(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (err) return next(Object.assign(new Error(err.code === 'LIMIT_FILE_SIZE' ? '图片不能超过 2MB' : err.message), { code: C.PARAM }));
    next();
  });
}

function normalizeImage(raw) {
  const val = String(raw ?? '').trim();
  if (!val) return null;
  if (val.length > 255) fail(C.PARAM, '图片地址过长（最多 255 字符）');
  if (!/^(https?:\/\/|\/uploads\/)/i.test(val)) fail(C.PARAM, '图片地址须以 http(s):// 或 /uploads/ 开头');
  return val;
}

const MENUS = {
  front_desk: ['stats', 'recharge', 'orders', 'users', 'qrcode'],
  kitchen: ['orders'],
  admin: ['stats', 'recharge', 'orders', 'dishes', 'users', 'qrcode', 'reconcile', 'audit'],
};

/** 后台固定账号密码登录 */
router.post('/auth/login', asyncHandler(async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!username || !password) fail(C.PARAM, '请输入账号和密码');
  const rows = await db.query('SELECT * FROM admins WHERE username = ?', [username]);
  const admin = rows[0];
  if (!admin || !bcrypt.compareSync(password, admin.password_hash)) fail(C.UNAUTH, '账号或密码错误');
  if (Number(admin.status) !== 1) fail(C.FORBIDDEN, '后台账号已停用');
  await db.execute('UPDATE admins SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?', [admin.id]);
  await audit('admin', admin.id, 'ADMIN_LOGIN', req);
  res.json(ok({
    token: signAdminToken(admin),
    admin: { id: admin.id, username: admin.username, display_name: admin.display_name, role: admin.role, menus: MENUS[admin.role] || [] },
  }, '登录成功'));
}));

router.use(authAdmin);

router.get('/me', asyncHandler(async (req, res) => {
  res.json(ok({ ...req.admin, menus: MENUS[req.admin.role] || [] }));
}));

/** 现金充值 */
router.post('/recharge', FD, asyncHandler(async (req, res) => {
  const userId = Number(req.body.user_id);
  if (!Number.isInteger(userId) || userId <= 0) fail(C.PARAM, '请选择用户');
  const key = idempotentFromReq(req);
  const result = await recharge(userId, req.body.amount, key, req.admin, req);
  res.json(ok(result, result.repeated ? '重复请求，已返回首次充值结果' : '充值成功'));
}));

/** 充值冲正（系统管理员审批执行） */
router.post('/recharges/:id/reverse', ADMIN, asyncHandler(async (req, res) => {
  const result = await reverseRecharge(Number(req.params.id), req.body.reason, req.admin, req);
  res.json(ok(result, '冲正完成'));
}));

router.get('/recharges', FD, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const date = String(req.query.date || '').trim();
  const userId = req.query.user_id ? Number(req.query.user_id) : null;
  const conds = ['l.type IN (1, 3)'];
  const params = [];
  if (date) { conds.push('DATE(l.created_at) = ?'); params.push(date); }
  if (userId) { conds.push('l.user_id = ?'); params.push(userId); }
  const where = 'WHERE ' + conds.join(' AND ');
  const rows = await db.query(
    `SELECT l.*, u.name AS user_name, u.phone AS user_phone, a.display_name AS operator_name
     FROM account_logs l LEFT JOIN users u ON u.id = l.user_id LEFT JOIN admins a ON a.id = l.operator_id
     ${where} ORDER BY l.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  const total = (await db.query(`SELECT COUNT(*) AS c FROM account_logs l ${where}`, params))[0].c;
  res.json(ok({
    total: Number(total), page, page_size: pageSize,
    list: rows.map((r) => ({ ...r, amount: money(r.amount), balance_after: money(r.balance_after) })),
  }));
}));

router.get('/orders', FD_KITCHEN_ADMIN, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const status = req.query.status ? Number(req.query.status) : null;
  const date = String(req.query.date || '').trim();
  const conds = [];
  const params = [];
  if (status) { conds.push('o.status = ?'); params.push(status); }
  if (date) { conds.push('DATE(o.created_at) = ?'); params.push(date); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = await db.query(
    `SELECT o.*, u.name AS user_name, u.phone AS user_phone
     FROM orders o LEFT JOIN users u ON u.id = o.user_id ${where} ORDER BY o.id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  );
  const total = (await db.query(`SELECT COUNT(*) AS c FROM orders o ${where}`, params))[0].c;
  res.json(ok({
    total: Number(total), page, page_size: pageSize,
    list: rows.map((o) => ({ ...o, total_amount: money(o.total_amount) })),
  }));
}));

router.get('/orders/:id', FD_KITCHEN_ADMIN, asyncHandler(async (req, res) => {
  res.json(ok(await getOrderDetail(Number(req.params.id))));
}));

router.put('/orders/:id/status', KITCHEN, asyncHandler(async (req, res) => {
  res.json(ok(await advanceStatus(Number(req.params.id), req.body.status, req.admin, req), '状态已更新'));
}));

router.get('/stats', FD, asyncHandler(async (req, res) => {
  const day = String(req.query.date || todayStr());
  const one = async (sql, params = []) => Number((await db.query(sql, params))[0]?.v || 0);
  const today_recharge = await one("SELECT COALESCE(SUM(amount), 0) AS v FROM account_logs WHERE type = 1 AND DATE(created_at) = ?", [day]);
  const today_consume = await one("SELECT COALESCE(SUM(amount), 0) AS v FROM account_logs WHERE type = 2 AND DATE(created_at) = ?", [day]);
  const pending_pickup = await one('SELECT COUNT(*) AS v FROM orders WHERE status = 3');
  const today_orders = await one('SELECT COUNT(*) AS v FROM orders WHERE DATE(created_at) = ?', [day]);
  res.json(ok({
    date: day,
    today_recharge: money(today_recharge),
    today_consume: money(today_consume),
    pending_pickup,
    today_orders,
  }));
}));

router.get('/reconcile', ADMIN, asyncHandler(async (req, res) => {
  res.json(ok(await reconcile(String(req.query.date || ''))));
}));

router.get('/users', FD, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const kw = String(req.query.keyword || '').trim();
  const status = req.query.status ? Number(req.query.status) : null;
  const conds = [];
  const params = [];
  if (kw) { conds.push('(name LIKE ? OR phone LIKE ? OR employee_no LIKE ? OR address LIKE ?)'); params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`, `%${kw}%`); }
  if (status) { conds.push('status = ?'); params.push(status); }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : '';
  const rows = await db.query(`SELECT id, name, phone, employee_no, address, balance, version, status, created_at, updated_at FROM users ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
  const total = (await db.query(`SELECT COUNT(*) AS c FROM users ${where}`, params))[0].c;
  res.json(ok({
    total: Number(total), page, page_size: pageSize,
    list: rows.map((u) => ({ ...u, balance: money(u.balance) })),
  }));
}));

router.post('/users', ADMIN, asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const employeeNo = String(req.body.employee_no || '').trim() || null;
  const address = String(req.body.address || '').trim() || null;
  if (address && address.length > 200) fail(C.PARAM, '地址/房号不能超过 200 字');
  if (!name || !/^1\d{10}$/.test(phone) || password.length < 6) {
    fail(C.PARAM, '请填写姓名、11 位手机号及至少 6 位密码');
  }
  const dup = await db.query('SELECT id FROM users WHERE phone = ?', [phone]);
  if (dup.length) fail(C.CONFLICT, '该手机号已存在');
  const r = await db.execute(
    'INSERT INTO users (name, phone, employee_no, address, password_hash, balance, version, status) VALUES (?, ?, ?, ?, ?, 0.00, 1, 1)',
    [name, phone, employeeNo, address, bcrypt.hashSync(password, 10)]
  );
  await audit('admin', req.admin.id, 'USER_CREATE', req, 'user', r.insertId, `新增用户 ${phone}`);
  res.json(ok({ id: r.insertId, name, phone, employee_no: employeeNo, address, balance: 0 }, '用户已创建'));
}));

router.put('/users/:id/status', ADMIN, asyncHandler(async (req, res) => {
  const status = Number(req.body.status);
  if (![0, 1].includes(status)) fail(C.PARAM, 'status 应为 0 或 1');
  const r = await db.execute('UPDATE users SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, Number(req.params.id)]);
  if (!r.affectedRows) fail(C.NOT_FOUND, '用户不存在');
  await audit('admin', req.admin.id, 'USER_STATUS', req, 'user', Number(req.params.id), `状态改为 ${status}`);
  res.json(ok(null, status === 1 ? '已启用' : '已停用'));
}));

/** 管理员/前台代改用户默认地址 */
router.put('/users/:id/address', FD, asyncHandler(async (req, res) => {
  const address = String(req.body.address || '').trim() || null;
  if (address && address.length > 200) fail(C.PARAM, '地址/房号不能超过 200 字');
  const r = await db.execute('UPDATE users SET address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [address, Number(req.params.id)]);
  if (!r.affectedRows) fail(C.NOT_FOUND, '用户不存在');
  await audit('admin', req.admin.id, 'USER_ADDRESS_UPDATE', req, 'user', Number(req.params.id), address || '清空地址');
  res.json(ok({ address }, '默认地址已更新'));
}));

router.put('/users/:id/password', ADMIN, asyncHandler(async (req, res) => {
  const password = String(req.body.password || '');
  if (password.length < 6) fail(C.PARAM, '新密码至少 6 位');
  const r = await db.execute('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [bcrypt.hashSync(password, 10), Number(req.params.id)]);
  if (!r.affectedRows) fail(C.NOT_FOUND, '用户不存在');
  await audit('admin', req.admin.id, 'USER_PASSWORD_RESET', req, 'user', Number(req.params.id));
  res.json(ok(null, '用户密码已重置'));
}));

/** 全场统一点餐码：扫码直接进入登录页，输入手机号 + 密码 */
router.get('/qrcode', FD, asyncHandler(async (_req, res) => {
  const dataUrl = await QRCode.toDataURL(config.qrUrl, {
    width: 300, margin: 2, errorCorrectionLevel: 'M',
    color: { dark: '#0F5132', light: '#FFFFFF' },
  });
  res.json(ok({ login_url: config.qrUrl, qrcode: dataUrl, download_url: '/qrcode.png' }));
}));

/** 上传菜品图片（multipart/form-data，字段名 image） */
router.post('/upload', ADMIN, uploadImage, asyncHandler(async (req, res) => {
  if (!req.file) fail(C.PARAM, '请选择要上传的图片');
  const url = '/uploads/' + req.file.filename;
  await audit('admin', req.admin.id, 'IMAGE_UPLOAD', req, null, null, url);
  res.json(ok({ url }, '图片上传成功'));
}));

router.get('/dishes', ADMIN, asyncHandler(async (req, res) => {
  const rows = await db.query('SELECT * FROM dishes ORDER BY sort_order, id');
  res.json(ok(rows.map((d) => ({ ...d, price: money(d.price) }))));
}));

router.post('/dishes', ADMIN, asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const price = Number(req.body.price);
  if (!name || !['热菜', '主食', '汤品', '饮品'].includes(category) || !Number.isFinite(price) || price <= 0) {
    fail(C.PARAM, '菜品名称、分类或价格不合法');
  }
  const image = normalizeImage(req.body.image);
  const r = await db.execute(
    'INSERT INTO dishes (name, category, price, image, sort_order, status) VALUES (?, ?, ?, ?, ?, 1)',
    [name, category, price.toFixed(2), image, Number(req.body.sort_order) || 0]
  );
  await audit('admin', req.admin.id, 'DISH_CREATE', req, 'dish', r.insertId, name);
  res.json(ok({ id: r.insertId }, '菜品已新增'));
}));

router.put('/dishes/:id', ADMIN, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const price = Number(req.body.price);
  if (!name || !['热菜', '主食', '汤品', '饮品'].includes(category) || !Number.isFinite(price) || price <= 0) {
    fail(C.PARAM, '菜品名称、分类或价格不合法');
  }
  const image = normalizeImage(req.body.image);
  const r = await db.execute(
    'UPDATE dishes SET name = ?, category = ?, price = ?, image = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
    [name, category, price.toFixed(2), image, Number(req.body.sort_order) || 0, id]
  );
  if (!r.affectedRows) fail(C.NOT_FOUND, '菜品不存在');
  await audit('admin', req.admin.id, 'DISH_UPDATE', req, 'dish', id, name);
  res.json(ok(null, '菜品已更新'));
}));

router.put('/dishes/:id/status', ADMIN, asyncHandler(async (req, res) => {
  const status = Number(req.body.status);
  if (![0, 1].includes(status)) fail(C.PARAM, 'status 应为 0 或 1');
  const r = await db.execute('UPDATE dishes SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [status, Number(req.params.id)]);
  if (!r.affectedRows) fail(C.NOT_FOUND, '菜品不存在');
  await audit('admin', req.admin.id, 'DISH_STATUS', req, 'dish', Number(req.params.id), `状态改为 ${status}`);
  res.json(ok(null, status === 1 ? '已上架' : '已下架'));
}));

router.get('/audit', ADMIN, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const rows = await db.query('SELECT * FROM audit_logs ORDER BY id DESC LIMIT ? OFFSET ?', [pageSize, offset]);
  const total = (await db.query('SELECT COUNT(*) AS c FROM audit_logs'))[0].c;
  res.json(ok({ total: Number(total), page, page_size: pageSize, list: rows }));
}));

module.exports = router;
