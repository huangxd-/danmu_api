import { danAnyFormatCatalog } from '../../utils/dan-any.js';

const PLAYER_FORMATS = new Set(['ddplay.json', 'dplayer.json', 'artplayer.json', 'vod.json', 'animeko.json', 'generic.delimited']);
const DANUNI_FORMATS = new Set(['danuni.v3.bundle', 'danuni.v2.json', 'danuni.v2.binpb']);

function escapeSelectText(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildDanAnyExportOptgroups() {
  const playerOptions = danAnyFormatCatalog.filter(item => PLAYER_FORMATS.has(item.format));
  const danuniOptions = danAnyFormatCatalog.filter(item => DANUNI_FORMATS.has(item.format));
  const platformOptions = danAnyFormatCatalog.filter(
    item => !PLAYER_FORMATS.has(item.format) && !DANUNI_FORMATS.has(item.format),
  );
  const renderGroup = (label, items) => {
    if (!items.length) return '';
    const options = items
      .map(item => `<option value="${escapeSelectText(item.format)}">${escapeSelectText(item.displayName)} (${escapeSelectText(item.format)})</option>`)
      .join('');
    return `<optgroup label="${escapeSelectText(label)}">${options}</optgroup>`;
  };
  return renderGroup('播放器 / 弹幕库格式', playerOptions)
    + renderGroup('视频平台格式', platformOptions)
    + renderGroup('DanUni 标准格式', danuniOptions);
}

const danAnyExportOptgroupsHtml = buildDanAnyExportOptgroups();

// language=JavaScript
export const apitestJsContent = /* javascript */ `
async function parseDanmuApiResponse(response) {
    const isJson = (response.headers.get('content-type') || '').toLowerCase().includes('json');
    return { data: await (isJson ? response.json() : response.text()), format: isJson ? 'json' : 'text' };
}

// API 配置
const apiConfigs = {
    searchAnime: {
        name: '搜索动漫',
        method: 'GET',
        path: '/api/v2/search/anime',
        params: [
            { name: 'keyword', label: '关键词 或 播放链接URL', type: 'text', required: true, placeholder: '示例: 生万物 或 http://v.qq.com/x/cover/rjae621myqca41h/j0032ubhl9s.html' }
        ]
    },
    searchEpisodes: {
        name: '搜索剧集',
        method: 'GET',
        path: '/api/v2/search/episodes',
        params: [
            { name: 'anime', label: '动漫名称', type: 'text', required: true, placeholder: '示例: 生万物' },
            { name: 'episode', label: '集', type: 'text', required: false, placeholder: '示例: 1, movie' }
        ]
    },
    matchAnime: {
        name: '匹配动漫',
        method: 'POST',
        path: '/api/v2/match',
        params: [
            { name: 'fileName', label: '文件名', type: 'text', required: true, placeholder: '示例: 生万物 S02E08, 无忧渡.S02E08.2160p.WEB-DL.H265.DDP.5.1, 爱情公寓.ipartment.2009.S02E08.H.265.25fps.mkv, 亲爱的X S02E08, 宇宙Marry Me? S02E08' }
        ]
    },
    getBangumi: {
        name: '获取番剧详情',
        method: 'GET',
        path: '/api/v2/bangumi/:animeId',
        params: [
            { name: 'animeId', label: '动漫ID', type: 'text', required: true, placeholder: '示例: 236379' }
        ]
    },
    getComment: {
        name: '获取弹幕',
        method: 'GET',
        path: '/api/v2/comment/:commentId',
        params: [
            { name: 'commentId', label: '弹幕ID', type: 'text', required: true, placeholder: '示例: 10009' },
            { name: 'format', label: '格式', type: 'select', required: false, placeholder: '可选: json、xml 或 ass', options: ['json', 'xml', 'ass'] },
            { name: 'duration', label: '附带时长', type: 'select', required: false, placeholder: '可选: true或false', options: ['true', 'false'] },
            { name: 'segmentflag', label: '分片标志', type: 'select', required: false, placeholder: '可选: true或false', options: ['true', 'false'] }
        ]
    },
    getSegmentComment: {
        name: '获取分片弹幕',
        method: 'POST',
        path: '/api/v2/segmentcomment',
        params: [
            { name: 'format', label: '格式', type: 'select', required: false, placeholder: '可选: json、xml 或 ass', options: ['json', 'xml', 'ass'] },
        ],
        hasBody: true,
        bodyType: 'json'
    }
};

// 弹幕测试全局状态
let danmuTestState = {
    allComments: [],
    filteredComments: [],
    currentFilter: 'all',
    displayedCount: 0,
    pageSize: 500,
    currentEpisodeId: null,
    currentMatchSource: '',
    currentTitle: '',
    currentDuration: 0,
    currentCollectionEpisodeCount: 0,
    currentSourceUrl: '',
    currentSearchQuery: '',
    currentCallTrace: null,
    currentManualSearchCallTraceBase: null,
    currentManualEpisodeCallTraceBase: null,
    nextDanmuRequestId: 0,
    activeDanmuRequestId: 0,
    analyticsRequest: null,
    nextDanmuFlowRequestId: 0,
    activeDanmuFlowRequestId: 0,
    nextManualBangumiRequestId: 0,
    activeManualBangumiRequestId: 0,
    favoriteSearchKeyword: '',
    favoriteAnimeTitle: '',
    favoriteKeyword: '',
    isFavorite: false
};

let favoriteState = {
    items: [], loading: false, error: '', loaded: false, searchQuery: '',
    scheduledRefreshSupported: false, favoriteSupported: false,
    favoriteSupportMessage: ''
};

// 初始化接口调试界面
function initApiTestInterface() {
    const apiSelect = document.getElementById('api-select');
    if (apiSelect) {
        apiSelect.addEventListener('keypress', function(event) {
            if (event.key === 'Enter') { loadApiParams(); }
        });
    }
    const autoInput = document.getElementById('auto-match-filename');
    if (autoInput) {
        autoInput.addEventListener('keypress', function(event) {
            if (event.key === 'Enter') { autoMatchTest(); }
        });
    }
    const manualInput = document.getElementById('manual-search-keyword');
    if (manualInput) {
        manualInput.addEventListener('keypress', function(event) {
            if (event.key === 'Enter') { manualSearchAnime(); }
        });
        manualInput.addEventListener('input', resetManualFavoriteButton);
    }
}

// 为参数输入框添加回车事件监听
function attachEnterEventToParams() {
    // 延迟执行，确保DOM元素已经渲染
    setTimeout(() => {
        // 获取所有参数输入框
        const paramInputs = document.querySelectorAll('#params-form input[type="text"], #params-form textarea, #params-form select');
        paramInputs.forEach(input => {
            // 移除之前的事件监听器（避免重复绑定）
            input.removeEventListener('keypress', handleParamInputEnter);
            // 添加新的事件监听器
            input.addEventListener('keypress', handleParamInputEnter);
        });
    }, 100);
}

function updateCommentDurationFieldVisibility() {
    const apiSelect = document.getElementById('api-select');
    const durationGroup = document.querySelector('#params-form [data-param-name="duration"]');
    const durationInput = document.getElementById('param-duration');
    const formatInput = document.getElementById('param-format');

    if (!durationGroup) return;

    const isCommentApi = apiSelect && apiSelect.value === 'getComment';
    const formatValue = formatInput ? formatInput.value.toLowerCase() : '';
    const shouldShowDuration = isCommentApi && (formatValue === '' || formatValue === 'json');

    durationGroup.style.display = shouldShowDuration ? '' : 'none';
    if (!shouldShowDuration && durationInput) {
        durationInput.value = '';
    }
}

function bindCommentDurationFieldVisibility() {
    const formatInput = document.getElementById('param-format');
    if (!formatInput) return;
    formatInput.addEventListener('change', updateCommentDurationFieldVisibility);
    updateCommentDurationFieldVisibility();
}

// 处理参数输入框的回车事件
function handleParamInputEnter(event) {
    if (event.key === 'Enter') {
        // 触发测试API按钮的点击事件
        const testButton = document.querySelector('#api-params .btn-success');
        if (testButton) {
            testButton.click();
        }
    }
}

// 接口调试相关
function loadApiParams() {
    const select = document.getElementById('api-select');
    const apiKey = select.value;
    const paramsDiv = document.getElementById('api-params');
    const formDiv = document.getElementById('params-form');

    if (!apiKey) {
        paramsDiv.style.display = 'none';
        return;
    }

    const config = apiConfigs[apiKey];
    paramsDiv.style.display = 'block';

    let html = '';

    // 添加查询参数部分
    if (config.params && config.params.length > 0) {
        html += '<div class="params-section">';
        html += '<h4>查询参数</h4>';
        html += config.params.map(param => {
            if (param.type === 'select') {
                // 为select类型参数添加默认选项
                let optionsHtml = '<option value="">-- 请选择 --</option>';
                if (param.options) {
                    optionsHtml += param.options.map(opt => \`<option value="\${opt}">\${opt}</option>\`).join('');
                }
                return \`
                    <div class="form-group" data-param-name="\${param.name}">
                        <label>\${param.label}\${param.required ? ' *' : ''}</label>
                        <select id="param-\${param.name}">
                            \${optionsHtml}
                        </select>
                        \${param.placeholder ? \`<div class="form-help">\${param.placeholder}</div>\` : ''}
                    </div>
                \`; 
            }
            // 使用placeholder属性显示示例参数
            const placeholder = param.placeholder ? param.placeholder : "请输入" + param.label;
            return \`
                <div class="form-group" data-param-name="\${param.name}">
                    <label>\${param.label}\${param.required ? ' *' : ''}</label>
                    <input type="\${param.type}" id="param-\${param.name}" placeholder="\${placeholder}" \${param.required ? 'required' : ''}>
                </div>
            \`; 
        }).join('');
        html += '</div>';
    }

    // 添加请求体部分（如果接口有请求体）
    if (config.hasBody) {
        html += '<div class="body-section">';
        html += '<h4>请求体</h4>';
        html += \`<div class="form-group">
            <label>请求体内容 * (JSON格式)</label>
            <textarea id="body-content" rows="6" placeholder='输入JSON格式的请求体，例如：{"type": "qq","segment_start":0,"segment_end":30000,"url":"https://dm.video.qq.com/barrage/segment/j0032ubhl9s/t/v1/0/30000"}'></textarea>
            <div class="form-help">输入JSON格式的请求体内容</div>
        </div>\`;
        html += '</div>';
    }

    if (!html) {
        html = '<p class="text-gray">此接口无需参数</p>';
    }

    formDiv.innerHTML = html;
    
    // 为参数输入框添加回车事件监听
    attachEnterEventToParams();
    bindCommentDurationFieldVisibility();
}

function testApi() {
    const select = document.getElementById('api-select');
    const apiKey = select.value;
    const sendButton = document.querySelector('#api-params .btn-success'); // 获取发送请求按钮

    if (!apiKey) {
        addLog('请先选择接口', 'error');
        return;
    }

    // 设置按钮为加载状态
    const originalText = sendButton.innerHTML;
    sendButton.innerHTML = '<span class="loading-spinner-small"></span>';
    sendButton.disabled = true;

    const config = apiConfigs[apiKey];
    const params = {};

    // 获取查询参数
    if (config.params) {
        config.params.forEach(param => {
            const value = document.getElementById(\`param-\${param.name}\`).value;
            if (value) params[param.name] = value;
        });
    }

    addLog(\`调用接口: \${config.name} (\${config.method} \${config.path})\`, 'info');
    addLog(\`请求参数: \${JSON.stringify(params)}\`, 'info');

    // 构建请求URL
    let url = config.path;
    
    // 检查是否为路径参数接口
    const isPathParameterApi = config.path.includes(':');
    
    if (isPathParameterApi) {
        // 处理路径参数接口 (/api/v2/comment 和 /api/v2/bangumi)
        // 先分离路径参数和查询参数
        const pathParams = {};
        const queryParams = {};
        
        // 分类参数
        for (const [key, value] of Object.entries(params)) {
            // 检查参数是否为路径参数
            if (config.path.includes(':' + key)) {
                pathParams[key] = value;
            } else {
                // 其他参数作为查询参数
                queryParams[key] = value;
            }
        }
        
        // 替换路径参数
        for (const [key, value] of Object.entries(pathParams)) {
            url = url.replace(':' + key, encodeURIComponent(value));
        }
        
        // 添加查询参数
        if (config.method === 'GET' && Object.keys(queryParams).length > 0) {
            const queryString = new URLSearchParams(queryParams).toString();
            url = url + '?' + queryString;
        }
    } else {
        // 保持原来的逻辑，用于 search/anime 等接口
        if (config.method === 'GET') {
            const queryString = new URLSearchParams(params).toString();
            url = url + '?' + queryString;
        } else if (config.method === 'POST' && apiKey === 'getSegmentComment') {
            // 对于 getSegmentComment 接口，需要将 format 参数添加到 URL 查询参数中
            const queryParams = {};
            if (params.format) {
                queryParams.format = params.format;
            }
            if (Object.keys(queryParams).length > 0) {
                const queryString = new URLSearchParams(queryParams).toString();
                url = url + '?' + queryString;
            }
        }
    }

    // 配置请求选项
    const requestOptions = {
        method: config.method,
        headers: {
            'Content-Type': 'application/json'
        }
    };

    // 处理请求体
    if (config.hasBody) {
        // 从请求体输入框获取内容
        const bodyContent = document.getElementById('body-content').value;
        if (bodyContent) {
            try {
                // 尝试解析用户输入的JSON
                const bodyData = JSON.parse(bodyContent);
                requestOptions.body = JSON.stringify(bodyData);
            } catch (e) {
                addLog('请求体JSON格式错误: ' + e.message, 'error');
                sendButton.innerHTML = originalText;
                sendButton.disabled = false;
                return;
            }
        } else {
            // 如果没有在请求体输入框中输入内容，则使用参数构建请求体（向后兼容）
            if (apiKey === 'getSegmentComment') {
                // 对于 getSegmentComment 接口，创建 segment 对象
                const segmentData = { url: params.url };
                if (params.format) {
                    segmentData.format = params.format;
                }
                requestOptions.body = JSON.stringify(segmentData);
            } else {
                requestOptions.body = JSON.stringify(params);
            }
        }
    } else if (config.method === 'POST') {
        // 对于没有特殊请求体配置的POST接口，使用参数构建请求体
        requestOptions.body = JSON.stringify(params);
    }

    // 发送真实API请求
    fetch(buildApiUrl(url), requestOptions)
        .then(response => {
            if (!response.ok) {
                throw new Error(\`HTTP error! status: \${response.status}\`);
            }
            
            return parseDanmuApiResponse(response);
        })
        .then(result => {
            // 显示响应结果
            document.getElementById('api-response-container').style.display = 'block';
            
            if (result.format === 'text') {
                document.getElementById('api-response').textContent = result.data;
                document.getElementById('api-response').className = 'api-response';
            } else {
                // 显示JSON响应
                document.getElementById('api-response').className = 'json-response';
                document.getElementById('api-response').innerHTML = highlightJSON(result.data);
            }
            
            addLog('接口调用成功', 'success');
        })
        .catch(error => {
            // 处理错误
            const errorMessage = \`API请求失败: \${error.message}\`;
            document.getElementById('api-response-container').style.display = 'block';
            document.getElementById('api-response').textContent = errorMessage;
            // 添加错误信息的CSS类
            document.getElementById('api-response').className = 'error-response';
            addLog(errorMessage, 'error');
        })
        .finally(() => {
            // 恢复按钮状态
            sendButton.innerHTML = originalText;
            sendButton.disabled = false;
        });
}

// =====================
// 标签页切换
// =====================
function switchApiTopTab(tab, event) {
    document.querySelectorAll('.api-top-tab').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.api-tab-content').forEach(el => el.classList.remove('active'));
    event.target.classList.add('active');
    if (tab === 'debug') {
        document.getElementById('api-debug-content').classList.add('active');
    } else {
        document.getElementById('danmu-test-content').classList.add('active');
    }
}

function switchDanmuTestTab(tab, event) {
    document.querySelectorAll('.danmu-test-tab').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.danmu-test-panel').forEach(el => el.classList.remove('active'));
    event.target.classList.add('active');
    const panelId = tab === 'auto' ? 'auto-match-panel' : tab === 'manual' ? 'manual-match-panel' : 'favorite-panel';
    document.getElementById(panelId).classList.add('active');
    if (tab === 'favorite') {
        document.getElementById('danmu-result-area').style.display = 'none';
        loadFavoriteList();
    }
}

// =====================
// 工具函数
// =====================
function decColorToHex(dec) {
    const n = parseInt(dec) || 16777215;
    return '#' + n.toString(16).padStart(6, '0');
}

function parseDanmuMode(p) {
    const parts = p.split(',');
    return parseInt(parts[1]) || 1;
}

function parseDanmuColor(p) {
    const parts = p.split(',');
    return parseInt(parts[2]) || 16777215;
}

function parseDanmuTime(p) {
    return parseFloat(p.split(',')[0]) || 0;
}

function getModeLabel(mode) {
    switch (mode) {
        case 4: return '底部';
        case 5: return '顶部';
        default: return '滚动';
    }
}

function formatDuration(seconds) {
    const s = Math.floor(seconds);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (h > 0) return h + ':' + String(m).padStart(2,'0') + ':' + String(sec).padStart(2,'0');
    return m + ':' + String(sec).padStart(2,'0');
}

function getValidDanmuTimes(comments) {
    return comments
        .map(c => c.t !== undefined ? Number(c.t) : parseDanmuTime(c.p))
        .filter(time => Number.isFinite(time) && time >= 0)
        .sort((a, b) => a - b);
}

function getPercentileValue(sortedValues, percentile) {
    if (!sortedValues.length) return 0;
    const safePercentile = Math.min(Math.max(percentile, 0), 1);
    const index = Math.floor((sortedValues.length - 1) * safePercentile);
    return sortedValues[index] || 0;
}

function getMedian(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function buildTailGapThreshold(sortedValues) {
    if (sortedValues.length < 2) return 45;

    const gaps = [];
    const startIndex = Math.max(1, sortedValues.length - 80);
    for (let i = startIndex; i < sortedValues.length; i++) {
        const gap = sortedValues[i] - sortedValues[i - 1];
        if (gap > 0) {
            gaps.push(gap);
        }
    }

    if (!gaps.length) return 45;

    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const medianGap = getMedian(sortedGaps);
    const p90Gap = getPercentileValue(sortedGaps, 0.9);
    return Math.min(240, Math.max(45, medianGap * 12, p90Gap * 3));
}

function estimateVideoDurationFromComments(comments) {
    const validTimes = getValidDanmuTimes(comments);
    if (!validTimes.length) return 0;
    if (validTimes.length < 200) return validTimes[validTimes.length - 1];

    const p995Time = getPercentileValue(validTimes, 0.995);
    const p998Time = getPercentileValue(validTimes, 0.998);
    const gapThreshold = buildTailGapThreshold(validTimes);
    const trimBaseline = p998Time + Math.max(90, gapThreshold * 2);
    let endIndex = validTimes.length - 1;

    while (endIndex > 0) {
        let tailStartIndex = endIndex;
        while (tailStartIndex > 0) {
            const gap = validTimes[tailStartIndex] - validTimes[tailStartIndex - 1];
            if (gap > gapThreshold) break;
            tailStartIndex--;
        }

        const tailClusterSize = endIndex - tailStartIndex + 1;
        const tailClusterSpan = validTimes[endIndex] - validTimes[tailStartIndex];
        const previousGap = tailStartIndex > 0 ? validTimes[tailStartIndex] - validTimes[tailStartIndex - 1] : 0;
        const isIsolatedTail = tailStartIndex > 0
            && tailClusterSize <= 2
            && tailClusterSpan <= 15
            && previousGap > gapThreshold;

        if (!isIsolatedTail || validTimes[endIndex] <= trimBaseline) {
            break;
        }

        endIndex = tailStartIndex - 1;
    }

    return Math.max(validTimes[Math.max(endIndex, 0)] || 0, p995Time);
}

function getEffectiveDuration(comments, explicitDuration) {
    if (Number.isFinite(explicitDuration) && explicitDuration > 0) {
        return explicitDuration;
    }
    return estimateVideoDurationFromComments(comments);
}

function setBtnLoading(btn, loading) {
    if (!btn) return;
    if (loading) {
        btn._origText = btn.innerHTML;
        btn.innerHTML = '<span class="loading-spinner-small"></span>';
        btn.disabled = true;
    } else {
        btn.innerHTML = btn._origText || '按钮';
        btn.disabled = false;
    }
}

// 通用：显示指定面板，隐藏同级其他面板
function showDanmuView(showIds, hideIds) {
    hideIds.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
    showIds.forEach(id => { const el = document.getElementById(id); if (el) el.style.display = 'block'; });
}

// 生成返回按钮HTML
function backBtnHtml(text, onclick) {
    return '<button class="btn btn-back" onclick="' + onclick + '">' + uiIcon('chevron-left') + ' ' + escapeHtml(text) + '</button>';
}

function inlineJsString(value) {
    return escapeHtml(JSON.stringify(String(value || '')));
}

function getDanmuSourceUrl(value) {
    const sourceUrl = String(value || '').trim();
    if (!sourceUrl) return '';
    try {
        const parsedUrl = new URL(sourceUrl);
        return parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:' ? sourceUrl : '';
    } catch (error) {
        return '';
    }
}

function renderDanmuSourceUrl() {
    const sourceUrl = getDanmuSourceUrl(danmuTestState.currentSourceUrl);
    if (!sourceUrl) return '';
    const escapedUrl = escapeHtml(sourceUrl);
    return '<div class="danmu-source-url">' +
        '<span class="danmu-source-url-label">来源地址</span>' +
        '<span class="danmu-source-url-value" title="' + escapedUrl + '">' + escapedUrl + '</span>' +
        '<div class="danmu-source-url-actions">' +
            '<button type="button" class="btn btn-sm btn-primary" onclick="copyDanmuSourceUrl(this)">复制</button>' +
            '<a class="btn btn-sm btn-success" href="' + escapedUrl + '" target="_blank" rel="noopener noreferrer">打开</a>' +
        '</div>' +
    '</div>';
}

function copyDanmuSourceUrl(button) {
    const sourceUrl = getDanmuSourceUrl(danmuTestState.currentSourceUrl);
    if (!sourceUrl) return;

    const done = function() {
        const originalText = button.textContent;
        button.textContent = '已复制';
        setTimeout(function() { button.textContent = originalText; }, 1500);
        addLog('来源地址已复制', 'success');
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(sourceUrl).then(done).catch(function() {
            fallbackCopy(sourceUrl, done);
        });
    } else {
        fallbackCopy(sourceUrl, done);
    }
}

function createDanmuCallTrace(mode, inputText) {
    return {
        mode: mode || 'manual',
        inputText: inputText || '',
        steps: [],
        startedAt: performance.now()
    };
}

function cloneDanmuCallTrace(trace) {
    if (!trace) return null;
    return {
        mode: trace.mode,
        inputText: trace.inputText,
        startedAt: performance.now(),
        steps: (trace.steps || []).map(step => Object.assign({}, step))
    };
}

function createDanmuCallStep(step) {
    return Object.assign({
        name: '',
        method: 'GET',
        url: '',
        params: '',
        result: '',
        elapsed: 0,
        status: 'success'
    }, step);
}

function addDanmuCallStep(trace, step) {
    if (!trace) return;
    trace.steps.push(createDanmuCallStep(step));
}

function finishDanmuCallStep(trace, startedAt, step) {
    addDanmuCallStep(trace, Object.assign({}, step, {
        elapsed: performance.now() - startedAt
    }));
}

function finishDanmuCallFailure(trace, startedAt, step, error) {
    const message = error && error.message ? error.message : String(error || '未知错误');
    finishDanmuCallStep(trace, startedAt, Object.assign({
        status: 'error',
        result: '失败：' + message
    }, step));
}

function finishDanmuCallEmpty(trace, startedAt, step, message) {
    finishDanmuCallStep(trace, startedAt, Object.assign({
        status: 'empty',
        result: message || '无结果'
    }, step));
}

function safeDanmuApiPath(path) {
    return String(path || '').replace(new RegExp('^/[^/]+/api/'), '/<TOKEN>/api/');
}

function renderDanmuCallTrace(trace) {
    return '';
}

function getDanmuCallTraceTotalMs(trace) {
    if (!trace || !Array.isArray(trace.steps) || trace.steps.length === 0) return 0;
    return trace.steps.reduce((sum, step) => sum + (Number(step.elapsed) || 0), 0);
}

function renderDanmuCallFailure(trace, title, message, source) {
    let html = '<div class="danmu-result-toolbar">';
    if (source === 'manual-episode') {
        html += backBtnHtml('返回列表', 'backToEpisodeList()');
    } else if (source === 'manual-anime') {
        html += backBtnHtml('返回搜索结果', 'backToManualSearch()');
    }
    html += '</div>';
    html += '<div class="danmu-result-error">' + escapeHtml(title || '调用失败') + '：' + escapeHtml(message || '请求失败') + '</div>';
    html += renderDanmuCallTrace(trace);
    return html;
}

function showDanmuCallTraceFailure(trace, title, message, source) {
    const resultArea = document.getElementById('danmu-result-area');
    if (!resultArea) return;
    resultArea.innerHTML = renderDanmuCallFailure(trace, title, message, source);
    resultArea.style.display = 'block';
}

function getDanmuCallTraceTotalSeconds(trace, fallbackSeconds) {
    const totalMs = getDanmuCallTraceTotalMs(trace);
    if (totalMs > 0) return (totalMs / 1000).toFixed(2);
    return fallbackSeconds || '0.00';
}

function formatCallElapsed(ms) {
    if (!Number.isFinite(ms)) return '--';
    return ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms';
}

function startDanmuFlowRequest() {
    const requestId = ++danmuTestState.nextDanmuFlowRequestId;
    danmuTestState.activeDanmuFlowRequestId = requestId;
    danmuTestState.activeManualBangumiRequestId = 0;
    invalidateActiveDanmuRequest();
    return requestId;
}

function isCurrentDanmuFlowRequest(requestId) {
    return danmuTestState.activeDanmuFlowRequestId === requestId;
}

function startManualBangumiRequest() {
    const requestId = ++danmuTestState.nextManualBangumiRequestId;
    danmuTestState.activeManualBangumiRequestId = requestId;
    danmuTestState.activeDanmuFlowRequestId = 0;
    invalidateActiveDanmuRequest();
    return requestId;
}

function isCurrentManualBangumiRequest(requestId) {
    return danmuTestState.activeManualBangumiRequestId === requestId;
}

function invalidateActiveDanmuRequest() {
    danmuTestState.activeDanmuRequestId = 0;
    danmuTestState.analyticsRequest?.abort();
    danmuTestState.analyticsRequest = null;
}

function setDanmuFlowButtonLoading(btn, requestId, loading) {
    if (!btn) return;
    if (loading) {
        btn._danmuFlowRequestId = requestId;
        setBtnLoading(btn, true);
        return;
    }
    if (btn._danmuFlowRequestId === requestId) {
        setBtnLoading(btn, false);
        btn._danmuFlowRequestId = 0;
    }
}

// =====================
// 自动匹配测试
// =====================
function resetManualFavoriteButton() {
    danmuTestState.favoriteSearchKeyword = '';
    danmuTestState.favoriteAnimeTitle = '';
    danmuTestState.favoriteKeyword = '';
    danmuTestState.isFavorite = false;
    const button = document.getElementById('manual-favorite-btn');
    if (!button) return;
    button.classList.remove('btn-danger');
    button.classList.add('btn-success');
    button.disabled = true;
    button.textContent = '收藏';
    button.title = favoriteState.favoriteSupported
        ? '请先完成手动搜索'
        : (favoriteState.favoriteSupportMessage || '当前部署未配置 Redis，收藏功能不可用');
}

function renderManualFavoriteButton() {
    const button = document.getElementById('manual-favorite-btn');
    if (!button || !danmuTestState.favoriteSearchKeyword) return;
    const title = danmuTestState.favoriteAnimeTitle || danmuTestState.favoriteSearchKeyword;
    if (!favoriteState.favoriteSupported) {
        button.disabled = true;
        button.classList.remove('btn-danger');
        button.classList.add('btn-success');
        button.textContent = '收藏（需 Redis）';
        button.title = favoriteState.favoriteSupportMessage || '当前云部署未配置 Redis，收藏功能不可用';
        return;
    }
    button.disabled = false;
    button.classList.toggle('btn-success', !danmuTestState.isFavorite);
    button.classList.toggle('btn-danger', danmuTestState.isFavorite);
    button.textContent = (danmuTestState.isFavorite ? '取消收藏 · ' : '收藏 · ') + title;
    button.title = danmuTestState.isFavorite ? '取消收藏「' + title + '」' : '收藏「' + title + '」';
}

function setManualFavoriteButton(keyword) {
    const animeTitle = keyword;
    const normalizedKeyword = String(keyword || '').trim().toLocaleLowerCase();
    const normalizedTitle = String(animeTitle || '').trim().toLocaleLowerCase();
    const favorite = favoriteState.items.find(item => {
        const favoriteKeyword = String(item.keyword || '').trim().toLocaleLowerCase();
        const favoriteTitle = String(item.animeTitle || '').trim().toLocaleLowerCase();
        return favoriteKeyword === normalizedKeyword || favoriteTitle === normalizedTitle ||
            (favoriteKeyword.length >= 2 && normalizedKeyword.includes(favoriteKeyword)) ||
            (normalizedKeyword.length >= 2 && favoriteKeyword.includes(normalizedKeyword));
    });

    danmuTestState.favoriteSearchKeyword = keyword;
    danmuTestState.favoriteAnimeTitle = animeTitle;
    danmuTestState.favoriteKeyword = favorite?.keyword || '';
    danmuTestState.isFavorite = !!favorite;

    const button = document.getElementById('manual-favorite-btn');
    if (!button) return;
    renderManualFavoriteButton();
}

async function favoriteManualSearch() {
    const button = document.getElementById('manual-favorite-btn');
    const inputKeyword = document.getElementById('manual-search-keyword')?.value.trim() || '';
    if (!button || !inputKeyword) {
        resetManualFavoriteButton();
        return;
    }
    if (!favoriteState.favoriteSupported) {
        customAlert(favoriteState.favoriteSupportMessage || '当前云部署未配置 Redis，收藏功能不可用');
        return;
    }
    if (inputKeyword !== danmuTestState.favoriteSearchKeyword) {
        resetManualFavoriteButton();
        return;
    }
    const keyword = danmuTestState.favoriteSearchKeyword;
    const removing = danmuTestState.isFavorite;

    setBtnLoading(button, true);
    try {
        const response = await fetch(buildApiUrl(removing ? '/api/v2/favorite/remove' : '/api/v2/favorite/add'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword: removing ? danmuTestState.favoriteKeyword || keyword : keyword })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || (removing ? '取消收藏失败' : '收藏失败'));

        if (removing) {
            const removedKeyword = danmuTestState.favoriteKeyword || keyword;
            favoriteState.items = favoriteState.items.filter(item => item.keyword !== removedKeyword);
            danmuTestState.isFavorite = false;
            danmuTestState.favoriteKeyword = '';
        } else {
            danmuTestState.isFavorite = true;
            danmuTestState.favoriteKeyword = data.keyword || keyword;
        }
        addLog(data.message || (removing ? '已取消收藏' : '收藏成功'), 'success');
        await loadFavoriteList(false);
    } catch (error) {
        customAlert((removing ? '取消收藏失败: ' : '收藏失败: ') + error.message);
        addLog((removing ? '取消收藏失败: ' : '收藏失败: ') + error.message, 'error');
    } finally {
        setBtnLoading(button, false);
        renderManualFavoriteButton();
    }
}

function formatFavoriteTime(timestamp) {
    if (!timestamp) return '未知时间';
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime()) ? '未知时间' : date.toLocaleString();
}

function formatFavoriteSchedule(schedule) {
    if (!schedule) return '';
    const frequency = schedule.frequency === 'weekly' ? '每周' : '每天';
    const weekdayNames = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'];
    const weekday = schedule.frequency === 'weekly' ? (weekdayNames[Number(schedule.weekday)] || '') : '';
    const time = schedule.time || '--:--';
    return frequency + (weekday ? ' ' + weekday : '') + ' ' + time;
}

function formatFavoriteNextRun(timestamp) {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' });
}

function formatFavoriteLastStatus(schedule) {
    if (!schedule) return '';
    if (schedule.lastStatus === 'failed') return '上次失败' + (schedule.lastError ? '：' + schedule.lastError : '');
    if (schedule.lastStatus === 'success') return '上次成功';
    return '';
}

function normalizeFavoriteTime(value) {
    const cleaned = String(value || '').trim();
    if (!cleaned) return '';
    const match = /^(\\d{1,2}):(\\d{2})(?::\\d{2})?$/.exec(cleaned);
    if (!match) return '';
    const hour = Number(match[1]);
    const minute = Number(match[2]);
    if (hour > 23 || minute > 59) return '';
    return String(hour).padStart(2, '0') + ':' + match[2];
}

function renderFavoriteItem(item) {
    const imageUrl = escapeHtml(item.imageUrl || '');
    const keyword = escapeHtml(item.keyword || '');
    const title = escapeHtml(item.animeTitle || item.keyword || '未命名剧集');
    const source = escapeHtml(item.source || '未知来源');
    const episodeText = Number(item.episodeCount) > 0 ? item.episodeCount + ' 集' : '集数未知';
    const schedule = item.refreshSchedule;
    const scheduleText = schedule ? formatFavoriteSchedule(schedule) : '定时刷新';
    const scheduleTitle = favoriteState.scheduledRefreshSupported ? '设置定时刷新' : '定时刷新仅支持 Node/Docker 部署';
    const scheduleDisabled = favoriteState.scheduledRefreshSupported ? '' : ' disabled';
    const lastStatusText = formatFavoriteLastStatus(schedule);
    const scheduleMeta = schedule
        ? '定时刷新：' + escapeHtml(formatFavoriteSchedule(schedule)) + (schedule.nextRunAt ? ' · 下次 ' + escapeHtml(formatFavoriteNextRun(schedule.nextRunAt)) : '') + (lastStatusText ? ' · ' + escapeHtml(lastStatusText) : '')
        : '定时刷新：未设置';
    return \`
        <div class="env-item favorite-item">
            <div class="env-info favorite-info-row">
                \${imageUrl ? '<img class="favorite-cover" src="' + imageUrl + '" alt="" loading="lazy" onerror="applyAnimeCoverFallback(this)">' : ''}
                <div class="favorite-copy">
                    <strong>\${title}</strong>
                    <div class="favorite-meta">来源：\${source} · \${episodeText} · \${item.resultsCount || 0} 个搜索结果</div>
                    <div class="favorite-meta">收藏时间：\${escapeHtml(formatFavoriteTime(item.timestamp))}</div>
                    <div class="favorite-meta">最近刷新时间：\${escapeHtml(formatFavoriteTime(item.lastRefreshAt || item.timestamp))}</div>
                    <div class="favorite-meta">\${scheduleMeta}</div>
                </div>
            </div>
            <div class="env-actions">
                <button class="btn \${schedule ? 'btn-success' : 'btn-primary'} favorite-schedule-btn" data-keyword="\${keyword}" onclick="openFavoriteScheduleModal(this.dataset.keyword)" title="\${scheduleTitle}"\${scheduleDisabled}>\${escapeHtml(scheduleText)}</button>
                <button class="btn btn-primary" data-keyword="\${keyword}" onclick="refreshFavoriteItem(this.dataset.keyword, this)">刷新</button>
                <button class="btn btn-danger" data-keyword="\${keyword}" data-title="\${title}" onclick="removeFavoriteItem(this.dataset.keyword, this.dataset.title, this)">删除</button>
            </div>
        </div>
    \`;
}

function renderFavoriteListView() {
    const list = document.getElementById('favorite-list');
    const status = document.getElementById('favorite-list-status');
    if (!list) return;

    if (favoriteState.loading && !favoriteState.loaded) {
        if (status) status.textContent = '收藏 · 正在加载';
        list.innerHTML = '<p class="text-gray padding-20 text-center">正在加载收藏...</p>';
        return;
    }
    if (favoriteState.error) {
        if (status) status.textContent = '收藏 · 加载失败';
        list.innerHTML = \`<div class="preview-empty"><strong>收藏加载失败</strong><span>\${escapeHtml(favoriteState.error)}</span></div>\`;
        return;
    }

    if (!favoriteState.favoriteSupported) {
        if (status) status.textContent = '收藏不可用 · 未配置 Redis';
        list.innerHTML = '<div class="preview-empty"><strong>当前部署未启用收藏</strong><span>' +
            escapeHtml(favoriteState.favoriteSupportMessage || '云平台请配置 UPSTASH_REDIS_REST_URL 和 UPSTASH_REDIS_REST_TOKEN 后重新部署') +
            '</span></div>';
        return;
    }

    const normalizedQuery = favoriteState.searchQuery.toLocaleLowerCase();
    const items = normalizedQuery
        ? favoriteState.items.filter(item => [item.keyword, item.animeTitle, item.source].join(' ').toLocaleLowerCase().includes(normalizedQuery))
        : favoriteState.items;
    if (status) status.textContent = '收藏 · ' + items.length + ' 项';
    list.innerHTML = items.length
        ? items.map(renderFavoriteItem).join('')
        : '<div class="preview-empty"><strong>暂无收藏</strong><span>请先在手动匹配测试中添加收藏</span></div>';
}

function handleFavoriteSearch(event) {
    favoriteState.searchQuery = event.target.value.trim();
    renderFavoriteListView();
}

async function loadFavoriteList(shouldRender = true) {
    favoriteState.loading = true;
    favoriteState.error = '';
    if (shouldRender) renderFavoriteListView();
    try {
        const response = await fetch(buildApiUrl('/api/v2/favorite/list'));
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || 'HTTP ' + response.status);
        favoriteState.items = Array.isArray(data.favorites) ? data.favorites : [];
        // serverless 平台只有在 Redis 可用时才能跨冷启动持久化收藏。
        // 兼容旧版本接口：缺少字段时按 Node 平台推断，避免误禁用本地部署。
        favoriteState.favoriteSupported = data.favoriteSupported === true
            || (data.favoriteSupported === undefined && data.scheduledRefreshSupported === true);
        favoriteState.favoriteSupportMessage = String(data.favoriteSupportMessage || '');
        favoriteState.scheduledRefreshSupported = data.scheduledRefreshSupported === true;
        favoriteState.loaded = true;
    } catch (error) {
        favoriteState.error = error.message;
        addLog('收藏列表加载失败: ' + error.message, 'error');
    } finally {
        favoriteState.loading = false;
        if (shouldRender) renderFavoriteListView();
    }
}

function toggleFavoriteScheduleWeekday() {
    const frequency = document.getElementById('favorite-schedule-frequency');
    const group = document.getElementById('favorite-schedule-weekday-group');
    if (group && frequency) group.style.display = frequency.value === 'weekly' ? '' : 'none';
}

function openFavoriteScheduleModal(keyword) {
    if (!favoriteState.scheduledRefreshSupported) {
        customAlert('定时刷新仅支持 Node/Docker 部署');
        return;
    }
    const item = favoriteState.items.find(entry => entry.keyword === keyword);
    const schedule = item?.refreshSchedule;
    document.getElementById('favorite-schedule-keyword').value = keyword;
    document.getElementById('favorite-schedule-frequency').value = schedule?.frequency || 'daily';
    document.getElementById('favorite-schedule-weekday').value = String(schedule?.weekday || 1);
    toggleFavoriteScheduleWeekday();
    document.getElementById('favorite-schedule-modal').classList.add('active');
    lockPageScroll();
    // 弹窗显示后再填充时间，避免部分浏览器在隐藏状态下丢弃 time 输入框的值
    document.getElementById('favorite-schedule-time').value = schedule?.time || '03:00';
}

function closeFavoriteScheduleModal() {
    const modal = document.getElementById('favorite-schedule-modal');
    if (modal) modal.classList.remove('active');
    unlockPageScroll();
}

async function saveFavoriteSchedule() {
    const keyword = document.getElementById('favorite-schedule-keyword').value;
    const frequency = document.getElementById('favorite-schedule-frequency').value;
    const time = normalizeFavoriteTime(document.getElementById('favorite-schedule-time').value);
    const weekday = Number(document.getElementById('favorite-schedule-weekday').value);
    if (!keyword || !time) {
        customAlert('请选择有效的刷新时间');
        return;
    }
    try {
        const response = await fetch(buildApiUrl('/api/v2/favorite/schedule'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword, schedule: { frequency, time, ...(frequency === 'weekly' ? { weekday } : {}) } })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || '设置失败');
        closeFavoriteScheduleModal();
        addLog(data.message || '定时刷新设置成功', 'success');
        await loadFavoriteList();
    } catch (error) {
        customAlert('设置定时刷新失败: ' + error.message);
        addLog('设置定时刷新失败: ' + error.message, 'error');
    }
}

async function disableFavoriteSchedule() {
    const keyword = document.getElementById('favorite-schedule-keyword').value;
    if (!keyword) return;
    const confirmed = await customConfirm('确定关闭该剧集的定时刷新吗？');
    if (!confirmed) return;
    try {
        const response = await fetch(buildApiUrl('/api/v2/favorite/schedule'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword, schedule: null })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || '关闭失败');
        closeFavoriteScheduleModal();
        addLog(data.message || '已关闭定时刷新', 'success');
        await loadFavoriteList();
    } catch (error) {
        customAlert('关闭定时刷新失败: ' + error.message);
        addLog('关闭定时刷新失败: ' + error.message, 'error');
    }
}

async function refreshFavoriteItem(keyword, button) {
    const item = favoriteState.items.find(entry => entry.keyword === keyword);
    const title = item?.animeTitle || item?.keyword || '未命名剧集';
    const confirmed = await customConfirm('确定刷新收藏「' + title + '」吗？');
    if (!confirmed) return;
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = '刷新中...';
    try {
        const response = await fetch(buildApiUrl('/api/v2/favorite/refresh'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || '刷新失败');
        addLog(data.message || '收藏刷新成功', 'success');
        await loadFavoriteList();
    } catch (error) {
        button.disabled = false;
        button.textContent = originalText;
        customAlert('刷新收藏失败: ' + error.message);
        addLog('刷新收藏失败: ' + error.message, 'error');
    }
}

async function removeFavoriteItem(keyword, title, button) {
    const confirmed = await customConfirm('确定删除收藏「' + title + '」吗？');
    if (!confirmed) return;
    const originalText = button.textContent;
    button.disabled = true;
    button.textContent = '删除中...';
    try {
        const response = await fetch(buildApiUrl('/api/v2/favorite/remove'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ keyword })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.message || '删除失败');
        addLog(data.message || '收藏已删除', 'success');
        await loadFavoriteList();
    } catch (error) {
        button.disabled = false;
        button.textContent = originalText;
        customAlert('删除收藏失败: ' + error.message);
        addLog('删除收藏失败: ' + error.message, 'error');
    }
}

async function autoMatchTest() {
    const fileName = document.getElementById('auto-match-filename').value.trim();
    if (!fileName) { customAlert('请输入文件名'); return; }

    const flowRequestId = startDanmuFlowRequest();
    const btn = document.getElementById('auto-match-btn');
    setDanmuFlowButtonLoading(btn, flowRequestId, true);
    document.getElementById('danmu-result-area').style.display = 'none';
    addLog('自动匹配测试: ' + fileName, 'info');
    const trace = createDanmuCallTrace('auto', fileName);
    danmuTestState.currentCallTrace = trace;
    danmuTestState.currentManualSearchCallTraceBase = null;
    danmuTestState.currentManualEpisodeCallTraceBase = null;

    let matchStartedAt = 0;
    try {
        matchStartedAt = performance.now();
        const resp = await fetch(buildApiUrl('/api/v2/match'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ fileName: fileName })
        });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        if (!isCurrentDanmuFlowRequest(flowRequestId)) return;

        if (data.isMatched && data.matches && data.matches.length > 0) {
            const best = data.matches[0];
            const title = (best.animeTitle || '') + ' ' + (best.episodeTitle || '');
            finishDanmuCallStep(trace, matchStartedAt, {
                name: '匹配',
                method: 'POST',
                url: '/api/v2/match',
                params: '文件名：' + fileName,
                result: '命中 ' + data.matches.length + ' 个结果，episodeId: ' + best.episodeId
            });
            addLog('自动匹配命中: ' + title + ' (共' + data.matches.length + '个结果，取第1个)', 'success');
            setDanmuFlowButtonLoading(btn, flowRequestId, false);
            const collectionMatch = String(best.episodeTitle || '').match(/(?:全集|合集).*?共\\s*(\\d+)\\s*集/);
            const collectionEpisodeCount = collectionMatch ? Number(collectionMatch[1]) : 0;
            fetchDanmuForTest(best.episodeId, title, 'auto', trace, best.url, collectionEpisodeCount);
            return;
        } else {
            finishDanmuCallEmpty(trace, matchStartedAt, {
                name: '匹配',
                method: 'POST',
                url: '/api/v2/match',
                params: '文件名：' + fileName
            }, '未匹配到任何结果');
            customAlert('未匹配到任何结果');
            addLog('自动匹配无结果', 'warn');
            showDanmuCallTraceFailure(trace, '自动匹配无结果', '未匹配到任何结果', 'auto');
        }
    } catch (e) {
        if (!isCurrentDanmuFlowRequest(flowRequestId)) return;
        finishDanmuCallFailure(trace, matchStartedAt || performance.now(), {
            name: '匹配',
            method: 'POST',
            url: '/api/v2/match',
            params: '文件名：' + fileName
        }, e);
        customAlert('匹配失败: ' + e.message);
        addLog('自动匹配失败: ' + e.message, 'error');
        showDanmuCallTraceFailure(trace, '自动匹配失败', e.message, 'auto');
    } finally {
        setDanmuFlowButtonLoading(btn, flowRequestId, false);
    }
}

// =====================
// 手动匹配测试
// =====================
async function manualSearchAnime() {
    const keyword = document.getElementById('manual-search-keyword').value.trim();
    if (!keyword) {
        resetManualFavoriteButton();
        customAlert('请输入搜索关键字');
        return;
    }

    const flowRequestId = startDanmuFlowRequest();
    resetManualFavoriteButton();
    const btn = document.getElementById('manual-search-btn');
    setDanmuFlowButtonLoading(btn, flowRequestId, true);
    document.getElementById('manual-anime-list').style.display = 'none';
    document.getElementById('manual-episode-list').style.display = 'none';
    document.getElementById('danmu-result-area').style.display = 'none';
    addLog('手动搜索: ' + keyword, 'info');
    const trace = createDanmuCallTrace('manual', keyword);
    danmuTestState.currentCallTrace = trace;
    danmuTestState.currentManualSearchCallTraceBase = null;
    danmuTestState.currentManualEpisodeCallTraceBase = null;

    let searchStartedAt = 0;
    let searchUrl = '';
    try {
        searchUrl = '/api/v2/search/anime?keyword=' + encodeURIComponent(keyword);
        searchStartedAt = performance.now();
        const resp = await fetch(buildApiUrl(searchUrl));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        if (!isCurrentDanmuFlowRequest(flowRequestId)) return;

        if (data.success && data.animes && data.animes.length > 0) {
            finishDanmuCallStep(trace, searchStartedAt, {
                name: '搜索',
                method: 'GET',
                url: searchUrl,
                params: '关键词：' + keyword,
                result: '找到 ' + data.animes.length + ' 个动漫'
            });
            danmuTestState.currentManualSearchCallTraceBase = cloneDanmuCallTrace(trace);
            displayManualAnimeList(data.animes);
            await loadFavoriteList(false);
            if (!isCurrentDanmuFlowRequest(flowRequestId)) return;
            setManualFavoriteButton(keyword);
            addLog('搜索到 ' + data.animes.length + ' 个动漫', 'success');
        } else {
            finishDanmuCallEmpty(trace, searchStartedAt, {
                name: '搜索',
                method: 'GET',
                url: searchUrl,
                params: '关键词：' + keyword
            }, '未找到相关动漫');
            customAlert('未找到相关动漫');
            addLog('搜索无结果', 'warn');
            showDanmuCallTraceFailure(trace, '搜索无结果', '未找到相关动漫', 'manual-search');
        }
    } catch (e) {
        if (!isCurrentDanmuFlowRequest(flowRequestId)) return;
        finishDanmuCallFailure(trace, searchStartedAt || performance.now(), {
            name: '搜索',
            method: 'GET',
            url: searchUrl || '/api/v2/search/anime',
            params: '关键词：' + keyword
        }, e);
        customAlert('搜索失败: ' + e.message);
        addLog('搜索失败: ' + e.message, 'error');
        showDanmuCallTraceFailure(trace, '搜索失败', e.message, 'manual-search');
    } finally {
        setDanmuFlowButtonLoading(btn, flowRequestId, false);
    }
}

function displayManualAnimeList(animes) {
    const container = document.getElementById('manual-anime-list');
    let html = '<h3 class="danmu-section-title danmu-section-title-spaced">搜索结果</h3><div class="anime-grid">';
    animes.forEach(anime => {
        const animeId = Number.parseInt(anime.animeId, 10);
        if (!Number.isFinite(animeId)) return;
        const img = escapeHtml(anime.imageUrl || 'https://placehold.co/150x200?text=No+Image');
        html += '<div class="anime-item" onclick="manualGetBangumi(' + animeId + ')">';
        html += '<img src="' + img + '" alt="' + escapeHtml(anime.animeTitle) + '" referrerpolicy="no-referrer" class="anime-item-img" onerror="applyAnimeCoverFallback(this)">';
        html += '<h4 class="anime-title">' + escapeHtml(anime.animeTitle) + ' - 共' + (anime.episodeCount || '?') + '集</h4>';
        html += '</div>';
    });
    html += '</div>';
    container.innerHTML = html;
    container.style.display = 'block';
}

async function manualGetBangumi(animeId) {
    const detailRequestId = startManualBangumiRequest();
    const requestTrace = danmuTestState.currentManualSearchCallTraceBase
        ? cloneDanmuCallTrace(danmuTestState.currentManualSearchCallTraceBase)
        : createDanmuCallTrace('manual', String(animeId || ''));
    danmuTestState.currentCallTrace = requestTrace;
    addLog('获取番剧详情: ' + animeId, 'info');
    // 隐藏搜索结果，显示剧集列表区域
    showDanmuView(['manual-episode-list'], ['manual-anime-list', 'danmu-result-area']);

    let bangumiStartedAt = 0;
    const bangumiUrl = '/api/v2/bangumi/' + animeId;
    try {
        bangumiStartedAt = performance.now();
        const resp = await fetch(buildApiUrl(bangumiUrl));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const data = await resp.json();
        if (!isCurrentManualBangumiRequest(detailRequestId)) return;

        const episodes = data && data.bangumi && Array.isArray(data.bangumi.episodes) ? data.bangumi.episodes : [];
        if (data.success && data.bangumi && episodes.length > 0) {
            finishDanmuCallStep(requestTrace, bangumiStartedAt, {
                name: '番剧详情',
                method: 'GET',
                url: bangumiUrl,
                params: 'animeId: ' + animeId,
                result: '获取到 ' + episodes.length + ' 个剧集'
            });
            danmuTestState.currentManualEpisodeCallTraceBase = cloneDanmuCallTrace(requestTrace);
            const declaredEpisodeCount = Math.max(
                episodes.length,
                Number(data.bangumi.seasons && data.bangumi.seasons[0] && data.bangumi.seasons[0].episodeCount) || 0
            );
            displayManualEpisodeList(data.bangumi.animeTitle, episodes, declaredEpisodeCount);
            addLog('获取到 ' + episodes.length + ' 个入口，实际共 ' + declaredEpisodeCount + ' 集', 'success');
        } else {
            finishDanmuCallEmpty(requestTrace, bangumiStartedAt, {
                name: '番剧详情',
                method: 'GET',
                url: bangumiUrl,
                params: 'animeId: ' + animeId
            }, '该动漫暂无剧集信息');
            customAlert('该动漫暂无剧集信息');
            showDanmuCallTraceFailure(requestTrace, '番剧详情无剧集', '该动漫暂无剧集信息', 'manual-anime');
            // 恢复搜索结果
            showDanmuView(['manual-anime-list'], ['manual-episode-list']);
        }
    } catch (e) {
        if (!isCurrentManualBangumiRequest(detailRequestId)) return;
        finishDanmuCallFailure(requestTrace, bangumiStartedAt || performance.now(), {
            name: '番剧详情',
            method: 'GET',
            url: bangumiUrl,
            params: 'animeId: ' + animeId
        }, e);
        customAlert('获取番剧详情失败: ' + e.message);
        addLog('获取番剧详情失败: ' + e.message, 'error');
        showDanmuCallTraceFailure(requestTrace, '获取番剧详情失败', e.message, 'manual-anime');
        showDanmuView(['manual-anime-list'], ['manual-episode-list']);
    }
}

function displayManualEpisodeList(animeTitle, episodes, declaredEpisodeCount) {
    const container = document.getElementById('manual-episode-list');
    const totalEpisodeCount = Math.max(episodes.length, Number(declaredEpisodeCount) || 0);
    const isCollection = episodes.length === 1 && totalEpisodeCount > 1 && /全集|合集/.test(String(episodes[0].episodeTitle || ''));
    let html = backBtnHtml('返回搜索结果', 'backToManualSearch()');
    html += '<h3 class="danmu-section-title danmu-section-title-spaced">剧集列表</h3>';
    html += '<h4 class="text-yellow-gold">' + escapeHtml(animeTitle) + '</h4>';

    if (isCollection) {
        html += '<div class="jump-to-episode"><strong>红果合集：共 ' + totalEpisodeCount + ' 集</strong>' +
            '<span>获取时会请求整套弹幕，请确认集数无误后再继续。</span></div>';
    } else {
        html += \`
        <div class="jump-to-episode">
            <span>跳转到第</span>
            <input type="number" id="jump-episode-input" class="jump-episode-input" placeholder="输入集数" min="1">
            <span>集</span>
            <button class="btn btn-primary btn-sm jump-episode-btn" onclick="jumpToEpisode()">跳转</button>
            <span class="jump-episode-total">共\${totalEpisodeCount}集</span>
        </div>\`;
    }

    html += '<div class="episode-list-container">';
    episodes.forEach(ep => {
        const episodeId = Number.parseInt(ep.episodeId, 10);
        const episodeNumber = Number.parseInt(ep.episodeNumber, 10);
        if (!Number.isFinite(episodeId) || !Number.isFinite(episodeNumber)) return;
        const collectionEpisodeCount = isCollection ? totalEpisodeCount : 0;
        const title = collectionEpisodeCount > 0
            ? String(animeTitle || '') + ' 全集（共' + collectionEpisodeCount + '集）'
            : String(animeTitle || '') + ' 第' + episodeNumber + '集';
        html += '<div class="episode-item" id="episode-item-' + episodeNumber + '">';
        html += '<div class="episode-item-content"><strong>' + (collectionEpisodeCount > 0 ? '全集' : '第' + episodeNumber + '集') + '</strong> - ' + escapeHtml(ep.episodeTitle || '无标题') + '</div>';
        html += '<button class="btn btn-success btn-sm" onclick="fetchDanmuForTest(' + episodeId + ', ' + inlineJsString(title) + ', \\'manual\\', null, ' + inlineJsString(ep.url) + ', ' + collectionEpisodeCount + ')">' +
            (collectionEpisodeCount > 0 ? '获取全集弹幕（' + collectionEpisodeCount + '集）' : '获取弹幕') + '</button>';
        html += '</div>';
    });
    html += '</div>';
    container.innerHTML = html;
    container.style.display = 'block';
    setTimeout(() => container.scrollIntoView({ behavior: 'smooth', block: 'start' }), 10);
}

// 返回搜索结果
function backToManualSearch() {
    invalidateActiveDanmuRequest();
    showDanmuView(['manual-anime-list'], ['manual-episode-list', 'danmu-result-area']);
}

// 返回剧集列表
function backToEpisodeList() {
    invalidateActiveDanmuRequest();
    showDanmuView(['manual-episode-list'], ['danmu-result-area']);
}

// 跳转到指定集数
function jumpToEpisode() {
    const episodeInput = document.getElementById('jump-episode-input');
    const episodeNumber = parseInt(episodeInput.value);
    
    if (!episodeNumber || episodeNumber <= 0) {
        customAlert('请输入有效的集数（正整数）');
        return;
    }
    
    // 查找对应集数的元素
    const episodeElement = document.getElementById('episode-item-' + episodeNumber);
    if (episodeElement) {
        // 滚动到指定元素位置
        episodeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 添加高亮效果以便识别
        episodeElement.classList.add('episode-item-highlight');
        setTimeout(() => {
            episodeElement.classList.remove('episode-item-highlight');
        }, 2000);
    } else {
        customAlert('找不到第' + episodeNumber + '集');
    }
}

function isCurrentDanmuRequest(requestId) {
    return danmuTestState.activeDanmuRequestId === requestId;
}

// =====================
// 获取弹幕并展示结果
// =====================
async function fetchHongguoCollectionDanmu(episodeId, resultArea, requestId) {
    const segmentListUrl = '/api/v2/comment/' + episodeId + '?format=json&segmentflag=true';
    const segmentListResponse = await fetch(buildApiUrl(segmentListUrl));
    if (!segmentListResponse.ok) throw new Error('获取合集分片失败: HTTP ' + segmentListResponse.status);
    const segmentPayload = await segmentListResponse.json();
    const segmentData = segmentPayload && segmentPayload.comments;
    const segments = segmentData && Array.isArray(segmentData.segmentList) ? segmentData.segmentList : [];
    if (segments.length === 0) throw new Error('合集没有可下载的弹幕分片');

    const groupedComments = new Array(segments.length);
    let nextIndex = 0;
    let completed = 0;
    let firstError = null;
    const workerCount = Math.min(4, segments.length);
    const workers = Array.from({ length: workerCount }, async () => {
        while (nextIndex < segments.length) {
            const index = nextIndex++;
            let error = null;
            for (let attempt = 0; attempt < 2; attempt++) {
                try {
                    const response = await fetch(buildApiUrl('/api/v2/segmentcomment?format=json'), {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(segments[index])
                    });
                    if (!response.ok) throw new Error('HTTP ' + response.status);
                    const data = await response.json();
                    groupedComments[index] = Array.isArray(data.comments) ? data.comments : [];
                    error = null;
                    break;
                } catch (e) {
                    error = e;
                }
            }
            if (error && !firstError) firstError = new Error('第 ' + (index + 1) + '/' + segments.length + ' 个分片下载失败: ' + error.message);
            completed++;
            if (isCurrentDanmuRequest(requestId)) {
                const loadingText = resultArea.querySelector('.loading-text');
                if (loadingText) loadingText.textContent = '正在分片下载合集弹幕... ' + completed + '/' + segments.length;
            }
        }
    });
    await Promise.all(workers);
    if (firstError) throw firstError;

    const comments = [];
    const seen = new Set();
    groupedComments.flat().forEach(comment => {
        const key = String(comment.p || '') + '\\u0000' + String(comment.m || '');
        if (seen.has(key)) return;
        seen.add(key);
        comments.push(comment);
    });
    comments.sort((left, right) => {
        const leftTime = Number(left.t !== undefined ? left.t : String(left.p || '').split(',')[0]) || 0;
        const rightTime = Number(right.t !== undefined ? right.t : String(right.p || '').split(',')[0]) || 0;
        return leftTime - rightTime;
    });
    return {
        errorCode: 0,
        success: true,
        errorMessage: '',
        count: comments.length,
        comments,
        videoDuration: Number(segmentData.duration) || 0
    };
}

function refreshDanmuForTest() {
    const state = danmuTestState;
    if (state.currentEpisodeId == null || state.currentCollectionEpisodeCount > 1) return;
    void fetchDanmuForTest(state.currentEpisodeId, state.currentTitle, state.currentMatchSource,
        null, state.currentSourceUrl, state.currentCollectionEpisodeCount, true);
}

async function fetchDanmuForTest(episodeId, title, source, traceBase, sourceUrl, collectionEpisodeCount, forceRefresh = false) {
    const normalizedCollectionCount = Math.max(0, Number(collectionEpisodeCount) || 0);
    if (normalizedCollectionCount > 1) {
        const confirmed = await customConfirm(
            '这是红果合集，共 ' + normalizedCollectionCount + ' 集。\\n\\n获取时会下载整套弹幕，耗时和上游请求量都明显高于单集。请确认集数无误后再继续。',
            '确认下载红果合集'
        );
        if (!confirmed) return;
    }
    addLog('获取弹幕: ' + episodeId + ' (' + title + ')', 'info');
    invalidateActiveDanmuRequest();
    const requestId = ++danmuTestState.nextDanmuRequestId;
    danmuTestState.activeDanmuRequestId = requestId;
    let requestTrace = null;
    if (traceBase) {
        requestTrace = cloneDanmuCallTrace(traceBase);
        danmuTestState.currentCallTrace = requestTrace;
    } else if (source === 'manual' && danmuTestState.currentManualEpisodeCallTraceBase) {
        danmuTestState.currentCallTrace = cloneDanmuCallTrace(danmuTestState.currentManualEpisodeCallTraceBase);
        requestTrace = danmuTestState.currentCallTrace;
    } else {
        requestTrace = cloneDanmuCallTrace(danmuTestState.currentCallTrace);
        danmuTestState.currentCallTrace = requestTrace;
    }
    danmuTestState.currentEpisodeId = episodeId;
    danmuTestState.currentMatchSource = source;
    danmuTestState.currentTitle = title;
    danmuTestState.currentDuration = 0;
    danmuTestState.currentCollectionEpisodeCount = normalizedCollectionCount;
    danmuTestState.currentSourceUrl = getDanmuSourceUrl(sourceUrl);
    danmuTestState.currentSearchQuery = '';

    // 隐藏上级面板
    if (source === 'manual') {
        showDanmuView([], ['manual-episode-list', 'manual-anime-list', 'danmu-result-area']);
    } else {
        showDanmuView([], ['danmu-result-area']);
    }

    // 显示加载动画
    const resultArea = document.getElementById('danmu-result-area');
    resultArea.innerHTML = '<div class="danmu-loading"><div class="loading-spinner"></div><div class="loading-text">正在获取弹幕数据...</div></div>';
    resultArea.style.display = 'block';

    const startTime = performance.now();
    try {
        const supportsDetailedStats = normalizedCollectionCount <= 1 && Boolean(window.danAnyStatsRuntime);
        const commentUrl = '/api/v2/comment/' + episodeId + '?format=json&duration=true' + (forceRefresh ? '&refresh_cache=1' : '');
        let cacheRevision;
        const data = normalizedCollectionCount > 1
            ? await fetchHongguoCollectionDanmu(episodeId, resultArea, requestId)
            : await fetch(buildApiUrl(commentUrl), forceRefresh ? { cache: 'no-store' } : undefined).then(resp => {
                if (!resp.ok) throw new Error('HTTP ' + resp.status);
                cacheRevision = resp.headers.get('x-danmu-cache-revision');
                return resp.json();
            });
        const requestParams = normalizedCollectionCount > 1
            ? 'episodeId: ' + episodeId + '，红果合集分片下载，共' + normalizedCollectionCount + '集'
            : 'episodeId: ' + episodeId + '，format=json，duration=true';
        if (!isCurrentDanmuRequest(requestId)) return;
        const elapsed = ((performance.now() - startTime) / 1000).toFixed(2);
        const durationSeconds = Number((data && data.videoDuration) || 0);

        if (!data.comments || data.comments.length === 0) {
            finishDanmuCallEmpty(requestTrace, startTime, {
                name: '弹幕',
                method: 'GET',
                url: commentUrl,
                params: requestParams
            }, '该剧集暂无弹幕数据');
            customAlert('该剧集暂无弹幕数据');
            addLog('无弹幕数据', 'warn');
            const failureSource = source === 'manual' ? 'manual-episode' : source;
            resultArea.innerHTML = renderDanmuCallFailure(requestTrace, '无弹幕数据', '该剧集暂无弹幕数据', failureSource);
            resultArea.style.display = 'block';
            return;
        }

        finishDanmuCallStep(requestTrace, startTime, {
            name: '弹幕',
            method: 'GET',
            url: commentUrl,
            params: requestParams,
            result: data.comments.length + ' 条弹幕'
        });

        addLog('获取到 ' + data.comments.length + ' 条弹幕, 耗时 ' + elapsed + 's', 'success');

        danmuTestState.allComments = data.comments;
        danmuTestState.currentFilter = 'all';
        danmuTestState.displayedCount = 0;
        danmuTestState.currentDuration = durationSeconds;

        // 重建结果区内容：auto模式只有导出按钮，manual模式有返回+导出
        let toolbarHtml = '<div class="danmu-result-toolbar">';
        if (source === 'manual') {
            toolbarHtml += backBtnHtml('返回列表', 'backToEpisodeList()');
        }
        toolbarHtml += '<div class="danmu-export-btns">' +
                (normalizedCollectionCount <= 1 ? '<button type="button" class="btn btn-sm" onclick="refreshDanmuForTest()">强制刷新缓存</button>' : '') +
                '<select id="danmu-export-format" class="danmu-export-select" aria-label="导出格式">' +
                    '<optgroup label="通用格式">' +
                        '<option value="json">通用 JSON</option>' +
                        '<option value="xml">Bilibili XML（内置）</option>' +
                        '<option value="ass">ASS 字幕</option>' +
                    '</optgroup>' +
                    ${JSON.stringify(danAnyExportOptgroupsHtml)} +
                '</select>' +
                '<button class="btn btn-sm btn-primary" onclick="exportDanmu()">导出</button>' +
            '</div></div>';

        const filterCounts = getDanmuFilterCounts(data.comments);
        resultArea.innerHTML =
            toolbarHtml +
            renderDanmuSourceUrl() +
            '<div class="danmu-stats" id="danmu-stats"></div>' +
            renderDanmuCallTrace(requestTrace) +
            '<div class="danmu-heatmap-container"><h3 class="danmu-section-title">弹幕热力图</h3><div class="danmu-heatmap" id="danmu-heatmap"></div></div>' +
            (supportsDetailedStats && cacheRevision
                ? '<div class="danmu-analytics" id="danmu-analytics"><div class="danmu-analytics-status">正在加载 dan-any 统计…</div></div>'
                : '') +
            '<div class="danmu-list-area"><h3 class="danmu-section-title">弹幕列表</h3>' +
                '<div class="danmu-list-tools">' +
                    '<div class="preview-search danmu-search">' +
                        '<input type="search" id="danmu-search-input" placeholder="搜索弹幕内容" aria-label="搜索弹幕内容" autocomplete="off" oninput="handleDanmuSearch(event)">' +
                        '<button type="button" class="preview-search-clear" id="danmu-search-clear" onclick="clearDanmuSearch()" title="清除搜索" aria-label="清除搜索" hidden>&times;</button>' +
                    '</div>' +
                    '<span class="danmu-search-status" id="danmu-search-status" aria-live="polite"></span>' +
                '</div>' +
                renderDanmuFilterTabs(filterCounts) +
                '<div class="danmu-list" id="danmu-list"></div>' +
                '<button class="btn btn-primary danmu-load-more" id="danmu-load-more" onclick="loadMoreDanmu()">加载更多</button>' +
            '</div>';

        applyDanmuFilter();
        renderDanmuStats(data, elapsed, title, durationSeconds);
        renderDanmuHeatmap(data.comments, durationSeconds);
        renderDanmuList();
        if (!isCurrentDanmuRequest(requestId)) return;
        if (supportsDetailedStats && cacheRevision) {
            void loadDanAnyAnalyticsForTest(episodeId, cacheRevision, requestId, durationSeconds);
        }

        setTimeout(() => resultArea.scrollIntoView({ behavior: 'smooth', block: 'start' }), 10);
    } catch (e) {
        if (!isCurrentDanmuRequest(requestId)) return;
        const commentUrl = '/api/v2/comment/' + episodeId + '?format=json&duration=true';
        finishDanmuCallFailure(requestTrace, startTime, {
            name: '弹幕',
            method: 'GET',
            url: commentUrl,
            params: 'episodeId: ' + episodeId + '，format=json，duration=true'
        }, e);
        customAlert('获取弹幕失败: ' + e.message);
        addLog('获取弹幕失败: ' + e.message, 'error');
        const failureSource = source === 'manual' ? 'manual-episode' : source;
        resultArea.innerHTML = renderDanmuCallFailure(requestTrace, '获取弹幕失败', e.message, failureSource);
        resultArea.style.display = 'block';
    }
}

// =====================
// 导出弹幕（直接请求后端获取格式化数据）
// =====================
function stripInvalidXmlChars(text) {
    let out = '';
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 0xD800 && code <= 0xDBFF) {
            const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
            if (next >= 0xDC00 && next <= 0xDFFF) {
                i++;
                continue;
            }
            out += text.slice(start, i);
            start = i + 1;
            continue;
        }
        const valid = code === 0x09 || code === 0x0A || code === 0x0D
            || (code >= 0x20 && code <= 0xD7FF)
            || (code >= 0xE000 && code <= 0xFFFD);
        if (!valid) {
            out += text.slice(start, i);
            start = i + 1;
        }
    }
    return start === 0 ? text : out + text.slice(start);
}

function escapeDanmuXml(value, attribute) {
    let text = stripInvalidXmlChars(String(value == null ? '' : value))
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    if (attribute) text = text.replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    return text;
}

function downloadDanmuBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
}

function exportLoadedCollection(format, safeTitle) {
    if (format === 'json') {
        const payload = {
            errorCode: 0,
            success: true,
            errorMessage: '',
            count: danmuTestState.allComments.length,
            comments: danmuTestState.allComments,
            videoDuration: danmuTestState.currentDuration
        };
        downloadDanmuBlob(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), safeTitle + '.json');
        return true;
    }
    if (format === 'xml') {
        const items = danmuTestState.allComments.map(comment =>
            '<d p="' + escapeDanmuXml(comment.p || '', true) + '">' + escapeDanmuXml(comment.m || '', false) + '</d>'
        ).join('');
        const xml = '<?xml version="1.0" encoding="UTF-8"?><i>' + items + '</i>';
        downloadDanmuBlob(new Blob([xml], { type: 'application/xml;charset=utf-8' }), safeTitle + '.xml');
        return true;
    }
    return false;
}

async function exportDanmu() {
    const id = danmuTestState.currentEpisodeId;
    if (!id) { customAlert('无弹幕数据可导出'); return; }

    const formatEl = document.getElementById('danmu-export-format');
    const format = (formatEl && formatEl.value) || 'json';

    const title = danmuTestState.currentTitle || ('danmu_' + id);
    // 清理文件名中的非法字符
    const safeTitle = title.replace(/[\\\\/:*?"<>|]/g, '_');

    addLog('导出弹幕 ' + format + '...', 'info');
    try {
        if (danmuTestState.currentCollectionEpisodeCount > 1 && exportLoadedCollection(format, safeTitle)) {
            addLog('导出合集弹幕 ' + format + ' 成功（复用已下载数据）', 'success');
            return;
        }
        const resp = await fetch(buildApiUrl('/api/v2/comment/' + id + '?format=' + encodeURIComponent(format)));
        if (!resp.ok) throw new Error('HTTP ' + resp.status);

        const contentType = (resp.headers && resp.headers.get ? (resp.headers.get('content-type') || '') : '').toLowerCase();
        const mediaType = contentType.split(';')[0].trim();
        if (format === 'ass' && mediaType !== 'text/x-ssa') {
            throw new Error('后端未返回 ASS 字幕');
        }
        if (format === 'xml' && !mediaType.includes('xml')) {
            throw new Error('后端未返回 XML 弹幕');
        }
        const blob = contentType.includes('json')
            ? new Blob([JSON.stringify(await resp.json(), null, 2)], { type: 'application/json' })
            : new Blob([await resp.arrayBuffer()], { type: contentType || 'application/octet-stream' });
        downloadDanmuBlob(blob, safeTitle + '.' + format);
        addLog('导出弹幕 ' + format + ' 成功', 'success');
    } catch (e) {
        customAlert('导出失败: ' + e.message);
        addLog('导出失败: ' + e.message, 'error');
    }
}

// =====================
// dan-any 弹幕统计（danuni.v3.bundle）
// =====================
const DAN_ANY_ANALYTICS_PLACEMENT_LABELS = { 1: '滚动', 2: '逆向', 3: '顶部', 4: '底部' };
const DAN_ANY_FIELD_COLORS = ['#60a5fa', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#22d3ee', '#fb923c', '#f87171'];

function escapeAnalyticsText(value) {
    return escapeHtml(value == null ? '' : String(value));
}

function renderDanAnyFieldCard(title, buckets, colorFormatter = null) {
    const rows = (Array.isArray(buckets) ? buckets : []).slice(0, 10);
    const body = rows.length
        ? rows.map((item, index) => {
            const color = colorFormatter ? colorFormatter(item) : DAN_ANY_FIELD_COLORS[index % DAN_ANY_FIELD_COLORS.length];
            const safeColor = /^#[0-9a-f]{6}$/i.test(color) ? color : DAN_ANY_FIELD_COLORS[index % DAN_ANY_FIELD_COLORS.length];
            return '<div class="danmu-analytics-row">' +
                '<span class="danmu-analytics-dot" style="background:' + safeColor + '"></span>' +
                '<span class="danmu-analytics-label" title="' + escapeAnalyticsText(item.label) + '">' + escapeAnalyticsText(item.label) + '</span>' +
                '<span class="danmu-analytics-count">' + escapeAnalyticsText(item.count) + '</span>' +
            '</div>';
        }).join('')
        : '<div class="danmu-empty-text">无数据</div>';
    return '<div class="danmu-analytics-card"><h4>' + escapeAnalyticsText(title) + '</h4>' + body + '</div>';
}

function renderDanAnyAnalytics(reports, engine) {
    const container = document.getElementById('danmu-analytics');
    if (!container) return;
    const heat = reports.heatmap || { points: [] };
    const content = reports.content_stats || { entries: [] };
    const fields = reports.field_stats || {};
    const daily = reports.daily_heatmap || { days: [] };

    const peak = heat.points.reduce((best, point) => point.count > (best?.count || 0) ? point : best, null);
    const heatBars = heat.points.map(point => {
        const pct = peak && peak.count > 0 ? Math.max(2, (point.count / peak.count) * 100) : 2;
        return '<div class="danmu-analytics-bar" style="height:' + pct.toFixed(1) + '%" title="' +
            escapeAnalyticsText(formatDuration(point.timeMs / 1000) + ' · ' + point.count + ' 条') + '"></div>';
    }).join('');

    const contentRows = (content.entries || []).slice(0, 10).map((item, index) =>
        '<div class="danmu-analytics-row">' +
            '<span class="danmu-analytics-rank">' + (index + 1) + '</span>' +
            '<span class="danmu-analytics-label" title="' + escapeAnalyticsText(item.text) + '">' + escapeAnalyticsText(item.text) + '</span>' +
            '<span class="danmu-analytics-count">' + escapeAnalyticsText(item.count) + '</span>' +
        '</div>').join('') || '<div class="danmu-empty-text">无数据</div>';

    const dailyRows = (daily.days || []).slice(-30).map(day =>
        '<div class="danmu-analytics-row">' +
            '<span class="danmu-analytics-label">' + escapeAnalyticsText(day.date) + '</span>' +
            '<span class="danmu-analytics-count">' + escapeAnalyticsText(day.count) + '</span>' +
        '</div>').join('') || '<div class="danmu-empty-text">缺少发送时间</div>';

    const colorBuckets = (fields.colors || []).map(item => ({ label: item.key, count: item.count, color: item.key }));
    const placementBuckets = (fields.placements || []).map(item => ({
        label: DAN_ANY_ANALYTICS_PLACEMENT_LABELS[item.key] || ('位置 ' + item.key),
        count: item.count,
    }));
    const fontSizeBuckets = (fields.fontSizes || []).map(item => ({ label: item.key + 'px', count: item.count }));
    const authorBuckets = (fields.authors || []).map(item => ({ label: item.key, count: item.count }));
    const sourceBuckets = (fields.sources || []).map(item => ({ label: item.key, count: item.count }));
    const tagBuckets = (fields.tags || []).map(item => ({ label: '标签 ' + item.key, count: item.count }));
    const platformBuckets = (fields.platforms || []).map(item => ({ label: item.platform || item.key || '未知', count: item.count }));

    container.innerHTML =
        '<div class="danmu-analytics-heading">dan-any 详细统计 <span class="danmu-analytics-engine">' +
            (engine === 'full' ? 'WASM Full' : 'Lite JS') + '</span></div>' +
        (engine === 'lite' ? '<p class="danmu-analytics-status">Lite 不提供标签与平台统计</p>' : '') +
        '<div class="danmu-analytics-grid">' +
            '<div class="danmu-analytics-card danmu-analytics-wide"><h4>高能进度条</h4>' +
                '<div class="danmu-analytics-bars">' + (heatBars || '<div class="danmu-empty-text">无数据</div>') + '</div>' +
            '</div>' +
            '<div class="danmu-analytics-card"><h4>刷屏最多</h4>' + contentRows + '</div>' +
            '<div class="danmu-analytics-card"><h4>每日弹幕</h4>' + dailyRows + '</div>' +
            renderDanAnyFieldCard('位置', placementBuckets) +
            renderDanAnyFieldCard('颜色', colorBuckets, item => item.color) +
            renderDanAnyFieldCard('字号', fontSizeBuckets) +
            renderDanAnyFieldCard('作者', authorBuckets) +
            (Array.isArray(fields.sources) ? renderDanAnyFieldCard('来源', sourceBuckets) : '') +
            (engine === 'full' ? renderDanAnyFieldCard('标签', tagBuckets) + renderDanAnyFieldCard('平台', platformBuckets) : '') +
        '</div>';
}

async function loadDanAnyAnalyticsForTest(episodeId, cacheRevision, requestId, durationSeconds) {
    if (!isCurrentDanmuRequest(requestId)) return;
    const runtime = window.danAnyStatsRuntime;
    if (!runtime) return;
    const maxTime = durationSeconds > 0 ? Math.round(durationSeconds * 1000) : undefined;
    const controller = new AbortController();
    danmuTestState.analyticsRequest = controller;
    try {
        const statsUrl = '/api/v2/comment/' + episodeId + '?format=json&statsbundle=cached&statsrevision=' + encodeURIComponent(cacheRevision);
        const response = await fetch(buildApiUrl(statsUrl), { signal: controller.signal });
        if (response.status === 404) {
            if (isCurrentDanmuRequest(requestId)) document.getElementById('danmu-analytics')?.remove();
            return;
        }
        if (!response.ok || !response.headers.get('content-type')?.startsWith('application/octet-stream')) {
            throw new Error('未取得弹幕统计数据');
        }
        runtime.warmUpDanAnyWeb();
        const bundleBytes = new Uint8Array(await response.arrayBuffer());
        if (!isCurrentDanmuRequest(requestId)) return;
        const { engine, reports } = await runtime.computeDanAnyStats(bundleBytes, {
            videoDurationMs: maxTime,
            targetBuckets: 60,
            topN: 10,
        }, controller.signal);
        if (isCurrentDanmuRequest(requestId)) {
            renderDanAnyAnalytics(reports, engine);
        }
    } catch (e) {
        const container = document.getElementById('danmu-analytics');
        if (container && isCurrentDanmuRequest(requestId) && !controller.signal.aborted) {
            container.innerHTML = '<div class="danmu-analytics-status">dan-any 统计失败：' + escapeAnalyticsText(e.message) + '</div>';
        }
    } finally {
        if (danmuTestState.analyticsRequest === controller) danmuTestState.analyticsRequest = null;
    }
}

// =====================
// 弹幕统计
// =====================
function renderDanmuStats(data, elapsed, title, durationSeconds) {
    const comments = data.comments;
    const count = comments.length;

    const maxTime = getEffectiveDuration(comments, durationSeconds);

    // 平均密度
    const durationMin = maxTime / 60;
    const avgDensity = durationMin > 0 ? (count / durationMin).toFixed(1) : '0';

    const container = document.getElementById('danmu-stats');
    container.innerHTML =
        '<div class="danmu-stats-title">' + escapeHtml(title) + '</div>' +
        '<div class="danmu-stats-grid">' +
            '<div class="danmu-stat-card"><div class="stat-value">' + count + '</div><div class="stat-label">弹幕数</div></div>' +
            '<div class="danmu-stat-card"><div class="stat-value">' + formatDuration(maxTime) + '</div><div class="stat-label">时长</div></div>' +
            '<div class="danmu-stat-card"><div class="stat-value">' + avgDensity + ' 条/分</div><div class="stat-label">平均密度</div></div>' +
            '<div class="danmu-stat-card"><div class="stat-value">' + elapsed + 's</div><div class="stat-label">请求耗时</div></div>' +
        '</div>';
}

// =====================
// 弹幕热力图
// =====================
function renderDanmuHeatmap(comments, durationSeconds) {
    const container = document.getElementById('danmu-heatmap');
    const maxTime = getEffectiveDuration(comments, durationSeconds);
    if (maxTime === 0) { container.innerHTML = '<p class="danmu-empty-text">无数据</p>'; return; }

    const barCount = Math.min(60, Math.max(20, Math.ceil(maxTime / 30)));
    const segLen = maxTime / barCount;
    const segs = new Array(barCount).fill(0);
    comments.forEach(c => {
        const t = c.t !== undefined ? c.t : parseDanmuTime(c.p);
        if (t > maxTime) return; // 跳过异常时间点
        const idx = Math.min(Math.floor(t / segLen), barCount - 1);
        segs[idx]++;
    });

    const maxSeg = Math.max(...segs, 1);
    let html = '<div class="danmu-heatmap-interactive">';
    html += '<div class="heatmap-bars">';
    for (let i = 0; i < barCount; i++) {
        const pct = Math.max(2, (segs[i] / maxSeg) * 100);
        const intensity = segs[i] / maxSeg;
        // 从蓝到红的渐变
        const r = Math.round(66 + intensity * 189);
        const g = Math.round(126 - intensity * 80);
        const b = Math.round(234 - intensity * 180);
        const start = i * segLen;
        const end = Math.min((i + 1) * segLen, maxTime);
        const timeLabel = formatDuration(start) + ' - ' + formatDuration(end);
        html += '<div class="heatmap-bar" data-index="' + i + '" data-count="' + segs[i] + '" style="--heatmap-height:' + pct + '%;--heatmap-color:rgb(' + r + ',' + g + ',' + b + ');" aria-label="' + timeLabel + ' | ' + segs[i] + '条弹幕"></div>';
    }
    html += '</div>';
    html += '<div class="danmu-heatmap-indicator"></div><div class="danmu-heatmap-tooltip"></div>';
    html += '</div>';
    html += '<div class="heatmap-axis"><span>00:00</span><span>' + formatDuration(maxTime / 2) + '</span><span>' + formatDuration(maxTime) + '</span></div>';
    container.innerHTML = html;
    bindDanmuHeatmapScrub(container, segs, segLen, maxTime);
}

function bindDanmuHeatmapScrub(container, segs, segLen, maxTime) {
    const interactive = container.querySelector('.danmu-heatmap-interactive');
    const bars = container.querySelector('.heatmap-bars');
    const tooltip = container.querySelector('.danmu-heatmap-tooltip');
    const indicator = container.querySelector('.danmu-heatmap-indicator');
    if (!interactive || !bars || !tooltip || !indicator) return;

    let rafId = null;
    let latestEvent = null;
    const scheduleUpdate = event => {
        latestEvent = event;
        if (rafId) return;
        rafId = requestAnimationFrame(() => {
            rafId = null;
            if (!latestEvent) return;
            updateDanmuHeatmapTooltip(latestEvent, interactive, bars, tooltip, indicator, segs, segLen, maxTime);
        });
    };

    const hideTooltip = () => hideDanmuHeatmapTooltip(bars, tooltip, indicator, () => {
        if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
        }
        latestEvent = null;
    });

    interactive.addEventListener('pointermove', scheduleUpdate, { passive: true });
    interactive.addEventListener('pointerdown', scheduleUpdate, { passive: true });
    interactive.addEventListener('pointerup', hideTooltip, { passive: true });
    interactive.addEventListener('pointercancel', hideTooltip, { passive: true });
    interactive.addEventListener('pointerleave', hideTooltip);
}

function hideDanmuHeatmapTooltip(bars, tooltip, indicator, beforeHide) {
    if (beforeHide) beforeHide();
    tooltip.classList.remove('active');
    indicator.classList.remove('active');
    const activeBar = bars.querySelector('.heatmap-bar.active');
    if (activeBar) activeBar.classList.remove('active');
}

function updateDanmuHeatmapTooltip(event, interactive, bars, tooltip, indicator, segs, segLen, maxTime) {
    if (!event) return;
    const rect = bars.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    const index = Math.max(0, Math.min(segs.length - 1, Math.floor(ratio * segs.length)));
    const start = index * segLen;
    const end = Math.min((index + 1) * segLen, maxTime);
    const leftPct = ((index + 0.5) / segs.length) * 100;

    const activeBar = bars.querySelector('.heatmap-bar.active');
    if (activeBar) activeBar.classList.remove('active');
    const currentBar = bars.querySelector('.heatmap-bar[data-index="' + index + '"]');
    if (currentBar) currentBar.classList.add('active');

    tooltip.innerHTML = '<strong>' + segs[index] + '</strong><span>条弹幕</span><em>' + formatDuration(start) + ' - ' + formatDuration(end) + '</em>';
    tooltip.classList.add('active');
    indicator.classList.add('active');

    const clampedLeft = clampHeatmapTooltipLeft(interactive, tooltip, leftPct);
    tooltip.style.left = clampedLeft + 'px';
    indicator.style.left = leftPct + '%';
}

function clampHeatmapTooltipLeft(interactive, tooltip, leftPct) {
    const width = interactive.clientWidth || 0;
    const tooltipWidth = tooltip.offsetWidth || 0;
    const padding = 8;
    const rawLeft = (leftPct / 100) * width;
    const minLeft = (tooltipWidth / 2) + padding;
    const maxLeft = width - (tooltipWidth / 2) - padding;
    if (width <= tooltipWidth + padding * 2) return width / 2;
    return Math.max(minLeft, Math.min(maxLeft, rawLeft));
}

function getDanmuFilterCounts(comments) {
    const counts = { all: comments.length, scroll: 0, top: 0, bottom: 0 };
    comments.forEach(c => {
        const mode = parseDanmuMode(c.p);
        if (mode === 5) counts.top++;
        else if (mode === 4) counts.bottom++;
        else counts.scroll++;
    });
    return counts;
}

function renderDanmuFilterTabs(counts) {
    const items = [
        { key: 'all', label: '全部' },
        { key: 'scroll', label: '滚动' },
        { key: 'top', label: '顶部' },
        { key: 'bottom', label: '底部' }
    ];
    let html = '<div class="danmu-filter-tabs">';
    items.forEach(item => {
        const active = item.key === 'all' ? ' active' : '';
        html += '<button class="danmu-filter-tab' + active + '" data-count="' + counts[item.key] + '" onclick="filterDanmuList(\\'' + item.key + '\\', event)">' + item.label + '<span class="danmu-filter-count">' + counts[item.key] + '</span></button>';
    });
    html += '</div>';
    return html;
}

// =====================
// 弹幕列表过滤与懒加载
// =====================
function applyDanmuFilter() {
    const filter = danmuTestState.currentFilter;
    let filteredComments;
    if (filter === 'all') {
        filteredComments = danmuTestState.allComments;
    } else {
        const modeMap = { scroll: 1, top: 5, bottom: 4 };
        const targetMode = modeMap[filter];
        filteredComments = danmuTestState.allComments.filter(c => {
            const mode = parseDanmuMode(c.p);
            if (filter === 'scroll') return mode !== 4 && mode !== 5;
            return mode === targetMode;
        });
    }

    const keywords = String(danmuTestState.currentSearchQuery || '')
        .trim()
        .toLocaleLowerCase()
        .split(/\\s+/)
        .filter(Boolean);
    if (keywords.length > 0) {
        filteredComments = filteredComments.filter(comment => {
            const content = String((comment && comment.m) || '').toLocaleLowerCase();
            return keywords.every(keyword => content.includes(keyword));
        });
    }

    danmuTestState.filteredComments = filteredComments;
    danmuTestState.displayedCount = 0;
    const status = document.getElementById('danmu-search-status');
    if (status) {
        status.textContent = keywords.length > 0 ? filteredComments.length + ' 条匹配' : '';
    }
}

function handleDanmuSearch(event) {
    const value = event && event.target ? event.target.value : '';
    danmuTestState.currentSearchQuery = value;
    const clearButton = document.getElementById('danmu-search-clear');
    if (clearButton) clearButton.hidden = !value;
    applyDanmuFilter();
    renderDanmuList();
}

function clearDanmuSearch() {
    const input = document.getElementById('danmu-search-input');
    const clearButton = document.getElementById('danmu-search-clear');
    if (input) input.value = '';
    if (clearButton) clearButton.hidden = true;
    danmuTestState.currentSearchQuery = '';
    applyDanmuFilter();
    renderDanmuList();
    if (input) input.focus();
}

function filterDanmuList(type, event) {
    document.querySelectorAll('.danmu-filter-tab').forEach(btn => btn.classList.remove('active'));
    const tab = event.currentTarget || event.target.closest('.danmu-filter-tab');
    if (tab) tab.classList.add('active');
    danmuTestState.currentFilter = type;
    applyDanmuFilter();
    renderDanmuList();
}

function renderDanmuList() {
    const list = danmuTestState.filteredComments;
    const end = Math.min(danmuTestState.displayedCount + danmuTestState.pageSize, list.length);
    let html = '';

    for (let i = danmuTestState.displayedCount; i < end; i++) {
        const c = list[i];
        const time = c.t !== undefined ? c.t : parseDanmuTime(c.p);
        const mode = parseDanmuMode(c.p);
        const color = parseDanmuColor(c.p);
        const hexColor = decColorToHex(color);
        const modeLabel = getModeLabel(mode);

        html += '<div class="danmu-item">' +
            '<span class="danmu-time">' + formatDuration(time) + '</span>' +
            '<span class="danmu-color-dot" style="--danmu-color-dot:' + hexColor + ';" title="' + hexColor + '"></span>' +
            '<span class="danmu-mode-tag danmu-mode-' + (mode === 5 ? 'top' : mode === 4 ? 'bottom' : 'scroll') + '">' + modeLabel + '</span>' +
            '<span class="danmu-text">' + escapeHtml(c.m) + '</span>' +
            '</div>';
    }

    const container = document.getElementById('danmu-list');
    if (danmuTestState.displayedCount === 0) {
        const emptyText = danmuTestState.currentSearchQuery.trim() ? '未找到匹配的弹幕' : '无弹幕数据';
        container.innerHTML = html || '<p class="danmu-empty-text danmu-empty-list">' + emptyText + '</p>';
    } else {
        container.insertAdjacentHTML('beforeend', html);
    }
    danmuTestState.displayedCount = end;

    // 控制加载更多按钮
    const loadMoreBtn = document.getElementById('danmu-load-more');
    if (end < list.length) {
        loadMoreBtn.style.display = 'block';
        loadMoreBtn.textContent = '加载更多 (' + end + '/' + list.length + ')';
    } else {
        loadMoreBtn.style.display = 'none';
    }
}

function loadMoreDanmu() {
    renderDanmuList();
}
`;
