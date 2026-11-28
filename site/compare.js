const MAX_COLUMNS = 128;
const MAX_ROWS = 20_000;

export function parseCsv(text) {
  text = text.replace(/^\uFEFF/, '');
  if (text.includes('\0')) throw new Error('Save this file as a UTF-8 CSV and try again.');

  let headers;
  const rows = [];
  let fields = [];
  let field = '';
  let record = 1;
  let hasContent = false;
  let quoted = false;
  let quoteClosed = false;

  function finishField() {
    fields.push(field);
    if (fields.length > MAX_COLUMNS) throw new Error('Use a CSV with at most 128 columns.');
    field = '';
    quoteClosed = false;
  }

  function finishRecord() {
    if (hasContent) {
      finishField();
      if (!headers) {
        headers = fields.map((name) => name.trim());
        const names = new Set();
        for (const name of headers) {
          if (!name) throw new Error('Every column must have a name in the header row.');
          if (names.has(name)) throw new Error(`Duplicate column name “${name}”.`);
          names.add(name);
        }
      } else {
        if (fields.length !== headers.length) {
          throw new Error(`Record ${record} has ${fields.length} columns. The header has ${headers.length}.`);
        }
        if (rows.length === MAX_ROWS) throw new Error('Use a CSV with at most 20,000 data rows.');
        rows.push(fields);
      }
    }
    fields = [];
    hasContent = false;
    record++;
  }

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char !== '"') {
        field += char;
      } else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        quoteClosed = true;
      }
    } else if (char === '\r' || char === '\n') {
      finishRecord();
      if (char === '\r' && text[i + 1] === '\n') i++;
    } else if (char === ',') {
      hasContent = true;
      finishField();
    } else {
      hasContent = true;
      if (quoteClosed || (char === '"' && field)) {
        throw new Error(`Unexpected quote or text after a quote in record ${record}.`);
      }
      if (char === '"') quoted = true;
      else field += char;
    }
  }

  if (quoted) throw new Error(`The quoted field in record ${record} is unfinished.`);
  finishRecord();
  if (!headers) throw new Error('The CSV is empty. Add a header row and try again.');
  return { headers, rows };
}

function indexRows(table, keyColumn, label) {
  const index = table.headers.indexOf(keyColumn);
  if (index === -1) throw new Error(`The ${label.toLowerCase()} CSV does not contain “${keyColumn}”.`);

  const rows = new Map();
  for (let i = 0; i < table.rows.length; i++) {
    const row = table.rows[i];
    const key = row[index];
    if (!key.trim()) throw new Error(`${label} CSV has a blank key in “${keyColumn}” at data row ${i + 1}.`);
    if (rows.has(key)) throw new Error(`${label} CSV has duplicate key “${key}” in “${keyColumn}”.`);
    rows.set(key, row);
  }
  return rows;
}

export function compareTables(original, updated, keyColumn) {
  const before = indexRows(original, keyColumn, 'Original');
  const after = indexRows(updated, keyColumn, 'Updated');
  const fields = [...new Set([...original.headers, ...updated.headers])]
    .filter((column) => column !== keyColumn)
    .map((column) => ({
      column,
      beforeIndex: original.headers.indexOf(column),
      afterIndex: updated.headers.indexOf(column),
    }));

  const results = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const originalRow = before.get(key);
    const updatedRow = after.get(key);
    const kind = !originalRow ? 'added' : !updatedRow ? 'removed' : 'changed';
    const cells = [];

    for (const { column, beforeIndex, afterIndex } of fields) {
      const oldValue = originalRow?.[beforeIndex] ?? null;
      const newValue = updatedRow?.[afterIndex] ?? null;
      if (oldValue !== newValue) cells.push({ column, before: oldValue, after: newValue });
    }

    if (kind !== 'changed' || cells.length) results.push({ kind, key, cells });
  }
  return results;
}

function encodeField(value) {
  // Prefix formula-like text so spreadsheet apps open exported values as data.
  if (/^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"', '""') + '"';
}

export function diffCsv(results) {
  const lines = ['Change,Key,Column,Original,Updated,Original present,Updated present'];
  for (const { kind, key, cells } of results) {
    const fields = cells.length ? cells : [{ column: '', before: null, after: null }];
    for (const { column, before, after } of fields) {
      lines.push([
        kind, key, column, before ?? '', after ?? '',
        before === null ? 'no' : 'yes', after === null ? 'no' : 'yes',
      ].map(encodeField).join(','));
    }
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}
