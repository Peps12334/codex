import './style.css';
import { readFile, templates } from './files.js';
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

function money(value) {
  if (value == null) return '—';
  const absolute = value < 0n ? -value : value;
  const fraction = absolute % 100n;
  const rubles = integer.format(absolute / 100n);
  return `${value < 0n ? '−' : ''}${rubles}${fraction ? ',' + String(fraction).padStart(2, '0') : ''} ₽`;
}

function clearResult() {
  comparison = undefined;
  results.hidden = true;
  get('error').hidden = true;
  get('rows').replaceChildren();
  get('summary').replaceChildren();
  get('sources').textContent = '';
  get('bank-note').textContent = '';
}

function updateSelection() {
  clearResult();
  for (const input of Object.values(inputs)) {
    const file = input.files[0];
    const selected = input.nextElementSibling;
    selected.hidden = !file;
    selected.querySelector('.filename').textContent = file?.name ?? '';
  }
  submit.disabled = !Object.values(inputs).every(input => input.files.length);
}

for (const [kind, title] of Object.entries(kinds)) {
  const fragment = get('picker').content.cloneNode(true);
  const input = fragment.querySelector('input');
  const label = fragment.querySelector('label');
  const columns = fragment.querySelector('.columns');
  input.id = 'file-' + kind;
  columns.id = 'columns-' + kind;
  input.setAttribute('aria-describedby', columns.id);
  label.htmlFor = input.id;
  label.textContent = title;
  columns.textContent = 'Колонки демонстрационного шаблона: ' + templates[kind].join(', ') + '.';
  input.addEventListener('change', updateSelection);
  fragment.querySelector('.remove').addEventListener('click', () => {
    input.value = '';
    updateSelection();
    input.focus();
  });
  inputs[kind] = input;
  get('uploads').append(fragment);
  const sample = demoFile(kind);
  const link = get('demo-' + kind);
  link.href = URL.createObjectURL(sample);
  link.download = sample.name;
}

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

async function run(report, bank) {
  clearResult();
  const controls = document.querySelectorAll('#upload button, #upload input, #demo');
  for (const control of controls) control.disabled = true;
  get('progress').hidden = false;
  try {
    const [expected, actual] = await Promise.all([readFile(report, 'report'), readFile(bank, 'bank')]);
    comparison = reconcile(expected, actual);
    for (const [status, title] of Object.entries(statuses)) {
      const card = document.createElement('div');
      const count = document.createElement('strong');
      count.textContent = comparison.counts[status];
      card.className = status;
      card.append(count, title);
      get('summary').append(card);
    }
    get('sources').textContent = `${report.name} · ${bank.name}`;
    const note = get('bank-note');
    note.hidden = !comparison.bankUnnumbered;
    if (!note.hidden) {
      note.textContent = `Поступлений без номера в выписке: ${comparison.bankUnnumbered}. Часть совпадений могла остаться нераспознанной.`;
    }
    all.checked = true;
    drawRows();
    results.hidden = false;
    get('result-title').focus();
  } catch (error) {
    get('error').hidden = false;
    get('error').textContent = error.message;
  } finally {
    get('progress').hidden = true;
    for (const control of controls) control.disabled = false;
    submit.disabled = !inputs.report.files.length || !inputs.bank.files.length;
  }
}

demo.addEventListener('click', () => run(demoFile('report'), demoFile('bank')));
get('upload').addEventListener('submit', event => {
  event.preventDefault();
  if (inputs.report.files.length && inputs.bank.files.length) run(inputs.report.files[0], inputs.bank.files[0]);
});
document.querySelector('.filters').addEventListener('change', drawRows);
get('reset').addEventListener('click', () => {
  get('upload').reset();
  updateSelection();
  inputs.report.focus();
});
