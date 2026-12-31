const express = require('express');
const bcrypt = require('bcryptjs');
const config = require('../../config');
const db = require('../db');
const { ok, fail, asyncHandler, money, idempotentFromReq, pageOf } = require('../utils');
const { signUserToken, authUser, audit } = require('../auth');
const { createOrder, getOrderDetail } = require('../services');

const router = express.Router();
const C = config.codes;

function normalizeAddress(raw, allowEmpty = false) {
  const val = String(raw ?? '').trim();
  if (!val) {
    if (allowEmpty) return null;
    fail(C.PARAM, '请填写地址/房号');
  }
  if (val.length > 200) fail(C.PARAM, '地址/房号不能超过 200 字');
  return val;
}

/** 前端功能开关 */
router.get('/config', asyncHandler(async (_req, res) => {
  res.json(ok({ allow_register: config.allowRegister }));
}));

/** 用户自助注册：姓名 + 手机号 + 密码，余额 0，注册后直接登录 */
router.post('/auth/register', asyncHandler(async (req, res) => {
  if (!config.allowRegister) fail(C.FORBIDDEN, '当前未开放自助注册，请联系管理员');
  const name = String(req.body.name || '').trim();
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  const address = normalizeAddress(req.body.address, true);
  if (!name || name.length > 50 || !/^1\d{10}$/.test(phone) || password.length < 6 || password.length > 64) {
    fail(C.PARAM, '请填写姓名、11 位手机号及至少 6 位密码');
  }
  const dup = await db.query('SELECT id FROM users WHERE phone = ?', [phone]);
  if (dup.length) fail(C.CONFLICT, '该手机号已注册，请直接登录');

  let userId;
  try {
    const r = await db.execute(
      'INSERT INTO users (name, phone, address, password_hash, balance, version, status) VALUES (?, ?, ?, ?, 0.00, 1, 1)',
      [name, phone, address, bcrypt.hashSync(password, 10)]
    );
    userId = r.insertId;
  } catch (err) {
    if (/Duplicate|UNIQUE constraint failed/i.test(err.message || '')) fail(C.CONFLICT, '该手机号已注册，请直接登录');
    throw err;
  }
  await audit('user', userId, 'USER_REGISTER', req);
  const user = { id: userId, name, phone, employee_no: null, address, balance: 0 };
  res.json(ok({ token: signUserToken(user), user }, '注册成功，请到前台充值后点餐'));
}));

/** 用户密码登录：统一点餐码扫码进入登录页，输入手机号 + 密码 */
router.post('/auth/login', asyncHandler(async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');
  if (!phone || !password) fail(C.PARAM, '请输入手机号和密码');

  const rows = await db.query('SELECT * FROM users WHERE phone = ?', [phone]);
  const user = rows[0];
  if (!user || !bcrypt.compareSync(password, user.password_hash)) fail(C.UNAUTH, '账号或密码错误');
  if (Number(user.status) !== 1) fail(C.FORBIDDEN, '账户已停用，请联系管理员');

  await db.execute('UPDATE users SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [user.id]);
  await audit('user', user.id, 'USER_LOGIN', req);
  res.json(ok({ token: signUserToken(user), user: { id: user.id, name: user.name, phone: user.phone, employee_no: user.employee_no, address: user.address || null, balance: money(user.balance) } }, '登录成功'));
}));

router.get('/user/info', authUser, asyncHandler(async (req, res) => {
  const u = req.user;
  res.json(ok({ id: u.id, name: u.name, phone: u.phone, employee_no: u.employee_no, address: u.address || null, balance: money(u.balance), status: u.status }));
}));

/** 修改用户默认地址/房号 */
router.put('/user/address', authUser, asyncHandler(async (req, res) => {
  const address = normalizeAddress(req.body.address, true);
  await db.execute('UPDATE users SET address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [address, req.user.id]);
  await audit('user', req.user.id, 'USER_ADDRESS_UPDATE', req, 'user', req.user.id, address || '清空地址');
  res.json(ok({ address }, '默认地址已保存'));
}));

router.get('/dishes', asyncHandler(async (req, res) => {
  const category = String(req.query.category || '').trim();
  const sql = category
    ? 'SELECT * FROM dishes WHERE status = 1 AND category = ? ORDER BY sort_order, id'
    : 'SELECT * FROM dishes WHERE status = 1 ORDER BY sort_order, id';
  const rows = await db.query(sql, category ? [category] : []);
  res.json(ok(rows.map((d) => ({ ...d, price: money(d.price) }))));
}));

router.post('/orders', authUser, asyncHandler(async (req, res) => {
  const key = idempotentFromReq(req);
  // 当次下单地址优先，未填则使用用户默认地址；两者都无则要求填写
  const address = normalizeAddress(req.body.address || req.user.address, false);
  const order = await createOrder(req.user.id, req.body.items, key, address, req);
  res.json(ok(order, '下单成功'));
}));

router.get('/orders', authUser, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const status = req.query.status ? Number(req.query.status) : null;
  const where = status ? 'WHERE user_id = ? AND status = ?' : 'WHERE user_id = ?';
  const params = status ? [req.user.id, status] : [req.user.id];
  const rows = await db.query(`SELECT * FROM orders ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
  const total = (await db.query(`SELECT COUNT(*) AS c FROM orders ${where}`, params))[0].c;
  res.json(ok({ total: Number(total), page, page_size: pageSize, list: rows.map((o) => ({ ...o, total_amount: money(o.total_amount) })) }));
}));

router.get('/orders/:id', authUser, asyncHandler(async (req, res) => {
  res.json(ok(await getOrderDetail(Number(req.params.id), req.user.id)));
}));

router.get('/logs', authUser, asyncHandler(async (req, res) => {
  const { page, pageSize, offset } = pageOf(req);
  const type = req.query.type ? Number(req.query.type) : null;
  const where = type ? 'WHERE user_id = ? AND type = ?' : 'WHERE user_id = ?';
  const params = type ? [req.user.id, type] : [req.user.id];
  const rows = await db.query(`SELECT * FROM account_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, pageSize, offset]);
  const total = (await db.query(`SELECT COUNT(*) AS c FROM account_logs ${where}`, params))[0].c;
  res.json(ok({
    total: Number(total), page, page_size: pageSize,
    list: rows.map((l) => ({ ...l, amount: money(l.amount), balance_after: money(l.balance_after) })),
  }));
}));

module.exports = router;
