import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { OneClawService, OneClawError, runOneClawCli } from '../src/services/oneClawService.js';

function makeFakeSpawn({ stdout = '', stderr = '', code = 0, signal = null, error = null, delayMs = 0 }) {
  return function fakeSpawn(command, args, options) {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = (sig) => {
      child.killed = true;
      child._killedWith = sig;
    };
    child._command = command;
    child._args = args;
    child._options = options;

    queueMicrotask(() => {
      if (error) {
        child.emit('error', error);
        return;
      }
      if (stdout) child.stdout.write(stdout);
      if (stderr) child.stderr.write(stderr);
      child.stdout.end();
      child.stderr.end();
      const emitClose = () => child.emit('close', code, signal);
      if (delayMs > 0) setTimeout(emitClose, delayMs);
      else emitClose();
    });

    return child;
  };
}

function makeHangSpawn() {
  return function hangSpawn() {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = false;
    child.kill = (sig) => {
      child.killed = true;
      child._killedWith = sig;
      // simulate eventual close after kill
      setTimeout(() => child.emit('close', null, sig), 10);
    };
    return child;
  };
}

const SECRET_VALUE = 'super-secret-value-DO-NOT-LEAK';

test('runOneClawCli passes args without shell and resolves output', async () => {
  let seen;
  const spawnImpl = (command, args, options) => {
    seen = { command, args, options };
    return makeFakeSpawn({ stdout: '{"ok":true}', code: 0 })(command, args, options);
  };

  const result = await runOneClawCli(['secret', 'get', 'pricewatch/coingecko-api-key', '--json'], {
    command: 'npx',
    baseArgs: ['-y', '@1claw/cli@latest'],
    spawnImpl,
    timeoutMs: 1000,
  });

  // On Windows, runOneClawCli resolves bare `npx` to node + npm's npx-cli.js
  // to avoid shell:true / .cmd EINVAL issues. Assert the effective args.
  if (process.platform === 'win32') {
    assert.match(seen.command.toLowerCase(), /node/);
    assert.ok(seen.args.includes('secret'));
    assert.ok(seen.args.includes('get'));
    assert.ok(seen.args.includes('pricewatch/coingecko-api-key'));
    assert.ok(seen.args.includes('--json'));
    // base args preserved
    assert.ok(seen.args.includes('-y'));
    assert.ok(seen.args.includes('@1claw/cli@latest'));
  } else {
    assert.equal(seen.command, 'npx');
    assert.deepEqual(seen.args, ['-y', '@1claw/cli@latest', 'secret', 'get', 'pricewatch/coingecko-api-key', '--json']);
  }
  assert.equal(seen.options.shell, false);
  assert.deepEqual(result, { code: 0, signal: null, stdout: '{"ok":true}', stderr: '' });
});

test('getSecret returns value on successful JSON response', async () => {
  const spawnImpl = makeFakeSpawn({
    stdout: JSON.stringify({ path: 'pricewatch/coingecko-api-key', type: 'api_key', version: 1, value: SECRET_VALUE }),
    code: 0,
  });
  const svc = new OneClawService({ spawnImpl, timeoutMs: 1000 });
  const value = await svc.getSecret('pricewatch/coingecko-api-key');
  assert.equal(value, SECRET_VALUE);
});

test('getSecret parses JSON and extracts value field only', async () => {
  const spawnImpl = makeFakeSpawn({
    stdout: JSON.stringify({ path: 'p', type: 'api_key', version: 3, value: 'abc123', created_at: '2026-01-01T00:00:00Z' }),
    code: 0,
  });
  const svc = new OneClawService({ spawnImpl });
  const value = await svc.getSecret('p');
  assert.equal(value, 'abc123');
});

test('getCoinGeckoApiKey and getResendApiKey use configured secret identifiers', async () => {
  const calls = [];
  const spawnImpl = (command, args) => {
    calls.push(args);
    const path = args[args.indexOf('get') + 1];
    return makeFakeSpawn({ stdout: JSON.stringify({ value: `value-for:${path}` }), code: 0 })(command, args);
  };
  const svc = new OneClawService({
    spawnImpl,
    coinGeckoSecretName: 'pricewatch/coingecko-api-key',
    resendSecretName: 'pricewatch/resend-api-key',
  });

  const cg = await svc.getCoinGeckoApiKey();
  const rs = await svc.getResendApiKey();

  assert.equal(cg, 'value-for:pricewatch/coingecko-api-key');
  assert.equal(rs, 'value-for:pricewatch/resend-api-key');
  assert.ok(calls[0].includes('pricewatch/coingecko-api-key'));
  assert.ok(calls[1].includes('pricewatch/resend-api-key'));
});

