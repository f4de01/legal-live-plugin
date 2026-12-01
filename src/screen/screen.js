// @ts-check
// 副屏只画事件，不含业务逻辑。事件的类型就是核心管线发的 ScreenEvent，管线改了事件的样子，这里的类型检查会跟着报
import { normalizeKey } from './key-rules.js';
import { transcriptAfter } from './transcript.js';

/** @typedef {import('../pipeline/types.ts').ScreenEvent} ScreenEvent */
/** @typedef {import('../pipeline/types.ts').Citation} Citation */
/** @typedef {import('./keys.ts').KeyBindingsView} KeyBindingsView */
/**
 * @template {ScreenEvent['type']} T
 * @typedef {Extract<ScreenEvent, { type: T }>} EventOf
 */

/** @param {string} id */
function byId(id) {
  const node = document.getElementById(id);
  if (!node) throw new Error(`副屏网页里缺少 #${id}`);
  return node;
}

const summaryEl = byId('summary');
const followUpsEl = byId('follow-ups');
const transcriptEl = byId('transcript');
const statutesEl = byId('statutes');
const conclusionEl = byId('conclusion');
const regionEl = byId('region');
const govEl = byId('gov');

/**
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Partial<HTMLElementTagNameMap[K]>} [props]
 * @param {(Node | string)[]} [children]
 * @returns {HTMLElementTagNameMap[K]}
 */
function el(tag, props = {}, children = []) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

/** @param {EventOf<'summary'>} event */
function renderSummary({ summary, regionLabel, followUps }) {
  regionEl.textContent = regionLabel;
  summaryEl.replaceChildren(
    el('span', { className: 'case-type', textContent: summary.caseType || '案由未定' }),
    el('p', { className: 'gist', textContent: summary.gist }),
    el('h2', { textContent: '已知事实' }),
    summary.facts.length
      ? el('ul', { className: 'facts' }, summary.facts.map((f) => el('li', { textContent: f })))
      : el('p', { className: 'empty', textContent: '暂无' }),
  );
  // 追问单独一块，排在结论下面；律师问过的撤下时也只换这一块
  followUpsEl.replaceChildren(
    el('h2', { textContent: '追问' }),
    followUps.length
      ? el('ol', { className: 'follow-ups' }, followUps.map((q) => el('li', { textContent: q })))
      : el('p', { className: 'empty', textContent: '暂无' }),
  );
}

/**
 * 每条法规默认收起，只露名称、条号、时效、效力级别；点这一条展开全文、再点收起，由浏览器的 details 管，各条互不影响。
 * 每次上屏都新建，新一轮法规全部回到收起。
 * @param {EventOf<'statutes'>} event
 */
function renderStatutes({ statutes }) {
  statutesEl.replaceChildren(
    el('h2', { textContent: '法规原文' }),
    ...(statutes.length
      ? statutes.map((s) => el('details', { className: s.inForce ? 'statute' : 'statute not-in-force' }, [
          el('summary', {}, [
            `${s.lawName} ${s.article}`,
            el('span', { className: 'validity', textContent: s.inForce ? s.validity : `⚠ ${s.validity}` }),
            ...(s.level ? [el('span', { className: 'level', textContent: s.level })] : []),
            el('span', { className: 'hint', textContent: '点开看全文' }),
          ]),
          el('p', { textContent: s.text }),
        ]))
      : [el('p', { className: 'no-basis', textContent: '未查到权威依据' })]),
  );
  // 旧结论依据的是上一版法规，换了法规就撤下
  conclusionEl.replaceChildren(el('h2', { textContent: '结论' }), el('p', { className: 'empty', textContent: '正在写结论…' }));
}

/**
 * 政府网站搜索的结果：标题，下面写来源地址和摘要。
 * @param {EventOf<'gov'>} event
 */
function renderGov({ pages }) {
  govEl.replaceChildren(
    el('h2', { textContent: '政府网站' }),
    ...(pages.length
      ? pages.map((p) => el('article', { className: 'gov-page' }, [
          // 只写来源地址、不做成链接：直播中副屏上除律师的两个动作和法规原文的展开收起外没有可点的东西
          el('span', { className: 'title', textContent: p.title }),
          el('span', { className: 'source', textContent: p.url }),
          ...(p.snippet ? [el('p', { textContent: p.snippet })] : []),
        ]))
      : [el('p', { className: 'empty', textContent: '没搜到' })]),
  );
}

/** @type {Record<Citation['check'], string>} */
const CHECK_LABEL = { verified: '核对通过', 'not-in-force': '已失效', unverified: '未核实' };

/**
 * 生成中原样显示；生成完把每处引用按核对结果标出来，并在下面列出核对结果和原文。
 * @param {EventOf<'conclusion'>} event
 */
