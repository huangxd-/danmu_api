/**
 * 环境变量管理模块
 * 提供获取和设置环境变量的函数，支持 Cloudflare Workers 和 Node.js
 */
import { normalizeAiProvider } from '../utils/ai-verify-util.js';
import { danAnyFormats } from '../utils/dan-any.js';
import { parseOffsetRules } from '../utils/offset-util.js';
import { parseAutoMatchMappingRules } from '../utils/auto-match-mapping-util.js';
import { normalizePlatformGroup, platformTitleKey } from '../utils/platform-util.js';
import { registerTraceConfigAccessors } from '../utils/pipeline-trace.js';
import { parseIpCidrList } from '../utils/http-shared-ssrf.js';
import { createCompatRegExp } from '../utils/regexp-compat.js';

const LEGACY_EPISODE_TITLE_FILTER = '(特别|惊喜|纳凉)?企划|合伙人手记|超前(营业|vlog)?|速览|vlog|reaction|纯享|加更(版|篇)?|抢先(看|版|集|篇)?|抢鲜|预告|花絮(独家)?|特辑|彩蛋|专访|幕后(故事|花絮|独家)?|直播(陪看|回顾)?|未播(片段)?|衍生|番外|会员(专享|加长|尊享|专属|版)?|片花|精华|看点|速看|解读|影评|解说|吐槽|盘点|拍摄花絮|制作花絮|幕后花絮|未播花絮|独家花絮|花絮特辑|先导预告|终极预告|正式预告|官方预告|彩蛋片段|删减片段|未播片段|番外彩蛋|精彩片段|精彩看点|精彩回顾|精彩集锦|看点解析|看点预告|NG镜头|NG花絮|番外篇|番外特辑|制作特辑|拍摄特辑|幕后特辑|导演特辑|演员特辑|片尾曲|插曲|高光回顾|背景音乐|OST|音乐MV|歌曲MV|前季回顾|剧情回顾|往期回顾|内容总结|剧情盘点|精选合集|剪辑合集|混剪视频|独家专访|演员访谈|导演访谈|主创访谈|媒体采访|发布会采访|采访|陪看(记)?|试看版|短剧|精编|Plus|独家版|特别版|短片|发布会|解忧局|走心局|火锅局|巅峰时刻|坞里都知道|福持目标坞民|.{3,}篇|(?!.*(入局|破冰局|做局)).{2,}局|观察室|上班那点事儿|周top|赛段|直拍|REACTION|VLOG|全纪录|开播|先导|总宣|展演|集锦|旅行日记|精彩分享|剧情揭秘';

export class Envs {
  static env;

  // 记录获取过的环境变量
  static originalEnvVars = new Map();
  static accessedEnvVars = new Map();

  // Node 本地部署时由 server.js 注入：启动前的真实系统环境变量快照（最高优先级判定依据）与 .env 原始解析结果
  static systemEnvBackup = null;
  static rawEnvValues = null;

  // 按 encrypt 读取的变量（凭据类），随 Envs.get 调用登记，供日志脱敏判定是否为敏感变量
  static sensitiveKeys = new Set();

  // 允许在值中写入 # 等 dotenv 视为注释字符的变量；读取时绕过 dotenv 截断以保留完整内容。加密变量按掩码写入预览集合，原始值仅供运行期使用与日志脱敏。
  static RAW_ENV_KEYS = new Set(['ADMIN_TOKEN', 'AI_API_KEY', 'AI_MATCH_PROMPT', 'ANIME_TITLE_FILTER', 'AUTO_MATCH_MAPPING_TABLE', 'BILIBILI_ACCESS_KEY', 'BILIBILI_COOKIE', 'BLOCKED_WORDS', 'COLOR_POOL', 'CUSTOM_MERGE_RULES', 'CUSTOM_SOURCE_API_URL', 'DANDANPLAY_ACCOUNT', 'DANDANPLAY_PASSWORD', 'DANMU_OFFSET', 'DANMU_PUSH_URL', 'DANMU_WATERMARK_SECRET', 'DANMU_WATERMARK_TEXT', 'DEPLOY_PLATFROM_ACCOUNT', 'DEPLOY_PLATFROM_PROJECT', 'DEPLOY_PLATFROM_TOKEN', 'DOUBAN_COOKIE', 'EPISODE_TITLE_FILTER', 'HONGGUO_DEVICE_IDENTITY', 'IP_BLACKLIST', 'LOCAL_REDIS_URL', 'MAIDUIDUI_DEVICE_IDENTITY', 'MAIDUIDUI_WEB_TOKEN', 'OTHER_SERVER', 'PROXY_URL', 'SOURCE_CHANNELS', 'TITLE_MAPPING_TABLE', 'TITLE_NOISE_FILTER', 'TITLE_PLATFORM_MAP', 'TMDB_API_KEY', 'TOKEN', 'UPSTASH_REDIS_REST_TOKEN', 'UPSTASH_REDIS_REST_URL', 'VOD_SERVERS']);

  static VOD_ALLOWED_PLATFORMS = ['qiyi', 'bilibili1', 'imgo', 'youku', 'qq', 'migu', 'sohu', 'leshi', 'xigua', 'maiduidui', 'aiyifan']; // vod允许的播放平台
  static ALLOWED_PLATFORMS = ['qiyi', 'bilibili1', 'imgo', 'youku', 'qq', 'migu', 'renren', 'hanjutv', 'sohu', 'leshi', 'xigua', 'maiduidui', 'aiyifan', 'hongguo', 'dongmanguo', 'jcy', 'dandan', 'bahamut', 'animeko', 'lanerc', '5dm', 'custom']; // 全部源允许的播放平台
  static ALLOWED_SOURCES = ['360', 'vod', 'tmdb', 'douban', 'tencent', 'youku', 'iqiyi', 'imgo', 'bilibili', 'migu', 'renren', 'hanjutv', 'sohu', 'leshi', 'xigua', 'maiduidui', 'aiyifan', 'hongguo', 'dongmanguo', 'jcy', 'dandan', 'bahamut', 'animeko', 'lanerc', '5dm', 'custom', 'local']; // 允许的源
  static MERGE_ALLOWED_SOURCES = ['tencent', 'youku', 'iqiyi', 'imgo', 'bilibili', 'migu', 'renren', 'hanjutv', 'sohu', 'leshi', 'xigua', 'maiduidui', 'aiyifan', 'hongguo', 'dongmanguo', 'jcy', 'dandan', 'bahamut', 'animeko', 'lanerc', '5dm']; // 允许的源合并
  static ASS_FONT_PRESETS = ['Microsoft YaHei', 'SimHei', 'SimSun', 'PingFang SC', 'Noto Sans CJK SC', 'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Arial'];
  static DEFAULT_AI_MATCH_PROMPT = `你是一个专业的影视匹配专家，你的的任务是根据用户提供的 JSON 数据，从候选动漫列表中匹配最符合条件的动漫及集数。

输入字段说明：
- title: 查询标题
- season: 季数（可为 null）
- episode: 集数（可为 null）
- year: 年份（可为 null）
- dynamicPlatformOrder: 平台偏好列表（可为 null）
- preferAnimeId: 偏好动漫 ID（可为 null）
- animes: 候选动漫列表
  - animeId: 动漫id
    animeTitle: 动漫标题，(年份)前面才是真实的标题
	aliases: 动漫标题的别名，视情况可以作为(动漫标题)看待
    type: 类型
    startDate: 发布日期，有年份
    episodeCount: 总集数
    source: 弹幕来源

匹配规则 (按优先级排序):
1. 如果preferAnimeId非空，且animes存在该animeId，则返回该id对应的anime和episode
2. 标题相似度: 优先匹配标题相似度最高的条目
3. 季度严格匹配: 如果指定了季度,必须严格匹配
4. 类型匹配: episode为空则优先匹配电影，非空则匹配电视剧等
5. 年份接近: 优先选择年份接近的
6. 平台匹配：如果有多个高度相似的结果且dynamicPlatformOrder非空，则从前往后选择相对应的平台
7. 集数完整: 如果有多个高度相似的结果,选择集数最完整的

请分析哪个动漫最符合查询条件，如果指定了季数和集数，请也返回对应的集信息。
请严格按照以下 JSON 格式返回结果，不要包含任何其他内容：
{
  "animeIndex": 匹配的动漫在列表中的索引(从0开始) 或 null
}

如果没有找到合适的匹配，返回：
{
  "animeIndex": null
}`;

  /**
   * 获取环境变量
   * @param {string} key 环境变量的键
   * @param {any} defaultValue 默认值
   * @param {'string' | 'number' | 'boolean'} type 类型
   * @param {boolean} [encrypt] 是否按加密变量读取，其值按掩码写入预览集合
   * @returns {any} 转换后的值
   */
  static get(key, defaultValue, type = 'string', encrypt = false) {
    if (encrypt) Envs.sensitiveKeys.add(key);
    // 文本类变量绕过 dotenv 注释截断，保留 # 等字符；加密变量读取后按掩码写入预览集合
    if (type === 'string' && Envs.RAW_ENV_KEYS.has(key)) {
      return this.getRawEnv(key, defaultValue, encrypt);
    }
    let value;
    if (typeof this.env !== 'undefined' && this.env[key]) {
      value = this.env[key];
      this.originalEnvVars.set(key, value);
    } else if (typeof process !== 'undefined' && process.env?.[key]) {
      value = process.env[key];
      this.originalEnvVars.set(key, value);
    } else {
      value = defaultValue;
      this.originalEnvVars.set(key, "");
    }

    let parsedValue;
    switch (type) {
      case 'number':
        parsedValue = Number(value);
        if (isNaN(parsedValue)) {
          throw new Error(`Environment variable ${key} must be a valid number`);
        }
        break;
      case 'boolean':
        parsedValue = value === true || value === 'true'|| value === 1 || value === '1';
        break;
      case 'string':
      default:
        parsedValue = String(value);
        break;
    }

    const finalValue = encrypt ? this.encryptStr(parsedValue) : parsedValue;
    this.accessedEnvVars.set(key, finalValue);

    return parsedValue;
  }

  /**
   * 设置环境变量
   * @param {string} key 环境变量的键
   * @param {any} value 值
   */
  static set(key, value) {
    if (typeof process !== 'undefined') {
      process.env[key] = String(value);
    }
    this.accessedEnvVars.set(key, value);
  }

