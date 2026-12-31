const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'canteen_admin_token';
const ADMIN_KEY = 'canteen_admin_info';
const STATUS = { 1: '已下单', 2: '制作中', 3: '待取餐', 4: '已完成' };
const NEXT_ACT = { 1: '标记制作中', 2: '标记待取餐', 3: '标记已完成' };
const ROLE_NAME = { admin: '系统管理员', front_desk: '前台管理员', kitchen: '后厨/出餐员' };
const NAV = [
  { key: 'stats', label: '首页概览' },
  { key: 'qrcode', label: '统一点餐码（打印）' },
  { key: 'recharge', label: '充值管理' },
  { key: 'orders', label: '订单 / 出餐管理' },
  { key: 'dishes', label: '菜品管理' },
  { key: 'users', label: '用户管理' },
  { key: 'reconcile', label: '对账报表' },
  { key: 'audit', label: '审计日志' },
];
const CATS = ['热菜', '主食', '汤品', '饮品'];

let token = localStorage.getItem(TOKEN_KEY) || '';
let admin = JSON.parse(localStorage.getItem(ADMIN_KEY) || 'null');
let currentPage = '';
let orderStatus = 0;
let rechargeDate = '';
let usersCache = [];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function money(n) { return '¥' + Number(n || 0).toFixed(2); }
function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'idem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.add('hidden'), 2400);
}

