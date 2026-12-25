import { button, money, row } from './ui.js';

const diagnoses = {
  感冒初期: '看起來是輕微的感冒，先打一針吧。', 感冒: '只是感冒，打一針很快就會好。',
  肺炎: '這是肺炎。感冒時太勉強自己了，不過打一針就能治好。',
  肺結核: '是肺結核，早點來就好了。本來應該住院，打針後也能馬上好。',
  腦腫瘤: '檢查結果是腦腫瘤，需要立刻動手術。', 癌症: '檢查結果是癌症。可以治好，但要立刻動手術。',
};

const poorly = health => Boolean(health.illness || !health.work);
export const stateText = health => `<span class="${poorly(health) ? 'ill' : ''}">${health.illness ?? health.condition}</span>`;
export function workText({ work }) {
  if (!work) return '不能工作';
  return work[0] < 0 ? `減少 ${-work[1]}～${-work[0]}` : `增加 ${work[0]}～${work[1]}`;
}
export const workWarning = health => health.work ? '' : `<p class="notice warn">${health.illness
  ? '病情太重，治好後才能工作。' : '身體狀況極差，暫時不能工作。等能量恢復或用餐後，再更新狀態。'}</p>`;

export const healthRows = ({ health, bmi }) => `<dl class="health"><div><dt>身體狀況</dt><dd><button type="button"
  class="state-link${poorly(health) ? ' ill' : ''}" data-action="health" aria-haspopup="dialog">${health.illness ?? health.condition}</button></dd></div>
  ${row('空腹程度', health.food)}${row('體格', `${health.build}　BMI ${bmi}`)}</dl>`;

export function createHealth({ dialog, request, errorText, getPlayer, onPlayer, onStreet, onExpired, setPending }) {
  let pendingRequest;

  function show(kicker, title, tag, body, actions) {
    dialog.classList.add('goods-modal');
    dialog.classList.remove('item-modal');
    dialog.innerHTML = `<div class="stack goods-dialog"><header class="goods-dialog-head"><div><p class="goods-kicker">${kicker}</p>
      <h2 tabindex="-1" id="activity-title">${title}</h2></div>${tag}</header>${body}<div class="actions">${actions}</div></div>`;
    if (!dialog.open) dialog.showModal();
    dialog.querySelector('h2').focus({ preventScroll: true });
  }
  const tag = (label, bad) => `<span class="goods-tag${bad ? ' bad' : ''}">${label}</span>`;

  function openState() {
    const player = getPlayer();
    const { health } = player;
    const rate = value => value === 1 ? '沒有影響' : `× ${value}`;
    show('居民紀錄', '身體狀況', tag(health.illness ?? health.condition, poorly(health)),
      `<table class="factor"><thead><tr><th scope="col">項目</th><th scope="col">目前</th><th scope="col">影響</th></tr></thead><tbody>
        <tr><th scope="row">能量</th><td>身體 ${player.bodyEnergy}/${player.bodyMax}　腦力 ${player.mindEnergy}/${player.mindMax}</td><td>平均 ${Math.trunc(health.energy)}%</td></tr>
        <tr><th scope="row">空腹程度</th><td>${health.food}</td><td>${rate(health.foodRate)}</td></tr>
        <tr><th scope="row">體格</th><td>${player.heightCm} 公分　${player.weightKg.toFixed(1)} 公斤　${health.build}</td><td>${rate(health.buildRate)}</td></tr>
        ${health.illness ? `<tr><th scope="row">疾病</th><td class="ill">${health.illness}</td><td>原本狀況 ${health.condition}</td></tr>` : ''}
        <tr class="sum"><th scope="row">出勤經驗</th><td colspan="2">${workText(health)}</td></tr></tbody></table>
      <p class="muted goods-small">能量恢復得越多，狀況越好。狀況差的時候容易生病。每次回到街道或更新狀態時重新判定。</p>`,
      button('關閉', 'close', 'alt') + (health.illness ? button('前往醫院', 'hospital') : ''));
  }

  function openHospital(message = '') {
    const { health, cash } = getPlayer();
    const short = health.fee - cash;
    show('榆橋醫院', health.illness ?? '沒有生病', tag('診斷', health.illness),
      `<p>${diagnoses[health.illness] ?? '沒有發現問題。要不要打一針預防？'}</p>
       <dl class="goods-terms">${row(health.illness ? '治療費' : '預防針', money(health.fee))}${row('目前現金', money(cash))}
       ${short > 0 ? '' : row('付款後現金', money(-short))}</dl>${message ? `<p class="error" role="alert">${message}</p>` : ''}`,
      button('離開', 'close', 'alt') + `<button type="button" class="btn" data-action="treat"${short > 0 ? ' disabled' : ''}>${
        short > 0 ? `現金差 ${money(short)}` : health.illness ? '接受治療' : '打預防針'}</button>`);
  }

  async function treat() {
    const { fee } = getPlayer().health;
    // A lost reply keeps its request, so trying again cannot charge twice.
    if (pendingRequest?.fee !== fee) pendingRequest = { requestId: crypto.randomUUID(), fee };
    setPending(true);
    dialog.querySelectorAll('button').forEach(control => { control.disabled = true; });
    const reply = await request('hospital/use', pendingRequest).catch(() => undefined);
    let latest;
    if (reply && !reply.ok && reply.reason !== 'storage-unavailable') latest = await request('player').catch(() => undefined);
    setPending(false);
    if (reply?.reason === 'unauthenticated') { pendingRequest = undefined; return onExpired(); }
    if (!reply || reply.reason === 'storage-unavailable') return openHospital('目前無法確認結果。再按一次會沿用同一筆請求，不會重複扣款。');
    pendingRequest = undefined;
    if (!reply.ok) {
      if (latest?.ok) onPlayer(latest.player);
      return openHospital(errorText(reply));
    }
    onPlayer(reply.player);
    onStreet();
    const { result, player: { health } } = reply;
    show('榆橋醫院', result.treated ? '治療完成' : '已打預防針', tag('已扣現金'),
      `<p>${result.treated ? result.treated + '已經治好了。' : '打完針了，請保重。'}</p>
       <dl class="goods-terms">${row('已付', money(result.fee))}${row('現金餘額', money(result.cashAfter))}
       ${row('身體狀況', stateText(health))}${row('出勤經驗', workText(health))}</dl>`, button('返回街道', 'close'));
  }

  return { openState, openHospital, treat };
}
