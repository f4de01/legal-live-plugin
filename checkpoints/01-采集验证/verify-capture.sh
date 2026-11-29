#!/bin/bash
# 检查点 1：验证连麦者的声音能否在律师的 Mac 上被采集到。
#
# 用法（必须在 macOS 自带的"终端"里运行，其他终端可能不弹授权框而录到全静音）：
#   bash verify-capture.sh                # 用默认关键词找直播软件的进程
#   bash verify-capture.sh "关键词1|关键词2"  # 自己指定进程名关键词
#
# 运行前：开一场测试直播并接通一位连麦者，律师戴耳机，让对方持续说话。
# 结果写到 桌面/采集验证-<时间>/，把其中的 report.txt 发回给工程师。
# 录下的 wav 含连麦者的声音，听完确认后请删除。

set -u

AUDIOTEE_VERSION="0.0.7"
TARBALL_SHA256="c4bbed2fbc750203510cc7df492ccc5c2b8b9ef310798f33d5d8c9b10c9eebe3"
URLS="https://registry.npmmirror.com/audiotee/-/audiotee-${AUDIOTEE_VERSION}.tgz
https://registry.npmjs.org/audiotee/-/audiotee-${AUDIOTEE_VERSION}.tgz"

RATE=16000
ALL_SECONDS=20
PID_SECONDS=6
MAX_PIDS=20
KEYWORDS="${1:-直播伴侣|抖音|douyin|webcast|OBS.app|视频号|wechat|微信|快手|kuaishou}"

OUT="$HOME/Desktop/采集验证-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$OUT" || { echo "无法创建结果目录 $OUT"; exit 1; }
REPORT="$OUT/report.txt"

say() { echo "$@" | tee -a "$REPORT"; }

# 把 16 位单声道裸 PCM 包成 wav，方便直接双击试听。
le32() { printf "\\x$(printf %02x $(($1 & 255)))\\x$(printf %02x $((($1 >> 8) & 255)))\\x$(printf %02x $((($1 >> 16) & 255)))\\x$(printf %02x $((($1 >> 24) & 255)))"; }
le16() { printf "\\x$(printf %02x $(($1 & 255)))\\x$(printf %02x $((($1 >> 8) & 255)))"; }
pcm_to_wav() {
  local pcm="$1" wav="$2" size
  size=$(wc -c < "$pcm" | tr -d ' ')
  {
    printf 'RIFF'; le32 $((size + 36)); printf 'WAVEfmt '
    le32 16; le16 1; le16 1; le32 $RATE; le32 $((RATE * 2)); le16 2; le16 16
    printf 'data'; le32 "$size"
    cat "$pcm"
  } > "$wav"
}

# 输出一行："<秒数> <峰值> <有声音的秒数> <每秒音量条>"
analyze() {
  od -An -v -t d2 "$1" | awk -v rate=$RATE '
    function flush() {
      if (n == 0) return
      rms = sqrt(sum / n); secs++
      if (rms >= 100) { loud++; bar = bar "#" }
      else if (rms > 0) { bar = bar "." }
      else { bar = bar "_" }
      sum = 0; n = 0
    }
    { for (i = 1; i <= NF; i++) { v = $i; a = v < 0 ? -v : v; if (a > peak) peak = a; sum += v * v; if (++n == rate) flush() } }
    END { flush(); printf "%d %d %d %s\n", secs, peak, loud, (bar == "" ? "-" : bar) }'
}

# capture <秒数> <输出文件> [audiotee 的其他参数...]
capture() {
  local seconds="$1" pcm="$2"; shift 2
  "$BIN" --sample-rate $RATE "$@" > "$pcm" 2>> "$OUT/audiotee.log" &
  local pid=$!
  sleep "$seconds"
  kill -TERM "$pid" 2>/dev/null
  wait "$pid" 2>/dev/null
}

say "== 检查点 1：采集验证 =="
say "时间: $(date '+%Y-%m-%d %H:%M:%S')"

OSVER=$(sw_vers -productVersion 2>/dev/null || echo "未知")
ARCH=$(uname -m)
say "系统: macOS $OSVER / $ARCH / 终端: ${TERM_PROGRAM:-未知}"

MAJOR=$(echo "$OSVER" | cut -d. -f1); MINOR=$(echo "$OSVER" | cut -d. -f2)
case "$MAJOR" in ''|*[!0-9]*) MAJOR=0 ;; esac
case "$MINOR" in ''|*[!0-9]*) MINOR=0 ;; esac
if [ "$MAJOR" -lt 14 ] || { [ "$MAJOR" -eq 14 ] && [ "$MINOR" -lt 2 ]; }; then
  say "结论: 不通过。系统低于 macOS 14.2，不支持按进程采集音频。"
  exit 1
