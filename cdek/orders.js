import { selectColumns } from './files.js';

export const invoiceHeading = 'Номер накладной СДЭК';
export const handoverHeadings = [invoiceHeading, 'Дата вручения'];
export const orderStatuses = {
  found: 'Найден в реестре',
  missing: 'Не найден в загруженных реестрах',
  later: 'Вручён после контрольной даты',
  manual: 'Проверить вручную',
};

export function calendarDate(value) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!iso && !local) return null;
  const [year, month, day] = iso ? iso.slice(1) : [local[3], local[2], local[1]];
  const key = `${year}-${month}-${day}`;
  const date = new Date(key + 'T00:00:00Z');
  return year !== '0000' && Number.isFinite(date.getTime()) && date.toISOString().startsWith(key + 'T') ? key : null;
}

function collect(rows, id, source) {
  if (!id) return;
  if (!rows.has(id)) rows.set(id, []);
  rows.get(id).push(source);
}

const location = ({ name, line }) => `«${name}», строка ${line}`;

export function checkOrders(handover, registers, cutoff) {
  const orders = selectColumns(handover.table, handover.positions, 2);
  const handed = new Map();
  const registered = new Map();
  for (const { values: [id], line } of orders) collect(handed, id, { name: handover.name, line });
  for (const { name, table, positions } of registers) {
    const entries = selectColumns(table, positions, 1);
    if (!entries.some(({ values: [id] }) => id)) {
      throw new Error(`В выбранной колонке файла «${name}» нет номеров накладных. Укажите другую колонку или добавьте детальный реестр.`);
    }
    for (const { values: [id], line } of entries) collect(registered, id, { name, line });
  }
  const counts = Object.fromEntries(Object.keys(orderStatuses).map(status => [status, 0]));
  const records = orders.map(({ values: [id, date], line }) => {
    const matches = registered.get(id) ?? [];
    const duplicates = handed.get(id) ?? [];
    const key = calendarDate(date);
    const problems = [];
    if (!id) problems.push('Пустой номер накладной.');
    if (!key) problems.push('Некорректная дата вручения.');
    if (duplicates.length > 1) problems.push(`Повтор в списке вручений: ${duplicates.map(location).join('; ')}.`);
    if (matches.length > 1) problems.push(`Несколько строк в реестрах: ${matches.map(location).join('; ')}.`);
    let status;
    let reason;
    if (problems.length) {
      status = 'manual';
      reason = `${location({ name: handover.name, line })}. ${problems.join(' ')}`;
    } else if (matches.length) {
      status = 'found';
      reason = `Накладная найдена: ${location(matches[0])}.`;
    } else if (key > cutoff) {
      status = 'later';
      reason = 'Дата вручения позже контрольной даты.';
    } else {
      status = 'missing';
      reason = 'Проверьте другие реестры и срок перечисления по договору.';
    }
    counts[status]++;
    return { id, date, status, reason };
  });
  const priority = { manual: 0, missing: 1, later: 2, found: 3 };
  records.sort((a, b) => priority[a.status] - priority[b.status]);
  return { records, counts, cutoff };
}

export function orderDemoFiles() {
  const cutoff = '2026-11-20';
  const csv = (name, headings, rows) => new File([[headings.join(';'), ...rows].join('\n')], name);
  return {
    cutoff,
    files: [
      csv('demo-vruchenie.csv', handoverHeadings, [
        '0012;18.11.2026', '0013;20.11.2026', '0014;21.11.2026', '0015;2026-11-19', '0016;19.11.2026',
      ]),
      csv('demo-reestr-1.csv', [invoiceHeading], ['0012', '0016']),
      csv('demo-reestr-2.csv', [invoiceHeading], ['0015', '0016']),
    ],
  };
}
