const numbers = new Intl.NumberFormat('zh-TW');
const streetTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit',
  minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export const number = value => numbers.format(value);
export const money = value => number(value) + ' 元';
export const time = value => streetTime.format(value) + ' JST';
export const minuteTime = value => streetTime.format(value).replace(/:\d{2}$/, '');
export const button = (label, action, cls = '') =>
  `<button class="btn ${cls}" type="button" data-action="${action}">${label}</button>`;
export const row = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

const clockTime = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const hourMinute = value => clockTime.format(value);
export const pageHead = (kicker, title, place, actions = '') => `<div class="goods-title"><div class="place"><p class="goods-kicker">${kicker}</p>
  <h1 tabindex="-1">${title}</h1><p class="muted">${place}</p></div>${actions ? `<div class="actions">${actions}</div>` : ''}</div>`;

const nav = document.querySelector('.shop-nav');
const clock = document.querySelector('.shop-clock');
const logout = document.querySelector('.bar-logout');
// `current` is the action of the page's own navigation button. Without arguments the bar shows the town name only.
export function topBar(current, now) {
  nav.hidden = !current;
  nav.querySelectorAll('button').forEach(control => {
    if (control.dataset.shopAction === current) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  });
  clock.hidden = !now;
  const text = now ? minuteTime(now) + ' JST' : '';
  if (clock.textContent !== text) clock.textContent = text;
  logout.hidden = current !== 'leave';
}

export const signed = value => value > 0 ? '+' + value : value < 0 ? '−' + -value : '0';
export const energy = (label, value, max) =>
  `<label class="energy">${label}　${value} / ${max}<meter max="${Math.max(1, max)}" value="${value}"></meter></label>`;

export function abilityList(abilities, effects = []) {
  const groups = Map.groupBy(abilities, ability => ability.group);
  return [...groups].map(([group, members]) => `<h4>${group}</h4><dl>${members.map(({ id, name, value }) => {
    const amount = effects.find(effect => effect.id === id)?.amount ?? 0;
    return `<div class="${amount > 0 ? 'gain' : amount < 0 ? 'loss' : ''}"><dt>${name}</dt><dd>${value}${amount ? ' ' + signed(amount) : ''}</dd></div>`;
  }).join('')}</dl>`).join('');
}
