/**
 * 记录存储：把每一次连麦的文字记录写进本机，供律师复盘、工程师排查。只写文字，不保存音频，不上传。
 *
 * 按一场直播一个文件夹、每一次连麦一份 Markdown 组织：
 *
 *   <记录目录>/2026-11-29 20时15分/第1位 20时18分 连麦者被公司口头辞退.md
 *
 * 文件名里的问题总结取这一位最后一版有法律问题的一句话概括，方便找到某一位连麦者的那一段。
 */
import type { Host } from '../host.ts';
import type { Statute } from '../law/search.ts';
import type { CallRecord, CaseSummary, RecordEntry } from '../pipeline/types.ts';

export interface RecordStore {
  /** 写下一次连麦的记录，返回宿主说的写到了哪。 */
  save(record: CallRecord): Promise<string>;
}

/**
 * 文件夹名和文件名在这里定，经宿主写出（记录目录在哪由宿主管）。
 * liveStartedAt 是这一场直播开始的时刻（毫秒），定下文件夹名。
 */
export function createRecordStore(writeRecord: Host['writeRecord'], liveStartedAt: number): RecordStore {
  const folder = `${day(liveStartedAt)} ${clockTime(liveStartedAt)}`;
  let count = 0;
  return {
    save(record) {
      count += 1;
      const gist = lastGist(record);
      const name = [`第${count}位`, clockTime(record.startedAt), ...(gist ? [fileSafe(gist)] : [])].join(' ');
      return writeRecord(folder, `${name}.md`, renderRecord(record, count));
    },
  };
}

/** 有法律问题的最后一版；一版都没有时取最后一版没有法律问题的。 */
function lastGist(record: CallRecord): string {
  const summaries = record.entries.filter((e) => e.type === 'summary');
  return (summaries.findLast((e) => !e.noLegalQuestion) ?? summaries.at(-1))?.summary.gist ?? '';
}

/** 去掉文件名里不能用的字符，截到 20 个字。 */
function fileSafe(text: string): string {
  return [...text.replace(/[\\/:*?"<>|\r\n\t]/g, '').trim()].slice(0, 20).join('');
}

const pad = (n: number) => String(n).padStart(2, '0');

function day(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function clockTime(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}时${pad(d.getMinutes())}分`;
}

function timeOfDay(at: number): string {
  const d = new Date(at);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const CHECK_LABEL = { verified: '核对通过', 'not-in-force': '已失效', unverified: '未核实' } as const;

/** 一次连麦写成 Markdown：先写起止时间，再按先后列出副屏上出现过的内容和律师的动作。 */
export function renderRecord(record: CallRecord, index: number): string {
  const lines = [
    `# 第${index}位连麦者`,
    '',
    `${day(record.startedAt)} ${timeOfDay(record.startedAt)} 到 ${timeOfDay(record.endedAt)}`,
    '',
  ];
  /** 写过全文的法规，值是第一次写出的时刻。每轮检索常常返回同样的几条，正文只写一次。 */
  const written = new Map<string, string>();
  for (const entry of record.entries) lines.push(...renderEntry(entry, written), '');
  return `${lines.join('\n').trimEnd()}\n`;
}

/** 多行的原文缩进成引用块，不让条文里的换行打乱列表。 */
const quote = (text: string) => text.split(/\r?\n/).map((line) => `> ${line}`);

/**
 * 一条法规的正文：这份记录里头一次出现时写全文，之后名称、条号、时效、正文都一样的只写见哪个时刻。
 * 哪一项不同都照写全文，免得把两个版本混成一个。
 */
function statuteBody(s: Statute, at: string, written: Map<string, string>): string[] {
  const key = JSON.stringify([s.lawName, s.article, s.validity, s.text]);
  const first = written.get(key);
  if (first !== undefined) return [`  （正文同 ${first} 那次）`];
  written.set(key, at);
  return quote(s.text).map((line) => `  ${line}`);
}

function renderEntry(entry: RecordEntry, written: Map<string, string>): string[] {
  const at = `\`${timeOfDay(entry.at)}\``;
  /** 问题总结那一行：note 写在括号最前面，后接案由和地域。 */
  const summaryLine = ({ summary, regionLabel }: { summary: CaseSummary; regionLabel: string }, note: string) =>
    `${at} **问题总结**（${note}${summary.caseType || '案由未定'}，地域：${regionLabel}）：${summary.gist}`;
  switch (entry.type) {
    case 'transcript':
      return [`${at} **${entry.segment.speaker}**：${entry.segment.text}`];
    case 'no-legal-question':
      return [summaryLine(entry, '没有法律问题，副屏不变、不检索；')];
    case 'summary':
      return [
        summaryLine(entry, entry.noLegalQuestion ? '还没有法律问题，不检索；' : ''),
        '',
        ...(entry.summary.facts.length ? ['已知事实：', ...entry.summary.facts.map((f) => `- ${f}`)] : ['已知事实：暂无']),
        '',
        ...(entry.followUps.length ? ['追问：', ...entry.followUps.map((q, i) => `${i + 1}. ${q}`)] : ['追问：暂无']),
      ];
    case 'statutes':
      return [
        `${at} **法规原文**${entry.statutes.length ? '' : '：未查到权威依据'}`,
        ...entry.statutes.flatMap((s) => [
          '',
          `- ${s.lawName} ${s.article}（${s.validity}${s.level ? `，${s.level}` : ''}）`,
          '',
          ...statuteBody(s, at, written),
        ]),
      ];
    case 'gov':
      return [
        `${at} **政府网站**${entry.pages.length ? '' : '：没搜到'}`,
        ...entry.pages.flatMap((p) => ['', `- ${p.title} ${p.url}`, ...(p.snippet ? ['', `  ${p.snippet}`] : [])]),
      ];
    case 'conclusion':
      return [
        `${at} **结论**${entry.interrupted ? '（没写完：大模型后端中途出错）' : ''}`,
        '',
        ...quote(entry.text),
        '',
        entry.citations.length ? '引用核对：' : '引用核对：结论里没有法条引用',
        ...entry.citations.map((c) => `- ${c.cited}：${CHECK_LABEL[c.check]}`),
      ];
    case 'recheck':
      return [`${at} **律师要求重新查**`];
  }
}
