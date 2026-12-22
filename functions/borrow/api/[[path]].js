// 平板借用的後端（Cloudflare Pages Functions）。電量讀監控站同一份 data.json，借用紀錄存 D1（綁定名稱 DB）。
//   GET  /borrow/api/state   目前可借平板、我的借用；管理者另外看得到全部借用與借用人
//   POST /borrow/api/loan    { teacher, use, dueAt, ids }
//   POST /borrow/api/return  { loanId, deviceId? }   本人或管理者
//   POST /borrow/api/device  { id, lendable }        管理者
// 認人只看 Cloudflare Access 簽過名的 JWT，不信任一般標頭。管理者名單在 D1 的 admins 表（不寫在公開的程式碼裡）。
import rules from '../../../site/borrow/rules.js';

class Bad extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

// ── 認人 ──
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let keyCache = { at: 0, keys: [] };
async function accessKey(team, kid) {
  const find = () => keyCache.keys.find((k) => k.kid === kid);
  if (!find() || Date.now() - keyCache.at > 3600e3) {
    const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new Bad(503, '暫時無法確認登入身分，請稍後再試');
    keyCache = { at: Date.now(), keys: (await res.json()).keys || [] };
  }
  return find();
}
export async function identify(request, env) {
  // 本機開發用：DEV_EMAIL 只放在 .dev.vars，而且只有 localhost 有效
  if (env.DEV_EMAIL && new URL(request.url).hostname === 'localhost') return (request.headers.get('X-Dev-Email') || env.DEV_EMAIL).toLowerCase();
  const denied = new Bad(401, '請重新整理頁面並登入');
  const parts = (request.headers.get('Cf-Access-Jwt-Assertion') || '').split('.');
  if (parts.length !== 3 || !env.ACCESS_TEAM || !env.ACCESS_AUD) throw denied;
  let head, claims;
  try { [head, claims] = parts.slice(0, 2).map((p) => JSON.parse(new TextDecoder().decode(b64(p)))); } catch { throw denied; }
  if (head.alg !== 'RS256') throw denied;
  const jwk = await accessKey(env.ACCESS_TEAM, head.kid);
  if (!jwk) throw denied;
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const key = await crypto.subtle.importKey('jwk', jwk, alg, false, ['verify']);
  const signed = await crypto.subtle.verify(alg, key, b64(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  const now = Date.now() / 1000, allowed = env.ACCESS_AUD.split(',').map((s) => s.trim());
  if (!signed || claims.iss !== `https://${env.ACCESS_TEAM}` || !(claims.exp > now) || (claims.nbf && claims.nbf > now + 60)
    || ![].concat(claims.aud).some((a) => allowed.includes(a)) || !claims.email) throw denied;
  return claims.email.toLowerCase();
}

// ── 資料庫 ──
const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS loans (id TEXT PRIMARY KEY, email TEXT NOT NULL, teacher TEXT NOT NULL, use_for TEXT NOT NULL, borrowed_at TEXT NOT NULL, due_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS loan_items (loan_id TEXT NOT NULL REFERENCES loans(id), device_id TEXT NOT NULL, label TEXT NOT NULL, returned_at TEXT, returned_by TEXT, PRIMARY KEY (loan_id, device_id))',
  // 同一台平板同時只能有一筆未歸還：兩位老師同時按下借用時，由資料庫擋掉後到的那位
  'CREATE UNIQUE INDEX IF NOT EXISTS one_open_loan ON loan_items (device_id) WHERE returned_at IS NULL',
  'CREATE TABLE IF NOT EXISTS device_settings (device_id TEXT PRIMARY KEY, lendable INTEGER NOT NULL, updated_by TEXT NOT NULL, updated_at TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS admins (email TEXT PRIMARY KEY)',
];
let ready = null;
const ensureSchema = (db) => (ready ||= db.batch(SCHEMA.map((q) => db.prepare(q))).catch((e) => { ready = null; throw e; }));

const labelOf = (d) => (d.kind === 'other' || d.slot == null ? d.name : `${d.cartLabel} ${String(d.slot).padStart(2, '0')} 號`);

async function loadDevices(request, env) {
  const res = await env.ASSETS.fetch(new URL('/data.json', request.url));
  if (!res.ok) throw new Bad(503, '讀不到平板電量資料，請稍後再試');
  const data = await res.json();
  const [use, open, set] = await env.DB.batch([
    env.DB.prepare('SELECT i.device_id AS id, MAX(l.borrowed_at) AS borrowed, MAX(i.returned_at) AS returned FROM loan_items i JOIN loans l ON l.id = i.loan_id GROUP BY i.device_id'),
    env.DB.prepare('SELECT device_id AS id FROM loan_items WHERE returned_at IS NULL'),
    env.DB.prepare('SELECT device_id AS id, lendable FROM device_settings'),
  ]);
  const by = (r) => new Map(r.results.map((x) => [x.id, x]));
  const used = by(use), out = by(open), setting = by(set);
  const order = data.carts || [];
  const devices = data.devices.map((d) => {
    const id = String(d.id), s = setting.get(id);
    return {
      id, name: d.name, label: labelOf(d), cart: d.cartLabel, cartOrder: order.indexOf(d.cartLabel), slot: d.slot, battery: d.battery, reportedAt: d.reportedAt,
      lastBorrowedAt: used.get(id)?.borrowed || null, lastReturnedAt: used.get(id)?.returned || null, onLoan: out.has(id),
      disabled: s ? !s.lendable : d.kind !== 'student', // 預設只開放學生車；老師機和「其他」由管理者決定
    };
  });
  return { devices, generatedAt: data.generatedAt, staleHours: data.thresholds?.staleHours ?? 72 };
}

function groupLoans(rows, withEmail) {
  const m = new Map();
  for (const r of rows) {
    if (!m.has(r.id)) m.set(r.id, { id: r.id, teacher: r.teacher, use: r.use_for, borrowedAt: r.borrowed_at, dueAt: r.due_at, ...(withEmail && { email: r.email }), items: [] });
    m.get(r.id).items.push({ id: r.device_id, label: r.label, returnedAt: r.returned_at });
  }
  return [...m.values()];
}

async function getState(request, env, email, admin) {
  const inv = await loadDevices(request, env);
  // 管理者看全部；老師只看自己的。未歸還的一定列出，已歸還的取最近 50 筆
  const { results } = await env.DB.prepare(`SELECT l.*, i.device_id, i.label, i.returned_at FROM loans l JOIN loan_items i ON i.loan_id = l.id
    WHERE (?1 = 1 OR l.email = ?2) AND (l.id IN (SELECT loan_id FROM loan_items WHERE returned_at IS NULL)
      OR l.id IN (SELECT id FROM loans WHERE ?1 = 1 OR email = ?2 ORDER BY borrowed_at DESC LIMIT 50))
    ORDER BY l.borrowed_at DESC, i.rowid`).bind(admin ? 1 : 0, email).all();
  const last = await env.DB.prepare('SELECT teacher FROM loans WHERE email = ? ORDER BY borrowed_at DESC LIMIT 1').bind(email).first();
  return { me: { email, admin, teacher: last?.teacher || '' }, ...inv, devices: admin ? inv.devices : inv.devices.filter((d) => !d.disabled), loans: groupLoans(results, admin) };
}

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function createLoan(request, env, email, body) {
  const teacher = text(body.teacher, 30), use = text(body.use, 50), due = new Date(body.dueAt), now = new Date();
  if (!teacher) throw new Bad(400, '請填借用教師');
  if (!(due > now) || due - now > 60 * 86400e3) throw new Bad(400, '歸還時間要在現在之後，最長 60 天');
  if (!Array.isArray(body.ids) || body.ids.some((x) => typeof x !== 'string')) throw new Bad(400, '沒有選到平板');
  const ids = [...new Set(body.ids)];
  if (ids.length < 1 || ids.length > 40) throw new Bad(400, '一次可以借 1 到 40 台');
  const inv = await loadDevices(request, env), at = new Map(inv.devices.map((d) => [d.id, d]));
  const picked = ids.map((id) => at.get(id));
  if (picked.some((d) => !d || rules.blockReason(d, now.getTime(), inv.staleHours))) throw new Bad(409, '有平板剛剛被借走或不能借了，已更新推薦，請再確認一次');
  const id = crypto.randomUUID();
  try {
    await env.DB.batch([ // 同一個交易：任何一台被搶先借走，整筆都不會成立
      env.DB.prepare('INSERT INTO loans (id, email, teacher, use_for, borrowed_at, due_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, email, teacher, use, now.toISOString(), due.toISOString()),
      env.DB.prepare("INSERT INTO loan_items (loan_id, device_id, label) SELECT ?1, json_extract(value, '$.id'), json_extract(value, '$.label') FROM json_each(?2)")
        .bind(id, JSON.stringify(picked.map((d) => ({ id: d.id, label: d.label })))),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw new Bad(409, '有平板剛剛被別人借走了，已更新推薦，請再確認一次');
    throw e;
  }
  return { ok: true, count: ids.length };
}

async function returnLoan(env, email, admin, body) {
  const loan = await env.DB.prepare('SELECT email FROM loans WHERE id = ?').bind(text(body.loanId, 64)).first();
  if (!loan || (loan.email !== email && !admin)) throw new Bad(404, '找不到這筆借用');
  const one = body.deviceId == null ? null : text(String(body.deviceId), 64);
  const r = await env.DB.prepare('UPDATE loan_items SET returned_at = ?1, returned_by = ?2 WHERE loan_id = ?3 AND returned_at IS NULL AND (?4 IS NULL OR device_id = ?4)')
    .bind(new Date().toISOString(), email, body.loanId, one).run();
  return { ok: true, count: r.meta.changes };
}

async function setDevice(env, email, body) {
  const id = text(String(body.id ?? ''), 64);
  if (!id || typeof body.lendable !== 'boolean') throw new Bad(400, '資料不完整');
  await env.DB.prepare('INSERT INTO device_settings (device_id, lendable, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (device_id) DO UPDATE SET lendable = ?2, updated_by = ?3, updated_at = ?4')
    .bind(id, body.lendable ? 1 : 0, email, new Date().toISOString()).run();
  return { ok: true };
}

export async function onRequest({ request, env, params }) {
  try {
    const route = `${request.method} ${(params.path || []).join('/')}`;
    const email = await identify(request, env);
    let body = null;
    if (request.method === 'POST') { // 只收自己網頁送來的 JSON，擋掉別的網站冒用登入狀態
      if (request.headers.get('Origin') !== new URL(request.url).origin || !/^application\/json/.test(request.headers.get('Content-Type') || '')) throw new Bad(403, '不接受這個來源的要求');
      body = await request.json().catch(() => null);
      if (!body || typeof body !== 'object') throw new Bad(400, '資料格式不正確');
    }
    await ensureSchema(env.DB);
    const admin = !!(await env.DB.prepare('SELECT 1 FROM admins WHERE lower(email) = ?').bind(email).first());
    if (route === 'GET state') return json(await getState(request, env, email, admin));
    if (route === 'POST loan') return json(await createLoan(request, env, email, body));
    if (route === 'POST return') return json(await returnLoan(env, email, admin, body));
    if (route === 'POST device') {
      if (!admin) throw new Bad(403, '只有管理者可以調整');
      return json(await setDevice(env, email, body));
    }
    throw new Bad(404, '沒有這個功能');
  } catch (e) {
    if (e instanceof Bad) return json({ error: e.message }, e.status);
    console.error(e);
    return json({ error: '系統忙碌，請稍後再試' }, 500);
  }
}
