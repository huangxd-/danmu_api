import { createLiteClient } from '@dan-uni/dan-any/lite';
import { component } from '@dan-uni/dan-any/lite/adapters/danuni/v3-bundle';
import { commentsToLiteRecords } from './dan-any-shared.js';
import { base64ToBytes } from './codec-util.js';

const adapterId = component.find(entry => entry.kind === 'adapter').id;
const client = createLiteClient().use(component);

export function encodeCachedComments(comments) {
  const records = [];
  const legacy = comments.map((comment, index) => {
    if (typeof comment?.m !== 'string' || !comment.m || /[\uD800-\uDFFF]/u.test(comment.m)) {
      return [comment];
    }
    const [record] = commentsToLiteRecords([comment]);
    if (!record) return [comment];
    const { m, ...fields } = comment;
    // Keep the legacy wire fields, including source tags and exact time/color values.
    const key = String(index + 1);
    records.push({ ...record, id: key });
    return [fields, key];
  });
  if (!records.length) return null;
  return { bundle: client.export(records, adapterId), legacy };
}

export function decodeCachedComments(bundle, legacy) {
  if (!Array.isArray(legacy)) return null;
  try {
    const bytes = typeof bundle === 'string' ? base64ToBytes(bundle) : bundle;
    const texts = new Map(client.import(bytes, adapterId).map(record => [record.id, record.text]));
    const comments = [];
    for (const [fields, key] of legacy) {
      if (key === undefined) comments.push(fields);
      else if (!texts.has(key)) return null;
      else comments.push({ ...fields, m: texts.get(key) });
    }
    return comments;
  } catch {
    return null;
  }
}
