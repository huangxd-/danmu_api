import { processLiteWithReportSync, alignBatchesLiteSync, timelineLiteSync } from '@dan-uni/dan-any/lite/plugins/all';
import { base64ToBytes, createHmacSha256 } from '../danmu_api/utils/codec-util.js';

const ZERO_WIDTH = ['\u200B', '\u200C', '\u200D', '\u2060'];
const FRAME = [0, 3, 0, 1].map(i => ZERO_WIDTH[i]).join('');

function hmacBytes(secret, message) {
  return base64ToBytes(createHmacSha256(secret, message));
}
function hex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}
function decodeZeroWidth(source) {
  const bytes = [];
  for (let i = 0; i < source.length; i += 4) {
    let byte = 0;
    for (let j = 0; j < 4; j++) {
      const idx = ZERO_WIDTH.indexOf(source[i + j]);
      if (idx < 0) return null;
      byte = (byte << 2) | idx;
    }
    bytes.push(byte);
  }
  return bytes;
}

export function convertScriptTextLiteSync(text, options = {}) {
  const [rec] = processLiteWithReportSync([{
    id: '0', positionMs: 0, placement: 1, colorRgb: 16777215, gradEndRgb: -1,
    likeCount: -1, fontSize: 25, opacity: -1, sendTime: 0, author: '', text: String(text ?? ''),
  }], {
    scriptConvert: options.direction,
    scriptConvertCustom: options.customEntries,
    dedupe: false,
    sortByPosition: false,
  }).records;
  return rec?.text ?? '';
}

export function injectWatermarkLiteSync(input, options) {
  return processLiteWithReportSync(input, options);
}
export const timelineLite = timelineLiteSync;
export { timelineLiteSync };
export const alignBatchesLite = alignBatchesLiteSync;

export function stripWatermarkLiteSync(input) {
  const strip = rec => ({ ...rec, text: String(rec?.text ?? '').replace(/[\u200B\u200C\u200D\u2060]/g, '') });
  return Array.isArray(input) ? input.map(strip) : strip(input);
}

export function verifyWatermarkLiteSync(input, secret, expectedResourceKey) {
  const records = Array.isArray(input) ? input : [input];
  const matches = [];
  let invalidSignatureCount = 0;
  for (const rec of records) {
    const text = String(rec?.text ?? '');
    let cursor = text.indexOf(FRAME);
    let sawInvalid = false;
    while (cursor !== -1) {
      const encoded = text.slice(cursor + FRAME.length, cursor + FRAME.length + 72);
      const bytes = encoded.length === 72 ? decodeZeroWidth(encoded) : null;
      if (!bytes || bytes.length !== 18 || bytes[0] !== 1) {
        cursor = text.indexOf(FRAME, cursor + FRAME.length);
        continue;
      }
      const body = bytes.slice(0, 13);
      const expectedMac = hmacBytes(secret, `danmu-watermark:mac:${hex(body)}`).slice(0, 5);
      if (hex(bytes.slice(13)) !== hex(expectedMac)) {
        sawInvalid = true;
        cursor = text.indexOf(FRAME, cursor + FRAME.length);
        continue;
      }
      const resourceHash = hex(body.slice(7, 11));
      const expectedResource = expectedResourceKey
        ? hex(hmacBytes(secret, `danmu-watermark:resource:${expectedResourceKey}`).slice(0, 4))
        : null;
      matches.push({
        recordId: String(rec?.id ?? ''),
        deploymentTag: hex(body.slice(1, 3)),
        resourceHash,
        resourceMatched: expectedResource === null ? null : resourceHash === expectedResource,
        timestampMinutes: (((body[3] << 24) | (body[4] << 16) | (body[5] << 8) | body[6]) >>> 0),
      });
      break;
    }
    if (sawInvalid) invalidSignatureCount++;
  }
  return { scannedCount: records.length, validCount: matches.length, invalidSignatureCount, matches };
}