async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(path, {
    method, headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (data.code !== 0) {
    if (data.code === 40100) logout(true);
    const e = new Error(data.message || '请求失败');
    e.code = data.code;
    throw e;
  }
  return data.data;
}

function logout(silent = false) {
  token = ''; admin = null;
  localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(ADMIN_KEY);
  $('#mainView').classList.add('hidden'); $('#loginView').classList.remove('hidden');
  if (!silent) toast('已退出登录');
}

/* ---------------- 登录 ---------------- */
function bindLogin() {
  document.querySelectorAll('.quick-btn').forEach((b) => {
    b.onclick = () => { $('#username').value = b.dataset.u; $('#password').value = b.dataset.p; };
  });
  $('#loginBtn').onclick = doLogin;
  $('#password').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
}

async function doLogin() {
  const username = $('#username').value.trim();
  const password = $('#password').value;
  $('#loginError').classList.add('hidden');
  if (!username || !password) { showLoginErr('请输入账号和密码'); return; }
  $('#loginBtn').disabled = true;
  try {
    const data = await api('/admin/auth/login', { method: 'POST', body: { username, password } });
    token = data.token; admin = data.admin;
    localStorage.setItem(TOKEN_KEY, token); localStorage.setItem(ADMIN_KEY, JSON.stringify(admin));
    $('#password').value = '';
    enterMain();
    toast('登录成功');
  } catch (e) { showLoginErr(e.message); }
  finally { $('#loginBtn').disabled = false; }
}
function showLoginErr(msg) { $('#loginError').textContent = msg; $('#loginError').classList.remove('hidden'); }

function enterMain() {
  $('#loginView').classList.add('hidden'); $('#mainView').classList.remove('hidden');
  $('#adminName').textContent = `${admin.display_name}（${admin.username}）`;
  $('#roleBadge').textContent = '当前角色：' + (ROLE_NAME[admin.role] || admin.role);
  const allowed = NAV.filter((n) => admin.menus.includes(n.key));
  $('#nav').innerHTML = allowed.map((n) => `<button class="nav-item" data-key="${n.key}">${n.label}</button>`).join('');
  $('#nav').querySelectorAll('.nav-item').forEach((b) => { b.onclick = () => navigate(b.dataset.key); });
  navigate(allowed[0]?.key || 'stats');
}

async function navigate(key) {
  currentPage = key;
  $('#nav').querySelectorAll('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.key === key));
  const nav = NAV.find((n) => n.key === key);
  $('#pageTitle').textContent = nav.label;
  $('#statsRow').classList.toggle('hidden', !['stats', 'recharge'].includes(key));
  if (['stats', 'recharge'].includes(key)) await renderStats();
  const pages = {
    stats: renderHome, recharge: renderRecharge, orders: renderOrders,
    dishes: renderDishes, users: renderUsers, qrcode: renderQrCode, reconcile: renderReconcile, audit: renderAudit,
  };
  await (pages[key] || renderHome)();
}

/* ---------------- 统计卡与首页 ---------------- */
async function renderStats() {
  try {
    const s = await api('/admin/stats');
    $('#pageSub').textContent = `统计日期：${s.date}`;
    $('#statsRow').innerHTML = `
      <div class="stat-card"><div class="stat-label">今日充值总额</div><div class="stat-value">${money(s.today_recharge)}</div></div>
      <div class="stat-card orange"><div class="stat-label">今日消费总额</div><div class="stat-value">${money(s.today_consume)}</div></div>
      <div class="stat-card blue"><div class="stat-label">当前待取餐订单</div><div class="stat-value">${s.pending_pickup} 单</div></div>
      <div class="stat-card"><div class="stat-label">今日订单数</div><div class="stat-value">${s.today_orders} 单</div></div>`;
  } catch (e) { toast(e.message); }
}

async function renderHome() {
  $('#pageSub').textContent = '按角色权限展示可用功能';
  const permissions = {
    admin: '可充值、审批冲正、出餐流转、菜品与用户维护、对账报表及审计查询。',
    front_desk: '可现金充值、查询充值记录、查看订单与用户信息。',
    kitchen: '可按状态查看订单并推进出餐状态。',
  };
  $('#pageBody').innerHTML = `<div class="panel">
    <h3 class="panel-title">欢迎，${esc(admin.display_name)}</h3>
    <p style="line-height:2;color:var(--muted);margin:0">${permissions[admin.role] || ''}</p>
    <p style="margin:14px 0 0;font-size:12px;color:var(--muted)">提示：全场统一使用一张点餐码，扫码进入登录页后输入手机号与密码；二维码可在「统一点餐码」下载打印。</p>
  </div>`;
}

/** 分页拉取全部用户，适配 100 人以上规模 */
async function fetchAllUsers(keyword = '') {
  const all = [];
  let page = 1, total = 0;
  do {
    const qs = new URLSearchParams({ page: String(page), page_size: '100' });
    if (keyword) qs.set('keyword', keyword);
    const d = await api('/admin/users?' + qs);
    all.push(...d.list);
    total = Number(d.total || 0);
    page++;
  } while (all.length < total && page <= 50);
  return all;
}

async function loadUsersCache() {
  usersCache = await fetchAllUsers();
  return usersCache;
}

/* ---------------- 统一点餐码 ---------------- */
async function renderQrCode() {
  $('#pageSub').textContent = '全场共用一张二维码，下载或打印后张贴在食堂';
  $('#pageBody').innerHTML = '<div class="panel"><div class="empty">生成中…</div></div>';
  try {
    const d = await api('/admin/qrcode');
    $('#pageBody').innerHTML = `
      <div id="qrPoster" class="qr-poster">
        <div class="poster-head">
          <div class="poster-logo">食</div>
          <h2>食堂电子饭卡 · 统一点餐码</h2>
          <p>扫码进入登录页 · 手机号 + 密码登录 · 余额支付</p>
        </div>
        <div class="poster-body">
          <img class="poster-qr" src="/qrcode.png" alt="统一点餐二维码" />
          <div class="poster-steps">
            <div><b>1</b> 微信 / 手机扫码</div>
            <div><b>2</b> 输入手机号与密码（新用户可注册）</div>
            <div><b>3</b> 到前台现金充值后即可点餐</div>
          </div>
          <div class="qr-url">二维码指向：${esc(d.login_url)}</div>
        </div>
        <div class="poster-foot qr-actions">
          <a class="btn btn-green btn-sm" style="line-height:28px;text-decoration:none" href="${esc(d.download_url)}?download=1" download="食堂点餐码.png">下载二维码 PNG</a>
          <button class="btn btn-light btn-sm" onclick="window.print()">打印张贴</button>
        </div>
      </div>
      <p class="muted" style="font-size:11px;margin-top:12px">提示：手机扫码需能访问二维码指向的地址；如需修改，请在 .env 中设置 QR_URL 为本机局域网 IP 或域名后重启服务。</p>`;
  } catch (e) { toast(e.message); }
}

async function renderRecharge() {
  $('#pageSub').textContent = '现金充值需二次确认金额；所有充值留痕并支持冲正';
  $('#pageBody').innerHTML = `
    <div class="panel">
      <h3 class="panel-title">新增现金充值</h3>
      <div class="toolbar">
        <label class="field" style="min-width:220px"><span>选择用户</span><select id="rcUser"></select></label>
        <label class="field" style="min-width:140px"><span>充值金额（元）</span><input id="rcAmount" type="number" min="0.01" step="0.01" placeholder="例如 50.00" /></label>
        <button id="rcSubmit" class="btn btn-green">确认充值</button>
      </div>
    </div>
    <div class="panel">
      <h3 class="panel-title">充值 / 冲正记录</h3>
      <div class="toolbar">
        <label class="field"><span>日期</span><input id="rcDate" type="date" value="${rechargeDate}" /></label>
        <button id="rcQuery" class="btn btn-light">查询</button>
        <button id="rcClearDate" class="btn btn-ghost">全部</button>
      </div>
      <div id="rcTable"></div>
    </div>`;

  try {
    const users = await loadUsersCache();
    $('#rcUser').innerHTML = users.map((u) =>
      `<option value="${u.id}">${esc(u.name)} · ${esc(u.phone)}（余额 ${money(u.balance)}）</option>`).join('');
  } catch (e) { toast(e.message); }

  $('#rcSubmit').onclick = confirmRecharge;
  $('#rcQuery').onclick = () => { rechargeDate = $('#rcDate').value; loadRecharges(); };
  $('#rcClearDate').onclick = () => { rechargeDate = ''; $('#rcDate').value = ''; loadRecharges(); };
  await loadRecharges();
}

async function confirmRecharge() {
  const userId = Number($('#rcUser').value);
  const amount = $('#rcAmount').value.trim();
  const user = usersCache.find((u) => u.id === userId);
  if (!user || !amount || !Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    toast('请选择用户并填写正确的充值金额'); return;
  }
  showModal('二次确认充值', `
    <div class="confirm-box">
      请核对现金是否已收妥：<br/>
      用户：<b>${esc(user.name)}</b>（${esc(user.phone)}）<br/>
      当前余额：${money(user.balance)}<br/>
      本次充值金额：<b>${money(amount)}</b><br/>
      <span style="font-size:11px;color:var(--muted)">确认后将写入充值流水并记录操作人，不可直接删除。</span>
    </div>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '确认收款并充值', cls: 'btn-green', fn: async () => {
        try {
          const r = await api('/admin/recharge', {
            method: 'POST', body: { user_id: userId, amount },
            headers: { 'Idempotency-Key': uuid() },
          });
          closeModal();
          $('#rcAmount').value = '';
          toast(r.repeated ? '重复请求，已返回首次结果' : `充值成功，当前余额 ${money(r.balance)}`);
          await Promise.all([renderStats(), loadUsersCache(), loadRecharges()]);
          $('#rcUser').innerHTML = usersCache.map((u) =>
            `<option value="${u.id}" ${u.id === userId ? 'selected' : ''}>${esc(u.name)} · ${esc(u.phone)}（余额 ${money(u.balance)}）</option>`).join('');
        } catch (e) { toast(e.message); }
      },
    },
  ]);
}

async function loadRecharges() {
  const qs = new URLSearchParams({ page_size: '50' });
  if (rechargeDate) qs.set('date', rechargeDate);
  const d = await api('/admin/recharges?' + qs);
  const rows = d.list.map((l) => `<tr>
    <td>${l.created_at}</td>
    <td>${esc(l.user_name || '')}<br/><span class="muted">${esc(l.user_phone || '')}</span></td>
    <td class="amount ${l.direction > 0 ? 'plus' : ''}">${l.direction > 0 ? '+' : '−'}${money(l.amount)}</td>
    <td>${l.type === 3 ? '<span class="pill pr">冲正</span>' : '现金充值'}</td>
    <td>${esc(l.operator_name || '-')}</td>
    <td>${esc(l.remark || '-')}</td>
    <td>${admin.role === 'admin' && l.type === 1
      ? `<button class="btn btn-danger btn-sm" data-rev="${l.id}">冲正</button>` : '—'}</td>
  </tr>`).join('');
  $('#rcTable').innerHTML = rows ? `<table><thead><tr>
    <th>时间</th><th>用户</th><th>金额</th><th>类型</th><th>操作人</th><th>备注</th><th>操作</th>
  </tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">暂无充值记录</div>';

  $('#rcTable').querySelectorAll('[data-rev]').forEach((b) => {
    b.onclick = () => showReverseModal(Number(b.dataset.rev));
  });
}

function showReverseModal(logId) {
  showModal('充值冲正（红字记录）', `
    <label class="field"><span>冲正原因（必填，将写入审计日志）</span>
      <input id="revReason" placeholder="例如：现金金额录入错误" /></label>
    <p style="font-size:12px;color:var(--muted)">冲正不会删除原充值流水，仅新增一条反向记录并扣减余额。</p>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '确认冲正', cls: 'btn-danger', fn: async () => {
        const reason = $('#revReason').value.trim();
        if (!reason) { toast('请填写冲正原因'); return; }
        try {
          await api(`/admin/recharges/${logId}/reverse`, { method: 'POST', body: { reason } });
          closeModal(); toast('冲正完成');
          await Promise.all([renderStats(), loadUsersCache(), loadRecharges()]);
        } catch (e) { toast(e.message); }
      },
    },
  ]);
}

/* ---------------- 订单 / 出餐管理 ---------------- */
async function renderOrders() {
  $('#pageSub').textContent = '订单状态只能单向推进：已下单 → 制作中 → 待取餐 → 已完成';
  const tabs = [[0, '全部'], [1, '已下单'], [2, '制作中'], [3, '待取餐'], [4, '已完成']];
  $('#pageBody').innerHTML = `
    <div class="panel">
      <div class="tabs">${tabs.map(([k, label]) =>
        `<button class="tab ${orderStatus === k ? 'active' : ''}" data-st="${k}">${label}</button>`).join('')}</div>
      <div id="orderTable"></div>
    </div>`;
  $('#pageBody').querySelectorAll('[data-st]').forEach((b) => {
    b.onclick = () => { orderStatus = Number(b.dataset.st); renderOrders(); };
  });
  await loadOrders();
}

async function loadOrders() {
  const qs = new URLSearchParams({ page_size: '50' });
  if (orderStatus) qs.set('status', String(orderStatus));
  const d = await api('/admin/orders?' + qs);
  const canPush = ['kitchen', 'admin'].includes(admin.role);
  const rows = d.list.map((o) => `<tr>
    <td>${o.order_no}</td>
    <td>${esc(o.user_name || '')}<br/><span class="muted">${esc(o.user_phone || '')}</span></td>
    <td>${esc(o.address || '-')}</td>
    <td class="amount">${money(o.total_amount)}</td>
    <td><span class="pill p${o.status}">${STATUS[o.status]}</span></td>
    <td>${o.created_at}</td>
    <td>${o.updated_at}</td>
    <td>
      <button class="btn btn-light btn-sm" data-detail="${o.id}">详情</button>
      ${canPush && o.status < 4 ? `<button class="btn btn-green btn-sm" data-next="${o.id}" data-status="${o.status + 1}">${NEXT_ACT[o.status]}</button>` : ''}
    </td>
  </tr>`).join('');
  $('#orderTable').innerHTML = rows ? `<table><thead><tr>
    <th>订单号</th><th>用户</th><th>地址/房号</th><th>总额</th><th>状态</th><th>下单时间</th><th>更新时间</th><th>操作</th>
  </tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">暂无订单</div>';

  $('#orderTable').querySelectorAll('[data-detail]').forEach((b) => {
    b.onclick = () => showOrderDetail(Number(b.dataset.detail));
  });
  $('#orderTable').querySelectorAll('[data-next]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/admin/orders/${b.dataset.next}/status`, { method: 'PUT', body: { status: Number(b.dataset.status) } });
        toast('订单状态已更新');
        await Promise.all([renderStats(), loadOrders()]);
      } catch (e) { toast(e.message); }
    };
  });
}

async function showOrderDetail(id) {
  try {
    const o = await api('/admin/orders/' + id);
    showModal('订单详情 · ' + o.order_no, `
      <p class="muted" style="margin:0 0 12px">用户：${esc(o.user_name || o.user_id)} ｜ 地址/房号：<b style="color:var(--green-dark)">${esc(o.address || '-')}</b> ｜ 状态：<span class="pill p${o.status}">${STATUS[o.status]}</span></p>
      <table><thead><tr><th>菜品</th><th>单价</th><th>数量</th><th>小计</th></tr></thead><tbody>
        ${o.items.map((i) => `<tr><td>${esc(i.dish_name)}</td><td>${money(i.price)}</td><td>${i.quantity}</td><td>${money(i.subtotal)}</td></tr>`).join('')}
      </tbody></table>
      <p style="text-align:right;margin-top:12px">订单总额：<b class="amount">${money(o.total_amount)}</b></p>
      <p class="muted" style="font-size:11px">下单：${o.created_at} ｜ 扣款：${o.paid_at || '-'} ｜ 完成：${o.completed_at || '-'}</p>`,
      [{ text: '关闭', cls: 'btn-ghost', fn: closeModal }]);
  } catch (e) { toast(e.message); }
}

/* ---------------- 菜品管理 ---------------- */
async function renderDishes() {
  $('#pageSub').textContent = '菜品下架仅改状态，不做物理删除，历史订单保留快照';
  $('#pageBody').innerHTML = `<div class="panel">
    <div class="toolbar"><button id="dishAdd" class="btn btn-green">+ 新增菜品</button></div>
    <div id="dishTable"></div>
  </div>`;
  $('#dishAdd').onclick = () => dishForm(null);
  await loadDishes();
}

async function loadDishes() {
  const list = await api('/admin/dishes');
  const rows = list.map((d) => `<tr>
    <td>${d.id}</td>
    <td>${d.image ? `<img class="dish-thumb" src="${esc(d.image)}" alt="" onerror="this.style.display='none'" />` : '<span class="thumb-none">无图</span>'}</td>
    <td>${esc(d.name)}</td><td>${esc(d.category)}</td>
    <td class="amount">${money(d.price)}</td><td>${d.sort_order}</td>
    <td>${d.status === 1 ? '<span class="pill p3">上架</span>' : '<span class="pill p4">下架</span>'}</td>
    <td>
      <button class="btn btn-light btn-sm" data-edit="${d.id}">编辑</button>
      <button class="btn ${d.status === 1 ? 'btn-danger' : 'btn-green'} btn-sm" data-toggle="${d.id}" data-st="${d.status === 1 ? 0 : 1}">
        ${d.status === 1 ? '下架' : '上架'}</button>
    </td></tr>`).join('');
  $('#dishTable').innerHTML = rows ? `<table><thead><tr>
    <th>ID</th><th>图片</th><th>菜品名称</th><th>分类</th><th>单价</th><th>排序</th><th>状态</th><th>操作</th>
  </tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">暂无菜品</div>';

  $('#dishTable').querySelectorAll('[data-edit]').forEach((b) => {
    b.onclick = () => dishForm(list.find((d) => d.id === Number(b.dataset.edit)));
  });
  $('#dishTable').querySelectorAll('[data-toggle]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/admin/dishes/${b.dataset.toggle}/status`, { method: 'PUT', body: { status: Number(b.dataset.st) } });
        toast('状态已更新'); await loadDishes();
      } catch (e) { toast(e.message); }
    };
  });
}

