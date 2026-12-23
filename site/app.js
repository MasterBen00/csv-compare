import { deleteComparison, purgeOldComparisons, removeExportLater } from './local-storage.js';
import { describeSettings, readTolerance } from './cell-match.js';
import { STORAGE_PREFIX } from './result-store.js';

const find = (id) => document.getElementById(id);
const keySelect = find('key');
const keyOptions = find('key-options');
const settingsFields = find('settings');
const ignoreCase = find('ignore-case');
const ignoreSpace = find('ignore-space');
const tolerance = find('tolerance');
const compareButton = find('compare');
const cancel = find('cancel');
const progress = find('progress');
const progressLabel = find('progress-label');
const feedback = find('feedback');
const exportStatus = find('export-status');
const results = find('results');
const tableRows = find('table-rows');
const download = find('download');
const downloadLabel = download.querySelector('span');
const pagination = find('pagination');
const previous = find('previous-page');
const next = find('next-page');
const filters = [...document.querySelectorAll('[data-filter]')];
const pageSize = 25;
const formatCount = new Intl.NumberFormat();
const labels = { added: 'Added', removed: 'Removed', changed: 'Changed' };
const files = { original: null, updated: null };
const probes = { original: null, updated: null };

let job;
let preferredColumns = null;
let filter = 'all';
let page = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function report(target, message = '', error = false) {
  target.textContent = message;
  target.toggleAttribute('data-error', error);
}

function newWorker() {
  return new Worker(new URL('./engine.js', import.meta.url), { type: 'module' });
}

function refreshMatch() {
  const original = files.original?.headers;
  const updated = files.updated?.headers;
  const shared = original?.length && updated?.length
    ? original.filter((column) => updated.includes(column))
    : [];
  const missingPreference = preferredColumns?.find((column) => !shared.includes(column));
  const likelyKey = shared.find((column) => /^(?:id|.+[-_ ]id|sku|email)$/i.test(column));
  const defaults = likelyKey ? [likelyKey] : shared.length === 1 ? shared : [];
  const selected = missingPreference ? [] : preferredColumns ?? defaults;
  keyOptions.replaceChildren(...shared.map((column) => {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.value = column;
    input.checked = selected.includes(column);
    label.append(input, node('span', column));
    return label;
  }));
  if (!shared.length) keyOptions.textContent = 'Choose both files to see shared columns.';
  keySelect.disabled = !shared.length || Boolean(job?.running);
  settingsFields.disabled = Boolean(job?.running);
  compareButton.disabled = !selected.length || Boolean(job?.running);
  if (original?.length && updated?.length && !shared.length) {
    report(feedback, 'The files need at least one column with the same name.', true);
  } else if (shared.length && missingPreference) {
    report(feedback, `“${missingPreference.slice(0, 80)}” is no longer shared. Choose the match columns for these files.`);
  } else report(feedback);
}

function retire() {
  if (job) {
    job.worker.terminate();
    deleteComparison(job.id);
    if (job.exportStarted) removeExportLater(job.id);
    job = undefined;
  }
  results.hidden = true;
  tableRows.replaceChildren();
  cancel.hidden = true;
  progress.hidden = true;
  download.disabled = false;
  downloadLabel.textContent = 'Download diff';
  report(exportStatus);
}

function showFile(side) {
  const state = files[side];
  const fileName = find(`${side}-name`);
  fileName.textContent = state?.pending ? 'Reading file…' : (state?.file?.name ?? 'Drop a CSV or XLSX here');
  fileName.title = state?.file?.name ?? '';
  const picker = find(`${side}-picker`);
  picker.textContent = state?.file ? 'Replace' : 'Choose file';
  picker.setAttribute('aria-label', `${state?.file ? 'Replace' : 'Choose'} ${side} file`);

  const pickerRow = find(`${side}-sheets`);
  const sheets = find(`${side}-sheet`);
  pickerRow.hidden = !state?.sheets?.length;
  sheets.replaceChildren(...(state?.sheets ?? []).map((sheet) => new Option(sheet, sheet)));
  if (state?.sheet) sheets.value = state.sheet;
  sheets.disabled = Boolean(state?.pending);
  find(`${side}-issue`).textContent = state?.issue ?? '';
}

