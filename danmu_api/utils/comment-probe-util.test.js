import test from 'node:test';
import assert from 'node:assert/strict';
import { observeProbeHttp, probeCommentResponse, probeRecoveryCandidates, recordProbeIncomplete } from './comment-probe-util.js';
import { httpGet, httpPost } from './http-util.js';
import { Globals } from '../configs/globals.js';
import { log } from './log-util.js';

const response = comments => new Response(JSON.stringify({ comments }));
const candidate = number => ({ resAnime: { animeId: number }, resEpisode: { episodeId: number, url: `fixture:${number}` } });

test('probe distinguishes successful emptiness, swallowed failures and unobserved results', async () => {
  assert.equal(await probeCommentResponse(async () => response([])), 'unknown');
  assert.equal(await probeCommentResponse(async () => response([{ m: 'ok' }])), 'available');
  assert.equal(await probeCommentResponse(async () => {
    await observeProbeHttp(async () => ({ status: 200 }));
    return response([]);
  }), 'empty');
  assert.equal(await probeCommentResponse(async () => {
    try { await observeProbeHttp(async () => { throw new Error('offline'); }); } catch {}
    await observeProbeHttp(async () => ({ status: 200 }));
    return response([]);
  }), 'unknown');
  assert.equal(await probeCommentResponse(async () => {
    await observeProbeHttp(async () => ({ status: 200 }));
    recordProbeIncomplete();
    return response([]);
  }), 'unknown');
  assert.equal(await probeCommentResponse(async () => new Response('{}', { status: 404 })), 'unknown');
});

test('source parsing errors after successful HTTP are not confirmed-empty results', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  context.mock.method(console, 'error', () => {});
  assert.equal(await probeCommentResponse(async () => {
    await observeProbeHttp(async () => ({ status: 200 }));
    log('error', '[fixture] invalid episode payload');
    return response([]);
  }), 'unknown');
});

test('probe observations are isolated across concurrent calls and retries', async context => {
  Globals.init({ LOG_LEVEL: 'error' });
  const attempts = new Map();
  context.mock.method(globalThis, 'fetch', async url => {
    attempts.set(url, (attempts.get(url) || 0) + 1);
    if (url.includes('failed')) throw new Error('offline');
    return response([]);
  });
  const statuses = await Promise.all(['success', 'failed', 'post'].map(name => probeCommentResponse(async () => {
    try {
      if (name === 'post') await httpPost(`https://fixture.invalid/${name}`, '{}');
      else await httpGet(`https://fixture.invalid/${name}`);
    } catch {}
    return response([]);
  })));
  assert.deepEqual(statuses, ['empty', 'unknown', 'empty']);
});

test('probe ordering, duplicate links, candidate limit and unknown fallback', async () => {
  const candidates = [candidate(1), candidate(2), candidate(3), candidate(4)];
  const calls = [];
  const result = await probeRecoveryCandidates([candidates[0], candidates[0], ...candidates.slice(1)], async item => {
    calls.push(item.resAnime.animeId);
    return 'empty';
  });
  assert.deepEqual(calls, [1, 2, 3]);
  assert.equal(result.selected.resAnime.animeId, 4);
  assert.equal((await probeRecoveryCandidates(candidates.slice(0, 2), async () => 'empty')).selected, null);
  const available = await probeRecoveryCandidates(candidates, async item => item.resAnime.animeId === 2 ? 'available' : 'unknown');
  assert.equal(available.selected.resAnime.animeId, 2);
  const unknown = await probeRecoveryCandidates(candidates, async () => { throw new Error('timeout'); });
  assert.equal(unknown.selected.resAnime.animeId, 1);
});

test('budget prevents starting another probe but does not cancel the active request', async () => {
  let time = 0;
  let calls = 0;
  const result = await probeRecoveryCandidates([candidate(1), candidate(2)], async () => {
    calls++;
    time = 11000;
    return 'empty';
  }, { now: () => time });
  assert.equal(calls, 1);
  assert.equal(result.selected.resAnime.animeId, 2);
});
