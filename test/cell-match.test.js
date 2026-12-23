import { deepEqual, equal, throws } from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';
import * as xlsx from 'xlsx';
import { cellMatcher, describeSettings, readTolerance } from '../site/cell-match.js';
import { readCsvRows } from '../site/csv-stream.js';
import { openComparison, pageOf, runComparison } from '../site/result-store.js';
import { readWorkbookRows } from '../site/workbook.js';

const all = { ignoreCase: true, ignoreSpace: true, tolerance: '0.2' };

test('compares exactly unless a setting is on', () => {
  for (const same of [cellMatcher(), cellMatcher({ ignoreCase: false, ignoreSpace: false, tolerance: '' })]) {
    equal(same('a', 'a'), true);
    equal(same('a', 'A'), false);
    equal(same('a', 'a '), false);
    equal(same('1', '1.0'), false);
  }
});

test('ignores case and spaces independently', () => {
  equal(cellMatcher({ ignoreCase: true })('Café', 'CAFÉ'), true);
  equal(cellMatcher({ ignoreCase: true })('a b', 'A  b'), false);
  equal(cellMatcher({ ignoreSpace: true })(' a\u00a0 b\n', 'a b'), true);
  equal(cellMatcher({ ignoreSpace: true })('ab', 'a b'), false);
  equal(cellMatcher({ ignoreSpace: true })('  ', ''), true);
});

test('keeps a missing column different from an empty cell', () => {
  equal(cellMatcher(all)(null, ''), false);
  equal(cellMatcher(all)('', null), false);
  equal(cellMatcher(all)(null, null), true);
});

test('compares decimals exactly at the tolerance boundary', () => {
  const same = cellMatcher({ tolerance: '0.2' });
  equal(same('0.1', '0.3'), true);
  equal(same('0.3', '0.1'), true);
  equal(same('0.1', '0.3000000000000000001'), false);
  equal(same('-0.1', '0.1'), true);
  equal(same('-0.1', '0.11'), false);
  equal(cellMatcher({ tolerance: '1' })('9007199254740993', '9007199254740995'), false);
  equal(cellMatcher({ tolerance: '0' })('1', '1.00'), true);
});

test('applies tolerance only when both cells are plain numbers', () => {
  const same = cellMatcher({ tolerance: '5' });
  for (const [before, after] of [
    ['007', '008'], ['007', '7'], ['00.5', '0.5'], ['$1', '$2'], ['1,000', '1,001'], ['1e1', '10'],
    ['+1', '1'], ['.5', '0.5'], ['1.', '1'], [' 1', '1'], ['', '0'], ['0x1', '1'], ['1', 'one'], ['١', '1'],
  ]) equal(same(before, after), false, `${before} and ${after}`);
  equal(cellMatcher({ tolerance: '5', ignoreSpace: true })(' 1 ', '2'), true);
});

test('validates and describes settings', () => {
  equal(readTolerance(' 0.5 '), '0.5');
  equal(readTolerance(' '), '');
  for (const value of ['-1', '1e3', '0,5', 'abc', '01']) throws(() => readTolerance(value), /plain number/);
  deepEqual(describeSettings({ ignoreCase: false, ignoreSpace: false, tolerance: '' }), []);
  equal(describeSettings(all).length, 3);
});

const before = [['ID', 'Name', 'Amount'], ['a', 'Ann  Lee', '0.1'], ['b', 'Bob', '1'], ['007', 'Cy', '2']];
const after = [['ID', 'Name', 'Amount'], ['a', 'ann lee', '0.3'], ['B', 'Bob', '1'], ['007', 'CY', '9']];

function csvRows(rows) {
  return readCsvRows(new Blob([rows.map((row) => row.join(',')).join('\n')]));
}

function excelRows(rows) {
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), 'Data');
  return readWorkbookRows(new Blob([xlsx.write(workbook, { type: 'array', bookType: 'xlsx' })]), 'Data', xlsx);
}

for (const [name, rows] of [['CSV', csvRows], ['Excel', excelRows]]) {
  test(`uses settings for ${name} values but not match keys, and reports original values`, async () => {
    const db = await openComparison(`test-settings-${name}`);
    const exact = await openComparison(`test-exact-${name}`);
    try {
      deepEqual(await runComparison(db, rows(before), rows(after), 'ID', undefined, all),
        { all: 3, added: 1, removed: 1, changed: 1 });
      deepEqual((await pageOf(db, 'changed', 0, 5))[0].cells, [{ column: 'Amount', before: '2', after: '9' }]);
      deepEqual(await runComparison(exact, rows(before), rows(after), 'ID'),
        { all: 4, added: 1, removed: 1, changed: 2 });
    } finally {
      db.close();
      exact.close();
    }
  });
}
