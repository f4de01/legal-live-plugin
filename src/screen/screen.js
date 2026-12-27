// @ts-check
// 副屏只画事件，不含业务逻辑。事件的类型就是核心管线发的 ScreenEvent，管线改了事件的样子，这里的类型检查会跟着报
import { EMPTY_ANALYSIS, analysisAfter, conclusionParts } from './analysis.js';
import { normalizeKey } from './key-rules.js';
import { transcriptAfter } from './transcript.js';
import { connect, sendAction } from './transport.js';

/** @typedef {import('../pipeline/types.ts').ScreenEvent} ScreenEvent */
/** @typedef {import('../pipeline/types.ts').Citation} Citation */
/** @typedef {import('../law/search.ts').Statute} Statute */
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
const caseTypeEl = byId('case-type');
const regionEl = byId('region');
const conclusionEl = byId('conclusion-body');
const versionEl = byId('version');
const followUpsEl = byId('follow-ups-body');
const factsEl = byId('facts');
const statutesEl = byId('statutes');
const govEl = byId('gov');
const transcriptEl = byId('transcript');
const helloEl = byId('hello');
const liveLinesEl = byId('live-lines');
const captionEl = byId('caption');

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

/** @param {string} text */
const empty = (text) => el('p', { className: 'empty', textContent: text });

/** @param {EventOf<'summary'>} event */
function renderSummary({ summary, regionLabel, followUps }) {
  caseTypeEl.textContent = summary.caseType || '案由未定';
  regionEl.textContent = regionLabel;
  summaryEl.replaceChildren(el('h1', { className: 'gist', textContent: summary.gist }));
  factsEl.replaceChildren(
    summary.facts.length
      ? el('ul', { className: 'facts' }, summary.facts.map((f) => el('li', { textContent: f })))
      : empty('还没有说出具体事实'),
  );
  // 追问单独一块；律师问过的撤下时也只换这一块
  followUpsEl.replaceChildren(
    followUps.length
      ? el('ol', {}, followUps.map((question, i) => {
          const item = el('li', {}, [question]);
          item.dataset.n = String(i + 1);
          return item;
        }))
      : empty('暂时没有要追问的'),
  );
}

/** @type {Record<Citation['check'], string>} */
const CHECK_LABEL = { verified: '核对通过', 'not-in-force': '已失效', unverified: '未核实' };

/** 结论和依据两块现在的内容，怎么换版见 analysis.js。 */
let analysis = EMPTY_ANALYSIS;
let searchFailing = false;

/** @param {ScreenEvent} event */
function renderAnalysis(event) {
  const before = analysis;
  analysis = analysisAfter(before, event);
  if (analysis === before) return;
  document.body.dataset.phase = analysis.phase;
  if (analysis.shown !== before.shown || analysis.phase !== before.phase) {
    renderConclusion(before.shown.done && analysis.shown.done);
    renderStatutes();
  }
  renderVersion();
}

/** 屏上是上一版时标明；检索指示正报错时新的一版可能来不了，换个说法，不让律师一直等。 */
function renderVersion() {
  const updating = analysis.next !== null;
  versionEl.hidden = !updating;
  versionEl.className = searchFailing ? 'version' : 'version updating';
  versionEl.textContent = searchFailing ? '这是上一版，检索有问题，见顶部' : '这是上一版，正在更新';
}

/** 结果超过这么多字就小一号。 */
const LONG_LEAD = 80;

/**
 * 生成中原样显示；生成完把每处引用按核对结果标出来。核对过的原文在「依据」里排最前，这里不再列一遍。
 * @param {boolean} fresh 整版换上来的，淡入一下，让律师的余光知道换了
 */
function renderConclusion(fresh) {
  const { shown } = analysis;
  if (!shown.text) {
    conclusionEl.replaceChildren(empty(shown.statutes ? '正在写结论…' : '正在查法规…'));
    return;
  }
  const body = el('div', { className: `conclusion-text${shown.done ? '' : ' writing'}${fresh ? ' fresh' : ''}` },
    conclusionParts(shown.text, shown.done).map(({ kind, start, end }) => el('p', { className: kind === 'lead' && end - start > LONG_LEAD ? 'lead long' : kind }, citedText(shown.text, start, end, shown.citations))));
  conclusionEl.replaceChildren(
    body,
    ...(shown.interrupted ? [el('p', { className: 'interrupted', textContent: '没写完：大模型后端中途出错，原因见顶部检索指示' })] : []),
  );
  if (fresh) conclusionEl.scrollTop = 0;
}

/**
 * 结论里 start 到 end 这一段，引用处带标注。
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {readonly Citation[]} citations
 */
