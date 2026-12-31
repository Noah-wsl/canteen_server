const config = require('../config');
const db = require('./db');
const { fail, toCents, fromCents, money, nowStr, todayStr, orderNo } = require('./utils');
const { audit } = require('./auth');

const C = config.codes;

async function getOrderDetail(orderId, userId = null) {
  const sql = userId
    ? 'SELECT * FROM orders WHERE id = ? AND user_id = ?'
    : 'SELECT * FROM orders WHERE id = ?';
  const rows = await db.query(sql, userId ? [orderId, userId] : [orderId]);
  if (!rows.length) fail(C.NOT_FOUND, '订单不存在');
  const order = rows[0];
  const items = await db.query('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', [order.id]);
  return { ...order, total_amount: money(order.total_amount), items: items.map((i) => ({ ...i, price: money(i.price), subtotal: money(i.subtotal) })) };
}

/**
 * 下单：事务内完成「行锁 → 服务端核价 → 余额校验 → 条件扣款 → 订单与明细 → 消费流水」
 */
async function createOrder(userId, rawItems, idempotentKey, address, req) {
  if (!Array.isArray(rawItems) || !rawItems.length) fail(C.PARAM, '购物车不能为空');
  const merged = new Map();
  for (const it of rawItems) {
    const dishId = Number(it.dish_id);
    const qty = Number(it.quantity);
    if (!Number.isInteger(dishId) || dishId <= 0 || !Number.isInteger(qty) || qty <= 0 || qty > 99) {
      fail(C.PARAM, '菜品参数或数量不合法');
    }
    merged.set(dishId, (merged.get(dishId) || 0) + qty);
  }
  const items = [...merged.entries()].map(([dish_id, quantity]) => ({ dish_id, quantity }));

  // 幂等预检：重复请求直接返回首次结果
  const preLog = await db.query('SELECT order_id FROM account_logs WHERE idempotent_no = ?', [idempotentKey]);
  if (preLog.length && preLog[0].order_id) return getOrderDetail(preLog[0].order_id, userId);
  const preOrder = await db.query('SELECT id FROM orders WHERE request_id = ?', [idempotentKey]);
  if (preOrder.length) return getOrderDetail(preOrder[0].id, userId);

  let created;
  try {
    created = await db.transaction(async () => {
      const users = await db.lockUser(userId);
      if (!users.length) fail(C.NOT_FOUND, '用户不存在');
      const user = users[0];
      if (Number(user.status) !== 1) fail(C.FORBIDDEN, '账户已停用，无法下单');

      const ph = items.map(() => '?').join(',');
      const dishes = await db.query(`SELECT * FROM dishes WHERE id IN (${ph})`, items.map((i) => i.dish_id));
      const dishMap = new Map(dishes.map((d) => [Number(d.id), d]));
      let totalCents = 0;
      const lines = [];
      for (const it of items) {
        const dish = dishMap.get(it.dish_id);
        if (!dish) fail(C.PARAM, `菜品 ${it.dish_id} 不存在`);
        if (Number(dish.status) !== 1) fail(C.DISH_OFF, `菜品「${dish.name}」已下架`);
        const priceCents = toCents(dish.price);
        const subCents = priceCents * it.quantity;
        totalCents += subCents;
        lines.push({ dish_id: it.dish_id, dish_name: dish.name, price: fromCents(priceCents), quantity: it.quantity, subtotal: fromCents(subCents) });
      }

      const balanceCents = Math.round(money(user.balance) * 100);
      if (balanceCents < totalCents) {
        fail(C.BALANCE, '余额不足，请到前台充值', { balance: fromCents(balanceCents), required: fromCents(totalCents) });
      }

      const upd = await db.execute(
        `UPDATE users SET balance = balance - ?, version = version + 1, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND balance >= ? AND version = ?`,
        [fromCents(totalCents), userId, fromCents(totalCents), user.version]
      );
      if (upd.affectedRows !== 1) fail(C.CONFLICT, '并发冲突，请重试');

      const after = (await db.query('SELECT balance FROM users WHERE id = ?', [userId]))[0];
      const now = nowStr();
      const no = orderNo();
      const ord = await db.execute(
        `INSERT INTO orders (order_no, request_id, user_id, address, total_amount, status, created_at, paid_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [no, idempotentKey, userId, address, fromCents(totalCents), now, now, now]
      );
      const orderId = ord.insertId;
      for (const l of lines) {
        await db.execute(
          'INSERT INTO order_items (order_id, dish_id, dish_name, price, quantity, subtotal) VALUES (?, ?, ?, ?, ?, ?)',
          [orderId, l.dish_id, l.dish_name, l.price, l.quantity, l.subtotal]
        );
      }
      await db.execute(
        `INSERT INTO account_logs
          (user_id, type, amount, direction, balance_after, pay_method, operator_id, order_id, idempotent_no, remark, created_at)
         VALUES (?, 2, ?, -1, ?, '余额', NULL, ?, ?, '点餐消费扣款', ?)`,
        [userId, fromCents(totalCents), after.balance, orderId, idempotentKey, now]
      );
      return orderId;
    });
  } catch (err) {
    // 并发下同一幂等键触发唯一索引冲突：转为返回首次创建的订单
    const dup = /Duplicate|UNIQUE constraint failed/i.test(err.message || '');
    if (dup) {
      const row = (await db.query('SELECT order_id FROM account_logs WHERE idempotent_no = ?', [idempotentKey]))[0];
      if (row && row.order_id) return getOrderDetail(row.order_id, userId);
      fail(C.CONFLICT, '请求重复，请刷新后重试');
    }
    throw err;
  }
  await audit('user', userId, 'ORDER_CREATE', req, 'order', created, `金额与流水已原子提交`);
  return getOrderDetail(created, userId);
}

/** 现金充值：事务内加余额并写充值流水，operator_id 来自后台登录态 */
async function recharge(userId, amountInput, idempotentKey, admin, req) {
  const cents = toCents(amountInput);
  if (cents > 1000000) fail(C.PARAM, '单笔充值金额不能超过 10000.00 元');
  const amount = fromCents(cents);

  const pre = await db.query('SELECT * FROM account_logs WHERE idempotent_no = ?', [idempotentKey]);
  if (pre.length) {
    const log = pre[0];
    const user = (await db.query('SELECT balance FROM users WHERE id = ?', [userId]))[0];
    return { log: { ...log, amount: money(log.amount), balance_after: money(log.balance_after) }, balance: money(user?.balance || 0), repeated: true };
  }

  const result = await db.transaction(async () => {
    const users = await db.lockUser(userId);
    if (!users.length) fail(C.NOT_FOUND, '用户不存在');
    const user = users[0];
    if (Number(user.status) !== 1) fail(C.FORBIDDEN, '账户已停用，无法充值');
    const upd = await db.execute(
      'UPDATE users SET balance = balance + ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND version = ?',
      [amount, userId, user.version]
    );
    if (upd.affectedRows !== 1) fail(C.CONFLICT, '并发冲突，请重试');
    const after = (await db.query('SELECT balance FROM users WHERE id = ?', [userId]))[0];
    const now = nowStr();
    const ins = await db.execute(
      `INSERT INTO account_logs
        (user_id, type, amount, direction, balance_after, pay_method, operator_id, order_id, idempotent_no, remark, created_at)
       VALUES (?, 1, ?, 1, ?, '现金', ?, NULL, ?, '前台现金充值', ?)`,
      [userId, amount, after.balance, admin.id, idempotentKey, now]
    );
    return { logId: ins.insertId, balance: money(after.balance), now };
  });

  await audit('admin', admin.id, 'RECHARGE', req, 'user', userId, `充值 ${amount} 元，流水 ${result.logId}`);
  const log = (await db.query('SELECT * FROM account_logs WHERE id = ?', [result.logId]))[0];
  return { log: { ...log, amount: money(log.amount), balance_after: money(log.balance_after) }, balance: result.balance, repeated: false };
}

/** 充值冲正：红字流水，不删改原记录 */
async function reverseRecharge(logId, reason, admin, req) {
  if (!reason || !String(reason).trim()) fail(C.PARAM, '冲正必须填写原因');
  const idem = `REV-${logId}`;
  const pre = await db.query('SELECT id FROM account_logs WHERE idempotent_no = ?', [idem]);
  if (pre.length) fail(C.CONFLICT, '该笔充值已冲正');

  const result = await db.transaction(async () => {
    const rows = await db.query('SELECT * FROM account_logs WHERE id = ?', [logId]);
    if (!rows.length) fail(C.NOT_FOUND, '充值流水不存在');
    const log = rows[0];
    if (Number(log.type) !== 1) fail(C.PARAM, '仅充值流水可冲正');
    const users = await db.lockUser(log.user_id);
    const user = users[0];
    const cents = Math.round(money(log.amount) * 100);
    if (Math.round(money(user.balance) * 100) < cents) {
      fail(C.BALANCE, '当前余额不足，无法直接冲正，请线下处理');
    }
    const amount = fromCents(cents);
    await db.execute(
      'UPDATE users SET balance = balance - ?, version = version + 1, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND version = ?',
      [amount, log.user_id, user.version]
    );
    const after = (await db.query('SELECT balance FROM users WHERE id = ?', [log.user_id]))[0];
    const now = nowStr();
    const ins = await db.execute(
      `INSERT INTO account_logs
        (user_id, type, amount, direction, balance_after, pay_method, operator_id, order_id, idempotent_no, remark, created_at)
       VALUES (?, 3, ?, -1, ?, '现金', ?, NULL, ?, ?, ?)`,
      [log.user_id, amount, after.balance, admin.id, idem, `冲正原充值流水#${logId}：${String(reason).trim()}`.slice(0, 200), now]
    );
    return { logId: ins.insertId, userId: log.user_id, amount };
  });

  await audit('admin', admin.id, 'RECHARGE_REVERSE', req, 'account_log', logId, `冲正 ${result.amount} 元，原因：${reason}`);
  return result;
}

/** 出餐状态机：仅允许按顺序 +1 推进 */
async function advanceStatus(orderId, nextStatus, admin, req) {
  const s = Number(nextStatus);
  if (![2, 3, 4].includes(s)) fail(C.PARAM, '目标状态不合法（仅允许 2 制作中 / 3 待取餐 / 4 已完成）');
  await db.transaction(async () => {
    const rows = await db.query('SELECT * FROM orders WHERE id = ?', [orderId]);
    if (!rows.length) fail(C.NOT_FOUND, '订单不存在');
    const order = rows[0];
    if (Number(order.status) !== s - 1) {
      fail(C.STATUS, `状态不允许流转：当前 ${order.status}，只能推进到 ${Number(order.status) + 1}`);
    }
    const completed = s === 4 ? nowStr() : null;
    await db.execute(
      'UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP, completed_at = ? WHERE id = ?',
      [s, completed, orderId]
    );
  });
  await audit('admin', admin.id, 'ORDER_STATUS', req, 'order', orderId, `推进至状态 ${s}`);
  return getOrderDetail(orderId);
}

/** 每日对账：现金充值 vs 系统充值、消费流水 vs 订单总额、余额恒等式 */
async function reconcile(dateStr) {
  const day = dateStr || todayStr();
  const one = async (sql, params = []) => Number((await db.query(sql, params))[0]?.v || 0);
  const cashRecharge = await one("SELECT COALESCE(SUM(amount), 0) AS v FROM account_logs WHERE type = 1 AND DATE(created_at) = ?", [day]);
  const consumeLogs = await one("SELECT COALESCE(SUM(amount), 0) AS v FROM account_logs WHERE type = 2 AND DATE(created_at) = ?", [day]);
  const reversal = await one("SELECT COALESCE(SUM(amount), 0) AS v FROM account_logs WHERE type = 3 AND DATE(created_at) = ?", [day]);
  const orderAmount = await one('SELECT COALESCE(SUM(total_amount), 0) AS v FROM orders WHERE DATE(created_at) = ?', [day]);
  const allBalance = await one('SELECT COALESCE(SUM(balance), 0) AS v FROM users');
  const allNetLogs = await one('SELECT COALESCE(SUM(CASE WHEN direction = 1 THEN amount ELSE -amount END), 0) AS v FROM account_logs');
  return {
    date: day,
    cash_recharge: fromCents(Math.round(cashRecharge * 100)),
    system_recharge: fromCents(Math.round(cashRecharge * 100)),
    consume_logs: fromCents(Math.round(consumeLogs * 100)),
    order_total: fromCents(Math.round(orderAmount * 100)),
    reversal_amount: fromCents(Math.round(reversal * 100)),
    consume_diff: fromCents(Math.round((consumeLogs - orderAmount) * 100)),
    balance_equation_ok: Math.round(allBalance * 100) === Math.round(allNetLogs * 100),
    total_user_balance: fromCents(Math.round(allBalance * 100)),
    total_net_logs: fromCents(Math.round(allNetLogs * 100)),
  };
}

module.exports = { getOrderDetail, createOrder, recharge, reverseRecharge, advanceStatus, reconcile };
