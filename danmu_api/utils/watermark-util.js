import { globals } from '../configs/globals.js';
import { base64ToBytes, createHmacSha256 } from './codec-util.js';
import { log } from './log-util.js';

const ZERO_WIDTH_CHARS = ['\u200B', '\u200C', '\u200D', '\u2060'];
const PAYLOAD_VERSION = 1;
const PAYLOAD_BODY_BYTES = 13;
const PAYLOAD_MAC_BYTES = 5;
const PAYLOAD_BYTES = PAYLOAD_BODY_BYTES + PAYLOAD_MAC_BYTES;
const PAYLOAD_ZERO_WIDTH_LENGTH = PAYLOAD_BYTES * 4;
const FRAME_CHARS = [0, 3, 0, 1];
const DEFAULT_INTERVAL_SECONDS = 300;
const MIN_INTERVAL_SECONDS = 30;
const MAX_INTERVAL_SECONDS = 1800;
const MIN_TEXT_CODE_POINTS = 2;
const MAX_TEXT_CODE_POINTS = 60;
const FIRST_WATERMARK_SECONDS = 5;
const MAX_WATERMARKS_PER_RESPONSE = 200;
const warnedConfigReasons = new Set();

function warnOnce(reason, message) {
  if (warnedConfigReasons.has(reason)) return;
  warnedConfigReasons.add(reason);
  log('warn', message);
}

function parseInterval(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_INTERVAL_SECONDS;
  return Math.min(MAX_INTERVAL_SECONDS, Math.max(MIN_INTERVAL_SECONDS, Math.round(parsed)));
}

function sanitizeWatermarkText(value) {
  return String(value ?? '')
    .replace(/[\u200B-\u200D\u2060]/g, '')
    .replace(/[\x00-\x1F\x7F]/g, ' ')
    .trim();
}

export function resolveWatermarkConfig(envs = globals.envs) {
  const rawText = sanitizeWatermarkText(envs?.danmuWatermarkText);
  if (!rawText) {
    return { enabled: false, reason: 'empty-text' };
  }

  let codePoints = Array.from(rawText);
  if (codePoints.length < MIN_TEXT_CODE_POINTS) {
    warnOnce('short-text', '[system] [watermark] DANMU_WATERMARK_TEXT must contain at least 2 characters; watermark disabled');
    return { enabled: false, reason: 'short-text' };
  }
  if (codePoints.length > MAX_TEXT_CODE_POINTS) {
    codePoints = codePoints.slice(0, MAX_TEXT_CODE_POINTS);
    warnOnce('long-text', `[system] [watermark] DANMU_WATERMARK_TEXT is limited to ${MAX_TEXT_CODE_POINTS} characters`);
  }

  const secret = String(envs?.danmuWatermarkSecret ?? '').trim();
  if (!secret) {
    warnOnce('missing-secret', '[system] [watermark] DANMU_WATERMARK_SECRET is empty; visible watermark enabled without a trace signature');
  } else if (secret.length < 16) {
    warnOnce('short-secret', '[system] [watermark] DANMU_WATERMARK_SECRET should be at least 16 characters for reliable trace verification');
  }

  return {
    enabled: true,
    text: codePoints.join(''),
    secret,
    intervalSeconds: parseInterval(envs?.danmuWatermarkInterval),
  };
}

function hmacBytes(secret, message) {
  return base64ToBytes(createHmacSha256(secret, message));
}

function bytesToHex(bytes) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function writeUInt32BE(target, offset, value) {
  target[offset] = (value >>> 24) & 0xFF;
  target[offset + 1] = (value >>> 16) & 0xFF;
  target[offset + 2] = (value >>> 8) & 0xFF;
  target[offset + 3] = value & 0xFF;
}

function readUInt32BE(source, offset) {
  return (
    (source[offset] << 24)
    | (source[offset + 1] << 16)
    | (source[offset + 2] << 8)
    | source[offset + 3]
  ) >>> 0;
}

