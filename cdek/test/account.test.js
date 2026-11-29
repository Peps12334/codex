import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createAccountHandler } from '../server/account.js';

test('production defaults to demo-only and paused requests never reach upstream', async () => {
  const env = {
    VERCEL_ENV: 'production', CDEK_APP_ORIGIN: 'https://cdek.example.test',
    SUPABASE_URL: 'https://db.example.test', SUPABASE_ANON_KEY: 'mock-anon',
    SUPABASE_SERVICE_ROLE_KEY: 'mock-service',
  };
  let upstreamCalls = 0;
  for (const settings of [env, { ...env, VERCEL_ENV: 'preview', CDEK_PUBLIC_SIGN_IN: 'paused' }]) {
    const handler = createAccountHandler({ env: settings, request: () => { upstreamCalls++; throw new Error('Unexpected upstream request'); } });
    for (const action of [null, 'send', 'verify', 'reserve', 'complete', 'release']) {
      const res = { setHeader() {}, end(body) { this.data = JSON.parse(body); } };
      await handler({
        method: action ? 'POST' : 'GET', url: '/api/account',
        headers: { cookie: 'cdek_session=' + 'a'.repeat(64), origin: env.CDEK_APP_ORIGIN, 'content-type': 'application/json' },
        body: { action, email: 'synthetic@example.test', code: '123456', id: randomUUID() },
      }, res);
      assert.equal(res.statusCode, action ? 503 : 200);
      assert.deepEqual(res.data, action ? { error: 'Вход временно недоступен.' } :
        { enabled: false, paused: true, payments: false, user: null });
    }
  }
  assert.equal(upstreamCalls, 0);
});

