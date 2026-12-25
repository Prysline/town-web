import { escapeText as esc, money, row } from './ui.js';

const pageSize = 20;
const sexes = { m: '男', f: '女' };
const title = job => esc(job.name) + '*'.repeat(job.rank - 1);
const cycle = job => job.payEvery === 1 ? '每次出勤' : `每 ${job.payEvery} 次出勤`;
const range = job => job.bmiMax ? `${job.bmiMin ?? 0}–${job.bmiMax}` : job.bmiMin ? `≥${job.bmiMin}` : '';

// The employment office: search the directory, compare the conditions, then take a job.
export function createJobOffice({ app, dialog, request, errorText, getPlayer, onPlayer, onLeave, onExpired }) {
  let directory;
  let byName;
  let active = false;
  let busy = false;
  let classic = false;
  let query = '';
  let eligible = false;
  let anchor;
  let branch = false;
  let page = 0;
  let last = 0;

  const act = (label, action, { css = 'btn alt', value = '', disabled = false, aria = '' } = {}) =>
    `<button type="button" class="${css}" data-job-action="${action}" data-value="${value}"${disabled ? ' disabled' : ''}${aria}>${label}</button>`;
  const root = job => {
    while (job.masteredJob) job = byName.get(job.masteredJob);
    return job.no;
  };

  function checks(job) {
    const { person, mastered } = directory;
    const failed = new Set(job.unmet);
    const list = getPlayer().abilities.filter(({ id }) => job.requires[id] > 0).map(({ id, name, value }) =>
      ({ label: name, needed: `≥${job.requires[id]}`, actual: value, pass: !failed.has(id), numeric: true }));
    if (range(job)) list.push({ label: '體格指數', needed: range(job), actual: person.bmi, pass: !failed.has('bmi'), mismatch: '體格不符' });
    if (job.heightMin) list.push({ label: '身高', needed: `≥${job.heightMin} cm`, actual: `${person.heightCm} cm`, pass: !failed.has('height'), numeric: true });
    if (job.sex) list.push({ label: '性別', needed: sexes[job.sex], actual: sexes[person.sex], pass: !failed.has('sex'), mismatch: '性別不符' });
    if (job.masteredJob) list.push({ label: '前置職業', needed: `精通${job.masteredJob}`, actual: mastered ? `精通${mastered}` : '尚未精通', pass: !failed.has('mastered'), prior: true });
    return list;
  }

  function status(job) {
    if (job.no === directory.current) return { tone: 'current', text: '目前執業' };
    const missing = checks(job).filter(check => !check.pass);
    if (!missing.length) return { tone: 'eligible', text: '可就職' };
    const others = missing.filter(check => !check.prior);
    if (!others.length) return { tone: 'prior', text: '需精通' + esc(job.masteredJob) };
    const numbers = others.filter(check => check.numeric);
    const labels = numbers.length > 1 ? ['數值不足'] : numbers.map(check => `${check.label} ${check.needed}`);
    return { tone: 'blocked', text: [...labels, ...others.map(check => check.mismatch).filter(Boolean)].join('、') };
  }

  function rows(list) {
    const { abilities } = getPlayer();
    const { person } = directory;
    const cells = values => values.map(value => `<td>${value}</td>`).join('');
    const name = job => `<th scope="row">${act(title(job), 'detail', { css: 'job-link', value: job.no, aria: ' aria-haspopup="dialog"' })}</th>`;
    if (!classic) {
      return `<thead><tr><th scope="col">職業</th><th scope="col">每次薪資</th><th scope="col">發薪週期</th><th scope="col">資格</th></tr></thead>
        <tbody>${list.map(({ job, state }) => `<tr class="job-${state.tone}">${name(job)}${cells([money(job.wage), cycle(job)])}<td class="job-status">${state.text}</td></tr>`).join('')}</tbody>`;
    }
    return `<thead><tr><th scope="col" rowspan="2">職業</th><th colspan="17">所需能力</th><th colspan="3">條件</th>
        ${['每次薪資', '獎金', '發薪週期', '身體<br>消耗', '腦力<br>消耗'].map(label => `<th scope="col" rowspan="2">${label}</th>`).join('')}</tr>
      <tr>${[...abilities.map(ability => ability.name), '體格指數', '性別', '身高'].map(label => `<th scope="col">${label}</th>`).join('')}</tr>
      <tr class="job-reference"><th scope="row">${esc(getPlayer().name)}目前的能力</th>${cells([...abilities.map(ability => ability.value), person.bmi, sexes[person.sex], person.heightCm, '—', '—', '—', '—', '—'])}</tr></thead>
      <tbody>${list.map(({ job, state }) => `<tr class="job-${state.tone}">${name(job)}${cells([
        ...abilities.map(({ id }) => job.requires[id] || ''), range(job), sexes[job.sex] ?? '', job.heightMin ? job.heightMin + ' 以上' : '',
        money(job.wage), '×' + job.bonus, job.payEvery === 1 ? '日領' : cycle(job), job.bodyCost, job.mindCost])}</tr>`).join('')}</tbody>`;
  }

  // Only the list is redrawn while typing, so the search box keeps its focus.
  function draw() {
    const wanted = query.trim().normalize('NFKC').toLowerCase();
    const home = branch && anchor ? root(anchor) : undefined;
    const matches = directory.list.map(job => ({ job, state: status(job) })).filter(({ job, state }) =>
      (!eligible || ['eligible', 'current'].includes(state.tone)) && (home === undefined || root(job) === home) &&
      job.name.normalize('NFKC').toLowerCase().includes(wanted));
    last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
    page = Math.min(page, last);
    const start = page * pageSize;
    app.querySelector('.job-list').innerHTML = matches.length
      ? `<table class="job-table${classic ? ' job-classic' : ''}">${rows(matches.slice(start, start + pageSize))}</table>`
      : '<p class="muted">沒有符合條件的職缺。</p>';
    app.querySelector('.job-pages').innerHTML = `<div>${act('首頁', 'page', { value: 0, disabled: !page, aria: ' aria-label="第一頁"' })}${act('上一頁', 'page', { value: page - 1, disabled: !page })}</div>
      <span role="status">${matches.length ? `${start + 1}–${Math.min(start + pageSize, matches.length)} ／ ${matches.length} 項` : '0 項'}</span>
      <div>${act('下一頁', 'page', { value: page + 1, disabled: page === last })}${act('末頁', 'page', { value: last, disabled: page === last, aria: ' aria-label="最後一頁"' })}</div>`;
    app.querySelector('.job-anchor').textContent = anchor ? `分支基準：${anchor.name}` : '從職缺詳情選擇分支基準。';
    const box = app.querySelector('[data-job-filter=branch]');
    box.disabled = !anchor;
    box.checked = branch;
  }

  function render() {
    const { job } = getPlayer();
    app.innerHTML = `<div class="goods-screen stack"><div class="goods-title bag-title"><h1 tabindex="-1">職業介紹所</h1>
      <div class="actions">${act('返回街道', 'leave', { disabled: busy })}</div></div>
      ${directory ? `<section class="panel goods-list job-board${classic ? ' classic' : ''}"><header><h2>職缺清單</h2><div class="goods-tools">
        <div class="goods-balances"><span>現職 ${job ? esc(job.name) : '學生'}</span></div>
        <div class="goods-tabs">${['一般', '經典'].map((label, i) => act(label, i ? 'classic' : 'normal', { aria: ` aria-pressed="${Boolean(i) === classic}"` })).join('')}</div></div></header>
        <div class="job-filters"><label for="job-search">搜尋職業</label><input id="job-search" type="search" placeholder="輸入職業名稱" value="${esc(query)}">
          <label><input type="checkbox" data-job-filter="eligible"${eligible ? ' checked' : ''}> 只顯示可就職與現職</label>
          <label><input type="checkbox" data-job-filter="branch"> 只顯示同分支</label><p class="job-anchor muted"></p></div>
        <div class="job-list" tabindex="0" role="region" aria-label="職缺清單"></div><nav class="job-pages" aria-label="職缺分頁"></nav></section>`
      : busy ? '<p role="status">正在讀取資料…</p>' : `<p class="error" role="alert">暫時無法讀取資料，請重試。</p><div>${act('重新讀取', 'retry')}</div>`}</div>`;
    if (directory) draw();
  }

  async function open() {
    active = true;
    directory = undefined;
    busy = true;
    render();
    const reply = await request('jobs').catch(() => undefined);
    busy = false;
    if (reply?.reason === 'unauthenticated') return close(onExpired);
    if (reply?.ok) {
      // The conditions and the abilities beside them must come from the same moment.
      onPlayer(reply.player);
      adopt(reply.jobs);
    }
    render();
    app.querySelector('h1').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function adopt(next) {
    directory = next;
    byName = new Map(next.list.map(job => [job.name, job]));
    anchor = next.list.find(job => job.no === (anchor?.no ?? next.current));
  }

  function close(next) {
    active = false;
    directory = undefined;
    if (dialog.open) dialog.close();
    next();
  }

  function detail(no, message = '') {
    const job = directory.list.find(entry => entry.no === no);
    const state = status(job);
    const applying = state.tone === 'eligible';
    dialog.classList.add('goods-modal');
    dialog.classList.remove('item-modal');
    dialog.innerHTML = `<div class="stack goods-dialog"><header class="goods-dialog-head"><div><p class="goods-kicker">職業介紹所</p>
      <h2 tabindex="-1" id="activity-title">${title(job)}</h2></div>${applying || state.tone === 'current' ? `<span class="goods-tag">${applying ? '確認就職' : '目前執業'}</span>` : ''}</header>
      <dl class="goods-terms">${row('每次薪資', money(job.wage))}${row('獎金倍率', '×' + job.bonus)}${row('發薪週期', cycle(job))}${row('每期薪資', money(job.wage * job.payEvery))}
      ${row('身體消耗', job.bodyCost + ' 點')}${row('腦力消耗', job.mindCost + ' 點')}</dl>
      <table class="job-checks" aria-label="就職條件"><thead><tr><th scope="col">條件</th><th scope="col">門檻</th><th scope="col">目前</th></tr></thead>
      <tbody>${checks(job).map(check => `<tr${check.pass ? '' : ' class="failed"'}><th scope="row">${check.pass ? '' : '<span role="img" aria-label="不符">×</span> '}${check.label}</th>
        <td>${esc(check.needed)}</td><td>${esc(check.actual)}</td></tr>`).join('')}</tbody></table>
      ${applying && directory.current ? '<p class="notice">轉職後，職業經驗與出勤次數會歸零。</p>' : ''}
      ${message ? `<p class="error" role="alert">${message}</p>` : ''}
      <div class="actions">${act(applying ? '取消' : '關閉', 'close')}${act('查看同分支', 'branch', { value: no })}${applying ? act('確認就職', 'take', { css: 'btn', value: no }) : ''}</div></div>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
  }

  async function take(no) {
    busy = true;
    dialog.querySelectorAll('button').forEach(control => { control.disabled = true; });
    // Taking the current job again changes nothing, so a lost reply can simply be retried.
    const reply = await request('job', { no }).catch(() => undefined);
    const fresh = reply?.ok ? await request('jobs').catch(() => undefined) : undefined;
    busy = false;
    if (reply?.reason === 'unauthenticated') return close(onExpired);
    if (!reply?.ok) return detail(no, reply ? errorText(reply) : '連線中斷。恢復連線後可再按一次。');
    onPlayer(fresh?.ok ? fresh.player : reply.player);
    anchor = undefined;
    if (fresh?.ok) adopt(fresh.jobs);
    else directory.current = no;
    dialog.close();
    render();
    app.querySelector('h1').focus({ preventScroll: true });
  }

  document.addEventListener('click', event => {
    const control = event.target.closest('button[data-job-action]');
    if (!control || !active || busy) return;
    const { jobAction, value } = control.dataset;
    switch (jobAction) {
      case 'leave': close(onLeave); break;
      case 'retry': void open(); break;
      case 'normal':
      case 'classic':
        classic = jobAction === 'classic';
        render();
        app.querySelector(`[data-job-action=${jobAction}]`).focus({ preventScroll: true });
        break;
      case 'page':
        page = Number(value);
        draw();
        app.querySelector('.job-list').scrollTop = 0;
        app.querySelector('.job-list').focus({ preventScroll: true });
        break;
      case 'detail': detail(Number(value)); break;
      case 'branch':
        anchor = directory.list.find(job => job.no === Number(value));
        branch = true;
        query = '';
        page = 0;
        dialog.close();
        render();
        break;
      case 'take': void take(Number(value)); break;
      case 'close': dialog.close(); break;
    }
  });
  app.addEventListener('input', event => {
    if (!active || !directory) return;
    if (event.target.id === 'job-search') query = event.target.value;
    else if (event.target.dataset.jobFilter === 'eligible') eligible = event.target.checked;
    else if (event.target.dataset.jobFilter === 'branch') branch = event.target.checked;
    else return;
    page = 0;
    draw();
  });
  dialog.addEventListener('cancel', event => { if (active && busy) event.preventDefault(); });

  return { open };
}