function citedText(text, start, end, citations) {
  /** @type {(Node | string)[]} */
  const nodes = [];
  let at = start;
  for (const c of citations) {
    if (c.start < at || c.start >= end) continue;
    nodes.push(text.slice(at, c.start), el('span', { className: `cite ${c.check}` }, [
      c.cited,
      // 已失效的写检索给的效力原文，已修订的不会被说成已失效
      ...(c.check === 'verified' ? [] : [el('span', { className: 'mark', textContent: 'statute' in c ? c.statute.validity : CHECK_LABEL[c.check] })]),
    ]));
    at = c.start + c.cited.length;
  }
  nodes.push(text.slice(at, end));
  return nodes;
}

/** @param {Statute} statute */
const statuteKey = ({ lawName, article, text }) => JSON.stringify([lawName, article, text]);

/**
 * 依据：结论里核实不了的引用排最前，然后是结论引用的法规（露三行原文），再是查到的其他法规（只露名称、条号、时效、效力级别）。
 * 每条默认收起，点这一条展开全文、再点收起，由浏览器的 details 管，各条互不影响。换版时律师正展开看的那条要是还在，仍旧展开。
 */
function renderStatutes() {
  const { statutes, citations } = analysis.shown;
  if (!statutes) {
    statutesEl.replaceChildren(empty('正在查法规…'));
    return;
  }
  const open = new Set([...statutesEl.querySelectorAll('details')].filter((d) => d.open).map((d) => d.dataset.key));
  const cited = new Set(citations.flatMap((c) => ('statute' in c ? [statuteKey(c.statute)] : [])));
  const unverified = [...new Set(citations.flatMap((c) => (c.check === 'unverified' ? [c.cited] : [])))];
  /** @param {Statute} s */
  const row = (s) => {
    const key = statuteKey(s);
    const isCited = cited.has(key);
    // 标题里省去「中华人民共和国」，一行里放得下条号；全称在展开后写出
    const shortName = s.lawName.replace(/^中华人民共和国/, '');
    const node = el('details', { className: `statute${s.inForce ? '' : ' not-in-force'}${isCited ? ' cited' : ''}`, open: open.has(key) }, [
      el('summary', {}, [
        el('span', { className: 'name', textContent: `${shortName} ${s.article}`.trim() }),
        el('span', { className: 'validity', textContent: s.inForce ? `${isCited ? '✓ ' : ''}${s.validity}` : s.validity }),
        ...(s.level ? [el('span', { className: 'level', textContent: s.level })] : []),
        ...(isCited ? [el('span', { className: 'preview', textContent: s.text.trim() })] : []),
      ]),
      ...(shortName === s.lawName ? [] : [el('p', { className: 'full-name', textContent: s.lawName })]),
      el('p', { textContent: s.text }),
    ]);
    node.dataset.key = key;
    return node;
  };
  const used = statutes.filter((s) => cited.has(statuteKey(s)));
  const others = statutes.filter((s) => !cited.has(statuteKey(s)));
  /** @param {string} text */
  const group = (text) => el('h3', { className: 'group', textContent: text });
  statutesEl.replaceChildren(
    ...(unverified.length
      ? [el('ul', { className: 'unverified-list' }, unverified.map((name) => el('li', {}, [el('b', { textContent: `未核实：${name}` }), '本次检索结果里没有，不能照念'])))]
      : []),
    ...(used.length ? [group('结论引用的'), ...used.map(row)] : []),
    ...(others.length ? [group(used.length ? `另外查到 ${others.length} 条` : `查到 ${others.length} 条`), ...others.map(row)] : []),
    ...(statutes.length ? [] : [el('p', { className: 'no-basis', textContent: '未查到权威依据' })]),
  );
}

/**
 * 政府网站搜索的结果：标题、摘要，下面写来源地址。
 * @param {EventOf<'gov'>} event
 */
function renderGov({ pages }) {
  govEl.replaceChildren(
    el('h3', { className: 'group', textContent: '政府网站' }),
    ...(pages.length
      ? pages.map((p) => el('article', { className: 'gov-page' }, [
          // 只写来源地址、不做成链接：直播中点一下就离开副屏了
          el('span', { className: 'title', textContent: p.title }),
          ...(p.snippet ? [el('p', { textContent: p.snippet })] : []),
          el('span', { className: 'source', textContent: p.url }),
        ]))
      : [empty('没搜到')]),
  );
}

/**
 * 转写现在的每一行（按片段编号放，见 transcript.js）。
 * @type {readonly import('../pipeline/types.ts').TranscriptSegment[]}
 */
let transcriptLines = [];

/** 离底部这么近（像素）就算在看最新的，新的一行来了跟着滚；律师往上翻着看时不拽回来。 */
const NEAR_BOTTOM = 60;

