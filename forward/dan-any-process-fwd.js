import { createLiteClient } from '@dan-uni/dan-any/lite';
import { plugin as detaoluPlugin } from '@dan-uni/dan-any/lite/plugins/detaolu';
import { plugin as transformPlugin } from '@dan-uni/dan-any/lite/plugins/transform';
import { plugin as curationPlugin } from '@dan-uni/dan-any/lite/plugins/curation';
import { exporter as ddplayExporter } from '@dan-uni/dan-any/lite/adapters/ddplay/json';
import {
  toLiteRecords,
  fromLiteRecords,
  buildLiteProcessOptions,
} from './dan-any-lite-mapping.js';

const liteClient = createLiteClient().use(detaoluPlugin).use(transformPlugin).use(curationPlugin).use(ddplayExporter);

export function alignSourcesLite(results, referenceIndex, options = {}) {
  if (!Array.isArray(results) || results.length === 0) return { results, estimates: [] };
  const batches = results.map(list => toLiteRecords(Array.isArray(list) ? list : []));
  const { report: estimates } = liteClient.plugin(
    'dan_any.plugin.curation',
    'align',
    {
      referenceIndex,
      minMatchRatio: options.minMatchRatio ?? 0.8,
      minEffectiveRatio: options.minEffectiveRatio ?? options.minMatchRatio ?? 0.8,
      minConsensusRatio: options.minConsensusRatio ?? options.minMatchRatio ?? 0.8,
      offsetThresholdMs: options.offsetThresholdMs ?? 1000,
    },
    batches,
  );
  return {
    results,
    estimates: estimates ?? [],
  };
}

export function processCommentsLite(comments, envs, context = {}) {
  if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
  const records = toLiteRecords(comments);
  const options = buildLiteProcessOptions(envs, context);
  const { records: processed, report } = liteClient.process(records, options);
  return { comments: fromLiteRecords(processed, comments, { colorMode: options.colorMode }), report };
}
