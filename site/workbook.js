import { MAX_COLUMNS, normalizeHeaders } from './csv-stream.js';

const MIB = 1024 * 1024;
const MAX_ARCHIVE = 32 * MIB;
const MAX_EXPANDED = 128 * MIB;
const ZIP_END = 0x06054b50;
const ZIP_ENTRY = 0x02014b50;
const emptyWorksheet = 'This worksheet is empty. Choose a sheet with a header row.';

class EmptyWorksheetError extends Error {}

function checkArchive(bytes) {
  const zip = new DataView(bytes);
  let end = zip.byteLength - 22;
  const earliestEnd = Math.max(0, end - 65_535);
  for (; end >= earliestEnd; end--) {
    if (zip.getUint32(end, true) === ZIP_END && end + 22 + zip.getUint16(end + 20, true) === zip.byteLength) break;
  }
  if (end < earliestEnd) throw new Error('This file is not a standard .xlsx workbook. Save an unencrypted .xlsx copy.');

  const entries = zip.getUint16(end + 10, true);
  const start = zip.getUint32(end + 16, true);
  const length = zip.getUint32(end + 12, true);
  const limit = start + length;
  if (limit > end || entries === 0 || entries === 65_535) {
    throw new Error('This workbook has an unsupported .xlsx archive structure.');
  }

  let expanded = 0;
  let offset = start;
  for (let index = 0; index < entries; index++) {
    if (offset + 46 > limit || zip.getUint32(offset, true) !== ZIP_ENTRY) {
      throw new Error('This workbook has an invalid .xlsx archive.');
    }
    expanded += zip.getUint32(offset + 24, true);
    if (expanded > MAX_EXPANDED) {
      throw new Error('This workbook expands beyond 128 MiB. Save the worksheet as CSV for large comparisons.');
    }
    offset += 46 + zip.getUint16(offset + 28, true) + zip.getUint16(offset + 30, true) + zip.getUint16(offset + 32, true);
  }
  if (offset > limit) throw new Error('This workbook has an invalid .xlsx archive.');
}

async function workbookBytes(file) {
  if (file.size > MAX_ARCHIVE) throw new Error('Use an .xlsx file of 32 MiB or less, or save the sheet as CSV.');
  const bytes = await file.arrayBuffer();
  checkArchive(bytes);
  return bytes;
}

function* sheetRows(sheet, xlsx) {
  const data = sheet?.['!data'];
  if (!data || !sheet['!ref']) throw new EmptyWorksheetError(emptyWorksheet);
  const range = xlsx.utils.decode_range(sheet['!ref']);
  let headerEnd;

  for (let number = range.s.r; number <= range.e.r; number++) {
    const cells = data[number];
    if (!cells) continue;
    const values = [];
    let last = -1;
    for (let column = range.s.c; column < cells.length; column++) {
      const cell = cells[column];
      if (!cell || cell.t === 'z') continue;
      const text = cell.t === 'e' ? (cell.w ?? '#ERROR!') : xlsx.utils.format_cell(cell);
      if (text !== '') {
        if (column - range.s.c >= MAX_COLUMNS) throw new Error(`Use at most ${MAX_COLUMNS} columns.`);
        values[column - range.s.c] = text;
        last = column - range.s.c;
      }
    }
    if (last < 0) continue;

    if (headerEnd === undefined) {
      headerEnd = last;
      yield normalizeHeaders(Array.from({ length: last + 1 }, (_, index) => values[index] ?? ''));
    } else {
      if (last > headerEnd) throw new Error(`Worksheet row ${number + 1} has data beyond the named columns.`);
      yield Array.from({ length: headerEnd + 1 }, (_, index) => values[index] ?? '');
    }
  }
  if (headerEnd === undefined) throw new EmptyWorksheetError(emptyWorksheet);
}

const readOptions = {
  dense: true,
  cellText: true,
  cellHTML: false,
  cellFormula: false,
};

export async function inspectWorkbook(file, selected, xlsx) {
  const bytes = await workbookBytes(file);
  const sheets = xlsx.read(bytes, { bookSheets: true }).SheetNames;
  if (!sheets?.length) throw new Error('This workbook has no worksheets.');
  const sheet = selected ?? sheets[0];

  try {
    const peek = xlsx.read(bytes, { ...readOptions, sheets: sheet, sheetRows: 64 });
    let headers;
    try {
      headers = sheetRows(peek.Sheets[sheet], xlsx).next().value;
    } catch (error) {
      if (!(error instanceof EmptyWorksheetError)) throw error;
      const workbook = xlsx.read(bytes, { ...readOptions, sheets: sheet });
      headers = sheetRows(workbook.Sheets[sheet], xlsx).next().value;
    }
    return { sheets, sheet, headers, issue: '' };
  } catch (error) {
    return { sheets, sheet, headers: [], issue: error.message };
  }
}

export async function* readWorkbookRows(file, sheet, xlsx) {
  const bytes = await workbookBytes(file);
  const workbook = xlsx.read(bytes, { ...readOptions, sheets: sheet });
  yield* sheetRows(workbook.Sheets[sheet], xlsx);
}