async function uploadDishImage(file) {
  const fd = new FormData();
  fd.append('image', file);
  const h = token ? { Authorization: 'Bearer ' + token } : {};
  const res = await fetch('/admin/upload', { method: 'POST', headers: h, body: fd });
  const j = await res.json();
  if (j.code !== 0) throw new Error(j.message || '图片上传失败');
  return j.data.url;
}

function updateDishPreview(url) {
  const p = $('#dPreview');
  p.innerHTML = '';
  if (!url) { p.textContent = '暂无图片'; return; }
  const img = document.createElement('img');
  img.src = url;
  img.alt = '菜品图片预览';
  img.onerror = () => { p.textContent = '图片加载失败'; };
  p.appendChild(img);
}

function dishForm(d) {
  showModal(d ? '编辑菜品' : '新增菜品', `
    <label class="field"><span>菜品名称</span><input id="dName" value="${esc(d?.name || '')}" /></label>
    <label class="field"><span>分类</span><select id="dCat">${CATS.map((c) =>
      `<option ${d?.category === c ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <label class="field"><span>单价（元）</span><input id="dPrice" type="number" min="0.01" step="0.01" value="${d?.price ?? ''}" /></label>
    <label class="field"><span>排序值</span><input id="dSort" type="number" value="${d?.sort_order ?? 0}" /></label>
    <div class="field">
      <span>菜品图片（上传本地图片，或填写图片地址）</span>
      <div class="dish-image-row">
        <div id="dPreview" class="dish-preview"></div>
        <div class="dish-image-ops">
          <div style="display:flex;gap:8px;margin-bottom:8px">
            <label class="btn btn-light btn-sm" style="cursor:pointer">选择图片上传<input id="dFile" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden /></label>
            <button id="dClearImg" type="button" class="btn btn-ghost btn-sm">清除图片</button>
          </div>
          <input id="dImage" value="${esc(d?.image || '')}" placeholder="图片 URL（留空显示默认占位图）" />
          <small class="muted">支持 PNG/JPG/WEBP/GIF，最大 2MB；上传后自动填入地址</small>
        </div>
      </div>
    </div>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '保存', cls: 'btn-green', fn: async () => {
        const body = {
          name: $('#dName').value.trim(), category: $('#dCat').value,
          price: Number($('#dPrice').value), sort_order: Number($('#dSort').value) || 0,
          image: $('#dImage').value.trim(),
        };
        try {
          if (d) await api('/admin/dishes/' + d.id, { method: 'PUT', body });
          else await api('/admin/dishes', { method: 'POST', body });
          closeModal(); toast('保存成功'); await loadDishes();
        } catch (e) { toast(e.message); }
      },
    },
  ]);

  updateDishPreview(d?.image || '');
  $('#dImage').oninput = () => updateDishPreview($('#dImage').value.trim());
  $('#dClearImg').onclick = () => {
    $('#dImage').value = ''; $('#dFile').value = ''; updateDishPreview('');
  };
  $('#dFile').onchange = async () => {
    const file = $('#dFile').files?.[0];
    if (!file) return;
    try {
      const url = await uploadDishImage(file);
      $('#dImage').value = url;
      updateDishPreview(url);
      toast('图片已上传，保存菜品后生效');
    } catch (e) { toast(e.message); $('#dFile').value = ''; }
  };
}

