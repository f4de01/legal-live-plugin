/**
 * 自测用的假开播软件：把 Windows PowerShell 复制成一个独有的名字，用 Windows 自带的中文语音念两句连麦者的话，念完退出。
 * 只在 Windows 上；会从扬声器或耳机放出约 15 秒的合成语音。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface FakeLiveSoftware {
  /** 进程名，给采集工具的 --process。 */
  processName: string;
  /** 开始念，不等念完。 */
  speak(): void;
  /** 念完并退出后返回退出码。 */
  speakAndWait(): number | null;
  stop(): void;
}

export function fakeLiveSoftware(dir: string, name: string): FakeLiveSoftware {
  const processName = `${name}-${process.pid}.exe`;
  const program = join(dir, processName);
  copyFileSync(join(process.env.WINDIR ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), program);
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
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', speech];
  let running: ChildProcess | undefined;
  return {
    processName,
    speak: () => void (running = spawn(program, args, { stdio: 'ignore' })),
    speakAndWait: () => spawnSync(program, args, { stdio: 'ignore' }).status,
    stop: () => void running?.kill(),
  };
}
