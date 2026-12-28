import { normalizeAiProvider } from './ai-verify-util.js';
import { httpPost } from "./http-util.js";
import { log } from "./log-util.js";

// =====================
// AI客户端工具
// =====================

const MAX_CHAT_ATTEMPTS = 3;
const MAX_TOKENS_PARAM = 'max_tokens';
const MAX_COMPLETION_TOKENS_PARAM = 'max_completion_tokens';

// 按 baseURL + 模型缓存已确认可用的请求参数，避免每次请求都先触发一次参数错误
const modelParamCache = new Map();

function buildCacheKey(baseURL, model) {
  return `${baseURL}|${model}`;
}

function getApiError(data) {
  if (!data || typeof data !== 'object' || !data.error) return null;
  return data.error;
}

function getApiErrorMessage(data) {
  const error = getApiError(data);
  if (!error) return '';
  if (typeof error === 'string') return error;
  return error.message || '';
}

// 只提取错误说明，不回显请求、验证失败的 input 或整个响应对象。
function decisionErrorMessage(data, apiKey) {
  const detail = Array.isArray(data?.detail) ? data.detail[0]?.msg : data?.detail;
  const message = [getApiErrorMessage(data), data?.message, detail, data?.error_description, data]
    .find(value => typeof value === 'string' && value.trim());
  if (!message || /^\s*</.test(message)) return '';

  // 先遮罩再截断，避免在截断处泄漏部分密钥。
  let text = message;
  if (apiKey) text = text.replaceAll(apiKey, '***').replaceAll(encodeURIComponent(apiKey), '***');
  return text
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/\b(?:Bearer|Basic)\s+\S+/gi, '***')
    .replace(/\b(?:authorization|x-goog-api-key|(?:x-)?api[-_ ]?key|(?:access[-_])?token|password|secret|cookie|key)["']?\s*[:=]\s*.*/i, '***')
    .trim().slice(0, 240);
}

function getApiErrorText(data) {
  const error = getApiError(data);
  if (!error) return '';
  if (typeof error === 'string') return error.toLowerCase();
  return [error.message, error.code, error.param]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

function isUnsupportedTokenParam(data, tokenParam) {
  const error = getApiError(data);
  if (!error) return false;
  if (typeof error === 'object' && error.param === tokenParam) return true;

  const text = getApiErrorText(data);
  if (tokenParam === MAX_TOKENS_PARAM) {
    return text.includes(MAX_COMPLETION_TOKENS_PARAM) ||
      (text.includes(MAX_TOKENS_PARAM) && /unsupported|not supported|invalid|unknown/.test(text));
  }
  return /max_completion_tokens.*(unsupported|not supported|invalid|unknown)/.test(text) ||
    /(unsupported|not supported|invalid|unknown).*max_completion_tokens/.test(text);
}

function isUnsupportedTemperature(data) {
  const error = getApiError(data);
  if (!error) return false;
  if (typeof error === 'object' && error.param === 'temperature') return true;

  const text = getApiErrorText(data);
  return text.includes('temperature') &&
    /unsupported|not supported|invalid|unknown|only the default/.test(text);
}

function buildChatBody({ model, messages, tokenParam, maxTokens, temperature, includeTemperature, thinking }) {
  const body = {
    model,
    messages,
    stream: false,
  };
  body[tokenParam] = maxTokens;
  if (includeTemperature) {
    body.temperature = temperature;
  }
  // DeepSeek defaults to thinking mode. Selection/verification can explicitly
  // request final text without spending the output budget on reasoning.
  if (thinking !== undefined && /deepseek/i.test(model)) {
    body.thinking = { type: thinking ? 'enabled' : 'disabled' };
  }
  return body;
}

// 代理可直接提供完整端点。仅在基础路径后追加协议路径，保留查询参数。
function resolveEndpoint(baseURL, path) {
  const url = new URL(baseURL);
  const prefix = url.pathname.replace(/\/+$/, '');
  if (prefix.endsWith('/' + path)) return baseURL;
  url.pathname = prefix + '/' + path;
  return url.href;
}

export default class AIClient {
  constructor({ provider = 'openai', apiKey, baseURL = 'https://api.openai.com/v1', model = 'gpt-4o', systemPrompt = '' }) {
    this.provider = normalizeAiProvider(provider);
    this.apiKey = apiKey
    this.baseURL = baseURL
    this.model = model
    this.systemPrompt = systemPrompt
  }

  async chat(messages, options = {}) {
    const model = options.model || this.model;
    const maxTokens = options.maxTokens ?? 8192;
    const temperature = options.temperature ?? 0.0;
    const thinking = options.thinking;
    const endpoint = resolveEndpoint(this.baseURL, 'chat/completions');
    const cacheKey = buildCacheKey(endpoint, model);
    const cachedParams = modelParamCache.get(cacheKey);

    let tokenParam = cachedParams?.tokenParam || MAX_TOKENS_PARAM;
    let includeTemperature = !cachedParams?.omitTemperature;
    let tokenParamSwitched = false;
    let temperatureSwitched = false;

    for (let attempt = 0; attempt < MAX_CHAT_ATTEMPTS; attempt++) {
      const body = buildChatBody({
        model,
        messages,
        tokenParam,
        maxTokens,
        temperature,
        includeTemperature,
        thinking,
      });

      const res = await httpPost(endpoint, JSON.stringify(body), {
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${this.apiKey}`,
        },
        timeout: 60000,
        validStatusCodes: [400, 422]
      });
      const data = res.data;
      const apiError = getApiError(data);

      if (apiError || res.status >= 400) {
        if (!tokenParamSwitched && isUnsupportedTokenParam(data, tokenParam)) {
          const nextTokenParam = tokenParam === MAX_TOKENS_PARAM
            ? MAX_COMPLETION_TOKENS_PARAM
            : MAX_TOKENS_PARAM;
          log("info", `[system] [ai] 模型 ${model} 不支持 ${tokenParam}，改用 ${nextTokenParam} 重试`);
          tokenParam = nextTokenParam;
          tokenParamSwitched = true;
          continue;
        }

        if (includeTemperature && !temperatureSwitched && isUnsupportedTemperature(data)) {
          log("info", `[system] [ai] 模型 ${model} 不支持自定义 temperature，移除该参数后重试`);
          includeTemperature = false;
          temperatureSwitched = true;
          continue;
        }

        const message = getApiErrorMessage(data)
          || (typeof data === 'string' ? data : 'Unknown error');
        throw new Error(`AI API error ${res.status}: ${message}`);
      }

      const choice = data?.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        const finishReason = choice?.finish_reason || 'unknown';
        const completionTokens = data?.usage?.completion_tokens ?? 'unknown';
        const reasoningTokens = data?.usage?.completion_tokens_details?.reasoning_tokens ?? 'unknown';
        // Report only response metadata; reasoning_content is not a final answer.
        const error = new Error(`AI returned empty final content (finish_reason=${finishReason}, completion_tokens=${completionTokens}, reasoning_tokens=${reasoningTokens})`);
        error.code = 'AI_EMPTY_RESPONSE';
        throw error;
      }
      modelParamCache.set(cacheKey, {
        tokenParam,
        omitTemperature: !includeTemperature,
      });
      return content;
    }
    throw new Error(`AI API error: failed after ${MAX_CHAT_ATTEMPTS} attempts`);
  }

  // 单轮对话快捷方法
  async ask(prompt, options = {}) {
    const messages = []
    if (this.systemPrompt) {
      messages.push({ role: 'system', content: this.systemPrompt })
    }
    messages.push({ role: 'user', content: prompt })
    return this.chat(messages, options)
  }

  // 多轮对话，自动维护历史
  session(options = {}) {
    const history = []
    const chat = this.chat.bind(this)  // 在这里固定好 this
    const systemPrompt = this.systemPrompt

    if (systemPrompt) {
        history.push({ role: 'system', content: systemPrompt })
    }

    return {
        async send(userMessage) {
            history.push({ role: 'user', content: userMessage })
            const reply = await chat(history, options)  // 直接用 chat，不依赖 this
            history.push({ role: 'assistant', content: reply })
            return reply
        },
        clear() {
            history.length = 0
            if (systemPrompt) {
                history.push({ role: 'system', content: systemPrompt })
            }
        },
        getHistory() {
            return [...history]
        },
    }
  }

  async decide(input, instructions, criteria) {
    const gemini = this.provider === 'gemini-decision';
    if (!gemini && this.provider !== 'systemone' && this.provider !== 'jev') {
      throw new Error('不支持的 AI_PROVIDER，请选择 openai、systemone、jev 或 gemini-decision');
    }
    if (this.baseURL.replace(/\/+$/, '') === 'https://api.openai.com/v1') {
      throw new Error('请设置决策模型对应的 AI_BASE_URL');
    }

    const body = {
      model: this.model,
      ...(gemini ? { input } : { state: input }),
      questions: { match: { type: 'choice', instructions, criteria } },
    };
    const auth = gemini ? { 'x-goog-api-key': this.apiKey } : { Authorization: `Bearer ${this.apiKey}` };
    const path = gemini ? 'decisions' : 'systemone';
    const { status, data } = await httpPost(resolveEndpoint(this.baseURL, path), JSON.stringify(body), {
      headers: { 'Content-Type': 'application/json', ...auth },
      timeout: 60000,
      allow_redirects: false,
      sensitive: true,
      validStatusCodes: [400, 401, 403, 404, 422, 429],
    });
    if (status !== 200 || data?.error) {
      const message = decisionErrorMessage(data, this.apiKey);
      throw new Error(`AI 决策请求失败 (HTTP ${status})${message ? ': ' + message : ''}`);
    }
    const answer = data?.answers?.match;
    if (answer?.type !== 'choice' ||
        typeof answer.choice !== 'string' || !Object.hasOwn(criteria, answer.choice)) {
      throw new Error(`AI 决策响应无效 (HTTP ${status})`);
    }
    return answer.choice;
  }

  async selectAnime(matchData) {
    if (this.provider !== 'openai') {
      // 两个接口均最多允许 255 个选项，为拒选保留一个，避免截断候选。
      const { animes, ...query } = matchData;
      if (!animes.length || animes.length > 254) return null;
      const keys = animes.map((_, i) => `anime_${i}`);
      const criteria = { none: '没有合适的候选或信息不足' };
      animes.forEach((anime, i) => { criteria[keys[i]] = JSON.stringify(anime); });
      const choice = await this.decide(JSON.stringify(query), this.systemPrompt, criteria);
      return choice === 'none' ? null : keys.indexOf(choice);
    }

    // userPrompt 只传入结构化数据
    const userPrompt = JSON.stringify(matchData, null, 2);

    const aiResponse = await this.ask(userPrompt, { thinking: false });
    log("info", `[system] [match] AI match response: ${aiResponse}`);

    let parsedResponse;
    try {
      const jsonMatch = aiResponse.match(/```json\s*([\s\S]*?)\s*```|```([\s\S]*?)\s*```|({[\s\S]*})/);
      const jsonString = jsonMatch ? (jsonMatch[1] || jsonMatch[2] || jsonMatch[3]) : aiResponse;
      parsedResponse = JSON.parse(jsonString.trim());
    } catch (parseError) {
      log("error", `[system] [match] Failed to parse AI response: ${parseError.message}`);
      return null;
    }

    return parsedResponse.animeIndex;
  }

  async verify() {
    try {
        if (this.provider !== 'openai') {
          const reply = await this.decide('OK', 'Choose the matching text.', { ok: 'OK', other: 'Other' });
          if (reply !== 'ok') throw new Error('AI 决策验证失败');
          return { ok: true, reply };
        }
        const result = await this.ask('Reply with OK only.', { maxTokens: 128, thinking: false })
        return { ok: true, reply: result }
    } catch (err) {
        return { ok: false, error: err.message }
    }
  }
}