/* ---------------- 用户管理 ---------------- */
async function renderUsers() {
  $('#pageSub').textContent = '用户统一使用「统一点餐码」扫码登录（手机号 + 密码）';
  $('#pageBody').innerHTML = `<div class="panel">
    <div class="toolbar">
      <label class="field"><span>搜索（姓名 / 手机号 / 工号 / 地址）</span><input id="uKeyword" placeholder="输入关键词" /></label>
      <button id="uQuery" class="btn btn-light">查询</button>
      ${admin.role === 'admin' ? '<button id="uAdd" class="btn btn-green" style="margin-left:auto">+ 新增用户</button>' : ''}
    </div>
    <div id="userTable"></div>
  </div>`;
  $('#uQuery').onclick = loadUsers;
  $('#uKeyword').addEventListener('keydown', (e) => { if (e.key === 'Enter') loadUsers(); });
  if ($('#uAdd')) $('#uAdd').onclick = userAddForm;
  await loadUsers();
}

async function loadUsers() {
  const kw = $('#uKeyword').value.trim();
  usersCache = await fetchAllUsers(kw);
  const canEdit = ['admin', 'front_desk'].includes(admin.role);
  const rows = usersCache.map((u) => `<tr>
    <td>${u.id}</td><td>${esc(u.name)}</td><td>${esc(u.phone)}</td><td>${esc(u.employee_no || '-')}</td>
    <td>${esc(u.address || '-')}</td>
    <td class="amount">${money(u.balance)}</td>
    <td>${u.status === 1 ? '<span class="pill p3">正常</span>' : '<span class="pill pr">停用</span>'}</td>
    <td>
      ${canEdit ? `<button class="btn btn-light btn-sm" data-addr="${u.id}">改地址</button>` : ''}
      ${admin.role === 'admin' ? `
        <button class="btn btn-ghost btn-sm" data-pwd="${u.id}">重置密码</button>
        <button class="btn ${u.status === 1 ? 'btn-danger' : 'btn-green'} btn-sm" data-status="${u.id}" data-st="${u.status === 1 ? 0 : 1}">
          ${u.status === 1 ? '停用' : '启用'}</button>` : ''}
    </td></tr>`).join('');
  $('#userTable').innerHTML = rows ? `<p class="muted" style="font-size:11px;margin:0 0 8px">共 ${usersCache.length} 位用户</p>
    <table><thead><tr>
    <th>ID</th><th>姓名</th><th>手机号</th><th>工号/学号</th><th>默认地址/房号</th><th>余额</th><th>状态</th><th>操作</th>
  </tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">暂无用户</div>';

  $('#userTable').querySelectorAll('[data-addr]').forEach((b) => {
    b.onclick = () => {
      const u = usersCache.find((x) => x.id === Number(b.dataset.addr));
      editUserAddress(u.id, u.name, u.address);
    };
  });
  $('#userTable').querySelectorAll('[data-pwd]').forEach((b) => {
    b.onclick = () => resetPassword(Number(b.dataset.pwd));
  });
  $('#userTable').querySelectorAll('[data-status]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/admin/users/${b.dataset.status}/status`, { method: 'PUT', body: { status: Number(b.dataset.st) } });
        toast('用户状态已更新'); await loadUsers();
      } catch (e) { toast(e.message); }
    };
  });
}

