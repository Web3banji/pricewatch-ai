import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

import { readJson, writeJson, updateJson, removeJson } from '../src/utils/jsonStorage.js';

async function makeTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'pricewatch-json-'));
}

test('readJson returns default when file is missing', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'missing.json');
  const result = await readJson(file, { ok: true });
  assert.deepEqual(result, { ok: true });
});

test('writeJson creates file and readJson reads it back', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'data.json');
  const payload = { a: 1, b: 'two', nested: { ok: true } };
  await writeJson(file, payload);
  const readBack = await readJson(file);
  assert.deepEqual(readBack, payload);
});

test('writeJson overwrites existing file atomically-ish', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'data.json');
  await writeJson(file, { v: 1 });
  await writeJson(file, { v: 2 });
  const readBack = await readJson(file);
  assert.deepEqual(readBack, { v: 2 });
});

test('updateJson creates/updates based on default', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'counter.json');
  const next = await updateJson(file, (curr) => ({ count: (curr?.count || 0) + 1 }), { count: 0 });
  assert.deepEqual(next, { count: 1 });
  const next2 = await updateJson(file, (curr) => ({ count: curr.count + 1 }), { count: 0 });
  assert.deepEqual(next2, { count: 2 });
});

test('readJson throws on invalid JSON', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'bad.json');
  await fs.writeFile(file, '{not json', 'utf8');
  await assert.rejects(() => readJson(file), (err) => err.code === 'INVALID_JSON');
});

test('removeJson deletes file and is idempotent', async () => {
  const dir = await makeTempDir();
  const file = path.join(dir, 'gone.json');
  await writeJson(file, { x: 1 });
  const first = await removeJson(file);
  const second = await removeJson(file);
  assert.equal(first, true);
  assert.equal(second, false);
});
