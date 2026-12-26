import { escapeText as esc, hourMinute, minuteTime, money, number, pageHead, row } from './ui.js';
import { healthRows, workWarning } from './health.js';

// Every open facility. The street map only names an action, so the list still works when the map cannot load.
const places = {
  jobs: { label: '職業介紹所', image: 'job-office.png', text: '就職、轉職，查看各職業的條件。' },
  shop: { label: '榆橋百貨', image: 'department.png', text: '購買日用品、食物和藥品，每天換一批商品。' },
  bank: { label: '榆橋銀行', image: 'bank.png', text: '存款、提款、定存、匯款和貸款。' },
  dining: { label: '榆橋食堂', image: 'dining.png', text: '用餐填飽肚子，每 30 分鐘可吃一次。' },
  gym: { label: '榆橋健身房', image: 'gym.png', text: '花費現金和身體能量，提升身體能力。' },
  school: { label: '榆橋學校', image: 'school.png', text: '花費現金和腦力能量，提升頭腦能力，每天一堂。' },
  hospital: { label: '榆橋醫院', image: 'hospital.png', text: '診斷、治病，也能打預防針。' },
};
const levelStep = 100;
const masterLevel = 15;

const noteIcon = '<svg viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="10" fill="#f0c878" stroke="#b98a35"/><path d="M11 5v7.2" stroke="#332b18" stroke-width="2.4" stroke-linecap="round"/><circle cx="11" cy="16.2" r="1.5" fill="#332b18"/></svg>';
const act = (label, action, css = 'btn alt') => `<button type="button" class="${css}" data-action="${action}">${label}</button>`;
const gauge = (label, value, max, css = '') => `<div class="gauge ${css}"><div><span>${label}</span><b>${value} / ${max}</b></div>
  <div class="track" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="${max}" aria-valuenow="${value}"><i style="width:${max > 0 ? Math.max(0, Math.min(100, 100 * value / max)) : 0}%"></i></div></div>`;
const energyGauge = (label, value, max, css) => gauge(label, value, max, css + (value < max * .2 ? ' low' : ''));
const abilityGroups = abilities => `<div class="groups">${[...Map.groupBy(abilities, ability => ability.group)].map(([group, members]) =>
  `<div><h3>${group}</h3><dl>${members.map(({ name, value }) => row(name, value)).join('')}</dl></div>`).join('')}</div>`;