function renderConclusion(event) {
  const { text } = event;
  if (!event.done) {
    conclusionEl.replaceChildren(el('h2', { textContent: '结论' }), el('p', { className: 'conclusion-text writing', textContent: text }));
    return;
  }
  const { citations } = event;
  const body = el('p', { className: 'conclusion-text' });
  let at = 0;
  for (const c of citations) {
    body.append(text.slice(at, c.start), el('span', { className: `cite ${c.check}` }, [
      c.cited,
      // 已失效的写检索给的效力原文，已修订的不会被说成已失效
      ...(c.check === 'verified' ? [] : [el('span', { className: 'mark', textContent: 'statute' in c ? c.statute.validity : CHECK_LABEL[c.check] })]),
    ]));
    at = c.start + c.cited.length;
  }
  body.append(text.slice(at));
  const checks = citations.length
    ? el('ul', { className: 'citation-check' }, citations.map((c) => el('li', { className: c.check }, [
        el('span', { className: 'status', textContent: CHECK_LABEL[c.check] }),
        'statute' in c ? `${c.statute.lawName} ${c.statute.article}（${c.statute.validity}）` : `${c.cited}：本次检索结果里没有，不能照念`,
        ...('statute' in c ? [el('q', { textContent: c.statute.text })] : []),
      ])))
    : el('p', { className: 'empty', textContent: '结论里没有法条引用' });
  conclusionEl.replaceChildren(
    el('h2', { textContent: '结论' }),
    body,
    ...(event.interrupted ? [el('p', { className: 'interrupted', textContent: '没写完：大模型后端中途出错，原因见顶部检索指示' })] : []),
    el('h2', { textContent: '引用核对' }),
    checks,
  );
}

/**
 * 转写区现在的每一行（按片段编号放，见 transcript.js）。
 * @type {readonly import('../pipeline/types.ts').TranscriptSegment[]}
 */
let transcriptLines = [];

/** @param {EventOf<'transcript' | 'next-caller'>} event */
function renderTranscript(event) {
  const lines = transcriptAfter(transcriptLines, event);
  if (lines === transcriptLines) return;
  transcriptLines = lines;
  transcriptEl.replaceChildren(...lines.map(({ speaker, text, final }) =>
    el('p', { className: final ? `line ${speaker}` : `line ${speaker} temp` }, [el('b', { textContent: speaker }), text])));
  const pane = transcriptEl.parentElement;
  if (pane) pane.scrollTop = pane.scrollHeight;
}

/** @type {Record<EventOf<'status'>['stage'], HTMLElement>} */
const indicators = { capture: byId('status-capture'), recognition: byId('status-recognition'), search: byId('status-search') };

/**
 * 状态指示按级别（正常、提醒、出错）变样式、写原因；副屏上别的内容一概不动。
 * @param {EventOf<'status'>} event
 */
function renderStatus(event) {
  const indicator = indicators[event.stage];
  indicator.className = `indicator ${event.level}`;
  const state = indicator.querySelector('.state');
  if (state) state.textContent = event.level === 'ok' ? '正常' : event.reason;
}

/**
 * 切到下一位：副屏回到等连麦者说话的样子。状态指示不动。
 * @param {EventOf<'next-caller'>} event
 */
function renderNextCaller(event) {
  renderTranscript(event);
  regionEl.textContent = '全国';
  summaryEl.replaceChildren(el('p', { className: 'empty', textContent: '等待连麦者说话…' }));
  followUpsEl.replaceChildren();
  statutesEl.replaceChildren();
  govEl.replaceChildren();
  conclusionEl.replaceChildren();
}

/**
 * 律师的两个动作：点按钮或按快捷键，交给本机服务处理；按钮上短暂写明已经发出。
 * 快捷键在配置页（/settings）里改，本机服务用 keys 事件发过来，按钮上的键跟着变。
 */
const buttons = [...document.querySelectorAll('button[data-action]')].filter((b) => b instanceof HTMLButtonElement);

/** @param {HTMLButtonElement} button */
async function act(button) {
  button.blur();
  const name = button.querySelector('.name');
  if (!name) return;
  const original = name.textContent;
  try {
    const response = await fetch(`/actions/${button.dataset.action}`, { method: 'POST' });
    name.textContent = response.ok ? (button.dataset.sent ?? '') : '没发出去，再按一次';
  } catch {
    name.textContent = '没发出去，再按一次';
  }
  button.classList.add('sent');
  setTimeout(() => {
    name.textContent = original;
    button.classList.remove('sent');
  }, 1500);
}
for (const button of buttons) button.addEventListener('click', () => act(button));
document.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  const button = buttons.find((b) => b.dataset.key === normalizeKey(e.key));
  if (!button) return;
  // 绑成空格、方向键时不让页面跟着滚
  e.preventDefault();
  void act(button);
});

/** @param {KeyBindingsView} keys */
function applyKeys(keys) {
  for (const button of buttons) {
    const binding = button.dataset.binding === 'nextCaller' || button.dataset.binding === 'recheck' ? keys[button.dataset.binding] : undefined;
    const kbd = button.querySelector('kbd');
    if (!binding || !kbd) continue;
    button.dataset.key = binding.key;
    kbd.textContent = binding.label;
  }
}

const events = new EventSource('/events');
events.addEventListener('keys', (message) => {
  if (message instanceof MessageEvent) applyKeys(JSON.parse(message.data));
});
events.addEventListener('message', (message) => {
  /** @type {ScreenEvent} */
  const event = JSON.parse(message.data);
  if (event.type === 'summary') renderSummary(event);
  if (event.type === 'statutes') renderStatutes(event);
  if (event.type === 'gov') renderGov(event);
  if (event.type === 'conclusion') renderConclusion(event);
  if (event.type === 'transcript') renderTranscript(event);
  if (event.type === 'next-caller') renderNextCaller(event);
  if (event.type === 'status') renderStatus(event);
});
