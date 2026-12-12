import { UniDB } from '@dan-uni/dan-any/core/main/pure';
import { log } from './log-util.js';
import {
  ArtplayerMetadata,
  ArtplayerTransformer,
  BahaMetadata,
  BahaTransformer,
  BiliXmlMetadata,
  BiliXmlTransformerConfigurator,
  DanuniJsonMetadata,
  DanuniJsonTransformerConfigurator,
  DanuniPbMetadata,
  DanuniPbTransformer,
  DdplayAdapter,
  DdplayMetadata,
  DdplayTransformer,
  DplayerMetadata,
  DplayerTransformer,
  VodMetadata,
  VodTransformer
} from '@dan-uni/dan-any/adapters';

export const danAnyFormats = [
  ArtplayerMetadata.type,
  BahaMetadata.type,
  BiliXmlMetadata.type,
  DanuniJsonMetadata.type,
  DanuniPbMetadata.type,
  DdplayMetadata.type,
  DplayerMetadata.type,
  VodMetadata.type
];

const danAnyDb = new UniDB();
const danAnyUdb = danAnyDb.init();

const ASS_RESOLUTIONS = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};
const ASS_BASE_HEIGHT = 1080;

async function convertAss(danmuData, envs) {
  if (!Array.isArray(danmuData?.comments)) return null;
  const number = (key, fallback, min, max) => {
    const raw = envs[key];
    if (raw == null || String(raw).trim() === '') return fallback;
    const value = Number(raw);
    if (Number.isFinite(value) && value >= min && value <= max) return value;
    log('warn', `[system] [ass] Invalid ${key}; using ${fallback}`);
    return fallback;
  };
  const boolean = (key, fallback) => {
    const raw = envs[key];
    if (raw == null || String(raw).trim() === '') return fallback;
    const text = String(raw).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(text)) return true;
    if (['false', '0', 'no', 'off'].includes(text)) return false;
    log('warn', `[system] [ass] Invalid ${key}; using ${fallback}`);
    return fallback;
  };
  const resolutionKey = String(envs.assResolution ?? '').trim().toLowerCase();
  const resolution = ASS_RESOLUTIONS[resolutionKey];
  if (!resolution && resolutionKey) {
    log('warn', `[system] [ass] Invalid ASS_RESOLUTION "${envs.assResolution}"; using 1080p`);
  }
  const { width: playResX, height: playResY } = resolution || ASS_RESOLUTIONS['1080p'];
  const scale = playResY / ASS_BASE_HEIGHT;
  const scaleValue = value => Math.round(value * scale * 1000) / 1000;
  const fontSize = number('assFontSize', 40, 12, 96);
  const scaledFontSize = Math.max(1, Math.round(fontSize * scale));
  const outline = Math.max(0, scaleValue(number('assOutline', 2, 0, 10)));
  const lineGap = Math.max(0, scaleValue(number('assLineGap', 2, 0, 20)));
  const sideMargin = Math.max(0, scaleValue(number('assSideMargin', 2, 0, 20)));
  const fontName = String(envs.assFontName ?? '').replace(/[,\r\n]/g, ' ').trim() || 'Microsoft YaHei';
  const substyle = {
    fontName, fontSize: [scaledFontSize, scaledFontSize, scaledFontSize],
    opacity: number('assOpacity', 100, 0, 100) / 100,
    bottomSpace: playResY * (100 - number('assDisplayArea', 40, 10, 100)) / 100,
    scrollTime: number('assScrollDuration', 10, 1, 30),
    fixTime: number('assStaticDuration', 5, 1, 30),
    playResX, playResY, includeRaw: false, mergeIn: 0,
    bold: boolean('assBold', false),
    outline, padding: [lineGap, sideMargin, lineGap, sideMargin],
  };
  const comments = danmuData.comments.flatMap(comment => {
    const parts = String(comment?.p ?? '').split(',');
    const rawTime = comment?.t ?? parts[0];
    const time = Number(rawTime);
    const mode = Number(parts[1]);
    const text = String(comment?.m ?? '').replace(/[\x00-\x1F\x7F]/g, ' ').replace(/\\/g, '＼');
    if (String(rawTime).trim() === '' || !Number.isFinite(time) || time < 0 || ![1, 4, 5].includes(mode) || !text.trim()) return [];
    const color = Number(parts[2]);
    const rgb = Number.isInteger(color) && color >= 0 && color <= 0xFFFFFF ? color : 0xFFFFFF;
    return [{ ...comment, p: `${time},${mode},${rgb},${parts[3] || 'ass'}`, m: text }];
  });
  const { AssTransformerLikePluginConfigurator } = await import('@dan-uni/dan-any-ext-ass');
  const context = {
    font: `${fontSize}px sans-serif`,
    measureText(text) {
      const size = Number(this.font.match(/([\d.]+)px/)?.[1]) || fontSize;
      return { width: [...text].reduce((width, char) => width + (/[\x20-\x7E]/.test(char) ? 0.6 : 1) * size, 0) };
    },
  };
  const chunk = danAnyUdb.makeChunk({ tmp: true });
  try {
    await chunk.import(DdplayAdapter({ comments }));
    return { type: 'ass', data: await chunk.plugin(AssTransformerLikePluginConfigurator(context, { substyle })) };
  } finally {
    await chunk.delete();
  }
}

export function convertDanAny(danmuData, format, envs = {}) {
  if (format === 'ass') return convertAss(danmuData, envs);
  const chunk = danAnyUdb.makeChunk({ tmp: true });
  chunk.import(DdplayAdapter(danmuData));

  if (format === VodMetadata.type) return { type: 'json', data: chunk.export(VodTransformer) };
  if (format === BahaMetadata.type) return { type: 'json', data: chunk.export(BahaTransformer) };
  if (format === DdplayMetadata.type) return { type: 'json', data: chunk.export(DdplayTransformer) };
  if (format === BiliXmlMetadata.type) return { type: 'xml', data: chunk.export(BiliXmlTransformerConfigurator()) };
  if (format === DplayerMetadata.type) return { type: 'json', data: chunk.export(DplayerTransformer) };
  if (format === DanuniPbMetadata.type) return { type: 'binary', data: chunk.export(DanuniPbTransformer), filename: 'danuni.binpb' };
  if (format === ArtplayerMetadata.type) return { type: 'json', data: chunk.export(ArtplayerTransformer) };
  if (format === DanuniJsonMetadata.type) return { type: 'json', data: chunk.export(DanuniJsonTransformerConfigurator()) };

  return null;
}
