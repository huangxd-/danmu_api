// Forward / Bilibili 内置 PB 解码兜底没有 LiteRecord；仅桥接已知原始 mode，
// 真实降级由 dan-any Lite 插件完成，服务器与 Loon 不再预处理原始载荷。
import {
  LITE_FLAG_BILI_NATIVE_MODE7,
  LITE_FLAG_BILI_NATIVE_MODE8,
  LITE_FLAG_BILI_NATIVE_MODE9,
} from '@dan-uni/dan-any/lite';
import { nativeDowngradeLiteSync } from '@dan-uni/dan-any/lite/plugins/native-downgrade';

export function downgradeBiliNativeText(text, mode, policy = 'raw_text') {
  const flags = {
    7: LITE_FLAG_BILI_NATIVE_MODE7,
    8: LITE_FLAG_BILI_NATIVE_MODE8,
    9: LITE_FLAG_BILI_NATIVE_MODE9,
  }[mode];
  if (!flags || policy === 'off') return text;
  const { records } = nativeDowngradeLiteSync([{
    id: '', positionMs: 0, placement: 1, colorRgb: 0xffffff,
    gradEndRgb: -1, likeCount: -1, fontSize: 25, opacity: -1,
    sendTime: 0, author: '', text, flags,
  }], { policy });
  return records[0]?.text ?? null;
}