/** 对话画在三处：「对话」一栏的全文、还没有问题总结时中间的大字、底下一条里正在说的那句。 @param {ScreenEvent} event */
function renderTranscript(event) {
  const lines = transcriptAfter(transcriptLines, event);
  if (lines === transcriptLines) return;
  transcriptLines = lines;
  const rows = () => lines.map(({ speaker, text, final }) =>
    el('p', { className: final ? `line ${speaker}` : `line ${speaker} temp` }, [el('b', { textContent: speaker }), text]));
  for (const pane of [transcriptEl, liveLinesEl]) {
    const following = pane.scrollHeight - pane.scrollTop - pane.clientHeight < NEAR_BOTTOM;
    pane.replaceChildren(...rows());
    if (following) pane.scrollTop = pane.scrollHeight;
  }
  helloEl.hidden = lines.length > 0;
  liveLinesEl.hidden = lines.length === 0;
  liveLinesEl.scrollTop = liveLinesEl.scrollHeight;
  const latest = event.type === 'transcript' ? event.segment : undefined;
  captionEl.className = latest ? `${latest.speaker}${latest.final ? '' : ' temp'}` : '';
  const [who, words] = [captionEl.querySelector('b'), captionEl.querySelector('.words span')];
  if (who) who.textContent = latest?.speaker ?? '';
  if (words) words.textContent = latest?.text ?? '';
}

/** @type {Record<EventOf<'status'>['stage'], HTMLElement>} */
const indicators = {
  capture: byId('status-capture'),
  recognition: byId('status-recognition'),
  search: byId('status-search'),
  install: byId('status-install'),
};

/**
 * 状态指示按级别（正常、提醒、出错）变样式、写原因；副屏上别的内容一概不动。
 * 「安装」标签只在报提醒时出现，正常时收起。
 * @param {EventOf<'status'>} event
 */
function renderStatus(event) {
  const indicator = indicators[event.stage];
  indicator.className = `indicator ${event.level}`;
  if (event.stage === 'install') indicator.hidden = event.level === 'ok';
  const state = indicator.querySelector('.state');
  if (state) state.textContent = event.level === 'ok' ? '正常' : event.reason;
  if (event.stage === 'search') {
    searchFailing = event.level === 'error';
    renderVersion();
  }
}

/** 切到下一位：副屏回到等连麦者说话的样子。状态指示不动。 */
function renderNextCaller() {
  caseTypeEl.textContent = '';
  regionEl.textContent = '全国';
  summaryEl.replaceChildren();
  followUpsEl.replaceChildren();
  factsEl.replaceChildren();
  govEl.replaceChildren();
  showTab('tab-basis');
}

/** 「依据」「事实」「对话」三选一：只在副屏本地换着看，不发给核心，不算律师的动作。 */
const tabs = [...document.querySelectorAll('[role="tab"]')];

/** @param {string} id */
function showTab(id) {
  for (const tab of tabs) {
    const selected = tab.id === id;
    tab.setAttribute('aria-selected', String(selected));
    const pane = byId(tab.getAttribute('aria-controls') ?? '');
    pane.hidden = !selected;
    if (selected && pane === transcriptEl) pane.scrollTop = pane.scrollHeight;
  }
}
for (const tab of tabs) tab.addEventListener('click', () => showTab(tab.id));

/**
 * 律师的两个动作：点按钮或按快捷键，经通道（transport.js）交给核心管线；按钮上短暂写明已经发出。
 * 快捷键在配置页（/settings）里改，本机服务用 keys 事件发过来，按钮上的键跟着变。
 */
const buttons = [...document.querySelectorAll('button[data-action]')].filter((b) => b instanceof HTMLButtonElement);
/** 每个按钮平时写的字：连着点两下时，第二下看到的已经是「已切到下一位」，不能当成平时的字记住。 */
const labels = new Map(buttons.map((b) => [b, b.querySelector('.name')?.textContent ?? '']));

/** @param {HTMLButtonElement} button */
async function act(button) {
  button.blur();
  const name = button.querySelector('.name');
  if (!name) return;
  try {
    const sent = await sendAction(button.dataset.action ?? '');
    name.textContent = sent ? (button.dataset.sent ?? '') : '没发出去，再按一次';
  } catch {
    name.textContent = '没发出去，再按一次';
  }
  setTimeout(() => (name.textContent = labels.get(button) ?? ''), 1500);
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

/** @param {ScreenEvent} event */
function render(event) {
  if (event.type === 'summary') renderSummary(event);
  if (event.type === 'gov') renderGov(event);
  if (event.type === 'status') renderStatus(event);
  if (event.type === 'next-caller') renderNextCaller();
  renderAnalysis(event);
  renderTranscript(event);
}

connect({ onEvent: render, onKeys: applyKeys });
