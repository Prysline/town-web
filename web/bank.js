import { escapeText as esc, money, number, pageHead, row } from './ui.js';

const tabs = { ordinary: '普通存款', term: '超級定存', transfer: '玩家匯款', loan: '住宅貸款', ledger: '通帳' };
const titles = { in: '存款', out: '提款', open: '開立超級定存', break: '全額解約', send: '匯款', borrow: '借入住宅貸款', payoff: '一次清償' };
const flows = {
  open: '現金 → 超級定存', break: '超級定存 → 現金', send: '普通存款 → 對方普通存款', borrow: '撥入普通存款', payoff: '從普通存款扣除',
};
const entryNames = {
  in: '現金存入', out: '提款', open: '開立定存', break: '定存解約', borrow: '住宅貸款撥款', payoff: '貸款一次清償', interest: '利息', repay: '貸款每日扣款',
};
const million = 1_000_000;
const reserves = [10_000, 100_000, 500_000, million, 5 * million, 10 * million];
const entryDay = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit' });

export function createBank({ app, dialog, request, errorText, onPlayer, onLeave, onExpired }) {
  let active = false;
  let bank;
  let tab;
  let busy = false;
  let filter = 'all';
  let periods = 12;
  let review;
  let notice = '';
  let pending;

  const act = (label, action, { css = 'btn alt', value = '', disabled = false, aria = '' } = {}) =>
    `<button type="button" class="${css}" data-bank-action="${action}" data-value="${value}"${disabled ? ' disabled' : ''}${aria}>${label}</button>`;
  const amountField = (label, unit = '元') =>
    `<label>${label}<span class="bank-input"><input name="amount" inputmode="numeric" autocomplete="off" aria-label="${label}"><span>${unit}</span></span></label>`;
  const submit = (label, disabled = false) => `<div class="actions"><button type="submit" class="btn"${disabled ? ' disabled' : ''}>${label}</button></div>`;
  const balances = () => `<dl class="bank-balances">${[['現金', bank.cash], ['普通存款', bank.savings], ['超級定存', bank.term]]
    .map(([label, value]) => `<div><dt>${label}</dt><dd>${money(value)}</dd></div>`).join('')}</dl>`;

  function quote(op, text) {
    if (!text.trim()) return { text: '輸入金額後顯示操作後餘額。' };
    const amount = /^\d+$/.test(text.trim()) ? Number(text) : 0;
    if (!Number.isSafeInteger(amount) || amount <= 0) return { error: '請填寫正整數金額。' };
    if (amount > (op === 'in' ? bank.cash : bank.savings)) return { error: op === 'in' ? '現金不足。' : '普通存款不足。' };
    const shift = op === 'in' ? amount : -amount;
    return { amount, text: `${titles[op]}後：現金 ${money(bank.cash - shift)}、普通存款 ${money(bank.savings + shift)}。` };
  }

  function unitNote(text) {
    const units = /^\d+$/.test(text.trim()) ? Number(text) : 0;
    return units > 0 && Number.isSafeInteger(units * million) ? `已填入 ${number(units)} 單位，共 ${money(units * million)}。每日利息 1%。`
      : '每單位 1,000,000 元，由現金支付。每日利息 1%。';
  }

  const pages = {
    ordinary() {
      const keep = reserves.filter(amount => amount < bank.cash);
      const form = (op, label, shortcuts) => `<form data-bank-op="${op}"><h3>${titles[op]}</h3>${amountField(label)}<div class="bank-shortcuts">${shortcuts}</div>
        <p class="bank-estimate muted" aria-live="polite">${quote(op, '').text}</p>${submit(titles[op], true)}</form>`;
      return `<div class="bank-cards">${form('in', '存款金額', act('存入全部現金', 'fill', { value: bank.cash, disabled: bank.cash <= 0 }) +
        `<select data-bank-reserve aria-label="保留指定現金"${keep.length ? '' : ' disabled'}><option value="">保留指定現金</option>
          ${keep.map(amount => `<option value="${amount}">保留 ${amount / 10_000} 萬元</option>`).join('')}</select>`)}
        ${form('out', '提款金額', act('提領全部普通存款', 'fill', { value: bank.savings, disabled: bank.savings <= 0 }))}</div>`;
    },
    term() {
      const most = Math.floor(bank.cash / million);
      return `<div class="bank-cards"><form data-bank-op="open"><h3>開立定存</h3>${amountField('存入單位', '百萬元')}
        <div class="bank-shortcuts">${act('定存最大可存額', 'fill', { value: most, disabled: !most })}</div>
        <p class="muted bank-units" aria-live="polite">${unitNote('')}</p>${submit(most ? '確認開立前明細' : '可用現金不足', !most)}</form>
        <form data-bank-op="break"><h3>全額解約</h3><dl>${row('退回現金', money(bank.term))}</dl><p class="muted">現有定存全數退回現金。</p>
        ${submit(bank.term ? '查看解約明細' : '沒有定存', !bank.term)}</form></div>`;
    },
    transfer: () => `<form class="bank-form" data-bank-op="send"><p class="muted">款項由普通存款扣除。確認前請核對收款角色與金額。</p>
      <label>收款角色名稱<input name="recipient" maxlength="24" autocomplete="off" required></label>${amountField('匯款金額')}${submit('核對收款人與金額')}</form>`,
    loan() {
      if (bank.loan) {
        return `<form class="bank-form" data-bank-op="payoff"><dl>${row('每日扣款', money(bank.loan.daily))}${row('剩餘期數', bank.loan.left + ' 期')}
          ${row('一次清償金額', money(bank.loan.daily * bank.loan.left))}</dl><p class="muted">每天第一次回到街道時，從普通存款扣一期。</p>${submit('查看清償明細')}</form>`;
      }
      const { principal, plans } = bank.quote;
      const plan = plans.find(entry => entry.periods === periods);
      return `<form class="bank-form" data-bank-op="borrow"><p class="muted">額度依職業、經驗、出勤和存款計算。還清前不能再借。</p>
        <dl>${row('可借額度', money(principal))}</dl>
        <label>償還期數<select data-bank-periods>${plans.map(entry => `<option value="${entry.periods}"${entry.periods === periods ? ' selected' : ''}>${entry.periods} 期</option>`).join('')}</select></label>
        <dl>${row('每日扣款', money(plan.daily))}${row('預估總還款', money(plan.daily * plan.periods))}</dl>${submit(principal ? '查看借款明細' : '目前沒有可借額度', !principal)}</form>`;
    },
    ledger() {
      const entries = bank.entries.filter(entry => filter === 'all' || entry.account === filter);
      const name = entry => entry.kind === 'send' ? `匯款給 ${esc(entry.party)}` : entry.kind === 'receive' ? `${esc(entry.party)} 匯入` : entryNames[entry.kind];
      return `<div class="bank-shortcuts" role="group" aria-label="帳戶篩選">${[['all', '全部'], ['ordinary', '普通存款'], ['term', '超級定存']]
        .map(([value, label]) => act(label, 'filter', { css: `btn${filter === value ? '' : ' alt'}`, value, aria: ` aria-pressed="${filter === value}"` })).join('')}<span class="muted">最近 100 筆</span></div>
        ${entries.length ? `<div class="bank-table" tabindex="0" role="region" aria-label="通帳明細"><table><thead><tr>${['日期', '摘要', '入帳', '支出', '餘額'].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
        <tbody>${entries.map(entry => `<tr><td>${entryDay.format(entry.at)}</td><td>${name(entry)} <small class="muted">${tabs[entry.account]}</small></td>
          <td class="num">${entry.delta > 0 ? money(entry.delta) : '—'}</td><td class="num">${entry.delta < 0 ? money(-entry.delta) : '—'}</td><td class="num">${money(entry.balance)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="muted">目前沒有紀錄。</p>'}`;
    },
  };

  function render(focus) {
    app.innerHTML = `<div class="goods-screen stack bank-page">${pageHead('街道設施', '榆橋銀行', '榆橋街區', act('返回街道', 'leave', { disabled: busy }))}
      ${bank ? `<section class="panel">${balances()}</section>
        <nav class="bank-shortcuts" aria-label="銀行服務">${Object.entries(tabs).map(([id, label]) =>
          act(label, 'tab', { css: `btn${id === tab ? '' : ' alt'}`, value: id, aria: id === tab ? ' aria-current="page"' : '' })).join('')}</nav>
        <section class="panel bank-service"><h2>${tabs[tab]}</h2>${notice ? `<p class="notice" id="bank-notice" role="status">${notice}</p>` : ''}${pages[tab]()}<p class="error" role="alert" hidden></p></section>`
      : busy ? '<p role="status">正在讀取資料…</p>' : `<p class="error" role="alert">暫時無法讀取資料，請重試。</p><div>${act('重新讀取', 'retry')}</div>`}</div>`;
    if (focus) app.querySelector(focus)?.focus({ preventScroll: true });
  }

  function fail(message) {
    const box = app.querySelector('.bank-service > .error');
    box.textContent = message;
    box.hidden = !message;
  }

  async function open() {
    active = true;
    bank = undefined;
    tab = 'ordinary';
    notice = '';
    pending = undefined;
    busy = true;
    render('h1');
    const reply = await request('bank').catch(() => undefined);
    busy = false;
    if (reply?.reason === 'unauthenticated') return close(onExpired);
    if (reply?.ok) bank = reply.bank;
    render('h1');
    window.scrollTo(0, 0);
  }

  function close(next) {
    active = false;
    bank = undefined;
    if (dialog.open) dialog.close();
    next();
  }

  function show(title, body, actions) {
    dialog.classList.add('goods-modal');
    dialog.classList.remove('item-modal');
    dialog.innerHTML = `<div class="stack goods-dialog"><header class="goods-dialog-head"><div><p class="goods-kicker">榆橋銀行</p>
      <h2 tabindex="-1" id="activity-title">${title}</h2></div></header>${body}<div class="actions">${actions}</div></div>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
  }

  function confirm(message = '') {
    const { op, amount, recipient, plan } = review;
    show(op === 'send' ? '確認收款人' : '確認' + titles[op], `<dl class="bank-review">${recipient ? row('收款角色', esc(recipient)) : ''}${row('款項流向', flows[op])}
      ${row('金額', money(amount))}${plan ? row('每日扣款 × 期數', `${money(plan.daily)} × ${plan.periods}`) : ''}</dl>
      ${message ? `<p class="error" role="alert">${message}</p>` : ''}`,
      act('取消', 'close') + act('確認' + titles[op], 'commit', { css: 'btn' }));
  }

  // Returns the reply, or nothing when the outcome is unknown and the same request should be sent again.
  async function send(order) {
    const key = JSON.stringify(order);
    if (pending?.key !== key) pending = { key, requestId: crypto.randomUUID() };
    busy = true;
    const surface = dialog.open ? dialog : app;
    const controls = [...surface.querySelectorAll('button, input, select')].filter(control => !control.disabled);
    controls.forEach(control => { control.disabled = true; });
    const reply = await request('bank/use', { requestId: pending.requestId, ...order }).catch(() => undefined);
    busy = false;
    controls.forEach(control => { control.disabled = false; });
    if (!reply || reply.reason === 'storage-unavailable') return undefined;
    pending = undefined;
    if (reply.reason === 'unauthenticated') close(onExpired);
    else if (reply.ok) {
      bank = reply.bank;
      onPlayer(reply.player);
    } else {
      const fresh = await request('bank').catch(() => undefined);
      if (fresh?.ok) bank = fresh.bank;
    }
    return reply;
  }
  const unknown = '目前無法確認結果。再按一次會沿用同一筆請求，不會重複扣款。';

  async function quick(op, amount) {
    const reply = await send({ op, amount });
    if (!active) return;
    if (!reply) return fail(unknown);
    if (!reply.ok) return fail(errorText(reply));
    notice = `已${op === 'in' ? '存入' : '提領'} ${money(amount)}，已記入通帳。`;
    render(`[data-bank-op=${op}] input`);
    app.querySelector(`[data-bank-op=${op}] input`).setAttribute('aria-describedby', 'bank-notice');
  }

  async function commit() {
    const { op, amount, recipient, plan } = review;
    const reply = await send({ op, amount, ...(recipient ? { recipient } : {}), ...(plan ? { periods: plan.periods } : {}) });
    if (!active) return;
    if (!reply) return confirm(unknown);
    if (!reply.ok) {
      if (reply.reason !== 'amount-changed') return confirm(errorText(reply));
      dialog.close();
      render('h1');
      return fail(errorText(reply));
    }
    render();
    show(titles[op] + '完成', `<p class="bank-receipt"><strong>${money(amount)}</strong><small class="muted">已記入通帳</small></p>${balances()}`,
      act('返回銀行', 'close') + act('返回街道', 'leave', { css: 'btn' }));
  }

  function refresh(form) {
    const op = form.dataset.bankOp;
    if (op === 'open') form.querySelector('.bank-units').textContent = unitNote(form.elements.amount.value);
    if (op !== 'in' && op !== 'out') return;
    const { error, text, amount } = quote(op, form.elements.amount.value);
    const estimate = form.querySelector('.bank-estimate');
    estimate.textContent = error ?? text;
    estimate.className = 'bank-estimate ' + (error ? 'error' : 'muted');
    form.querySelector('[type=submit]').disabled = !amount;
  }

  document.addEventListener('click', event => {
    const control = event.target.closest('button[data-bank-action]');
    if (!control || !active || busy) return;
    const { bankAction, value } = control.dataset;
    switch (bankAction) {
      case 'leave': close(onLeave); break;
      case 'retry': void open(); break;
      case 'tab':
        tab = value;
        notice = '';
        render(`[data-bank-action=tab][data-value=${value}]`);
        break;
      case 'filter':
        filter = value;
        render(`[data-bank-action=filter][data-value=${value}]`);
        break;
      case 'fill': {
        const { form } = control;
        form.elements.amount.value = value;
        refresh(form);
        break;
      }
      case 'commit': void commit(); break;
      case 'close': dialog.close(); break;
    }
  });
  app.addEventListener('input', event => {
    const form = event.target.closest('form[data-bank-op]');
    if (active && form && event.target.name === 'amount') refresh(form);
  });
  app.addEventListener('change', event => {
    if (!active || !bank) return;
    if (event.target.matches('[data-bank-periods]')) {
      periods = Number(event.target.value);
      render('[data-bank-periods]');
    } else if (event.target.matches('[data-bank-reserve]') && event.target.value) {
      const { form } = event.target;
      form.elements.amount.value = bank.cash - Number(event.target.value);
      event.target.value = '';
      refresh(form);
    }
  });
  app.addEventListener('submit', event => {
    const form = event.target.closest('form[data-bank-op]');
    if (!form || !active) return;
    event.preventDefault();
    if (busy) return;
    fail('');
    const op = form.dataset.bankOp;
    const typed = form.elements.amount?.value.trim() ?? '';
    if (op === 'in' || op === 'out') {
      const { amount } = quote(op, typed);
      if (amount) void quick(op, amount);
      return;
    }
    const plan = op === 'borrow' ? bank.quote.plans.find(entry => entry.periods === periods) : undefined;
    const amount = op === 'break' ? bank.term : op === 'payoff' ? bank.loan.daily * bank.loan.left : plan ? bank.quote.principal
      : /^\d+$/.test(typed) ? Number(typed) * (op === 'open' ? million : 1) : 0;
    if (!Number.isSafeInteger(amount) || amount <= 0) return fail('請填寫正整數金額。');
    if (op === 'open' && amount > bank.cash) return fail('現金不足。');
    if ((op === 'send' || op === 'payoff') && amount > bank.savings) return fail('普通存款不足。');
    review = { op, amount, plan, recipient: form.elements.recipient?.value.trim() };
    confirm();
  });
  dialog.addEventListener('cancel', event => { if (active && busy) event.preventDefault(); });

  return { open };
}
