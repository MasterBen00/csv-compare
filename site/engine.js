import { diffHeaderFor, diffLines } from './compare.js';
import { readCsvRows } from './csv-stream.js';
import { inspectWorkbook, readWorkbookRows } from './workbook.js';
import { openComparison, pageOf, runComparison, storedBatches } from './result-store.js';

const exportDirectory = 'csv-compare-exports';
const maxMemoryExport = 64 * 1024 * 1024;
const exportChunk = 512 * 1024;

let db;
let jobId;
let keyColumns;
let exported;

async function* inputRows({ file, format, sheet }) {
  if (format === 'xlsx') {
    const xlsx = await import('./vendor/xlsx.mjs');
    yield* readWorkbookRows(file, sheet, xlsx);
  } else {
    yield* readCsvRows(file);
  }
}

async function inspect({ file, format, sheet }) {
  if (format === 'xlsx') {
    return inspectWorkbook(file, sheet, await import('./vendor/xlsx.mjs'));
  }
  const rows = readCsvRows(file);
  try {
    const { value: headers } = await rows.next();
    return { sheets: [], headers, issue: '' };
  } finally {
    await rows.return();
  }
}

async function diskWriter(name) {
  try {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle(exportDirectory, { create: true });
    const handle = await folder.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    return { folder, handle, writer };
  } catch {
    return null;
  }
}

async function exportCsv(progress) {
  if (exported) return exported;
  const name = jobId + '.csv';
  const disk = await diskWriter(name);
  const parts = [];
  let size = 0;
  let rows = 0;
  let chunk = diffHeaderFor(keyColumns);

  async function flush() {
    if (disk) {
      await disk.writer.write(chunk);
    } else {
      const part = new Blob([chunk]);
      size += part.size;
      if (size > maxMemoryExport) {
        throw new Error('This export exceeds 64 MiB. Open CSV Compare in a browser that supports on-device file storage.');
      }
      parts.push(part);
    }
    chunk = '';
  }

  try {
    for await (const batch of storedBatches(db, 'results')) {
      for (const { value } of batch) {
        for (const line of diffLines(value)) {
          chunk += line;
          if (chunk.length >= exportChunk) await flush();
        }
        rows++;
      }
      progress({ phase: 'export', rows });
    }
    if (chunk) await flush();

    if (disk) {
      await disk.writer.close();
      exported = await disk.handle.getFile();
    } else {
      exported = new Blob(parts, { type: 'text/csv;charset=utf-8' });
    }
    return exported;
  } catch (error) {
    if (disk) {
      await disk.writer.abort().catch(() => {});
      await disk.folder.removeEntry(name).catch(() => {});
    }
    throw error;
  }
}

function errorText(error) {
  if (error?.name === 'QuotaExceededError') {
    return 'Your browser ran out of local storage. Free some space or split the input into smaller files.';
  }
  if (error?.name === 'SecurityError' || error?.name === 'NotAllowedError') {
    return 'Local storage is unavailable. Try a normal browser window with site data enabled.';
  }
  return error?.message || 'The operation could not be completed.';
}

self.addEventListener('message', async ({ data }) => {
  const { id, type } = data;
  let updatedAt = -Infinity;
  const progress = (details) => {
    const time = performance.now();
    if (details.rows !== 0 && time - updatedAt < 180) return;
    updatedAt = time;
    self.postMessage({ type: 'progress', id, ...details });
  };

  try {
    let value;
    if (type === 'inspect') {
      value = await inspect(data.input);
    } else if (type === 'compare') {
      jobId = data.jobId;
      keyColumns = data.columns;
      db = await openComparison(jobId);
      value = await runComparison(db, inputRows(data.original), inputRows(data.updated), keyColumns, progress, data.settings);
    } else if (type === 'page') {
      value = await pageOf(db, data.filter, data.offset, data.count);
    } else if (type === 'export') {
      value = await exportCsv(progress);
    }
    self.postMessage({ type: 'done', id, value });
  } catch (error) {
    self.postMessage({ type: 'error', id, message: errorText(error) });
  }
});
