import { promises as fs } from 'node:fs';
import path from 'node:path';

async function ensureDir(filePath) {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
}

async function atomicWrite(filePath, data) {
  await ensureDir(filePath);
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  await fs.writeFile(tmpPath, payload, 'utf8');
  await fs.rename(tmpPath, filePath);
}

export async function readJson(filePath, defaultValue = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    if (!raw.trim()) return defaultValue;
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return defaultValue;
    if (err instanceof SyntaxError) {
      const parseErr = new Error(`Invalid JSON in ${filePath}: ${err.message}`);
      parseErr.code = 'INVALID_JSON';
      parseErr.cause = err;
      throw parseErr;
    }
    throw err;
  }
}

export async function writeJson(filePath, data) {
  if (data === undefined) {
    throw new TypeError('Cannot write undefined as JSON');
  }
  await atomicWrite(filePath, data);
  return data;
}

export async function updateJson(filePath, updater, defaultValue = null) {
  if (typeof updater !== 'function') {
    throw new TypeError('updater must be a function');
  }
  const current = await readJson(filePath, defaultValue);
  const next = await updater(current);
  await writeJson(filePath, next);
  return next;
}

export async function removeJson(filePath) {
  try {
    await fs.unlink(filePath);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}
