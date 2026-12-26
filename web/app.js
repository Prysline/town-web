import { button, escapeText, money, row, time, topBar } from './ui.js';
import { createBank } from './bank.js';
import { createFacilities } from './facility.js';
import { createHealth, stateText, workText, workWarning } from './health.js';
import { createHome } from './home.js';
import { createJobOffice } from './jobs.js';
import { createDepartmentStore } from './shop.js';

const app = document.querySelector('#app');
const dialog = document.querySelector('#activity');
const errors = {
  'invalid-request': '角色名稱限 1–24 字，不含空白、逗號或角括號。密碼限 6–128 字。',
  'invalid-credentials': '角色名稱或密碼有誤。',
  'name-taken': '這個角色名稱已有人使用。',
  'invalid-phase': '目前的遊玩狀態已變更。請重新整理後繼續。',
  'job-required': '請先到職業介紹所就任。',
  'bmi-mismatch': '體格指數不符合條件。',
  'job-unqualified': '還不符合就職條件。',
  'ability-low': '能力未達這份工作的門檻。',
  'body-energy-low': '身體能量不足。',
  'mind-energy-low': '腦力能量不足。',
  'illness-severe': '病情太重，治好後才能工作。',
  'condition-worst': '身體狀況極差，暫時不能工作。',
  'action-cooldown': '進街後請稍候再操作。',
  'work-cooldown': '距離上次出勤未滿十分鐘。',
  'item-cooldown': '使用間隔還沒到。',
  'item-expired': '這件物品已過期。',
  'item-not-held': '已經沒有這件物品。',
  'dining-cooldown': '剛用過餐。',
  'gym-cooldown': '訓練冷卻中。',
  'school-cooldown': '今天已上過課。',
  'cash-low': '現金不足。',
  'savings-low': '普通存款不足。',
  'invalid-amount': '金額不符合規定。',
  'amount-changed': '金額已變動，請重新確認。',
  'loan-active': '還清目前的貸款後才能再借。',
  'recipient-unknown': '找不到這個收款角色。',
  'recipient-self': '不能匯款給自己。',
  'sold-out': '這道餐點已售完。',
  'not-offered': '今天沒有供應這個項目。',
  'item-no-effect': '這件物品沒有使用效果。',
  'storage-unavailable': '暫時無法存取居民紀錄。',
  'roll-unavailable': '暫時無法建立角色，請稍後再試。',
};

let street;
let player;
let register = false;
let pending = false;
let workRequestId;
let clockOffset = 0;
let homeTimer;

function setPlayer(next) {
  player = next;
  if (next) clockOffset = next.now - Date.now();
}
const errorText = reply => (errors[reply.reason] ?? '操作暫時無法完成。')
  + (reply.retryAt ? ' ' + time(reply.retryAt) + ' 後可再試。' : '');

const jobName = () => player.job ? escapeText(player.job.name) : '學生';
const errorBox = '<p class="error" role="alert" hidden></p>';

function lobby() {
  const title = player ? escapeText(player.name) + '，歡迎入住'
    : register ? '建立角色' : '走進雨榆町';
  const contents = player
    ? `<dl>${row('職業', jobName())}${row('現金', money(player.cash))}</dl>${errorBox}
      <div class="actions">${button('進入雨榆町', 'enter')}${button('登出', 'logout', 'alt')}</div>`
    : `<p class="muted">${register ? '登記雨榆町的新居民。' : '登入接續遊玩，或登記新角色。'}</p>
      <form class="stack">
        <label>角色名稱<input name="name" autocomplete="username" required></label>
        <label>密碼<input name="password" type="password" autocomplete="${register ? 'new-password' : 'current-password'}" required minlength="6" maxlength="128"></label>
        ${register ? '<label>性別<select name="sex"><option value="f">女</option><option value="m">男</option></select></label>' : ''}
        ${errorBox}
        <div class="actions"><button class="btn" type="submit">${register ? '建立角色' : '登入'}</button>
        ${button(register ? '返回登入' : '建立新角色', 'toggle-form', 'alt')}</div>
      </form>`;
  return `<section class="hero"><div class="hero-visual"><img src="/assets/entrance.png" alt=""><h1>雨榆町</h1></div>
    <div class="hero-content stack"><h2 tabindex="-1">${title}</h2>${contents}</div></section>`;
}

const serverNow = () => Date.now() + clockOffset;

// Keeps the clock and the countdowns on the street page true. Any other page ends it.
function tick() {
  clearTimeout(homeTimer);
  if (!app.querySelector('.home')) return;
  topBar('leave', serverNow());
  homeTimer = setTimeout(tick, home.update());
}

