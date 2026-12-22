// 執行：node --test tests/borrow-identify.test.mjs　（登入簽章檢查，不需要伺服器）
import test from 'node:test';
import assert from 'node:assert';
import { identify } from '../functions/borrow/api/[[path]].js';

const env = { ACCESS_TEAM: 'team.example', ACCESS_AUD: 'aud-1,aud-2' };
const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
const good = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
const evil = await crypto.subtle.generateKey(alg, true, ['sign', 'verify']);
const jwk = { ...(await crypto.subtle.exportKey('jwk', good.publicKey)), kid: 'k1' };
globalThis.fetch = async () => new Response(JSON.stringify({ keys: [jwk] }));
const enc = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
async function req(claims = {}, { key = good, head = {} } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${enc({ alg: 'RS256', kid: 'k1', ...head })}.${enc({ iss: 'https://team.example', aud: ['aud-2'], email: 'Teacher@School.tw', exp: now + 60, ...claims })}`;
  const sig = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key.privateKey, Buffer.from(body))).toString('base64url');
  return new Request('https://site.example/borrow/api/state', { headers: { 'Cf-Access-Jwt-Assertion': `${body}.${sig}` } });
}
const denied = { status: 401 };
test('正確的登入取得小寫 Email', async () => assert.equal(await identify(await req(), env), 'teacher@school.tw'));
test('別人的金鑰簽的不收', async () => assert.rejects(identify(await req({}, { key: evil }), env), denied));
test('過期、別的應用程式、別的團隊、沒有 Email 都不收', async () => {
  for (const c of [{ exp: 1 }, { aud: ['other'] }, { iss: 'https://evil.example' }, { email: undefined }]) await assert.rejects(identify(await req(c), env), denied);
});
test('不能改用無簽章演算法', async () => assert.rejects(identify(await req({}, { head: { alg: 'none' } }), env), denied));
test('只帶 Email 標頭、或在正式網域帶 DEV_EMAIL 都沒用', async () => {
  const r = new Request('https://site.example/borrow/api/state', { headers: { 'Cf-Access-Authenticated-User-Email': 'a@b.c', 'X-Dev-Email': 'a@b.c' } });
  await assert.rejects(identify(r, { ...env, DEV_EMAIL: 'a@b.c' }), denied);
});
