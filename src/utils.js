const config = require('../config');

class BizError extends Error {
  constructor(code, message, data = null) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

function ok(data = null, message = 'ok') {
  return { code: config.codes.OK, message, data };
}

function fail(code, message, data = null) {
  throw new BizError(code, message, data);
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

/** 金额统一按「分」做整数运算，避免浮点误差 */
function toCents(amount) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) fail(config.codes.PARAM, '金额格式不正确');
  const cents = Math.round(n * 100);
  if (cents <= 0) fail(config.codes.PARAM, '金额必须大于 0');
  return cents;
}

function fromCents(cents) {
  return (cents / 100).toFixed(2);
}

function money(amount) {
  return Number(Number(amount || 0).toFixed(2));
}

function nowStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function todayStr() {
  return nowStr().slice(0, 10);
}

function orderNo() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const ts = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  return `OD${ts}${Math.floor(Math.random() * 9000 + 1000)}`;
}

function idempotentFromReq(req) {
  const key = req.get('Idempotency-Key');
  if (!key || key.length > 64) fail(config.codes.PARAM, '缺少或无效的 Idempotency-Key');
  return key;
}

function pageOf(req) {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(req.query.page_size, 10) || 20));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

module.exports = { BizError, ok, fail, asyncHandler, toCents, fromCents, money, nowStr, todayStr, orderNo, idempotentFromReq, pageOf };
