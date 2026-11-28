import { compareTables, diffCsv, parseCsv } from './compare.js';

const find = (id) => document.getElementById(id);
const keySelect = find('key');
const compareButton = find('compare');
const feedback = find('feedback');
const results = find('results');
const tableRows = find('table-rows');
const download = find('download');
const pagination = find('pagination');
const previous = find('previous-page');
const next = find('next-page');
const filters = [...document.querySelectorAll('[data-filter]')];
const pageSize = 25;
const formatCount = new Intl.NumberFormat();
const labels = { added: 'Added', removed: 'Removed', changed: 'Changed' };
const files = { original: null, updated: null };
const errors = { original: '', updated: '' };
const requests = { original: 0, updated: 0 };

let differences = [];
let filter = 'all';
let page = 0;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function report(message = '', isError = false) {
  feedback.textContent = message;
  feedback.toggleAttribute('data-error', isError);
}

function clearResults() {
  results.hidden = true;
  differences = [];
  tableRows.replaceChildren();
}

function showFile(side, name, loaded) {
  find(`${side}-name`).textContent = name;
  const picker = find(`${side}-picker`);
  picker.textContent = loaded ? 'Replace' : 'Choose file';
  picker.setAttribute('aria-label', `${loaded ? 'Replace' : 'Choose'} ${side} CSV`);
}

function refreshKey() {
  const oldKey = keySelect.value;
  const shared = files.original && files.updated
    ? files.original.headers.filter((column) => files.updated.headers.includes(column))
    : [];
  keySelect.replaceChildren(new Option('Choose a shared column', ''));
  for (const column of shared) keySelect.add(new Option(column, column));
  const likelyKey = shared.find((column) => /^(?:id|.+[-_ ]id|sku|email)$/i.test(column));
  keySelect.value = shared.includes(oldKey) ? oldKey : (likelyKey ?? (shared.length === 1 ? shared[0] : ''));
  keySelect.disabled = shared.length === 0;
  compareButton.disabled = !keySelect.value;
  const fileErrors = Object.values(errors).filter(Boolean);
  if (fileErrors.length) report(fileErrors.join(' '), true);
  else if (files.original && files.updated && !shared.length) {
    report('The files need at least one column with the same name.', true);
  } else report();
}

async function loadFile(side, file) {
  if (!file) return;
  const request = ++requests[side];
  const label = side === 'original' ? 'Original CSV' : 'Updated CSV';
  files[side] = null;
  errors[side] = '';
  clearResults();
  showFile(side, `Reading ${file.name}…`, false);
  refreshKey();

  try {
    if (file.size > 5 * 1024 * 1024) throw new Error('Choose a CSV of 5 MB or less.');
    const buffer = await file.arrayBuffer();
    if (request !== requests[side]) return;

    let text;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    } catch {
      throw new Error('Save this file as a UTF-8 CSV and try again.');
    }
    files[side] = parseCsv(text);
    showFile(side, file.name, true);
  } catch (error) {
    if (request !== requests[side]) return;
    errors[side] = `${label} — ${error.message}`;
    showFile(side, 'Drop a CSV or choose a file', false);
  }
  refreshKey();
}

function valueText(value) {
  if (value === null) return node('span', '—', 'absent');
  if (value === '') return node('span', '(empty)', 'empty');
  return node('span', value, 'data-value');
}

function valueCell(value, side, type) {
  const cell = node('td', undefined, `${side} ${type}`);
  cell.append(valueText(value));
  return cell;
}

function identity(row, result, span = 1) {
  const change = node('td');
  change.append(node('span', labels[result.kind], `status ${result.kind}`));
  const key = node('th', result.key);
  key.scope = 'row';
  change.rowSpan = span;
  key.rowSpan = span;
  row.append(change, key);
}

