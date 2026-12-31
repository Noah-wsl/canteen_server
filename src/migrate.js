/** 幂等在线迁移：为已有库补加地址字段，不删除任何数据 */
const config = require('../config');
const db = require('./db');

async function hasColumn(table, column) {
  if (config.dbDriver === 'mysql') {
    const r = await db.query(
      'SELECT COUNT(*) AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
      [config.mysql.database, table, column]
    );
    return Number(r[0].c) > 0;
  }
  const r = await db.query(`PRAGMA table_info(${table})`);
  return r.some((c) => c.name === column);
}

async function main() {
  await db.init();
  const isMy = config.dbDriver === 'mysql';

  if (!(await hasColumn('users', 'address'))) {
    await db.rawQuery(isMy
      ? "ALTER TABLE users ADD COLUMN address VARCHAR(200) NULL COMMENT '默认地址/房号' AFTER employee_no"
      : 'ALTER TABLE users ADD COLUMN address TEXT');
    console.log('[migrate] users.address 已添加');
  }
  if (!(await hasColumn('orders', 'address'))) {
    await db.rawQuery(isMy
      ? "ALTER TABLE orders ADD COLUMN address VARCHAR(200) NOT NULL DEFAULT '' COMMENT '下单时地址/房号快照' AFTER user_id"
      : "ALTER TABLE orders ADD COLUMN address TEXT NOT NULL DEFAULT ''");
    console.log('[migrate] orders.address 已添加');
  }
  console.log('[migrate] 迁移完成，数据未改动');
  await db.close();
}

main().catch((err) => { console.error('[migrate] 失败:', err); process.exitCode = 1; });
