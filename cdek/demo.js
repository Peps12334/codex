import { templates } from './files.js';

export const demoNames = { report: 'demo-cdek.csv', bank: 'demo-bank.csv' };
const data = {
  report: ['1001;01.11.2026;5 000,00', '1002;02.11.2026;8000.00', '1003;03.11.2026;2400', '1004;04.11.2026;3000', ';05.11.2026;900'],
  bank: ['1001;02.11.2026;5000', '1002;03.11.2026;7650', '1004;05.11.2026;1800', '1004;06.11.2026;1200'],
};

export function demoFile(kind) {
  return new File(['\uFEFF', [templates[kind].join(';'), ...data[kind]].join('\r\n')], demoNames[kind], {
    type: 'text/csv;charset=utf-8',
  });
}
