import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecoveryMatchCache } from './recovery-match-cache-util.js';

function setup(limit = 500) {
  let time = 1000;
  let generation = 1;
  let signature = 'original';
  let playable = true;
  let favorite = false;
  let ttl = 60000;
  let searchCache = new Map([['Example_S1', { timestamp: time }], ['Example_S4', { timestamp: time }]]);
  const cache = createRecoveryMatchCache({ now: () => time, limit });
  const request = { title: 'Example', season: 1, episode: 84, year: 2016 };
  const ticket = (next = request, preferredPlatform = '') => cache.capture(cache.ticket({ searchCache, request: next, preferredPlatform, signature, generation }));
  const options = {
    current: previous => ticket(previous.request, previous.preferredPlatform),
    ttlMs: () => ttl, generation: () => generation, isFavorite: () => favorite, isPlayable: () => playable
  };
  const attempt = { title: 'Example', season: 1, episode: 84, matchOrigin: 'recovery', recoveryAvailable: true, recoverySeason: 4,
    resAnime: { animeId: 1 }, resEpisode: { episodeId: 84, url: 'fixture:84' }, recoveryData: { private: true } };
  return { cache, options, ticket, request, attempt, searchCache,
    setTime: value => { time = value; }, setGeneration: value => { generation = value; }, setSignature: value => { signature = value; },
    setPlayable: value => { playable = value; }, setFavorite: value => { favorite = value; }, setTtl: value => { ttl = value; },
    replaceSearchCache: () => { searchCache = new Map(searchCache); } };
}

test('recovery cache keeps original identity and separates episode/year/platform', () => {
  const state = setup();
  state.cache.write(state.ticket(), state.attempt, state.options);
  const cached = state.cache.read(state.ticket(), state.options);
  assert.equal(cached.episode, 84);
  assert.equal(cached.recoveryData, undefined);
  cached.resEpisode.url = 'mutated';
  assert.equal(state.cache.read(state.ticket(), state.options).resEpisode.url, 'fixture:84');
  for (const request of [{ ...state.request, year: 2020 }, { ...state.request, episode: 85 }, { ...state.request, season: 4 }]) {
    assert.equal(state.cache.read(state.ticket(request), state.options), null);
  }
  assert.equal(state.cache.read(state.ticket(state.request, 'qiyi'), state.options), null);
});

test('search expiration, clear, replacement, added catalog, metadata, config and unavailable comments invalidate', () => {
  const mutations = [
    state => state.setTime(61000),
    state => state.searchCache.clear(),
    state => state.searchCache.set('Example_S4', { timestamp: 1000 }),
    state => state.searchCache.get('Example_S4').timestamp = 0,
    state => state.searchCache.set('Example_S2', { timestamp: 1000 }),
    state => state.setGeneration(2),
    state => state.setSignature('changed'),
    state => state.setFavorite(true),
    state => state.setPlayable(false),
    state => state.setTtl(0),
    state => state.replaceSearchCache()
  ];
  for (const mutate of mutations) {
    const state = setup();
    state.cache.write(state.ticket(), state.attempt, state.options);
    mutate(state);
    assert.equal(state.cache.read(state.ticket(), state.options), null, String(mutate));
  }
  const state = setup();
  state.cache.write(state.ticket(), state.attempt, state.options);
  state.searchCache.set('Unrelated_S4', { timestamp: 1000 });
  assert.ok(state.cache.read(state.ticket(), state.options));
});

test('unknown or expired-comment outcomes are not stored and late configuration completions cannot resurrect entries', () => {
  const state = setup();
  state.cache.write(state.ticket(), { ...state.attempt, recoveryAvailable: false }, state.options);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
  const old = state.ticket();
  state.setSignature('changed'); state.ticket();
  state.setSignature('original');
  state.cache.write(old, state.attempt, state.options);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
  const current = state.ticket();
  state.setGeneration(2);
  state.cache.write(current, state.attempt, state.options);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
});

test('recovery cache is bounded and does not extend the search catalog TTL', () => {
  const state = setup(2);
  for (const episode of [84, 85, 86]) state.cache.write(state.ticket({ ...state.request, episode }), state.attempt, state.options);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
  assert.ok(state.cache.read(state.ticket({ ...state.request, episode: 85 }), state.options));
  state.setTime(60000);
  state.cache.write(state.ticket(), state.attempt, state.options);
  state.setTime(61000);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
});

test('catalog refresh during an asynchronous probe prevents caching its old selection', () => {
  const state = setup();
  const ticket = state.ticket();
  state.searchCache.set('Example_S4', { timestamp: 2000 });
  state.cache.write(ticket, state.attempt, state.options);
  assert.equal(state.cache.read(state.ticket(), state.options), null);
});
