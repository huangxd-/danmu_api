import { convertScriptTextLiteSync } from '@dan-uni/dan-any/lite/plugins/script-convert';

const TRADITIONAL_CUSTOM = [{ from: '面条', to: '面條' }];

export function traditionalized(value) {
  if (value === null || value === undefined) throw new TypeError('Cannot convert null or undefined');
  if (typeof value !== 'string') return '';
  return convertScriptTextLiteSync(value, { direction: 'traditional', customEntries: TRADITIONAL_CUSTOM });
}

export function simplized(value) {
  if (value === null || value === undefined) throw new TypeError('Cannot convert null or undefined');
  if (typeof value !== 'string') return '';
  return convertScriptTextLiteSync(value, { direction: 'simplified' });
}

export function isNonChinese(value) {
  return !/[\u4e00-\u9fff]/.test(String(value));
}
