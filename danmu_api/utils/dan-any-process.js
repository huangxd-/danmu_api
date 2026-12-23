import { createLiteClient } from '@dan-uni/dan-any/lite';
import { plugin as detaoluPlugin } from '@dan-uni/dan-any/lite/plugins/detaolu';
import { plugin as transformPlugin } from '@dan-uni/dan-any/lite/plugins/transform';
import { plugin as curationPlugin } from '@dan-uni/dan-any/lite/plugins/curation';
import {
  readSourceTag,
  toLiteRecords,
  fromLiteRecords,
  buildLiteProcessOptions,
} from './dan-any-lite-mapping.js';

const liteClient = createLiteClient().use(detaoluPlugin).use(transformPlugin).use(curationPlugin);
const ALIGN_PLUGIN_ID = 'dan_any.plugin.curation';

export function alignSourcesLite(results, referenceIndex) {
  if (!Array.isArray(results) || results.length === 0) return { results, estimates: [] };
  const batches = results.map(list => toLiteRecords(Array.isArray(list) ? list : []));
  const { batches: alignedBatches, report: estimates } = liteClient.plugin(
    ALIGN_PLUGIN_ID,
    'align',
    { referenceIndex, minMatchRatio: 0.8, offsetThresholdMs: 1000 },
    batches,
  );
  return {
    results: alignedBatches.map((batch, index) => fromLiteRecords(batch, results[index])),
    estimates: estimates ?? [],
  };
}

export function processCommentsLite(comments, envs, context = {}) {
  if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
  const records = toLiteRecords(comments);
  const { records: processed, report } = liteClient.process(
    records,
    buildLiteProcessOptions(envs, context),
  );
  return { comments: fromLiteRecords(processed, comments), report };
}
