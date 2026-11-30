/**
 * 实时采集自测（只在 Windows 上）：不用直播伴侣、不联网、不花钱，跑一遍真的 npm run live，看连麦者一路从采集到出字。
 *
 *   npm run live:selftest
 *
 * 做法：把 Windows PowerShell 复制成一个独有名字的「开播软件」，配置里 capture.processName 指向它；
 * 大模型、法律检索、政府网站搜索指向本机没人听的端口（检索指示会报错，不花钱）；语音识别用仓库 models/ 里的模型。
 * 等 live 报出「找不到开播软件」（说明采集已经起来）再让假开播软件用 Windows 自带的中文语音念两句连麦者的话，念完退出。
 * 通过的条件：采集指示依次是「找不到」→「正常」→「开播软件退出了」，并且出现一句连麦者的定稿转写；
 * 最后往标准输入写 q，live 正常退出，--out 文件里有那句连麦者的定稿。
 *
 * 会从扬声器或耳机放出约 15 秒的合成语音；律师一路照常采默认麦克风。
 * 踩过的坑（#26）：live 在没人打开副屏时要先等 10 秒才起采集，机器忙时加载模型还要几十秒，
 * 所以按输出里的那一行起假开播软件，不按固定的秒数。
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.log('实时采集自测只在 Windows 上跑（采集小工具是 Windows 版）。');
  process.exit(0);
}

const root = fileURLToPath(new URL('../', import.meta.url));
const models = {
  streamingModel: join(root, 'models/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30'),
  offlineModel: join(root, 'models/sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8-2026-06-03'),
};
if (!existsSync(models.streamingModel) || !existsSync(models.offlineModel)) {
  console.error('缺语音识别模型，先跑 npm run asr:models。');
  process.exit(1);
}

const dir = mkdtempSync(join(tmpdir(), 'live-selftest-'));
const processName = `live-selftest-${process.pid}.exe`;
const fakeTool = join(dir, processName);
copyFileSync(join(process.env.WINDIR ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), fakeTool);
// Windows PowerShell 5.1 把不带 BOM 的脚本当 ANSI 读，中文会解析失败
const speech = join(dir, 'speak.ps1');
writeFileSync(speech, `\uFEFF${[
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  "$v = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1",
  'if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }',
  "$s.Speak('律师您好，我在苏州一家工厂上班，干了三年，上个月老板口头通知我明天不用来了，一分钱补偿都没给。')",
  'Start-Sleep -Seconds 2',
  "$s.Speak('这种情况我能要赔偿吗？')",
  'Start-Sleep -Seconds 3',
].join('\r\n')}\r\n`);
const nobody = 'http://127.0.0.1:9';
const config = join(dir, 'config.json');
writeFileSync(config, JSON.stringify({
  llm: { backend: 'deepseek', model: 'deepseek-flash' },
  lawSearch: { backend: 'farui' },
  govSearch: { backend: 'deepseek', domains: ['gov.cn'] },
  backends: { deepseek: { apiKey: 'selftest', baseUrl: nobody }, farui: { apiKey: 'selftest', endpoint: nobody } },
  records: { dir: join(dir, 'records') },
  asr: { ...models, hotwords: join(root, 'asr/热词-法律术语.txt') },
  capture: { processName },
}));

const lines: string[] = [];
const out = join(dir, '识别结果.txt');
const live = spawn(process.execPath, ['--import', 'tsx', 'src/cli/live.ts', '--no-open', '--port', '0', '--out', out], {
  cwd: root,
  env: { ...process.env, LEGAL_LIVE_CONFIG: config },
  stdio: ['pipe', 'pipe', 'pipe'],
});
for (const stream of [live.stdout, live.stderr]) {
  stream.setEncoding('utf8');
  let rest = '';
  stream.on('data', (text: string) => {
    const parts = (rest + text).split(/\r?\n/);
    rest = parts.pop() ?? '';
    for (const line of parts) {
      lines.push(line);
      console.log(`  │ ${line}`);
    }
  });
}

async function until(what: string, check: () => boolean, seconds: number) {
  const deadline = Date.now() + seconds * 1000;
  while (!check()) {
    if (live.exitCode !== null) throw new Error(`live 提前退出了（退出码 ${live.exitCode}），等的是：${what}`);
    if (Date.now() > deadline) throw new Error(`${seconds} 秒内没等到：${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
const seen = (pattern: RegExp, from = 0) => lines.slice(from).some((line) => pattern.test(line));

const results: [string, boolean][] = [];
try {
  await until('采集指示报「找不到开播软件」', () => seen(/采集指示：.*找不到开播软件/), 180);
  results.push(['开播软件没开时，采集指示写「找不到开播软件」', true]);
  const startedAt = lines.length;
  console.log(`  起假开播软件 ${processName}，念两句连麦者的话 …`);
  const speaker = spawnSync(fakeTool, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', speech], { stdio: 'ignore' });
  if (speaker.status !== 0) throw new Error(`假开播软件念不出来（退出码 ${speaker.status}），看这台机器有没有中文语音`);
  await until('采集指示报「开播软件退出了」', () => seen(/采集指示：.*开播软件退出了/, startedAt), 20);
  // 两句的定稿都给出来，再多等一会儿
  await new Promise((resolve) => setTimeout(resolve, 2000));
  results.push(['开播软件打开后，采集指示恢复正常', seen(/采集指示：正常/, startedAt)]);
  results.push(['连麦者的话出了定稿转写（含「赔偿」）', seen(/\] 连麦者：.*赔偿/, startedAt)]);
  results.push(['开播软件退出后，采集指示写「开播软件退出了」', true]);
  // 和律师按 Ctrl+C 一样走正常收尾：exit 里写 --out（#47）
  live.stdin.write('q\n');
  await new Promise((resolve) => (live.exitCode !== null ? resolve(null) : live.once('exit', resolve)));
  results.push(['输入 q 后 live 正常退出（退出码 0）', live.exitCode === 0]);
  const written = existsSync(out) ? readFileSync(out, 'utf8') : '';
  results.push(['--out 写下了连麦者的定稿（含「赔偿」）', /连麦者：.*赔偿/.test(written)]);
} catch (error) {
  results.push([error instanceof Error ? error.message : String(error), false]);
} finally {
  if (live.exitCode === null) live.kill();
  await new Promise((resolve) => (live.exitCode !== null ? resolve(null) : live.once('exit', resolve)));
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n实时采集自测：');
for (const [what, ok] of results) console.log(`  ${ok ? '✓' : '✗'} ${what}`);
const passed = results.every(([, ok]) => ok);
console.log(passed ? '通过' : '没通过，看上面 │ 开头的 live 输出');
process.exit(passed ? 0 : 1);
