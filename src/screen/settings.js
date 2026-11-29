// @ts-check
// 这里只记下律师按的键；校验和保存归本机服务（src/screen/keys.ts），保存后以服务给回的写法为准
import { DEFAULT_KEYS, keyLabel, normalizeKey } from './key-rules.js';

/** @typedef {import('./keys.ts').KeyBindings} KeyBindings */
/** @typedef {import('./keys.ts').KeyBindingsView} KeyBindingsView */
/** @typedef {import('./keys.ts').LawyerAction} LawyerAction */

/** @param {string} id */
function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`配置页里缺少 #${id}`);
  return node;
}

/** @param {string | undefined} value @returns {value is LawyerAction} */
const isAction = (value) => value === 'nextCaller' || value === 'recheck';

const rows = [...document.querySelectorAll('tr[data-action]')].filter((row) => row instanceof HTMLElement);
const messageEl = byId('message');
/** @type {KeyBindings} */
let saved = { ...DEFAULT_KEYS };
/** @type {KeyBindings} */
let pending = { ...DEFAULT_KEYS };
/** @type {LawyerAction | null} */
let waitingFor = null;

function render() {
  for (const row of rows) {
    const action = row.dataset.action;
    const kbd = row.querySelector('kbd');
    if (!isAction(action) || !kbd) continue;
    const waiting = waitingFor === action;
    kbd.textContent = waiting ? '请按键…' : keyLabel(pending[action]);
    kbd.className = waiting ? 'waiting' : pending[action] !== saved[action] ? 'changed' : '';
  }
}

/** @param {string} text @param {'ok' | 'error' | ''} [kind] */
function say(text, kind = '') {
  messageEl.textContent = text;
  messageEl.className = kind;
}

/** @param {KeyBindingsView} keys */
function adopt(keys) {
  saved = { nextCaller: keys.nextCaller.key, recheck: keys.recheck.key };
  pending = { ...saved };
}

async function load() {
  adopt(await (await fetch('/keys')).json());
  render();
}

for (const row of rows) {
  const button = row.querySelector('button');
  const action = row.dataset.action;
  if (!button || !isAction(action)) continue;
  button.addEventListener('click', () => {
    button.blur();
    waitingFor = action;
    say('');
    render();
  });
}

document.addEventListener('keydown', (e) => {
  if (!waitingFor) return;
  e.preventDefault();
  if (e.key !== 'Escape') pending[waitingFor] = normalizeKey(e.key);
  waitingFor = null;
  render();
});

byId('reset').addEventListener('click', () => {
  waitingFor = null;
  pending = { ...DEFAULT_KEYS };
  say('已恢复默认，点「保存」后生效。');
  render();
});

byId('save').addEventListener('click', async () => {
  waitingFor = null;
  try {
    const response = await fetch('/keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pending),
    });
    if (!response.ok) {
      say(`没保存：${await response.text()}`, 'error');
      render();
      return;
    }
    /** @type {KeyBindingsView} */
    const keys = await response.json();
    adopt(keys);
    say(`已保存。切到下一位：${keys.nextCaller.label}，重新查：${keys.recheck.label}。`, 'ok');
  } catch {
    say('没保存：连不上本机服务，回放或直播程序还开着吗？', 'error');
  }
  render();
});

load().catch(() => say('读不到当前的绑定：连不上本机服务。', 'error'));
