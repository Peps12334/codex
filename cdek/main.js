import './style.css';
import { detectColumns, normalizeRows, readTable, templates } from './files.js';
import { createPicker } from './picker.js';
import { initOrderForm } from './order-form.js';
import { buildReport, reportFilename } from './export.js';
import { demoFile } from './demo.js';
import { reconcile, statuses } from './reconcile.js';
import { initAccount } from './account-ui.js';

const get = id => document.getElementById(id);
const kinds = { report: 'Отчёт о выплатах СДЭК', bank: 'Выписка банка' };
const inputs = {};
const submit = get('submit');
const demo = get('demo');
const results = get('results');
const all = document.querySelector('[name="filter"][value="all"]');
const integer = new Intl.NumberFormat('ru-RU');
let comparison;
let ownResult = false;
let orderForm;
const exportButton = get('export-excel');
const exportError = get('export-error');
const orderExportButton = get('export-orders');
const orderExportError = get('order-export-error');
let revision = 0;
const runCheck = initAccount();

function money(value) {
  if (value == null) return '—';
  const absolute = value < 0n ? -value : value;
  const fraction = absolute % 100n;
  const rubles = integer.format(absolute / 100n);
  return `${value < 0n ? '−' : ''}${rubles}${fraction ? ',' + String(fraction).padStart(2, '0') : ''} ₽`;
}

function clearResult() {
  revision++;
  comparison = undefined;
  ownResult = false;
  exportError.hidden = true;
  results.hidden = true;
  get('error').hidden = true;
  get('rows').replaceChildren();
  get('summary').replaceChildren();
  get('sources').textContent = '';
  get('bank-note').textContent = '';
}

for (const [kind, title] of Object.entries(kinds)) {
  const headings = templates[kind];
  inputs[kind] = createPicker({
    id: 'file-' + kind, title, headings,
    fields: ['Номер платёжного поручения', ...headings.slice(1)],
    onChange: () => {
      clearResult();
      submit.disabled = !Object.values(inputs).every(picker => picker.ready);
      if (kind === 'report') orderForm.syncReport();
    },
  });
  get('uploads').append(inputs[kind].element);
}

orderForm = initOrderForm(inputs.report, runCheck, () => {
  exportError.hidden = true;
  orderExportError.hidden = true;
});

async function downloadReport({ button, error, payouts, orders, filename, unchanged }) {
  error.hidden = true;
  button.disabled = true;
  try {
    const bytes = await buildReport(payouts, orders);
    if (!unchanged()) return;
    const url = URL.createObjectURL(new Blob([bytes], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  } catch {
    if (unchanged()) {
      error.textContent = 'Не удалось создать Excel-отчёт. Попробуйте скачать его ещё раз.';
      error.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
}

exportButton.addEventListener('click', () => {
  const payouts = comparison;
  const orders = orderForm.result;
  if (!payouts) return;
  downloadReport({
    button: exportButton, error: exportError, payouts, orders, filename: reportFilename(),
    unchanged: () => payouts === comparison && orders === orderForm.result,
  });
});

orderExportButton.addEventListener('click', () => {
  const orders = orderForm.result;
  if (!orders) return;
  downloadReport({
    button: orderExportButton, error: orderExportError, orders,
    filename: reportFilename(new Date(), 'proverka-zakazov-sdek'),
    unchanged: () => orders === orderForm.result,
  });
});

function drawRows() {
  if (!comparison) return;
  const rows = comparison.records.filter(row => all.checked || row.status !== 'match');
  const body = get('rows');
  body.replaceChildren();
  for (const { expected, actual, status, delta, reason } of rows) {
    const tr = body.insertRow();
    const values = [statuses[status], expected.id || '—', expected.date || '—', actual?.date || '—',
      money(expected.amount), money(actual?.amount), money(delta), reason];
    for (const value of values) tr.insertCell().textContent = value;
    tr.cells[0].className = 'status ' + status;
  }
  if (!rows.length) {
    const cell = body.insertRow().insertCell();
    cell.colSpan = 8;
    cell.textContent = 'Все выплаты совпали.';
  }
}

function showPayouts(result, names, own = false) {
  clearResult();
  comparison = result;
  ownResult = own;
  for (const [status, title] of Object.entries(statuses)) {
    const card = document.createElement('div');
    const count = document.createElement('strong');
    count.textContent = comparison.counts[status];
    card.className = status;
    card.append(count, title);
    get('summary').append(card);
  }
  get('sources').textContent = names.join(' · ');
  const note = get('bank-note');
  note.hidden = !comparison.bankUnnumbered;
  if (!note.hidden) {
    note.textContent = `Поступлений без номера в выписке: ${comparison.bankUnnumbered}. Часть совпадений могла остаться нераспознанной.`;
  }
  all.checked = true;
  drawRows();
  results.hidden = false;
  get('result-title').focus();
}

demo.addEventListener('click', async () => {
  clearResult();
  const initialRevision = revision;
  demo.disabled = true;
  get('progress').hidden = false;
  const keys = Object.keys(kinds);
  const files = keys.map(demoFile);
  try {
    const tables = await Promise.all(files.map((file, index) => readTable(file, templates[keys[index]])));
    if (revision !== initialRevision) return;
    const records = tables.map((table, index) => normalizeRows(table, detectColumns(table.columns, templates[keys[index]])));
    showPayouts(reconcile(...records), files.map(file => file.name));
  } catch (error) {
    if (revision !== initialRevision) return;
    get('error').hidden = false;
    get('error').textContent = error.message;
  } finally {
    get('progress').hidden = true;
    demo.disabled = false;
  }
});
get('upload').addEventListener('submit', event => {
  event.preventDefault();
  if (submit.disabled) return;
  if (comparison && ownResult) return get('result-title').focus();
  const states = Object.values(inputs);
  const records = states.map(({ table, positions }) => normalizeRows(table, positions));
  const names = states.map(({ input }) => input.files[0].name);
  const current = revision;
  get('error').hidden = true;
  runCheck({
    current: () => revision === current,
    calculate: () => reconcile(...records),
    show: result => showPayouts(result, names, true),
    fail: message => {
      get('error').textContent = message;
      get('error').hidden = false;
    },
  });
});
results.querySelector('.filters').addEventListener('change', drawRows);
get('reset').addEventListener('click', () => {
  get('upload').reset();
  for (const picker of Object.values(inputs)) picker.update();
  inputs.report.input.focus();
});
