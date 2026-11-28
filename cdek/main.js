import './style.css';
import { detectColumns, normalizeRows, readTable, templates, validColumns } from './files.js';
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
  results.hidden = true;
  get('error').hidden = true;
  get('rows').replaceChildren();
  get('summary').replaceChildren();
  get('sources').textContent = '';
  get('bank-note').textContent = '';
}

function updateSubmit() {
  submit.disabled = !Object.values(inputs).every(({ table, positions }) =>
    table && validColumns(positions, table.columns.length));
}

function showMapping(state, kind) {
  const { columns, data } = state.table;
  const labels = columns.map((name, index) => `${index + 1}. ${name || 'Без заголовка'}`);
  const mapping = state.mapping;
  const table = mapping.querySelector('table');
  const headings = table.tHead.insertRow();
  for (const label of labels) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    headings.append(cell);
  }
  for (const { cells } of data.slice(0, 3)) {
    const row = table.tBodies[0].insertRow();
    for (const index of columns.keys()) row.insertCell().textContent = cells[index] ?? '—';
  }
  const fieldNames = ['Номер платёжного поручения', templates[kind][1], templates[kind][2]];
  fieldNames.forEach((name, field) => {
    const label = document.createElement('label');
    const select = document.createElement('select');
    label.textContent = name;
    select.add(new Option('Выберите колонку', '-1'));
    labels.forEach((text, index) => select.add(new Option(text, index)));
    select.value = state.positions[field];
    select.addEventListener('change', () => {
      clearResult();
      state.positions[field] = Number(select.value);
      mapping.querySelector('.mapping-error').hidden = state.positions.includes(-1) ||
        validColumns(state.positions, columns.length);
      updateSubmit();
    });
    label.append(select);
    mapping.querySelector('.mapping-fields').append(label);
  });
  mapping.hidden = false;
}

async function updateSelection(kind) {
  const state = inputs[kind];
  const { input, mapping, error, progress } = state;
  const file = input.files[0];
  const request = ++state.request;
  clearResult();
  state.table = null;
  state.positions = [];
  const selected = input.nextElementSibling;
  selected.hidden = !file;
  selected.querySelector('.filename').textContent = file?.name ?? '';
  mapping.hidden = true;
  for (const selector of ['thead', 'tbody', '.mapping-fields']) mapping.querySelector(selector).replaceChildren();
  mapping.querySelector('.mapping-error').hidden = true;
  error.hidden = true;
  progress.hidden = !file;
  updateSubmit();
  if (!file) return;
  try {
    const table = await readTable(file);
    if (request !== state.request) return;
    state.table = table;
    state.positions = detectColumns(table.columns, kind);
    if (!validColumns(state.positions, table.columns.length)) showMapping(state, kind);
  } catch (failure) {
    if (request !== state.request) return;
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    if (request === state.request) {
      progress.hidden = true;
      updateSubmit();
    }
  }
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
  input.addEventListener('change', () => updateSelection(kind));
  fragment.querySelector('.remove').addEventListener('click', () => {
    input.value = '';
    updateSelection(kind);
    input.focus();
  });
  inputs[kind] = {
    input, request: 0, table: null, positions: [],
    mapping: fragment.querySelector('.mapping'),
    error: fragment.querySelector('.file-error'),
    progress: fragment.querySelector('.file-progress'),
  };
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
    const tables = await Promise.all(files.map(readTable));
    if (revision !== initialRevision) return;
    const records = tables.map((table, index) => normalizeRows(table, detectColumns(table.columns, keys[index])));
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
document.querySelector('.filters').addEventListener('change', drawRows);
get('reset').addEventListener('click', () => {
  get('upload').reset();
  for (const kind of Object.keys(inputs)) updateSelection(kind);
  inputs.report.input.focus();
});
