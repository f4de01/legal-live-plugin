/**
 * 副屏演示：照「劳动-口头辞退」剧本的真实节奏，把一次连麦从接通到讲完演一遍，看副屏每个时候长什么样。
 * 不联网、不花钱。分析的内容是照剧本手写的样例，节奏（几秒出总结、法规、结论）取自 evals/ 里真实评测的中位数。
 *
 *   npm run demo:screen            写进 dist/demo-screen/
 *
 * 产出 index.html（装在 iPad 外框里，能跳到关键时刻、换外观和方向）和它嵌着的 light.html、dark.html（副屏本身，外观各固定一种）。
 * 后两个网页收 postMessage：{ seek: 毫秒 } 跳到那一刻，
 * { speed: 倍速 } 改快慢（0 是暂停）；放到哪儿了用 postMessage({ at }) 告诉外面。单独打开时从头放。
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Statute } from '../src/law/search.ts';
import { checkCitations } from '../src/pipeline/conclude.ts';
import type { ScreenEvent } from '../src/pipeline/types.ts';
import { parseScript } from '../src/script/parse.ts';
import { inlineScreen } from './inline-screen.ts';

const LABOR = '中华人民共和国劳动合同法';
const law = (lawName: string, article: string, text: string): Statute => ({ lawName, article, text, validity: '现行有效', inForce: true, level: '法律' });
const A47 = law(LABOR, '第四十七条', '经济补偿按劳动者在本单位工作的年限，每满一年支付一个月工资的标准向劳动者支付。六个月以上不满一年的，按一年计算；不满六个月的，向劳动者支付半个月工资的经济补偿。\n劳动者月工资高于用人单位所在直辖市、设区的市级人民政府公布的本地区上年度职工月平均工资三倍的，向其支付经济补偿的标准按职工月平均工资三倍的数额支付，向其支付经济补偿的年限最高不超过十二年。\n本条所称月工资是指劳动者在劳动合同解除或者终止前十二个月的平均工资。');
const A48 = law(LABOR, '第四十八条', '用人单位违反本法规定解除或者终止劳动合同，劳动者要求继续履行劳动合同的，用人单位应当继续履行；劳动者不要求继续履行劳动合同或者劳动合同已经不能继续履行的，用人单位应当依照本法第八十七条规定支付赔偿金。');
const A82 = law(LABOR, '第八十二条', '用人单位自用工之日起超过一个月不满一年未与劳动者订立书面劳动合同的，应当向劳动者每月支付二倍的工资。\n用人单位违反本法规定不与劳动者订立无固定期限劳动合同的，自应当订立无固定期限劳动合同之日起向劳动者每月支付二倍的工资。');
const A87 = law(LABOR, '第八十七条', '用人单位违反本法规定解除或者终止劳动合同的，应当依照本法第四十七条规定的经济补偿标准的二倍向劳动者支付赔偿金。');
const M27 = law('中华人民共和国劳动争议调解仲裁法', '第二十七条', '劳动争议申请仲裁的时效期间为一年。仲裁时效期间从当事人知道或者应当知道其权利被侵害之日起计算。\n前款规定的仲裁时效，因当事人一方向对方当事人主张权利，或者向有关部门请求权利救济，或者对方当事人同意履行义务而中断。从中断时起，仲裁时效期间重新计算。\n因不可抗力或者有其他正当理由，当事人不能在本条第一款规定的仲裁时效期间申请仲裁的，仲裁时效中止。从中止时效的原因消除之日起，仲裁时效期间继续计算。\n劳动关系存续期间因拖欠劳动报酬发生争议的，劳动者申请仲裁不受本条第一款规定的仲裁时效期间的限制；但是，劳动关系终止的，应当自劳动关系终止之日起一年内提出。');
const OLD: Statute = { lawName: '国营企业辞退违纪职工暂行规定', article: '第二条', text: '企业对有下列行为之一，经过教育或行政处分仍然无效的职工，可以辞退。', validity: '已废止/失效', inForce: false, level: '行政法规' };

interface Round {
  /** 连麦者说完、触发这一轮的时刻（秒）。 */
  at: number;
  gist: string;
  facts: string[];
  followUps: string[];
  statutes: Statute[];
  conclusion: string;
}

const FACTS = ['在装修公司干了差不多三年', '昨天老板当面口头说明天不用来了', '没有任何书面通知'];
const WAGE = ['岗位是工地项目监工', '到手八千左右，银行卡转账；旺季九千多，淡季七千出头'];
const PAPER = ['没签书面劳动合同，只填过一张入职登记表', '没交社保'];
const PROOF = ['有工作群，三年聊天记录都在', '有几个月工资是老板娘个人卡转的', '这个月干了半个月，工资没结'];