function stopProbe(side) {
  probes[side]?.terminate();
  probes[side] = null;
}

function inspect(side) {
  const state = files[side];
  state.pending = true;
  state.headers = [];
  state.issue = '';
  showFile(side);
  refreshMatch();
  const probe = newWorker();
  probes[side] = probe;

  function completed(value, issue) {
    if (probes[side] !== probe) return;
    stopProbe(side);
    Object.assign(state, value, { pending: false });
    if (issue) state.issue = issue;
    showFile(side);
    refreshMatch();
  }

  probe.addEventListener('message', ({ data }) => {
    if (data.type === 'done') completed(data.value);
    if (data.type === 'error') completed({}, data.message);
  });
  probe.addEventListener('error', () => completed({}, 'The file reader could not start. Reload and try again.'));
  probe.postMessage({ type: 'inspect', id: 1, input: state });
}

function choose(side, file) {
  if (!file) return;
  stopProbe(side);
  retire();
  const extension = file.name.split('.').at(-1).toLowerCase();
  if (extension !== 'csv' && extension !== 'xlsx') {
    files[side] = { file, issue: 'Choose a .csv or .xlsx file.' };
    showFile(side);
    refreshMatch();
    return;
  }
  files[side] = { file, format: extension };
  inspect(side);
}

function valueText(value) {
  if (value === null) return node('span', '—', 'absent');
  if (value === '') return node('span', '(empty)', 'empty');
  return node('span', value, 'data-value');
}

function valueCell(value, side, kind) {
  const cell = node('td', undefined, `${side} ${kind}`);
  cell.append(valueText(value));
  return cell;
}

function identity(row, result, span = 1) {
  const change = node('td');
  change.append(node('span', labels[result.kind], `status ${result.kind}`));
  const key = node('th', Array.isArray(result.key) ? JSON.stringify(result.key) : result.key);
  key.scope = 'row';
  change.rowSpan = span;
  key.rowSpan = span;
  row.append(change, key);
}

function renderDifference(result, fragment) {
  const { kind, cells, fieldCount } = result;
  const extra = fieldCount - cells.length;

  if (kind === 'changed') {
    cells.forEach(({ column, before, after }, index) => {
      const row = node('tr');
      if (index === 0) identity(row, result, cells.length + Number(extra > 0));
      row.append(node('td', column), valueCell(before, 'original', kind), valueCell(after, 'updated', kind));
      fragment.append(row);
    });
    if (extra) {
      const row = node('tr');
      const note = node('td', `${extra} more fields in the download`, 'preview-detail');
      note.colSpan = 3;
      row.append(note);
      fragment.append(row);
    }
    return;
  }

  const row = node('tr');
  identity(row, result);
  const original = valueCell(null, 'original', kind);
  const updated = valueCell(null, 'updated', kind);
  const active = kind === 'added' ? updated : original;
  if (cells.length) {
    const details = node('details');
    const list = node('dl');
    for (const entry of cells) {
      const value = node('dd');
      value.append(valueText(kind === 'added' ? entry.after : entry.before));
      list.append(node('dt', entry.column), value);
    }
    details.append(node('summary', 'View row'), list);
    if (extra) details.append(node('p', `${extra} more fields in the download`, 'preview-detail'));
    active.replaceChildren(details);
  } else active.textContent = 'Key only';
  row.append(node('td', 'Entire row'), original, updated);
  fragment.append(row);
}

function send(own, type, details, done, fail, onProgress) {
  const id = ++own.sequence;
  own.pending.set(id, { done, fail, onProgress });
  own.worker.postMessage({ type, id, ...details });
}

