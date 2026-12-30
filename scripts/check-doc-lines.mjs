import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = join(root, 'docs');
const skippedDirs = new Set(['recon']);
const skippedFiles = new Set(['docs/glossary.md']);

const files = [join(root, 'CLAUDE.md'), join(root, 'README.md')];

// Every tracked package or app README counts, same limit as docs.
const trackedReadmes = execFileSync('git', ['ls-files', '--', 'apps', 'packages', 'examples'], {
  cwd: root,
  encoding: 'utf8',
}).split('\n').filter((file) => file.endsWith('/README.md') || file === 'README.md');
for (const file of trackedReadmes) files.push(join(root, file));

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!skippedDirs.has(entry.name)) walk(path);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      files.push(path);
    }
  }
}

walk(docsDir);

const over = [];
let checked = 0;
for (const file of files) {
  const rel = relative(root, file).split(sep).join('/');
  if (skippedFiles.has(rel)) continue;
  checked += 1;
  const lines = readFileSync(file, 'utf8').split(/\r\n|\n|\r/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > 200) over.push(`${rel}: ${lines.length} lines (max 200)`);
}

if (over.length > 0) {
  for (const line of over) console.error(line);
  process.exit(1);
}

console.log(`docs ok (${checked} files)`);
