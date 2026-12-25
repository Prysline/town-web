import { abilityList, energy, escapeText as esc, hourMinute, money, row, signed, time } from './ui.js';

const day = 86400000;
const itemKey = item => JSON.stringify([item.itemId, item.itemRevisionId]);
const unit = item => item.durabilityKind === 'days' ? '日' : '回';
const goodsButton = (label, action, { id = '', css = 'btn alt', disabled = false, aria = '' } = {}) =>
  `<button type="button" class="${css}" data-shop-action="${action}" data-offer="${esc(id)}"${disabled ? ' disabled' : ''}${aria}>${label}</button>`;

function duration(kind, amount) {
  if (kind === 'uses') return amount + ' 回';
  const ms = amount;
  if (ms === 0) return '0 日';
  const days = Math.floor(ms / day);
  const hours = Math.floor(ms % day / 3600000);
  const minutes = Math.floor(ms % 3600000 / 60000);
  return [days && days + ' 日', hours && hours + ' 小時', minutes && minutes + ' 分'].filter(Boolean).join(' ') || '少於 1 分鐘';
}

const icons = {
  'repair-kit': ['✦', '#b87946'], 'hand-cream': ['✿', '#668974'], 'shoe-brush': ['▥', '#64888c'],
  'wrist-wrap': ['▤', '#7b8164'], sachet: ['◇', '#9c757c'],
  'japanese-workbook': ['文', '#64888c'], 'world-history': ['史', '#7b8164'], 'desktop-computer': ['▣', '#5f7480'],
  'jump-rope': ['∩', '#b87946'], dumbbell: ['◆', '#6f6a5d'], 'rhythm-game': ['♪', '#9c757c'], 'movie-disc': ['◎', '#5f7480'],
};
const badge = (label, color = '') => `<span class="goods-tag ${color}">${label}</span>`;
const orderLine = (name, facts, cost, status = '') =>
  `<li><div><strong>${esc(name)}</strong><small>${facts}</small></div>
  <div class="order-cost"><strong>${money(cost)}</strong>${status}</div></li>`;

