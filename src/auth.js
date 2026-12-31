const jwt = require('jsonwebtoken');
const config = require('../config');
const db = require('./db');
const { fail } = require('./utils');

const ROLE_ALL = ['front_desk', 'kitchen', 'admin'];

function signUserToken(user) {
  return jwt.sign(
    { sub: user.id, type: 'user', phone: user.phone, name: user.name },
    config.jwtSecret,
    { expiresIn: config.jwtTtl }
  );
}

function signAdminToken(admin) {
  return jwt.sign(
    { sub: admin.id, type: 'admin', role: admin.role, username: admin.username, name: admin.display_name },
    config.jwtSecret,
    { expiresIn: config.jwtTtl }
  );
}

function verifyToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch (_) {
    fail(config.codes.UNAUTH, '登录态无效或已过期，请重新登录');
  }
}

function bearer(req) {
  const h = req.get('Authorization') || '';
  if (!h.startsWith('Bearer ')) fail(config.codes.UNAUTH, '请先登录');
  return verifyToken(h.slice(7).trim());
}

async function authUser(req, _res, next) {
  try {
    const payload = bearer(req);
    if (payload.type !== 'user') fail(config.codes.UNAUTH, '请使用用户账号登录');
    const rows = await db.query('SELECT * FROM users WHERE id = ?', [payload.sub]);
    if (!rows.length) fail(config.codes.UNAUTH, '用户不存在');
    if (Number(rows[0].status) !== 1) fail(config.codes.FORBIDDEN, '账户已停用，请联系管理员');
    req.user = rows[0];
    next();
  } catch (err) { next(err); }
}

async function authAdmin(req, _res, next) {
  try {
    const payload = bearer(req);
    if (payload.type !== 'admin') fail(config.codes.UNAUTH, '请使用后台管理员账号登录');
    const rows = await db.query('SELECT * FROM admins WHERE id = ?', [payload.sub]);
    if (!rows.length || Number(rows[0].status) !== 1) fail(config.codes.UNAUTH, '后台账号不存在或已停用');
    req.admin = rows[0];
    next();
  } catch (err) { next(err); }
}

function requireRoles(...roles) {
  return (req, _res, next) => {
    if (!req.admin) return next(new Error('requireRoles must be used after authAdmin'));
    if (!roles.includes(req.admin.role)) return next(Object.assign(new Error('无权限执行该操作'), { code: config.codes.FORBIDDEN }));
    next();
  };
}

async function audit(actorType, actorId, action, req, targetType = null, targetId = null, detail = null) {
  try {
    await db.execute(
      'INSERT INTO audit_logs (actor_type, actor_id, action, target_type, target_id, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [actorType, actorId, action, targetType, targetId, detail, req.ip || req.socket?.remoteAddress || '']
    );
  } catch (err) {
    console.error('[audit] 写入失败:', err.message);
  }
}

module.exports = { ROLE_ALL, signUserToken, signAdminToken, authUser, authAdmin, requireRoles, audit };
