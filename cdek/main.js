import './style.css';
import { detectColumns, normalizeRows, readTable, templates } from './files.js';
import { createPicker } from './picker.js';
import { initOrderForm } from './order-form.js';
import { buildReport, reportFilename } from './export.js';
import { demoFile } from './demo.js';
import { reconcile, statuses } from './reconcile.js';

const get = id => document.getElementById(id);
const kinds = { report: 'Отчёт о выплатах СДЭК', bank: 'Выписка банка' };
const inputs = {};
const submit = get('submit');
const demo = get('demo');
const results = get('results');
const all = document.querySelector('[name="filter"][value="all"]');
const integer = new Intl.NumberFormat('ru-RU');
let comparison;
let orderForm;
const exportButton = get('export-excel');
const exportError = get('export-error');
let revision = 0;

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
  const sample = demoFile(kind);
  const link = get('demo-' + kind);
  link.href = URL.createObjectURL(sample);
  link.download = sample.name;
}

orderForm = initOrderForm(inputs.report, () => { exportError.hidden = true; });

exportButton.addEventListener('click', async () => {
  const current = comparison;
  const orders = orderForm.result;
  if (!current) return;
  const filename = reportFilename();
  const unchanged = () => current === comparison && orders === orderForm.result;
  exportError.hidden = true;
  exportButton.disabled = true;
  try {
    const bytes = await buildReport(current, orders);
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
      exportError.textContent = 'Не удалось создать Excel-отчёт. Попробуйте скачать его ещё раз.';
      exportError.hidden = false;
    }
  } finally {
    exportButton.disabled = false;
  }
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

function run(report, bank, names) {
  clearResult();
  comparison = reconcile(report, bank);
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
    run(...records, files.map(file => file.name));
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
  const states = Object.values(inputs);
  run(...states.map(({ table, positions }) => normalizeRows(table, positions)),
    states.map(({ input }) => input.files[0].name));
});
results.querySelector('.filters').addEventListener('change', drawRows);
get('reset').addEventListener('click', () => {
  get('upload').reset();
  for (const picker of Object.values(inputs)) picker.update();
  inputs.report.input.focus();
});
