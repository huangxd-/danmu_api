import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { matchAnime } from '../../apis/dandan-api.js';
import { Globals } from '../../configs/globals.js';
import { Envs } from '../../configs/envs.js';
import {
  MATCH_REGRESSION_COUNT, MATCH_REGRESSION_SEED, createMatchRegressionScenarios, createMatchRegressionRunner
} from '../helpers/match-regression.js';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/match-regression-seed-575.json', import.meta.url), 'utf8'));
const SEASON_ZERO_FILE_PATTERN = /\.S00E\d+(?:\.|$)/i;
const SEASON_ZERO_CALLS = Object.freeze({ search: ['测试剧'], details: 1, ai: 0, network: 0 });

function indexedEntry(entries, index) {
  assert.ok(Number.isInteger(index) && index >= 0 && index < entries.length, `非法夹具索引 ${index}`);
  return entries[index];
}

function expectedResponse(index) {
  const row = indexedEntry(fixture.responses, index);
  let matches = [];
  if (row !== null) {
    assert.equal(row.length, 6);
    const [animeId, episodeId, titleIndex, episodeTitleIndex, typeIndex, urlIndex] = row;
    matches = [{
      animeId,
      episodeId,
      animeTitle: indexedEntry(fixture.titles, titleIndex),
      episodeTitle: indexedEntry(fixture.episodeTitles, episodeTitleIndex),
      ...indexedEntry(fixture.types, typeIndex),
      ...fixture.matchTemplate,
      url: indexedEntry(fixture.urls, urlIndex)
    }];
  }
  return {
    status: fixture.responseTemplate.status,
    body: { ...fixture.responseTemplate.body, isMatched: row !== null, matches }
  };
}

function isSeasonZeroScenario(scenario) {
  return SEASON_ZERO_FILE_PATTERN.test(scenario.fileName);
}

function expectedUnmatchedResponse() {
  return {
    status: fixture.responseTemplate.status,
    body: { ...fixture.responseTemplate.body, isMatched: false, matches: [] }
  };
}

function validateFixture(scenarios) {
  assert.equal(fixture.schemaVersion, 1);
  assert.equal(fixture.generatorVersion, 1);
  assert.equal(fixture.seed, MATCH_REGRESSION_SEED);
  assert.equal(fixture.caseCount, MATCH_REGRESSION_COUNT);
  assert.equal(scenarios.length, MATCH_REGRESSION_COUNT);
  assert.equal(fixture.baselineCases.length, MATCH_REGRESSION_COUNT);
  assert.equal(fixture.baselineMatchedCount, 1703);
  assert.equal(fixture.baselineCommit, '89a1d178f5f990feef04c2bd042e6b86e7fd4dce');
  assert.equal(fixture.baselineSourceSha256, '329622cde8f7a801eeafdfb6ebdbdead916f33e6205312488f8d990e53a67f95');
  assert.equal(
    createHash('sha256').update(JSON.stringify(scenarios)).digest('hex'),
    fixture.scenariosSha256,
    '固定种子输入矩阵发生漂移；不得直接用当前实现重录旧版本预期'
  );
  assert.deepEqual(createMatchRegressionScenarios(), scenarios);

  let baselineMatched = 0;
  for (const row of fixture.baselineCases) {
    assert.equal(row.length, 2);
    const [responseIndex, callsIndex] = row;
    if (expectedResponse(responseIndex).body.isMatched) baselineMatched++;
    const calls = indexedEntry(fixture.calls, callsIndex);
    assert.equal(calls.network, 0);
  }
  assert.equal(baselineMatched, fixture.baselineMatchedCount);

  const acceptedChanges = new Map();
  for (const row of fixture.acceptedChanges) {
    assert.equal(row.length, 2);
    const [caseIndex, responseIndex] = row;
    assert.equal(acceptedChanges.has(caseIndex), false, `重复变更白名单 ${caseIndex}`);
    const [baselineResponseIndex] = indexedEntry(fixture.baselineCases, caseIndex);
    assert.equal(expectedResponse(baselineResponseIndex).body.isMatched, false);
    assert.equal(expectedResponse(responseIndex).body.isMatched, true);
    acceptedChanges.set(caseIndex, responseIndex);
  }
  assert.equal(acceptedChanges.size, 13);
  const seasonZeroCases = new Set(scenarios.flatMap((scenario, index) => isSeasonZeroScenario(scenario) ? [index] : []));
  for (const caseIndex of seasonZeroCases) {
    assert.equal(acceptedChanges.has(caseIndex), false, `S00 场景不得进入年份补偿白名单 ${caseIndex}`);
  }
  return { acceptedChanges, seasonZeroCases };
}

