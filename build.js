import { cp, mkdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const pathFromProject = (path) => fileURLToPath(new URL(path, import.meta.url));
const output = pathFromProject('./dist');
await rm(output, { recursive: true, force: true });
await cp(pathFromProject('./site'), output, { recursive: true });
await mkdir(pathFromProject('./dist/vendor'), { recursive: true });
await Promise.all([
  cp(pathFromProject('./node_modules/xlsx/xlsx.mjs'), pathFromProject('./dist/vendor/xlsx.mjs')),
  cp(pathFromProject('./node_modules/xlsx/LICENSE'), pathFromProject('./dist/vendor/LICENSE.txt')),
]);
