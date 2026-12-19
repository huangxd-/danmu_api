const DEFAULT_COLOR_POOL = '16777215,16777215,16777215,16777215,16777215,16777215,16777215,16777215,16744319,16752762,16774799,9498256,8388564,8900346,14204888,16758465';
const DEFAULT_GRADIENT_COLORS = '16478873,3389695';

function toBool(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1' || text === 'yes' || text === 'on') return true;
  if (text === 'false' || text === '0' || text === 'no' || text === 'off') return false;
  return fallback;
}

function toNum(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toStr(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const text = String(value).trim();
  return text === '' ? fallback : text;
}

export const Globals = {
  VERSION: typeof widgetVersion !== 'undefined' ? widgetVersion : '1.22.3',
  MAX_LOGS: 200,
  MAX_RECORDS: 20,
  MAX_ANIMES: 100,

  env: {},
  envs: {},
  animes: [],
  episodeIds: [],
  episodeNum: 10001,
  logBuffer: [],
  searchCache: new Map(),
  commentCache: new Map(),
  favoriteCache: new Map(),
  lastSelectMap: new Map(),
  remoteTitleMappingTable: new Map(),
  deployPlatform: 'forward',

  logLevel: 'warn',
  proxyUrl: '',
  tmdbApiKey: '',
  bilibliCookie: '',
  doubanCookie: '',
  dandanplayAccount: '',
  dandanplayPassword: '',
  customSourceApiUrl: '',
  otherServer: 'https://api.danmu.icu',
  vodServers: [],
  vodReturnMode: 'fastest',
  vodRequestTimeout: '10000',
  youkuConcurrency: 8,
  tencentConcurrency: 100,
  iqiyiConcurrency: 100,
  sourceOrderArr: [],
  platformOrderArr: [],
  blockedWords: '',
  groupMinute: 1,
  danmuLimit: 0,
  danmuSimplifiedTraditional: 'default',
  danmuOutputFormat: 'json',
  convertTopBottomToScroll: false,
  convertColor: 'default',
  colorPool: DEFAULT_COLOR_POOL,
  gradientChance: 0,
  gradientColors: DEFAULT_GRADIENT_COLORS,
  likeSwitch: true,
  hongguoMergeAllEpisodes: false,
  strictTitleMatch: false,
  animeTitleSimplified: false,
  enableAnimeEpisodeFilter: false,
  animeTitleFilter: null,
  episodeTitleFilter: null,
  titleNoiseFilter: null,

  init(env = {}) {
    this.env = env || {};
    this.logLevel = toStr(this.env.LOG_LEVEL, 'warn').toLowerCase();
    this.proxyUrl = toStr(this.env.PROXY_URL, '');
    this.tmdbApiKey = toStr(this.env.TMDB_API_KEY, '');
    this.bilibliCookie = toStr(this.env.BILIBILI_COOKIE, '');
    this.doubanCookie = toStr(this.env.DOUBAN_COOKIE, '');
    this.dandanplayAccount = toStr(this.env.DANDANPLAY_ACCOUNT, '');
    this.dandanplayPassword = toStr(this.env.DANDANPLAY_PASSWORD, '');
    this.customSourceApiUrl = toStr(this.env.CUSTOM_SOURCE_API_URL, '');
    this.otherServer = toStr(this.env.OTHER_SERVER, 'https://api.danmu.icu');
    this.youkuConcurrency = Math.min(toNum(this.env.YOUKU_CONCURRENCY, 8), 16);
    this.tencentConcurrency = Math.max(1, Math.min(toNum(this.env.TENCENT_CONCURRENCY, 100), 200));
    this.iqiyiConcurrency = Math.max(1, Math.min(toNum(this.env.IQIYI_CONCURRENCY, 100), 200));
    const sourceOrder = toStr(this.env.SOURCE_ORDER, '');
    this.sourceOrderArr = sourceOrder ? sourceOrder.split(',').map(s => s.trim()).filter(Boolean) : [];
    this.blockedWords = toStr(this.env.BLOCKED_WORDS, '');
    this.groupMinute = Math.min(Math.max(0, toNum(this.env.GROUP_MINUTE, 1)), 30);
    this.danmuLimit = Math.max(0, toNum(this.env.DANMU_LIMIT, 0));
    this.danmuSimplifiedTraditional = toStr(this.env.DANMU_SIMPLIFIED_TRADITIONAL, 'default');
    this.danmuOutputFormat = toStr(this.env.DANMU_OUTPUT_FORMAT, 'json');
    this.convertTopBottomToScroll = toBool(this.env.CONVERT_TOP_BOTTOM_TO_SCROLL, false);
    this.convertColor = toStr(this.env.CONVERT_COLOR, 'default');
    this.colorPool = toStr(this.env.COLOR_POOL, DEFAULT_COLOR_POOL);
    this.gradientChance = Math.min(100, Math.max(0, toNum(this.env.GRADIENT_CHANCE, 0)));
    this.gradientColors = toStr(this.env.GRADIENT_COLORS, DEFAULT_GRADIENT_COLORS);
    this.likeSwitch = toBool(this.env.LIKE_SWITCH, true);
    this.hongguoMergeAllEpisodes = toBool(this.env.HONGGUO_MERGE_ALL_EPISODES, false);
    this.strictTitleMatch = toBool(this.env.STRICT_TITLE_MATCH, false);
    this.animeTitleSimplified = toBool(this.env.ANIME_TITLE_SIMPLIFIED, false);
    this.envs = this;
    return this;
  },

  makeProxyUrl(targetUrl) {
    if (!this.proxyUrl || !targetUrl) return targetUrl;
    let targetObj;
    try {
      targetObj = new URL(targetUrl);
    } catch {
      return targetUrl;
    }
    const hostname = targetObj.hostname.toLowerCase();
    const configs = this.proxyUrl.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    let specificProxy = null;
    let universalProxy = null;

    for (const conf of configs) {
      if (conf.startsWith('bahamut@') && (hostname.includes('gamer.com.tw') || hostname.includes('bahamut'))) {
        specificProxy = conf.substring(8);
        break;
      } else if (conf.startsWith('tmdb@') && hostname.includes('tmdb')) {
        specificProxy = conf.substring(5);
        break;
      } else if (conf.startsWith('bilibili@') && hostname.includes('bilibili')) {
        specificProxy = conf.substring(9);
        break;
      } else if (conf.startsWith('animeko@') && (hostname.includes('dandanplay') || hostname.includes('bgm.tv'))) {
        specificProxy = conf.substring(8);
        break;
      } else if (conf.startsWith('aiyifan@') && /(^|\.)(tripdata\.app|yfsp\.tv)$/.test(hostname)) {
        specificProxy = conf.substring(8);
        break;
      } else if (conf.startsWith('@') && !universalProxy) {
        universalProxy = conf.substring(1);
      }
    }

    if (specificProxy) {
      try {
        const proxyObj = new URL(specificProxy);
        targetObj.protocol = proxyObj.protocol;
        targetObj.host = proxyObj.host;
        targetObj.port = proxyObj.port;
        if (proxyObj.pathname !== '/') {
          targetObj.pathname = proxyObj.pathname.replace(/\/$/, '') + targetObj.pathname;
        }
        return targetObj.toString();
      } catch {
        return targetUrl;
      }
    }
    if (universalProxy) {
      return `${universalProxy.replace(/\/$/, '')}/${targetUrl}`;
    }
    return targetUrl;
  },

  resolveTitleMapping(title) {
    return String(title ?? '');
  },
};

export const globals = Globals;