function loadPage() {
  const own = job;
  const order = ++own.pageRequest;
  const pages = Math.max(1, Math.ceil(own.counts[filter] / pageSize));
  for (const button of filters) button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  pagination.hidden = pages === 1;
  previous.disabled = page === 0;
  next.disabled = page + 1 >= pages;
  find('page-count').textContent = `Page ${formatCount.format(page + 1)} of ${formatCount.format(pages)}`;

  send(own, 'page', { filter, offset: page * pageSize, count: pageSize }, (records) => {
    if (job !== own || order !== own.pageRequest) return;
    const fragment = document.createDocumentFragment();
    for (const result of records) renderDifference(result, fragment);
    if (!records.length) {
      const row = node('tr');
      const cell = node('td', filter === 'all' ? 'No differences found.' : `No ${filter} rows.`, 'empty-row');
      cell.colSpan = 5;
      row.append(cell);
      fragment.append(row);
    }
    tableRows.replaceChildren(fragment);
  }, (message) => report(exportStatus, message, true));
}

function resultsReady(own, columns, settings, counts) {
  own.running = false;
  own.counts = counts;
  cancel.hidden = true;
  progress.hidden = true;
  refreshMatch();
  for (const button of filters) {
    button.querySelector('span').textContent = formatCount.format(counts[button.dataset.filter]);
  }
  filter = 'all';
  page = 0;
  find('key-heading').textContent = columns.join(' + ');
  const used = describeSettings(settings);
  report(find('settings-used'), used.length ? `Settings used: ${used.join('; ')}.` : '');
  results.setAttribute('aria-label', `Differences, ${formatCount.format(counts.all)} affected rows`);
  download.disabled = counts.all === 0;
  results.hidden = false;
  loadPage();
}

function startComparison() {
  const columns = checkedColumns();
  if (!columns.length || !files.original?.headers?.length || !files.updated?.headers?.length || job?.running) return;
  let settings;
  try {
    settings = { ignoreCase: ignoreCase.checked, ignoreSpace: ignoreSpace.checked, tolerance: readTolerance(tolerance.value) };
  } catch (error) {
    report(feedback, error.message, true);
    settingsFields.closest('details').open = true;
    tolerance.focus();
    return;
  }
  preferredColumns = columns;
  retire();
  const worker = newWorker();
  const id = STORAGE_PREFIX + Date.now() + '-' + crypto.randomUUID();
  const own = { worker, id, running: true, sequence: 0, pageRequest: 0, pending: new Map() };
  job = own;
  refreshMatch();
  cancel.hidden = false;
  progress.hidden = false;
  progressLabel.textContent = 'Starting comparison…';

  const fail = (message) => {
    if (job !== own) return;
    retire();
    refreshMatch();
    report(feedback, message, true);
  };
  worker.addEventListener('message', ({ data }) => {
    if (job !== own) return;
    const handler = own.pending.get(data.id);
    if (!handler) return;
    if (data.type === 'progress') {
      handler.onProgress?.(data);
    } else {
      own.pending.delete(data.id);
      if (data.type === 'done') handler.done(data.value);
      if (data.type === 'error') handler.fail(data.message);
    }
  });
  worker.addEventListener('error', () => fail('The comparison worker stopped. Reload the page and try again.'));
  send(own, 'compare', { jobId: id, original: files.original, updated: files.updated, columns, settings },
    (counts) => resultsReady(own, columns, settings, counts), fail, ({ phase, rows }) => {
      const action = { original: 'Indexing original', updated: 'Comparing updated', removed: 'Checking removed rows' };
      progressLabel.textContent = rows ? `${action[phase]} · ${formatCount.format(rows)} rows` : `${action[phase]}…`;
    });
}

function saveDiff() {
  if (!job?.counts?.all || download.disabled) return;
  const own = job;
  own.exportStarted = true;
  download.disabled = true;
  downloadLabel.textContent = 'Preparing diff…';
  report(exportStatus);

  function finish(message, error) {
    download.disabled = false;
    downloadLabel.textContent = 'Download diff';
    report(exportStatus, message, error);
  }
  send(own, 'export', {}, (blob) => {
    const url = URL.createObjectURL(blob);
    const link = node('a');
    link.href = url;
    link.download = 'csv-diff.csv';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2 * 60 * 1000);
    finish('Download started.');
  }, (message) => finish(message, true), ({ rows }) => {
    report(exportStatus, `Preparing download · ${formatCount.format(rows)} of ${formatCount.format(own.counts.all)} rows`);
  });
}

