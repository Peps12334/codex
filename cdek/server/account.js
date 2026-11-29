import { createHash, createHmac, randomBytes } from 'node:crypto';
import { checkout } from './payments.js';

const cookie = 'cdek_session';
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new RequestError(status, message); }

async function bodyOf(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) fail(415, 'Ожидается запрос JSON.');
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  let text = req.body == null ? '' : String(req.body);
  if (req.body == null) {
    for await (const chunk of req) {
      text += chunk;
      if (text.length > 16384) fail(413, 'Запрос слишком большой.');
    }
  }
  try { return JSON.parse(text); } catch { fail(400, 'Некорректный запрос.'); }
}

export function createAccountHandler({ env = process.env, request = fetch } = {}) {
  const origin = env.CDEK_APP_ORIGIN?.replace(/\/$/, '');
  const supabase = env.SUPABASE_URL?.replace(/\/$/, '');
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY;
  const authKey = env.SUPABASE_ANON_KEY;
  const paused = env.CDEK_PUBLIC_SIGN_IN === 'paused' ||
    (env.VERCEL_ENV === 'production' && env.CDEK_PUBLIC_SIGN_IN !== 'enabled');
  const enabled = Boolean(origin && supabase && serviceKey && authKey);
  const sessionCookie = (value, maxAge) =>
    `${cookie}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${origin?.startsWith('https:') ? '; Secure' : ''}`;

  async function database(path, { method = 'GET', body } = {}) {
    const response = await request(supabase + '/rest/v1/' + path, {
      method, headers: { apikey: serviceKey, Authorization: 'Bearer ' + serviceKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) fail(503, 'Учёт проверок временно недоступен. Попробуйте ещё раз.');
    return response.status === 204 || response.status === 201 ? null : response.json();
  }
  const rpc = (name, body) => database('rpc/cdek_' + name, { method: 'POST', body });
  const ledger = (user, action, id = null) => rpc('ledger', { p_user: user, p_action: action, p_id: id });
  const purchase = (user, action, id = null, provider = null, status = null) =>
    rpc('purchase', { p_user: user, p_action: action, p_id: id, p_provider: provider, p_status: status });
  const payments = checkout({ env, origin, request, purchase, uuid, fail });

  async function auth(path, body) {
    const response = await request(supabase + '/auth/v1/' + path, {
      method: 'POST', headers: { apikey: authKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
    });
    if (response.status === 429) fail(429, 'Слишком много попыток. Подождите и попробуйте снова.');
    if (response.status >= 500) fail(503, 'Почтовый вход временно недоступен.');
    if (!response.ok) fail(400, path === 'verify' ? 'Код неверен или истёк.' : 'Не удалось отправить код.');
    return path === 'verify' ? response.json() : null;
  }

  async function limit(req, email, action) {
    const hashed = value => createHmac('sha256', serviceKey).update(value).digest('hex');
    const ip = String((env.VERCEL && req.headers['x-vercel-forwarded-for']) || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
    const send = action === 'send';
    const limits = [[action + ':network:' + ip, send ? 20 : 60, 900], [action + ':email:' + email, send ? 3 : 6, 900]];
    if (send) limits.unshift(['cooldown:' + email, 1, 60]);
    for (const [key, count, seconds] of limits) {
      if (!await rpc('rate', { p_key: hashed(key), p_limit: count, p_seconds: seconds })) {
        fail(429, 'Слишком много попыток. Подождите перед следующей попыткой.');
      }
    }
  }

  function tokenOf(req) {
    const token = (req.headers.cookie ?? '').match(/(?:^|;\s*)cdek_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    return token ? digest(token) : null;
  }
  async function currentUser(req) {
    const token = tokenOf(req);
    if (!token) return null;
    const [session] = await database('cdek_sessions?select=user_id&token_hash=eq.' + token +
      '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()));
    return session?.user_id ?? null;
  }
  async function clearSession(req) {
    const token = tokenOf(req);
    if (token) await database('cdek_sessions?token_hash=eq.' + token, { method: 'DELETE' });
  }

  return async function accountHandler(req, res) {
    const respond = (status, value) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(JSON.stringify(value));
    };
    try {
      if (paused) {
        if (req.method === 'GET') return respond(200, { enabled: false, paused: true, payments: false, user: null });
        if (req.method === 'POST') fail(503, 'Вход временно недоступен.');
        fail(405, 'Метод не поддерживается.');
      }
      if (req.method === 'GET') {
        const user = enabled ? await currentUser(req) : null;
        return respond(200, { enabled, payments: enabled && payments.enabled,
          user: user ? { id: user, ...await ledger(user, 'balance') } : null });
      }
      if (req.method !== 'POST') fail(405, 'Метод не поддерживается.');
      const isWebhook = new URL(req.url, 'http://localhost').searchParams.get('webhook') === 'yookassa';
      if (!enabled) fail(503, 'Вход ещё не подключён.');
      if (!isWebhook && req.headers.origin !== origin) fail(403, 'Источник запроса не разрешён.');
      const body = await bodyOf(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Некорректный запрос.');
      if (isWebhook) return respond(200, await payments.webhook(body));
      const { action, id } = body;
      if (action === 'send' || action === 'verify') {
        const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Укажите корректный email.');
        if (action === 'verify' && (typeof body.code !== 'string' || !/^\d{6,10}$/.test(body.code))) fail(400, 'Введите цифровой код из письма.');
        await limit(req, email, action);
        if (action === 'send') {
          await auth('otp', { email, create_user: true });
          return respond(200, { state: 'sent' });
        }
        const { user } = await auth('verify', { email, token: body.code, type: 'email' });
        if (!uuid(user?.id) || !user.email_confirmed_at || user.email?.toLowerCase() !== email) fail(403, 'Почта не подтверждена.');
        const balance = await ledger(user.id, 'init');
        const token = randomBytes(32).toString('hex');
        await clearSession(req);
        await database('cdek_sessions', { method: 'POST', body: { token_hash: digest(token), user_id: user.id } });
        res.setHeader('Set-Cookie', sessionCookie(token, 604800));
        return respond(200, { user: { id: user.id, ...balance }, payments: payments.enabled });
      }
      if (action === 'logout') {
        await clearSession(req);
        res.setHeader('Set-Cookie', sessionCookie('', 0));
        return respond(200, {});
      }
      const user = await currentUser(req);
      if (!user) fail(401, 'Войдите в аккаунт.');
      if (['reserve', 'complete', 'release'].includes(action) && uuid(id)) {
        return respond(200, await ledger(user, action, id));
      }
      if (['buy', 'payment'].includes(action) && (uuid(id) || (id == null && action === 'payment'))) {
        if (!payments.enabled) fail(503, 'Тестовая оплата ещё не подключена.');
        const row = await purchase(user, action === 'buy' ? 'start' : id ? 'get' : 'latest', id ?? null);
        const payment = await payments.status(row, action === 'buy');
        return respond(200, { payment, user: { id: user, ...await ledger(user, 'balance') } });
      }
      fail(400, 'Неизвестное действие.');
    } catch (error) {
      respond(error.status ?? 503, { error: error.status ? error.message : 'Сервис временно недоступен. Попробуйте ещё раз.' });
    }
  };
}