const ROUNDS: Round[] = [
  {
    at: 27,
    gist: '在装修公司干了三年，老板突然口头说明天不用来了，想知道怎么办',
    facts: FACTS,
    followUps: ['您在哪个城市？', '有没有书面的辞退通知，或者微信、录音？', '进公司时签过书面劳动合同吗？'],
    statutes: [A87, A48, A47, OLD],
    conclusion: `结论：先别主动辞职。老板口头让你走又说不出理由，很可能是违法解除，可以要赔偿金。\n分析：依照《${LABOR}》第八十七条，违法解除的赔偿金是经济补偿的两倍。能要多少，取决于你的月工资和工作年限，这两样还要问清楚。`,
  },
  {
    at: 84,
    gist: '干了三年、月薪八千，被老板以单子少为由口头辞退，想知道能不能要赔偿',
    facts: [...FACTS, '理由是最近单子少，养不起这么多人', ...WAGE],
    followUps: ['进公司时签过书面劳动合同吗？', '您在哪个城市？', '社保交了没有？'],
    statutes: [A87, A47, A48, OLD],
    conclusion: `结论：能要赔偿，按三年、月薪八千算，大约四万八千元。\n分析：「单子少、养不起人」不是可以当天让人走的理由，口头辞退也没有履行任何程序，很可能构成违法解除。依照《${LABOR}》第八十七条，赔偿金按经济补偿标准的二倍算；第四十七条规定每满一年补一个月工资，三年就是三个月，两倍是六个月。月工资要按离职前十二个月的平均数算，旺季淡季都算进去。`,
  },
  {
    at: 115,
    gist: '三年没签书面合同，被口头辞退，想知道除了赔偿金还能要什么',
    facts: [...FACTS, ...WAGE, ...PAPER.slice(0, 1)],
    followUps: ['有什么能证明在这家公司干了三年？', '社保交了没有？', '您在哪个城市？'],
    statutes: [A82, A87, A47, M27, OLD],
    conclusion: `结论：违法解除的赔偿金约四万八千元；没签书面合同，还可以主张二倍工资，但最多十一个月，而且有时效问题。\n分析：入职登记表一般不算劳动合同。依照《${LABOR}》第八十二条，超过一个月没签书面合同，每月要付二倍工资；你已经干了三年，这一项很可能过了仲裁时效，不要承诺一定拿得到。公司说你是自己走的，要由公司拿出证据，见《最高人民法院关于审理劳动争议案件适用法律问题的解释（一）》第四十四条。`,
  },
  {
    at: 190,
    gist: '被口头辞退，没签合同、没交社保、半个月工资没结，问能要多少赔偿',
    facts: [...FACTS, ...WAGE, ...PAPER, ...PROOF],
    followUps: ['老板有没有在微信里提过辞退这件事？', '您在哪个城市？'],
    statutes: [A87, A47, A82, A48, M27, OLD],
    conclusion: `结论：能要，赔偿金大约四万八千元，再加没结的半个月工资；二倍工资可以一起提，但不一定都支持。\n分析：老板一句「公司不需要这么多人」，很可能是违法解除。依照《${LABOR}》第四十七条和第八十七条，每满一年补一个月工资、违法解除翻倍，三年就是六个月；按前十二个月平均工资八千左右算，约四万八千元。没签书面合同的二倍工资依据是该法第八十二条，最多十一个月，受时效限制。工作群记录、转账记录都能证明劳动关系，老板娘个人卡转的也算，备注和时间要留好。`,
  },
  {
    at: 239,
    gist: '担心老板反咬是自己不干的，问该怎么留证据、去哪里告',
    facts: [...FACTS, ...WAGE, ...PAPER, ...PROOF],
    followUps: ['现在还在工作群里吗？', '您在哪个城市？'],
    statutes: [M27, A87, A47, A48],
    conclusion: `结论：先在微信上问老板一句「是不是把我辞退了」，留下他的回话；然后去劳动仲裁委申请仲裁，不收费，一年内要提。\n分析：现在不要写辞职信，也不要说「我不干了」。依照《中华人民共和国劳动争议调解仲裁法》第二十七条，仲裁时效是一年，从知道权利被侵害那天算起。去公司所在地或者你干活那个地方的仲裁委都行。证据带上工作群记录、工资转账、入职登记表照片和辞退的聊天记录；赔偿金依照《${LABOR}》第八十七条主张，半个月工资一起要。`,
  },
];

/** 真实评测里的中位数（毫秒）：触发后多久出总结、法规，结论多久写完。 */
const SUMMARY_MS = 2_600;
const STATUTES_MS = 4_600;
const CONCLUSION_START_MS = 5_200;
const CONCLUSION_MS = 2_200;

