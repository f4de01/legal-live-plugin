/**
 * 副屏预览：用替身后端和替身检索跑一遍核心管线，把副屏事件内嵌进一份静态网页。
 * 三段式输出、地域标签、政府网站搜索结果和三种引用核对结果（核对通过、已失效、未核实）都在里面，改副屏样式后打开或截图看效果。
 * 静态网页不连事件流，无头浏览器截图不会卡住。
 *
 *   npm run preview:screen -- <输出的 html 路径> [--scroll 像素] [--install 小时]
 *
 * --scroll 让主区域画完后往下滚这么多，看往下读时顶部的状态指示还在不在、挡没挡内容。
 * --install 是 iPad 上签名还剩几小时，看「安装」标签的提醒（剩 48 小时以内才报）；不给时不发，「安装」标签应当看不见。
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { GovPage } from '../src/gov/search.ts';
import { installIndicator } from '../src/ipad/install.ts';
import type { Statute } from '../src/law/search.ts';
import { createPipeline } from '../src/pipeline/pipeline.ts';
import type { ScreenEvent } from '../src/pipeline/types.ts';
import { DEFAULT_KEYS, describeKeyBindings } from '../src/screen/keys.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { scroll: { type: 'string', default: '0' }, install: { type: 'string' } },
});
const output = positionals[0];
const scroll = Number(values.scroll);
const installHours = values.install === undefined ? undefined : Number(values.install);
if (!output || !(scroll >= 0) || (installHours !== undefined && Number.isNaN(installHours))) {
  console.error('用法：npm run preview:screen -- <输出的 html 路径> [--scroll 像素] [--install 小时]');
  process.exit(1);
}

const statutes: Statute[] = [
  {
    lawName: '中华人民共和国劳动合同法',
    article: '第四十七条',
    text: '经济补偿按劳动者在本单位工作的年限，每满一年支付一个月工资的标准向劳动者支付。',
    validity: '现行有效',
    inForce: true,
    level: '法律',
  },
  {
    lawName: '中华人民共和国劳动合同法',
    article: '第八十七条',
    text: '用人单位违反本法规定解除或者终止劳动合同的，应当依照本法第四十七条规定的经济补偿标准的二倍向劳动者支付赔偿金。',
    validity: '现行有效',
    inForce: true,
    level: '法律',
  },
  {
    lawName: '国营企业辞退违纪职工暂行规定',
    article: '第二条',
    text: '企业对有下列行为之一，经过教育或行政处分仍然无效的职工，可以辞退。',
    validity: '已废止/失效',
    inForce: false,
    level: '行政法规',
  },
];

const govPages: GovPage[] = [
  {
    title: '苏州市劳动人事争议仲裁办事指南',
    url: 'https://hrss.suzhou.gov.cn/jsszhrss/bszn/ldzc.shtml',
    snippet: '申请人申请劳动人事争议仲裁，应当提交仲裁申请书、身份证明和证据材料，向用人单位所在地的仲裁委员会申请。',
  },
  {
    title: '违法解除劳动合同赔偿金怎么算？',
    url: 'https://www.mohrss.gov.cn/SYrlzyhshbzb/zxhd/zxhdzt/ldht/',
    snippet: '用人单位违法解除劳动合同的，应当按经济补偿标准的二倍向劳动者支付赔偿金。',
  },
];

const summary = JSON.stringify({
  gist: '连麦者被公司口头辞退，想知道能否要赔偿',
  facts: ['在装修公司干了三年', '月薪到手八千', '老板口头辞退，没给理由'],
  caseType: '劳动争议',
  region: { province: '江苏省', city: '苏州市' },
  followUps: [
    { question: '有没有签书面劳动合同？', priority: 1 },
    { question: '有没有辞退当天的录音或聊天记录？', priority: 2 },
  ],
});

const conclusion =
  '能要赔偿，大约四万八千元。你干了三年、月薪八千，老板口头辞退且没给理由，属于违法解除。' +
  '依照《中华人民共和国劳动合同法》第八十七条，按该法第四十七条标准的二倍支付；' +
  '《国营企业辞退违纪职工暂行规定》第二条已失效，不适用；《中华人民共和国劳动法》第二十八条另有规定。';

const events: ScreenEvent[] = [];
const pipeline = createPipeline({
  llm: {
    async *stream(request) {
      yield request.json ? summary : conclusion;
    },
  },
  law: { search: () => Promise.resolve(statutes) },
  gov: { search: () => Promise.resolve(govPages) },
  clock: { now: () => 0 },
  emit: (event) => events.push(event),
});
pipeline.ingest({ id: '律师-1', speaker: '律师', atMs: 0, text: '你好，请说。', final: true });
pipeline.ingest({ id: '连麦者-1', speaker: '连麦者', atMs: 3_000, text: '我在装修公司干了三年，月薪八千，老板口头让我明天别来了。', final: true });
// 律师正在说的一句：临时片段，还没定稿
pipeline.ingest({ id: '律师-2', speaker: '律师', atMs: 9_000, text: '有没有签书面的劳动', final: false });
await pipeline.idle();
// 三个指示各一种级别：替身都不出错，这几条手写，只为看样式
events.push({ type: 'status', at: 0, stage: 'capture', level: 'warning', reason: '连麦者一路：连续 60 秒没声音，没在连麦可不管' });
events.push({ type: 'status', at: 0, stage: 'recognition', level: 'ok' });
events.push({ type: 'status', at: 0, stage: 'search', level: 'error', reason: '政府网站搜索超时：15 秒没有返回' });
if (installHours !== undefined) {
  events.push({ type: 'status', at: 0, stage: 'install', ...installIndicator(installHours * 60 * 60 * 1000, 0) });
}

const screenFile = (name: string) => readFileSync(new URL(`../src/screen/${name}`, import.meta.url), 'utf8');
const page = screenFile('index.html');
const tag = '<script type="module" src="./screen.js"></script>';
if (!page.includes(tag)) throw new Error('副屏网页里找不到 screen.js 的 script 标签，预览脚本要跟着改');

// file:// 下的网页不能 import 别的模块：把 screen.js 和它 import 的本地模块拼成一段内嵌脚本
const imports = /^import \{[^}]*\} from '\.\/([^']+)';\n/gm;
const screenScript = screenFile('screen.js');
const inlined = [
  ...[...screenScript.matchAll(imports)].map((m) => screenFile(m[1] ?? '').replace(/^export /gm, '')),
  screenScript.replace(imports, ''),
].join('\n');

// 替身 EventSource：不连本机服务，先发默认的快捷键绑定，再按顺序发上面录下的副屏事件
const standIn = `window.EventSource = class extends EventTarget {
  constructor() {
    super();
    setTimeout(() => {
      this.dispatchEvent(new MessageEvent('keys', { data: ${JSON.stringify(JSON.stringify(describeKeyBindings(DEFAULT_KEYS)))} }));
      for (const event of ${JSON.stringify(events)}) this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
      document.querySelector('main').scrollTop = ${scroll};
    });
  }
};`;
writeFileSync(output, page.replace(tag, `<script>\n${standIn}\n</script>\n<script type="module">\n${inlined}\n</script>`));
console.log(`副屏预览：${resolve(output)}`);
