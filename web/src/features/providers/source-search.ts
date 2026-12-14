import { tr } from '@/i18n';

/** "Pi" is a client name. Searching it must not return every API, Copilot or Pixel. */
export function matchesSource(query: string, ...fields: string[]) {
  const text = fields.join(' ').toLowerCase();
  return query.trim().toLowerCase().split(/\s+/).every((part) => part === 'pi' ? /\bpi\b/.test(text) : text.includes(part));
}

export const agySourceName = tr('Antigravity CLI · Gemini');
export const agySourceNote = tr('用 Google 登录，在聊天框使用官方客户端');

export function matchesAgy(query: string) {
  return matchesSource(query, agySourceName, agySourceNote, 'agy Google Gemini Antigravity', tr('订阅 登录 安装 授权 login subscription install sign in'));
}

export const piSourceName = tr('Pi · Google AI Ultra');
export const piSourceNote = tr('在 Pi 终端使用 Gemini，仅限符合条件的方案管理员');

export function matchesPi(query: string) {
  return matchesSource(query, piSourceName, piSourceNote, 'Pi Gemini google-ai-ultra', tr('订阅 登录 安装 授权 方案 管理员 login subscription install sign in'));
}
