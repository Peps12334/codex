export function checkout({ env, origin, request, purchase, uuid, fail }) {
  const shop = env.YOOKASSA_SHOP_ID;
  const secret = env.YOOKASSA_TEST_SECRET_KEY;
  const enabled = Boolean(shop && secret && env.YOOKASSA_MODE === 'test');
  const amount = { value: '49.00', currency: 'RUB' };
  const base = 'https://api.yookassa.ru/v3/payments';

  async function provider(row, id) {
    if (id && !uuid(id)) fail(502, 'ЮKassa вернула некорректный платёж.');
    const create = !id;
    if (create && Date.now() - Date.parse(row.created_at) >= 23 * 3600000) {
      fail(409, 'Статус старой покупки неизвестен. Обратитесь в поддержку перед повторной оплатой.');
    }
    const returnUrl = new URL('/', origin);
    returnUrl.searchParams.set('purchase', row.id);
    const response = await request(create ? base : base + '/' + id, {
      method: create ? 'POST' : 'GET',
      headers: {
        Authorization: 'Basic ' + Buffer.from(shop + ':' + secret).toString('base64'),
        ...(create ? { 'Content-Type': 'application/json', 'Idempotence-Key': row.id } : {}),
      },
      body: create ? JSON.stringify({
        amount, capture: true, confirmation: { type: 'redirect', return_url: returnUrl.href },
        description: 'Одна проверка СДЭК (тест)', metadata: { purchase_id: row.id, user_id: row.user_id },
      }) : undefined,
      redirect: 'error', signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) fail(502, 'ЮKassa временно недоступна. Повторите запрос позже.');
    return response.json();
  }

  async function verified(row, payment, expectedId) {
    const status = payment.status === 'waiting_for_capture' ? 'pending' : payment.status;
    if (!uuid(payment.id) || (expectedId && payment.id !== expectedId) ||
        (row.provider_id && payment.id !== row.provider_id) || payment.test !== true ||
        payment.amount?.value !== amount.value || payment.amount?.currency !== amount.currency ||
        String(payment.recipient?.account_id) !== shop || payment.metadata?.purchase_id !== row.id ||
        payment.metadata?.user_id !== row.user_id || !['succeeded', 'pending', 'canceled'].includes(status) ||
        (status === 'succeeded' && payment.paid !== true)) {
      fail(502, 'Не удалось подтвердить параметры тестового платежа.');
    }
    const saved = await purchase(row.user_id, 'sync', row.id, payment.id, status);
    if (!saved) fail(409, 'Платёж не связан с этой покупкой.');
    const url = payment.confirmation?.confirmation_url;
    return { id: saved.id, status: saved.status,
      url: saved.status === 'pending' && typeof url === 'string' && url.startsWith('https://') ? url : null };
  }

  async function status(row, allowCreate) {
    if (!enabled) fail(503, 'Тестовая оплата ещё не подключена.');
    if (!row) return { status: 'none' };
    if (['succeeded', 'canceled'].includes(row.status) || (!row.provider_id && !allowCreate)) {
      return { id: row.id, status: row.status };
    }
    const payment = await provider(row, row.provider_id);
    if (!row.provider_id && payment.status === 'succeeded') {
      return verified(row, await provider(row, payment.id), payment.id);
    }
    return verified(row, payment, row.provider_id);
  }

  async function webhook(body) {
    if (!enabled) fail(503, 'Тестовая оплата ещё не подключена.');
    if (!['payment.succeeded', 'payment.canceled'].includes(body.event)) return {};
    const notice = body.object;
    const id = notice?.id;
    const owner = notice?.metadata?.user_id;
    const key = notice?.metadata?.purchase_id;
    if (!uuid(id) || !uuid(owner) || !uuid(key)) return {};
    const row = await purchase(owner, 'get', key);
    if (!row || (row.provider_id && row.provider_id !== id) || ['succeeded', 'canceled'].includes(row.status)) return {};
    await verified(row, await provider(row, id), id);
    return {};
  }
  return { enabled, status, webhook };
}
