(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const BLOCK = { loan: '借出中', disabled: '不開放', unknown: '電量未知', stale: '電量過期' };

  // ── 資料：都由後端 /borrow/api 提供 ──
  let state = { me: { admin: false, teacher: '' }, devices: [], loans: [], generatedAt: null, staleHours: 72 };
  let loaded = false, busy = false;
  let skip = [];  // 按「換一台」跳過的平板
  let shown = []; // 畫面上正在推薦的平板

  async function api(path, body) {
    let res;
    try {
      res = await fetch(`/borrow/api/${path}`, { cache: 'no-store', redirect: 'manual',
        ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
    } catch { throw new Error('連不上系統，請檢查網路'); }
    if (res.type === 'opaqueredirect' || res.status === 401) throw new Error('登入已過期，請重新整理頁面'); // Access 要求重新登入
    const out = await res.json().catch(() => null);
    if (!res.ok || !out) throw new Error(out?.error || '系統忙碌，請稍後再試');
    return out;
  }
  async function refresh() {
    try {
      state = await api('state');
      if (!loaded) {
        loaded = true;
        if (!$('#teacher').value) $('#teacher').value = state.me.teacher; // 帶入上次填的姓名
        fillCarts(); show(location.hash.slice(1));
      }
      const old = Date.now() - Date.parse(state.generatedAt) > 3 * 3600e3;
      notice(old ? `平板電量從 ${when(state.generatedAt)} 之後就沒有更新，推薦可能不準，請通知資訊組。` : '');
      render();
    } catch (e) {
      notice(e.message);
      if (!loaded) $('#picks').innerHTML = '';
    }
  }
  // 送出一個動作：先鎖住避免連按，完成後一律重讀最新狀態
  async function act(path, body) {
    if (busy) return null;
    busy = true; document.body.classList.add('busy'); renderBorrow();
    let out = null, err = null;
    try { out = await api(path, body); } catch (e) { err = e; }
    await refresh();
    busy = false; document.body.classList.remove('busy'); renderBorrow();
    if (err) toast(err.message);
    return out;
  }

  // ── 顯示用 ──
  const when = (t) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  function ago(iso) {
    if (!iso) return '—';
    const m = Math.max(0, (Date.now() - Date.parse(iso)) / 60000);
    if (m < 1) return '剛剛';
    if (m < 60) return `${Math.round(m)} 分鐘前`;
    if (m < 1440) return `${Math.round(m / 60)} 小時前`;
    return `${Math.round(m / 1440)} 天前`;
  }
  const last = (d) => (d.lastBorrowedAt ? ago(d.lastBorrowedAt) : '沒借過');
  const tone = (b) => (b == null ? 'stale' : b < 20 ? 'crit' : b < 50 ? 'low' : 'ok');
  const batt = (b) => `<span class="batt ${tone(b)}"><i style="width:${b ?? 0}%"></i><b>${b == null ? '?' : `${b}%`}</b></span>`;
  function notice(msg) { $('#notice').textContent = msg; $('#notice').hidden = !msg; }
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('show'), 4000);
  }
  function defaultDue() { // 今天 16:00；已經過了 15:00 就用明天
    const d = new Date(); if (d.getHours() >= 15) d.setDate(d.getDate() + 1);
    d.setHours(16, 0, 0, 0);
    return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // ── 借用 ──
  const count = () => { const n = Number($('#count').value); return Number.isInteger(n) && n >= 1 && n <= 40 ? n : 0; };
  function reason(d, avail) {
    if (BorrowRules.usedSinceReport(d)) return '剛還回來，顯示的是借出前的電量，請先開機確認';
    const sure = avail.filter((x) => !BorrowRules.usedSinceReport(x)), tie = sure.filter((x) => x.battery === d.battery);
    if (tie.length === 1) return d === sure[0] ? '電量最高' : `電量第 ${sure.indexOf(d) + 1} 高`;
    const n = tie.indexOf(d) + 1;
    return `${tie.length} 台同為 ${d.battery}%，${n === 1 ? '這台最久沒借' : `最久沒借的第 ${n} 台`}`;
  }
  function renderBorrow() {
    if (!loaded) return;
    const n = count(), cart = $('#cart').value;
    const r = BorrowRules.recommend(state.devices, { count: n, cart, skip, staleHours: state.staleHours });
    shown = r.picked.map((d) => d.id);
    const lack = n - r.picked.length;
    $('#pickHint').textContent = !n ? '請先填台數。'
      : lack > 0 ? `只剩 ${r.picked.length} 台可以推薦，還缺 ${lack} 台。請減少台數${cart ? '，或改成不限車子' : ''}。`
        : '先挑電量最高的；電量相同時，挑最久沒借的。';
    $('#pickHint').classList.toggle('warn', lack > 0);
    $('#picks').innerHTML = r.picked.map((d) => `<li>
      <div class="pick-main"><b>${esc(d.label)}</b><small>${esc(d.name)}</small></div>
      ${batt(d.battery)}
      <div class="pick-why"><span>${esc(reason(d, r.available))}</span><small>上次借出：${last(d)}・電量是 ${ago(d.reportedAt)}回報的</small></div>
      <button type="button" class="btn-ghost" data-skip="${esc(d.id)}" aria-label="${esc(d.label)}換一台" ${r.queue.length > r.picked.length ? '' : 'disabled'}>換一台</button></li>`).join('');
    $('#unskip').hidden = !skip.length;
    $('#submit').disabled = busy || !n || lack > 0;
    $('#submit').textContent = busy ? '處理中…' : n > 1 ? `確認借用這 ${n} 台` : '確認借用';
    const out = Object.values(r.blocked).reduce((a, x) => a + x.length, 0);
    $('#whySum').textContent = `可借 ${r.available.length} 台，不列入推薦 ${out} 台`;
    $('#whyBody').innerHTML = Object.entries(r.blocked).filter(([, l]) => l.length).map(([k, l]) =>
      `<p><b>${BLOCK[k]}</b>${k === 'stale' ? `（超過 ${state.staleHours / 24} 天沒回報，顯示的電量不準）` : ''}：${l.map((d) => esc(d.label)).join('、')}</p>`).join('') || '<p>目前每台都可以借。</p>';
  }
  function setErr(id, msg) { $(`#e-${id}`).textContent = msg; $(`#${id}`).setAttribute('aria-invalid', msg ? 'true' : 'false'); return !msg; }
  $('#form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const teacher = $('#teacher').value.trim(), due = new Date($('#due').value);
    const ok = [setErr('teacher', teacher ? '' : '請填借用教師'), setErr('count', count() ? '' : '請填 1 到 40'),
      setErr('due', due > new Date() ? '' : '歸還時間要在現在之後')];
    if (ok.includes(false)) { $('#form [aria-invalid="true"]').focus(); return; }
    // 只借畫面上這幾台；有任何一台剛被借走，後端會整筆退回，請老師看過新的推薦再按
    const out = await act('loan', { teacher, use: $('#use').value, dueAt: due.toISOString(), ids: shown });
    if (!out) return;
    skip = []; $('#use').value = ''; $('#count').value = 1; $('#due').value = defaultDue();
    renderBorrow(); show('loans'); toast(`已借出 ${out.count} 台`);
  });
  $('#picks').addEventListener('click', (e) => { const b = e.target.closest('[data-skip]'); if (b) { skip.push(b.dataset.skip); renderBorrow(); } });
  $('#unskip').addEventListener('click', () => { skip = []; renderBorrow(); });
  $('#count').addEventListener('input', () => { setErr('count', ''); renderBorrow(); });
  $('#cart').addEventListener('change', () => { skip = []; renderBorrow(); });
  $('#teacher').addEventListener('input', () => setErr('teacher', ''));
  $('#due').addEventListener('input', () => setErr('due', ''));

  // ── 歸還 ──
  function renderLoans() {
    const open = state.loans.filter((l) => l.items.some((i) => !i.returnedAt)).sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
    const closed = state.loans.filter((l) => l.items.every((i) => i.returnedAt));
    $('#loansTitle').textContent = state.me.admin ? '借出中（全部教師）' : '我借的平板';
    $('#loanCount').textContent = open.reduce((n, l) => n + l.items.filter((i) => !i.returnedAt).length, 0);
    $('#loans').innerHTML = open.map((l) => {
      const late = Date.parse(l.dueAt) < Date.now(), left = l.items.filter((i) => !i.returnedAt);
      return `<article class="loan ${late ? 'late' : ''}"><div class="loan-head"><div><h3>${esc(l.teacher)}${l.use ? `<small>　${esc(l.use)}</small>` : ''}</h3>
        <p>${when(l.borrowedAt)} 借出・${late ? '<b>已逾期，</b>' : ''}預計 ${when(l.dueAt)} 還${l.email ? `・${esc(l.email)}` : ''}</p></div>
        <button type="button" class="btn" data-return="${esc(l.id)}">${left.length > 1 ? `全部歸還（${left.length} 台）` : '歸還'}</button></div>
        <ul>${l.items.map((i) => `<li class="${i.returnedAt ? 'back' : ''}"><span>${esc(i.label)}</span>${i.returnedAt ? '<small>已還</small>'
          : left.length > 1 ? `<button type="button" class="btn-ghost" data-return="${esc(l.id)}" data-item="${esc(i.id)}" aria-label="歸還${esc(i.label)}">歸還這台</button>` : ''}</li>`).join('')}</ul></article>`;
    }).join('') || '<p class="empty">目前沒有借出的平板。</p>';
    $('#histSum').textContent = `已歸還的紀錄（最近 ${closed.length} 筆）`;
    $('#history').innerHTML = closed.map((l) => `<p><b>${esc(l.teacher)}</b>${l.use ? `・${esc(l.use)}` : ''}・${when(l.borrowedAt)} 借出 ${l.items.length} 台：${l.items.map((i) => esc(i.label)).join('、')}</p>`).join('') || '<p>還沒有紀錄。</p>';
  }
  $('#loans').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-return]'); if (!b) return;
    const out = await act('return', { loanId: b.dataset.return, deviceId: b.dataset.item ?? null });
    if (out) toast(`已歸還 ${out.count} 台`);
  });

  // ── 平板管理（管理者） ──
  const stateOf = (d) => BorrowRules.blockReason(d, Date.now(), state.staleHours);
  function renderManage() {
    const c = { ok: 0, loan: 0, disabled: 0, stale: 0, unknown: 0 };
    state.devices.forEach((d) => { c[stateOf(d) || 'ok']++; });
    $('#stats').textContent = `共 ${state.devices.length} 台：可借 ${c.ok}、借出中 ${c.loan}、不開放 ${c.disabled}、電量過期 ${c.stale}${c.unknown ? `、電量未知 ${c.unknown}` : ''}`;
    const fc = $('#fCart').value, fs = $('#fState').value;
    const list = state.devices.filter((d) => (!fc || d.cart === fc) && (!fs || (stateOf(d) || 'ok') === fs))
      .sort((a, b) => a.cartOrder - b.cartOrder || (a.slot ?? 999) - (b.slot ?? 999) || a.name.localeCompare(b.name));
    $('#rows').innerHTML = list.map((d) => {
      const s = stateOf(d), loan = d.onLoan && state.loans.find((l) => l.items.some((i) => i.id === d.id && !i.returnedAt));
      return `<tr><td><b>${esc(d.label)}</b><small>${esc(d.name)}</small></td><td>${batt(d.battery)}</td><td>${ago(d.reportedAt)}</td><td>${last(d)}</td>
        <td><span class="state ${s || 'ok'}">${s ? BLOCK[s] : '可借'}</span>${loan ? `<small>${esc(loan.teacher)}</small>` : ''}</td>
        <td><button type="button" class="btn-ghost" data-toggle="${esc(d.id)}" data-on="${d.disabled ? 1 : 0}" aria-label="${esc(d.label)}${d.disabled ? '開放借用' : '停止借用'}">${d.disabled ? '開放借用' : '停止借用'}</button></td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty">沒有符合條件的平板。</td></tr>';
  }
  $('#rows').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-toggle]'); if (!b) return;
    const lendable = b.dataset.on === '1';
    if (await act('device', { id: b.dataset.toggle, lendable })) toast(lendable ? '已開放借用' : '已停止借用');
  });
  $('#fCart').addEventListener('change', renderManage);
  $('#fState').addEventListener('change', renderManage);

  // ── 分頁與啟動 ──
  function show(tab) {
    if (!['borrow', 'loans', 'manage'].includes(tab) || (loaded && tab === 'manage' && !state.me.admin)) tab = 'borrow';
    document.querySelectorAll('[data-tab]').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', on); $(`#p-${b.dataset.tab}`).hidden = !on;
    });
    if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
  }
  document.querySelector('.tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  function render() {
    $('#tab-manage').hidden = !state.me.admin;
    $('#who').textContent = `內新國小資訊組・${state.me.email}${state.me.admin ? '（管理者）' : ''}`;
    renderBorrow(); renderLoans(); if (state.me.admin) renderManage();
  }
  function fillCarts() {
    const carts = [...new Set([...state.devices].sort((a, b) => a.cartOrder - b.cartOrder).map((d) => d.cart))];
    const opts = (first) => `<option value="">${first}</option>${carts.map((k) => `<option value="${esc(k)}">${esc(k)}</option>`).join('')}`;
    $('#cart').innerHTML = opts('不限'); $('#fCart').innerHTML = opts('全部車子');
  }
  $('#due').value = defaultDue();
  show(location.hash.slice(1)); refresh();
  const poll = () => { if (!document.hidden && !busy) refresh(); };
  setInterval(poll, 60e3);
  document.addEventListener('visibilitychange', poll);
})();
