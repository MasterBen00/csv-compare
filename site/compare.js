export function keyReader(headers, column, side) {
  const index = headers.indexOf(column);
  if (index === -1) throw new Error(`${side} file does not contain “${column.slice(0, 80)}”.`);

  return (row, number) => {
    const key = row[index];
    if (!key.trim()) throw new Error(`${side} file has a blank key in “${column.slice(0, 80)}” at data row ${number}.`);
    if (key.length > 2048) throw new Error(`${side} file has a match key over 2,048 characters at data row ${number}.`);
    return key;
  };
}

export function columnsToCompare(before, after, keyColumn) {
  const originalIndex = new Map(before.map((name, index) => [name, index]));
  const updatedIndex = new Map(after.map((name, index) => [name, index]));
  return [...new Set([...before, ...after])]
    .filter((column) => column !== keyColumn)
    .map((column) => [column, originalIndex.get(column), updatedIndex.get(column)]);
}

export function rowDifference(id, key, original, updated, columns) {
  const kind = original === null ? 'added' : updated === null ? 'removed' : 'changed';
  const cells = [];

  for (const [column, originalIndex, updatedIndex] of columns) {
    const before = originalIndex === undefined ? null : (original?.[originalIndex] ?? null);
    const after = updatedIndex === undefined ? null : (updated?.[updatedIndex] ?? null);
    if (before !== after) cells.push({ column, before, after });
  }

  return kind !== 'changed' || cells.length ? { id, kind, key, cells } : null;
}

export const diffHeader = '\uFEFFChange,Key,Column,Original,Updated,Original present,Updated present\r\n';

function encodeField(value) {
  // Prefix formula-like text so spreadsheet apps open exported values as data.
  if (/^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

export function* diffLines({ kind, key, cells }) {
  const fields = cells.length ? cells : [{ column: '', before: null, after: null }];
  for (const { column, before, after } of fields) {
    yield [
      kind, key, column, before ?? '', after ?? '',
      before === null ? 'no' : 'yes', after === null ? 'no' : 'yes',
    ].map(encodeField).join(',') + '\r\n';
  }
}