for (const side of Object.keys(files)) {
  const input = find(`${side}-input`);
  const card = find(`${side}-card`);
  const sheet = find(`${side}-sheet`);
  find(`${side}-picker`).addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    choose(side, input.files[0]);
    input.value = '';
  });
  sheet.addEventListener('change', () => {
    stopProbe(side);
    retire();
    files[side].sheet = sheet.value;
    inspect(side);
  });
  card.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    card.classList.add('dragging');
  });
  card.addEventListener('dragleave', (event) => {
    if (!card.contains(event.relatedTarget)) card.classList.remove('dragging');
  });
  card.addEventListener('drop', (event) => {
    if (!event.dataTransfer.files.length) return;
    event.preventDefault();
    card.classList.remove('dragging');
    choose(side, event.dataTransfer.files[0]);
  });
}

window.addEventListener('dragover', (event) => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (event.dataTransfer.files.length) event.preventDefault();
});
window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  stopProbe('original');
  stopProbe('updated');
  retire();
});

find('match-form').addEventListener('submit', (event) => {
  event.preventDefault();
  startComparison();
});
function checkedColumns() {
  return [...keyOptions.querySelectorAll('input:checked')].map((input) => input.value);
}

keySelect.addEventListener('change', () => {
  preferredColumns = checkedColumns();
  retire();
  report(feedback);
  compareButton.disabled = !preferredColumns.length;
});
settingsFields.addEventListener('input', () => {
  const active = [ignoreCase.checked, ignoreSpace.checked, tolerance.value.trim()].filter(Boolean).length;
  find('settings-count').textContent = active ? `(${active} on)` : '';
  if (job) retire();
  report(feedback);
});
cancel.addEventListener('click', () => {
  retire();
  refreshMatch();
  report(feedback, 'Comparison canceled.');
});
function loadSample(headers, keys, samples) {
  retire();
  for (const [side, [name, rows]] of Object.entries(samples)) {
    stopProbe(side);
    const csv = `${headers.join(',')}\n${rows}`;
    files[side] = { file: new File([csv], name, { type: 'text/csv' }), format: 'csv', headers };
    showFile(side);
  }
  preferredColumns = keys;
  refreshMatch();
  startComparison();
}

find('sample').addEventListener('click', () => {
  loadSample(['Order ID', 'Status', 'Total'], ['Order ID'], {
    original: ['orders-before.csv', 'A-104,Shipped,$54.00\nA-106,Pending,$38.00\nA-108,Canceled,$92.00\nA-110,Shipped,$24.00'],
    updated: ['orders-after.csv', 'A-110,Shipped,$24.00\nA-106,Shipped,$38.00\nA-104,Shipped,$59.00\nA-109,Pending,$42.00'],
  });
});

find('sample-lines').addEventListener('click', () => {
  loadSample(['Order ID', 'Line ID', 'Product', 'Quantity'], ['Order ID', 'Line ID'], {
    original: ['order-lines-before.csv', 'A-104,1,Notebook,2\nA-104,2,Pen,3\nA-105,1,Folder,1\nA-105,2,Paper,1'],
    updated: ['order-lines-after.csv', 'A-105,1,Folder,1\nA-104,2,Pen,4\nA-104,1,Notebook,2\nA-105,3,Labels,1'],
  });
});

for (const button of filters) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    page = 0;
    loadPage();
  });
}
previous.addEventListener('click', () => {
  page--;
  loadPage();
});
next.addEventListener('click', () => {
  page++;
  loadPage();
});
download.addEventListener('click', saveDiff);
purgeOldComparisons();