function renderDifference(result, fragment) {
  const { kind, cells } = result;
  if (kind === 'changed') {
    cells.forEach(({ column, before, after }, index) => {
      const row = node('tr');
      if (index === 0) identity(row, result, cells.length);
      row.append(node('td', column), valueCell(before, 'original', kind), valueCell(after, 'updated', kind));
      fragment.append(row);
    });
    return;
  }

  const row = node('tr');
  identity(row, result);
  const column = node('td', 'Entire row');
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
    details.append(node('summary', `View row (${cells.length})`), list);
    active.replaceChildren(details);
  } else active.textContent = 'Key only';
  row.append(column, original, updated);
  fragment.append(row);
}

function renderResults() {
  const selected = filter === 'all' ? differences : differences.filter(({ kind }) => kind === filter);
  const pages = Math.max(1, Math.ceil(selected.length / pageSize));
  const fragment = document.createDocumentFragment();
  for (const result of selected.slice(page * pageSize, (page + 1) * pageSize)) {
    renderDifference(result, fragment);
  }

  if (!selected.length) {
    const row = node('tr');
    const message = filter === 'all' ? 'No differences found.' : `No ${filter} rows.`;
    const cell = node('td', message, 'empty-row');
    cell.colSpan = 5;
    row.append(cell);
    fragment.append(row);
  }

  tableRows.replaceChildren(fragment);
  for (const button of filters) {
    button.setAttribute('aria-pressed', String(button.dataset.filter === filter));
  }
  pagination.hidden = pages === 1;
  previous.disabled = page === 0;
  next.disabled = page + 1 >= pages;
  find('page-count').textContent = `Page ${page + 1} of ${pages}`;
}

function compare() {
  const key = keySelect.value;
  if (!key || !files.original || !files.updated) return;
  clearResults();
  try {
    differences = compareTables(files.original, files.updated, key);
  } catch (error) {
    report(error.message, true);
    return;
  }

  const counts = { all: differences.length, added: 0, removed: 0, changed: 0 };
  for (const { kind } of differences) counts[kind]++;
  for (const button of filters) {
    button.querySelector('span').textContent = formatCount.format(counts[button.dataset.filter]);
  }
  filter = 'all';
  page = 0;
  find('key-heading').textContent = key;
  results.setAttribute('aria-label', `Differences, ${counts.all} affected rows`);
  download.disabled = differences.length === 0;
  results.hidden = false;
  report();
  renderResults();
}

function saveDiff() {
  if (!differences.length) return;
  const blob = new Blob([diffCsv(differences)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = 'csv-diff.csv';
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

for (const side of Object.keys(files)) {
  const input = find(`${side}-input`);
  const card = find(`${side}-card`);
  find(`${side}-picker`).addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    loadFile(side, input.files[0]);
    input.value = '';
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
    loadFile(side, event.dataTransfer.files[0]);
  });
}

window.addEventListener('dragover', (event) => {
  if (event.dataTransfer.types.includes('Files')) event.preventDefault();
});
window.addEventListener('drop', (event) => {
  if (event.dataTransfer.files.length) event.preventDefault();
});

find('match-form').addEventListener('submit', (event) => {
  event.preventDefault();
  compare();
});
keySelect.addEventListener('change', () => {
  clearResults();
  report();
  compareButton.disabled = !keySelect.value;
});
find('sample').addEventListener('click', () => {
  const samples = {
    original: ['orders-before.csv', 'Order ID,Status,Total\nA-104,Shipped,$54.00\nA-106,Pending,$38.00\nA-108,Canceled,$92.00\nA-110,Shipped,$24.00'],
    updated: ['orders-after.csv', 'Order ID,Status,Total\nA-110,Shipped,$24.00\nA-106,Shipped,$38.00\nA-104,Shipped,$59.00\nA-109,Pending,$42.00'],
  };
  for (const [side, [name, csv]] of Object.entries(samples)) {
    requests[side]++;
    errors[side] = '';
    files[side] = parseCsv(csv);
    showFile(side, name, true);
  }
  refreshKey();
  keySelect.value = 'Order ID';
  compareButton.disabled = false;
  compare();
});

for (const button of filters) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    page = 0;
    renderResults();
  });
}
previous.addEventListener('click', () => {
  page--;
  renderResults();
});
next.addEventListener('click', () => {
  page++;
  renderResults();
});
download.addEventListener('click', saveDiff);
