require('dotenv').config();
const path = require('node:path');

module.exports = {
  port: Number(process.env.PORT || 3000),
  appBaseUrl: (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, ''),
  dbDriver: (process.env.DB_DRIVER || 'sqlite').toLowerCase(),
  mysql: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'canteen',
    waitForConnections: true,
    connectionLimit: 10,
    charset: 'utf8mb4',
    timezone: '+08:00',
  },
  sqliteFile: process.env.SQLITE_FILE || path.join(__dirname, 'data', 'canteen.db'),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-jwt-secret',
  jwtTtl: process.env.JWT_TTL || '12h',
  qrUrl: (process.env.QR_URL || '').trim() || (process.env.APP_BASE_URL || 'http://localhost:3000').replace(/\/$/, '') + '/h5.html',
  allowRegister: process.env.ALLOW_REGISTER !== '0',
  passwords: {
    admin: process.env.ADMIN_PASSWORD || 'Admin@123',
    front_desk: process.env.FRONTDESK_PASSWORD || 'Front@123',
    kitchen: process.env.KITCHEN_PASSWORD || 'Kitchen@123',
    demoUser: process.env.DEMO_USER_PASSWORD || '123456',
  },
  // 后台账号统一配置：账号:密码:显示名:角色（逗号分隔），兼容旧的三个独立密码变量
  adminAccounts: parseAdminAccounts(),
  // 专用测试用户
  testUser: {
    name: (process.env.TEST_USER_NAME || '测试用户').trim(),
    phone: (process.env.TEST_USER_PHONE || '13800138000').trim(),
    password: process.env.TEST_USER_PASSWORD || process.env.DEMO_USER_PASSWORD || '123456',
    balance: process.env.TEST_USER_BALANCE || '50.00',
    address: (process.env.TEST_USER_ADDRESS || '').trim(),
  },
  // 业务错误码（与《设计文档》6.1 一致）
  codes: {
    OK: 0,
    PARAM: 40001,
    UNAUTH: 40100,
    FORBIDDEN: 40300,
    NOT_FOUND: 40400,
    BALANCE: 40901,
    CONFLICT: 40902,
    IDEMPOTENT: 40903,
    STATUS: 40904,
    DISH_OFF: 40905,
    INTERNAL: 50000,
  },
};

function parseAdminAccounts() {
  const raw = (process.env.ADMIN_ACCOUNTS || '').trim();
  if (raw) {
    return raw.split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
      const [username, password, displayName, role] = item.split(':').map((s) => (s || '').trim());
      if (!username || !password || !role) return null;
      return { username, password, display_name: displayName || username, role };
    }).filter(Boolean);
  }
  return [
    { username: 'admin', password: process.env.ADMIN_PASSWORD || 'Admin@123', display_name: '系统管理员', role: 'admin' },
    { username: 'frontdesk', password: process.env.FRONTDESK_PASSWORD || 'Front@123', display_name: '前台小张', role: 'front_desk' },
    { username: 'kitchen', password: process.env.KITCHEN_PASSWORD || 'Kitchen@123', display_name: '后厨李师傅', role: 'kitchen' },
  ];
}
