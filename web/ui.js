const numbers = new Intl.NumberFormat('zh-TW');
const streetTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Tokyo', month: '2-digit', day: '2-digit', hour: '2-digit',
  minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function escapeText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export const money = value => numbers.format(value) + ' 元';
export const time = value => streetTime.format(value) + ' JST';
export const button = (label, action, cls = '') =>
  `<button class="btn ${cls}" type="button" data-action="${action}">${label}</button>`;
export const row = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

const clockTime = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const hourMinute = value => clockTime.format(value);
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
