import { detectColumns, readTable, validColumns } from './files.js';
import { columnControls, createPicker } from './picker.js';
import { calendarDate, checkOrders, handoverHeadings, invoiceHeading, orderDemoFiles, orderStatuses } from './orders.js';

export function initOrderForm(report, runCheck, onChange) {
  const get = id => document.getElementById(id);
  const form = get('order-form');
  const results = get('order-results');
  const all = results.querySelector('[value="all"]');
  const useReport = get('use-report');
  const mapping = get('mapping-template').content.firstElementChild.cloneNode(true);
  get('report-order-mapping').append(mapping);
  const details = new Set();
  let reportTable;
  let reportName;
  let reportPayment;
  let reportPositions = [];
  let detailCount = 0;
  let revision = 0;
  let result;
  let usesCurrentReport = false;
  let ownResult = false;

  function invalidate() {
    revision++;
    result = undefined;
    usesCurrentReport = false;
    ownResult = false;
    results.hidden = true;
    get('order-rows').replaceChildren();
    get('order-summary').replaceChildren();
    get('order-error').hidden = true;
    onChange();
  }

  function syncReport() {
    const table = useReport.checked ? report.table : null;
    const name = useReport.checked ? report.input.files[0]?.name : undefined;
    const payment = useReport.checked ? report.positions[0] : undefined;
    const note = get('report-order-note');
    note.hidden = !useReport.checked || !!table;
    note.textContent = 'Выберите отчёт о выплатах выше или добавьте детальный реестр.';
    if (table === reportTable && name === reportName && payment === reportPayment) return;
    if (usesCurrentReport || useReport.checked) invalidate();
    if (table !== reportTable) {
      mapping.hidden = true;
      reportPositions = table ? detectColumns(table.columns, [invoiceHeading]) : [];
      if (table) columnControls(mapping, table, [invoiceHeading], reportPositions, invalidate);
      else for (const selector of ['thead', 'tbody', '.mapping-fields']) mapping.querySelector(selector).replaceChildren();
    }
    reportTable = table;
    reportName = name;
    reportPayment = payment;
  }

  const handover = createPicker({
    id: 'handover', title: 'Список вручённых заказов', headings: handoverHeadings, onChange: invalidate,
  });
  get('handover-picker').append(handover.element);

  function addDetail(focus = false) {
    const index = ++detailCount;
    const picker = createPicker({
      id: 'register-' + index, title: 'Детальный реестр ' + index,
      headings: [invoiceHeading], onChange: () => { if (details.has(picker)) invalidate(); },
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'secondary remove-register';
    remove.textContent = 'Убрать реестр ' + index;
    remove.addEventListener('click', () => {
      details.delete(picker);
      picker.element.remove();
      invalidate();
      get('add-register').focus();
    });
    picker.element.querySelector('.remove').hidden = true;
    picker.element.append(remove);
    details.add(picker);
    get('detail-pickers').append(picker.element);
    if (focus) picker.input.focus();
  }

  function drawRows() {
    if (!result) return;
    const body = get('order-rows');
    body.replaceChildren();
    const rows = all.checked ? result.records : result.records.filter(({ status }) =>
      status === 'missing' || status === 'manual');
    for (const { id, date, status, reason } of rows) {
      const row = body.insertRow();
      for (const value of [id || '—', date || '—', orderStatuses[status], reason]) row.insertCell().textContent = value;
      row.cells[2].className = 'status ' + status;
    }
    if (!rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 4;
      cell.textContent = 'Нет заказов, требующих внимания.';
    }
  }

  function showResult(next, reusesReport = false, own = false) {
    get('order-summary').replaceChildren();
    result = next;
    usesCurrentReport = reusesReport;
    ownResult = own;
    for (const [status, title] of Object.entries(orderStatuses)) {
      const card = document.createElement('div');
      const count = document.createElement('strong');
      count.textContent = result.counts[status];
      card.className = status;
      card.append(count, title);
      get('order-summary').append(card);
    }
    get('order-cutoff').textContent = 'Контрольная дата: ' + result.cutoff.split('-').reverse().join('.');
    all.checked = true;
    drawRows();
    results.hidden = false;
    get('order-result-title').focus();
    onChange();
  }

  function fail(message) {
    const error = get('order-error');
    error.textContent = message;
    error.hidden = false;
  }

  function source(picker) {
    return { name: picker.input.files[0].name, table: picker.table, positions: picker.positions };
  }

  get('add-register').addEventListener('click', () => addDetail(true));
  useReport.addEventListener('change', () => {
    invalidate();
    syncReport();
  });
  get('cutoff').addEventListener('input', invalidate);
  addDetail();
  results.querySelector('.filters').addEventListener('change', drawRows);
  get('reset-orders').addEventListener('click', () => {
    form.reset();
    details.clear();
    get('detail-pickers').replaceChildren();
    detailCount = 0;
    handover.update();
    syncReport();
    addDetail();
    handover.input.focus();
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (result && ownResult) return get('order-result-title').focus();
    get('order-error').hidden = true;
    try {
      const issues = [];
      const registers = [];
      const cutoff = calendarDate(get('cutoff').value);
      if (!handover.input.files.length) issues.push('Загрузите список вручённых заказов.');
      else if (!handover.ready) issues.push('Проверьте список вручений и укажите номер накладной и дату вручения.');
      if (!cutoff) issues.push('Укажите контрольную дату.');
      if (useReport.checked) {
        if (!reportTable || !validColumns(reportPositions, reportTable.columns.length, 1) ||
            reportPositions[0] === reportPayment ||
            reportPositions[0] === detectColumns(reportTable.columns, ['Номер платежа'])[0]) {
          issues.push('Укажите колонку с номерами накладных в отчёте о выплатах или добавьте детальный реестр и снимите отметку об использовании отчёта.');
        } else {
          registers.push({ name: reportName, table: reportTable, positions: reportPositions });
        }
      }
      const selected = [...details].filter(picker => picker.input.files.length);
      for (const picker of selected) {
        if (picker.ready) registers.push(source(picker));
        else issues.push(`Проверьте файл «${picker.input.files[0].name}» и укажите колонку с номерами накладных.`);
      }
      if (!registers.length && !useReport.checked && !selected.length) issues.push('Добавьте детальный реестр с номерами накладных.');
      if (issues.length) throw new Error(issues.join(' '));
      for (const { name, table, positions } of registers) {
        if (!table.data.some(({ cells }) => String(cells[positions[0]] ?? '').trim())) {
          throw new Error(`В выбранной колонке файла «${name}» нет номеров накладных. Укажите другую колонку или добавьте детальный реестр.`);
        }
      }
      const current = revision;
      const handed = source(handover);
      const reuse = useReport.checked;
      runCheck({
        current: () => revision === current,
        calculate: () => checkOrders(handed, registers, cutoff),
        show: next => showResult(next, reuse, true),
        fail,
      });
    } catch (error) {
      fail(error.message);
    }
  });

  const demo = get('order-demo');
  demo.addEventListener('click', async () => {
    invalidate();
    const current = revision;
    demo.disabled = true;
    try {
      const { files, cutoff } = orderDemoFiles();
      const sources = await Promise.all(files.map(async (file, index) => {
        const headings = index === 0 ? handoverHeadings : [invoiceHeading];
        const table = await readTable(file, headings);
        return { name: file.name, table, positions: detectColumns(table.columns, headings) };
      }));
      if (current === revision) showResult(checkOrders(sources[0], sources.slice(1), cutoff));
    } catch (error) {
      if (current === revision) fail(error.message);
    } finally {
      demo.disabled = false;
    }
  });
  return { syncReport, get result() { return result; } };
}
