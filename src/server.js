const path = require('node:path');
const express = require('express');
const QRCode = require('qrcode');
const config = require('../config');
const db = require('./db');
const { BizError } = require('./utils');
const userRoutes = require('./routes/user');
const adminRoutes = require('./routes/admin');

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', async (_req, res) => {
  try {
    await db.query('SELECT 1 AS ok');
    res.json({ code: 0, message: 'ok', data: { driver: config.dbDriver, time: new Date().toISOString() } });
  } catch (err) {
    res.status(503).json({ code: config.codes.INTERNAL, message: '数据库不可用：' + err.message, data: null });
  }
});

app.get('/qrcode.png', async (req, res, next) => {
  try {
    const buf = await QRCode.toBuffer(config.qrUrl, {
      width: 600, margin: 2, errorCorrectionLevel: 'M',
      color: { dark: '#0F5132', light: '#FFFFFF' },
    });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    if (req.query.download === '1') res.set('Content-Disposition', 'attachment; filename="canteen-qrcode.png"');
    res.send(buf);
  } catch (err) { next(err); }
});

app.use('/api', userRoutes);
app.use('/admin', adminRoutes);

app.use(express.static(path.join(__dirname, '..', 'public')));
app.get('/', (_req, res) => res.redirect('/h5.html'));

// 404（API）
app.use('/api', (_req, res) => res.status(404).json({ code: config.codes.NOT_FOUND, message: '接口不存在', data: null }));
app.use('/admin', (_req, res) => res.status(404).json({ code: config.codes.NOT_FOUND, message: '接口不存在', data: null }));

app.use((err, _req, res, _next) => {
  if (err instanceof BizError || typeof err.code === 'number') {
    return res.json({ code: err.code, message: err.message, data: err.data || null });
  }
  if (/Duplicate|UNIQUE constraint failed/i.test(err.message || '')) {
    return res.json({ code: config.codes.CONFLICT, message: '数据重复或并发冲突，请刷新后重试', data: null });
  }
  console.error('[error]', err);
  return res.status(500).json({ code: config.codes.INTERNAL, message: '服务器内部错误', data: null });
});

async function start() {
  await db.init();
  app.listen(config.port, () => {
    console.log(`\n食堂电子饭卡系统已启动: ${config.appBaseUrl}`);
    console.log(`  H5 点餐页:   ${config.appBaseUrl}/h5.html`);
    console.log(`  管理后台:    ${config.appBaseUrl}/admin.html\n`);
  });
}

start().catch((err) => {
  console.error('[start] 启动失败:', err);
  process.exit(1);
});