export function createDepartmentStore({ app, dialog, request, errorText, onCash, onPlayer, onLeave, onJobs, onExpired }) {
  let view;
  let shop;
  let inventory;
  let classic = false;
  let busy = false;
  let checkout;
  let feedback = '';
  let player;
  let clockOffset = 0;
  let abilitiesOpen;
  let pendingUse;
  let useMessage = '';
  let useError = false;
  let inventoryTimer;
  const cart = new Map();
  const nav = document.querySelector(".shop-nav");
  const clock = document.querySelector(".shop-clock");

  const selections = () => shop.offers.filter(offer => cart.has(offer.offerId));
  const estimatedTotal = () => selections().reduce((total, offer) => total + offer.unitPrice * cart.get(offer.offerId), 0);
  const holding = offer => inventory?.items.find(item => itemKey(item) === itemKey(offer));
  const heldAmount = offer => {
    const item = holding(offer);
    return (offer.durabilityKind === 'days' ? item?.remainingMs : item?.remainingUses) ?? 0;
  };
  const heldText = offer => duration(offer.durabilityKind, heldAmount(offer));
  const projectedText = offer => duration(offer.durabilityKind, heldAmount(offer) +
    current(offer) * offer.baseDurability * (offer.durabilityKind === 'days' ? day : 1));
  const added = () => new Set(selections().filter(offer => !holding(offer)).map(itemKey));
  const projectedCapacity = () => (shop.capacity.used + added().size) + " / " + shop.capacity.max;
  const current = offer => cart.get(offer.offerId) ?? 0;

  function maxQuantity(offer) {
    const reserved = added();
    const noRoom = !holding(offer) && !reserved.has(itemKey(offer)) && shop.capacity.used + reserved.size >= shop.capacity.max;
    return noRoom ? 0 : offer.maxQuantity;
  }

  function limitReason(offer, quantity, max) {
    if (!offer.stock) return '已售完';
    if (quantity > max) return '選量超出目前上限';
    if (!holding(offer) && !cart.has(offer.offerId) && shop.capacity.used + added().size >= shop.capacity.max)
      return '普通持有空間已滿';
    if (quantity < max) return '最多可選 ' + max + ' 件';
    if (max === offer.stock) return '已達庫存上限';
    if (max === Math.floor(shop.cash / offer.unitPrice)) return '現金可購量已達上限';
    return '已達目前可購上限';
  }

  function picker(offer, dense = false) {
    const quantity = current(offer);
    const max = maxQuantity(offer);
    const reason = limitReason(offer, quantity, max);
    const options = (title, disabled) => ({
      id: offer.offerId, css: 'qty-btn', disabled, aria: ` aria-label="${title} ${esc(offer.name)}"`,
    });
    return `<div class="quantity-box" role="group" aria-label="${esc(offer.name)}：${reason}" title="${reason}">
      <div class="quantity"><div class="stepper">
        ${goodsButton('−', 'minus', options('減少', quantity === 0))}
        <output>${quantity} 件</output>
        ${goodsButton('＋', 'plus', options('增加', quantity >= max))}
      </div>${goodsButton('MAX', 'max', options('選最多', quantity === max || max === 0))}</div>
      ${dense ? '' : `<small class="limit${quantity >= max ? ' reached' : ''}">${reason}</small>`}</div>`;
  }

  const effectTags = offer => offer.effects.map(effect =>
    `<span class="effect-tag${effect.amount < 0 ? ' loss' : ''}">${effect.name} ${signed(effect.amount)}</span>`).join('');
  const useTerms = offer => [offer.bodyCost ? '身體 −' + offer.bodyCost : '', offer.mindCost ? '腦力 −' + offer.mindCost : '',
    offer.calories ? `熱量 ${offer.calories} kcal` : '', offer.isMeal ? '用餐間隔 30 分' : offer.useIntervalMinutes ? `間隔 ${offer.useIntervalMinutes} 分` : ''].filter(Boolean).join(' · ');
  const itemName = offer => goodsButton(esc(offer.name), 'detail', { id: offer.offerId, css: 'goods-name' });

  function merchList() {
    const categories = new Map();
    for (const offer of shop.offers) {
      if (!categories.has(offer.categoryId)) categories.set(offer.categoryId, []);
      categories.get(offer.categoryId).push(offer);
    }
    if (!categories.size) return '<p class="panel">目前沒有上架商品。</p>';
    if (classic) {
      return `<div class="shop-scroll" tabindex="0" aria-label="經典商品表，可捲動"><table class="shop-table">
        <thead><tr>${['商品與選量', '單價', '庫存', ...player.abilities.map(ability => ability.name), '新品耐久', '使用間隔', '身體消耗', '腦力消耗', '熱量', '版本', '目前耐久', '上限（預設）', '商品說明'].map(label =>
          `<th scope="col">${label}</th>`).join('')}</tr></thead>
        ${[...categories.values()].map(offers => `<tbody>
          <tr class="shop-group"><th scope="rowgroup" colspan="${player.abilities.length + 12}"><span>${esc(offers[0].categoryName)}</span></th></tr>
          ${offers.map(offer => `<tr><th scope="row"><div class="classic-item">${itemName(offer)}${picker(offer, true)}</div></th>
            <td>${money(offer.unitPrice)}</td><td>${offer.stock || '售完'}</td>
            ${player.abilities.map(({ id }) => {
              const amount = offer.effects.find(effect => effect.id === id)?.amount ?? 0;
              return `<td class="${amount > 0 ? 'gain' : amount < 0 ? 'loss' : 'zero'}">${signed(amount)}</td>`;
            }).join('')}
            <td>${offer.baseDurability} ${unit(offer)}</td><td>${offer.useIntervalMinutes ? offer.useIntervalMinutes + ' 分' : '—'}</td>
            <td>${offer.bodyCost}</td><td>${offer.mindCost}</td><td>${offer.calories ? offer.calories + ' kcal' : '—'}</td><td>${esc(offer.itemRevisionId)}</td><td>${heldText(offer)}</td>
            <td>${offer.baseDurability * 3} ${unit(offer)}</td><td>${esc(offer.description)}</td></tr>`).join('')}
        </tbody>`).join('')}</table></div>`;
    }
    return [...categories.values()].map(offers => `<section><h3 class="shop-group">${esc(offers[0].categoryName)}</h3>
      ${offers.map(offer => {
        const [icon, color] = Object.hasOwn(icons, offer.itemId) ? icons[offer.itemId] : ['◇', '#668974'];
        return `<article class="merch"><span class="goods-icon" aria-hidden="true" style="--goods-icon:${color}">${icon}</span>
          <div class="merch-name"><h3>${itemName(offer)}</h3>
            <p class="muted">${money(offer.unitPrice)}／件 · 每件 ${offer.baseDurability} ${unit(offer)}</p>
            <div class="effect-tags">${offer.usable ? effectTags(offer) : '<span class="effect-tag none">無使用效果</span>'}<small class="muted">${useTerms(offer)}</small></div>
            ${offer.description ? `<p class="merch-desc muted">${esc(offer.description)}</p>` : ''}</div>
          <div class="merch-durability"><small>現有可用 ${heldText(offer)}</small>
            <strong>合併後 ${projectedText(offer)}</strong><small>預設上限 ${offer.baseDurability * 3} ${unit(offer)}</small></div>
          <div class="merch-pick"><small>庫存 ${offer.stock} 件</small>${picker(offer)}</div></article>`;
      }).join('')}</section>`).join('');
  }

  function summary() {
    const selected = selections();
    const items = selected.map(offer => row(esc(offer.name),
      `${current(offer)} 件 ${goodsButton('×', 'remove', {
        id: offer.offerId, css: 'qty-btn remove', aria: ` aria-label="移除 ${esc(offer.name)}"`,
      })}`)).join('');
    const total = money(estimatedTotal());
    const capacity = projectedCapacity();
    const confirmButton = goodsButton('確認已選商品', 'confirm', { css: 'btn', disabled: !selected.length });
    return `<section class="panel stack shop-summary" aria-label="已選商品">
      ${classic ? `<details><summary>已選商品 ${selected.length} 項</summary><dl>${items}</dl></details>
        <div class="classic-totals"><p>預估合計 <strong>${total}</strong></p>
        <p class="goods-small muted">預計持有 ${capacity} · 新增 ${added().size} 種</p></div>`
        : `<h3>已選商品</h3>${items ? `<dl>${items}</dl>` : '<p class="muted">購物清單目前是空的。</p>'}
          <dl>${row('預估合計', total)}${row('預計普通持有', capacity)}</dl>
          <p class="goods-small muted">預計新增 ${added().size} 種。同款同版本補購共用一格。</p>`}
      ${confirmButton}
    </section>`;
  }

  function viewShop() {
    const badges = `<span>現金 ${money(shop.cash)}</span><span>普通持有 ${shop.capacity.used} / ${shop.capacity.max}</span><span>00:00 換貨</span>`;
    const tabs = ['一般', '經典'].map((label, i) => goodsButton(label, i ? 'classic' : 'compact', {
      aria: ` aria-pressed="${Boolean(i) === classic}"`,
    })).join('');
    return `<div class="goods-layout${classic ? ' classic' : ''}">
      <section class="panel goods-list"><header><h2>商品清單</h2><div class="goods-tools"><div class="goods-balances">${badges}</div><div class="goods-tabs">${tabs}</div></div></header>
        ${classic ? '<p class="goods-hint">品名可看詳情。表格可橫向捲動。</p>' : ''}
        ${merchList()}</section>${summary()}
    </div>`;
  }

  const now = () => Date.now() + clockOffset;
  const costs = item => [['身體', item.bodyCost, player.bodyEnergy], ['腦力', item.mindCost, player.mindEnergy]]
    .filter(([, cost]) => cost).map(([label, cost, energy]) => ({ label, cost, short: Math.max(0, cost - energy) }));

  function blocked(item) {
    if (!item.usable) return { text: '無效果' };
    if (item.expiresAt && item.expiresAt <= now()) return { text: '已過期' };
    if (item.nextUseAt > now()) return { text: hourMinute(Math.ceil(item.nextUseAt / 60000) * 60000) + ' 可用' };
    const lack = costs(item).find(cost => cost.short);
    return lack && { text: `${lack.label}差 ${lack.short}`, low: true };
  }

  function remainingShort(item) {
    if (item.durabilityKind === 'uses') return item.remainingUses + ' 回';
    const ms = Math.max(0, item.expiresAt - now());
    if (ms >= day) return Math.floor(ms / day) + ' 日';
    return ms >= 3600000 ? Math.floor(ms / 3600000) + ' 小時' : Math.ceil(ms / 60000) + ' 分';
  }

  function versionLabel(item) {
    const twins = inventory.items.filter(other => other.itemId === item.itemId);
    if (twins.length < 2) return '';
    return twins.some(other => other.definitionOrder > item.definitionOrder) ? '舊版' : '新版';
  }

  const saleValue = item => Math.floor(item.unitValue * (item.durabilityKind === 'uses' ? item.remainingUses : Math.max(0, (item.expiresAt - now()) / day)));

  const bodyRows = item => (item.calories ? row('熱量', `${item.calories} kcal（體重 +${item.calories / 1000} 公斤）`) : '')
    + item.effects.filter(effect => effect.id === 'weight' || effect.id === 'height')
      .map(effect => row(effect.name, signed(effect.amount) + (effect.id === 'weight' ? ' 公斤' : ' 公分'))).join('')
    + (item.isMeal ? row('用餐間隔', '30 分鐘') : '')
    + item.effects.filter(effect => effect.id === 'cure').map(effect => row(effect.name, signed(effect.amount))).join('');

  // Medicine for another illness is spent without helping, so the dialog says so before use.
  function cureNote(item) {
    const cure = item.effects.find(effect => effect.id === 'cure');
    const { illness } = player.health;
    if (!cure) return '';
    if (!illness) return '<p class="notice">目前沒有生病，不需要治療。</p>';
    return !cure.illnesses || cure.illnesses.includes(illness) ? ''
      : `<p class="notice warn">目前是${illness}，這種藥沒有療效，使用後仍會消耗。</p>`;
  }

  // Only the abilities that change. Calories, weight and height are listed with the terms above.
  function abilityChanges(item, text) {
    if (!item.usable) return '<p class="muted goods-small">沒有使用效果，只能賣出。</p>';
    const changes = player.abilities.flatMap(({ id, name, value }) => {
      const amount = item.effects.find(effect => effect.id === id)?.amount;
      return amount ? `<div class="${amount > 0 ? 'gain' : 'loss'}"><dt>${name}</dt><dd>${text(value, amount)}</dd></div>` : [];
    });
    return changes.length ? `<h3>能力變化</h3><p class="muted goods-small">使用一次的結果。</p><dl class="ability-grid">${changes.join('')}</dl>` : '';
  }

  function holdingDetail(index) {
    const item = inventory.items[index];
    const reason = blocked(item);
    const energyRow = (label, cost, have, short) => row(label, cost ? `${cost}（${short ? '差 ' + short : '現有 ' + have}）` : '—');
    showDialog(esc(item.name), `${item.description ? `<p class="muted">${esc(item.description)}</p>` : ''}
      <dl class="goods-terms">${row('剩餘', duration(item.durabilityKind, item.remainingUses ?? Math.max(0, item.expiresAt - now())))}${row('售價', money(saleValue(item)))}
      ${row('使用間隔', item.useIntervalMinutes ? item.useIntervalMinutes + ' 分鐘' : '—')}${row(item.expiresAt ? '到期' : '購入', time(item.expiresAt ?? item.acquiredAt).replace(/:\d{2}(?= JST)/, ''))}
      ${energyRow('身體消耗', item.bodyCost, player.bodyEnergy, Math.max(0, item.bodyCost - player.bodyEnergy))}${energyRow('腦力消耗', item.mindCost, player.mindEnergy, Math.max(0, item.mindCost - player.mindEnergy))}${bodyRows(item)}${row('版本', esc(item.itemRevisionId))}</dl>
      ${cureNote(item)}${abilityChanges(item, (value, amount) => `${value} → ${value + amount}`)}`,
      `<button type="button" class="btn alt" data-shop-action="close">關閉</button>
       <button type="button" class="btn alt" data-shop-action="sell" data-index="${index}">全部賣出，得 ${money(saleValue(item))}</button>
       <button type="button" class="btn" data-shop-action="use" data-index="${index}"${reason ? ' disabled' : ''}>${reason ? reason.text : '使用'}</button>`,
      { subtitle: '持有物 ／ ' + esc(item.categoryName), tag: versionLabel(item) ? badge(versionLabel(item)) : '', detail: true });
  }

  function holdingRow(item, index) {
    const reason = blocked(item);
    const version = versionLabel(item);
    const effects = item.effects.map(effect =>
      `<span class="${effect.amount < 0 ? 'neg' : ''}">${effect.name} ${signed(effect.amount)}</span>`).join('') + (item.calories ? `<span>${item.calories} kcal</span>` : '');
    const spent = costs(item);
    return `<tr class="bag-item${reason ? ' blocked' : ''}">
      <td class="bag-name"><button type="button" data-shop-action="pick" data-index="${index}" aria-haspopup="dialog">${esc(item.name)}</button><span class="kind">${esc(item.categoryName)}</span>${version ? `<span class="kind version">${version}</span>` : ''}</td>
      <td class="bag-effects">${spent.map(x => `<span class="mini${x.short ? ' low' : ''}">${x.label} −${x.cost}</span>`).join('')}${effects || '—'}</td>
      <td class="bag-cost">${spent.map(x => `<span class="${x.short ? 'low' : ''}">${x.label} ${x.cost}</span>`).join('　') || '—'}</td>
      <td class="num bag-gap">${item.isMeal || item.useIntervalMinutes ? Math.max(item.useIntervalMinutes, item.isMeal ? 30 : 0) + ' 分' : '—'}</td>
      <td class="num bag-left">${remainingShort(item)}<span class="mini">售 ${money(saleValue(item))}</span></td><td class="num bag-price">${money(saleValue(item))}</td>
      <td class="bag-act">${reason ? `<span class="why${reason.low ? ' low' : ''}">${reason.text}</span>`
        : `<button type="button" class="btn" data-shop-action="use" data-index="${index}" aria-label="使用${esc(item.name)}">使用</button>`}</td></tr>`;
  }

  function viewInventory() {
    return `<div class="bag"><section class="panel bag-list">
      <p class="bag-status${useError ? ' error' : ''}" role="status">${useMessage || '<span class="muted">點品名可看詳情、能力變化或出售。</span>'}</p>
      ${inventory.items.length ? `<table class="bag-table"><thead><tr><th scope="col">物品</th><th scope="col">效果</th><th scope="col">消耗能量</th>
        <th scope="col" class="num">間隔</th><th scope="col" class="num">剩餘</th><th scope="col" class="num">售價</th><th scope="col" class="bag-act"><span class="sr-only">動作</span></th></tr></thead>
        <tbody>${inventory.items.map(holdingRow).join('')}</tbody></table>`
        : `<div class="bag-empty stack"><p>目前沒有持有物。可以到榆橋百貨購買。</p><div>${goodsButton('前往百貨', 'browse', { css: 'btn' })}</div></div>`}
      </section><aside class="panel bag-side"><div class="bag-meters">${energy('身體能量', player.bodyEnergy, player.bodyMax)}${energy('腦力能量', player.mindEnergy, player.mindMax)}</div>
      <details class="abilities"${abilitiesOpen ?? window.innerWidth > 1020 ? ' open' : ''}><summary>能力值</summary>${abilityList(player.abilities)}</details></aside></div>`;
  }

  // Redraw when the next interval or term ends, so the action column stays true while the page is open.
  function scheduleInventory() {
    clearTimeout(inventoryTimer);
    if (view !== 'holdings' || !inventory) return;
    const next = Math.min(...inventory.items.flatMap(item => [item.nextUseAt, item.expiresAt]).filter(at => at > now()));
    if (Number.isFinite(next)) inventoryTimer = setTimeout(() => {
      if (view === 'holdings' && !busy) render();
      else scheduleInventory();
    }, Math.min(next - now() + 50, 60000));
  }

  async function act(index, kind) {
    const item = inventory.items[index];
    if (!item) return;
    const key = kind + itemKey(item);
    // A lost reply keeps its request, so trying again cannot spend or sell the item twice.
    if (pendingUse?.key !== key) pendingUse = { key, requestId: crypto.randomUUID() };
    busy = true;
    let reply;
    try {
      reply = await request('inventory/' + kind, { requestId: pendingUse.requestId, itemId: item.itemId, itemRevisionId: item.itemRevisionId });
    } catch {
      reply = undefined;
    }
    busy = false;
    if (reply?.reason === 'unauthenticated') return leave(onExpired);
    useError = !reply?.ok;
    if (!reply || reply.reason === 'storage-unavailable') {
      useMessage = '目前無法確認結果。再按一次會沿用同一筆請求，不會重複處理。';
    } else {
      pendingUse = undefined;
      if (reply.ok && kind === 'sell') {
        const { sale } = reply;
        adopt(reply);
        useMessage = `<strong>已賣出${esc(sale.name)}</strong><span>現金 +${money(sale.amount)}</span><span>現有 ${money(sale.cashAfter)}</span>`;
      } else if (reply.ok) {
        const { use: result } = reply;
        adopt(reply);
        const parts = [...(result.cures ?? []).map(cure => cure.effective
          ? `${cure.name} ${signed(cure.amount)}，回街道後更新狀況` : `${cure.name}：不對症，沒有療效`),
          ...result.changes.map(change => `${change.name} ${change.before} → ${change.after}`),
          result.weightAfter !== result.weightBefore ? `體重 ${result.weightBefore.toFixed(1)} → ${result.weightAfter.toFixed(1)} 公斤` : '',
          result.heightAfter !== result.heightBefore ? `身高 ${result.heightBefore} → ${result.heightAfter} 公分` : '',
          result.bodyCost ? '身體 −' + result.bodyCost : '', result.mindCost ? '腦力 −' + result.mindCost : '',
          result.remainingUses === 0 ? '已用完' : ''].filter(Boolean);
        useMessage = `<strong>已使用${esc(result.name)}</strong>${parts.map(part => `<span>${part}</span>`).join('')}`;
      } else {
        useMessage = errorText(reply);
        const latest = await request('inventory').catch(() => undefined);
        if (latest?.ok) adopt(latest);
      }
    }
    render();
    const names = app.querySelectorAll('.bag-name button');
    (names[Math.min(index, names.length - 1)] ?? app.querySelector('h1')).focus({ preventScroll: true });
  }

  function adopt(reply) {
    inventory = reply.inventory;
    player = reply.player;
    clockOffset = inventory.now - Date.now();
    onPlayer(player);
  }

  function render(focusHeading = false) {
    const active = document.activeElement?.dataset;
    const oldTable = app.querySelector('.shop-scroll');
    const oldScroll = oldTable ? [oldTable.scrollLeft, oldTable.scrollTop] : null;
    const expanded = app.querySelector('.shop-summary details')?.open;
    abilitiesOpen = app.querySelector('.bag .abilities')?.open;
    const currentData = view === 'shop' ? shop : inventory;
    nav.hidden = false;
    nav.querySelector('[data-shop-action="nav-shop"]').toggleAttribute('aria-current', false);
    if (view === 'shop') nav.querySelector('[data-shop-action="nav-shop"]').setAttribute('aria-current', 'page');
    clock.hidden = !currentData;
    clock.textContent = currentData ? time(currentData.now).replace(/:\d{2}(?= JST)/, '') : '';
    app.innerHTML = `<div class="goods-screen stack">
      <div class="goods-title${view === 'shop' ? '' : ' bag-title'}">${view === 'shop'
        ? `<div><p class="goods-kicker">百貨</p><h1 tabindex="-1">${esc(shop?.name ?? '榆橋百貨')}</h1><p class="muted">雨榆町 ／ 榆橋街區</p></div>`
        : `<h1 tabindex="-1">持有物${inventory ? ` <small class="muted">${inventory.capacity.used} / ${inventory.capacity.max}</small>` : ''}</h1>`}
      <div class="actions">${view === 'shop' ? goodsButton('持有物', 'holdings', { disabled: busy })
        : shop ? goodsButton('返回百貨', 'browse', { disabled: busy }) : ''}
      ${goodsButton('返回街道', 'leave', { disabled: busy })}</div></div>
      ${feedback ? `<p class="error" role="alert">${feedback}</p>` : ''}
      ${busy ? '<p role="status">正在讀取資料…</p>' : !currentData ? goodsButton('重新讀取', 'retry')
        : view === 'shop' ? viewShop() : viewInventory()}
    </div>`;
    scheduleInventory();
    const nextScroll = app.querySelector('.shop-scroll');
    if (oldScroll && nextScroll) nextScroll.scrollTo(...oldScroll);
    if (expanded && app.querySelector('.shop-summary details')) app.querySelector('.shop-summary details').open = true;
    if (focusHeading) {
      app.querySelector('h1').focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
    else if (active?.index && !dialog.open) {
      const same = `[data-index="${CSS.escape(active.index)}"]`;
      (app.querySelector(`[data-shop-action="${CSS.escape(active.shopAction)}"]${same}`) ?? app.querySelector(same))?.focus({ preventScroll: true });
    }
    else if (active?.shopAction && !dialog.open) {
      const offer = `[data-offer="${CSS.escape(active.offer ?? '')}"]`;
      const action = `[data-shop-action="${CSS.escape(active.shopAction)}"]`;
      const control = app.querySelector(action + offer + ':enabled')
        ?? app.querySelector('.quantity button' + offer + ':enabled');
      control?.focus({ preventScroll: true });
    }
  }

  function leave(action) {
    nav.hidden = true;
    clock.hidden = true;
    view = undefined;
    shop = undefined;
    inventory = undefined;
    checkout = undefined;
    cart.clear();
    classic = false;
    feedback = '';
    clearTimeout(inventoryTimer);
    abilitiesOpen = undefined;
    pendingUse = undefined;
    useMessage = '';
    if (dialog.open) dialog.close();
    action();
  }

  async function open(target) {
    if (busy || checkout) return;
    view = target;
    feedback = '';
    useMessage = '';
    useError = false;
    busy = true;
    render(true);
    try {
      const replies = await Promise.all([request('inventory'), ...(view === 'shop' ? [request('shop')] : [])]);
      if (replies.some(reply => reply.reason === 'unauthenticated')) {
        leave(onExpired);
        return;
      }
      if (replies.some(reply => !reply.ok)) throw Error('unavailable');
      adopt(replies[0]);
      if (view === 'shop') {
        if (shop && shop.batchId !== replies[1].shop.batchId) replaceShelf(replies[1].shop);
        else shop = replies[1].shop;
      }
      onCash((shop && view === 'shop' ? shop : inventory).cash);
    } catch {
      feedback = '暫時無法讀取資料，請重試。';
      if (target === 'shop') shop = undefined;
      else inventory = undefined;
    } finally {
      busy = false;
      if (view) render();
    }
  }

  function showDialog(title, body, actions, { subtitle = '榆橋百貨', tag = '', detail = false } = {}) {
    dialog.classList.add('goods-modal');
    dialog.classList.toggle('item-modal', detail);
    dialog.innerHTML = `<div class="stack goods-dialog"><header class="goods-dialog-head"><div>
      <p class="goods-kicker">${subtitle}</p><h2 tabindex="-1" id="activity-title">${title}</h2></div>${tag}</header>
      ${body}<div class="actions">${actions}</div></div>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
  }

  function detail(offer) {
    showDialog(esc(offer.name), `${offer.description ? `<p class="muted">${esc(offer.description)}</p>` : ''}
      <dl class="goods-terms">${row('單價', money(offer.unitPrice))}${row('庫存', offer.stock ? offer.stock + ' 件' : '已售完')}
      ${row('每件新品耐久', offer.baseDurability + ' ' + unit(offer))}${row('現有可用', heldText(offer))}
      ${row('預設耐久上限', offer.baseDurability * 3 + ' ' + unit(offer))}${row('版本', esc(offer.itemRevisionId))}
      ${row('使用間隔', offer.useIntervalMinutes ? offer.useIntervalMinutes + ' 分鐘' : '—')}${row('身體能量消耗', offer.bodyCost + ' 點')}
      ${row('腦力能量消耗', offer.mindCost + ' 點')}${bodyRows(offer)}</dl>
      ${abilityChanges(offer, (value, amount) => signed(amount))}`,
      goodsButton('回商品清單', 'close'), { subtitle: '榆橋百貨 ／ ' + esc(offer.categoryName), detail: true });
  }

  function confirm(message = '') {
    const total = checkout ? checkout.total : estimatedTotal();
    const lines = selections().map(offer => orderLine(offer.name,
      `${current(offer)} 件 × ${money(offer.unitPrice)} · 合併後 ${projectedText(offer)}`,
      offer.unitPrice * current(offer))).join('');
    const after = shop.cash - total;
    showDialog('確認購買', `
      ${message ? `<p class="error" role="alert">${message}</p>` : ''}
      <ul class="goods-order">${lines}</ul><div class="goods-payment"><strong>整筆付款方式</strong><span>現金</span></div>
      <p class="muted goods-small">目前現金 ${money(shop.cash)} · ${after >= 0
        ? '預計剩 ' + money(after) : '預估差 ' + money(-after) + '，送出時依實際庫存重算。'}</p>
      <dl>${row('合計', money(total))}${row('預計普通持有品項', projectedCapacity())}</dl>`,
    goodsButton('繼續挑選', 'close', { disabled: Boolean(checkout) })
      + goodsButton(busy ? '處理中…' : checkout ? '查詢並重試' : '確認購買', 'pay', { css: 'btn', disabled: busy }),
    { tag: badge('現金付款') });
  }

  function showReceipt(reply) {
    const receipt = reply.receipt;
    const lines = receipt?.lines ?? reply.lines;
    const partial = receipt?.outcome === 'partial';
    const title = !receipt ? '商品已售完' : partial ? '部分商品成交' : '購買完成';
    const original = lines.reduce((sum, line) => sum + line.requestedQuantity * line.unitPrice, 0);
    const items = lines.map(line => orderLine(line.name,
      `預選 ${line.requestedQuantity} 件 · 實購 ${line.purchasedQuantity} 件${line.missingQuantity
        ? ' · 缺貨 ' + line.missingQuantity + ' 件' : ''}`, line.total,
      !line.purchasedQuantity ? badge('已售完', 'bad') : line.missingQuantity ? badge('庫存下降', 'warm') : badge('已成交'))).join('');
    const cashAfter = receipt?.cashAfter ?? shop.cash;
    showDialog(title, `<ul class="goods-order">${items}</ul><dl>${row('原選合計', money(original))}
      ${row('付款來源', '現金')}${row('本次實扣', money(receipt?.total ?? 0))}${row('現金餘額', money(cashAfter))}
      ${cashAfter !== shop.cash ? row('目前現金', money(shop.cash)) : ''}
      ${row('目前普通持有品項', inventory.capacity.used + ' / ' + inventory.capacity.max)}</dl>
      ${partial ? '<p class="goods-warning">僅扣實際買到的商品。可繼續選購並查看最新庫存。</p>' : ''}`,
    goodsButton('查看持有物', 'holdings') + goodsButton('繼續選購', 'close')
      + goodsButton('回街道', 'leave', { css: 'btn' }),
    { tag: receipt ? partial ? badge('庫存有變', 'warm') : badge('已成交') : badge('零成交', 'bad') });
  }

  function replaceShelf(next) {
    const quantities = new Map(selections().map(offer => [itemKey(offer), current(offer)]));
    shop = next;
    cart.clear();
    for (const offer of shop.offers) {
      const quantity = quantities.get(itemKey(offer));
      if (quantity) cart.set(offer.offerId, quantity);
    }
    feedback = '貨架已換新。原清單只保留仍上架的相同版本，請核對後重新確認。';
  }

  function checkoutMessage(reply) {
    const problems = [];
    const { cash, capacity, durability } = reply.shortfalls;
    if (cash) problems.push(`現金差 ${money(cash)}`);
    if (capacity) problems.push(`普通持有空間差 ${capacity} 種`);
    for (const id of durability) {
      const offer = shop.offers.find(offer => offer.offerId === id);
      if (offer) problems.push(esc(offer.name) + '超出耐久上限');
    }
    const missing = reply.lines.filter(line => line.missingQuantity > 0)
      .map(line => esc(line.name) + '缺貨 ' + line.missingQuantity + ' 件');
    return '結帳暫停，未扣款，選量已保留。' + [...problems, ...missing].join('、') + '。';
  }

  async function pay() {
    if (busy || (!checkout && !cart.size)) return;
    checkout ??= {
      total: estimatedTotal(),
      order: { requestId: crypto.randomUUID(), batchId: shop.batchId,
        lines: selections().map(offer => ({ offerId: offer.offerId, quantity: current(offer) })) },
    };
    busy = true;
    confirm();
    let reply;
    try {
      reply = await request('shop/checkout', checkout.order);
      if (reply.reason === 'storage-unavailable') throw Error('unavailable');
    } catch {
      busy = false;
      confirm('目前無法確認交易結果。請以同一筆請求重試。');
      return;
    }
    if (reply.reason === 'unauthenticated') {
      busy = false;
      leave(onExpired);
      return;
    }
    checkout = undefined;
    feedback = '';
    if (reply.ok) {
      shop = reply.shop;
      inventory = reply.inventory;
      cart.clear();
    } else if (reply.reason === 'stale-shelf') {
      replaceShelf(reply.shop);
    } else if (reply.reason === 'checkout-paused') {
      shop = reply.shop;
      feedback = checkoutMessage(reply);
    } else {
      feedback = '結帳未完成，請重新讀取貨架再確認。';
    }
    if (!reply.ok && reply.shop) {
      try {
        const latest = await request('inventory');
        if (latest.ok) inventory = latest.inventory;
      } catch {
        // Refreshed shelf and the original selection remain available.
      }
    }
    busy = false;
    onCash(shop.cash);
    dialog.close();
    render(true);
    if (reply.ok) showReceipt(reply);
  }

  dialog.addEventListener('close', () => {
    if (!dialog.open) dialog.classList.remove('goods-modal', 'item-modal');
  });

  dialog.addEventListener('cancel', event => {
    if (view && (busy || checkout)) event.preventDefault();
  });

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-shop-action]');
    if (!view || !button || busy) return;
    const { shopAction: action, offer: id } = button.dataset;
    if (checkout && action !== 'pay') return;
    const index = Number(button.dataset.index);
    const item = id ? shop?.offers.find(offer => offer.offerId === id) : undefined;
    switch (action) {
      case 'leave': dialog.classList.remove('goods-modal', 'item-modal'); leave(onLeave); break;
      case 'jobs': leave(onJobs); break;
      case 'nav-shop':
        if (view !== 'shop') void open('shop');
        break;
      case 'holdings':
        if (dialog.open) dialog.close();
        void open('holdings');
        break;
      case 'retry': void open(view); break;
      case 'use':
      case 'sell': dialog.close(); void act(index, action); break;
      case 'pick': holdingDetail(index); break;
      case 'browse': void open('shop'); break;
      case 'classic':
      case 'compact': classic = action === 'classic'; render(); break;
      case 'detail': detail(item); break;
      case 'close': dialog.close(); break;
      case 'confirm': confirm(); break;
      case 'pay': void pay(); break;
      case 'remove': cart.delete(id); render(); break;
      case 'minus':
      case 'plus':
      case 'max': {
        const quantity = action === 'minus' ? current(item) - 1
          : action === 'max' ? maxQuantity(item) : Math.min(current(item) + 1, maxQuantity(item));
        if (quantity > 0) cart.set(id, quantity);
        else cart.delete(id);
        render();
        break;
      }
    }
  });

  return { open };
}