function createRandom(seed) {
  let state = (seed >>> 0) || 0x9E3779B9;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

function freshNonce() {
  const bytes = new Uint8Array(2);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    const fallback = Date.now() ^ Math.floor(Math.random() * 0x100000000);
    bytes[0] = (fallback >>> 8) & 0xFF;
    bytes[1] = fallback & 0xFF;
  }
  return [bytes[0], bytes[1]];
}

function encodeZeroWidth(bytes) {
  let output = FRAME_CHARS.map(index => ZERO_WIDTH_CHARS[index]).join('');
  for (const byte of bytes) {
    output += ZERO_WIDTH_CHARS[(byte >>> 6) & 0x03];
    output += ZERO_WIDTH_CHARS[(byte >>> 4) & 0x03];
    output += ZERO_WIDTH_CHARS[(byte >>> 2) & 0x03];
    output += ZERO_WIDTH_CHARS[byte & 0x03];
  }
  return output;
}

function decodeZeroWidth(source) {
  const bytes = [];
  for (let index = 0; index < source.length; index += 4) {
    let byte = 0;
    for (let bit = 0; bit < 4; bit++) {
      const charIndex = ZERO_WIDTH_CHARS.indexOf(source[index + bit]);
      if (charIndex < 0) return null;
      byte = (byte << 2) | charIndex;
    }
    bytes.push(byte);
  }
  return bytes;
}

function buildPayload(secret, resourceKey, now, nonce) {
  if (!secret) return '';
  const deploymentTag = hmacBytes(secret, 'danmu-watermark:deployment').slice(0, 2);
  const resourceHash = hmacBytes(secret, `danmu-watermark:resource:${resourceKey}`).slice(0, 4);
  const timestampMinutes = Math.floor(now / 60000) >>> 0;
  const body = [PAYLOAD_VERSION, ...deploymentTag, 0, 0, 0, 0, ...resourceHash, nonce[0], nonce[1]];
  writeUInt32BE(body, 3, timestampMinutes);
  const mac = hmacBytes(secret, `danmu-watermark:mac:${bytesToHex(body)}`).slice(0, PAYLOAD_MAC_BYTES);
  return encodeZeroWidth([...body, ...mac]);
}

function obfuscateText(text, random) {
  const codePoints = Array.from(text);
  return codePoints
    .map((char, index) => {
      if (index === codePoints.length - 1) return char;
      return char + ZERO_WIDTH_CHARS[Math.floor(random() * ZERO_WIDTH_CHARS.length)];
    })
    .join('');
}

