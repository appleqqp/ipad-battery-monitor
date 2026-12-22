// 先啟動本機後端（npx wrangler pages dev --port 8776），再執行：node --test tests/borrow-api.test.mjs
// 需要 .dev.vars 的 DEV_EMAIL，以及本機 admins 表裡有 admin@example.test
import test from 'node:test';
import assert from 'node:assert';
const BASE = 'http://localhost:8776';
const A = 'teacher-a@example.test', B = 'teacher-b@example.test', ADMIN = 'admin@example.test';
async function call(who, path, body, headers = {}) {
  const r = await fetch(`${BASE}/borrow/api/${path}`, { method: body ? 'POST' : 'GET', headers: { 'X-Dev-Email': who, ...(body && { Origin: BASE, 'Content-Type': 'application/json' }), ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
}
const due = () => new Date(Date.now() + 3600e3).toISOString();
const loan = (ids, more) => ({ teacher: '測試', use: '', dueAt: due(), ids, ...more });
const free = async (who = A) => (await call(who, 'state')).devices.filter((d) => !d.onLoan && !d.disabled && Date.now() - Date.parse(d.reportedAt) < 72 * 3600e3).map((d) => d.id);
const clean = async () => { for (const l of (await call(ADMIN, 'state')).loans) await call(ADMIN, 'return', { loanId: l.id }); };
test.beforeEach(clean); test.after(clean);

test('老師只看得到開放借用的，管理者看得到全部', async () => {
  const a = await call(A, 'state'), m = await call(ADMIN, 'state');
  assert.equal(a.me.admin, false); assert.equal(m.me.admin, true);
  assert.equal(a.devices.length, 20); assert.equal(m.devices.length, 24);
});
test('兩人同時借同一台，只有一人成功，而且失敗的那筆完全不成立', async () => {
  const [x, y, z] = await free();
  const r = await Promise.all([call(A, 'loan', loan([x, y])), call(B, 'loan', loan([z, x]))]);
  assert.deepEqual(r.map((q) => q.status).sort(), [200, 409]);
  const open = (await call(ADMIN, 'state')).devices.filter((d) => d.onLoan).length;
  assert.equal(open, 2);
});
test('一次借 18 台、部分歸還、全部歸還，並更新上次借出時間', async () => {
  const ids = (await free()).slice(0, 18);
  assert.equal((await call(A, 'loan', loan(ids))).count, 18);
  let s = await call(A, 'state'); const l = s.loans.find((q) => q.items.some((i) => !i.returnedAt));
  assert.ok(s.devices.find((d) => d.id === ids[0]).lastBorrowedAt);
  assert.equal((await call(A, 'return', { loanId: l.id, deviceId: ids[0] })).count, 1);
  assert.equal((await call(A, 'return', { loanId: l.id })).count, 17);
  assert.equal((await call(A, 'return', { loanId: l.id })).count, 0);
});
test('別的老師看不到、也不能代還；管理者可以', async () => {
  await call(A, 'loan', loan((await free()).slice(0, 1)));
  const l = (await call(A, 'state')).loans.find((q) => q.items.some((i) => !i.returnedAt));
  assert.ok(!(await call(B, 'state')).loans.some((q) => q.id === l.id));
  assert.equal((await call(B, 'return', { loanId: l.id })).status, 404);
  assert.equal((await call(ADMIN, 'return', { loanId: l.id })).count, 1);
});
test('電量過期、不開放、不存在的平板借不到；資料不完整會退回', async () => {
  for (const ids of [['3'], ['21'], ['999']]) assert.equal((await call(A, 'loan', loan(ids))).status, 409);
  const [x] = await free();
  for (const bad of [{ teacher: ' ' }, { dueAt: '2020-01-01' }, { dueAt: 'x' }, { ids: [] }, { ids: 'x' }]) assert.equal((await call(A, 'loan', loan([x], bad))).status, 400);
});
test('只有管理者能開放或停止借用', async () => {
  const [x] = await free();
  assert.equal((await call(A, 'device', { id: x, lendable: false })).status, 403);
  await call(ADMIN, 'device', { id: x, lendable: false });
  assert.ok(!(await free()).includes(x)); assert.equal((await call(A, 'loan', loan([x]))).status, 409);
  await call(ADMIN, 'device', { id: x, lendable: true });
  assert.ok((await free()).includes(x));
});
test('別的網站送來的要求不收', async () => {
  const [x] = await free();
  assert.equal((await call(A, 'loan', loan([x]), { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(A, 'loan', loan([x]), { 'Content-Type': 'text/plain' })).status, 403);
});