function userAddForm() {
  showModal('新增用户', `
    <label class="field"><span>姓名</span><input id="nName" /></label>
    <label class="field"><span>手机号（登录账号）</span><input id="nPhone" maxlength="11" /></label>
    <label class="field"><span>工号 / 学号（可选）</span><input id="nEmp" /></label>
    <label class="field"><span>默认地址 / 房号（可选）</span><input id="nAddr" maxlength="200" placeholder="例如：3号楼 402" /></label>
    <label class="field"><span>初始登录密码（至少 6 位）</span><input id="nPwd" type="password" value="123456" /></label>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '创建', cls: 'btn-green', fn: async () => {
        try {
          await api('/admin/users', { method: 'POST', body: {
            name: $('#nName').value.trim(), phone: $('#nPhone').value.trim(),
            employee_no: $('#nEmp').value.trim(), address: $('#nAddr').value.trim(), password: $('#nPwd').value,
          } });
          closeModal(); toast('用户已创建'); await loadUsers();
        } catch (e) { toast(e.message); }
      },
    },
  ]);
}

function editUserAddress(userId, name, current) {
  showModal(`设置默认地址 · ${name}`, `
    <label class="field"><span>地址 / 房号（留空可清除）</span>
      <input id="eAddr" maxlength="200" value="${esc(current || '')}" placeholder="例如：3号楼 402" /></label>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '保存', cls: 'btn-green', fn: async () => {
        try {
          await api(`/admin/users/${userId}/address`, { method: 'PUT', body: { address: $('#eAddr').value.trim() } });
          closeModal(); toast('默认地址已更新'); await loadUsers();
        } catch (e) { toast(e.message); }
      },
    },
  ]);
}