export function createHome({ app, dialog, getPlayer, getStreet, serverNow, onVisit }) {
  let selected;
  let mainShown;
  // A touch laptop has both, so each press decides for itself. Only the first hint has to guess.
  let pointer = matchMedia('(hover: none)').matches ? 'touch' : 'mouse';
  const touching = () => pointer !== 'mouse' && pointer !== 'keyboard';

  function jobProgress(player) {
    const gained = player.experience - player.job.level * levelStep;
    return { gained, next: levelStep - gained, toMaster: masterLevel * levelStep - player.experience };
  }

  function mainAction() {
    const player = getPlayer();
    if (player.phase === 'work-result') return act('查看出勤結果', 'receipt', 'btn');
    if (player.health.illness && !player.health.work) return act('前往醫院', 'hospital', 'btn');
    if (!player.job) return act('找工作', 'jobs', 'btn');
    return player.nextWorkAt > serverNow()
      ? act(`前往工作<small>${hourMinute(player.nextWorkAt)} 後可出勤</small>`, 'work')
      : act('前往工作', 'work', 'btn');
  }

  function news(returned) {
    const { health, job, lastWork } = getPlayer();
    const lines = returned ? ['已回到雨榆町。'] : [];
    const warning = workWarning(health);
    if (warning) lines.push(warning);
    if (lastWork) {
      const at = minuteTime(lastWork.workedAt);
      const [today] = minuteTime(serverNow()).split(' ');
      lines.push(`${at.startsWith(today + ' ') ? hourMinute(lastWork.workedAt) : at} 出勤，${lastWork.earnings > 0
        ? `${lastWork.earnings > lastWork.bonus ? '薪資' : '獎金'} ${money(lastWork.earnings)}已入帳。` : '本次未發薪。'}`);
    } else if (!job) lines.push('歡迎入住。先到職業介紹所找一份工作吧。');
    return `<div class="news${warning ? ' warn' : ''}" role="status"${lines.length ? '' : ' hidden'}>${lines.map(line => `<p>${line}</p>`).join('')}</div>`;
  }

  function status(returned) {
    const player = getPlayer();
    const { job } = player;
    mainShown = mainAction();
    return `<section class="panel status" aria-label="角色狀態">
      <div class="s-who"><div class="who"><img src="/assets/avatar.png" alt=""><div>
        <h2><button type="button" class="state-link" data-action="person" aria-haspopup="dialog">${esc(player.name)}</button></h2>
        <p class="muted">${job ? `${esc(job.name)}　<span>等級 ${job.level}</span>　<span>再 ${jobProgress(player).next} 經驗升級</span>` : '學生'}</p></div></div>
        <dl class="lines">${row('現金', money(player.cash))}${row('活存', money(player.bank))}${player.term > 0 ? row('定存', money(player.term)) : ''}${row('總資產', money(player.assets))}</dl></div>
      <div class="s-body"><div class="gauges">${energyGauge('身體能量', player.bodyEnergy, player.bodyMax, 'body')}${energyGauge('腦力能量', player.mindEnergy, player.mindMax, 'mind')}</div>
        ${healthRows(player)}</div>
      <div class="s-acts"><div class="acts"><span class="main-act">${mainShown}</span>${act('持有物', 'holdings')}${player.phase === 'street' ? act('更新狀態', 'refresh') : ''}</div>
        ${player.phase === 'street' ? '<p class="fine refresh-note" tabindex="-1"></p>' : ''}${news(returned)}</div>
    </section>`;
  }

  function map(open) {
    const street = getStreet();
    const cells = street?.cells.flatMap(line => line.map(id => {
      const tile = street.tiles[id];
      const place = places[tile.action];
      const image = `<img src="/assets/${esc(tile.image)}" alt="" draggable="false">`;
      return place ? `<button type="button" class="tile building" data-place="${tile.action}" aria-label="${place.label}。${place.text}">${image}</button>`
        : `<span class="tile">${image}</span>`;
    })).join('');
    return `<section class="panel map" aria-label="榆橋街區地圖">
      ${street ? `<div class="note">${noteIcon}<p role="status"></p><button type="button" class="btn" data-go hidden>進入</button></div>
        <div class="tiles" style="grid-template-columns:repeat(${street.columns},minmax(0,1fr))">${cells}</div>`
        : `<div class="map-error"><p>地圖暫時無法載入，可以先用下方清單進入設施。</p>${act('重試', 'retry-map')}</div>`}
      <details class="places"${open ? ' open' : ''}><summary>設施清單（${Object.keys(places).length}）</summary><ul>${Object.entries(places).map(([id, place]) =>
        `<li><button type="button" data-action="${id}"><img src="/assets/${place.image}" alt="">${place.label}</button></li>`).join('')}</ul></details>
    </section>`;
  }

  function view(returned) {
    selected = undefined;
    // Refreshing redraws the page, so keep what the player had opened.
    const listOpen = app.querySelector('.map-error') ? undefined : app.querySelector('.places')?.open;
    const abilitiesOpen = app.querySelector('.more')?.open ?? true;
    return `${pageHead('街道', '榆橋街區', '雨榆町')}<p class="error" role="alert" hidden></p>
      <div class="home${touching() ? ' touch' : ''}">${status(returned)}${map(!getStreet() || (listOpen ?? touching()))}
      <details class="panel more"${abilitiesOpen ? ' open' : ''}><summary>能力值</summary>${abilityGroups(getPlayer().abilities)}</details></div>`;
  }

  function showNote(id, chosen = false) {
    const note = app.querySelector('.note');
    if (!note) return;
    const place = places[id];
    note.querySelector('p').innerHTML = place ? `<strong>${place.label}</strong>${place.text}`
      : touching() ? '點一下建築看說明，再按「進入」。' : '把游標移到建築上會顯示說明，點一下就進入。';
    note.querySelector('[data-go]').hidden = !chosen;
  }

  function choose(id) {
    selected = id;
    app.querySelectorAll('.building').forEach(tile => tile.classList.toggle('chosen', tile.dataset.place === id));
    showNote(id, Boolean(id));
  }

  // A cell is about 23 px wide on a phone, so a near miss picks the closest building.
  function nearest(event) {
    const [found] = [...app.querySelectorAll('.building')].map(tile => {
      const box = tile.getBoundingClientRect();
      return { id: tile.dataset.place, away: Math.hypot(event.clientX - box.x - box.width / 2, event.clientY - box.y - box.height / 2), reach: Math.max(24, box.width * .7) };
    }).sort((a, b) => a.away - b.away);
    return found && found.away <= found.reach ? found.id : undefined;
  }

  document.addEventListener('pointerdown', event => { pointer = event.pointerType || 'mouse'; }, true);
  document.addEventListener('keydown', () => { pointer = 'keyboard'; }, true);
  app.addEventListener('click', event => {
    if (event.target.closest('[data-go]')) return selected && onVisit(selected);
    if (!event.target.closest('.tiles')) return;
    if (touching()) return choose(nearest(event));
    const building = event.target.closest('.building');
    if (building) onVisit(building.dataset.place);
  });
  app.addEventListener('pointerover', event => {
    const building = event.target.closest('.building');
    if (event.pointerType !== 'mouse' || !building) return;
    pointer = 'mouse';
    choose();
    showNote(building.dataset.place);
  });
  app.addEventListener('pointerout', event => {
    if (event.pointerType === 'mouse' && event.target.closest('.building') && !selected) showNote();
  });
  app.addEventListener('focusin', event => {
    const building = event.target.closest('.building');
    if (building && pointer === 'keyboard') {
      choose();
      showNote(building.dataset.place);
    }
  });
  app.addEventListener('focusout', event => { if (event.target.closest('.building') && !selected) showNote(); });

  // Called every second or minute. Returns how long the page stays true.
  function update() {
    const player = getPlayer();
    const now = serverNow();
    const main = mainAction();
    if (main !== mainShown) {
      const slot = app.querySelector('.main-act');
      const focused = slot.contains(document.activeElement);
      slot.innerHTML = mainShown = main;
      if (focused) slot.querySelector('button').focus({ preventScroll: true });
    }
    const control = app.querySelector('[data-action="refresh"]');
    const wait = control ? Math.ceil((player.nextActionAt - now) / 1000) : 0;
    if (control) {
      control.disabled = wait > 0;
      control.innerHTML = '更新狀態' + (wait > 0 ? `<small>${wait} 秒後</small>` : '');
      const text = `上次更新 ${hourMinute(player.accessedAt)}　每 30 秒恢復 1 點能量`;
      const note = app.querySelector('.refresh-note');
      if (note.textContent !== text) note.textContent = text;
    }
    return wait > 0 ? 1000 : Math.min(60_000 - now % 60_000, player.nextWorkAt > now ? player.nextWorkAt - now : Infinity) + 50;
  }

  function openPerson() {
    const player = getPlayer();
    const { job } = player;
    let work = `<div class="jobless"><p>尚未就職</p>${act('前往職業介紹所', 'jobs', 'btn')}</div>`;
    if (job) {
      const { gained, toMaster } = jobProgress(player);
      work = `<p class="job-name"><b>${esc(job.name)}</b><span>等級 ${job.level}</span></p>${gauge('本級經驗', gained, levelStep)}
        <dl class="facts">${row('距離精通', toMaster > 0 ? `${number(toMaster)} 經驗` : '已精通')}${row('每次薪資', money(job.wage))}
        ${row('下次發薪', `再出勤 ${job.untilPay} 次`)}${row('消耗', `身體 ${job.bodyCost} 腦力 ${job.mindCost}`)}
        ${row('出勤次數', `${number(player.attendance)} 次`)}${row('最近精通', player.mastered ? esc(player.mastered) : '尚無')}</dl>`;
    }
    dialog.className = 'person';
    dialog.innerHTML = `<header><img src="/assets/avatar.png" alt=""><div><p class="goods-kicker">居民資料</p><h2 id="activity-title" tabindex="-1">${esc(player.name)}</h2></div></header>
      <section><h3>職業</h3>${work}</section>
      <section><h3>能力值</h3>${abilityGroups(player.abilities)}</section>
      <section><h3>體格</h3><dl class="facts">${row('身高', `${player.heightCm} 公分`)}${row('體重', `${player.weightKg.toFixed(1)} 公斤`)}${row('體型', player.health.build)}${row('BMI', player.bmi)}</dl></section>
      <div class="actions">${act('關閉', 'close')}</div>`;
    dialog.showModal();
    dialog.scrollTop = 0;
    dialog.querySelector('h2').focus({ preventScroll: true });
  }
  dialog.addEventListener('close', () => {
    if (dialog.open || !dialog.classList.contains('person')) return;
    dialog.classList.remove('person');
    app.querySelector('[data-action="person"]')?.focus({ preventScroll: true });
  });

  return { view, showNote, update, openPerson };
}