function timeline(): ScreenEvent[] {
  const events: ScreenEvent[] = [
    { type: 'status', at: 0, stage: 'capture', level: 'ok' },
    { type: 'status', at: 0, stage: 'recognition', level: 'ok' },
  ];
  // 每句话按说话的速度先出临时片段，说完定稿
  const script = readFileSync(new URL('../scenarios/劳动-口头辞退.txt', import.meta.url), 'utf8');
  for (const segment of parseScript(script)) {
    const start = segment.atMs + 2_000;
    const step = 5;
    let at = start;
    for (let n = step; n < segment.text.length; n += step) {
      events.push({ type: 'transcript', at, segment: { ...segment, text: segment.text.slice(0, n), final: false } });
      at += 600;
    }
    events.push({ type: 'transcript', at, segment });
  }
  const summaryOf = (round: Round, at: number, followUps: string[]): ScreenEvent => ({
    type: 'summary',
    at,
    summary: { gist: round.gist, facts: round.facts, caseType: '劳动争议', region: null },
    regionLabel: '全国',
    followUps,
  });
  events.push({
    type: 'summary',
    at: 19_000,
    summary: { gist: '连麦者在调试连麦声音', facts: [], caseType: '', region: null },
    regionLabel: '全国',
    followUps: [],
    noLegalQuestion: true,
  });
  for (const round of ROUNDS) {
    const t = round.at * 1000;
    events.push(summaryOf(round, t + SUMMARY_MS, round.followUps), { type: 'statutes', at: t + STATUTES_MS, statutes: round.statutes });
    const text = round.conclusion;
    for (let n = 6; n < text.length; n += 6) {
      events.push({ type: 'conclusion', at: t + CONCLUSION_START_MS + (CONCLUSION_MS * n) / text.length, text: text.slice(0, n), done: false });
    }
    events.push({ type: 'conclusion', at: t + CONCLUSION_START_MS + CONCLUSION_MS, text, done: true, citations: checkCitations(text, round.statutes) });
  }
  // 律师问了书面合同和社保：追问就地撤下
  const [, wage] = ROUNDS;
  if (wage) events.push(summaryOf(wage, 102_000, wage.followUps.slice(1)));
  events.push(
    {
      type: 'gov',
      at: 90_000,
      pages: [{
        title: '劳动争议仲裁办事指南（演示样例）',
        url: 'https://www.mohrss.gov.cn/',
        snippet: '申请劳动仲裁，应当提交仲裁申请书、身份证明和证据材料，向劳动合同履行地或者用人单位所在地的仲裁委员会申请。',
      }],
    },
    { type: 'status', at: 208_000, stage: 'search', level: 'error', reason: '政府网站搜索超时：15 秒没有返回' },
    { type: 'status', at: 228_000, stage: 'search', level: 'ok' },
    { type: 'next-caller', at: 292_000 },
  );
  return events.toSorted((a, b) => a.at - b.at);
}

/** 替身通道：不连本机服务，按时间放事件，听外面的指挥。 */
function player(events: ScreenEvent[]): string {
  return `const EVENTS = ${JSON.stringify(events).replaceAll('<', '\\u003c')};
const END = ${Math.max(...events.map((e) => e.at)) + 4_000};
let emit = () => {}, at = 0, next = 0, speed = 1, last = performance.now();
function seek(to) {
  emit({ type: 'next-caller', at: 0 });
  next = 0; at = to;
  flush();
}
function flush() { while (next < EVENTS.length && EVENTS[next].at <= at) emit(EVENTS[next++]); }
window.EventSource = class extends EventTarget {
  constructor() {
    super();
    emit = (event) => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }
};
window.fetch = async (url) => {
  if (String(url).endsWith('next-caller')) setTimeout(() => { emit({ type: 'next-caller', at }); next = EVENTS.findLastIndex((e) => e.at <= at) + 1; });
  if (String(url).endsWith('recheck')) {
    const done = EVENTS.slice(0, next).findLast((e) => e.type === 'conclusion' && e.done), found = EVENTS.slice(0, next).findLast((e) => e.type === 'statutes');
    if (done && found) { emit({ ...found, at }); setTimeout(() => emit({ ...done, at }), 2500); }
  }
  return new Response(null, { status: 204 });
};
addEventListener('message', ({ data }) => {
  if (typeof data?.speed === 'number') speed = data.speed;
  if (typeof data?.seek === 'number') seek(data.seek);
});
setInterval(() => {
  const now = performance.now();
  at += (now - last) * speed; last = now;
  if (at > END) seek(0); else flush();
  if (parent !== window) parent.postMessage({ at, end: END }, '*');
}, 100);`;
}

const outDir = fileURLToPath(new URL('../dist/demo-screen/', import.meta.url));
mkdirSync(outDir, { recursive: true });
const page = inlineScreen(player(timeline()));
const DARK = /\(prefers-color-scheme: dark\)/g;
for (const [name, media] of [['light', 'not all'], ['dark', 'all']] as const) {
  writeFileSync(join(outDir, `${name}.html`), page.replace(DARK, media).replace('color-scheme: light dark', `color-scheme: ${name}`).replace('content="light dark"', `content="${name}"`));
}
copyFileSync(new URL('./demo-screen.html', import.meta.url), join(outDir, 'index.html'));
console.log(`副屏演示：打开 ${join(outDir, 'index.html')}`);
