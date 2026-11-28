import { deepEqual, equal, match, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { compareTables, diffCsv, parseCsv } from '../site/compare.js';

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

test('matches rows by key despite reordering, and compares changed and missing columns', () => {
  const before = parseCsv('ID,Name,Old\n1,Same,x\n2,Before,\n3,Removed,y');
  const after = parseCsv('Name,ID,New\nAfter,2,z\nSame,1,\nAdded,4,w');
  const results = compareTables(before, after, 'ID');
  deepEqual(results.map(({ key, kind }) => [key, kind]), [
    ['1', 'changed'], ['2', 'changed'], ['3', 'removed'], ['4', 'added'],
  ]);
  deepEqual(results[0].cells, [
    { column: 'Old', before: 'x', after: null },
    { column: 'New', before: null, after: '' },
  ]);
  deepEqual(results[1].cells[0], { column: 'Name', before: 'Before', after: 'After' });
});

test('rejects blank keys and duplicate keys with the side that needs fixing', () => {
  const valid = parseCsv('ID,Name\n1,A');
  throws(() => compareTables(parseCsv('ID,Name\n ,B'), valid, 'ID'), /original.*blank.*ID/i);
  throws(() => compareTables(valid, parseCsv('ID,Name\n1,A\n1,B'), 'ID'), /updated.*duplicate.*1/i);
});

test('distinguishes an empty value from a missing column and escapes formulas in exports', () => {
  const before = parseCsv('ID,Value\n=2+2,A');
  const after = parseCsv('ID,Value,Extra\n=2+2,"=a,b",');
  const result = compareTables(before, after, 'ID');
  const exported = parseCsv(diffCsv(result));
  equal(exported.rows[0][1], "'=2+2");
  equal(exported.rows[0][4], "'=a,b");
  deepEqual(exported.rows[1], ['changed', "'=2+2", 'Extra', '', '', 'no', 'yes']);
  match(diffCsv(result), /^\uFEFF/);
});

test('reports no changes when values match and only row and column order differs', () => {
  const before = parseCsv('ID,Status\n1,Done\n2,Open');
  const after = parseCsv('Status,ID\nOpen,2\nDone,1');
  deepEqual(compareTables(before, after, 'ID'), []);
});