test('固定种子匹配回归：524 个 S00 负例与其余 2476 个场景', async suite => {
  const scenarios = createMatchRegressionScenarios();
  const { acceptedChanges, seasonZeroCases } = validateFixture(scenarios);
  const previousEnv = process.env;
  const previousGlobals = { ...Globals };
  const previousEnvs = {
    env: Envs.env,
    systemEnvBackup: Envs.systemEnvBackup,
    rawEnvValues: Envs.rawEnvValues,
    originalEnvVars: Envs.originalEnvVars,
    accessedEnvVars: Envs.accessedEnvVars,
    sensitiveKeys: Envs.sensitiveKeys
  };
  suite.after(() => {
    process.env = previousEnv;
    Object.assign(Globals, previousGlobals);
    Object.assign(Envs, previousEnvs);
  });
  process.env = {};
  Envs.systemEnvBackup = null;
  Envs.rawEnvValues = null;
  Envs.originalEnvVars = new Map();
  Envs.accessedEnvVars = new Map();
  Envs.sensitiveKeys = new Set();
  const run = createMatchRegressionRunner(suite, matchAnime);

  let seasonZeroCount = 0;
  let seasonZeroOldMatched = 0;
  let seasonZeroOldUnmatched = 0;
  let seasonZeroOldAiCalls = 0;
  const seasonZeroExpectedResponse = expectedUnmatchedResponse();
  for (const [index, scenario] of scenarios.entries()) {
    const [baselineResponseIndex, callsIndex] = fixture.baselineCases[index];
    if (seasonZeroCases.has(index)) {
      seasonZeroCount++;
      if (expectedResponse(baselineResponseIndex).body.isMatched) seasonZeroOldMatched++;
      else seasonZeroOldUnmatched++;
      seasonZeroOldAiCalls += fixture.calls[callsIndex].ai;
      await suite.test(`case-${String(index).padStart(4, '0')} S00 负例（普通 TV 禁止冒充特别篇） ${scenario.fileName}`, async () => {
        const actual = await run(scenario);
        const reproduction = `seed=${MATCH_REGRESSION_SEED}, caseIndex=${index}, ${JSON.stringify(scenario)}`;
        assert.deepEqual(actual.response, seasonZeroExpectedResponse, `S00 响应回归：${reproduction}`);
        assert.deepEqual(actual.calls, SEASON_ZERO_CALLS, `S00 搜索/详情/AI/网络调用回归：${reproduction}`);
      });
      continue;
    }
    const expected = expectedResponse(acceptedChanges.get(index) ?? baselineResponseIndex);
    const category = acceptedChanges.has(index) ? '允许的年份补偿' : expected.body.isMatched ? '旧命中保持' : '旧未命中保持';
    await suite.test(`case-${String(index).padStart(4, '0')} ${category} ${scenario.fileName}`, async () => {
      const actual = await run(scenario);
      const reproduction = `seed=${MATCH_REGRESSION_SEED}, caseIndex=${index}, ${JSON.stringify(scenario)}`;
      assert.deepEqual(actual.response, expected, `响应回归：${reproduction}`);
      assert.deepEqual(actual.calls, fixture.calls[callsIndex], `搜索/详情/AI/网络调用回归：${reproduction}`);
    });
  }
  assert.deepEqual({
    seasonZeroCount,
    seasonZeroOldMatched,
    seasonZeroOldUnmatched,
    seasonZeroOldAiCalls
  }, {
    seasonZeroCount: 524,
    seasonZeroOldMatched: 426,
    seasonZeroOldUnmatched: 98,
    seasonZeroOldAiCalls: 45
  }, 'S00 场景数量或旧基线分布变化时需同步复核新语义覆盖');
});