function openActivity(action) {
  dialog.className = '';
  const result = player.lastWork;
  let content;
  if (player.phase === 'work-result' || action === 'receipt') {
    content = `<h2 id="activity-title" tabindex="-1">出勤完成</h2>
      <p class="notice">${[result.levelUp ? `升到 ${result.level} 級，每次薪資 ${money(result.wage)}。` : '', result.bonus > 0 ? `獎金 ${money(result.bonus)}。` : '', result.mastered ? `已精通${escapeText(result.jobName)}。` : '',
        result.earnings > result.bonus ? '薪資已入帳。' : result.bonus > 0 ? '薪資尚未到發薪次數。' : '本次未發薪。'].join('')}請回城繼續遊玩。</p>
      <dl>${row('出勤時間', time(result.workedAt))}${row('本次收入', money(result.earnings))}
      ${result.experienceGained < 0 ? row('失去經驗', -result.experienceGained) : row('獲得經驗', result.experienceGained)}${row('身體／腦力消耗', result.bodyCost + '／' + result.mindCost)}
      ${row('下次可工作', time(result.nextWorkAt))}</dl>${errorBox}
      <div class="actions">${button('回到雨榆町', 'return')}${button('關閉', 'close', 'alt')}${button('登出', 'logout', 'alt')}</div>`;
  } else {
    const { health } = player;
    content = `<h2 id="activity-title" tabindex="-1">${jobName()}</h2>
      <dl>${row('每次薪資', money(player.job.wage))}${row('下次發薪', `再出勤 ${player.job.untilPay} 次`)}
      ${row('身體能量', `${player.bodyEnergy}（消耗 ${player.job.bodyCost}）`)}${row('腦力能量', `${player.mindEnergy}（消耗 ${player.job.mindCost}）`)}
      ${row('身體狀況', stateText(health))}${row('出勤經驗', workText(health))}
      ${player.nextWorkAt ? row('下次可工作', time(player.nextWorkAt)) : ''}</dl>
      ${errorBox}${health.work ? '' : `<p class="notice warn">${workWarning(health)}</p>`}<div class="actions">${health.work ? button('開始工作', 'submit-work', 'pay')
        : health.illness ? button('前往醫院', 'hospital') : button('前往食堂', 'dining')}${button('取消', 'close', 'alt')}</div>`;
  }
  dialog.innerHTML = `<div class="stack">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.querySelector('h2').focus();
}

function render({ returned = false, focus = true } = {}) {
  if (dialog.open) dialog.close();
  app.removeAttribute('aria-busy');
  const onStreet = player && player.phase !== 'new';
  app.innerHTML = onStreet ? home.view(returned) : lobby();
  if (onStreet) home.showNote();
  else topBar();
  if (player?.phase === 'work-result') openActivity('receipt');
  else if (focus) app.querySelector('h1[tabindex], h2[tabindex]')?.focus();
  tick();
}

async function request(endpoint, data) {
  const response = await fetch('/api/' + endpoint, data === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return response.json();
}

async function perform(endpoint, data) {
  if (pending) return;
  const surface = dialog.open ? dialog : app;
  const controls = [...surface.querySelectorAll('button, input, select')].filter(control => !control.disabled);
  const previousFocus = document.activeElement;
  const error = surface.querySelector('.error[role="alert"]');
  error.hidden = true;
  pending = true;
  controls.forEach(control => { control.disabled = true; });
  surface.setAttribute('aria-busy', 'true');
  try {
    const reply = await request(endpoint, data);
    if (endpoint === 'work' && reply.reason !== 'storage-unavailable') workRequestId = undefined;
    if (reply.ok) {
      if (endpoint === 'logout') {
        workRequestId = undefined;
        register = false;
      }
      setPlayer(reply.player);
      render({ returned: endpoint === 'return', focus: endpoint !== 'refresh' });
      if (endpoint === 'refresh') app.querySelector('.refresh-note')?.focus({ preventScroll: true });
    } else if (reply.reason === 'unauthenticated') {
      player = undefined;
      workRequestId = undefined;
      register = false;
      render();
      const loginError = app.querySelector('[role="alert"]');
      loginError.textContent = '登入已失效，請重新登入以讀取居民紀錄。';
      loginError.hidden = false;
    } else {
      error.textContent = errorText(reply);
      error.hidden = false;
    }
  } catch {
    error.textContent = '連線中斷。恢復連線後可重試同一操作。';
    error.hidden = false;
  } finally {
    pending = false;
    surface.removeAttribute('aria-busy');
    controls.forEach(control => { control.disabled = false; });
    tick();
    if (!error.hidden && previousFocus.isConnected) previousFocus.focus();
  }
}

app.addEventListener('submit', event => {
  if (event.target.dataset.bankOp) return;
  event.preventDefault();
  void perform(register ? 'register' : 'login', Object.fromEntries(new FormData(event.target)));
});

dialog.addEventListener('cancel', event => {
  if (pending) event.preventDefault();
});

// Opens a facility or the player's items from the street. An unread work result comes first.
function visit(place) {
  if (pending) return;
  if (player.phase === 'work-result') return openActivity('receipt');
  if (place === 'hospital') return health.openHospital();
  if (dialog.open) dialog.close();
  topBar();
  if (place === 'jobs') void jobOffice.open();
  else if (place === 'bank') void bank.open();
  else void (place === 'shop' || place === 'holdings' ? departmentStore : facilities).open(place);
}

// The store handles this bar on its own pages.
document.querySelector('.shop-nav').addEventListener('click', event => {
  const place = { 'nav-shop': 'shop', jobs: 'jobs' }[event.target.dataset.shopAction];
  if (place && app.querySelector('.home')) visit(place);
});

document.addEventListener('click', event => {
  const action = event.target.closest('button[data-action]')?.dataset.action;
  if (!action || pending) return;
  switch (action) {
    case 'toggle-form':
      register = !register;
      render();
      break;
    case 'reload': location.reload(); break;
    case 'enter': void perform('enter', {}); break;
    case 'refresh': void perform('refresh', {}); break;
    case 'logout': void perform('logout', {}); break;
    case 'shop':
    case 'holdings':
    case 'dining':
    case 'gym':
    case 'school':
    case 'jobs':
    case 'bank':
    case 'hospital': visit(action); break;
    case 'retry-map': void retryMap(); break;
    case 'person': home.openPerson(); break;
    case 'health': health.openState(); break;
    case 'treat': void health.treat(); break;
    case 'work':
    case 'receipt': openActivity(action); break;
    case 'submit-work':
      workRequestId ??= crypto.randomUUID();
      void perform('work', { requestId: workRequestId });
      break;
    case 'close': dialog.close(); break;
    case 'return': void perform('return', {}); break;
  }
});

const home = createHome({ app, dialog, getPlayer: () => player, getStreet: () => street, serverNow, onVisit: visit });

const departmentStore = createDepartmentStore({
  app, dialog, request,
  errorText,
  getPlayer: () => player,
  onCash(cash) {
    player.assets += cash - player.cash;
    player.cash = cash;
  },
  onPlayer: setPlayer,
  onLeave: returnToStreet,
  onJobs: () => void jobOffice.open(),
  onExpired: expired,
});

const facilities = createFacilities({
  app, dialog, request, errorText, getPlayer: () => player, onPlayer: setPlayer, onLeave: returnToStreet, onExpired: expired,
});

const jobOffice = createJobOffice({
  app, dialog, request, errorText, getPlayer: () => player, onPlayer: setPlayer, onLeave: returnToStreet, onExpired: expired,
});

const bank = createBank({ app, dialog, request, errorText, onPlayer: setPlayer, onLeave: returnToStreet, onExpired: expired });

const health = createHealth({
  dialog, request, errorText, getPlayer: () => player, onPlayer: setPlayer, onStreet: () => render({ focus: false }), onExpired: expired,
  setPending(value) { pending = value; },
});

async function returnToStreet() {
  // Returning to the street refreshes it, like the source main page. An interval still running is not an error.
  pending = true;
  const reply = await request('refresh', {}).catch(() => undefined);
  pending = false;
  if (reply?.reason === 'unauthenticated') return expired();
  if (reply?.ok) setPlayer(reply.player);
  render();
}

function expired() {
  player = undefined;
  workRequestId = undefined;
  register = false;
  render();
  const alert = app.querySelector('[role="alert"]');
  alert.textContent = '登入已失效，請重新登入以讀取居民紀錄。';
  alert.hidden = false;
}

const loadMap = () => fetch('/assets/street.json').then(response => {
  if (response.ok) return response.json();
}).catch(() => undefined);

async function retryMap() {
  pending = true;
  street = await loadMap();
  pending = false;
  render({ focus: false });
  app.querySelector(street ? '.places summary' : '[data-action="retry-map"]').focus({ preventScroll: true });
}

try {
  const [map, reply] = await Promise.all([loadMap(), request('player')]);
  street = map;
  if (reply.ok) setPlayer(reply.player);
  else if (reply.reason !== 'unauthenticated') throw new Error(reply.reason);
  render({ focus: false });
} catch {
  app.removeAttribute('aria-busy');
  app.innerHTML = `<div class="panel stack"><p class="error" role="alert">暫時無法讀取居民紀錄。</p>
    <div>${button('重新載入', 'reload')}</div></div>`;
}
