// @ts-check
// 副屏收事件、发律师动作的通道。电脑上连本机服务（src/screen/server.ts）：事件走 Server-Sent Events，动作 POST 过去。
// 核心包里这个文件换成页内直连核心的版本（src/ipad/transport.ts，npm run build:ipad），screen.js 不用改。

/** @typedef {import('../pipeline/types.ts').ScreenEvent} ScreenEvent */
/** @typedef {import('./keys.ts').KeyBindingsView} KeyBindingsView */

/**
 * 开始收事件。onKeys 收快捷键绑定（配置页改了就再发一次）。
 * @param {{ onEvent: (event: ScreenEvent) => void, onKeys: (keys: KeyBindingsView) => void }} handlers
 * @returns {void}
 */
export function connect({ onEvent, onKeys }) {
  const events = new EventSource('/events');
  events.addEventListener('keys', (message) => {
    if (message instanceof MessageEvent) onKeys(JSON.parse(message.data));
  });
  events.addEventListener('message', (message) => {
    /** @type {ScreenEvent} */
    const event = JSON.parse(message.data);
    onEvent(event);
  });
}

/**
 * 发一个律师的动作（按钮上的 data-action：next-caller、recheck），返回发出去了没有。
 * @param {string} action
 * @returns {Promise<boolean>}
 */
export async function sendAction(action) {
  const response = await fetch(`/actions/${action}`, { method: 'POST' });
  return response.ok;
}
