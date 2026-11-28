export const MAX_COLUMNS = 1024;
const MAX_RECORD_LENGTH = 4 * 1024 * 1024;
const CHUNK_BYTES = 1024 * 1024;

export function normalizeHeaders(fields) {
  const names = new Set();
  return fields.map((field) => {
    const name = field.trim();
    if (!name) throw new Error('Every column must have a name in the header row.');
    if (names.has(name)) throw new Error(`Duplicate column name “${name.slice(0, 80)}”.`);
    names.add(name);
    return name;
  });
}

class CsvReader {
  fields = [];
  field = '';
  width = 0;
  record = 1;
  length = 0;
  quoted = false;
  closedQuote = false;
  skipLf = false;
  started = false;

  finishField() {
    this.fields.push(this.field);
    if (this.fields.length > MAX_COLUMNS) throw new Error(`Use at most ${MAX_COLUMNS} columns.`);
    this.field = '';
    this.closedQuote = false;
  }

  finishRecord() {
    let row;
    if (this.length) {
      this.finishField();
      if (!this.width) {
        row = normalizeHeaders(this.fields);
        this.width = row.length;
      } else {
        row = this.fields;
        if (row.length !== this.width) {
          throw new Error(`Record ${this.record} has ${row.length} columns. The header has ${this.width}.`);
        }
      }
    }
    this.fields = [];
    this.length = 0;
    this.record++;
    return row;
  }

  *write(text) {
    if (!this.started && text) {
      this.started = true;
      text = text.replace(/^\uFEFF/, '');
    }

    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (this.skipLf) {
        this.skipLf = false;
        if (char === '\n') continue;
      }
      if (char === '\0') throw new Error('Save this file as a UTF-8 CSV and try again.');
      if (!this.quoted && (char === '\n' || char === '\r')) {
        this.skipLf = char === '\r';
        const row = this.finishRecord();
        if (row) yield row;
        continue;
      }

      if (++this.length > MAX_RECORD_LENGTH) throw new Error(`CSV record ${this.record} exceeds 4,194,304 characters.`);
      if (this.quoted) {
        if (char === '"') {
          this.quoted = false;
          this.closedQuote = true;
        } else this.field += char;
      } else if (char === ',') {
        this.finishField();
      } else if (char === '"' && (this.closedQuote || !this.field)) {
        if (this.closedQuote) this.field += '"';
        this.quoted = true;
        this.closedQuote = false;
      } else {
        if (this.closedQuote || char === '"') {
          throw new Error(`Unexpected quote or text after a quote in record ${this.record}.`);
        }
        this.field += char;
      }
    }
  }

  *finish() {
    if (this.quoted) throw new Error(`The quoted field in record ${this.record} is unfinished.`);
    const final = this.finishRecord();
    if (final) yield final;
    if (!this.width) throw new Error('The CSV is empty. Add a header row and try again.');
  }
}

export function parseCsv(text) {
  const reader = new CsvReader();
  const [headers, ...rows] = [...reader.write(text), ...reader.finish()];
  return { headers, rows };
}

export async function* readCsvRows(file, onBytes, chunkBytes = CHUNK_BYTES) {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const reader = new CsvReader();

  function decode(buffer, stream) {
    try {
      return decoder.decode(buffer, { stream });
    } catch {
      throw new Error('Save this file as a UTF-8 CSV and try again.');
    }
  }

  for (let offset = 0; offset < file.size; offset += chunkBytes) {
    const end = Math.min(offset + chunkBytes, file.size);
    const buffer = await file.slice(offset, end).arrayBuffer();
    yield* reader.write(decode(buffer, true));
    onBytes?.(end, file.size);
  }

  yield* reader.write(decode(undefined, false));
  yield* reader.finish();
}
