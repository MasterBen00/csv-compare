import { STORAGE_PREFIX } from './result-store.js';

const expiry = 24 * 60 * 60 * 1000;
const exportDirectory = 'csv-compare-exports';

function stale(name) {
  if (!name?.startsWith(STORAGE_PREFIX)) return false;
  const time = Number(name.slice(STORAGE_PREFIX.length).split('-')[0]);
  return Number.isFinite(time) && time > 0 && Date.now() - time > expiry;
}

async function exportsFolder() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(exportDirectory);
}

export function deleteComparison(id) {
  try { indexedDB.deleteDatabase(id); } catch { /* Browsers may disable local storage. */ }
}

export function purgeOldComparisons() {
  globalThis.indexedDB?.databases?.().then((databases) => {
    for (const { name } of databases) {
      if (stale(name)) deleteComparison(name);
    }
  }).catch(() => {});

  exportsFolder().then(async (folder) => {
    for await (const [name] of folder.entries()) {
      if (stale(name)) await folder.removeEntry(name).catch(() => {});
    }
  }).catch(() => {});
}

export function removeExportLater(id) {
  // Give the browser time to copy the generated file to Downloads.
  window.setTimeout(() => {
    exportsFolder().then((folder) => folder.removeEntry(id + '.csv')).catch(() => {});
  }, 5 * 60 * 1000);
}
