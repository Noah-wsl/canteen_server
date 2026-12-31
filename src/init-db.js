const fs = require('node:fs');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const config = require('../config');
const db = require('./db');

const SCHEMA_FILE = path.join(__dirname, `schema.${config.dbDriver}.sql`);

const DISHES = [
  { name: '红烧肉', category: '热菜', price: '18.00', sort_order: 1 },
  { name: '宫保鸡丁', category: '热菜', price: '15.00', sort_order: 2 },
  { name: '清炒时蔬', category: '热菜', price: '8.00', sort_order: 3 },
  { name: '米饭', category: '主食', price: '2.00', sort_order: 4 },
  { name: '牛肉面', category: '主食', price: '16.00', sort_order: 5 },
  { name: '肉包子', category: '主食', price: '3.00', sort_order: 6 },
  { name: '紫菜蛋花汤', category: '汤品', price: '4.00', sort_order: 7 },
  { name: '冬瓜排骨汤', category: '汤品', price: '9.00', sort_order: 8 },
  { name: '豆浆', category: '饮品', price: '3.00', sort_order: 9 },
  { name: '酸梅汤', category: '饮品', price: '5.00', sort_order: 10 },
];

async function main() {
  const force = process.argv.includes('--force');
  await db.init();

  if (force) {
    const tables = ['audit_logs', 'account_logs', 'order_items', 'orders', 'dishes', 'admins', 'users'];
    for (const t of tables) {
      if (config.dbDriver === 'mysql') await db.rawQuery(`DROP TABLE IF EXISTS \`${t}\``);
      else await db.rawQuery(`DROP TABLE IF EXISTS ${t}`);
    }
    console.log('[init] 已清空原有数据表');
  }

  await db.execScript(fs.readFileSync(SCHEMA_FILE, 'utf8'));
  console.log('[init] 建表完成');

  const adminCount = (await db.query('SELECT COUNT(*) AS c FROM admins'))[0].c;
  if (Number(adminCount) === 0) {
    for (const a of config.adminAccounts) {
      await db.execute(
        'INSERT INTO admins (username, password_hash, display_name, role, status) VALUES (?, ?, ?, ?, 1)',
        [a.username, bcrypt.hashSync(a.password, 10), a.display_name, a.role]
      );
    }
    console.log('[init] 已写入 .env 中的后台管理账户');
  }

  const admin = (await db.query('SELECT id FROM admins ORDER BY id LIMIT 1'))[0];
  const userCount = (await db.query('SELECT COUNT(*) AS c FROM users'))[0].c;
  if (Number(userCount) === 0) {
    const tu = config.testUser;
    const balance = Number(tu.balance) || 0;
    const r = await db.execute(
      'INSERT INTO users (name, phone, password_hash, balance, address, version, status) VALUES (?, ?, ?, ?, ?, 1, 1)',
      [tu.name, tu.phone, bcrypt.hashSync(tu.password, 10), balance, tu.address || null]
    );
    // 初始充值流水，保证「期初 + 充值 - 消费 = 期末」余额恒等式成立
    if (balance > 0) {
      await db.execute(
        `INSERT INTO account_logs
          (user_id, type, amount, direction, balance_after, pay_method, operator_id, order_id, idempotent_no, remark)
         VALUES (?, 1, ?, 1, ?, '现金', ?, NULL, ?, '测试账号初始充值')`,
        [r.insertId, balance, balance, admin ? admin.id : null, `INIT-RECHARGE-${tu.phone}`]
      );
    }
    console.log(`[init] 已写入 .env 中的测试用户：${tu.phone}`);
  }

  const dishCount = (await db.query('SELECT COUNT(*) AS c FROM dishes'))[0].c;
  if (Number(dishCount) === 0) {
    for (const d of DISHES) {
      await db.execute(
        'INSERT INTO dishes (name, category, price, image, sort_order, status) VALUES (?, ?, ?, NULL, ?, 1)',
        [d.name, d.category, d.price, d.sort_order]
      );
    }
    console.log('[init] 已写入演示菜品');
  }

  console.log('\n========== 登录凭据（来源：.env） ==========');
  for (const a of config.adminAccounts) console.log(`后台 [${a.role.padEnd(10)}] 账号: ${a.username.padEnd(10)} 密码: ${a.password}`);
  console.log(`用户端                     账号: ${config.testUser.phone.padEnd(10)} 密码: ${config.testUser.password}`);
  console.log('==========================================\n');
  await db.close();
}

main().catch((err) => {
  console.error('[init] 失败:', err);
  process.exitCode = 1;
});
