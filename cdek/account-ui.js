class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function api(body) {
  const options = body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' };
  return fetch('/api/account', { ...options, signal: AbortSignal.timeout(25000) }).then(async response => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, data.error ?? 'Сервис временно недоступен.');
    return data;
  });
}

export function initAccount() {
  const get = id => document.getElementById(id);
  const dialog = get('login-dialog');
  const loginForm = get('login-form');
  const email = get('login-email');
  const code = get('login-code');
  const loginNote = get('login-note');
  const retry = get('retry-check');
  const checkoutLink = get('checkout-link');
  const refreshPayment = get('refresh-payment');
  let user = null;
  let enabled = false;
  let paused = true;
  let payments = false;
  let busy = false;
  let paymentBusy = false;
  let pending;
  let purchaseRequest;
  const returnUrl = new URL(location.href);
  let paymentId = returnUrl.searchParams.get('purchase');
  if (paymentId) {
    returnUrl.searchParams.delete('purchase');
    history.replaceState(null, '', returnUrl);
  }

  function notice(text) {
    get('account-panel').hidden = false;
    get('account-note').textContent = text;
  }
  function render() {
    get('free-checks-note').hidden = !paused;
    get('account-price-note').hidden = paused;
    get('login').hidden = !enabled || !!user;
    if (!enabled && dialog.open) dialog.close();
    get('logout').hidden = !user;
    get('account-balance').hidden = !user;
    get('account-balance').textContent = user ? `Осталось проверок: ${user.balance}` : '';
    get('buy').hidden = !user || !payments;
    get('purchase-price').hidden = !payments;
    get('buy').disabled = paymentBusy;
    get('logout').disabled = busy || paymentBusy;
    refreshPayment.hidden = !user || !payments;
    if (user && payments) get('account-panel').hidden = false;
    refreshPayment.disabled = paymentBusy;
    checkoutLink.hidden = !user || !checkoutLink.hasAttribute('href');
    retry.hidden = !pending || busy;
    for (const hint of document.querySelectorAll('.check-credit')) {
      hint.hidden = !user;
      hint.textContent = !user ? '' : user.free ? 'Доступна бесплатная проверка.' :
        user.balance ? `Доступно проверок: ${user.balance}.` : payments ?
          'Доступных проверок нет.' : 'Доступных проверок нет. Покупка пока недоступна.';
    }
    for (const button of document.querySelectorAll('.buy-check')) {
      button.hidden = !user || user.balance > 0 || !payments;
      button.disabled = paymentBusy;
    }
  }
  function applyBalance(data) {
    user = { ...user, balance: data.balance, free: data.free };
    render();
  }
  function openLogin() {
    if (!enabled) return;
    if (!dialog.open) dialog.showModal();
    (get('code-field').hidden ? email : code).focus();
  }
  function clearCode() {
    get('code-field').hidden = true;
    get('resend-code').hidden = true;
    get('login-submit').textContent = 'Отправить код';
    code.required = false;
    code.value = '';
    get('use-existing-code').hidden = false;
    loginNote.textContent = '';
  }
  function openCode() {
    get('code-field').hidden = get('resend-code').hidden = false;
    get('use-existing-code').hidden = true;
    get('login-submit').textContent = 'Войти';
    code.required = true;
    code.value = '';
    code.focus();
  }
  async function signIn(action) {
    const button = get('login-submit');
    const resend = get('resend-code');
    if (!enabled || button.disabled || !loginForm.reportValidity()) return;
    button.disabled = resend.disabled = true;
    email.readOnly = true;
    try {
      const data = await api({ action, email: email.value, ...(action === 'verify' ? { code: code.value } : {}) });
      if (action === 'send') {
        openCode();
        loginNote.textContent = 'Код отправлен. Проверьте почту.';
      } else {
        user = data.user;
        payments = data.payments;
        dialog.close();
        loginForm.reset();
        clearCode();
        notice('Вы вошли. Можно запустить проверку выбранных файлов.');
        render();
        if (paymentId) updatePayment('payment');
      }
    } catch (error) {
      loginNote.textContent = error.message;
    } finally {
      button.disabled = resend.disabled = false;
      email.readOnly = false;
    }
  }
  get('login').addEventListener('click', openLogin);
  get('close-login').addEventListener('click', () => dialog.close());
  get('use-existing-code').addEventListener('click', () => {
    if (email.reportValidity()) openCode();
  });
  email.addEventListener('input', clearCode);
  loginForm.addEventListener('submit', event => {
    event.preventDefault();
    signIn(get('code-field').hidden ? 'send' : 'verify');
  });
  get('resend-code').addEventListener('click', () => {
    code.required = false;
    signIn('send').finally(() => { code.required = !get('code-field').hidden; });
  });

  async function updatePayment(action) {
    if (!user) return openLogin();
    if (paymentBusy || busy) return;
    if (!payments) return notice('Тестовая оплата ещё не подключена.');
    paymentBusy = true;
    notice('Проверяем оплату…');
    render();
    try {
      if (action === 'buy') purchaseRequest ??= crypto.randomUUID();
      const data = await api({ action, id: action === 'buy' ? purchaseRequest : paymentId });
      user = data.user;
      paymentId = data.payment.id ?? null;
      const { status, url } = data.payment;
      if (url) checkoutLink.href = url;
      else checkoutLink.removeAttribute('href');
      if (['succeeded', 'canceled', 'none'].includes(status)) purchaseRequest = undefined;
      const messages = {
        succeeded: 'Проверка начислена.',
        canceled: 'Оплата не завершена: платёж отменён.',
        pending: 'Оплата не завершена. После оплаты обновите статус.',
        creating: 'Оплата не завершена. Нажмите «Купить проверку», чтобы продолжить создание платежа.',
        none: 'Покупка пока не найдена.',
      };
      notice(messages[status]);
    } catch (error) {
      notice(error.message);
    } finally {
      paymentBusy = false;
      render();
    }
  }
  get('buy').addEventListener('click', () => updatePayment('buy'));
  for (const button of document.querySelectorAll('.buy-check')) button.addEventListener('click', () => updatePayment('buy'));
  refreshPayment.addEventListener('click', () => updatePayment('payment'));
  get('logout').addEventListener('click', async () => {
    if (busy || paymentBusy) return;
    busy = true;
    render();
    try {
      if (pending) await api({ action: 'release', id: pending.id }).catch(() => {});
      await api({ action: 'logout' });
      user = pending = purchaseRequest = undefined;
      paymentId = null;
      checkoutLink.removeAttribute('href');
      get('account-panel').hidden = true;
    } catch (error) { notice(error.message); }
    finally { busy = false; render(); }
  });

  function applyState(state) {
    user = state.user;
    payments = state.payments;
    paused = state.paused === true;
    enabled = state.enabled === true;
    if (paused) {
      pending = undefined;
      get('account-panel').hidden = true;
    }
    render();
  }
  const initialized = api().then(state => {
    applyState(state);
    if (paymentId && user) updatePayment('payment');
    else if (paymentId && enabled) notice('Войдите, чтобы проверить статус оплаты.');
  }).catch(() => {});

  async function finish() {
    const task = pending;
    if (busy || !task) return;
    busy = true;
    render();
    try {
      if (!task.current()) {
        applyBalance(await api({ action: 'release', id: task.id }));
        pending = undefined;
        return;
      }
      if (task.stage === 'reserve') {
        const held = await api({ action: 'reserve', id: task.id });
        applyBalance(held);
        if (held.state !== 'held') {
          pending = undefined;
          task.fail(held.state === 'insufficient' ? (payments ? 'Доступных проверок нет. Купите одну проверку за 49 ₽.' :
            'Доступных проверок нет. Покупка пока недоступна.') :
            'Резерв недоступен. Запустите проверку заново.');
          return;
        }
        if (!task.current()) {
          applyBalance(await api({ action: 'release', id: task.id }));
          pending = undefined;
          return;
        }
        try { task.result = task.calculate(); }
        catch (error) {
          pending = undefined;
          const released = await api({ action: 'release', id: task.id }).catch(() => null);
          if (released) applyBalance(released);
          if (task.current()) task.fail(error.message);
          return;
        }
        task.stage = 'complete';
      }
      const completed = await api({ action: 'complete', id: task.id });
      applyBalance(completed);
      pending = undefined;
      if (!task.current()) return;
      if (completed.state === 'completed') {
        notice('Проверка завершена.');
        task.show(task.result);
      }
      else task.fail('Срок резерва истёк. Запустите проверку заново.');
    } catch (error) {
      if (error.status === 401) {
        user = null;
        pending = undefined;
        openLogin();
      } else {
        notice('Не удалось подтвердить проверку. Повторите запрос с тем же резервом.');
      }
    } finally {
      busy = false;
      render();
      if (pending) retry.focus();
    }
  }
  retry.addEventListener('click', finish);
  window.addEventListener('focus', async () => {
    const current = user;
    if (!current || busy || paymentBusy) return;
    const state = await api().catch(() => null);
    if (!state || user !== current || busy || paymentBusy) return;
    applyState(state);
  });
  render();
  return async function runCheck(task) {
    await initialized;
    if (!task.current()) return;
    if (paused) {
      let result;
      try { result = task.calculate(); }
      catch (error) { return task.fail(error.message); }
      return task.show(result);
    }
    if (!enabled) return task.fail('Вход временно недоступен.');
    if (!user) return openLogin();
    if (busy || paymentBusy) return;
    if (pending) return finish();
    pending = { ...task, id: crypto.randomUUID(), stage: 'reserve' };
    await finish();
  };
}