function commentTime(comment) {
  const explicit = Number(comment?.t);
  if (Number.isFinite(explicit) && explicit >= 0) return explicit;
  const parsed = parseFloat(String(comment?.p ?? '').split(',')[0]);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function createWatermarkSchedule(maxTime, intervalSeconds, random) {
  const targets = [FIRST_WATERMARK_SECONDS];
  let target = FIRST_WATERMARK_SECONDS;
  while (target + intervalSeconds <= maxTime && targets.length < MAX_WATERMARKS_PER_RESPONSE) {
    const jitter = (random() * 0.4 - 0.2) * intervalSeconds;
    target += intervalSeconds + jitter;
    if (target < FIRST_WATERMARK_SECONDS || target > maxTime) break;
    targets.push(target);
  }
  return targets;
}

export function stripWatermarkZeroWidth(text) {
  return String(text ?? '').replace(/[\u200B-\u200D\u2060]/g, '');
}

export function applyDanmuWatermarks(danmuData, context = {}, options = {}) {
  const envs = options.envs ?? globals.envs;
  const config = resolveWatermarkConfig(envs);
  if (!config.enabled || !Array.isArray(danmuData?.comments) || danmuData.comments.length === 0) {
    return danmuData;
  }

  const comments = danmuData.comments.map(comment => (
    comment && typeof comment === 'object' ? { ...comment } : comment
  ));
  const timed = comments
    .map((comment, index) => ({ comment, index, time: commentTime(comment) }))
    .filter(item => item.time !== null && typeof item.comment?.m === 'string' && item.comment.m.length > 0)
    .sort((a, b) => a.time - b.time || a.index - b.index);
  if (timed.length === 0) return danmuData;

  const nonce = Array.isArray(options.nonce) && options.nonce.length >= 2
    ? [Number(options.nonce[0]) & 0xFF, Number(options.nonce[1]) & 0xFF]
    : freshNonce();
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const random = createRandom(((nonce[0] << 8) | nonce[1]) ^ (now >>> 0));
  const maxTime = timed[timed.length - 1].time;
  const schedule = createWatermarkSchedule(maxTime, config.intervalSeconds, random);
  const payload = buildPayload(config.secret, String(context.resourceKey ?? 'unknown'), now, nonce);
  const usedIndexes = new Set();
  let injected = 0;

  for (const target of schedule) {
    const candidate = timed.find(item => !usedIndexes.has(item.index) && item.time >= target)
      || (injected === 0 ? timed.find(item => !usedIndexes.has(item.index)) : null);
    if (!candidate) continue;

    usedIndexes.add(candidate.index);
    const visible = obfuscateText(config.text, random);
    const prefix = random() < 0.5;
    const original = candidate.comment.m;
    comments[candidate.index] = {
      ...candidate.comment,
      m: prefix
        ? `${visible}${payload} ${original}`
        : `${original} ${visible}${payload}`,
    };
    injected++;
  }

  if (injected === 0) return danmuData;
  log('info', `[system] [watermark] Injected ${injected} visible watermark${injected === 1 ? '' : 's'}${payload ? ' with trace signatures' : ''}`);
  return { ...danmuData, comments };
}

export function decodeDanmuWatermark(text, secret, options = {}) {
  const source = String(text ?? '');
  const key = String(secret ?? '').trim();
  if (!key) return { valid: false, reason: 'missing-secret' };

  const frame = FRAME_CHARS.map(index => ZERO_WIDTH_CHARS[index]).join('');
  let cursor = source.indexOf(frame);
  let sawInvalidSignature = false;
  while (cursor !== -1) {
    const encoded = source.slice(cursor + frame.length, cursor + frame.length + PAYLOAD_ZERO_WIDTH_LENGTH);
    const bytes = encoded.length === PAYLOAD_ZERO_WIDTH_LENGTH ? decodeZeroWidth(encoded) : null;
    if (!bytes || bytes.length !== PAYLOAD_BYTES || bytes[0] !== PAYLOAD_VERSION) {
      cursor = source.indexOf(frame, cursor + frame.length);
      continue;
    }

    const body = bytes.slice(0, PAYLOAD_BODY_BYTES);
    const suppliedMac = bytes.slice(PAYLOAD_BODY_BYTES);
    const expectedMac = hmacBytes(key, `danmu-watermark:mac:${bytesToHex(body)}`).slice(0, PAYLOAD_MAC_BYTES);
    if (bytesToHex(suppliedMac) !== bytesToHex(expectedMac)) {
      sawInvalidSignature = true;
      cursor = source.indexOf(frame, cursor + frame.length);
      continue;
    }

    const timestampMinutes = readUInt32BE(body, 3);
    const resourceHash = bytesToHex(body.slice(7, 11));
    const expectedResourceHash = options.resourceKey
      ? bytesToHex(hmacBytes(key, `danmu-watermark:resource:${options.resourceKey}`).slice(0, 4))
      : null;
    return {
      valid: true,
      deploymentTag: bytesToHex(body.slice(1, 3)),
      resourceHash,
      resourceMatched: expectedResourceHash === null ? null : resourceHash === expectedResourceHash,
      timestamp: new Date(timestampMinutes * 60000).toISOString(),
    };
  }

  return { valid: false, reason: sawInvalidSignature ? 'invalid-signature' : 'signature-not-found' };
}

export const watermarkInternals = {
  ZERO_WIDTH_CHARS,
  PAYLOAD_BYTES,
  PAYLOAD_ZERO_WIDTH_LENGTH,
  DEFAULT_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  MAX_INTERVAL_SECONDS,
};
