// 系统设置页面：清理缓存与收藏控件
// 由原单文件测试 worker.test.js 机械拆分而来，用例名与断言未做改动。

import dotenv from 'dotenv';
dotenv.config();

import test from 'node:test';
import assert from 'node:assert';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { apitestJsContent } from '../../ui/js/apitest.js';
import { pushDanmuJsContent } from '../../ui/js/pushdanmu.js';
import { previewJsContent } from '../../ui/js/preview.js';
import { systemSettingsJsContent } from '../../ui/js/systemsettings.js';
import { mainJsContent } from '../../ui/js/main.js';
import { handleConfig } from '../../apis/system-api.js';
import { Envs } from '../../configs/envs.js';
import { Globals, globals } from '../../configs/globals.js';
import { HTML_TEMPLATE } from '../../ui/template.js';

// 从前端脚本抽取具名函数源码，供前端逻辑用例实例化
function extractFrontendFunction(source, name) {
  const match = source.match(new RegExp(`function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
  return match ? match[0] : null;
}

// 与前端 escapeHtml 保持一致的测试转义实现
function escapeHtmlForTest(value) {
  return String(value)
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

test('ASS dropdowns, content-type parsing and export guard', async () => {
  assert.equal((apitestJsContent.match(/options: \['json', 'xml', 'ass'\]/g) || []).length, 2);
  assert.match(apitestJsContent, /<option value="ass">ASS 字幕<\/option>/);
  assert.match(apitestJsContent, /textContent = result.data/);
  const parse = new Function('return async ' + extractFrontendFunction(apitestJsContent, 'parseDanmuApiResponse'))();
  for (const [contentType, body, format] of [
    ['text/x-ssa; charset=utf-8', '[Script Info]\n', 'text'],
    ['application/xml', '<i/>', 'text'],
    ['application/json', '{"comments":{"segmentList":[]}}', 'json'],
  ]) {
    const result = await parse(new Response(body, { headers: { 'content-type': contentType } }));
    assert.deepEqual(result, { data: format === 'json' ? JSON.parse(body) : body, format });
  }
  const exportSource = 'async ' + extractFrontendFunction(apitestJsContent, 'exportDanmu');
  for (const contentType of ['text/x-ssa; charset=utf-8', 'application/json', 'text/html', '']) {
    const downloads = []; const alerts = []; const requests = [];
    const context = vm.createContext({
      danmuTestState: { currentEpisodeId: 42, currentTitle: '字幕', currentCollectionEpisodeCount: 1 },
      document: { getElementById: () => ({ value: 'ass' }) }, Blob,
      buildApiUrl: path => path, addLog() {}, customAlert: text => alerts.push(text),
      downloadDanmuBlob: (blob, name) => downloads.push({ blob, name }),
      fetch: async url => { requests.push(url); return new Response('[Script Info]', { headers: { 'content-type': contentType } }); },
    });
    vm.runInContext(exportSource, context);
    await context.exportDanmu();
    assert.equal(requests[0], '/api/v2/comment/42?format=ass');
    assert.equal(downloads.length, contentType.startsWith('text/x-ssa') ? 1 : 0);
    if (downloads.length) assert.equal(downloads[0].name, '字幕.ass');
    else assert.match(alerts[0], /导出失败/);
  }
});

test('封面加载失败时切换为内置占位图且有效地址不被改写', () => {
  const fallback = extractFrontendFunction(mainJsContent, 'applyAnimeCoverFallback');
  assert.ok(fallback, '公共封面兜底函数存在');
  const context = vm.createContext({});
  vm.runInContext(fallback, context);

  const image = { dataset: {}, onerror() {}, src: 'https://img.example/cover.jpg' };
  context.applyAnimeCoverFallback(image);
  assert.match(image.src, /^data:image\/svg\+xml;charset=UTF-8,/);
  assert.equal(image.onerror, null);
  assert.equal(image.dataset.coverFallbackApplied, '1');
  const placeholder = image.src;
  context.applyAnimeCoverFallback(image);
  assert.equal(image.src, placeholder);

  const valid = { dataset: {}, onerror() {}, src: 'https://img.example/valid.jpg' };
  assert.equal(valid.src, 'https://img.example/valid.jpg');
  for (const source of [apitestJsContent, pushDanmuJsContent, systemSettingsJsContent]) {
    assert.match(source, /onerror="applyAnimeCoverFallback\(this\)"/);
  }
});

test('ASS configuration is registered in docs, example env and existing preview group', async () => {
  const keys = ['ASS_FONT_NAME', 'ASS_FONT_SIZE', 'ASS_BOLD', 'ASS_RESOLUTION', 'ASS_OUTLINE', 'ASS_LINE_GAP', 'ASS_SIDE_MARGIN', 'ASS_OPACITY', 'ASS_DISPLAY_AREA', 'ASS_TOP_AREA', 'ASS_BOTTOM_IGNORE_RESERVE', 'ASS_SCROLL_DURATION', 'ASS_STATIC_DURATION'];
  const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
  const example = readFileSync(new URL('../../../config/.env.example', import.meta.url), 'utf8');
  for (const source of [readme, example, previewJsContent]) {
    let previous = -1;
    for (const key of keys) {
      const index = source.indexOf(key);
      assert.ok(index > previous, key);
      previous = index;
    }
  }
  Globals.init({ LOG_LEVEL: 'error' });
  const config = await handleConfig().json();
  assert.equal(config.envVarConfig.ASS_FONT_NAME.type, 'combo');
  assert.deepEqual(config.envVarConfig.ASS_FONT_NAME.options, Envs.ASS_FONT_PRESETS);
  assert.equal(config.envVarConfig.ASS_BOLD.type, 'boolean');
  assert.equal(config.envVarConfig.ASS_RESOLUTION.type, 'select');
  assert.deepEqual(config.envVarConfig.ASS_RESOLUTION.options, ['720p', '1080p', '4k']);
  assert.equal(config.envVarConfig.ASS_OUTLINE.type, 'number');
  assert.equal(config.envVarConfig.ASS_OUTLINE.min, 0);
  assert.equal(config.envVarConfig.ASS_OUTLINE.max, 10);
  assert.equal(config.envVarConfig.ASS_LINE_GAP.type, 'number');
  assert.equal(config.envVarConfig.ASS_LINE_GAP.min, 0);
  assert.equal(config.envVarConfig.ASS_LINE_GAP.max, 20);
  assert.equal(config.envVarConfig.ASS_SIDE_MARGIN.type, 'number');
  assert.equal(config.envVarConfig.ASS_SIDE_MARGIN.min, 0);
  assert.equal(config.envVarConfig.ASS_SIDE_MARGIN.max, 20);
  assert.equal(config.envVarConfig.ASS_TOP_AREA.type, 'number');
  assert.equal(config.envVarConfig.ASS_TOP_AREA.min, 0);
  assert.equal(config.envVarConfig.ASS_TOP_AREA.max, 100);
  assert.equal(config.envVarConfig.ASS_BOTTOM_IGNORE_RESERVE.type, 'boolean');
  assert.equal(config.envVarConfig.ASS_STATIC_DURATION.min, 0);
  const item = config.categorizedEnvVars.danmu.find(entry => entry.key === 'ASS_FONT_NAME');
  assert.equal(item.type, 'combo');
  assert.deepEqual(item.options, Envs.ASS_FONT_PRESETS);
});

test('ASS_FONT_NAME renders preset filtering and accepts a custom value', () => {
  const container = {};
  const context = vm.createContext({
    document: {
      body: { dataset: {} }, addEventListener() {},
      getElementById: id => id === 'value-input-container' ? container : id === 'env-form' ? { addEventListener() {} } : null
    },
    window: { addEventListener() {} }, editingCategory: 'danmu',
    uiIcon: () => '', escapeHtml: value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
    previewState: { categorizedVars: {} }
  });
  vm.runInContext(systemSettingsJsContent, context);
  context.renderValueInput({ key: 'ASS_FONT_NAME', type: 'combo', value: 'My Custom Font', options: Envs.ASS_FONT_PRESETS });
  assert.equal(context.getEnvTypeLabel('combo'), '可输入单选');
  assert.match(container.innerHTML, /<input type="text" id="text-value" list="combo-options"[^>]*value="My Custom Font"/);
  assert.match(container.innerHTML, /<datalist id="combo-options">/);
  for (const font of Envs.ASS_FONT_PRESETS) {
    assert.ok(container.innerHTML.includes(`<option value="${font}"></option>`), font);
  }
});

test('按剧匹配规则使用当前配置的来源下拉框，其他映射仍可自由输入', () => {
  const container = {};
  const context = vm.createContext({
    document: {
      body: { dataset: {} }, addEventListener() {},
      getElementById: id => id === 'value-input-container' ? container : id === 'env-form' ? { addEventListener() {} } : null
    },
    window: { addEventListener() {} }, editingCategory: 'match', uiIcon: () => '',
    escapeHtml: value => value.replaceAll('&', '&amp;'), previewState: { categorizedVars: {} }
  });
  vm.runInContext(systemSettingsJsContent, context);
  const item = { key: 'TITLE_PLATFORM_MAP', type: 'map', options: ['first'] };
  context.renderValueInput(item);
  assert.match(container.innerHTML, /<select class="map-input-right"[\s\S]*value="first"/);
  context.previewState.categorizedVars.match = [{ key: item.key, options: ['second&third'] }];
  context.renderValueInput(item);
  assert.match(container.innerHTML, /<option value="second&amp;third">/);
  assert.doesNotMatch(container.innerHTML, /value="first"/);
  context.renderValueInput({ key: 'TITLE_MAPPING_TABLE', type: 'map' });
  assert.match(container.innerHTML, /<input type="text" class="map-input-right"/);
});

test('cache clear UI displays recovery instructions and persistence failures', async () => {
  const start = systemSettingsJsContent.indexOf('async function confirmClearCache()');
  const end = systemSettingsJsContent.indexOf('// 显示重新部署确认模态框', start);
  for (const result of [
    { success: true, restartRequired: true, message: '选中项已清理，请重启恢复其他缓存', clearedItems: { episodeIds: 0 } },
    { success: false, message: '内存已清理，但 file 保存失败；未保存的后端仍保留清理前数据，重启后会重新加载，请重试' }
  ]) {
    const alerts = []; const logs = [];
    const context = vm.createContext({
      document: { querySelectorAll: () => [{ value: 'episodeIds' }] },
      checkDeployPlatformConfig: async () => ({ success: true }),
      customAlert: message => alerts.push(message),
      addLog: (message, level) => logs.push({ message, level }),
      hideClearCacheModal() {}, showLoading() {}, updateLoadingText() {}, hideLoading() {}, setTimeout() {},
      buildApiUrl: () => 'http://localhost/api/cache/clear',
      fetch: async () => ({ json: async () => result })
    });
    vm.runInContext(systemSettingsJsContent.slice(start, end), context);
    await context.confirmClearCache();
    if (result.success) assert.deepEqual(alerts, [result.message]);
    else assert.ok(logs.some(entry => entry.level === 'error' && entry.message.includes(result.message)));
  }
});
test('frontend bundle contains working favorite controls', () => {
      assert.match(HTML_TEMPLATE, /id="manual-favorite-btn"/);
      assert.doesNotMatch(HTML_TEMPLATE, /id="auto-favorite-btn"/);
      assert.match(HTML_TEMPLATE, /id="favorite-panel"/);
      assert.match(HTML_TEMPLATE, /switchDanmuTestTab\('favorite'/);
      assert.match(apitestJsContent, /function favoriteManualSearch\(\)/);
      assert.match(apitestJsContent, /function setManualFavoriteButton/);
      assert.match(apitestJsContent, /取消收藏 · /);
      assert.match(apitestJsContent, /removing \? '\/api\/v2\/favorite\/remove'/);
      assert.match(apitestJsContent, /JSON\.stringify\(\{ keyword \}\)/);
      assert.match(apitestJsContent, /\/api\/v2\/favorite\/refresh/);
      assert.match(apitestJsContent, /\/api\/v2\/favorite\/remove/);
      assert.match(apitestJsContent, /最近刷新时间：/);
      assert.match(apitestJsContent, /确认下载红果合集/);
      assert.match(apitestJsContent, /fetchHongguoCollectionDanmu/);
      assert.match(apitestJsContent, /segmentflag=true/);
      assert.match(apitestJsContent, /currentCollectionEpisodeCount/);
      assert.match(apitestJsContent, /获取全集弹幕（/);
      assert.doesNotMatch(systemSettingsJsContent, /switchCategory\('favorite'\)/);
      assert.match(systemSettingsJsContent, /const isMergeSourcePairs = currentKey === 'MERGE_SOURCE_PAIRS'/);
      // 合并模式只禁止同一合并组内重复，已选源需保持可选取才能组合成合并组
      assert.match(systemSettingsJsContent, /if \(stagingTokens\.has\(value\)\) \{\s*shouldDisable = true;/);
      assert.match(systemSettingsJsContent, /String\(element\.dataset\.value \|\| ''\)\.split\('&'\)/);
      assert.doesNotThrow(() => new Function(apitestJsContent));
      assert.doesNotThrow(() => new Function(systemSettingsJsContent));
      assert.doesNotThrow(() => new Function(previewJsContent));
      assert.match(previewJsContent, /AUTO_MATCH_MAPPING_TABLE/);
      // 连通性测试以表单值随请求提交，避免云部署下未重新部署时取不到新配置
      assert.match(systemSettingsJsContent, /function readLocalEnvValue\(key\)/);
      assert.match(systemSettingsJsContent, /aiBaseUrl: readLocalEnvValue\('AI_BASE_URL'\)/);
      assert.match(systemSettingsJsContent, /aiModel: readLocalEnvValue\('AI_MODEL'\)/);
      assert.match(systemSettingsJsContent, /payload\.aiApiKey = apiKey/);
      assert.match(systemSettingsJsContent, /dandanplayAccount: readLocalEnvValue\('DANDANPLAY_ACCOUNT'\)/);
      assert.match(systemSettingsJsContent, /payload\.dandanplayPassword = password/);
      assert.doesNotMatch(systemSettingsJsContent, /JSON\.stringify\(isMasked \? \{\} : \{ 'aiApiKey': apiKey \}\)/);
      assert.doesNotMatch(systemSettingsJsContent, /JSON\.stringify\(isMasked \? \{\} : \{ 'dandanplayPassword': password \}\)/);
    });

test('系统设置页的环境变量写接口统一携带 ADMIN_TOKEN', () => {
    // 服务端对 /api/env/* 强制要求 ADMIN_TOKEN，前端必须使用 buildApiUrl(path, true)
    assert.match(systemSettingsJsContent, /buildApiUrl\(endpoint, true\)/);
    assert.match(systemSettingsJsContent, /buildApiUrl\('\/api\/env\/set', true\)/);
    assert.match(systemSettingsJsContent, /buildApiUrl\('\/api\/env\/add', true\)/);
    assert.match(systemSettingsJsContent, /buildApiUrl\('\/api\/env\/del', true\)/);
    // 不应残留不带 admin token 的调用
    assert.doesNotMatch(systemSettingsJsContent, /buildApiUrl\('\/api\/env\/(?:set|add|del)'\)/);
    // 401 时给出统一提示且不再回落 add 接口
    assert.match(systemSettingsJsContent, /function isAdminAuthError\(status, result\)/);
    assert.match(systemSettingsJsContent, /alertAdminTokenRequired\(\)/);
});

test('系统设置页的环境变量按配置声明顺序排列', () => {
  const source = extractFrontendFunction(mainJsContent, 'orderEnvKeysByDeclaration');
  assert.ok(source, '前端包含按声明顺序排列配置项的辅助函数');
  const orderKeys = new Function(`${source}; return orderEnvKeysByDeclaration;`)();

  // 运行时读取顺序与声明顺序不同时，按声明顺序展示
  assert.deepStrictEqual(
    orderKeys(['MERGE_SOURCE_PAIRS', 'SOURCE_ORDER', 'CUSTOM_MERGE_RULES'], ['SOURCE_ORDER', 'MERGE_SOURCE_PAIRS', 'CUSTOM_MERGE_RULES']),
    ['SOURCE_ORDER', 'MERGE_SOURCE_PAIRS', 'CUSTOM_MERGE_RULES'],
    '源配置按声明顺序展示'
  );
  // 未在声明表中登记的变量追加在末尾，不丢失
  assert.deepStrictEqual(
    orderKeys(['RUNTIME_ONLY', 'TOKEN'], ['TOKEN']),
    ['TOKEN', 'RUNTIME_ONLY'],
    '未登记的变量追加在声明项之后'
  );
  // 声明表中未出现在运行时的变量不占位
  assert.deepStrictEqual(
    orderKeys(['TOKEN'], ['SOURCE_ORDER', 'TOKEN']),
    ['TOKEN'],
    '未加载的声明项不占位'
  );
});

test('配置目录的声明顺序与预览页分组顺序一致', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  new Envs();
  const declared = Object.keys(globals.envVarConfig || {});
  assert.ok(declared.length > 0, '配置目录可用');

  const groups = previewJsContent.match(/const previewGroupDefinitions = (\{[\s\S]*?\n\});/);
  assert.ok(groups, '预览页包含分组定义');
  const definitions = new Function(`return ${groups[1]};`)();

  for (const [category, items] of Object.entries(definitions)) {
    const previewKeys = items.flatMap(item => item.keys).filter(key => globals.envVarConfig[key]);
    const declaredKeys = declared.filter(key => globals.envVarConfig[key]?.category === category);
    assert.deepStrictEqual(declaredKeys, previewKeys, `${category} 分类的声明顺序与预览页分组顺序一致`);
  }
});

test('系统设置页按声明顺序把环境变量归入分类', () => {
  Globals.init({ LOG_LEVEL: 'error' });
  new Envs();
  const orderSource = extractFrontendFunction(mainJsContent, 'orderEnvKeysByDeclaration');
  const groupSource = extractFrontendFunction(mainJsContent, 'groupEnvVarsByCategory');
  assert.ok(orderSource && groupSource, '前端包含排序与分组函数');
  const group = new Function(`${orderSource}\n${groupSource}; return groupEnvVarsByCategory;`)();

  const originalEnvVars = Object.fromEntries([...Envs.originalEnvVars]);
  const categorized = group(originalEnvVars, globals.envVarConfig);

  assert.deepStrictEqual(
    categorized.source.map(item => item.key).slice(0, 4),
    ['SOURCE_ORDER', 'SOURCE_CHANNELS', 'MERGE_SOURCE_PAIRS', 'CUSTOM_MERGE_RULES'],
    '源配置按声明顺序排列'
  );
  const token = categorized.api.find(item => item.key === 'TOKEN');
  assert.strictEqual(typeof token?.type, 'string', '分类项携带控件类型');
  assert.strictEqual(typeof token?.description, 'string', '分类项携带说明');
  assert.ok(Array.isArray(token?.options), '分类项携带选项数组');

  const extra = group({ UNKNOWN_KEY: 'x' }, globals.envVarConfig);
  assert.strictEqual(extra.system[0].key, 'UNKNOWN_KEY', '未登记的变量归入系统分类');
  assert.strictEqual(extra.system[0].description, '未分类配置项', '未登记变量使用默认说明');
});

test('系统设置选择类控件对标签正文进行 HTML 转义', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const container = {};
  const context = vm.createContext({
    document: {
      body: { dataset: {} }, addEventListener() {},
      getElementById: id => id === 'value-input-container' ? container : id === 'env-form' ? { addEventListener() {} } : null,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {} }, editingCategory: 'api', setTimeout() {},
    uiIcon: () => '', escapeHtml: escapeHtmlForTest,
    previewState: { categorizedVars: {} },
  });
  vm.runInContext(systemSettingsJsContent, context);

  context.renderValueInput({ key: 'API_TEST_SELECT', type: 'select', value: 'safe', options: [payload, 'safe'] });
  assert.doesNotMatch(container.innerHTML, /<img\b/, '单选标签正文不得注入标签');
  assert.match(container.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/, '标签正文保留可见文本');

  context.renderValueInput({ key: 'API_TEST_MULTI', type: 'multi-select', value: 'safe', options: [payload, 'safe'] });
  assert.doesNotMatch(container.innerHTML, /<img\b/, '多选可选项不得注入标签');
  assert.match(container.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/, '多选标签正文保留可见文本');
});

test('系统设置选项编辑后重新渲染的标签正文同样转义', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const tagSelector = {};
  const availableTags = {};
  const context = vm.createContext({
    document: {
      body: { dataset: {} }, addEventListener() {},
      getElementById: id => id === 'select-options' ? { value: `${payload},safe` }
        : id === 'multi-options' ? { value: payload }
        : id === 'tag-selector' ? tagSelector
        : id === 'available-tags' ? availableTags
        : id === 'env-form' ? { addEventListener() {} } : null,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {} }, editingKeyName: '', escapeHtml: escapeHtmlForTest,
  });
  vm.runInContext(systemSettingsJsContent, context);

  context.updateTagOptions();
  assert.doesNotMatch(tagSelector.innerHTML, /<img\b/, '更新单选项后不得注入标签');
  assert.match(tagSelector.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);

  context.updateMultiOptions();
  assert.doesNotMatch(availableTags.innerHTML, /<img\b/, '更新多选项后不得注入标签');
  assert.match(availableTags.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('系统设置合并暂存区渲染同样转义标签正文', () => {
  const payload = '<img src=x onerror=alert(1)>';
  const confirmBtn = { disabled: false };
  const inserted = [];
  const container = {
    firstChild: confirmBtn,
    querySelector: () => confirmBtn,
    removeChild() {},
    insertBefore(el) { inserted.push(el); },
    querySelectorAll: () => [],
  };
  const tagEl = { dataset: {}, innerHTML: '' };
  const context = vm.createContext({
    document: {
      body: { dataset: {} }, addEventListener() {},
      getElementById: id => id === 'staging-area' ? container : id === 'env-form' ? { addEventListener() {} } : null,
      createElement: () => tagEl,
      querySelectorAll: () => [],
    },
    window: { addEventListener() {} }, editingKeyName: '', setTimeout() {},
    uiIcon: () => '',
    escapeHtml: escapeHtmlForTest,
  });
  vm.runInContext(systemSettingsJsContent, context);
  vm.runInContext(`stagingTags = [${JSON.stringify(payload)}];`, context);
  context.renderStagingArea();
  assert.ok(inserted.includes(tagEl), '暂存标签应插入容器');
  assert.doesNotMatch(tagEl.innerHTML, /<img\b/, '暂存标签正文不得注入标签');
  assert.match(tagEl.innerHTML, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.strictEqual(confirmBtn.disabled, false, '有暂存标签时确认按钮可用');
});
