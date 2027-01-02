const fs = require('node:fs');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');
const config = require('../config');

const als = new AsyncLocalStorage();
let mysqlPool = null;
let sqlite = null;

async function init() {
  if (config.dbDriver === 'mysql') {
    const mysql = require('mysql2/promise');
    // 首次连接时若库不存在则自动创建
    const boot = await mysql.createConnection({
      host: config.mysql.host,
      port: config.mysql.port,
      user: config.mysql.user,
      password: config.mysql.password,
      charset: 'utf8mb4',
    });
    await boot.query(`CREATE DATABASE IF NOT EXISTS \`${config.mysql.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await boot.end();
    mysqlPool = mysql.createPool(config.mysql);
    const [rows] = await mysqlPool.query('SELECT 1 AS ok');
    if (!rows.length) throw new Error('MySQL 连接失败');
    console.log(`[db] MySQL 已连接：${config.mysql.host}:${config.mysql.port}/${config.mysql.database}`);
  } else if (config.dbDriver === 'sqlite') {
    fs.mkdirSync(path.dirname(config.sqliteFile), { recursive: true });
    sqlite = openSqlite(config.sqliteFile);
    sqlite.exec('PRAGMA foreign_keys = ON;');
    sqlite.exec('PRAGMA journal_mode = WAL;');
    console.log(`[db] SQLite 演示模式：${config.sqliteFile}`);
  } else {
    throw new Error(`未知 DB_DRIVER=${config.dbDriver}，应为 mysql 或 sqlite`);
  }
}

function activeConn() {
  return als.getStore();
}

async function query(sql, params = []) {
  const conn = activeConn();
  if (config.dbDriver === 'mysql') {
    const db = conn || mysqlPool;
    const [rows] = await db.query(sql, params);
    return rows;
  }
  if (conn) return conn.prepare(sql).all(...params);
  return sqlite.prepare(sql).all(...params);
}

async function execute(sql, params = []) {
  const conn = activeConn();
  if (config.dbDriver === 'mysql') {
    const db = conn || mysqlPool;
    const [result] = await db.execute(sql, params);
    return { affectedRows: result.affectedRows, insertId: result.insertId };
  }
  const db = conn || sqlite;
  const info = db.prepare(sql).run(...params);
  return { affectedRows: Number(info.changes), insertId: Number(info.lastInsertRowid) };
}

/**
 * 事务执行；事务内所有 query/execute 自动复用同一连接。
 * SQLite 使用 BEGIN IMMEDIATE 保证写串行；MySQL 使用原生事务 + 行锁。
 */
async function transaction(fn) {
  if (config.dbDriver === 'mysql') {
    const conn = await mysqlPool.getConnection();
    await conn.beginTransaction();
    try {
      const result = await als.run(conn, () => fn());
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }
  const conn = sqlite;
  conn.exec('BEGIN IMMEDIATE');
  try {
    const result = await als.run(conn, () => fn());
    conn.exec('COMMIT');
    return result;
  } catch (err) {
    conn.exec('ROLLBACK');
    throw err;
  }
}

/** 事务内锁定用户账户行（MySQL 行锁；SQLite 已由 BEGIN IMMEDIATE 串行化） */
async function lockUser(userId) {
  if (config.dbDriver === 'mysql') {
    return query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId]);
  }
  return query('SELECT * FROM users WHERE id = ?', [userId]);
}

async function execScript(sqlText) {
  if (config.dbDriver === 'mysql') {
    // 逐句执行，兼容 CREATE TABLE / INSERT
    const statements = sqlText.split(/;\s*(?:\r?\n|$)/).map((s) => s.trim()).filter(Boolean);
    const conn = await mysqlPool.getConnection();
    try {
      for (const s of statements) await conn.query(s);
    } finally {
      conn.release();
    }
  } else {
    sqlite.exec(sqlText);
  }
}

async function rawQuery(sql, params = []) {
  if (config.dbDriver === 'mysql') {
    const conn = await mysqlPool.getConnection();
    try {
      const [rows] = await conn.query(sql, params);
      return rows;
    } finally {
      conn.release();
    }
  }
  return sqlite.prepare(sql).all(...params);
}

async function close() {
  if (mysqlPool) await mysqlPool.end();
  if (sqlite) sqlite.close();
}

/**
 * Node >= 22.5 使用内置 node:sqlite；Node 16.2 等旧版回退到 better-sqlite3。
 * 两者均提供同步的 exec / prepare(sql).all(...params) / run(...params) / close 接口。
 */
function openSqlite(file) {
  let Database;
  try {
    ({ DatabaseSync: Database } = require('node:sqlite'));
  } catch (err) {
    if (!['MODULE_NOT_FOUND', 'ERR_UNKNOWN_BUILTIN_MODULE'].includes(err.code)) throw err;
    try {
      Database = require('better-sqlite3');
    } catch (_) {
      throw new Error('SQLite 演示模式在 Node < 22.5 下需要 better-sqlite3，请先执行 npm install，或改用 DB_DRIVER=mysql');
    }
  }
  return new Database(file);
}

module.exports = { init, query, execute, transaction, lockUser, execScript, rawQuery, close };
