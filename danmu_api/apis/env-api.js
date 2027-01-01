import { jsonResponse } from '../utils/http-util.js';
import { log } from '../utils/log-util.js';
import { HandlerFactory } from '../configs/handlers/handler-factory.js';
import { globals } from '../configs/globals.js';
import { syncBangumiDataLifecycleOnConfigChange } from '../utils/bangumi-data-util.js';
import { syncRemoteTitleMappingConfig } from '../utils/remote-title-mapping-util.js';
import { syncRemoteAutoMatchMappingConfig } from '../utils/auto-match-mapping-url-util.js';
import AIClient from '../utils/ai-util.js';
import { verifyNipaplayAccount } from '../utils/nipaplay-util.js';

function syncIntegrationsAfterEnvChange(key, deployPlatform) {
  if (key === 'USE_BANGUMI_DATA') syncBangumiDataLifecycleOnConfigChange(deployPlatform);
  if (key === 'TITLE_MAPPING_TABLE_URL') syncRemoteTitleMappingConfig();
  if (key === 'AUTO_MATCH_MAPPING_TABLE_URL') syncRemoteAutoMatchMappingConfig();
}

// 环境变量名仅接受字母/数字/下划线且不以数字开头；名称中的换行会把 .env 拆出任意额外行
function isValidEnvKey(key) {
  return typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key);
}

/**
 * 处理设置环境变量的请求
 */
export async function handleSetEnv(request) {
  try {
    const { key, value } = await request.json();

    if (!key) {
      return jsonResponse({ success: false, message: '缺少环境变量名称' }, 400);
    }
    if (!isValidEnvKey(key)) {
      return jsonResponse({ success: false, message: '环境变量名称只能包含字母、数字、下划线，且不以数字开头' }, 400);
    }

    // 获取当前部署平台
    const deployPlatform = globals.deployPlatform;
    
    // 根据部署平台获取相应的handler
    const handler = await HandlerFactory.getHandler(deployPlatform);
    
    // 调用handler的setEnv方法
    const result = await handler.setEnv(key, value);
    
    if (result) syncIntegrationsAfterEnvChange(key, deployPlatform);

    if (result) {
      return jsonResponse({ success: true, message: `环境变量 ${key} 设置成功` });
    } else {
      return jsonResponse({ success: false, message: `环境变量 ${key} 设置失败` }, 500);
    }
  } catch (error) {
    log("error", "[system] [server] 设置环境变量失败:", error);
    return jsonResponse({ success: false, message: `设置环境变量失败: ${error.message}` }, 500);
  }
}

/**
 * 处理添加环境变量的请求
 */
export async function handleAddEnv(request) {
  try {
    const { key, value } = await request.json();

    if (!key) {
      return jsonResponse({ success: false, message: '缺少环境变量名称' }, 400);
    }
    if (!isValidEnvKey(key)) {
      return jsonResponse({ success: false, message: '环境变量名称只能包含字母、数字、下划线，且不以数字开头' }, 400);
    }

    // 获取当前部署平台
    const deployPlatform = globals.deployPlatform ;
    
    // 根据部署平台获取相应的handler
    const handler = await HandlerFactory.getHandler(deployPlatform);
    
    // 调用handler的addEnv方法
    const result = await handler.addEnv(key, value);
    
    if (result) syncIntegrationsAfterEnvChange(key, deployPlatform);

    if (result) {
      return jsonResponse({ success: true, message: `环境变量 ${key} 添加成功` });
    } else {
      return jsonResponse({ success: false, message: `环境变量 ${key} 添加失败` }, 500);
    }
  } catch (error) {
    log("error", "[system] [server] 添加环境变量失败:", error);
    return jsonResponse({ success: false, message: `添加环境变量失败: ${error.message}` }, 500);
  }
}

/**
 * 处理删除环境变量的请求
 */
export async function handleDelEnv(request) {
  try {
    const { key } = await request.json();

    if (!key) {
      return jsonResponse({ success: false, message: '缺少环境变量名称' }, 400);
    }
    if (!isValidEnvKey(key)) {
      return jsonResponse({ success: false, message: '环境变量名称只能包含字母、数字、下划线，且不以数字开头' }, 400);
    }

    // 获取当前部署平台
    const deployPlatform = globals.deployPlatform;
    
    // 根据部署平台获取相应的handler
    const handler = await HandlerFactory.getHandler(deployPlatform);
    
    // 调用handler的delEnv方法
    const result = await handler.delEnv(key);
    
    if (result) syncIntegrationsAfterEnvChange(key, deployPlatform);

    if (result) {
      return jsonResponse({ success: true, message: `环境变量 ${key} 删除成功` });
    } else {
      return jsonResponse({ success: false, message: `环境变量 ${key} 删除失败` }, 500);
    }
  } catch (error) {
    log("error", "[system] [server] 删除环境变量失败:", error);
    return jsonResponse({ success: false, message: `删除环境变量失败: ${error.message}` }, 500);
  }
}

/**
 * 处理AI连通性验证请求
 */
export async function handleAiVerify(request) {
  try {
    const body = await request.json();
    
    // 从请求体获取配置，如果没有则使用全局配置
    const aiBaseUrl = body.aiBaseUrl || globals.aiBaseUrl || 'https://api.openai.com/v1';
    const aiModel = body.aiModel || globals.aiModel || 'gpt-4o';
    const aiApiKey = body.aiApiKey || globals.aiApiKey;
    
    if (!aiApiKey) {
      return jsonResponse({ 
        success: false, 
        ok: false,
        message: 'AI_API_KEY 未配置' 
      }, 400);
    }
    
    // 创建 AI 客户端
    const ai = new AIClient({
      provider: String(body.aiProvider ?? '').trim() || globals.aiProvider,
      baseURL: aiBaseUrl,
      model: aiModel,
      apiKey: aiApiKey,
      systemPrompt: '回答尽量简洁',
    });
    
    // 执行验证
    const status = await ai.verify();
    
    if (status.ok) {
      return jsonResponse({ 
        success: true, 
        ok: true,
        message: 'AI 服务连通性测试成功' 
      });
    } else {
      return jsonResponse({ 
        success: false, 
        ok: false,
        message: `AI 服务连通性测试失败: ${status.error}` 
      }, 200);
    }
  } catch (error) {
    log("error", "[system] [server] AI 连通性验证失败:", error);
    return jsonResponse({ 
      success: false, 
      ok: false,
      message: `AI 连通性验证失败: ${error.message}` 
    }, 500);
  }
}

/**
 * 处理弹弹play账号连通性验证请求
 */
export async function handleDandanplayVerify(request) {
  try {
    const body = await request.json().catch(() => ({}));

    // 从请求体获取配置，如果没有则使用全局配置
    const account = body.dandanplayAccount || globals.dandanplayAccount;
    const password = body.dandanplayPassword || globals.dandanplayPassword;

    const result = await verifyNipaplayAccount(account, password);

    if (result.ok) {
      return jsonResponse({ success: true, ok: true, message: result.message });
    }
    return jsonResponse({ success: false, ok: false, message: result.message }, 200);
  } catch (error) {
    log("error", "[system] [server] 弹弹play账号连通性验证失败:", error);
    return jsonResponse({
      success: false,
      ok: false,
      message: `弹弹play账号连通性验证失败: ${error.message}`
    }, 500);
  }
}
