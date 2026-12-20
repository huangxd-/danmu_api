import BaseHandler from "./base-handler.js";
import { log } from "../../utils/log-util.js";
import { Envs } from "../envs.js";
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// =====================
// Node环境变量处理类
// =====================

export class NodeHandler extends BaseHandler {
  /**
   * 在本地配置文件中设置环境变量
   */
  updateConfigValue(key, value) {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);

    const envPath = path.join(__dirname, '..', '..', '..', 'config', '.env');

    const envExists = fs.existsSync(envPath);

    if (!envExists) {
      throw new Error('.env not found');
    }

    let updated = false;

    try {
      let processedValue = value;
      if (/[\r\n]/.test(String(processedValue))) {
        // 多行值（如 AI_MATCH_PROMPT）按 JSON 字符串写入，换行在 .env 中保持单行、读回时还原
        processedValue = JSON.stringify(String(processedValue).replace(/\r\n?/g, '\n'));
      } else if (key === 'BLOCKED_WORDS') {
        // BLOCKED_WORDS 的值可能含逗号等，加双引号包裹
        if (!processedValue.startsWith('"') && !processedValue.endsWith('"')) {
          processedValue = `"${processedValue}"`;
        }
      }

      // 更新 .env 文件
      if (envExists) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        const lines = envContent.split('\n');
        let keyFound = false;

        // 查找并更新现有键
        for (let i = 0; i < lines.length; i++) {
          const trimmed = lines[i].trim();
          if (trimmed && !trimmed.startsWith('#')) {
            const match = trimmed.match(/^([^=]+)=/);
            if (match && match[1].trim() === key) {
              lines[i] = `${key}=${processedValue}`;
              keyFound = true;
              break;
            }
          }
        }

        // 如果键不存在,添加到文件末尾
        if (!keyFound) {
          if (lines[lines.length - 1] !== '') {
            lines.push('');
          }
          lines.push(`${key}=${processedValue}`);
        }

        fs.writeFileSync(envPath, lines.join('\n'), 'utf8');
        // 同步 .env 原始解析结果，使绕过 dotenv 截断读取的变量即时取到刚写入的值
        if (Envs.rawEnvValues) {
          Envs.rawEnvValues = Envs.parseRawEnvText(lines.join('\n'));
        }
        log("info", `[system] [server] Updated ${key} in .env`);
        updated = true;
      }

      return updated;
    } catch (error) {
      log("error", '[system] [server] Error updating configuration:', error.message);
      throw error;
    }
  }

  /**
   * 设置环境变量并重新初始化全局配置
   */
  async setEnv(key, value) {
    // sensitiveKeys 为按 encrypt 读取的凭据类变量，其值仅在运行期使用，不在日志以明文呈现
    const isSensitive = Envs.sensitiveKeys.has(key);
    log("info", '[system] [server] Setting environment variable:', key, '=', isSensitive ? '***' : value);

    try {
      // 更新配置文件
      const updated = this.updateConfigValue(key, value);

      if (!updated) {
        throw new Error('Failed to update configuration files');
      }

      return this.updateLocalEnv(key, value);
    } catch (error) {
      log("error", '[system] [server] ✗ Failed to set environment variable:', error.message);
    }
  }

  /**
   * 添加新的环境变量
   */
  async addEnv(key, value) {
    // addEnv 和 setEnv 在这个场景下逻辑相同
    return await this.setEnv(key, value);
  }

  /**
   * 删除环境变量
   */
  async delEnv(key) {
    const __filename = fileURLToPath(import.meta.url);
    const __dirname = path.dirname(__filename);

    const envPath = path.join(__dirname, '..', '..', '..', 'config', '.env');

    let deleted = false;

    try {
      // 从 .env 文件删除
      if (fs.existsSync(envPath)) {
        const envContent = fs.readFileSync(envPath, 'utf8');
        const lines = envContent.split('\n');
        const filteredLines = lines.filter(line => {
          const trimmed = line.trim();
          if (!trimmed || trimmed.startsWith('#')) return true;
          const match = trimmed.match(/^([^=]+)=/);
          return !(match && match[1].trim() === key);
        });

        fs.writeFileSync(envPath, filteredLines.join('\n'), 'utf8');
        // 同步 .env 原始解析结果，使被删除的变量不残留于原始值中
        if (Envs.rawEnvValues) {
          Envs.rawEnvValues = Envs.parseRawEnvText(filteredLines.join('\n'));
        }
        log("info", `[system] [server] Deleted ${key} from .env`);
        deleted = true;
      }

      if (deleted) {
        return this.delLocalEnv(key);
      }

      return false;
    } catch (error) {
      log("error", '[system] [server] ✗ Failed to delete environment variable:', error.message);
    }
  }
}