function resetPassword(userId) {
  showModal('重置用户密码', `
    <label class="field"><span>新密码（至少 6 位）</span><input id="rPwd" type="password" placeholder="请输入新密码" /></label>`, [
    { text: '取消', cls: 'btn-ghost', fn: closeModal },
    {
      text: '确认重置', cls: 'btn-green', fn: async () => {
        try {
          await api(`/admin/users/${userId}/password`, { method: 'PUT', body: { password: $('#rPwd').value } });
          closeModal(); toast('密码已重置');
        } catch (e) { toast(e.message); }
      },
    },
  ]);
}

/* ---------------- 对账与审计 ---------------- */
async function renderReconcile() {
  $('#pageSub').textContent = '核对现金充值、消费流水、订单总额与余额恒等式';
  $('#pageBody').innerHTML = `<div class="panel">
    <div class="toolbar">
      <label class="field"><span>对账日期</span><input id="recDate" type="date" /></label>
      <button id="recQuery" class="btn btn-light">生成报表</button>
    </div>
    <div id="recBody"></div>
  </div>`;
  $('#recQuery').onclick = loadReconcile;
  await loadReconcile();
}

async function loadReconcile() {
  const date = $('#recDate').value;
  const d = await api('/admin/reconcile' + (date ? '?date=' + date : ''));
  $('#recBody').innerHTML = `
    <div class="stats-row" style="margin-bottom:14px">
      <div class="stat-card"><div class="stat-label">现金充值总额（${d.date}）</div><div class="stat-value">${money(d.cash_recharge)}</div></div>
      <div class="stat-card orange"><div class="stat-label">消费流水合计</div><div class="stat-value">${money(d.consume_logs)}</div></div>
      <div class="stat-card blue"><div class="stat-label">订单总额合计</div><div class="stat-value">${money(d.order_total)}</div></div>
      <div class="stat-card"><div class="stat-label">消费对账差异</div><div class="stat-value">${money(d.consume_diff)}</div></div>
    </div>
    <table><tbody>
      <tr><td>冲正金额（红字）</td><td>${money(d.reversal_amount)}</td></tr>
      <tr><td>全量用户余额合计</td><td>${money(d.total_user_balance)}</td></tr>
      <tr><td>全量流水净额合计</td><td>${money(d.total_net_logs)}</td></tr>
      <tr><td>余额恒等式（期初 + 充值 − 消费 = 期末）</td>
        <td>${d.balance_equation_ok ? '<span class="pill p3">通过</span>' : '<span class="pill pr">存在差异，请人工核查</span>'}</td></tr>
      <tr><td>消费流水与订单总额核对</td>
        <td>${Number(d.consume_diff) === 0 ? '<span class="pill p3">一致</span>' : '<span class="pill pr">存在差异，请人工核查</span>'}</td></tr>
    </tbody></table>`;
}

