import { globals } from '../configs/globals.js';
import { processLiteSync, stripWatermarkLiteSync, verifyWatermarkLiteSync } from '@dan-uni/dan-any/lite';
import { log } from './log-util.js';

const ZERO_WIDTH_CHARS = ['\u200B', '\u200C', '\u200D', '\u2060'];
const FRAME_CHARS = [0, 3, 0, 1];
const DEFAULT_INTERVAL_SECONDS = 300;
const MIN_INTERVAL_SECONDS = 30;
const MAX_INTERVAL_SECONDS = 1800;
const MIN_TEXT_CODE_POINTS = 2;
const MAX_TEXT_CODE_POINTS = 60;
const FIRST_WATERMARK_SECONDS = 5;
const MAX_WATERMARKS_PER_RESPONSE = 200;
const PAYLOAD_BYTES = 18;
const PAYLOAD_ZERO_WIDTH_LENGTH = PAYLOAD_BYTES * 4;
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

function toLiteRecord(text) {
  return {
    id: '0',
    positionMs: 0,
    placement: 1,
    colorRgb: 16777215,
    gradEndRgb: -1,
    likeCount: -1,
    fontSize: 25,
    opacity: -1,
    sendTime: 0,
    author: '',
    text,
  };
}

export function stripWatermarkZeroWidth(text) {
  return stripWatermarkLiteSync([toLiteRecord(String(text ?? ''))])[0].text;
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
  const resourceKey = String(context.resourceKey ?? 'unknown');
  const processOptions = {
    watermarkText: config.text,
    watermarkSecret: config.secret,
    watermarkResourceKey: resourceKey,
    watermarkFirstSec: 0,
    watermarkMax: 1,
    watermarkTimestampMs: now,
    watermarkNonce: (nonce[0] << 8) | nonce[1],
  };
  const usedIndexes = new Set();
  let injected = 0;

  for (const target of schedule) {
    // 调度从 5s 起，先按时间挑选候选再由 Lite 注入，保留「片头 5s 不注入」契约
    const candidate = timed.find(item => !usedIndexes.has(item.index) && item.time >= target)
      || (injected === 0 ? timed.find(item => !usedIndexes.has(item.index)) : null);
    if (!candidate) continue;

    usedIndexes.add(candidate.index);
    const processed = processLiteSync([toLiteRecord(candidate.comment.m)], processOptions);
    comments[candidate.index] = { ...candidate.comment, m: processed[0].text };
    injected++;
  }

  if (injected === 0) return danmuData;
  log('info', `[system] [watermark] Injected ${injected} visible watermark${injected === 1 ? '' : 's'}${config.secret ? ' with trace signatures' : ''}`);
  return { ...danmuData, comments };
}

export function decodeDanmuWatermark(text, secret, options = {}) {
  const key = String(secret ?? '').trim();
  if (!key) return { valid: false, reason: 'missing-secret' };

  const report = verifyWatermarkLiteSync([toLiteRecord(String(text ?? ''))], key, options.resourceKey);
  const match = report.matches?.[0];
  if (match) {
    return {
      valid: true,
      deploymentTag: match.deploymentTag,
      resourceHash: match.resourceHash,
      resourceMatched: match.resourceMatched,
      timestamp: new Date(match.timestampMinutes * 60000).toISOString(),
    };
  }
  const frame = FRAME_CHARS.map(index => ZERO_WIDTH_CHARS[index]).join('');
  const sawFrame = String(text ?? '').includes(frame);
  return {
    valid: false,
    reason: report.invalidSignatureCount > 0 || sawFrame ? 'invalid-signature' : 'signature-not-found',
  };
}

export const watermarkInternals = {
  ZERO_WIDTH_CHARS,
  PAYLOAD_BYTES,
  PAYLOAD_ZERO_WIDTH_LENGTH,
  DEFAULT_INTERVAL_SECONDS,
  MIN_INTERVAL_SECONDS,
  MAX_INTERVAL_SECONDS,
};
