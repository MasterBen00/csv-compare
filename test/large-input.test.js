import { deepEqual, equal, rejects } from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';
import * as xlsx from 'xlsx';
import { readCsvRows } from '../site/csv-stream.js';
import { openComparison, pageOf, runComparison } from '../site/result-store.js';
import { inspectWorkbook, readWorkbookRows } from '../site/workbook.js';

async function collect(rows) {
  const output = [];
  for await (const row of rows) output.push(row);
  return output;
}

test('streams UTF-8, CRLF, quotes, and multiline fields across byte chunks', async () => {
  const file = new Blob(['\uFEFFID,Note\r\n001,"café ""quoted""\r\n東京"\r\n002,🍋']);
  for (const size of [1, 2, 13]) {
    deepEqual(await collect(readCsvRows(file, undefined, size)), [
      ['ID', 'Note'], ['001', 'café "quoted"\r\n東京'], ['002', '🍋'],
    ]);
  }
});

test('reports a malformed row found after a valid header and multiple chunks', async () => {
  const file = new Blob(['ID,Note\n1,valid\n2']);
  await rejects(collect(readCsvRows(file, undefined, 3)), /Record 3.*1.*2/);
});

test('reads the chosen workbook sheet and preserves formatted identifiers', async () => {
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['Index'], ['Read me']]), 'Cover');
  const detail = xlsx.utils.aoa_to_sheet([
    ['Order ID', 'Status'], [7, 'Ready'], [], [11, 'Paid'],
  ]);
  detail.A2.z = '0000';
  detail.A4.z = '0000';
  xlsx.utils.book_append_sheet(workbook, detail, 'Orders');
  const file = new Blob([xlsx.write(workbook, { type: 'array', bookType: 'xlsx', compression: true })]);
  deepEqual(await inspectWorkbook(file, 'Orders', xlsx), {
    sheets: ['Cover', 'Orders'], sheet: 'Orders', headers: ['Order ID', 'Status'], issue: '',
  });
  deepEqual(await collect(readWorkbookRows(file, 'Orders', xlsx)), [
    ['Order ID', 'Status'], ['0007', 'Ready'], ['0011', 'Paid'],
  ]);
});

test('finds the first populated Excel header after leading empty rows', async () => {
  const workbook = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([]);
  xlsx.utils.sheet_add_aoa(sheet, [['ID', 'Name'], ['001', 'First row']], { origin: 'A90' });
  xlsx.utils.book_append_sheet(workbook, sheet, 'Delayed header');
  const file = new Blob([xlsx.write(workbook, { type: 'array', bookType: 'xlsx', compression: true })]);
  const result = await inspectWorkbook(file, 'Delayed header', xlsx);
  deepEqual(result.headers, ['ID', 'Name']);
});

test('stores large result sets in pages while preserving exact counts and order', async () => {
  const db = await openComparison('test-paginated');
  try {
    const original = ['ID,Name'];
    const updated = ['Name,ID'];
    for (let index = 0; index < 21050; index++) {
      original.push(`${index},old`);
      if (index !== 1000) updated.push(`new,${index}`);
    }
    updated.push('extra,21050');
    const counts = await runComparison(db,
      readCsvRows(new Blob([original.join('\n')])),
      readCsvRows(new Blob([updated.join('\n')])), 'ID');
    deepEqual(counts, { all: 21051, added: 1, removed: 1, changed: 21049 });
    const records = await pageOf(db, 'changed', 1000, 2);
    deepEqual(records.map(({ key }) => key), ['1001', '1002']);
    equal((await pageOf(db, 'removed', 0, 25))[0].key, '1000');
  } finally {
    db.close();
  }
});

test('detects duplicate match keys across storage batches instead of overwriting rows', async () => {
  const db = await openComparison('test-duplicate');
  try {
    const before = new Blob(['ID,Value\n1,before']);
    const middle = Array.from({ length: 2000 }, (_, index) => `\n${index + 2},after`).join('');
    const after = new Blob(['ID,Value\n1,after', middle, '\n1,duplicate']);
    await rejects(runComparison(db, readCsvRows(before), readCsvRows(after), 'ID'),
      /updated csv or excel.*duplicate.*1|updated file.*duplicate.*1/i);
  } finally {
    db.close();
  }
});