test('OTP, reservations, and verified test purchases', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec('create schema auth; create table auth.users (id uuid primary key); create role anon; create role authenticated; create role service_role;');
  const schema = await readFile(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec(schema);
  const users = { 'one@example.test': randomUUID(), 'two@example.test': randomUUID() };
  for (const id of Object.values(users)) await db.query('insert into auth.users values ($1)', [id]);
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from public.cdek_accounts'), /permission denied/);
  await assert.rejects(db.query('select public.cdek_ledger(null, $1)', ['balance']), /permission denied/);
  await db.exec('reset role');

  const providerPayments = new Map();
  let providerCreates = 0;
  let loseCreateResponse = false;
  const json = value => Response.json(value);
  async function upstream(raw, options) {
    const url = new URL(raw);
    const path = url.pathname;
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.hostname === 'api.yookassa.ru') {
      if (options.method === 'GET') {
        return json([...providerPayments.values()].find(payment => payment.id === path.split('/').at(-1)));
      }
      assert.deepEqual(body.amount, { value: '49.00', currency: 'RUB' });
      assert.equal(body.capture, true);
      const key = options.headers['Idempotence-Key'];
      assert.equal(key, body.metadata.purchase_id);
      assert.equal(new URL(body.confirmation.return_url).searchParams.get('purchase'), key);
      providerCreates++;
      if (!providerPayments.has(key)) providerPayments.set(key, {
        id: randomUUID(), status: 'pending', paid: false, test: true, amount: body.amount,
        recipient: { account_id: '123' }, metadata: body.metadata,
        confirmation: { confirmation_url: 'https://yoomoney.ru/test-checkout' },
      });
      if (loseCreateResponse) {
        loseCreateResponse = false;
        throw new Error('Provider response lost');
      }
      return json(providerPayments.get(key));
    }
    if (path.endsWith('/otp')) return json({});
    if (path.endsWith('/verify')) {
      if (body.token !== '654321' && body.token !== '87654321' || !users[body.email]) return new Response(null, { status: 400 });
      assert.equal(body.type, 'email');
      return json({ user: { id: users[body.email], email: body.email, email_confirmed_at: '2026-11-28' } });
    }
    if (path.endsWith('/cdek_sessions')) {
      if (options.method === 'POST') {
        await db.query('insert into public.cdek_sessions (token_hash,user_id) values ($1,$2)', [body.token_hash, body.user_id]);
        return new Response(null, { status: 201 });
      }
      const args = [url.searchParams.get('token_hash').slice(3)];
      if (options.method === 'DELETE') {
        await db.query('delete from public.cdek_sessions where token_hash=$1', args);
        return new Response(null, { status: 204 });
      }
      return json((await db.query('select user_id from public.cdek_sessions where token_hash=$1 and expires_at>now()', args)).rows);
    }
    const routine = path.split('/').at(-1);
    const signatures = { cdek_rate: ['p_key', 'p_limit', 'p_seconds'], cdek_ledger: ['p_user', 'p_action', 'p_id'],
      cdek_purchase: ['p_user', 'p_action', 'p_id', 'p_provider', 'p_status'] };
    const args = signatures[routine].map(key => body[key]);
    const bindings = args.map((_, index) => '$' + (index + 1)).join(',');
    const { rows } = await db.query(`select public.${routine}(${bindings}) as result`, args);
    return json(rows[0].result);
  }

  const origin = 'https://cdek.example.test';
  const handler = createAccountHandler({
    env: { VERCEL_ENV: 'production', CDEK_PUBLIC_SIGN_IN: 'enabled',
      CDEK_APP_ORIGIN: origin, SUPABASE_URL: 'https://db.example.test', SUPABASE_ANON_KEY: 'mock-anon',
      SUPABASE_SERVICE_ROLE_KEY: 'mock-service', YOOKASSA_MODE: 'test', YOOKASSA_SHOP_ID: '123', YOOKASSA_TEST_SECRET_KEY: 'mock' },
    request: upstream,
  });
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/account';
  async function call(body, cookie, { webhook = false, from = origin } = {}) {
    const headers = { Origin: from, ...(cookie ? { Cookie: cookie } : {}) };
    const response = await fetch(endpoint + (webhook ? '?webhook=yookassa' : ''), body ? {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : { headers });
    return { status: response.status, cookie: response.headers.get('set-cookie'), data: await response.json() };
  }

  assert.equal((await call()).data.user, null);
  assert.equal((await call({ action: 'reserve', id: randomUUID() })).status, 401);
  assert.equal((await call({ action: 'send', email: 'one@example.test' }, null, { from: 'https://other.test' })).status, 403);
  assert.equal((await call({ action: 'send', email: 'ONE@example.test ' })).data.state, 'sent');
  assert.equal((await call({ action: 'send', email: 'one@example.test' })).status, 429);
  const login = (email, code = '654321') => call({ action: 'verify', email, code });
  for (let attempt = 0; attempt < 6; attempt++) assert.equal((await login('blocked@example.test', '000000')).status, 400);
  assert.equal((await login('blocked@example.test', '000000')).status, 429);
  const a = await login('one@example.test');
  const a2 = await login('one@example.test');
  const b = await login('two@example.test', '87654321');
  for (const loginResult of [a, a2, b]) {
    assert.equal(loginResult.status, 200);
    assert.match(loginResult.cookie, /HttpOnly; SameSite=Lax; Max-Age=604800; Secure/);
    assert.equal(loginResult.data.user.balance, 1);
  }
  const [cookieA, cookieA2, cookieB] = [a, a2, b].map(row => row.cookie.split(';')[0]);
  const reserveIds = [randomUUID(), randomUUID()];
  const attempted = await Promise.all([cookieA, cookieA2].map((cookie, index) =>
    call({ action: 'reserve', id: reserveIds[index] }, cookie)));
  assert.deepEqual(attempted.map(row => row.data.state).sort(), ['held', 'insufficient']);
  const held = reserveIds[attempted.findIndex(row => row.data.state === 'held')];
  const operate = async (action, id, cookie = cookieA) => (await call({ action, id }, cookie)).data;
  assert.equal((await operate('complete', held, cookieB)).state, 'unknown');
  assert.equal((await operate('release', held, cookieB)).state, 'unknown');
  assert.equal((await operate('reserve', held)).state, 'held');
  await db.query("update public.cdek_reservations set expires_at=now()-interval '1 second' where id=$1", [held]);
  assert.equal((await operate('complete', held)).state, 'expired');
  const ready = randomUUID();
  assert.equal((await operate('reserve', ready)).state, 'held');
  assert.equal((await operate('complete', ready)).balance, 0);
  assert.equal((await operate('complete', ready)).state, 'completed');
  assert.equal((await login('one@example.test')).data.user.balance, 0);

  const purchaseRequest = randomUUID();
  loseCreateResponse = true;
  assert.equal((await call({ action: 'buy', id: purchaseRequest }, cookieA)).status, 503);
  const waiting = await operate('buy', purchaseRequest);
  const purchase = waiting.payment.id;
  assert.equal(waiting.payment.status, 'pending');
  assert.equal(waiting.user.balance, 0);
  assert.equal(providerPayments.size, 1);
  assert.equal((await operate('payment', purchase)).payment.status, 'pending');
  assert.equal((await operate('payment', purchase, cookieB)).payment.status, 'none');
  const payment = providerPayments.get(purchase);
  const notify = () => call({ event: 'payment.succeeded', object: payment }, null, { webhook: true });
  payment.status = 'succeeded';
  payment.paid = true;
  payment.amount = { value: '48.00', currency: 'RUB' };
  assert.equal((await notify()).status, 502);
  assert.equal((await call(null, cookieA)).data.user.balance, 0);
  payment.amount = { value: '49.00', currency: 'RUB' };
  payment.test = false;
  assert.equal((await notify()).status, 502);
  payment.test = true;
  assert.equal((await notify()).status, 200);
  assert.equal((await notify()).status, 200);
  assert.equal((await operate('payment', purchase)).user.balance, 1);
  assert.equal((await operate('buy', purchaseRequest)).payment.id, purchase);
  assert.equal(providerCreates, 2);

  const next = await operate('buy', randomUUID());
  providerPayments.get(next.payment.id).status = 'canceled';
  const canceled = await operate('payment', next.payment.id);
  assert.equal(canceled.payment.status, 'canceled');
  assert.equal(canceled.user.balance, 1);
  const released = randomUUID();
  assert.equal((await operate('reserve', released)).state, 'held');
  assert.equal((await operate('release', released)).balance, 1);
  assert.equal((await operate('complete', released)).state, 'expired');
  await call({ action: 'logout' }, cookieA);
  assert.equal((await call(null, cookieA)).data.user, null);
  assert.equal((await call(null, cookieB)).data.user.balance, 1);
});