async function renderAudit() {
  $('#pageSub').textContent = '记录登录、充值、冲正、下单、状态流转与配置变更';
  $('#pageBody').innerHTML = '<div class="panel"><div id="auditTable"></div></div>';
  const d = await api('/admin/audit?page_size=50');
  const rows = d.list.map((a) => `<tr>
    <td>${a.created_at}</td><td>${a.actor_type === 'admin' ? '后台' : '用户'} #${a.actor_id}</td>
    <td><code>${esc(a.action)}</code></td><td>${esc(a.target_type || '-')} ${a.target_id || ''}</td>
    <td>${esc(a.detail || '-')}</td><td>${esc(a.ip || '-')}</td>
  </tr>`).join('');
  $('#auditTable').innerHTML = rows ? `<table><thead><tr>
    <th>时间</th><th>操作方</th><th>动作</th><th>对象</th><th>详情</th><th>IP</th>
  </tr></thead><tbody>${rows}</tbody></table>` : '<div class="empty">暂无审计日志</div>';
}

/* ---------------- 弹窗与全局事件 ---------------- */
function showModal(title, bodyHtml, buttons = []) {
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHtml;
  $('#modalFoot').innerHTML = '';
  for (const b of buttons) {
    const el = document.createElement('button');
    el.className = 'btn ' + b.cls;
    el.textContent = b.text;
    el.onclick = b.fn;
    $('#modalFoot').appendChild(el);
  }
  $('#modalMask').classList.remove('hidden');
}
function closeModal() { $('#modalMask').classList.add('hidden'); }

function bind() {
  bindLogin();
  $('#logoutBtn').onclick = () => logout();
  $('#refreshBtn').onclick = () => navigate(currentPage);
  $('#modalClose').onclick = closeModal;
  $('#modalMask').onclick = (e) => { if (e.target === $('#modalMask')) closeModal(); };
}

(async function start() {
  bind();
  if (token && admin) {
    try { await api('/admin/me'); enterMain(); }
    catch (e) { logout(true); }
  }
})();
