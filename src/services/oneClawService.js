import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config/config.js';

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_OUTPUT_BYTES = 256 * 1024; // cap buffered output

export class OneClawError extends Error {
  constructor(message, { code, cause } = {}) {
    super(message);
    this.name = 'OneClawError';
    this.code = code;
    if (cause) this.cause = cause;
  }
}

function resolveSpawnCommand(command) {
  // On Windows, spawning npm/npx by bare name fails (ENOENT) with shell:false,
  // and spawning .cmd directly fails with EINVAL on Node 24+. Resolve to the
  // npm bin JS entry and run it via the current Node executable.
  if (process.platform !== 'win32') return { command, argsPrefix: [] };
  const base = path.basename(String(command)).toLowerCase();
  if (base !== 'npx' && base !== 'npm') return { command, argsPrefix: [] };

  const candidates = [];
  const execDir = path.dirname(process.execPath);
  const nodeDir = process.env.NODE_HOME || process.env.NODEJS_HOME;
  const programFiles = process.env.ProgramFiles;
  const programFilesX86 = process.env['ProgramFiles(x86)'];

  for (const dir of [execDir, nodeDir, programFiles ? path.join(programFiles, 'nodejs') : null, programFilesX86 ? path.join(programFilesX86, 'nodejs') : null]) {
    if (!dir) continue;
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', `${base}-cli.js`));
  }
  // Common global install layout
  const appData = process.env.APPDATA;
  if (appData) candidates.push(path.join(appData, 'npm', 'node_modules', 'npm', 'bin', `${base}-cli.js`));

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return { command: process.execPath, argsPrefix: [candidate] };
    } catch {
      // ignore
    }
  }

  // Fallback: allow shell-free spawn to fail with a clear error.
  return { command, argsPrefix: [] };
}

/**
 * Runs the 1Claw CLI without a shell. Arguments are passed as an array to
 * avoid shell interpolation/injection. Secret values are never logged.
 */
export function runOneClawCli(args, options = {}) {
  const command = options.command ?? config.oneClaw.command;
  const baseArgs = options.baseArgs ?? config.oneClaw.baseArgs;
  const timeoutMs = options.timeoutMs ?? config.oneClaw.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spawnImpl = options.spawnImpl ?? spawn;

  return new Promise((resolve, reject) => {
    let child;
    try {
      const resolved = resolveSpawnCommand(command);
      child = spawnImpl(resolved.command, [...resolved.argsPrefix, ...baseArgs, ...args], {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: options.env ?? process.env,
      });
    } catch (err) {
      reject(new OneClawError('Failed to start 1Claw CLI process', { code: 'SPAWN_ERROR', cause: err }));
      return;
    }

    let stdout = '';
    let stderr = '';
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let timedOut = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      // Kill without leaking details; do not include output.
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      // On Windows SIGTERM may not terminate; follow up.
      setTimeout(() => {
        try {
          if (!child.killed) child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 500).unref?.();
      finish(reject, new OneClawError(`1Claw CLI timed out after ${timeoutMs}ms`, { code: 'TIMEOUT' }));
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes <= MAX_OUTPUT_BYTES) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_OUTPUT_BYTES) stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      if (timedOut) return;
      finish(reject, new OneClawError('1Claw CLI process error', { code: 'PROCESS_ERROR', cause: err }));
    });

    child.on('close', (code, signal) => {
      if (timedOut) return;
      finish(resolve, {
        code: code ?? null,
        signal: signal ?? null,
        stdout,
        stderr,
      });
    });
  });
}

function sanitizeCliMessage(text) {
  if (!text) return '';
  // Strip ANSI and keep it short/safe. Never include raw JSON bodies that might contain values.
  const stripped = text.replace(/\x1B\[[0-9;]*m/g, '').trim();
  // Take first meaningful line only.
  const line = stripped.split(/\r?\n/).find((l) => l.trim()) || '';
  return line.slice(0, 300);
}

function parseSecretJson(stdout, secretName) {
  const raw = stdout.trim();
  if (!raw) {
    throw new OneClawError(`1Claw CLI returned empty output for secret "${secretName}"`, { code: 'INVALID_JSON' });
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new OneClawError(`1Claw CLI returned invalid JSON for secret "${secretName}"`, {
      code: 'INVALID_JSON',
      cause: err,
    });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new OneClawError(`1Claw CLI returned unexpected response for secret "${secretName}"`, { code: 'INVALID_RESPONSE' });
  }
  return parsed;
}

function extractSecretValue(parsed, secretName) {
  // Verified command: `1claw secret get <path> --json` returns the secret object.
  // We accept `value` (string) as the canonical field; fail closed otherwise.
  if (typeof parsed.value !== 'string') {
    throw new OneClawError(`1Claw CLI response missing value for secret "${secretName}"`, { code: 'MISSING_VALUE' });
  }
  if (parsed.value.length === 0) {
    throw new OneClawError(`1Claw CLI returned an empty value for secret "${secretName}"`, { code: 'EMPTY_VALUE' });
  }
  return parsed.value;
}

function classifyCliFailure(result, secretName) {
  const combined = `${result.stderr || ''}\n${result.stdout || ''}`;
  const lower = combined.toLowerCase();
  const sanitized = sanitizeCliMessage(result.stderr) || sanitizeCliMessage(result.stdout);

  if (lower.includes('not found') || lower.includes('404')) {
    return new OneClawError(`Secret "${secretName}" was not found in 1Claw`, { code: 'NOT_FOUND' });
  }
  if (lower.includes('401') || lower.includes('not recognised') || lower.includes('unauthorized')) {
    return new OneClawError('1Claw CLI authentication failed while retrieving a secret', { code: 'AUTH_ERROR' });
  }
  if (lower.includes('403') || lower.includes('forbidden') || lower.includes('access')) {
    return new OneClawError(`Access denied when retrieving secret "${secretName}" from 1Claw`, { code: 'ACCESS_DENIED' });
  }

  const detail = sanitized ? `: ${sanitized}` : '';
  return new OneClawError(`1Claw CLI failed to retrieve secret "${secretName}"${detail}`, {
    code: 'CLI_ERROR',
  });
}

export class OneClawService {
  constructor(options = {}) {
    this.command = options.command ?? config.oneClaw.command;
    this.baseArgs = options.baseArgs ?? config.oneClaw.baseArgs;
    this.timeoutMs = options.timeoutMs ?? config.oneClaw.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.secretNames = {
      coinGeckoApiKey: options.coinGeckoSecretName ?? config.secrets.coinGeckoApiKey,
      resendApiKey: options.resendSecretName ?? config.secrets.resendApiKey,
    };
  }

  /**
   * Retrieve a secret value by its 1Claw secret path/name.
   * Returns the secret value string. Never logs or persists the value.
   */
  async getSecret(name) {
    if (typeof name !== 'string' || !name.trim()) {
      throw new OneClawError('Secret name must be a non-empty string', { code: 'INVALID_NAME' });
    }
    const secretName = name.trim();

    const result = await runOneClawCli(['secret', 'get', secretName, '--json'], {
      command: this.command,
      baseArgs: this.baseArgs,
      timeoutMs: this.timeoutMs,
      spawnImpl: this.spawnImpl,
    });

    if (result.code !== 0) {
      throw classifyCliFailure(result, secretName);
    }

    const parsed = parseSecretJson(result.stdout, secretName);
    return extractSecretValue(parsed, secretName);
  }

  async getCoinGeckoApiKey() {
    return this.getSecret(this.secretNames.coinGeckoApiKey);
  }

  async getResendApiKey() {
    return this.getSecret(this.secretNames.resendApiKey);
  }
}
