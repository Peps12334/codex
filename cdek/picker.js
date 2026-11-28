import { detectColumns, readTable, validColumns } from './files.js';

export function columnControls(root, table, fields, positions, onChange) {
  for (const selector of ['thead', 'tbody', '.mapping-fields']) root.querySelector(selector).replaceChildren();
  root.querySelector('.mapping-error').hidden = true;
  const labels = table.columns.map((name, index) => `${index + 1}. ${name || 'Без заголовка'}`);
  const preview = root.querySelector('table');
  const headings = preview.tHead.insertRow();
  for (const text of labels) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = text;
    headings.append(cell);
  }
  for (const { cells } of table.data.slice(0, 3)) {
    const row = preview.tBodies[0].insertRow();
    for (const index of table.columns.keys()) row.insertCell().textContent = cells[index] ?? '—';
  }
  fields.forEach((name, field) => {
    const label = document.createElement('label');
    const select = document.createElement('select');
    label.textContent = name;
    select.add(new Option('Выберите колонку', '-1'));
    labels.forEach((text, index) => select.add(new Option(text, index)));
    select.value = positions[field];
    select.addEventListener('change', () => {
      positions[field] = Number(select.value);
      root.querySelector('.mapping-error').hidden = positions.includes(-1) ||
        validColumns(positions, table.columns.length, fields.length);
      onChange();
    });
    label.append(select);
    root.querySelector('.mapping-fields').append(label);
  });
  root.hidden = false;
}

export function createPicker({ id, title, headings, fields = headings, onChange }) {
  const element = document.getElementById('picker').content.firstElementChild.cloneNode(true);
  const input = element.querySelector('input');
  const label = element.querySelector('label');
  const columns = element.querySelector('.columns');
  const selected = element.querySelector('.selected');
  const mapping = element.querySelector('.mapping');
  const error = element.querySelector('.file-error');
  const progress = element.querySelector('.file-progress');
  let request = 0;
  input.id = id;
  columns.id = id + '-columns';
  input.setAttribute('aria-describedby', columns.id);
  label.htmlFor = id;
  label.textContent = title;
  columns.textContent = 'Колонки демонстрационного шаблона: ' + headings.join(', ') + '.';
  const state = {
    input, element, table: null, positions: [],
    get ready() { return this.table && validColumns(this.positions, this.table.columns.length, fields.length); },
    async update() {
      const current = ++request;
      const file = input.files[0];
      state.table = null;
      state.positions = [];
      selected.hidden = !file;
      selected.querySelector('.filename').textContent = file?.name ?? '';
      mapping.hidden = true;
      for (const selector of ['thead', 'tbody', '.mapping-fields']) mapping.querySelector(selector).replaceChildren();
      error.hidden = true;
      progress.hidden = !file;
      onChange();
      if (!file) return;
      try {
        const table = await readTable(file, headings);
        if (current !== request) return;
        state.table = table;
        state.positions = detectColumns(table.columns, headings);
        if (!state.ready) columnControls(mapping, table, fields, state.positions, onChange);
      } catch (failure) {
        if (current !== request) return;
        error.textContent = failure.message;
        error.hidden = false;
      } finally {
        if (current === request) {
          progress.hidden = true;
          onChange();
        }
      }
    },
  };
  input.addEventListener('change', () => state.update());
  element.querySelector('.remove').addEventListener('click', () => {
    input.value = '';
    state.update();
    input.focus();
  });
  return state;
}
