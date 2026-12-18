// language=JavaScript
export const pushDanmuJsContent = /* javascript */ `
// 推送弹幕功能相关

// 从环境变量获取默认推送地址
function getDefaultPushUrl(config) {
    const pushUrl = config.originalEnvVars?.DANMU_PUSH_URL || '';
    return pushUrl.trim();
}

// 设置默认推送地址
function setDefaultPushUrl(config) {
    const defaultPushUrl = getDefaultPushUrl(config);
    if (defaultPushUrl) {
        const pushUrlInput = document.getElementById('push-url');
        if (pushUrlInput && !pushUrlInput.value) {
            pushUrlInput.value = defaultPushUrl;
        }
    }
}

// 初始化推送弹幕界面
function initPushDanmuInterface() {
    const searchKeywordInput = document.getElementById('push-search-keyword');
    if (searchKeywordInput) {
        // 添加回车键搜索事件监听
        searchKeywordInput.addEventListener('keypress', function(event) {
            if (event.key === 'Enter') {
                searchAnimeForPush();
            }
        });
    }
}

// 搜索动漫用于推送
function searchAnimeForPush() {
    const keyword = document.getElementById('push-search-keyword').value.trim();
    const pushUrl = document.getElementById('push-url').value.trim();
    const searchBtn = document.querySelector('#push-section .btn-primary');
    
    if (!keyword) {
        customAlert('请输入搜索关键字');
        return;
    }
    
    // 搜索时不再校验pushUrl是否为空，只在推送时校验
    
    // 添加加载状态
    const originalText = searchBtn.textContent;
    searchBtn.innerHTML = '<span class="loading-spinner-small"></span>';
    searchBtn.disabled = true;
    
    // 构建搜索API请求URL
    const searchUrl = buildApiUrl('/api/v2/search/anime?keyword=' + encodeURIComponent(keyword));
    
    addLog(\`开始搜索动漫: \${keyword}\`, 'info');
    
    // 发送搜索请求
    fetch(searchUrl)
        .then(response => {
            if (!response.ok) {
                throw new Error(\`HTTP error! status: \${response.status}\`);
            }
            return response.json();
        })
        .then(data => {
            if (data.success && data.animes.length > 0) {
                displayAnimeListForPush(data.animes, pushUrl);
            } else {
                document.getElementById('push-anime-list').style.display = 'none';
                document.getElementById('push-episode-list').style.display = 'none';
                customAlert('未找到相关动漫');
                addLog('未找到相关动漫', 'warn');
            }
        })
        .catch(error => {
            console.error('搜索动漫失败:', error);
            customAlert('搜索动漫失败: ' + error.message);
            addLog('搜索动漫失败: ' + error.message, 'error');
        })
        .finally(() => {
            // 恢复按钮状态
            searchBtn.innerHTML = originalText;
            searchBtn.disabled = false;
        });
}

// 展示动漫列表用于推送
function displayAnimeListForPush(animes, pushUrl) {
    const container = document.getElementById('push-anime-list');
    let html = '<h3>搜索结果</h3><div class="anime-grid">';

    const safePushUrl = escapeHtml(pushUrl);
    animes.forEach(anime => {
        const imageUrl = anime.imageUrl || 'https://placehold.co/150x200?text=No+Image';
        html += \`
            <div class="anime-item" data-push-url="\${safePushUrl}" onclick="getBangumiForPush(\${escapeHtml(String(anime.animeId))}, this.dataset.pushUrl)">
                <img src="\${escapeHtml(imageUrl)}" alt="\${escapeHtml(anime.animeTitle)}" referrerpolicy="no-referrer" class="anime-item-img" onerror="applyAnimeCoverFallback(this)">
                <h4 class="anime-title">\${escapeHtml(anime.animeTitle)} - 共\${escapeHtml(String(anime.episodeCount))}集</h4>
            </div>
        \`; 
    });
    
    html += '</div>';
    container.innerHTML = html;
    container.style.display = 'block';
    
    addLog(\`显示 \${animes.length} 个动漫结果\`, 'info');
}

// 获取番剧详情用于推送
function getBangumiForPush(animeId, pushUrl) {
    const bangumiUrl = buildApiUrl('/api/v2/bangumi/' + animeId);
    
    addLog(\`获取番剧详情: \${animeId}\`, 'info');
    
    fetch(bangumiUrl)
        .then(response => {
            if (!response.ok) {
                throw new Error(\`HTTP error! status: \${response.status}\`);
            }
            return response.json();
        })
        .then(data => {
            if (data.success && data.bangumi && data.bangumi.episodes) {
                displayEpisodeListForPush(data.bangumi.animeTitle, data.bangumi.episodes, pushUrl);
            } else {
                customAlert('该动漫暂无剧集信息');
                addLog('该动漫暂无剧集信息', 'warn');
            }
        })
        .catch(error => {
            console.error('获取番剧详情失败:', error);
            customAlert('获取番剧详情失败: ' + error.message);
            addLog('获取番剧详情失败: ' + error.message, 'error');
        });
}

// 展示剧集列表用于推送
function displayEpisodeListForPush(animeTitle, episodes, pushUrl) {
    const container = document.getElementById('push-episode-list');
    let html = \`<h3>剧集列表</h3><h4 class="text-yellow-gold">\${escapeHtml(animeTitle)}</h4>\`;
    
    // 添加跳转到指定集数的功能
    html += \`
    <div class="jump-to-episode">
        <span>跳转到第</span>
        <input type="number" id="jump-episode-input-push" class="jump-episode-input" placeholder="输入集数" min="1">
        <span>集</span>
        <button class="btn btn-primary btn-sm jump-episode-btn" onclick="jumpToEpisodeForPushDanmu()">跳转</button>
        <span class="jump-episode-total">共\${episodes.length}集</span>
    </div>\`;
    
    html += '<div class="episode-list-container">';
    
    episodes.forEach(episode => {
        // 生成弹幕URL
        const commentUrl = window.location.origin + buildApiUrl('/api/v2/comment/' + episode.episodeId + '?format=xml');
        const episodeLabel = episode.episodeTitle || '第' + episode.episodeNumber + '集';
        html += \`
            <div class="episode-item" id="episode-item-push-\${escapeHtml(String(episode.episodeNumber))}">
                <div class="episode-item-content">
                    <strong>第\${escapeHtml(String(episode.episodeNumber))}集</strong> - \${escapeHtml(episode.episodeTitle || '无标题')}
                </div>
                <button class="btn btn-success btn-sm episode-push-btn" data-push-url="\${escapeHtml(pushUrl)}" data-comment-url="\${escapeHtml(commentUrl)}" data-episode-title="\${escapeHtml(episodeLabel)}" onclick="pushDanmu(this.dataset.pushUrl, this.dataset.commentUrl, this.dataset.episodeTitle)">推送</button>
            </div>
        \`; 
    });
    
    html += '</div>';
    container.innerHTML = html;
    container.style.display = 'block';
    
    addLog(\`显示 \${episodes.length} 个剧集\`, 'info');
    
    // 自动滚动到剧集列表处
    setTimeout(() => {
        container.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 10);
}

// 跳转到指定集数（推送弹幕版）
function jumpToEpisodeForPushDanmu() {
    const episodeInput = document.getElementById('jump-episode-input-push');
    const episodeNumber = parseInt(episodeInput.value);
    
    if (!episodeNumber || episodeNumber <= 0) {
        customAlert('请输入有效的集数（正整数）');
        return;
    }
    
    // 查找对应集数的元素
    const episodeElement = document.getElementById('episode-item-push-' + episodeNumber);
    if (episodeElement) {
        // 滚动到指定元素位置
        episodeElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 添加高亮效果以便识别
        episodeElement.style.backgroundColor = '#fff3cd'; // 黄色背景高亮
        setTimeout(() => {
            episodeElement.style.backgroundColor = ''; // 恢复原色
        }, 2000);
    } else {
        customAlert('找不到第' + episodeNumber + '集');
    }
}

// 推送弹幕
async function pushDanmu(pushUrl, commentUrl, episodeTitle) {
    // 获取推送按钮元素
    const pushButton = event.target; // 通过事件对象获取当前点击的按钮

    // 校验推送地址是否为空
    if (!pushUrl || pushUrl.trim() === '') {
        customAlert('请输入推送地址');
        if (pushButton) {
            pushButton.innerHTML = '推送';
            pushButton.disabled = false;
        }
        return;
    }

    if (pushButton) {
        const originalText = pushButton.innerHTML;
        pushButton.innerHTML = '<span class="loading-spinner-small"></span>';
        pushButton.disabled = true;
    }

    try {       
        // 向推送地址发送弹幕数据
        const pushResponse = await fetch(pushUrl + encodeURIComponent(commentUrl), {
            method: 'GET',
            mode: 'no-cors', // 由于跨域限制，使用no-cors模式
        });

        customAlert('弹幕推送成功！' + episodeTitle);
        addLog('弹幕推送成功 - ' + episodeTitle, 'success');
    } catch (error) {
        console.error('推送弹幕失败:', error);
        customAlert('推送弹幕失败: ' + error.message);
        addLog('推送弹幕失败: ' + error.message, 'error');
    } finally {
        // 恢复按钮状态
        if (pushButton) {
            pushButton.innerHTML = '推送';
            pushButton.disabled = false;
        }
    }
}
`;
