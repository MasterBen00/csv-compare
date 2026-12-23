export function keyReader(headers, selection, side) {
  const columns = [selection].flat();
  if (!columns.length || new Set(columns).size !== columns.length) {
    throw new Error('Choose one or more different match columns.');
  }
  const indices = columns.map((column) => {
    const index = headers.indexOf(column);
    if (index === -1) throw new Error(`${side} file does not contain “${column.slice(0, 80)}”.`);
    return index;
  });
  return (row, number) => {
    const values = indices.map((index, part) => {
      const value = row[index];
      if (!value.trim()) throw new Error(`${side} file has a blank key in “${columns[part].slice(0, 80)}” at data row ${number}.`);
      if (value.length > 2048) throw new Error(`${side} file has a match key value over 2,048 characters at data row ${number}.`);
      return value;
    });
    return values.length === 1 ? values[0] : values;
  };
}

export function columnsToCompare(before, after, keyColumn) {
  const keys = new Set([keyColumn].flat());
  const originalIndex = new Map(before.map((name, index) => [name, index]));
  const updatedIndex = new Map(after.map((name, index) => [name, index]));
  return [...new Set([...before, ...after])]
    .filter((column) => !keys.has(column))
    .map((column) => [column, originalIndex.get(column), updatedIndex.get(column)]);
}

const exactMatch = (before, after) => before === after;

export function rowDifference(id, key, original, updated, columns, sameCell = exactMatch) {
  const kind = original === null ? 'added' : updated === null ? 'removed' : 'changed';
  const cells = [];

  for (const [column, originalIndex, updatedIndex] of columns) {
    const before = originalIndex === undefined ? null : (original?.[originalIndex] ?? null);
    const after = updatedIndex === undefined ? null : (updated?.[updatedIndex] ?? null);
    if (!sameCell(before, after)) cells.push({ column, before, after });
  }

  return kind !== 'changed' || cells.length ? { id, kind, key, cells } : null;
}

export const diffHeader = '\uFEFFChange,Key,Column,Original,Updated,Original present,Updated present\r\n';

export function diffHeaderFor(columns) {
  if (columns.length === 1) return diffHeader;
  return diffHeader.replace(',Key,', ',' + columns.map((column) => encodeField('Key: ' + column)).join(',') + ',');
}

function encodeField(value) {
  // Prefix formula-like text so spreadsheet apps open exported values as data.
  if (/^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

export function* diffLines({ kind, key, cells }) {
  const fields = cells.length ? cells : [{ column: '', before: null, after: null }];
  for (const { column, before, after } of fields) {
    yield [
      kind, ...[key].flat(), column, before ?? '', after ?? '',
      before === null ? 'no' : 'yes', after === null ? 'no' : 'yes',
    ].map(encodeField).join(',') + '\r\n';
  }
}