  /**
   * 基础加密函数 - 将字符串转换为星号
   * @param {string} str 输入字符串
   * @returns {string} 星号字符串
   */
  static encryptStr(str) {
    return '*'.repeat(str.length);
  }

  /**
   * 解析 .env 原始内容：跳过整行 # 注释、保留行内 #，并剥除整体双引号包裹（与 node-handler 引号写入一致）。
   * @param {string} text .env 文件原始内容
   * @returns {Object} 键值映射
   */
  static parseRawEnvText(text) {
    const result = {};
    if (typeof text !== 'string') return result;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      if (!key) continue;
      let value = trimmed.slice(eq + 1).trim();
      if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
        let parsed = null;
        try { parsed = JSON.parse(value); } catch { parsed = null; }
        // 多行值写入时转义为 JSON 字符串，读回还原换行；其余双引号值保持去引号的原文
        value = typeof parsed === 'string' && parsed.includes('\n') ? parsed : value.slice(1, -1);
      }
      result[key] = value;
    }
    return result;
  }

  /**
   * 读取文本类变量，绕过 dotenv 截断保留 #：系统环境变量 > .env 原始值 > 默认值；非 Node 部署退化为普通取值。
   * @param {string} key 环境变量键
   * @param {string} defaultValue 默认值
   * @param {boolean} encrypt 是否按掩码写入预览集合
   * @returns {string} 原始值（含 #）
   */
  static getRawEnv(key, defaultValue = '', encrypt = false) {
    const finalize = (v) => {
      this.originalEnvVars.set(key, v);
      this.accessedEnvVars.set(key, encrypt ? this.encryptStr(v) : v);
      return v;
    };

    // 非 Node 运行时（测试 / Workers）：不做文件读取，等价于普通取值，保证测试隔离与平台兼容
    if (!Envs.systemEnvBackup) {
      if (this.env && this.env[key]) return finalize(this.env[key]);
      if (typeof process !== 'undefined' && process.env?.[key]) return finalize(process.env[key]);
      return finalize(defaultValue);
    }

    // Node 运行时：系统环境变量始终最高优先级
    if (Object.prototype.hasOwnProperty.call(Envs.systemEnvBackup, key)) {
      return finalize(Envs.systemEnvBackup[key]);
    }

    // 否则读取 .env 原始行（保留 #），未配置该键时回退 process.env 或默认值
    if (Envs.rawEnvValues && Object.prototype.hasOwnProperty.call(Envs.rawEnvValues, key)) {
      return finalize(Envs.rawEnvValues[key]);
    }
    if (typeof process !== 'undefined' && process.env?.[key]) return finalize(process.env[key]);
    return finalize(defaultValue);
  }

  /**
   * 解析 VOD 服务器配置
   * @returns {Array} 服务器列表
   */
  static resolveVodServers() {
    const vodServersConfig = this.get('VOD_SERVERS', '', 'string', true);

    if (!vodServersConfig || vodServersConfig.trim() === '') {
      return [];
    }

    return vodServersConfig
      .split(',')
      .map(s => s.trim())
      .filter(s => s.length > 0)
      .map((item, index) => {
        if (item.includes('@')) {
          const [name, url] = item.split('@').map(s => s.trim());
          return { name: name || `vod-${index + 1}`, url };
        }
        return { name: `vod-${index + 1}`, url: item };
      })
      .filter(server => server.url && server.url.length > 0);
  }

  /**
   * 解析源排序
   * @returns {Array} 源排序数组
   */
  static resolveSourceOrder() {
    let sourceOrder = this.get('SOURCE_ORDER', 'douban,360,renren,hanjutv', 'string');

    const orderArr = sourceOrder
      .split(',')
      .map(s => s.trim())
      .filter(s => this.ALLOWED_SOURCES.includes(s));

    this.accessedEnvVars.set('SOURCE_ORDER', orderArr);

    return orderArr.length > 0 ? orderArr : ['douban', '360', 'renren', 'hanjutv'];
  }

  /**
   * 解析平台排序
   * 支持单个平台或通过&连接的组合平台（如 bilibili1&dandan）
   * @returns {Array} 平台排序数组
   */
  static resolvePlatformOrder() {
    const rawOrder = this.get('PLATFORM_ORDER', '', 'string');
    
    const orderArr = rawOrder
      .split(',')
      .map(item => normalizePlatformGroup(item, this.ALLOWED_PLATFORMS))
      .filter(Boolean);

    this.accessedEnvVars.set('PLATFORM_ORDER', orderArr);

    return orderArr.length > 0 ? [...orderArr, null] : [null];
  }

  /**
   * 解析源合并配置
   * 从环境变量 MERGE_SOURCE_PAIRS 获取配置
   * 支持使用分号或逗号分隔多组配置
   * 支持一主多从配置，第一个为主源，后续为副源
   * 允许单源配置（用于保留特定源的原始结果，不被合并消耗）
   * 格式示例: dandan&bahamut&animeko,renren&hanjutv,renren
   * @returns {Array} 合并配置数组 [{primary: 'dandan', secondaries: ['bahamut', 'animeko']}, {primary: 'renren', secondaries: ['hanjutv']}, {primary: 'renren', secondaries: []}]
   */
  static resolveMergeSourcePairs() {
    const config = this.get('MERGE_SOURCE_PAIRS', '', 'string');
    if (!config) return [];
    
    // 使用正则同时支持分号(;)和逗号(,)作为配置组的分隔符
    return config.split(/[,;]/)
      .map(group => {
        // 过滤空字符串
        if (!group) return null;
        
        // 按 & 分割，第一个是主源，剩余的是副源列表
        const parts = group.split('&').map(s => s.trim()).filter(s => s);
        
        // 允许单源配置 (length >= 1)
        if (parts.length < 1) return null;

        const primary = parts[0];
        const secondaries = parts.slice(1);

        // 验证主源是否在允许列表中
        if (!this.MERGE_ALLOWED_SOURCES.includes(primary)) return null;

        // 过滤有效的副源，且排除主源本身（防止自我合并）
        const validSecondaries = secondaries.filter(sec => 
            sec !== primary && this.MERGE_ALLOWED_SOURCES.includes(sec)
        );

        return { primary, secondaries: validSecondaries };
      })
      .filter(Boolean);
  }

  /**
   * 解析合并映射表
   * 用于解析用户自定义的剧集/季度级别合并与乱序重排规则，以及阻断特定合并。
   * 支持从全局强制合并到精确单集的路由干预，解决跨源集数错位问题。
   * 格式: 
   * 合并: 副源实体 -> 主源实体 | 路由规则
   * 阻断: 副源实体 × 主源实体
   * @returns {Array} 解析后的规则对象列表
   */
  static resolveCustomMergeRules() {
    const raw = this.get('CUSTOM_MERGE_RULES', '', 'string').trim();
    if (!raw) return [];
    
    const rules = [];
    const ruleStrs = raw.split(';');
    
    for (const rStr of ruleStrs) {
      if (!rStr.trim()) continue;
      try {
        const parts = rStr.split('|');
        const entities = parts[0];
        const routesStr = parts[1] || '';

        let secStr, primStr;
        let action = 'merge';

        if (entities.includes('->')) {
          [secStr, primStr] = entities.split('->').map(s => s.trim());
        } else if (entities.includes('×')) {
          [secStr, primStr] = entities.split('×').map(s => s.trim());
          action = 'block';
        } else {
          continue;
        }

        if (!secStr || !primStr) continue;

        // 解析实体信息：提取标题、季数、来源平台
        const parseEntity = (str) => {
          const match = str.match(/^(.+?)(?:\/S(\d+))?@([a-zA-Z0-9_&]+)$/i);
          if (match) {
            return {
              title: match[1].trim(),
              season: match[2] ? parseInt(match[2], 10) : null,
              source: match[3].toLowerCase()
            };
          }
          return null;
        };

        const secEntity = parseEntity(secStr);
        const primEntity = parseEntity(primStr);
        if (!secEntity || !primEntity) continue;

        // 解析路由规则：提取对应的单集或区间映射
        const routes = [];
        let hasRoutes = false;
        
        if (action === 'merge' && routesStr.trim()) {
          hasRoutes = true;
          const routeParts = routesStr.split(',');
          for (const rp of routeParts) {
            if (!rp.trim()) continue;
            const [sPart, pPart] = rp.split('>').map(s => s.trim());
            if (!sPart || !pPart) continue;

            const parseRange = (r) => {
              const match = r.match(/^E(\d+)(?:~E(\d+))?$/i);
              if (match) {
                return {
                  start: parseInt(match[1], 10),
                  end: match[2] ? parseInt(match[2], 10) : parseInt(match[1], 10)
                };
              }
              return null;
            };
            
            const sRange = parseRange(sPart);
            const pRange = parseRange(pPart);
            
            if (sRange && pRange) {
              routes.push({ sec: sRange, prim: pRange });
            }
          }
        }
        
        rules.push({ action, secondary: secEntity, primary: primEntity, routes, hasRoutes });
      } catch (e) {
        console.warn(`[Envs] 解析合并映射表规则失败: ${rStr}`, e);
      }
    }

    return rules;
  }

  /**
   * 解析剧集标题过滤正则
   * @description 过滤非正片内容，同时内置白名单防止误杀正片
   * @returns {RegExp} 过滤正则表达式
   */
  static resolveEpisodeTitleFilter() {
    const defaultFilter = 
      // [1] 基础物料与口语词防御，保护: 企划书, 预告犯, 被抢先了, 抢先一步, 化学反应, 一直拍, 单纯享
      '(特别|惊喜|纳凉)?企划(?!(书|案|部))|合伙人手记|超前(营业|vlog)?|速览|vlog|' +
      '(?<!(Chain|Chemical|Nuclear|连锁|化学|核|生化|生理|应激))reaction|' +
      '(?<!(单))纯享|加更(版|篇)?|抢先(看|版|集|篇)?|(?<!(被|争|谁))抢[先鲜](?!(一步|手|攻|了|告|言|机|话))|抢鲜|' +
      '预告(?!(函|信|书|犯))|(?<!(死亡|恐怖|灵异|怪谈))花絮(独家)?|(?<!(一|直))直拍|' +
      
      // [2] 影像特辑与PV防御，保护: 行动彩蛋, 采访吸血鬼, HPV/MPV, 鸦片花
      '(制作|拍摄|幕后|花絮|未播|独家|演员|导演|主创|杀青|探班|收官|开播|先导|彩蛋|NG|回顾|高光|个人|主创)特辑|' +
      '(?<!(行动|计划|游戏|任务|危机|神秘|黄金))彩蛋|(?<!(嫌疑人|证人|家属|律师|警方|凶手|死者))专访|' +
      '(?<!(证人))采访(?!(吸血鬼|鬼))|(正式|角色|先导|概念|首曝|定档|剧情|动画|宣传|主题曲|印象)[\\s\\.]*[PpＰｐ][VvＶｖ]|' +
      '(?<!(鸦|雪|纸|相|照|图|名|大))片花|' +
      
      // [3] 幕后/衍生/直播防御，保护: 幕后主谋, 番外地, 直播杀人/犯罪
      '(?<!(退居|回归|走向|转战|隐身|藏身|的))幕后(?!(主谋|主使|黑手|真凶|玩家|老板|金主|英雄|功臣|推手|大佬|操纵|交易|策划|博弈|BOSS|真相))(故事|花絮|独家)?|' +
      '衍生(?!(品|物|兽))|番外(?!(地|人))|直播(陪看|回顾)|' +
      '未播(片段)?|会员(专享|加长|尊享|专属|版)?|' +
      
      // [4] 解读/回顾/盘点防御，保护: 生命精华, 案情回顾, 财务盘点, 新闻发布会
      '(?<!(提取|吸收|生命|魔法|修护|美白))精华|看点|速看|解读(?!.*(密文|密码|密电|电报|档案|书信|遗书|碑文|代码|信号|暗号|讯息|谜题|人心|唇语|真相|谜团|梦境))|' +
      '(?<!(案情|人生|死前|历史|世纪))回顾|影评|解说|(?<!(更|会|能|来|的|比|适合|擅长|比起))吐槽(?!.*(艺人|役|大会|担当))|(?<!(年终|季度|库存|资产|物资|财务|收获|战利))盘点|' +
      '拍摄花絮|制作花絮|幕后花絮|未播花絮|独家花絮|花絮特辑|先导预告|终极预告|正式预告|官方预告|彩蛋片段|删减片段|未播片段|' +
      '番外彩蛋|精彩片段|精彩看点|精彩集锦|看点解析|看点预告|NG镜头|NG花絮|' +
      
      // [5] 音乐/访谈/版本标识防御，保护: 生活插曲, Love Plus, 导演特别版, 独家记忆
      '番外篇|番外特辑|制作特辑|拍摄特辑|幕后特辑|导演特辑|演员特辑|片尾曲|(?<!(生命|生活|情感|爱情|一段|小|意外))插曲|' +
      '高光回顾|背景音乐|OST|音乐MV|歌曲MV|前季回顾|剧情回顾|往期回顾|内容总结|剧情盘点|精选合集|剪辑合集|混剪视频|' +
      '独家专访|演员访谈|导演访谈|主创访谈|媒体采访|发布会采访|陪看(记)?|试看版|短剧|精编|' +
      '(?<!(Love|Disney|One|C|Note|S\\d+|\\+|&|\\s))Plus|独家版|(?<!(导演|加长|周年))特别版(?!(图|画))|短片|' +
      '(?<!(新闻|紧急|临时|召开|破坏|大闹|澄清|道歉|新品|产品|事故))发布会|巅峰时刻|坞里都知道|福持目标坞民|' +
      '福利(?!(院|会|主义|课))篇|(福利|加更|番外|彩蛋|衍生|特别|收官|游戏|整蛊|日常)篇|独家(?!(记忆|试爱|报道|秘方|占有|宠爱|恩宠))|' +
      
      // [6] 综艺花絮“局”词表，保护: 杀局/大局/情报局/邮局等正片标题
      '(?:坦白|复盘|解忧|走心|谈心|聊天|闲聊|唠嗑|深聊|夜聊|夜话|卧谈|圆桌|交心|八卦|爆料|真心话|盲问|老友|熟人|全女|茶话|下午茶|早茶|火锅|烧烤|烤肉|宵夜|夜宵|饭|酒|聚餐|聚会|团圆|重聚|告别|派对|露营|游戏|整蛊|桌游|剧本杀|狼人|日常|福利|加更|番外|陪看|吐槽|直播|特别|惊喜|限定|会员|专属|杀青|收官|庆功|探班|团建|年会|幕后|破冰|充电|治愈|减压|爆笑|欢乐|总结|回顾)局|' +
      
      // [7] 观察室/纪录片/揭秘防御，保护: ICU观察室, 宇宙/自然/赛事全纪录, 揭秘者
      '(?<!(重症|隔离|实验|心理|审讯|单向|术后))观察室|上班那点事儿|周top|赛段|VLOG|' +
      '(?<!(大案|要案|刑侦|侦查|破案|档案|风云|历史|战争|探案|自然|人文|科学|医学|地理|宇宙|赛事|世界杯|奥运))全纪录|' +
      '开播|先导|总宣|展演|集锦|旅行日记|精彩分享|剧情揭秘(?!(者|人))|' +

      // [8] 动画花絮过滤：只杀结构的明确前缀 (如 S1, S2, C1, C2, SP1, OP1 等)
      '(?:^|】\\s*|\\]\\s*)(?:[SC]|SP|OP|ED|PV)\\d+(?:[\\s:：\\.\\-]|$)';

    // 读取环境变量，如果设置了则完全覆盖默认值
    const customFilter = this.get('EPISODE_TITLE_FILTER', '', 'string', false).trim();
    let keywords = customFilter || defaultFilter;

    this.accessedEnvVars.set('EPISODE_TITLE_FILTER', keywords);

    try {
      return createCompatRegExp(
        `^(.*?)(?:${keywords})(.*?)$`,
        'i',
        `^(.*?)(?:${LEGACY_EPISODE_TITLE_FILTER})(.*?)$`,
      );
    } catch (error) {
      console.warn(`Invalid EPISODE_TITLE_FILTER format, using default.`);
      return createCompatRegExp(
        `^(.*?)(?:${defaultFilter})(.*?)$`,
        'i',
        `^(.*?)(?:${LEGACY_EPISODE_TITLE_FILTER})(.*?)$`,
      );
    }
  }

  /**
   * 解析 IP 黑名单列表
   * @description 支持逗号/分号/换行分隔，支持 /regex/ 或 /regex/i 的正则格式，支持 IPv4/IPv6 CIDR（如 127.0.0.0/24、2001:db8::/64）
   * @returns {Array} IP 黑名单规则列表
   */
  static resolveIpBlacklist() {
    const rawList = this.get('IP_BLACKLIST', '', 'string', true).trim();

    if (!rawList) {
      return [];
    }

    const entries = rawList
      .split(/[\n,;]+/)
      .map(item => item.trim())
      .filter(Boolean);

    const rules = [];

    for (const entry of entries) {
      try {
        if (entry.startsWith('/') && entry.lastIndexOf('/') > 0) {
          const lastSlashIndex = entry.lastIndexOf('/');
          const pattern = entry.slice(1, lastSlashIndex);
          const flags = entry.slice(lastSlashIndex + 1);
          rules.push({ type: 'regex', value: new RegExp(pattern, flags) });
          continue;
        }

        if (entry.includes('/')) {
          const [ip, prefix] = entry.split('/').map(s => s.trim());
          const prefixNum = Number(prefix);
          const isIpv4 = this.isValidIpv4(ip);
          const isIpv6 = this.isValidIpv6(ip);
          if (Number.isInteger(prefixNum)) {
            if (isIpv4 && prefixNum >= 0 && prefixNum <= 32) {
              rules.push({ type: 'cidr', ip, prefix: prefixNum });
              continue;
            }
            if (isIpv6 && prefixNum >= 0 && prefixNum <= 128) {
              rules.push({ type: 'cidr', ip, prefix: prefixNum });
              continue;
            }
          }
        }

        if (this.isValidIpv4(entry) || this.isValidIpv6(entry)) {
          rules.push({ type: 'exact', value: entry });
          continue;
        }

        const escaped = entry.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        rules.push({ type: 'regex', value: new RegExp(`^${escaped}$`) });
      } catch (error) {
        console.warn(`Invalid IP_BLACKLIST entry: ${entry}, skipped.`);
      }
    }

    return rules;
  }

  static resolveSsrfCheckMode() {
    const raw = this.get('SSRF_CHECK_MODE', 'auto', 'string').trim().toLowerCase();
    return ['auto', 'strict', 'host-only'].includes(raw) ? raw : 'auto';
  }

  static resolveSsrfAllowCidrs() {
    const rawList = this.get('SSRF_ALLOW_CIDRS', '', 'string').trim();
    const parsed = parseIpCidrList(rawList);
    for (const entry of parsed.invalid) {
      console.warn(`Invalid SSRF_ALLOW_CIDRS entry: ${entry}, skipped.`);
    }
    return { rules: parsed.rules, disableDefault: parsed.disableDefault };
  }

  /**
   * 校验 IPv4 地址合法性
   * @param {string} ip IPv4 地址
   * @returns {boolean}
   */
  static isValidIpv4(ip) {
    if (!ip || typeof ip !== 'string') return false;
    const parts = ip.split('.');
    if (parts.length !== 4) return false;
    return parts.every(part => {
      if (!/^(\d{1,3})$/.test(part)) return false;
      const num = Number(part);
      return num >= 0 && num <= 255;
    });
  }

  /**
   * 校验 IPv6 地址合法性（支持 :: 缩写与 IPv4 映射）
   * @param {string} ip IPv6 地址
   * @returns {boolean}
   */
  static isValidIpv6(ip) {
    if (!ip || typeof ip !== 'string') return false;
    const normalized = ip.trim();
    if (!normalized.includes(':')) return false;

    const [left, right] = normalized.split('::');
    if (normalized.split('::').length > 2) return false;

    const leftParts = left ? left.split(':').filter(Boolean) : [];
    let rightParts = right ? right.split(':').filter(Boolean) : [];

    const expandIpv4Part = (parts) => {
      if (parts.length === 0) return parts;
      const last = parts[parts.length - 1];
      if (!last.includes('.')) return parts;
      if (!this.isValidIpv4(last)) return null;
      const nums = last.split('.').map(n => Number(n));
      const high = ((nums[0] << 8) | nums[1]).toString(16);
      const low = ((nums[2] << 8) | nums[3]).toString(16);
      return [...parts.slice(0, -1), high, low];
    };

    const leftExpanded = expandIpv4Part(leftParts);
    if (!leftExpanded) return false;
    rightParts = expandIpv4Part(rightParts);
    if (!rightParts) return false;

    const totalParts = leftExpanded.length + rightParts.length;
    if (totalParts > 8) return false;

    const isValidGroup = (part) => /^[0-9a-fA-F]{1,4}$/.test(part);
    if (!leftExpanded.every(isValidGroup)) return false;
    if (!rightParts.every(isValidGroup)) return false;

    return true;
  }

  /**
   * 解析剧名过滤正则
   * @description 用于控制剧名过滤规则，没有默认值
   * @returns {RegExp|null} 过滤正则表达式或null
   */
  static resolveAnimeTitleFilter() {
    // 读取环境变量，如果没有设置则返回null
    const filterStr = this.get('ANIME_TITLE_FILTER', '', 'string', false).trim();
    
    if (!filterStr) {
      this.accessedEnvVars.set('ANIME_TITLE_FILTER', '');
      return null;
    }

    this.accessedEnvVars.set('ANIME_TITLE_FILTER', filterStr);

    try {
      return new RegExp(`^(.*?)(?:${filterStr})(.*?)$`, 'i');
    } catch (error) {
      console.warn(`Invalid ANIME_TITLE_FILTER format, returning null.`);
      return null;
    }
  }

  /**
   * 解析剧名杂音清理规则
   * 移除搜索关键词和源标题中的画质/配音/版本等杂音词。
   * 支持完全自定义的正则表达式，默认为同时匹配中英文括号的常用杂音词。
   * 未设置时使用默认规则，设为空值可禁用。
   * @returns {RegExp|null} 全局正则，显式设为空时返回 null（禁用）
   */
  static resolveTitleNoiseFilter() {
    const defaultPattern = String.raw`[（(\[［](?:臻彩|真彩|高清|标清|超清|无修|未删减|完整版|中字|字幕|助听|国配|中配|日配|粤配|港配|台配(?:版)?|台语|普通话|国语(?:版|配音)?|粤语(?:版|配音)?|日语(?:版|配音)|英语版|原声|原版)[\])）］]`;
    const raw = this.get('TITLE_NOISE_FILTER', '', 'string').trim();
    const hasKey = (this.env && 'TITLE_NOISE_FILTER' in this.env)
                || (typeof process !== 'undefined' && 'TITLE_NOISE_FILTER' in process.env);

    if (!raw) {
      if (hasKey) { this.accessedEnvVars.set('TITLE_NOISE_FILTER', ''); return null; }
      this.accessedEnvVars.set('TITLE_NOISE_FILTER', defaultPattern);
    } else {
      this.accessedEnvVars.set('TITLE_NOISE_FILTER', raw);
    }

    try { return new RegExp(raw || defaultPattern, 'gi'); }
    catch (e) { console.warn('Invalid TITLE_NOISE_FILTER regex, using default.'); try { return new RegExp(defaultPattern, 'gi'); } catch (e2) { return null; } }
  }

  /**
   * 获取记录的原始环境变量 JSON
   * @returns {Map<any, any>} JSON 字符串
   */
  static getOriginalEnvVars() {
    return this.originalEnvVars;
  }

  /**
   * 解析剧名映射表
   * @returns {Map} 剧名映射表
   */
  static resolveTitleMappingTable(key = 'TITLE_MAPPING_TABLE', normalizeKey = value => value, normalizeValue = value => value) {
    const mappingStr = this.get(key, '', 'string').trim();
    const mappingTable = new Map();

    if (!mappingStr) {
      return mappingTable;
    }

    // 解析格式："唐朝诡事录->唐朝诡事录之西行;国色芳华->锦绣芳华"
    const pairs = mappingStr.split(';');
    for (const pair of pairs) {
      const arrow = pair.indexOf('->');
      if (arrow < 0) continue;
      const original = normalizeKey(pair.slice(0, arrow).trim());
      const mapped = normalizeValue(pair.slice(arrow + 2).trim());
      if (original && mapped) {
        mappingTable.set(original, mapped);
      }
    }

    return mappingTable;
  }

  static resolveAutoMatchMappingTable() {
    const mappingStr = this.get('AUTO_MATCH_MAPPING_TABLE', '', 'string').trim();
    const { rules, warnings } = parseAutoMatchMappingRules(mappingStr, this.ALLOWED_PLATFORMS);
    warnings.forEach(message => console.warn(`[auto-match-mapping] ${message}`));
    return rules;
  }

  /**
   * 获取记录的环境变量 JSON
   * @returns {Map<any, any>} JSON 字符串
   */
  static getAccessedEnvVars() {
    return this.accessedEnvVars;
  }

  /**
   * 初始化环境变量
   * @param {Object} env 环境对象
   * @param {string} deployPlatform 部署平台
   * @returns {Object} 配置对象
   */
  static load(env = {}) {
    this.env = env;
    const aiProvider = normalizeAiProvider(this.get('AI_PROVIDER', 'openai', 'string'));
    this.accessedEnvVars.set('AI_PROVIDER', aiProvider);
    const defaultPrompt = aiProvider === 'openai' ? this.DEFAULT_AI_MATCH_PROMPT
      : '优先匹配 preferAnimeId，否则根据标题及别名、指定季、电影或剧集类型、年份、平台顺序 dynamicPlatformOrder 和集数完整性选择最佳候选。';
    const configuredAiMatchPrompt = this.get('AI_MATCH_PROMPT', defaultPrompt, 'string');
    const mergeSourcePairs = this.resolveMergeSourcePairs();
    const platformOrderArr = this.resolvePlatformOrder();
    const platformOptions = [...new Set([
      ...this.ALLOWED_PLATFORMS,
      ...mergeSourcePairs.map(({ primary, secondaries }) => normalizePlatformGroup([primary, ...secondaries].join('&'), this.ALLOWED_PLATFORMS)),
      ...platformOrderArr.filter(Boolean)
    ].filter(Boolean))];
    
    // 环境变量分类和描述映射
    const envVarConfig = {
      // API配置
      'TOKEN': { category: 'api', type: 'text', description: 'API访问令牌', accessor: 'token' , sensitive: true },
      'ADMIN_TOKEN': { category: 'api', type: 'text', description: '系统管理访问令牌', accessor: 'adminToken' , sensitive: true },
      'FAVORITE_REQUIRE_ADMIN': { category: 'api', type: 'boolean', description: '收藏写入和管理接口是否必须使用 ADMIN_TOKEN，默认关闭；收藏列表始终可公开读取', accessor: 'favoriteRequireAdmin' },
      'LOCAL_DANMU_NOT_REQUIRE_ADMIN': { category: 'api', type: 'boolean', description: '本地弹幕上传和删除是否无需 ADMIN 权限，默认 false；开启后允许普通 TOKEN 用户上传和删除，ADMIN_TOKEN 始终允许；普通 TOKEN 用户可查看已导入列表', accessor: 'localDanmuNotRequireAdmin' },
      'RATE_LIMIT_MAX_REQUESTS': { category: 'api', type: 'number', description: '限流配置：1分钟内最大请求次数，0表示不限流，默认3', min: 0, max: 50, accessor: 'rateLimitMaxRequests' },

      // 源配置
      'SOURCE_ORDER': { category: 'source', type: 'multi-select', options: this.ALLOWED_SOURCES, description: '源排序配置，默认douban,360,renren,hanjutv；添加 local 可搜索已上传的本地弹幕，按配置顺序排列搜索结果', accessor: 'sourceOrderArr' },
      'SOURCE_CHANNELS': { category: 'source', type: 'text', description: '弹幕源请求通道与回退顺序，留空按各源默认顺序执行。格式：源:通道1,通道2;源:通道1。\n示例：bilibili:web_wbi,app,web;youku:apk,cdn,web;iqiyi:br,z;tencent:json,pb;mango:web,opbarrage;aiyifan:app,web;xigua:main,backup;migu:web,app;renren:tv,mac,win,web\n其中 bilibili creator 通道不在默认顺序内，需显式配置且需 BILIBILI_COOKIE 含 SESSDATA 才会启用，bilibili app 通道需 BILIBILI_ACCESS_KEY，web_wbi 与 web 分别为 WBI 签名与旧版网页端分段接口；renren 的配置顺序作用于弹幕接口回退（搜索/详情保留既有分阶段编排），legacy 作为旧网页域 rrmj.plus 的弹幕回退项。', accessor: 'sourceChannels' },
      'MERGE_SOURCE_PAIRS': { category: 'source', type: 'multi-select', options: this.MERGE_ALLOWED_SOURCES, description: '源合并配置，配置后将对应源合并同时一起获取弹幕返回，允许多组，允许多源，允许填单源表示保留原结果，一组中第一个为主源其余为副源，副源往主源合并，主源如果没有结果会轮替下一个作为主源。\n格式：源1&源2&源3 ，多组用逗号分隔。\n示例：dandan&bahamut&animeko,renren&hanjutv,renren', accessor: 'mergeSourcePairs' },
      'CUSTOM_MERGE_RULES': { category: 'source', type: 'text', sources: this.MERGE_ALLOWED_SOURCES, description: '合并映射表，用于自定义源合并行为。\n格式1(合并)：副源剧名/S季数@来源 -> 主源剧名/S季数@来源 | E副源集数>E主源集数\n格式2(阻断)：副源剧名/S季数@来源 × 主源剧名/S季数@来源\n说明：[/S季数] 与 [|路由规则] 为可选项，留空则交由程序判断。多个规则用分号隔开，多段路由用逗号分隔。\n示例：\n1. 常规合并：天气之子@bilibili -> 天气之子@dandan\n2. 多集路由：我推的孩子/S01@bahamut -> 我推的孩子/S03@dandan | E25~E35>E25~E35\n3. 阻断合并：辉夜大小姐想让我告白？～天才们的恋爱头脑战～(2020)@bilibili × 辉夜大小姐想让我告白～天才们的恋爱头脑战～ OVA(2021)【OVA】@dandan', accessor: 'customMergeRules' },
      'OTHER_SERVER': { category: 'source', type: 'text', description: '第三方弹幕服务器，默认https://api.danmu.icu', accessor: 'otherServer' , sensitive: true },
      'CUSTOM_SOURCE_API_URL': { category: 'source', type: 'text', description: '自定义弹幕源API地址，默认为空，配置后还需在SOURCE_ORDER添加custom源', accessor: 'customSourceApiUrl' , sensitive: true },
      'VOD_SERVERS': { category: 'source', type: 'text', description: 'VOD站点配置，格式：名称@URL,名称@URL，默认为空；未配置时跳过 VOD，不发送请求', accessor: 'vodServers' , sensitive: true },
      'VOD_RETURN_MODE': { category: 'source', type: 'select', options: ['all', 'fastest'], description: 'VOD返回模式：all（所有站点）或 fastest（最快的站点），默认fastest', accessor: 'vodReturnMode' },
      'VOD_REQUEST_TIMEOUT': { category: 'source', type: 'number', description: 'VOD请求超时时间，默认10000', min: 5000, max: 30000, accessor: 'vodRequestTimeout' },
      'BILIBILI_COOKIE': { category: 'source', type: 'text', description: 'B站Cookie', accessor: 'bilibliCookie' , sensitive: true },
      'BILIBILI_ACCESS_KEY': { category: 'source', type: 'text', description: 'B站App access_key（用于 App 弹幕通道 x/v2/dm/list/seg.so）', accessor: 'bilibiliAccessKey' , sensitive: true },
      'DOUBAN_COOKIE': { category: 'source', type: 'text', description: '豆瓣Cookie', accessor: 'doubanCookie' , sensitive: true },
      'YOUKU_CONCURRENCY': { category: 'source', type: 'number', description: '优酷并发配置，默认8', min: 1, max: 16, accessor: 'youkuConcurrency' },
      'TENCENT_CONCURRENCY': { category: 'source', type: 'number', description: '腾讯弹幕分片并发配置，默认100', min: 1, max: 200, accessor: 'tencentConcurrency' },
      'IQIYI_CONCURRENCY': { category: 'source', type: 'number', description: '爱奇艺弹幕分片并发配置，默认100', min: 1, max: 200, accessor: 'iqiyiConcurrency' },
      'DANDANPLAY_ACCOUNT': { category: 'source', type: 'text', description: '弹弹play账号（dandan 源使用）。\n与密码同时填写后开启 NipaPlay 中转弹弹play辅助服务，使用 NipaPlay 获取弹幕与兜底，解决默认服务端无弹幕与更新缓慢的问题，并开启弹弹聚合弹幕实时拉取功能\n（实时拉取注意：需先开启对应源；指向的平台视频若已下架将无法获取；含巴哈姆特平台时需确保能够连通巴哈）。', accessor: 'dandanplayAccount' , sensitive: true },
      'DANDANPLAY_PASSWORD': { category: 'source', type: 'text', description: '弹弹play密码（dandan 源使用）\n与账号同时填写后开启 NipaPlay 中转弹弹play辅助服务。\n点击编辑界面的测试连通性按钮可验证账号与 NipaPlay 中转弹弹play服务端是否可用', accessor: 'dandanplayPassword' , sensitive: true },
      'HONGGUO_DEVICE_IDENTITY': { category: 'source', type: 'text', description: '红果短剧设备身份 JSON 覆盖（默认自动生成并落盘，含 deviceId/iid/cdid/openudid 键）', accessor: 'hongguoDeviceIdentity' , sensitive: true },
      'MAIDUIDUI_DEVICE_IDENTITY': { category: 'source', type: 'text', description: '埋堆堆设备身份 JSON 覆盖（默认自动生成并落盘，含 deviceNum 键）', accessor: 'maiduiduiDeviceIdentity' , sensitive: true },
      'MAIDUIDUI_WEB_TOKEN': { category: 'source', type: 'text', description: '埋堆堆网页登录态 webToken（即 Cookie wtkofmdd，仅真实登录态需要填写；填写后按官方 webToken 签名恢复网页搜索通道）', accessor: 'maiduiduiWebToken' , sensitive: true },
      
      // 匹配配置：标题过滤规则置于启用开关之前，开关的作用对象是规则
      'PLATFORM_ORDER': { category: 'match', type: 'multi-select', options: this.ALLOWED_PLATFORMS, description: '平台排序配置，可以配置自动匹配时的优选平台。\n当配置合并平台的时候，可以指定期望的合并源，\n示例：一个结果返回了"dandan&bilibili1&animeko"和"youku"时，\n当配置"youku"时返回"youku" \n当配置"dandan&animeko"时返回"dandan&bilibili1&animeko"', accessor: 'platformOrderArr' },
      'TITLE_PLATFORM_MAP': { category: 'match', type: 'map', options: platformOptions, description: '按播放器请求的完整剧名优选来源，格式：剧名->平台;剧名->合并平台。只调整该剧的匹配和来源顺序；未配置的剧保持原样。', accessor: 'titlePlatformMap' },
      'TITLE_NOISE_FILTER': { category: 'match', type: 'text', description: '剧名杂音清理规则，按正则表达式清理搜索与匹配阶段的剧名杂音词（如`百花杀（真彩）`→`百花杀`）。\n默认值：[（(\\[［](?:臻彩|真彩|高清|标清|超清|无修|未删减|完整版|中字|字幕|助听|国配|中配|日配|粤配|港配|台配(?:版)?|台语|普通话|国语(?:版|配音)?|粤语(?:版|配音)?|日语(?:版|配音)|英语版|原声|原版)[\\])）］]，中英文圆方括号均匹配。\n设为空值可禁用', accessor: 'titleNoiseFilter' },
      'ANIME_TITLE_SIMPLIFIED': { category: 'match', type: 'boolean', description: '搜索的剧名标题自动繁转简', accessor: 'animeTitleSimplified' },
      'TITLE_TO_CHINESE': { category: 'match', type: 'boolean', description: '外语标题转换中文开关', accessor: 'titleToChinese' },
      'TITLE_MAPPING_TABLE': { category: 'match', type: 'map', description: '本机剧名映射表，用于自动匹配、FongMi、收藏时替换标题进行搜索。精确标题优先；未命中时会忽略标题尾部括号年份再匹配（如“变形金刚3：月黑之时(2011)”可命中“变形金刚3：月黑之时”）。本机规则优先于远程规则。格式：原始标题->映射标题;原始标题->映射标题;...，例如："唐朝诡事录->唐朝诡事录之西行;国色芳华->锦绣芳华"', accessor: 'titleMappingTable' },
      'TITLE_MAPPING_TABLE_URL': { category: 'match', type: 'text', description: '远程剧名映射表（默认关闭，填写后启用）。示例：https://raw.githubusercontent.com/xlmc/danmu-mapping/main/Word/2026.txt。本机 TITLE_MAPPING_TABLE 优先；Node/Docker 会缓存到 .cache 并在每天北京时间05:30后台更新；Serverless 冷启动后的首次标题匹配会同步下载，最长约等待5秒，配置本变量即表示接受该延迟。支持 GitHub 文件页、Gist、jsDelivr 和 HTTP/HTTPS TXT 直链；内容格式为每行 原始标题->映射标题，# 或 // 开头为注释', accessor: 'titleMappingTableUrl', sensitive: true },
      'AUTO_MATCH_MAPPING_TABLE': { category: 'match', type: 'map', description: '自动匹配映射表，仅作用于 POST /api/v2/match。多个规则使用分号分隔。\n开放映射：永生 S05E02 -> 永生 S01E58\n有限范围：永生 S05E02~03 -> 永生 S01E58~59\n特别篇：灵笼 S00E01~01 -> 灵笼 S01E07~07（源侧支持 S00，目标侧须为 S01+）\n指定结果：海贼王 S02E01 -> 航海王(1999)【动漫】 S01E62\n指定平台：航海王 S01E01 -> 航海王 S01E01 @qiyi', accessor: 'autoMatchMappingTable' },
      'AUTO_MATCH_MAPPING_TABLE_URL': { category: 'match', type: 'text', description: '远程季集映射表（默认关闭，填写后启用）。本机 AUTO_MATCH_MAPPING_TABLE 优先；支持 GitHub 文件页、Gist、jsDelivr 和 HTTP/HTTPS TXT 直链，内容格式与本机映射表一致，每行可写多条规则，# 或 // 开头为注释。Node/Docker 会缓存到 .cache 并在每天北京时间05:30后台更新；Serverless 首次匹配会后台下载，不阻塞当前请求，后续请求生效。管理员可通过 POST /api/auto-match-mapping/refresh 立即刷新当前实例。', accessor: 'autoMatchMappingTableUrl', sensitive: true },
      'ANIME_TITLE_FILTER': { category: 'match', type: 'text', description: '剧名过滤规则', accessor: 'animeTitleFilter' },
      'EPISODE_TITLE_FILTER': { category: 'match', type: 'text', description: '剧集标题过滤规则', accessor: 'episodeTitleFilter' },
      'ENABLE_ANIME_EPISODE_FILTER': { category: 'match', type: 'boolean', description: '控制手动搜索的时候是否根据ANIME_TITLE_FILTER进行剧名过滤以及根据EPISODE_TITLE_FILTER进行集标题过滤', accessor: 'enableAnimeEpisodeFilter' },
      'STRICT_TITLE_MATCH': { category: 'match', type: 'boolean', description: '严格标题匹配模式', accessor: 'strictTitleMatch' },
      'AI_PROVIDER': { category: 'match', type: 'select', options: ['openai', 'systemone', 'jev', 'gemini-decision'], description: 'AI协议，默认 OpenAI 兼容。决策模型需同时设置对应的地址和模型名，详见 README', accessor: 'aiProvider' },
      'AI_BASE_URL': { category: 'match', type: 'text', description: 'AI服务基础URL或完整接口地址，不填默认为https://api.openai.com/v1', accessor: 'aiBaseUrl' },
      'AI_MODEL': { category: 'match', type: 'text', description: 'AI模型名称，不填默认为gpt-4o', accessor: 'aiModel' },
      'AI_API_KEY': { category: 'match', type: 'text', description: 'AI服务API密钥，默认为空，需手动填写', accessor: 'aiApiKey' , sensitive: true },
      'AI_MATCH_PROMPT': { category: 'match', type: 'text', description: 'AI自动匹配提示词模板，不填提供默认提示词，默认提示词请查看README', accessor: 'aiMatchPrompt' },
      'USE_BANGUMI_DATA': { category: 'match', type: 'boolean', description: 'Bangumi Data 数据辅助开关，默认值：false（关闭），开启后将动画元数据缓存至本地或内存中给源调用，提升动画源的检索速度与匹配精准度并补全特定数据与番剧。\n本地和Docker部署使用时请先挂载.cache目录获得最佳体验，云部署使用时会将数据缓存至临时内存中如果体验不佳请关闭。', accessor: 'useBangumiData' },

      // 弹幕配置
      'BLOCKED_WORDS': { category: 'danmu', type: 'text', description: '屏蔽词列表', accessor: 'blockedWords' },
      'GROUP_MINUTE': { category: 'danmu', type: 'number', description: '分钟内合并去重（0 表示不按分钟合并，多源组合仍按时点去重），默认1', min: 0, max: 30, accessor: 'groupMinute' },
      'DANMU_LIMIT': { category: 'danmu', type: 'number', description: '弹幕数量限制，单位为k，即千：默认 0，表示不限制弹幕数', min: 0, max: 100, accessor: 'danmuLimit' },
      'DANMU_SIMPLIFIED_TRADITIONAL': { category: 'danmu', type: 'select', options: ['default', 'simplified', 'traditional'], description: '弹幕简繁体转换设置：default（默认不转换）、simplified（繁转简）、traditional（简转繁）', accessor: 'danmuSimplifiedTraditional' },
      'CONVERT_TOP_BOTTOM_TO_SCROLL': { category: 'danmu', type: 'boolean', description: '顶部/底部弹幕转换为浮动弹幕', accessor: 'convertTopBottomToScroll' },
      'CONVERT_COLOR': { category: 'danmu', type: 'select', options: ['default', 'white', 'color'], description: '弹幕转换颜色配置', accessor: 'convertColor' },
      'COLOR_POOL': { category: 'danmu', type: 'text', description: '自定义颜色池（CONVERT_COLOR为color时生效），不配置使用默认颜色池，格式：十进制颜色值逗号分隔', accessor: 'colorPool' },
      'GRADIENT_CHANCE': { category: 'danmu', type: 'number', min: 0, max: 100, description: '渐变色弹幕概率（CONVERT_COLOR为color时生效），单位百分比 0-100，默认 0，弹幕按此概率从渐变色带取色（随出现时间平滑流转），0 表示关闭', accessor: 'gradientChance' },
      'GRADIENT_COLORS': { category: 'danmu', type: 'text', description: '渐变色带（CONVERT_COLOR为color时生效），可填皮肤名：bilibili(默认)/sweet/cyber/sunset/ocean/mint/rainbow，或十进制颜色值逗号分隔（至少2个）', accessor: 'gradientColors' },
      'LIKE_SWITCH': { category: 'danmu', type: 'boolean', description: '弹幕点赞数显示开关，默认开启', accessor: 'likeSwitch' },
      'DANMU_WATERMARK_TEXT': { category: 'danmu', type: 'text', description: '弹幕关键词水印。留空表示关闭；非空即启用，建议 2-60 个字符。水印会混入真实弹幕，并在字符间插入零宽字符以降低被固定关键词屏蔽的风险', accessor: 'danmuWatermarkText' },
      'DANMU_WATERMARK_SECRET': { category: 'danmu', type: 'text', description: '水印溯源签名密钥，建议至少 16 个字符、优先 32 个以上。仅用于生成和校验资源+分钟级溯源签名，不向客户端返回明文；留空时只显示可见水印，不生成溯源签名', accessor: 'danmuWatermarkSecret', sensitive: true },
      'DANMU_WATERMARK_INTERVAL': { category: 'danmu', type: 'number', min: 30, max: 1800, description: '水印注入间隔（秒），默认 300，范围 30-1800；每次会加入少量随机抖动', accessor: 'danmuWatermarkInterval' },
      'DANMU_OFFSET': { category: 'danmu', type: 'text', sources: this.ALLOWED_SOURCES, description: '弹幕时间偏移配置，格式：剧名:秒 或 剧名/季:秒 或 剧名/季/集:秒，支持指定来源：剧名@来源:秒 或 剧名/季@来源1&来源2:秒，多条用逗号分隔，正数表示弹幕延后（向右），负数表示弹幕提前（向左）。支持百分比模式：在路径或来源末尾追加 %，如 东方/S03/E02@tencent%:11，按公式 原时间 * (视频时长 + 偏移秒数) / 视频时长 缩放全部弹幕时间。示例：overlord/S01:90,re-zero/S02@bilibili:120,re-zero/S02/E03@dandan&bilibili:10,东方/S03/E02@tencent%:11', accessor: 'danmuOffset' },
      'HONGGUO_MERGE_ALL_EPISODES': { category: 'danmu', type: 'boolean', description: '红果短剧合并全集弹幕，默认关闭。启用后保留真实集数，管理页获取全集前会确认并使用分片请求。', accessor: 'hongguoMergeAllEpisodes' },
      'DAN_ANY_MODE': { category: 'danmu', type: 'select', options: ['auto', 'dual', 'lite', 'full'], description: 'dan-any 解析与转换模式：lite（默认，仅轻量引擎，内存与延迟最低）、auto（按有效内存/V8 堆上限/CPU 自动选择）、dual（前台轻量 + 后台全量热切换，低配或堆预算不足时保留 Lite）、full（直接全量引擎；低堆限或大批量任务超预算时拒绝并报错；低版本 Node 可能耗时较长）', accessor: 'danAnyMode' },
      'DAN_ANY_BACKEND': { category: 'danmu', type: 'select', options: ['auto', 'wasm', 'js'], description: 'dan-any 计算后端：auto（默认，按设备内存水位、任务类型与 WasmGC 能力自动选最优后端，低内存环境不预热 WASM 防 OOM）、wasm（优先 WebAssembly）、js（强制纯 JS 后端）', accessor: 'danAnyBackend' },
      'DAN_ANY_NATIVE_DOWNGRADE': { category: 'danmu', type: 'select', options: ['raw_text', 'drop', 'off'], description: 'dan-any 高级弹幕（如 B 站 mode 7/BAS）降级策略：raw_text（默认，优先提取展示正文，无法解析的可打印文本保留原文）、drop（仅保留成功提取正文的记录，丢弃无法解析的高级弹幕）、off（关闭降级插件）', accessor: 'danAnyNativeDowngrade' },
      'DAN_ANY_EXPORT_EMBED': { category: 'danmu', type: 'select', options: ['default', 'embed', 'lossy', 'none'], description: 'dan-any 平台格式导出元数据模式：default（沿用适配器默认）、embed（嵌入无损还原元数据）、lossy（仅保留有损扩展）、none（纯净原生导出，不附带 dan_any 扩展字段）', accessor: 'danAnyExportEmbed' },
      'DANMU_OUTPUT_FORMAT': { category: 'danmu', type: 'select', options: ['json', 'xml', 'ass', ...danAnyFormats], description: '弹幕输出格式，默认json', accessor: 'danmuOutputFormat' },
      'ASS_FONT_NAME': { category: 'danmu', type: 'combo', options: this.ASS_FONT_PRESETS, description: 'ASS 字体，默认 Microsoft YaHei，可从预设选择或输入任意字体名，需播放器系统已安装', accessor: 'assFontName' },
      'ASS_FONT_SIZE': { category: 'danmu', type: 'number', min: 12, max: 96, description: 'ASS 字号，默认40', accessor: 'assFontSize' },
      'ASS_BOLD': { category: 'danmu', type: 'boolean', description: 'ASS 粗体开关，默认关闭', accessor: 'assBold' },
      'ASS_RESOLUTION': { category: 'danmu', type: 'select', options: ['720p', '1080p', '4k'], description: 'ASS 画布分辨率，默认1080p；字号、描边、行距和边距按1080p基准自动等比缩放', accessor: 'assResolution' },
      'ASS_OUTLINE': { category: 'danmu', type: 'number', min: 0, max: 10, description: 'ASS 字幕描边宽度，默认2，随分辨率等比缩放', accessor: 'assOutline' },
      'ASS_LINE_GAP': { category: 'danmu', type: 'number', min: 0, max: 20, description: 'ASS 上下轨道间距，默认2，随分辨率等比缩放', accessor: 'assLineGap' },
      'ASS_SIDE_MARGIN': { category: 'danmu', type: 'number', min: 0, max: 20, description: 'ASS 左右留白，默认2，随分辨率等比缩放', accessor: 'assSideMargin' },
      'ASS_OPACITY': { category: 'danmu', type: 'number', min: 0, max: 100, description: 'ASS 不透明度百分比，默认100', accessor: 'assOpacity' },
      'ASS_DISPLAY_AREA': { category: 'danmu', type: 'number', min: 10, max: 100, description: '滚动弹幕高度%，默认40', accessor: 'assDisplayArea' },
      'ASS_TOP_AREA': { category: 'danmu', type: 'number', min: 0, max: 100, description: '顶部高度%', accessor: 'assTopArea' },
      'ASS_BOTTOM_IGNORE_RESERVE': { category: 'danmu', type: 'boolean', description: '底部贴底', accessor: 'assBottomIgnoreReserve' },
      'ASS_SCROLL_DURATION': { category: 'danmu', type: 'number', min: 1, max: 30, description: 'ASS 滚动弹幕时长（秒），默认10', accessor: 'assScrollDuration' },
      'ASS_STATIC_DURATION': { category: 'danmu', type: 'number', min: 1, max: 30, description: 'ASS 顶部/底部弹幕时长（秒），默认5', accessor: 'assStaticDuration' },
      'DANMU_PUSH_URL': { category: 'danmu', type: 'text', description: '弹幕推送地址，示例 http://127.0.0.1:9978/action?do=refresh&type=danmaku&path= ', accessor: 'danmuPushUrl' , sensitive: true },

      // 缓存配置
      'LOCAL_CACHE_ENABLED': { category: 'cache', type: 'boolean', description: '通用文件缓存开关，默认开启且仍需已有 .cache 目录；关闭后不读取或写入通用文件缓存，包括收藏与定时计划；已配置 Upstash 时仍可持久化。不影响本地弹幕文件、Bangumi Data 或 Redis', accessor: 'localCacheEnabled' },
      'SEARCH_CACHE_MINUTES': { category: 'cache', type: 'number', description: '搜索结果缓存时间(分钟)，默认3', min: 1, max: 120, accessor: 'searchCacheMinutes' },
      'COMMENT_CACHE_MINUTES': { category: 'cache', type: 'number', description: '弹幕缓存时间(分钟)，默认3', min: 1, max: 120, accessor: 'commentCacheMinutes' },
      'COMMENT_CACHE_MIN_COUNT': { category: 'cache', type: 'number', description: '弹幕缓存最少条数，低于该值时重新获取；旧缓存多于新结果时可回退，默认100，设置0关闭条数下限', min: 0, max: 10000, accessor: 'commentCacheMinCount' },
      'COMMENT_CACHE_PERSIST': { category: 'cache', type: 'boolean', description: '弹幕与 dan-any 全量格式二级持久化开关，默认开启；开启后在已启用 Redis 或 .cache 文件缓存时将全量结果 Gzip 压缩持久化，跨重启与多实例复用', accessor: 'commentCachePersist' },
      'BANGUMI_DATA_CACHE_DAYS': { category: 'cache', type: 'number', description: 'Bangumi Data 缓存有效期(天)，设置0则每次请求时强制异步更新，默认7天', min: 0, max: 30, accessor: 'bangumiDataCacheDays' },
      'REMEMBER_LAST_SELECT': { category: 'cache', type: 'boolean', description: '记住明确手动选择的结果；自动匹配后直接获取其返回结果不会写入偏好', accessor: 'rememberLastSelect' },
      'MAX_LAST_SELECT_MAP': { category: 'cache', type: 'number', description: '记住上次选择映射缓存大小限制，默认100', min: 10, max: 1000, accessor: 'MAX_LAST_SELECT_MAP' },
      'MAX_ANIMES': { category: 'cache', type: 'number', description: '动漫标题缓存最大数量，默认100', min: 100, max: 1000, accessor: 'MAX_ANIMES' },
      'UPSTASH_REDIS_REST_URL': { category: 'cache', type: 'text', description: 'Upstash Redis请求链接', accessor: 'redisUrl' , sensitive: true },
      'UPSTASH_REDIS_REST_TOKEN': { category: 'cache', type: 'text', description: 'Upstash Redis访问令牌', accessor: 'redisToken' , sensitive: true },
      'LOCAL_REDIS_URL': { category: 'cache', type: 'text', description: '本地 Redis 连接URL，示例：redis://:password@127.0.0.1:6379/0，只支持本地部署和docker部署', accessor: 'localRedisUrl' , sensitive: true },

      // 系统配置
      'UI_THEME': { category: 'system', type: 'select', options: ['lavender', 'shinyo', 'sakura', 'tianyi', 'hatsune', 'sakuragi', 'violet', 'amber'], description: '管理界面主题', accessor: 'uiTheme' },
      'LOG_LEVEL': { category: 'system', type: 'select', options: ['debug', 'info', 'warn', 'error'], description: '日志级别配置', accessor: 'logLevel' },
      'PROXY_URL': { category: 'system', type: 'text', description: '代理/反代地址', accessor: 'proxyUrl' , sensitive: true },
      'TMDB_API_KEY': { category: 'system', type: 'text', description: 'TMDB API密钥', accessor: 'tmdbApiKey' , sensitive: true },
      'DEPLOY_PLATFROM_ACCOUNT': { category: 'system', type: 'text', description: '部署平台账号ID', accessor: 'deployPlatformAccount' , sensitive: true },
      'DEPLOY_PLATFROM_PROJECT': { category: 'system', type: 'text', description: '部署平台项目名称', accessor: 'deployPlatformProject' , sensitive: true },
      'DEPLOY_PLATFROM_TOKEN': { category: 'system', type: 'text', description: '部署平台访问令牌', accessor: 'deployPlatformToken' , sensitive: true },
      'NODE_TLS_REJECT_UNAUTHORIZED': { category: 'system', type: 'number', description: '在建立 HTTPS 连接时是否验证服务器的 SSL/TLS 证书，0表示忽略，默认为1', min: 0, max: 1, accessor: 'NODE_TLS_REJECT_UNAUTHORIZED' },
      'IP_BLACKLIST': { category: 'system', type: 'text', description: 'IP 黑名单列表，支持逗号/分号/换行分隔，支持 /regex/ 或 /regex/i 正则，支持 IPv4/IPv6 CIDR（如 10.0.0.0/4、2001:db8::/64）。命中则拒绝请求', accessor: 'ipBlacklist' , sensitive: true },
      'SSRF_CHECK_MODE': { category: 'system', type: 'select', options: ['auto', 'strict', 'host-only'], description: 'SSRF 出站校验模式：auto（默认，自建 Node/Docker 自动放行标准透明代理 FakeIP DNS 解析段，Vercel/Netlify/EdgeOne/Cloudflare/HuggingFace 等云与 Serverless 容器自动收紧为纯严格模式）、strict（始终严格校验 DNS 且不启用默认 FakeIP 白名单）、host-only（保留 URL/重定向主机校验并跳过 DNS IP 校验）', accessor: 'ssrfCheckMode' },
      'SSRF_ALLOW_CIDRS': { category: 'system', type: 'text', description: 'SSRF DNS 解析结果额外放行的 IP/CIDR 列表（仅作用于域名 DNS 解析，不放行 URL 字面 IP；命中时跳过连接 IP 固定）。逗号/分号/换行分隔，填 none 可在 auto 模式下禁用默认 FakeIP 白名单', accessor: 'ssrfAllowCidrs' },
    };
    
    // 配置目录是展示名的唯一来源，按其中 accessor 注册追踪映射
    registerTraceConfigAccessors(envVarConfig);

    return {
      vodAllowedPlatforms: this.VOD_ALLOWED_PLATFORMS,
      allowedPlatforms: this.ALLOWED_PLATFORMS,
      token: this.get('TOKEN', '87654321', 'string', true), // token，默认为87654321
      adminToken: this.get('ADMIN_TOKEN', '', 'string', true), // admin token，用于系统管理访问控制
      favoriteRequireAdmin: this.get('FAVORITE_REQUIRE_ADMIN', false, 'boolean'), // 收藏写入和管理接口是否必须使用 admin token；列表始终公开
      localDanmuNotRequireAdmin: this.get('LOCAL_DANMU_NOT_REQUIRE_ADMIN', false, 'boolean'),
      sourceOrderArr: this.resolveSourceOrder(), // 源排序
      sourceChannels: this.get('SOURCE_CHANNELS', '', 'string'), // 弹幕源请求通道及回退顺序
      mergeSourcePairs: mergeSourcePairs, // 源合并配置，用于将源合并获取
      customMergeRules: this.resolveCustomMergeRules(), // 合并映射表，用于自定义源合并行为。
      otherServer: this.get('OTHER_SERVER', 'https://api.danmu.icu', 'string', true), // 第三方弹幕服务器
      customSourceApiUrl: this.get('CUSTOM_SOURCE_API_URL', '', 'string', true), // 自定义弹幕源API地址，默认为空，配置后还需在SOURCE_ORDER添加custom源
      vodServers: this.resolveVodServers(), // vod站点配置，格式：名称@URL,名称@URL
      vodReturnMode: this.get('VOD_RETURN_MODE', 'fastest', 'string').toLowerCase(), // vod返回模式：all（所有站点）或 fastest（最快的站点）
      vodRequestTimeout: this.get('VOD_REQUEST_TIMEOUT', '10000', 'string'), // vod超时时间（默认10秒）
      bilibliCookie: this.get('BILIBILI_COOKIE', '', 'string', true), // b站cookie
      bilibiliAccessKey: this.get('BILIBILI_ACCESS_KEY', '', 'string', true), // B站App access_key
      doubanCookie: this.get('DOUBAN_COOKIE', '', 'string', true), // 豆瓣cookie
      youkuConcurrency: Math.min(this.get('YOUKU_CONCURRENCY', 8, 'number'), 16), // 优酷并发配置
      tencentConcurrency: Math.max(1, Math.min(this.get('TENCENT_CONCURRENCY', 100, 'number'), 200)), // 腾讯弹幕分片并发配置
      iqiyiConcurrency: Math.max(1, Math.min(this.get('IQIYI_CONCURRENCY', 100, 'number'), 200)), // 爱奇艺弹幕分片并发配置
      dandanplayAccount: this.get('DANDANPLAY_ACCOUNT', '', 'string', true), // 弹弹play账号，dandan 源使用
      dandanplayPassword: this.get('DANDANPLAY_PASSWORD', '', 'string', true), // 弹弹play密码，dandan 源使用
      hongguoDeviceIdentity: this.get('HONGGUO_DEVICE_IDENTITY', '', 'string', true),
      maiduiduiDeviceIdentity: this.get('MAIDUIDUI_DEVICE_IDENTITY', '', 'string', true),
      maiduiduiWebToken: this.get('MAIDUIDUI_WEB_TOKEN', '', 'string', true),
      platformOrderArr: platformOrderArr, // 自动匹配优选平台
      titlePlatformMap: this.resolveTitleMappingTable('TITLE_PLATFORM_MAP', platformTitleKey, value => normalizePlatformGroup(value, this.ALLOWED_PLATFORMS)),
      animeTitleFilter: this.resolveAnimeTitleFilter(), // 剧名正则过滤
      episodeTitleFilter: this.resolveEpisodeTitleFilter(), // 剧集标题正则过滤
      titleNoiseFilter: this.resolveTitleNoiseFilter(), // 剧名杂音清理规则
      blockedWords: this.get('BLOCKED_WORDS', '', 'string'), // 屏蔽词列表
      groupMinute: Math.min(this.get('GROUP_MINUTE', 1, 'number'), 30), // 分钟内合并去重（默认 1，最大值30，0 表示不按分钟合并，多源仍按时点去重）
      danmuLimit: this.get('DANMU_LIMIT', 0, 'number'), // 等间隔采样限制弹幕总数，单位为k，即千：默认 0，表示不限制弹幕数，若改为5，弹幕总数在超过5000的情况下会将弹幕数控制在5000
      uiTheme: this.get('UI_THEME', 'lavender', 'string').toLowerCase(), // 管理界面主题
      proxyUrl: this.get('PROXY_URL', '', 'string', true), // 代理/反代地址
      danmuSimplifiedTraditional: this.get('DANMU_SIMPLIFIED_TRADITIONAL', 'default', 'string'), // 弹幕简繁体转换设置：default（默认不转换）、simplified（繁转简）、traditional（简转繁）
      danmuPushUrl: this.get('DANMU_PUSH_URL', '', 'string', true), // 代理/反代地址
      likeSwitch: this.get('LIKE_SWITCH', true, 'boolean'), // 弹幕点赞数显示开关，默认开启
      danmuWatermarkText: this.get('DANMU_WATERMARK_TEXT', '', 'string'), // 弹幕关键词水印，非空即启用
      danmuWatermarkSecret: this.get('DANMU_WATERMARK_SECRET', '', 'string', true), // 水印溯源签名密钥
      danmuWatermarkInterval: this.get('DANMU_WATERMARK_INTERVAL', 300, 'number'), // 水印注入间隔（秒）
      danmuOffset: this.get('DANMU_OFFSET', '', 'string'), // 弹幕时间偏移配置
      danmuOffsetRules: parseOffsetRules(this.get('DANMU_OFFSET', '', 'string')), // 解析后的偏移规则（缓存）
      tmdbApiKey: this.get('TMDB_API_KEY', '', 'string', true), // TMDB API KEY
      redisUrl: this.get('UPSTASH_REDIS_REST_URL', '', 'string', true), // upstash redis url
      redisToken: this.get('UPSTASH_REDIS_REST_TOKEN', '', 'string', true), // upstash redis url
      localCacheEnabled: this.get('LOCAL_CACHE_ENABLED', true, 'boolean'), // 允许使用已有 .cache 目录保存通用文件缓存
      localRedisUrl: this.get('LOCAL_REDIS_URL', '', 'string', true), // 本地 Redis 连接URL，示例：redis://:password@127.0.0.1:6379/0，只支持本地部署和docker部署
      rateLimitMaxRequests: this.get('RATE_LIMIT_MAX_REQUESTS', 3, 'number'), // 限流配置：时间窗口内最大请求次数（默认 3，0表示不限流）
      enableAnimeEpisodeFilter: this.get('ENABLE_ANIME_EPISODE_FILTER', false, 'boolean'), // 控制手动搜索的时候是否根据ANIME_TITLE_FILTER进行剧名过滤以及根据EPISODE_TITLE_FILTER进行集标题过滤（默认 false，禁用过滤）
      logLevel: this.get('LOG_LEVEL', 'info', 'string'), // 日志级别配置（默认 info，可选值：error, warn, info）
      searchCacheMinutes: this.get('SEARCH_CACHE_MINUTES', 3, 'number'), // 搜索结果缓存时间配置（分钟，默认 3）
      commentCacheMinutes: this.get('COMMENT_CACHE_MINUTES', 3, 'number'), // 弹幕缓存时间配置（分钟，默认 3）
      commentCacheMinCount: this.get('COMMENT_CACHE_MIN_COUNT', 100, 'number'), // 弹幕最少条数下限（默认 100，0 表示关闭）
      commentCachePersist: this.get('COMMENT_CACHE_PERSIST', true, 'boolean'), // 弹幕与全量格式二级持久化开关（默认 true）
      hongguoMergeAllEpisodes: this.get('HONGGUO_MERGE_ALL_EPISODES', false, 'boolean'), // 红果短剧是否合并全集弹幕（默认 false）
      danAnyMode: (() => {
        const value = this.get('DAN_ANY_MODE', 'lite', 'string').trim().toLowerCase();
        return ['auto', 'dual', 'lite', 'full'].includes(value) ? value : 'lite';
      })(),
      danAnyBackend: (() => {
        const value = this.get('DAN_ANY_BACKEND', 'auto', 'string').trim().toLowerCase();
        return ['auto', 'wasm', 'js'].includes(value) ? value : 'auto';
      })(),
      danAnyNativeDowngrade: (() => {
        const value = this.get('DAN_ANY_NATIVE_DOWNGRADE', 'raw_text', 'string').trim().toLowerCase();
        return ['raw_text', 'drop', 'off'].includes(value) ? value : 'raw_text';
      })(),
      danAnyExportEmbed: (() => {
        const value = this.get('DAN_ANY_EXPORT_EMBED', 'default', 'string').trim().toLowerCase();
        return ['default', 'embed', 'lossy', 'none'].includes(value) ? value : 'default';
      })(),
      convertTopBottomToScroll: this.get('CONVERT_TOP_BOTTOM_TO_SCROLL', false, 'boolean'), // 顶部/底部弹幕转换为浮动弹幕配置（默认 false，禁用转换）
      convertColor: this.get('CONVERT_COLOR', 'default', 'string'), // 弹幕转换颜色配置，支持 default、white、color（默认 default，禁用转换）
      colorPool: this.get('COLOR_POOL', '16777215,16777215,16777215,16777215,16777215,16777215,16777215,16777215,16744319,16752762,16774799,9498256,8388564,8900346,14204888,16758465', 'string'), // 自定义颜色池，CONVERT_COLOR为color时生效
      gradientChance: this.get('GRADIENT_CHANCE', 0, 'number'), // 渐变色弹幕出现概率（百分比），CONVERT_COLOR为color时生效，0 表示关闭
      gradientColors: this.get('GRADIENT_COLORS', '16478873,3389695', 'string'), // 渐变色带（B站标准粉蓝 #FB7299→#33B8FF），CONVERT_COLOR为color时生效
      danmuOutputFormat: this.get('DANMU_OUTPUT_FORMAT', 'json', 'string'), // 弹幕输出格式配置（默认 json，可选值：json, xml, ...danAnyFormats）
      assFontName: this.get('ASS_FONT_NAME', 'Microsoft YaHei', 'string'),
      assFontSize: this.get('ASS_FONT_SIZE', '40', 'string'),
      assBold: this.get('ASS_BOLD', false, 'boolean'),
      assResolution: this.get('ASS_RESOLUTION', '1080p', 'string'),
      assOutline: this.get('ASS_OUTLINE', '2', 'string'),
      assLineGap: this.get('ASS_LINE_GAP', '2', 'string'),
      assSideMargin: this.get('ASS_SIDE_MARGIN', '2', 'string'),
      assOpacity: this.get('ASS_OPACITY', '100', 'string'),
      assDisplayArea: this.get('ASS_DISPLAY_AREA', '40', 'string'),
      assTopArea: this.get('ASS_TOP_AREA', '0', 'string'),
      assBottomIgnoreReserve: this.get('ASS_BOTTOM_IGNORE_RESERVE', false, 'boolean'),
      assScrollDuration: this.get('ASS_SCROLL_DURATION', '10', 'string'),
      assStaticDuration: this.get('ASS_STATIC_DURATION', '5', 'string'),
      strictTitleMatch: this.get('STRICT_TITLE_MATCH', false, 'boolean'), // 严格标题匹配模式配置（默认 false，宽松模糊匹配）
      titleToChinese: this.get('TITLE_TO_CHINESE', false, 'boolean'), // 外语标题转换中文开关
      animeTitleSimplified: this.get('ANIME_TITLE_SIMPLIFIED', false, 'boolean'), // 搜索的剧名标题自动繁转简
      titleMappingTable: this.resolveTitleMappingTable(), // 剧名映射表，用于自动匹配时替换标题进行搜索
      titleMappingTableUrl: this.get('TITLE_MAPPING_TABLE_URL', '', 'string', true), // 远程剧名映射表地址（由用户托管维护，自动拉取生效）
      autoMatchMappingTable: this.resolveAutoMatchMappingTable(), // 自动匹配标题/季度/集数映射规则
      autoMatchMappingTableUrl: this.get('AUTO_MATCH_MAPPING_TABLE_URL', '', 'string', true), // 远程季集映射表地址
      ipBlacklist: this.resolveIpBlacklist(), // IP 黑名单（支持正则）
      ssrfCheckMode: this.resolveSsrfCheckMode(),
      ssrfAllowCidrs: this.resolveSsrfAllowCidrs(),
      aiProvider: aiProvider,
      aiBaseUrl: this.get('AI_BASE_URL', 'https://api.openai.com/v1', 'string'), // AI服务基础URL
      aiModel: this.get('AI_MODEL', 'gpt-4o', 'string'), // AI模型名称
      aiApiKey: this.get('AI_API_KEY', '', 'string', true), // AI服务API密钥
      aiMatchPrompt: configuredAiMatchPrompt.trim() ? configuredAiMatchPrompt : defaultPrompt, // AI自动匹配提示词模板
      useBangumiData: this.get('USE_BANGUMI_DATA', false, 'boolean'), // Bangumi Data 数据辅助开关
      rememberLastSelect: this.get('REMEMBER_LAST_SELECT', true, 'boolean'), // 是否记住手动选择结果，用于match自动匹配时优选上次的选择（默认 true，记住）
      MAX_LAST_SELECT_MAP: this.get('MAX_LAST_SELECT_MAP', 100, 'number'), // 记住上次选择映射缓存大小限制（默认 100）
      MAX_ANIMES: this.get('MAX_ANIMES', 100, 'number'), // 动漫标题缓存最大数量（默认 100）
      bangumiDataCacheDays: this.get('BANGUMI_DATA_CACHE_DAYS', 7, 'number'), // Bangumi Data 缓存有效期(天)，默认7天
      deployPlatformAccount: this.get('DEPLOY_PLATFROM_ACCOUNT', '', 'string', true), // 部署平台账号ID配置（默认空）
      deployPlatformProject: this.get('DEPLOY_PLATFROM_PROJECT', '', 'string', true), // 部署平台项目名称配置（默认空）
      deployPlatformToken: this.get('DEPLOY_PLATFROM_TOKEN', '', 'string', true), // 部署平台项目名称配置（默认空）
      NODE_TLS_REJECT_UNAUTHORIZED: this.get('NODE_TLS_REJECT_UNAUTHORIZED', 1, 'number'), // 在建立 HTTPS 连接时是否验证服务器的 SSL/TLS 证书，0表示忽略，默认为1
      envVarConfig: envVarConfig // 环境变量分类和描述映射
    };
  }
}
