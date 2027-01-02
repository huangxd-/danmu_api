import test from 'node:test';
import assert from 'node:assert/strict';
import { createAiVerifier } from '../../utils/ai-verify-util.js';

const config = { baseURL: 'https://ai.example/v1', apiKey: 'fixture', model: 'fixture' };

test('concurrent callers share a task and failures observe retry backoff', async () => {
  let time = 0;
  let calls = 0;
  const results = [];
  const task = Promise.withResolvers();
  const schedule = createAiVerifier({
    verify: () => { calls++; return task.promise; },
    onStatus: valid => results.push(valid),
    now: () => time,
    retryIntervalMs: 100,
  });

  const first = schedule(config);
  assert.equal(first, schedule(config));
  time = 40;
  task.resolve({ ok: false });
  await first;

  assert.equal(calls, 1);
  time = 139;
  assert.equal(schedule(config), null);
  time = 140;
  await schedule(config);
  assert.equal(calls, 2);
  assert.equal(results.at(-1), false);
});

test('configuration changes invalidate success and discard stale completions', async () => {
  const tasks = [];
  const states = [];
  const schedule = createAiVerifier({
    verify: () => {
      const task = Promise.withResolvers();
      tasks.push(task);
      return task.promise;
    },
    onStatus: value => states.push(value),
  });

  const old = schedule(config);
  await Promise.resolve();
  const changed = schedule({ ...config, apiKey: 'replacement' });
  await Promise.resolve();
  tasks[0].resolve({ ok: true });
  await old;
  assert.deepEqual(states, [false, false]);
  tasks[1].resolve({ ok: true });
  await changed;
  assert.equal(states.at(-1), true);
  assert.equal(schedule({ ...config, apiKey: 'replacement' }), null);

  const next = schedule({ ...config, model: 'different' });
  await Promise.resolve();
  assert.equal(states.at(-1), false);
  tasks[2].resolve({ ok: false });
  await next;
});

test('removed credentials and thrown verification errors remain nonfatal', async () => {
  const states = [];
  const errors = [];
  const schedule = createAiVerifier({
    verify: async () => { throw new Error('unavailable'); },
    onStatus: value => states.push(value),
    onError: message => errors.push(message),
  });

  await schedule(config);
  assert.deepEqual(errors, ['unavailable']);
  assert.equal(schedule({ ...config, apiKey: '' }), null);
  assert.equal(states.at(-1), false);
});

test('changing only the AI protocol requires fresh verification', async () => {
  const providers = [];
  const schedule = createAiVerifier({
    verify: async ({ provider }) => {
      providers.push(provider);
      return { ok: true };
    },
    onStatus: () => {},
  });
  await schedule({ ...config, provider: 'jev' });
  await schedule({ ...config, provider: 'gemini-decision' });
  assert.deepEqual(providers, ['jev', 'gemini-decision']);
});
