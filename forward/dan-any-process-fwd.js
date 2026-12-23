import { alignBatchesLiteSync, processLiteWithReportSync } from '@dan-uni/dan-any/lite';
import {
  toLiteRecords,
  fromLiteRecords,
  buildLiteProcessOptions,
} from './dan-any-lite-mapping.js';

export function alignSourcesLite(results, referenceIndex) {
  if (!Array.isArray(results) || results.length === 0) return { results, estimates: [] };
  const batches = results.map(list => toLiteRecords(Array.isArray(list) ? list : []));
  const { batches: alignedBatches, report: estimates } = alignBatchesLiteSync(batches, {
    referenceIndex,
    minMatchRatio: 0.8,
    offsetThresholdMs: 1000,
  });
  return {
    results: alignedBatches.map((batch, index) => fromLiteRecords(batch, results[index])),
    estimates: estimates ?? [],
  };
}

export function processCommentsLite(comments, envs, context = {}) {
  if (!Array.isArray(comments) || comments.length === 0) return { comments, report: null };
  const records = toLiteRecords(comments);
  const { records: processed, report } = processLiteWithReportSync(records, buildLiteProcessOptions(envs, context));
  return { comments: fromLiteRecords(processed, comments), report };
}