fi
if [ "${TERM_PROGRAM:-}" != "Apple_Terminal" ]; then
  say "注意: 当前不是系统自带的终端，可能不弹授权框而录到全静音。"
fi

BIN="$OUT/audiotee"
for url in $URLS; do
  if curl -fsSL --max-time 60 -o "$OUT/audiotee.tgz" "$url"; then
    got=$(shasum -a 256 "$OUT/audiotee.tgz" | cut -d' ' -f1)
    if [ "$got" = "$TARBALL_SHA256" ]; then
      tar -xzf "$OUT/audiotee.tgz" -C "$OUT" package/bin/audiotee && mv "$OUT/package/bin/audiotee" "$BIN"
      rm -rf "$OUT/package" "$OUT/audiotee.tgz"
      break
    fi
    say "下载的文件校验不符，已丢弃: $url"
    rm -f "$OUT/audiotee.tgz"
  fi
done
if [ ! -x "$BIN" ]; then
  say "结论: 未完成。采集程序下载失败，请检查网络后重试。"
  exit 1
fi

echo
echo "请确认：测试直播已开、连麦已接通、律师戴着耳机、对方正在持续说话。"
echo "第一次运行时系统会弹出「系统音频录制」授权框，请点允许；若因此第一次录到全零，重跑一次即可。"
read -r -p "准备好后按回车开始（共约 $((ALL_SECONDS + 5)) 秒起）..." _

say ""
say "-- 测试 A：采集全部系统声音 ${ALL_SECONDS} 秒 --"
capture $ALL_SECONDS "$OUT/all.pcm"
set -- $(analyze "$OUT/all.pcm")
A_SECS=${1:-0}; A_PEAK=${2:-0}; A_LOUD=${3:-0}; A_BAR=${4:--}
pcm_to_wav "$OUT/all.pcm" "$OUT/A-全部系统声音.wav"; rm -f "$OUT/all.pcm"
say "录到 ${A_SECS} 秒，峰值 ${A_PEAK}/32767，有声音的秒数 ${A_LOUD}"
say "每秒音量（# 有声 . 很轻 _ 全零）: $A_BAR"

say ""
say "-- 测试 B：逐个进程采集，找出是谁在播放连麦者的声音 --"
say "关键词: $KEYWORDS"
PIDS=$(pgrep -if "$KEYWORDS" | grep -v "^$$\$" | head -n $MAX_PIDS)
B_HITS=""
if [ -z "$PIDS" ]; then
  say "没有找到匹配的进程。请用活动监视器查到直播软件的名字后重跑: bash verify-capture.sh \"名字\""
else
  for pid in $PIDS; do
    name=$(ps -p "$pid" -o comm= 2>/dev/null | sed 's|.*/||')
    [ -z "$name" ] && continue
    capture $PID_SECONDS "$OUT/pid-$pid.pcm" --include-processes "$pid"
    set -- $(analyze "$OUT/pid-$pid.pcm")
    secs=${1:-0}; peak=${2:-0}; loud=${3:-0}; bar=${4:--}
    if [ "$loud" -gt 0 ]; then
      pcm_to_wav "$OUT/pid-$pid.pcm" "$OUT/B-进程${pid}.wav"
      B_HITS="$B_HITS $pid($name)"
      say "有声  PID $pid  $name  峰值 $peak  $bar"
    else
      say "无声  PID $pid  $name  录到 ${secs} 秒  峰值 $peak"
    fi
    rm -f "$OUT/pid-$pid.pcm"
  done
fi

say ""
say "== 结论 =="
if [ "$A_SECS" -eq 0 ]; then
  say "不通过：采集程序没有输出任何音频，详见 audiotee.log。"
elif [ "$A_PEAK" -eq 0 ]; then
  say "不通过：录到的全是零。多半是没有授权。"
  say "请到 系统设置 > 隐私与安全性 > 录屏与系统录音，在下方「仅系统录音」里加入「终端」，然后重跑。"
elif [ "$A_LOUD" -lt 3 ]; then
  say "存疑：几乎没有声音。请确认对方当时在说话、声音确实从这台 Mac 的耳机里出来，然后重跑。"
else
  say "测试 A 通过：这台 Mac 上能采到系统声音。请试听 A-全部系统声音.wav，确认里面是连麦者在说话。"
  if [ -n "$B_HITS" ]; then
    say "测试 B 通过：出声的进程是$B_HITS。请试听对应的 B-进程*.wav。"
  else
    say "测试 B 未定位到进程：按进程采集暂不可用，需要换关键词重跑，或退回采集全部系统声音。"
  fi
fi
say ""
say "结果目录: $OUT"
say "请把 report.txt 和 audiotee.log 发回给工程师；wav 试听确认后请删除。"
