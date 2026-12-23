#!/usr/bin/env node
/**
 * Zero-dependency syntax check baseline.
 * Checks all Node-side JS/MJS files with `node --check`.
 */
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['server/src', 'scripts', 'electron'];
const files = [];

function walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(m?js)$/.test(entry.name)) files.push(full);
  }
}

for (const d of DIRS) walk(path.join(ROOT, d));
files.sort();

let failed = 0;
for (const file of files) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (res.status !== 0) {
    failed++;
    console.error(`✗ ${path.relative(ROOT, file)}`);
    if (res.stderr) console.error(res.stderr.trim());
  }
}

if (failed) {
  console.error(`\n${failed} file(s) failed syntax check`);
  process.exit(1);
}
console.log(`✓ syntax check passed (${files.length} files)`);