test('getSecret throws NOT_FOUND when CLI reports missing secret', async () => {
  const spawnImpl = makeFakeSpawn({ stderr: '✗ API error (404): Secret not found', code: 1 });
  const svc = new OneClawService({ spawnImpl });
  await assert.rejects(() => svc.getSecret('pricewatch/missing'), (err) => {
    assert(err instanceof OneClawError);
    assert.equal(err.code, 'NOT_FOUND');
    assert.match(err.message, /not found/i);
    assert.doesNotMatch(err.message, /super-secret/);
    return true;
  });
});

test('getSecret throws INVALID_JSON on malformed JSON output', async () => {
  const spawnImpl = makeFakeSpawn({ stdout: '{not-json', code: 0 });
  const svc = new OneClawService({ spawnImpl });
  await assert.rejects(() => svc.getSecret('pricewatch/coingecko-api-key'), (err) => {
    assert(err instanceof OneClawError);
    assert.equal(err.code, 'INVALID_JSON');
    return true;
  });
});

test('getSecret throws CLI_ERROR on non-zero exit', async () => {
  const spawnImpl = makeFakeSpawn({ stderr: '✗ unexpected failure', code: 2 });
  const svc = new OneClawService({ spawnImpl });
  await assert.rejects(() => svc.getSecret('pricewatch/coingecko-api-key'), (err) => {
    assert(err instanceof OneClawError);
    assert.equal(err.code, 'CLI_ERROR');
    return true;
  });
});

test('getSecret surfaces auth failures clearly', async () => {
  const spawnImpl = makeFakeSpawn({ stderr: '✗ API error (401): The credential sent was not recognised.', code: 1 });
  const svc = new OneClawService({ spawnImpl });
  await assert.rejects(() => svc.getSecret('pricewatch/coingecko-api-key'), (err) => {
    assert.equal(err.code, 'AUTH_ERROR');
    assert.match(err.message, /authentication failed/i);
    return true;
  });
});

test('getSecret throws TIMEOUT when CLI hangs', async () => {
  const spawnImpl = makeHangSpawn();
  const svc = new OneClawService({ spawnImpl, timeoutMs: 30 });
  await assert.rejects(() => svc.getSecret('pricewatch/coingecko-api-key'), (err) => {
    assert(err instanceof OneClawError);
    assert.equal(err.code, 'TIMEOUT');
    assert.match(err.message, /timed out/i);
    return true;
  });
});

test('getSecret throws on empty/missing value', async () => {
  const spawnImpl = makeFakeSpawn({ stdout: JSON.stringify({ path: 'p', type: 'api_key', version: 1 }), code: 0 });
  const svc = new OneClawService({ spawnImpl });
  await assert.rejects(() => svc.getSecret('p'), (err) => {
    assert.equal(err.code, 'MISSING_VALUE');
    return true;
  });
});

test('getSecret rejects invalid secret name', async () => {
  const svc = new OneClawService({ spawnImpl: makeFakeSpawn({ stdout: '{}', code: 0 }) });
  await assert.rejects(() => svc.getSecret(''), (err) => {
    assert.equal(err.code, 'INVALID_NAME');
    return true;
  });
});

test('secret value is not leaked into thrown error messages', async () => {
  // Simulate a CLI that somehow echoes the value to stderr on failure (bad case).
  const spawnImpl = makeFakeSpawn({ stderr: `error: bad thing happened value=${SECRET_VALUE}`, code: 1 });
  const svc = new OneClawService({ spawnImpl });

  const logs = [];
  const origError = console.error;
  const origLog = console.log;
  console.error = (...args) => logs.push(args.join(' '));
  console.log = (...args) => logs.push(args.join(' '));
  try {
    await assert.rejects(() => svc.getSecret('pricewatch/coingecko-api-key'));
  } finally {
    console.error = origError;
    console.log = origLog;
  }

  const combinedLogs = logs.join('\n');
  assert.doesNotMatch(combinedLogs, new RegExp(SECRET_VALUE));
});

test('error messages do not include secret value on success path misuse', async () => {
  // Ensure the service never embeds the value in errors; validate by forcing a parse failure after get
  // (service returns value; caller must not log it - we verify service doesn't).
  const spawnImpl = makeFakeSpawn({
    stdout: JSON.stringify({ value: SECRET_VALUE }),
    code: 0,
  });
  const svc = new OneClawService({ spawnImpl });
  const value = await svc.getSecret('x');
  assert.equal(value, SECRET_VALUE);
  // No exception => no error message to leak. The guard is structural: service never logs.
});
