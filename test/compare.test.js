import { deepEqual, equal, match, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { columnsToCompare, diffHeader, diffLines, keyReader, rowDifference } from '../site/compare.js';
import { parseCsv } from '../site/csv-stream.js';

test('reads a BOM, CRLF, quoted commas, escaped quotes, and multiline values', () => {
  const csv = '\uFEFFID,Note\r\n1,"Line 1, ""quoted""\r\nline 2"\r\n\r\n2,\r\n';
  deepEqual(parseCsv(csv), {
    headers: ['ID', 'Note'],
    rows: [['1', 'Line 1, "quoted"\r\nline 2'], ['2', '']],
  });
});

test('rejects malformed quotes, uneven rows, and ambiguous headers', () => {
  throws(() => parseCsv('ID,Note\n1,"unfinished'), /quoted field/i);
  throws(() => parseCsv('ID,Note\n1,un"quoted'), /quote/i);
  throws(() => parseCsv('ID,Note\n1'), /record 2.*1.*2/i);
  throws(() => parseCsv('ID, ID \n1,2'), /duplicate.*ID/i);
});

test('maps columns by name and compares changed and missing columns', () => {
  const before = parseCsv('ID,Name,Old\n1,Same,x\n2,Before,\n3,Removed,y');
  const after = parseCsv('Name,ID,New\nAfter,2,z\nSame,1,\nAdded,4,w');
  const columns = columnsToCompare(before.headers, after.headers, 'ID');
  deepEqual(rowDifference(1, '1', before.rows[0], after.rows[1], columns).cells, [
    { column: 'Old', before: 'x', after: null },
    { column: 'New', before: null, after: '' },
  ]);
  deepEqual(rowDifference(2, '2', before.rows[1], after.rows[0], columns).cells[0],
    { column: 'Name', before: 'Before', after: 'After' });
});

test('rejects blank keys with the side that needs fixing', () => {
  const key = keyReader(['ID', 'Name'], 'ID', 'Original');
  throws(() => key([' ', 'B'], 1), /original.*blank.*ID/i);
});

test('reads a composite key by column name without delimiter collisions', () => {
  const key = keyReader(['Line Number', 'Order ID', 'Status'], ['Order ID', 'Line Number'], 'Updated');
  deepEqual(key(['b,c', 'a', 'Open'], 1), ['a', 'b,c']);
  deepEqual(key(['c', 'a,b', 'Open'], 2), ['a,b', 'c']);
  throws(() => key(['', 'a', 'Open'], 3), /updated.*blank.*Line Number/i);
  deepEqual(columnsToCompare(['Order ID', 'Line Number', 'Status'], ['Status', 'Line Number', 'Order ID'],
    ['Order ID', 'Line Number']), [['Status', 2, 0]]);
});

test('distinguishes an empty value from a missing column and escapes formulas in exports', () => {
  const before = parseCsv('ID,Value\n=2+2,A');
  const after = parseCsv('ID,Value,Extra\n=2+2,"=a,b",');
  const columns = columnsToCompare(before.headers, after.headers, 'ID');
  const result = rowDifference(0, '=2+2', before.rows[0], after.rows[0], columns);
  const csv = diffHeader + [...diffLines(result)].join('');
  const exported = parseCsv(csv);
  equal(exported.rows[0][1], "'=2+2");
  equal(exported.rows[0][4], "'=a,b");
  deepEqual(exported.rows[1], ['changed', "'=2+2", 'Extra', '', '', 'no', 'yes']);
  match(csv, /^\uFEFF/);
});

test('reports no changes when values match and only row and column order differs', () => {
  const before = parseCsv('ID,Status\n1,Done\n2,Open');
  const after = parseCsv('Status,ID\nOpen,2\nDone,1');
  const columns = columnsToCompare(before.headers, after.headers, 'ID');
  equal(rowDifference(0, '1', before.rows[0], after.rows[1], columns), null);
});
