const $ = (s) => document.querySelector(s);
const TOKEN_KEY = 'canteen_user_token';
const USER_KEY = 'canteen_user_info';
const CATS = ['热菜', '主食', '汤品', '饮品'];
const CAT_COLOR = { '热菜': '#C26910', '主食': '#B8860B', '汤品': '#1B6B46', '饮品': '#2E5E8C' };
const STATUS = { 1: '已下单', 2: '制作中', 3: '待取餐', 4: '已完成' };
const LOG_TYPE = { 1: '现金充值', 2: '点餐消费', 3: '充值冲正' };

let token = localStorage.getItem(TOKEN_KEY) || '';
let userInfo = JSON.parse(localStorage.getItem(USER_KEY) || 'null');
let dishes = [];
let activeCat = CATS[0];
let cart = new Map(); // dish_id -> { dish, qty }
let pollTimer = null;

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.add('hidden'), 2200);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function money(n) { return '¥' + Number(n || 0).toFixed(2); }
function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'idem-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

async function api(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (auth && token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (data.code !== 0) {
    if (data.code === 40100) logout(true);
    const e = new Error(data.message || '请求失败');
    e.code = data.code; e.data = data.data;
    throw e;
  }
  return data.data;
}

function logout(silent = false) {
  token = ''; userInfo = null; cart.clear();
  localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(USER_KEY);
  clearInterval(pollTimer);
  $('#mainView').classList.add('hidden');
  $('#panelView').classList.add('hidden');
  $('#loginView').classList.remove('hidden');
  if (!silent) toast('已退出登录');
}

/* ---------------- 登录 / 注册 ---------------- */
function switchAuthMode(register) {
  $('#loginForm').classList.toggle('hidden', register);
  $('#registerForm').classList.toggle('hidden', !register);
  $('#authSwitch').innerHTML = register
    ? '已有账号？<a id="switchAuth" href="javascript:void(0)">返回登录</a>'
    : '还没有账号？<a id="switchAuth" href="javascript:void(0)">立即注册</a>';
  $('#switchAuth').onclick = () => switchAuthMode(!register);
  $('#loginError').classList.add('hidden');
  $('#regError').classList.add('hidden');
}

async function initLogin() {
  $('#loginBtn').onclick = doLogin;
  $('#loginPwd').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
  $('#regBtn').onclick = doRegister;
  ['regName', 'regPhone', 'regPwd', 'regPwd2'].forEach((id) => {
    $('#' + id).addEventListener('keydown', (e) => { if (e.key === 'Enter') doRegister(); });
  });
  $('#switchAuth').onclick = () => switchAuthMode(true);
  try {
    const cfg = await api('/api/config', { auth: false });
    if (!cfg.allow_register) $('#authSwitch').classList.add('hidden');
  } catch (_) {}
}

async function finishAuth(data, msg) {
  token = data.token; userInfo = data.user;
  localStorage.setItem(TOKEN_KEY, token);
  localStorage.setItem(USER_KEY, JSON.stringify(userInfo));
  $('#loginPwd').value = ''; $('#regPwd').value = ''; $('#regPwd2').value = '';
  await enterMain();
  toast(msg);
}

async function doLogin() {
  const phone = $('#loginPhone').value.trim();
  const password = $('#loginPwd').value;
  const err = $('#loginError');
  err.classList.add('hidden');
  if (!phone || !password) { err.textContent = '请输入手机号和密码'; err.classList.remove('hidden'); return; }
  $('#loginBtn').disabled = true;
  try {
    const data = await api('/api/auth/login', { method: 'POST', body: { phone, password }, auth: false });
    await finishAuth(data, '登录成功');
  } catch (e) {
    err.textContent = e.message;
    err.classList.remove('hidden');
  } finally {
    $('#loginBtn').disabled = false;
  }
}

async function doRegister() {
  const name = $('#regName').value.trim();
  const phone = $('#regPhone').value.trim();
  const password = $('#regPwd').value;
  const password2 = $('#regPwd2').value;
  const address = $('#regAddress').value.trim();
  const err = $('#regError');
  err.classList.add('hidden');
  if (!name) { err.textContent = '请输入姓名'; err.classList.remove('hidden'); return; }
  if (!/^1\d{10}$/.test(phone)) { err.textContent = '请输入 11 位手机号'; err.classList.remove('hidden'); return; }
  if (password.length < 6) { err.textContent = '密码至少 6 位'; err.classList.remove('hidden'); return; }
  if (password !== password2) { err.textContent = '两次输入的密码不一致'; err.classList.remove('hidden'); return; }
  $('#regBtn').disabled = true;
  try {
    const data = await api('/api/auth/register', { method: 'POST', body: { name, phone, password, address }, auth: false });
    await finishAuth(data, '注册成功，请到前台充值后点餐');
  } catch (e) {
    err.textContent = e.message;
    err.classList.remove('hidden');
  } finally {
    $('#regBtn').disabled = false;
  }
}

/* ---------------- 主界面 ---------------- */
async function enterMain() {
  $('#loginView').classList.add('hidden');
  $('#mainView').classList.remove('hidden');
  $('#userName').textContent = `${userInfo.name} · ${userInfo.employee_no || userInfo.phone}`;
  await Promise.all([refreshInfo(), loadDishes()]);
}

async function refreshInfo() {
  userInfo = await api('/api/user/info');
  localStorage.setItem(USER_KEY, JSON.stringify(userInfo));
  $('#balanceText').textContent = money(userInfo.balance);
  $('#defaultAddressText').textContent = userInfo.address || '未设置';
  if (!$('#orderAddressInput').value.trim() && userInfo.address) {
    $('#orderAddressInput').value = userInfo.address;
  }
  renderCheckout();
}

function openAddressModal() {
  $('#addrInput').value = userInfo?.address || '';
  $('#addrMask').classList.remove('hidden');
  $('#addrModal').classList.remove('hidden');
  $('#addrInput').focus();
}
function closeAddressModal() {
  $('#addrMask').classList.add('hidden');
  $('#addrModal').classList.add('hidden');
}
async function saveDefaultAddress() {
  const address = $('#addrInput').value.trim();
  try {
    await api('/api/user/address', { method: 'PUT', body: { address } });
    closeAddressModal();
    await refreshInfo();
    $('#orderAddressInput').value = address;
    toast('默认地址已保存');
  } catch (e) { toast(e.message); }
}

async function loadDishes() {
  dishes = await api('/api/dishes');
  $('#categoryTabs').innerHTML = CATS.map((c) =>
    `<button class="tab ${c === activeCat ? 'active' : ''}" data-cat="${c}">${c}</button>`).join('');
  $('#categoryTabs').querySelectorAll('.tab').forEach((b) => {
    b.onclick = () => { activeCat = b.dataset.cat; loadDishes(); };
  });
  renderDishes();
}

function renderDishes() {
  const list = dishes.filter((d) => d.category === activeCat);
  $('#dishList').innerHTML = list.length ? list.map((d) => {
    const qty = cart.get(d.id)?.qty || 0;
    const imgHtml = d.image
      ? `<img src="${esc(d.image)}" alt="${esc(d.name)}" data-fallback="${esc(d.name.slice(0, 1))}" />`
      : esc(d.name.slice(0, 1));
    return `<div class="dish-card">
      <div class="dish-img" style="background:linear-gradient(135deg,${CAT_COLOR[d.category] || '#0F5132'},#0F5132)">${imgHtml}</div>
      <div class="dish-info">
        <div><div class="dish-name">${esc(d.name)}</div><div class="dish-cat">${esc(d.category)}${d.image ? '' : ' · 今日供应'}</div></div>
        <div class="dish-bottom">
          <div class="dish-price"><small>¥</small>${Number(d.price).toFixed(2)}</div>
          ${qty ? `<div class="stepper">
            <button class="step-btn minus" data-id="${d.id}" data-delta="-1">−</button>
            <span class="step-num">${qty}</span>
            <button class="step-btn plus" data-id="${d.id}" data-delta="1">+</button>
          </div>` : `<button class="add-btn" data-id="${d.id}" data-delta="1">+</button>`}
        </div>
      </div>
    </div>`;
  }).join('') : '<div class="empty">该分类暂无上架菜品</div>';

  $('#dishList').querySelectorAll('.dish-img img').forEach((img) => {
    img.onerror = () => { img.parentElement.textContent = img.dataset.fallback || '菜'; };
  });
  $('#dishList').querySelectorAll('[data-delta]').forEach((b) => {
    b.onclick = () => changeCart(Number(b.dataset.id), Number(b.dataset.delta));
  });
}

function changeCart(dishId, delta) {
  const dish = dishes.find((d) => d.id === dishId);
  if (!dish) return;
  const cur = cart.get(dishId)?.qty || 0;
  const next = cur + delta;
  if (next <= 0) cart.delete(dishId);
  else cart.set(dishId, { dish, qty: next });
  renderDishes(); renderCheckout(); renderCartSheet();
}

function cartSummary() {
  let count = 0, cents = 0;
  for (const { dish, qty } of cart.values()) {
    count += qty;
    cents += Math.round(Number(dish.price) * 100) * qty;
  }
  return { count, total: cents / 100 };
}

function renderCheckout() {
  const { count, total } = cartSummary();
  $('#cartCount').textContent = count;
  $('#checkoutTotal').textContent = money(total);
  const balance = Number(userInfo?.balance || 0);
  const btn = $('#btnSubmit');
  if (count === 0) {
    $('#checkoutHint').textContent = '未选择菜品';
    btn.disabled = true; btn.textContent = '提交订单';
  } else if (total > balance + 0.0001) {
    $('#checkoutHint').textContent = '余额不足，请到前台充值';
    btn.disabled = true; btn.textContent = '余额不足';
  } else {
    $('#checkoutHint').textContent = `已选 ${count} 件`;
    btn.disabled = false; btn.textContent = '提交订单';
  }
}

function renderCartSheet() {
  const entries = [...cart.values()];
  $('#cartItems').innerHTML = entries.length ? entries.map(({ dish, qty }) =>
    `<div class="cart-row">
      <span>${dish.name} <small style="color:var(--muted)">${money(dish.price)}</small></span>
      <span class="stepper">
        <button class="step-btn minus" data-id="${dish.id}" data-delta="-1">−</button>
        <span class="step-num">${qty}</span>
        <button class="step-btn plus" data-id="${dish.id}" data-delta="1">+</button>
      </span>
    </div>`).join('') : '<div class="empty">购物车为空</div>';
  $('#cartItems').querySelectorAll('[data-delta]').forEach((b) => {
    b.onclick = () => changeCart(Number(b.dataset.id), Number(b.dataset.delta));
  });
}

async function submitOrder() {
  const items = [...cart.values()].map(({ dish, qty }) => ({ dish_id: dish.id, quantity: qty }));
  if (!items.length) return;
  const address = $('#orderAddressInput').value.trim();
  if (!address) { toast('请填写地址/房号'); $('#orderAddressInput').focus(); return; }
  $('#btnSubmit').disabled = true;
  try {
    const order = await api('/api/orders', {
      method: 'POST', body: { items, address },
      headers: { 'Idempotency-Key': uuid() },
    });
    cart.clear(); renderDishes(); renderCheckout(); renderCartSheet();
    closeCart();
    await refreshInfo();
    showOrderDetail(order);
  } catch (e) {
    toast(e.message);
  } finally {
    renderCheckout();
  }
}

function closeCart() {
  $('#cartMask').classList.add('hidden');
  $('#cartSheet').classList.add('hidden');
}

/* ---------------- 面板：订单 / 详情 / 流水 ---------------- */
function openPanel(title) {
  $('#panelTitle').textContent = title;
  $('#panelView').classList.remove('hidden');
}
function closePanel() {
  $('#panelView').classList.add('hidden');
  clearInterval(pollTimer);
}

async function showOrders() {
  openPanel('我的订单');
  $('#panelBody').innerHTML = '<div class="empty">加载中…</div>';
  try {
    const data = await api('/api/orders?page_size=50');
    $('#panelBody').innerHTML = data.list.length ? data.list.map((o) =>
      `<div class="order-card">
        <div class="order-head"><span>${o.order_no}</span><span class="status-pill s${o.status}">${STATUS[o.status]}</span></div>
        <div class="order-meta">地址/房号：${esc(o.address || '-')}<br/>下单时间：${o.created_at}<br/>更新时间：${o.updated_at}</div>
        <div class="order-foot"><span>合计 <b>${money(o.total_amount)}</b></span>
          <button class="detail-btn" data-id="${o.id}">查看详情</button></div>
      </div>`).join('') : '<div class="empty">还没有订单，快去点餐吧</div>';
    $('#panelBody').querySelectorAll('.detail-btn').forEach((b) => {
      b.onclick = () => showOrderDetailById(Number(b.dataset.id));
    });
  } catch (e) { toast(e.message); }
}

async function showOrderDetailById(id) {
  openPanel('订单详情');
  $('#panelBody').innerHTML = '<div class="empty">加载中…</div>';
  try {
    showOrderDetail(await api('/api/orders/' + id));
  } catch (e) { toast(e.message); }
}

function showOrderDetail(o) {
  openPanel('订单详情');
  const steps = [1, 2, 3, 4];
  $('#panelBody').innerHTML = `
    <div class="order-card">
      <div class="order-head"><span>${o.order_no}</span><span class="status-pill s${o.status}">${STATUS[o.status]}</span></div>
      <div class="order-meta">地址/房号：${esc(o.address || '-')}<br/>下单时间：${o.created_at}<br/>扣款时间：${o.paid_at || '-'}<br/>状态更新：${o.updated_at}</div>
      <div class="timeline">${steps.map((s) =>
        `<div class="${o.status >= s ? 'done' : ''}">${o.status >= s ? '●' : '○'} ${STATUS[s]}</div>`).join('')}</div>
      <div>${(o.items || []).map((i) =>
        `<div class="log-row"><span>${i.dish_name} × ${i.quantity}</span><span>${money(i.subtotal)}</span></div>`).join('')}</div>
      <div class="order-foot"><span>实付（余额扣款）</span><b>${money(o.total_amount)}</b></div>
    </div>
    <p style="font-size:11px;color:var(--muted);text-align:center">出餐进度每 15 秒自动刷新</p>`;
  clearInterval(pollTimer);
  pollTimer = setInterval(async () => {
    if ($('#panelView').classList.contains('hidden') || $('#panelTitle').textContent !== '订单详情') return clearInterval(pollTimer);
    try {
      const fresh = await api('/api/orders/' + o.id);
      if (fresh.status !== o.status) showOrderDetail(fresh);
    } catch (_) {}
  }, 15000);
}

async function showLogs() {
  openPanel('充值与消费明细');
  $('#panelBody').innerHTML = '<div class="empty">加载中…</div>';
  try {
    const data = await api('/api/logs?page_size=50');
    $('#panelBody').innerHTML = data.list.length ? data.list.map((l) =>
      `<div class="log-card">
        <div class="order-head"><span>${LOG_TYPE[l.type] || '流水'}</span>
          <span class="log-amt ${l.direction > 0 ? 'plus' : 'minus'}">${l.direction > 0 ? '+' : '−'}${money(l.amount)}</span></div>
        <div class="order-meta">时间：${l.created_at}<br/>变动后余额：${money(l.balance_after)}${l.remark ? '<br/>' + l.remark : ''}</div>
      </div>`).join('') : '<div class="empty">暂无账户流水</div>';
  } catch (e) { toast(e.message); }
}

/* ---------------- 事件绑定 ---------------- */
function bind() {
  $('#btnLogout').onclick = () => logout();
  $('#btnOrders').onclick = showOrders;
  $('#btnLogs').onclick = showLogs;
  $('#btnRechargeTip').onclick = () => toast('请携现金到前台，由管理员为您充值');
  $('#btnBack').onclick = closePanel;
  $('#btnCart').onclick = () => {
    renderCartSheet();
    $('#cartMask').classList.remove('hidden');
    $('#cartSheet').classList.remove('hidden');
  };
  $('#cartMask').onclick = closeCart;
  $('#btnClearCart').onclick = () => { cart.clear(); renderDishes(); renderCheckout(); renderCartSheet(); };
  $('#btnSubmit').onclick = submitOrder;
  $('#btnEditAddress').onclick = openAddressModal;
  $('#addrClose').onclick = closeAddressModal;
  $('#addrMask').onclick = closeAddressModal;
  $('#addrSave').onclick = saveDefaultAddress;
  $('#addrInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') saveDefaultAddress(); });
}

(async function start() {
  bind();
  await initLogin();
  if (token) {
    try { await enterMain(); }
    catch (e) { logout(true); }
  }
})();
