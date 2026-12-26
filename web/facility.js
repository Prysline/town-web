import { escapeText as esc, hourMinute, money, pageHead, row, signed, time } from './ui.js';

const specs = {
  dining: { title: '榆橋食堂', list: '今日菜單', rule: '每天 00:00 換菜單。用餐後 30 分鐘才能再點餐。', verb: '用餐', price: '餐費', waiting: '用餐冷卻中', choose: '餐點',
    stats: ['looks', 'stamina', 'health', 'speed', 'power', 'arms', 'legs', 'love', 'fun', 'h'] },
  gym: { title: '榆橋健身房', list: '訓練項目', rule: '各項訓練共用冷卻時間。', verb: '訓練', price: '費用', waiting: '訓練冷卻中', choose: '訓練',
    stats: ['looks', 'stamina', 'health', 'speed', 'power', 'arms', 'legs', 'h'] },
  school: { title: '榆橋學校', list: '課程一覽', rule: '每天可上一堂課，00:00 重新計算。', verb: '上課', price: '費用', waiting: '今日已上課', choose: '課程',
    stats: ['japanese', 'math', 'science', 'social', 'english', 'music', 'art'] },
};

// Dining, the gym and the school share one flow: pick an option, confirm it, read the result.
export function createFacilities({ app, dialog, request, errorText, getPlayer, onPlayer, onLeave, onExpired }) {
  let kind;
  let facility;
  let selected;
  let classic = false;
  let busy = false;
  let pending;
  let offset = 0;
  let timer;

  const spec = () => specs[kind];
  const act = (label, action, { css = 'btn alt', index = '', disabled = false, aria = '' } = {}) =>
    `<button type="button" class="${css}" data-facility-action="${action}" data-index="${index}"${disabled ? ' disabled' : ''}${aria}>${label}</button>`;
  const waiting = () => facility.nextAt !== null && facility.nextAt > Date.now() + offset;
  const nextText = at => at - facility.now > 6 * 3600000 ? time(at).replace(/:\d{2}(?= JST)/, '') : hourMinute(at) + ' JST';

  function blocked(option) {
    if (option.stock === 0) return '已售完';
    if (waiting()) return spec().waiting;
    if (facility.cash < option.price) return '現金不足';
    if ((option.bodyCost ?? 0) > facility.bodyEnergy) return `身體差 ${option.bodyCost - facility.bodyEnergy}`;
    if ((option.mindCost ?? 0) > facility.mindEnergy) return `腦力差 ${option.mindCost - facility.mindEnergy}`;
    return '';
  }

  const names = () => new Map(getPlayer().abilities.map(ability => [ability.id, ability.name]));
  const effects = option => spec().stats.filter(id => option.abilities[id]).map(id =>
    `<span class="${option.abilities[id] < 0 ? 'neg' : ''}">${names().get(id)} ${signed(option.abilities[id])}</span>`).join('') || '—';
  // The columns that differ between the three facilities.
  const terms = option => kind === 'dining' ? [['熱量', option.calories + ' kcal'], ['剩餘', option.stock ? option.stock + ' 份' : '售完']]
    : kind === 'gym' ? [['間隔', option.intervalMinutes + ' 分'], ['身體消耗', option.bodyCost + ' 點']]
      : [['腦力消耗', option.mindCost + ' 點']];

  function table() {
    const heads = terms(facility.options[0]).map(([label]) => label);
    const pick = (option, index, reason) => act(reason || (selected === index ? '已選' : '選擇'), 'select', {
      css: `btn${selected === index ? '' : ' alt'}`, index, disabled: Boolean(reason), aria: ` aria-pressed="${selected === index}" aria-label="${reason || '選擇'}：${esc(option.name)}"`,
    });
    if (classic) {
      return `<div class="shop-scroll" tabindex="0" role="region" aria-label="經典項目表，可橫向捲動"><table class="shop-table facility-classic">
        <thead><tr><th scope="col">${spec().choose}</th>${[spec().price, ...heads, ...spec().stats.map(id => names().get(id))].map(label => `<th scope="col">${label}</th>`).join('')}</tr></thead>
        <tbody>${facility.options.map((option, index) => {
          const reason = blocked(option);
          return `<tr${selected === index ? ' class="chosen"' : ''}><th scope="row"><div class="classic-item"><span>${esc(option.name)}</span>${pick(option, index, reason)}</div></th>
            <td>${money(option.price)}</td>${terms(option).map(([, value]) => `<td>${value}</td>`).join('')}
            ${spec().stats.map(id => {
              const amount = option.abilities[id] ?? 0;
              return `<td class="${amount > 0 ? 'gain' : amount < 0 ? 'loss' : 'zero'}">${signed(amount)}</td>`;
            }).join('')}</tr>`;
        }).join('')}</tbody></table></div>`;
    }
    return `<table class="bag-table facility-table"><thead><tr><th scope="col">${spec().choose}</th><th scope="col">效果</th>
      ${heads.map(label => `<th scope="col" class="num">${label}</th>`).join('')}<th scope="col" class="num">${spec().price}</th><th scope="col" class="bag-act"><span class="sr-only">動作</span></th></tr></thead>
      <tbody>${facility.options.map((option, index) => {
        const reason = blocked(option);
        return `<tr class="bag-item${reason ? ' blocked' : ''}${selected === index ? ' chosen' : ''}"><td class="bag-name"><strong>${esc(option.name)}</strong></td>
          <td class="bag-effects">${effects(option)}</td>${terms(option).map(([, value]) => `<td class="num facility-term">${value}</td>`).join('')}
          <td class="num bag-left">${money(option.price)}<span class="mini">${terms(option).map(([, value]) => value).join(' · ')}</span></td>
          <td class="bag-act">${pick(option, index, reason)}</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  function view() {
    const energyText = kind === 'gym' ? `<span>身體能量 ${facility.bodyEnergy} / ${facility.bodyMax}</span>`
      : kind === 'school' ? `<span>腦力能量 ${facility.mindEnergy} / ${facility.mindMax}</span>` : '';
    const option = facility.options[selected];
    return `<section class="panel goods-list facility-list"><header><h2>${spec().list}</h2><div class="goods-tools">
        <div class="goods-balances"><span>現金 ${money(facility.cash)}</span>${energyText}</div>
        <div class="goods-tabs">${['一般', '經典'].map((label, i) => act(label, i ? 'classic' : 'normal', { aria: ` aria-pressed="${Boolean(i) === classic}"` })).join('')}</div></div></header>
      <p class="goods-hint${waiting() ? ' facility-wait' : ''}" role="status">${waiting() ? `${spec().waiting}。${nextText(facility.nextAt)} 後可再${spec().verb}。` : spec().rule}</p>
      ${table()}
      <footer class="facility-foot"><div><strong>${option ? esc(option.name) : spec().choose + '選擇'}</strong> <span class="muted">${option ? money(option.price) : '每次選一項'}</span></div>
      ${act(option ? `確認${spec().verb}` : '尚未選擇', 'confirm', { css: 'btn', disabled: !option || Boolean(blocked(option)) })}</footer></section>`;
  }

  function render(focus = false) {
    const active = document.activeElement?.dataset;
    const old = app.querySelector('.shop-scroll');
    const scroll = old && [old.scrollLeft, old.scrollTop];
    app.innerHTML = `<div class="goods-screen stack">${pageHead('街道設施', spec().title, '榆橋街區', act('返回街道', 'leave', { disabled: busy }))}
      ${facility ? view() : busy ? '<p role="status">正在讀取資料…</p>' : `<p class="error" role="alert">暫時無法讀取資料，請重試。</p><div>${act('重新讀取', 'retry')}</div>`}</div>`;
    const next = app.querySelector('.shop-scroll');
    if (scroll && next) next.scrollTo(...scroll);
    if (focus) {
      app.querySelector('h1').focus({ preventScroll: true });
      window.scrollTo(0, 0);
    } else if (active?.facilityAction && !dialog.open) {
      app.querySelector(`[data-facility-action="${active.facilityAction}"][data-index="${active.index ?? ''}"]:enabled`)?.focus({ preventScroll: true });
    }
    clearTimeout(timer);
    if (facility && waiting()) timer = setTimeout(() => { if (kind && !dialog.open) render(); }, Math.min(facility.nextAt - Date.now() - offset + 50, 2 ** 31 - 1));
  }

  function adopt(next) {
    facility = next;
    offset = next.now - Date.now();
  }

  async function open(target) {
    kind = target;
    facility = undefined;
    selected = undefined;
    pending = undefined;
    busy = true;
    render(true);
    const reply = await request(kind).catch(() => undefined);
    busy = false;
    if (reply?.reason === 'unauthenticated') return close(onExpired);
    if (reply?.ok) adopt(reply.facility);
    render(true);
  }

  function close(next) {
    clearTimeout(timer);
    kind = undefined;
    facility = undefined;
    if (dialog.open) dialog.close();
    next();
  }

  function show(title, tag, name, body, actions) {
    dialog.classList.add('goods-modal');
    dialog.classList.remove('item-modal');
    dialog.innerHTML = `<div class="stack goods-dialog"><header class="goods-dialog-head"><div><p class="goods-kicker">${spec().title}</p>
      <h2 tabindex="-1" id="activity-title">${title}</h2></div><span class="goods-tag">${tag}</span></header><h3>${esc(name)}</h3>${body}
      <div class="actions">${actions}</div></div>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
  }

  const waitRule = option => kind === 'dining' ? '用餐後要等 30 分鐘才能再點餐。'
    : kind === 'gym' ? `訓練後要等 ${option.intervalMinutes} 分鐘，才能再做任何訓練。` : '每天一堂，00:00 後才能再上課。';

  function confirm(message = '') {
    const option = facility.options[selected];
    const values = new Map(getPlayer().abilities.map(ability => [ability.id, ability]));
    const shift = (option.calories ?? 0) / 1000 - (option.bodyCost ?? 0) / 100;
    show('確認' + spec().verb, kind === 'dining' ? '一人一餐' : kind === 'gym' ? option.intervalMinutes + ' 分鐘' : '每日一堂', option.name,
      `<dl class="goods-terms">${row(spec().price, money(option.price))}${row('完成後現金', money(facility.cash - option.price))}
      ${option.bodyCost ? row('身體消耗', option.bodyCost + ' 點') + row('完成後身體', `${facility.bodyEnergy - option.bodyCost} / ${facility.bodyMax}`) : ''}
      ${option.mindCost ? row('腦力消耗', option.mindCost + ' 點') + row('完成後腦力', `${facility.mindEnergy - option.mindCost} / ${facility.mindMax}`) : ''}
      ${option.calories ? row('熱量', option.calories + ' kcal') : ''}${shift ? row('預計體重', `${signed(Number(shift.toFixed(2)))} 公斤`) : ''}</dl>
      <dl class="ability-grid">${spec().stats.filter(id => option.abilities[id]).map(id => {
        const { name, value } = values.get(id);
        return `<div class="${option.abilities[id] > 0 ? 'gain' : 'loss'}"><dt>${name}</dt><dd>${value} → ${value + option.abilities[id]}</dd></div>`;
      }).join('')}</dl><p class="goods-wait">${waitRule(option)}</p>${message ? `<p class="error" role="alert">${message}</p>` : ''}`,
      act('取消', 'close') + act('確認' + spec().verb, 'commit', { css: 'btn' }));
  }

  async function commit() {
    const option = facility.options[selected];
    if (!option) return;
    // A lost reply keeps its request, so trying again cannot charge twice.
    if (pending?.no !== option.no) pending = { requestId: crypto.randomUUID(), no: option.no };
    busy = true;
    dialog.querySelectorAll('button').forEach(button => { button.disabled = true; });
    const reply = await request(kind + '/use', pending).catch(() => undefined);
    busy = false;
    if (reply?.reason === 'unauthenticated') return close(onExpired);
    if (!reply || reply.reason === 'storage-unavailable') return confirm('目前無法確認結果。再按一次會沿用同一筆請求，不會重複扣款。');
    pending = undefined;
    if (!reply.ok) {
      const message = errorText(reply);
      const fresh = await request(kind).catch(() => undefined);
      if (fresh?.ok) adopt(fresh.facility);
      return confirm(message);
    }
    const { result } = reply;
    adopt(reply.facility);
    onPlayer(reply.player);
    selected = undefined;
    render();
    const left = facility.options.find(entry => entry.no === option.no)?.stock;
    const gained = Number((result.weightAfter - result.weightBefore).toFixed(1));
    show(spec().verb + '完成', '已扣現金', result.name, `<dl class="goods-terms">${row('已付' + spec().price, money(result.price))}${row('現金餘額', money(result.cashAfter))}
      ${option.calories ? row('熱量', option.calories + ' kcal') : ''}${left === undefined ? '' : row('餐點剩餘', left ? left + ' 份' : '售完')}
      ${result.bodyCost ? row('身體消耗', result.bodyCost + ' 點') : ''}${result.mindCost ? row('腦力消耗', result.mindCost + ' 點') : ''}
      ${result.bodyCost ? row('剩餘身體', `${result.bodyEnergy} / ${facility.bodyMax}`) : ''}${result.mindCost ? row('剩餘腦力', `${result.mindEnergy} / ${facility.mindMax}`) : ''}
      ${gained ? row('體重變化', signed(gained) + ' 公斤') + row('目前體重', result.weightAfter.toFixed(1) + ' 公斤') : ''}${row('下次可' + spec().verb, nextText(result.nextAt))}</dl>
      <dl class="ability-grid">${result.changes.map(change => `<div class="${change.after > change.before ? 'gain' : 'loss'}"><dt>${change.name}</dt><dd>${change.before} → ${change.after}</dd></div>`).join('')}</dl>`,
      act('返回清單', 'close') + act('返回街道', 'leave', { css: 'btn' }));
  }

  document.addEventListener('click', event => {
    const control = event.target.closest('button[data-facility-action]');
    if (!control || !kind || busy) return;
    switch (control.dataset.facilityAction) {
      case 'leave': close(onLeave); break;
      case 'retry': void open(kind); break;
      case 'normal':
      case 'classic': classic = control.dataset.facilityAction === 'classic'; render(); break;
      case 'select': {
        const index = Number(control.dataset.index);
        selected = selected === index ? undefined : index;
        render();
        break;
      }
      case 'confirm': confirm(); break;
      case 'commit': void commit(); break;
      case 'close': dialog.close(); render(); break;
    }
  });
  dialog.addEventListener('cancel', event => { if (kind && busy) event.preventDefault(); });

  return { open };
}
