import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodeDanmuWatermark, stripWatermarkZeroWidth } from '../danmu_api/utils/watermark-util.js';

const TEXT_KEYS = new Set(['m', 'text', 'content']);

function usage() {
  return [
    'Usage: npm run watermark:verify -- [options]',
    '',
    'Reads a danmu API JSON response or a single danmu text from stdin by default.',
    '',
    'Options:',
    '  --secret <value>    Watermark secret (defaults to DANMU_WATERMARK_SECRET)',
    '  --resource <key>    Expected resource key, e.g. comment:10001',
    '  --text <value>      Expected visible watermark text',
    '  --file <path>       Read input from a file instead of stdin',
    '  --url <url>         Fetch a JSON response instead of reading stdin',
    '  --help              Show this help',
  ].join('\n');
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new Error(`Unknown argument: ${arg}`);
    const equals = arg.indexOf('=');
    const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    const value = equals === -1 ? argv[++index] : arg.slice(equals + 1);
    if (!['secret', 'resource', 'text', 'file', 'url'].includes(key)) {
      throw new Error(`Unknown option: --${key}`);
    }
    if (value === undefined || value === '') throw new Error(`Missing value for --${key}`);
    options[key] = value;
  }
  return options;
}

function collectDanmuText(value, key, output) {
  if (typeof value === 'string') {
    if (!key || TEXT_KEYS.has(key)) output.push(value);
    return output;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectDanmuText(item, key, output);
    return output;
  }
  if (value && typeof value === 'object') {
    for (const [childKey, childValue] of Object.entries(value)) {
      collectDanmuText(childValue, childKey, output);
    }
  }
  return output;
}

async function readInput(options) {
  if (options.file) return readFileSync(resolve(options.file), 'utf8');
  if (options.url) {
    const response = await fetch(options.url);
    if (!response.ok) throw new Error(`HTTP ${response.status} from ${options.url}`);
    return response.text();
  }
  return readFileSync(0, 'utf8');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  const secret = options.secret || process.env.DANMU_WATERMARK_SECRET || '';
  if (!secret.trim()) throw new Error('Missing --secret (or DANMU_WATERMARK_SECRET)');

  const input = await readInput(options);
  if (!input.trim()) throw new Error('Input is empty; pipe a JSON response or pass --file/--url');

  let parsed = input;
  try {
    parsed = JSON.parse(input);
  } catch {
    // Plain text input is valid too.
  }

  const messages = collectDanmuText(parsed, '', []);
  if (messages.length === 0) throw new Error('No danmu text found in input');

  let result = { valid: false, reason: 'signature-not-found' };
  for (const message of messages) {
    const decoded = decodeDanmuWatermark(message, secret, { resourceKey: options.resource });
    if (decoded.valid) {
      result = decoded;
      break;
    }
    if (decoded.reason === 'invalid-signature') result = decoded;
  }

  const visibleTextMatched = options.text
    ? messages.some(message => stripWatermarkZeroWidth(message).includes(options.text))
    : null;

  console.log(JSON.stringify({
    ...result,
    ...(options.resource ? { requestedResource: options.resource } : {}),
    ...(options.text ? { visibleTextMatched } : {}),
    commentsScanned: messages.length,
  }, null, 2));

  if (!result.valid || visibleTextMatched === false) process.exitCode = 1;
}

main().catch(error => {
  console.error(`watermark verify failed: ${error.message}`);
  process.exitCode = 1;
});
