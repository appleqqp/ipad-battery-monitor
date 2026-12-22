// 平板借用的推薦規則（不碰畫面，瀏覽器、後端 functions 和 node 測試共用）
//
// 1. 電量高的優先
// 2. 電量相同：距離上次借出最久的優先；從來沒借過的排最前面
// 3. 還是一樣：照車子順序、格號，讓結果固定
//
// 不列入推薦：借出中、不開放借用、電量未知、電量超過 staleHours 沒更新（舊的 100% 不可信）
// 排到最後：歸還之後還沒回報過電量的。畫面上是借出前的電量，實際可能已經用掉了
(function (root) {
  'use strict';

  // 不能借的原因；可以借就回傳 null
  function blockReason(d, now, staleHours) {
    if (d.onLoan) return 'loan';
    if (d.disabled) return 'disabled';
    if (d.battery == null) return 'unknown';
    const t = Date.parse(d.reportedAt || '');
    if (!t || now - t > staleHours * 3600e3) return 'stale';
    return null;
  }

  const borrowedTime = (d) => Date.parse(d.lastBorrowedAt || '') || -Infinity; // 沒借過＝最久

  // 歸還時間比電量回報時間晚 → 這個電量是借出前的
  const usedSinceReport = (d) => (Date.parse(d.lastReturnedAt || '') || 0) > (Date.parse(d.reportedAt || '') || 0);

  function compare(a, b) {
    const u = usedSinceReport(a) - usedSinceReport(b);
    if (u) return u;
    if (a.battery !== b.battery) return b.battery - a.battery;
    const x = borrowedTime(a), y = borrowedTime(b);
    if (x !== y) return x < y ? -1 : 1;
    return (a.cartOrder ?? 0) - (b.cartOrder ?? 0) || (a.slot ?? 999) - (b.slot ?? 999) || String(a.id).localeCompare(String(b.id));
  }

  // opt：count 台數、cart 限定車子（空白＝不限）、skip 老師按「換一台」跳過的編號、now、staleHours
  function recommend(devices, opt = {}) {
    const now = opt.now ?? Date.now(), staleHours = opt.staleHours ?? 72;
    const skip = new Set(opt.skip || []);
    const blocked = { loan: [], disabled: [], unknown: [], stale: [] };
    const available = [];
    for (const d of devices) {
      if (opt.cart && d.cart !== opt.cart) continue;
      const r = blockReason(d, now, staleHours);
      if (r) blocked[r].push(d); else available.push(d);
    }
    available.sort(compare);
    const queue = available.filter((d) => !skip.has(d.id));
    return { picked: queue.slice(0, Math.max(0, opt.count ?? 1)), available, queue, blocked };
  }

  const api = { recommend, compare, blockReason, usedSinceReport };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.BorrowRules = api;
})(typeof self !== 'undefined' ? self : this);
