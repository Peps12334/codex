import { statuses } from './reconcile.js';
import { orderStatuses } from './orders.js';

const paymentHeaders = ['Статус', 'Номер платёжного поручения', 'Дата выплаты по реестру',
  'Дата поступления по банку', 'Сумма по реестру', 'Сумма в банке', 'Разница', 'Пояснение'];
const paymentWidths = [28, 32, 26, 30, 21, 21, 18, 65];
const rubles = amount => amount == null ? null : Number(amount) / 100;

function sheet(workbook, name, headers, widths, records) {
  const page = workbook.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] });
  page.columns = headers.map((header, index) => ({ header, width: widths[index] }));
  page.addRows(records);
  page.autoFilter = { from: { row: 1, column: 1 }, to: { row: Math.max(page.rowCount, 1), column: headers.length } };
  page.getRow(1).font = { bold: true };
  page.getRow(1).height = 24;
  return page;
}

function paymentRow({ expected, actual, status, delta, reason }) {
  return [statuses[status], expected.id, expected.date, actual?.date ?? '', rubles(expected.amount),
    rubles(actual?.amount), rubles(delta), reason];
}

function addPayments(workbook, payouts) {
  const differences = payouts.records.filter(row => row.status !== 'match').map(paymentRow);
  const pages = [
    sheet(workbook, 'Расхождения', paymentHeaders, paymentWidths, differences.length ? differences : [['Расхождений не найдено']]),
    sheet(workbook, 'Все выплаты', paymentHeaders, paymentWidths, payouts.records.map(paymentRow)),
  ];
  for (const page of pages) {
    page.getColumn(2).numFmt = '@';
    for (const index of [5, 6, 7]) page.getColumn(index).numFmt = '0.00';
  }
}

export async function buildReport(payouts, orders) {
  const { default: ExcelJS } = await import('exceljs/dist/exceljs.min.js');
  const workbook = new ExcelJS.Workbook();
  if (payouts) addPayments(workbook, payouts);
  if (orders) {
    const page = sheet(workbook, 'Проверка заказов', ['Номер накладной СДЭК', 'Дата вручения', 'Статус', 'Пояснение'],
      [28, 20, 44, 75], orders.records.map(({ id, date, status, reason }) => [id, date, orderStatuses[status], reason]));
    page.getColumn(1).numFmt = '@';
  }
  return workbook.xlsx.writeBuffer();
}

export function reportFilename(now = new Date(), prefix = 'sverka-sdek') {
  const parts = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(value => String(value).padStart(2, '0'));
  return `${prefix}-${parts.join('-')}.xlsx`;
}
