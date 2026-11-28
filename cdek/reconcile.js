export const statuses = {
  match: 'Совпало',
  different: 'Суммы различаются',
  missing: 'Не найдено в выписке',
  manual: 'Проверить вручную',
};

function groupByPayment(records) {
  const groups = new Map();
  for (const row of records) {
    if (!groups.has(row.id)) groups.set(row.id, []);
    groups.get(row.id).push(row);
  }
  return groups;
}

export function reconcile(report, bank) {
  const outgoing = groupByPayment(report);
  const incoming = groupByPayment(bank);
  const bankUnnumbered = incoming.get('')?.length ?? 0;
  const records = report.map(expected => {
    const candidates = expected.id ? incoming.get(expected.id) ?? [] : [];
    const duplicates = expected.id ? outgoing.get(expected.id) : [];
    const actual = duplicates.length === 1 && candidates.length === 1 ? candidates[0] : null;
    const reasons = [];
    if (!expected.id) reasons.push(`Нет номера платежа в отчёте, строка ${expected.line}.`);
    if (duplicates.length > 1) reasons.push(`Повтор номера в отчёте, строки ${duplicates.map(row => row.line).join(', ')}.`);
    if (candidates.length > 1) reasons.push(`Повтор номера в выписке, строки ${candidates.map(row => row.line).join(', ')}.`);
    if (expected.amount === null) reasons.push(`Некорректная сумма в отчёте, строка ${expected.line}.`);
    const invalidBank = candidates.filter(row => row.amount === null);
    if (invalidBank.length) reasons.push(`Некорректная сумма в выписке, строки ${invalidBank.map(row => row.line).join(', ')}.`);
    const base = { expected, actual, delta: null };
    if (reasons.length) return { ...base, status: 'manual', reason: reasons.join(' ') };
    if (!actual) return { ...base, status: 'missing', reason: 'Проверьте период выгрузки и сам перевод.' };
    const delta = actual.amount - expected.amount;
    return delta === 0n
      ? { ...base, delta, status: 'match', reason: 'Номер платежа и сумма совпали.' }
      : { ...base, delta, status: 'different', reason: 'По этому номеру в выписке указана другая сумма.' };
  });
  const counts = Object.fromEntries(Object.keys(statuses).map(status => [status, 0]));
  for (const row of records) counts[row.status]++;
  records.sort((a, b) => Number(a.status === 'match') - Number(b.status === 'match'));
  return { records, counts, bankUnnumbered };
}
