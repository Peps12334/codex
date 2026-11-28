import Papa from 'papaparse';

export const templates = {
  report: ['Номер платежа', 'Дата выплаты', 'Сумма к перечислению'],
  bank: ['Номер платежа', 'Дата поступления', 'Сумма поступления'],
};

const clean = value => String(value ?? '').trim();
const day = new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC' });

export function kopecks(value) {
  const raw = clean(value);
  if (!/^[+-]?(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)(?:[,.]\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.replace(/[ \u00a0\u202f]/g, '').split(/[,.]/);
  const amount = BigInt(whole) * 100n + (raw.startsWith('-') ? -1n : 1n) * BigInt(fraction.padEnd(2, '0'));
  return amount;
}

async function readRows(file) {
  if (/\.csv$/i.test(file.name)) {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    const parsed = Papa.parse(raw, { delimitersToGuess: [';', ','] });
    if (parsed.errors.some(error => error.type !== 'Delimiter')) throw new Error('Проверьте кавычки и разделители в CSV.');
    return parsed.data.map((cells, index) => ({ cells, line: index + 1 }));
  }
  if (/\.xlsx$/i.test(file.name)) {
    const { default: ExcelJS } = await import('exceljs/dist/exceljs.min.js');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await file.arrayBuffer());
    const rows = [];
    workbook.worksheets[0]?.eachRow((row, line) => {
      const cells = [];
      row.eachCell((cell, column) => {
        const value = cell.result ?? cell.value;
        if (value instanceof Date) cells[column - 1] = day.format(value);
        else if (typeof value === 'number' && /^0+$/.test(cell.numFmt ?? '') && value >= 0 && Number.isInteger(value)) {
          cells[column - 1] = String(value).padStart(cell.numFmt.length, '0');
        } else cells[column - 1] = typeof value === 'object' ? cell.text : value;
      });
      rows.push({ cells, line });
    });
    return rows;
  }
  throw new Error('Выберите файл в формате XLSX или CSV.');
}

export async function readTable(file, required = templates.report) {
  try {
    let rows;
    try {
      rows = await readRows(file);
    } catch (error) {
      if (error.message.startsWith('Проверьте') || error.message.startsWith('Выберите')) throw error;
      throw new Error('Файл не читается. Сохраните его заново как XLSX или CSV в UTF-8.');
    }
    const [header, ...data] = rows.filter(row => row.cells.some(cell => clean(cell)));
    if (!header) throw new Error('Файл пуст. Выберите выгрузку с заголовками и данными.');
    if (!data.length) throw new Error('Добавьте хотя бы одну строку данных под заголовками.');
    const width = data.reduce((max, row) => Math.max(max, row.cells.length), header.cells.length);
    if (width < required.length) throw new Error(`Добавьте отдельные колонки: ${required.join(', ')}.`);
    return { columns: Array.from({ length: width }, (_, index) => clean(header.cells[index])), data };
  } catch (error) {
    throw new Error(`«${file.name}». ${error.message}`, { cause: error });
  }
}

export function detectColumns(columns, headings) {
  return headings.map(name => {
    const index = columns.indexOf(name);
    return index === columns.lastIndexOf(name) ? index : -1;
  });
}

export function validColumns(positions, width, count = 3) {
  return positions.length === count && new Set(positions).size === count &&
    positions.every(index => Number.isInteger(index) && index >= 0 && index < width);
}

export function selectColumns({ columns, data }, positions, count) {
  if (!validColumns(positions, columns.length, count)) throw new Error('Укажите отдельную колонку для каждого поля.');
  return data.map(({ cells, line }) => ({ values: positions.map(index => clean(cells[index])), line }));
}

export function normalizeRows(table, positions) {
  return selectColumns(table, positions, 3).map(({ values: [id, date, amount], line }) =>
    ({ id, date, amount: kopecks(amount), line }));
}
