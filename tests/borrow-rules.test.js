// 執行：node --test tests/borrow-rules.test.js
const test = require('node:test');
const assert = require('node:assert');
const { recommend } = require('../site/borrow/rules.js');

const NOW = Date.parse('2026-12-22T10:00:00+08:00');
const day = (n) => new Date(NOW - n * 86400e3).toISOString();
const dev = (id, battery, lastDays, more = {}) => ({ id, battery, cart: 'E2', cartOrder: 0, slot: Number(id.slice(1)) || 1,
  reportedAt: day(0.1), lastBorrowedAt: lastDays == null ? null : day(lastDays), ...more });
const ids = (list, opt) => recommend(list, { now: NOW, count: 99, ...opt }).picked.map((d) => d.id);

test('電量高的優先，就算它昨天才借過', () => {
  assert.deepEqual(ids([dev('a1', 80, 90), dev('a2', 95, 1), dev('a3', 60, null)]), ['a2', 'a1', 'a3']);
});
test('電量相同時，上次借出最久的優先', () => {
  assert.deepEqual(ids([dev('a1', 100, 3), dev('a2', 100, 30), dev('a3', 100, 10)]), ['a2', 'a3', 'a1']);
});
test('電量相同時，沒借過的排在借過的前面', () => {
  assert.deepEqual(ids([dev('a1', 100, 300), dev('a2', 100, null)]), ['a2', 'a1']);
});
test('電量和借用時間都相同時，照車子、格號排', () => {
  assert.deepEqual(ids([dev('b2', 100, null, { cartOrder: 1 }), dev('a9', 100, null), dev('a3', 100, null)]), ['a3', 'a9', 'b2']);
});
test('借出中、停用、電量未知、電量過期的都不推薦', () => {
  const r = recommend([dev('a1', 100, 5, { onLoan: true }), dev('a2', 100, 5, { disabled: true }), dev('a3', null, 5),
    dev('a4', 100, 5, { reportedAt: day(4) }), dev('a5', 40, 5)], { now: NOW, count: 5 });
  assert.deepEqual(r.picked.map((d) => d.id), ['a5']);
  assert.deepEqual(Object.values(r.blocked).map((x) => x.length), [1, 1, 1, 1]);
});
test('台數、限定車子、換一台', () => {
  const list = [dev('a1', 100, 9), dev('a2', 90, 9), dev('a3', 80, 9), dev('n1', 99, 9, { cart: 'N2' })];
  assert.deepEqual(ids(list, { count: 2 }), ['a1', 'n1']);
  assert.deepEqual(ids(list, { count: 2, cart: 'E2' }), ['a1', 'a2']);
  assert.deepEqual(ids(list, { count: 2, cart: 'E2', skip: ['a1'] }), ['a2', 'a3']);
});
test('歸還後還沒回報電量的排最後；回報過就恢復正常排序', () => {
  assert.deepEqual(ids([dev('a1', 100, 1, { lastReturnedAt: day(0.05) }), dev('a2', 60, 9)]), ['a2', 'a1']);
  assert.deepEqual(ids([dev('a1', 100, 1, { lastReturnedAt: day(0.5) }), dev('a2', 60, 9)]), ['a1', 'a2']);
});
