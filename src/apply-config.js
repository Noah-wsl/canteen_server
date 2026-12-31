const bcrypt = require('bcryptjs');
const config = require('../config');
const db = require('./db');

const ROLES = new Set(['admin', 'front_desk', 'kitchen']);

async function main() {
  await db.init();

  const tables = config.dbDriver === 'mysql'
    ? (await db.query('SHOW TABLES')).map((r) => Object.values(r)[0])
    : (await db.query("SELECT name FROM sqlite_master WHERE type = 'table'")).map((r) => r.name);
  if (!tables.includes('users') || !tables.includes('admins')) {
    throw new Error('数据库表尚未初始化，请先执行 npm run init-db');
  }

  for (const a of config.adminAccounts) {
    if (!ROLES.has(a.role)) {
      throw new Error(`ADMIN_ACCOUNTS 中角色无效：${a.username} → ${a.role}（应为 admin / front_desk / kitchen）`);
    }
    const rows = await db.query('SELECT id, password_hash FROM admins WHERE username = ?', [a.username]);
    const hash = rows.length && bcrypt.compareSync(a.password, rows[0].password_hash)
      ? rows[0].password_hash
      : bcrypt.hashSync(a.password, 10);
    if (rows.length) {
      await db.execute(
        'UPDATE admins SET password_hash = ?, display_name = ?, role = ?, status = 1 WHERE id = ?',
        [hash, a.display_name, a.role, rows[0].id]
      );
      console.log(`[apply-config] 后台账号已同步：${a.username}（${a.role}）`);
    } else {
      await db.execute(
        'INSERT INTO admins (username, password_hash, display_name, role, status) VALUES (?, ?, ?, ?, 1)',
        [a.username, hash, a.display_name, a.role]
      );
      console.log(`[apply-config] 后台账号已新增：${a.username}（${a.role}）`);
    }
  }

  const tu = config.testUser;
  if (!tu.phone) throw new Error('TEST_USER_PHONE 不能为空');
  const balance = Number(tu.balance);
  if (!Number.isFinite(balance) || balance < 0) throw new Error('TEST_USER_BALANCE 必须是非负数字');

  const existing = await db.query('SELECT id, password_hash FROM users WHERE phone = ?', [tu.phone]);
  if (existing.length) {
    const hash = bcrypt.compareSync(tu.password, existing[0].password_hash)
      ? existing[0].password_hash
      : bcrypt.hashSync(tu.password, 10);
    await db.execute(
      'UPDATE users SET name = ?, password_hash = ?, address = ?, status = 1 WHERE id = ?',
      [tu.name, hash, tu.address || null, existing[0].id]
    );
    console.log(`[apply-config] 测试账号已同步：${tu.phone}（余额保持不变）`);
  } else {
    const admin = (await db.query('SELECT id FROM admins ORDER BY id LIMIT 1'))[0];
    const hash = bcrypt.hashSync(tu.password, 10);
    await db.transaction(async () => {
      const r = await db.execute(
        'INSERT INTO users (name, phone, password_hash, balance, address, version, status) VALUES (?, ?, ?, ?, ?, 1, 1)',
        [tu.name, tu.phone, hash, balance, tu.address || null]
      );
      if (balance > 0) {
        await db.execute(
          `INSERT INTO account_logs
            (user_id, type, amount, direction, balance_after, pay_method, operator_id, order_id, idempotent_no, remark)
           VALUES (?, 1, ?, 1, ?, '现金', ?, NULL, ?, '测试账号初始充值')`,
          [r.insertId, balance, balance, admin ? admin.id : null, `INIT-RECHARGE-${tu.phone}`]
        );
      }
    });
    console.log(`[apply-config] 测试账号已新增：${tu.phone}（初始余额 ${balance.toFixed(2)}）`);
  }

  await db.close();
  console.log('[apply-config] 完成');
}

main().catch(async (err) => {
  console.error('[apply-config] 失败:', err.message);
  try { await db.close(); } catch {}
  process.exitCode = 1;
});
