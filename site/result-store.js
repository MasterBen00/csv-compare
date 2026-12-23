import { cellMatcher } from './cell-match.js';
import { columnsToCompare, keyReader, rowDifference } from './compare.js';

const BATCH_ROWS = 768;
const BATCH_SIZE = 2 * 1024 * 1024;
export const STORAGE_PREFIX = 'csv-compare-';

export function openComparison(name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('original');
      db.createObjectStore('seen');
      db.createObjectStore('results', { keyPath: 'id' }).createIndex('kind', 'kind');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  });
}

function writeBatch(db, stores, write) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, 'readwrite', { durability: 'relaxed' });
    let failure;
    const fail = (error) => { failure ??= error; };
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Local storage was interrupted.'));

    try {
      write(transaction, fail);
    } catch (error) {
      fail(error);
      transaction.abort();
    }
  });
}

function checkDuplicate(request, key, side, fail) {
  request.addEventListener('error', () => {
    if (request.error.name === 'ConstraintError') {
      const label = Array.isArray(key) ? JSON.stringify(key) : key;
      fail(new Error(`${side} file has duplicate key “${label.slice(0, 80)}”. Pick columns whose combined values are unique.`));
    }
  });
}

function rowSize(row) {
  return row.reduce((size, value) => size + 12 + value.length * 2, 0);
}

async function takeRows(rows, consume) {
  let batch = [];
  let size = 0;
  let number = 0;
  for await (const row of rows) {
    const bytes = rowSize(row);
    batch.push({ row, position: ++number, size: bytes });
    size += bytes;
    if (batch.length >= BATCH_ROWS || size >= BATCH_SIZE) {
      await consume(batch, number);
      batch = [];
      size = 0;
    }
  }
  if (batch.length) await consume(batch, number);
  return number;
}

function readCursor(db, storeName, source, query, offset, visit) {
  return new Promise((resolve, reject) => {
    const store = db.transaction(storeName).objectStore(storeName);
    const request = (source ? store.index(source) : store).openCursor(query);
    let skip = offset;
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) resolve();
      else if (skip) {
        cursor.advance(skip);
        skip = 0;
      } else {
        try {
          if (visit(cursor.value, cursor.key)) cursor.continue();
          else resolve();
        } catch (error) {
          reject(error);
        }
      }
    };
  });
}

export async function* storedBatches(db, name) {
  let after;
  for (;;) {
    const batch = [];
    let size = 0;
    const query = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
    await readCursor(db, name, null, query, 0, (value, key) => {
      batch.push({ value, key });
      after = key;
      size += value.size;
      return batch.length < BATCH_ROWS && size < BATCH_SIZE;
    });
    if (!batch.length) break;
    yield batch;
  }
}

export async function runComparison(db, original, updated, keyColumn, progress = () => {}, settings) {
  const sameCell = cellMatcher(settings);
  const beforeHead = (await original.next()).value;
  const beforeKey = keyReader(beforeHead, keyColumn, 'Original');
  progress({ phase: 'original', rows: 0 });
  const originalCount = await takeRows(original, async (batch, rows) => {
    await writeBatch(db, ['original'], (transaction, fail) => {
      const store = transaction.objectStore('original');
      for (const record of batch) {
        const key = beforeKey(record.row, record.position);
        checkDuplicate(store.add(record, key), key, 'Original', fail);
      }
    });
    progress({ phase: 'original', rows });
  });

  progress({ phase: 'updated', rows: 0 });
  const afterHead = (await updated.next()).value;
  const afterKey = keyReader(afterHead, keyColumn, 'Updated');
  const columns = columnsToCompare(beforeHead, afterHead, keyColumn);
  const counts = { all: 0, added: 0, removed: 0, changed: 0 };
  function recordResult(store, result, size) {
    if (!result) return;
    store.add({ ...result, size });
    counts.all++;
    counts[result.kind]++;
  }

  await takeRows(updated, async (batch, rows) => {
    await writeBatch(db, ['original', 'seen', 'results'], (transaction, fail) => {
      const originals = transaction.objectStore('original');
      const seen = transaction.objectStore('seen');
      const results = transaction.objectStore('results');
      for (const { row, position, size } of batch) {
        const key = afterKey(row, position);
        checkDuplicate(seen.add(true, key), key, 'Updated', fail);
        const lookup = originals.get(key);
        lookup.onsuccess = () => {
          try {
            const before = lookup.result;
            const id = before?.position ?? originalCount + position;
            recordResult(results, rowDifference(id, key, before?.row ?? null, row, columns, sameCell), size + (before?.size ?? 0));
            if (before) originals.delete(key);
          } catch (error) {
            fail(error);
            transaction.abort();
          }
        };
      }
    });
    progress({ phase: 'updated', rows });
  });

  progress({ phase: 'removed', rows: 0 });
  for await (const batch of storedBatches(db, 'original')) {
    await writeBatch(db, ['results'], (transaction) => {
      const results = transaction.objectStore('results');
      for (const { key, value } of batch) {
        recordResult(results, rowDifference(value.position, key, value.row, null, columns, sameCell), value.size);
      }
    });
    progress({ phase: 'removed', rows: counts.removed });
  }

  await writeBatch(db, ['original', 'seen'], (transaction) => {
    transaction.objectStore('original').clear();
    transaction.objectStore('seen').clear();
  });
  return counts;
}

function preview(value) {
  // The export retains full cell text and every changed column.
  const shorten = (text) => text?.length > 1200 ? text.slice(0, 1200) + '…' : text;
  return {
    id: value.id,
    key: Array.isArray(value.key) ? value.key.map(shorten) : shorten(value.key),
    kind: value.kind,
    fieldCount: value.cells.length,
    cells: value.cells.slice(0, 64).map(({ column, before, after }) => ({
      column: shorten(column), before: shorten(before), after: shorten(after),
    })),
  };
}

export async function pageOf(db, filter, offset, count) {
  const source = filter === 'all' ? null : 'kind';
  const query = source ? IDBKeyRange.only(filter) : undefined;
  const results = [];
  await readCursor(db, 'results', source, query, offset, (value) => {
    results.push(preview(value));
    return results.length < count;
  });
  return results;
}
