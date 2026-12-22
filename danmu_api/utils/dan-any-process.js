import { alignBatchesLiteSync, convertScriptTextLiteSync, processLiteWithReportSync } from '@dan-uni/dan-any/lite';

const SCRIPT_CUSTOM_ENTRIES = {
  simplified: [{ from: '記憶體', to: '记忆体' }, { from: '記憶', to: '记忆' }],
  traditional: [{ from: '里', to: '裡' }],
};

export function convertDanmuScriptText(text, direction) {
  return convertScriptTextLiteSync(text, {
    direction,
    customEntries: SCRIPT_CUSTOM_ENTRIES[direction] ?? [],
  });
}

const LOW_THRESHOLD_TAGS = ['hanjutv', 'sohu', 'bilibili1', 'migu'];

export function readPosition(comment) {
  if (Number.isFinite(Number(comment?.t))) return Number(comment.t);
  const parsed = parseFloat(String(comment?.p ?? '').split(',')[0]);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function readMode(comment) {
  const mode = Number(String(comment?.p ?? '').split(',')[1]);
  return Number.isFinite(mode) ? mode : 1;
}

function readColor(comment) {
  const parts = String(comment?.p ?? '').split(',');
  const color = Number(parts[2]);
  return Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;
}

export function readSourceTag(comment) {
  return String(comment?.p ?? '').split(',')[3]?.replace(/^\[|\]$/g, '') ?? '';
}

function readGradientEnd(comment) {
  const raw = String(comment?.color_v2 ?? '');
  if (!raw.includes(',')) return -1;
  const end = Number(raw.split(',').at(-1));
  return Number.isInteger(end) && end >= 0 && end <= 0xFFFFFF ? end : -1;
}

export function toLiteRecords(comments) {
  return comments.map((comment, index) => ({
    id: String(comment?.cid ?? index + 1),
    positionMs: Math.max(0, Math.round(readPosition(comment) * 1000)),
    placement: readMode(comment) === 4 ? 4 : readMode(comment) === 5 ? 3 : readMode(comment) === 6 ? 2 : 1,
    colorRgb: readColor(comment),
    gradEndRgb: readGradientEnd(comment),
    likeCount: Number.isFinite(comment?.like) && comment.like >= 0 ? Math.trunc(comment.like) : -1,
    fontSize: 25,
    opacity: -1,
    sendTime: 0,
    author: '',
    text: String(comment?.m ?? ''),
    ...(readSourceTag(comment) ? { sourceTag: readSourceTag(comment) } : {}),
  }));
}

export function fromLiteRecords(records, originals) {
  const byId = new Map(originals.map((comment, index) => [String(comment?.cid ?? index + 1), comment]));
  return records.map(record => {
    const original = byId.get(record.id) ?? {};
    const mode = record.placement === 4 ? 4 : record.placement === 3 ? 5 : record.placement === 2 ? 6 : 1;
    const tag = record.sourceTag ? `,[${record.sourceTag}]` : '';
    const result = {
      ...original,
      p: `${(record.positionMs / 1000).toFixed(2)},${mode},${record.colorRgb}${tag}`,
      m: record.text,
      t: record.positionMs / 1000,
      ...(Object.hasOwn(original, 'progress') ? { progress: Math.round(record.positionMs) } : {}),
    };
    delete result.like;
    if (record.gradEndRgb >= 0) result.color_v2 = `${record.colorRgb},${record.gradEndRgb}`;
    else delete result.color_v2;
    return result;
  });
}

function parseColorPool(raw) {
  const text = typeof raw === 'string' ? raw : '';
  const colors = text.split(',').map(value => parseInt(value.trim(), 10))
    .filter(value => Number.isFinite(value) && value >= 0 && value <= 0xFFFFFF);
  return colors.length > 0 ? colors : [0xFFFFFF];
}

export function buildLiteProcessOptions(envs, { isMultiSource = false } = {}) {
  const groupMinute = Number(envs.groupMinute ?? 0);
  const gradientRaw = String(envs.gradientColors ?? '');
  const gradientKey = gradientRaw.trim().toLowerCase();
  const namedSkins = ['bilibili', 'sweet', 'cyber', 'sunset', 'ocean', 'mint', 'rainbow'];
  const gradientColors = gradientRaw.split(',').map(value => parseInt(value.trim(), 10))
    .filter(value => Number.isFinite(value) && value >= 0 && value <= 0xFFFFFF);

  const platformHotThresholds = {};
  for (const tag of LOW_THRESHOLD_TAGS) platformHotThresholds[tag] = 100;

  const options = {
    blockedWords: String(envs.blockedWords ?? ''),
    blacklistSampleLimit: 3,
    dedupe: groupMinute > 0 || isMultiSource,
    sortByPosition: true,
    groupBucketMs: groupMinute > 0 ? groupMinute * 60000 : 0,
    timePointToleranceMs: isMultiSource ? 10 : 0,
    crossMode: true,
    stripCountSuffix: true,
    appendCountSuffix: true,
    normalizeByDistinctSources: true,
    aggregateLikes: true,
    inheritGradient: true,
    likeBadgeEnabled: envs.likeSwitch !== false,
    likeMinDisplay: 5,
    likeHotThreshold: 1000,
    likePlatformHotThresholds: platformHotThresholds,
    likeNormalIcon: '️♡',
    likeHotIcon: '🔥',
    likeSeparator: '\u200A',
    likeCompact: true,
    maxRecords: Number(envs.danmuLimit ?? 0) > 0 ? Number(envs.danmuLimit) * 1000 : 0,
  };

  if (envs.convertTopBottomToScroll) options.foldTopBottom = true;
  if (envs.convertColor === 'white') {
    options.colorMode = 'reset';
    options.resetColorRgb = 0xFFFFFF;
  } else if (envs.convertColor === 'color') {
    options.colorMode = 'palette';
    options.colorPool = parseColorPool(envs.colorPool);
    options.gradientChance = Math.min(Math.max(Number(envs.gradientChance ?? 0), 0), 100) / 100;
    options.gradientCycleMs = 60000;
    if (namedSkins.includes(gradientKey)) options.gradientSkin = gradientKey;
    else if (gradientColors.length >= 2) options.gradientColors = gradientColors;
  }

  return options;
}

export function alignSourcesLite(results, referenceIndex) {
  if (!Array.isArray(results) || results.length === 0) return { results, estimates: [] };
  const batches = results.map(list => toLiteRecords(Array.isArray(list) ? list : []));
  const { batches: aligned, estimates } = alignBatchesLiteSync(batches, {
    referenceIndex,
    minMatchRatio: 0.8,
    offsetThresholdMs: 1000,
  });
  return {
    results: aligned.map((batch, index) => fromLiteRecords(batch, results[index])),
    estimates,
  };
}

export function processCommentsLite(comments, envs, context = {}) {
  if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
  const records = toLiteRecords(comments);
  const { records: processed, report } = processLiteWithReportSync(
    records,
    buildLiteProcessOptions(envs, context),
  );
  return { comments: fromLiteRecords(processed, comments), report };
}
