#!/bin/bash
# verify-capture.sh 里不碰 Mac 的部分（电平分析、候选进程树、输入设备解析、结论分支）的自测。
# 用造出来的 PCM 和抄写的命令输出跑，在 Git Bash 和 macOS 的 bash 3.2 上都能跑：
#   bash checkpoints/01-采集验证/selftest.sh

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
VERIFY_CAPTURE_LIB=1 . "$HERE/verify-capture.sh"

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
FAILED=0

expect() { # expect <名称> <期望> <实际>
  if [ "$2" = "$3" ]; then echo "通过  $1"
  else FAILED=1; echo "失败  $1"; echo "  期望: $2"; echo "  实际: $3"; fi
}

# second <文件> <一组样本的字节，printf 转义>：往文件追加一秒（16000 个样本），样本循环取这组。
second() {
  local unit="$TMP/unit" i=0
  printf "$2" > "$unit"
  while [ $i -lt 14 ]; do cat "$unit" "$unit" > "$unit.2"; mv "$unit.2" "$unit"; i=$((i + 1)); done
  head -c $((RATE * 2)) "$unit" >> "$1"
}

# —— 电平分析 ——
PCM="$TMP/a.pcm"; : > "$PCM"
second "$PCM" '\x00\x00'                 # 全零
second "$PCM" '\x01\x00\x00\x00'         # 底噪：1 和 0 交替，峰值 1
second "$PCM" '\xb8\x0b\x48\xf4'         # +3000 / -3000 交替
second "$PCM" '\xb8\x0b\x48\xf4'
expect "analyze 每秒分档、峰值、每秒峰值" "4 3000 2 _.## 0,1,3000,3000" "$(analyze "$PCM")"
: > "$TMP/empty.pcm"
expect "analyze 空文件" "0 0 0 - -" "$(analyze "$TMP/empty.pcm")"
PCM="$TMP/b.pcm"; : > "$PCM"
second "$PCM" '\x63\x00\x9d\xff'         # +99 / -99：均方根不到 100，算很轻
expect "analyze 均方根 99 不算有声" "1 99 0 . 99" "$(analyze "$PCM")"

# —— 候选进程树 ——
cat > "$TMP/ps.txt" <<'EOF'
    1     0 /sbin/launchd
  100     1 /Applications/直播伴侣.app/Contents/MacOS/直播伴侣
  101   100 /Applications/直播伴侣.app/Contents/Frameworks/Media Engine
  102   101 /usr/libexec/AudioWorker
  104   100 /Applications/直播伴侣.app/Contents/MacOS/直播伴侣
  103     1 /Applications/直播伴侣.app/Contents/XPCServices/Audio.xpc/Contents/MacOS/Audio
  200     1 /Applications/Safari.app/Contents/MacOS/Safari
EOF
printf '100\n104\n' > "$TMP/hits.txt"
build_candidates "$TMP/hits.txt" "$TMP/ps.txt" > "$TMP/cands.txt"
expect "候选：主程序、子孙、命中的子进程、同一应用包里的 XPC" \
"100 1 0 主程序 直播伴侣
101 100 1 子孙 Media Engine
102 101 2 子孙 AudioWorker
104 100 1 命中 直播伴侣
103 1 0 同一应用包 Audio" "$(cat "$TMP/cands.txt")"
expect "父子关系：孙进程" "直播伴侣(100) → Media Engine(101) → AudioWorker(102)" "$(chain_of 102 "$TMP/cands.txt")"
expect "父子关系：应用包里的独立进程" "Audio(103)，父进程 PID 1，不是主程序的子孙" "$(chain_of 103 "$TMP/cands.txt")"
expect "主程序的应用包" "/Applications/直播伴侣.app" "$(bundle_of "/Applications/直播伴侣.app/Contents/MacOS/直播伴侣")"
expect "不在应用包里" "" "$(bundle_of "/usr/libexec/AudioWorker")"

# —— 输入设备 ——
cat > "$TMP/sp.txt" <<'EOF'
Audio:

    Devices:

        AirPods Pro:

          Input Channels: 1
          Manufacturer: Apple Inc.
          Output Channels: 2
          Transport: Bluetooth

        MacBook Pro 麦克风:

          Default Input Device: Yes
          Input Channels: 1
          Manufacturer: Apple Inc.
          Transport: Built-in

        MacBook Pro 扬声器:

          Default Output Device: Yes
          Default System Output Device: Yes
          Output Channels: 2

EOF
expect "输入设备：默认的标出来，只有输出的不列" \
"     AirPods Pro
默认 MacBook Pro 麦克风" "$(parse_input_devices "$TMP/sp.txt")"

# —— 结论分支 ——
expect "结论：没有音频" "不通过：采集程序没有输出任何音频，详见 audiotee.log。" "$(conclude 0 0 0 "")"
expect "结论：全零" "不通过：录到的全是零。多半是没有授权。" "$(conclude 20 0 0 "" | head -n 1)"
expect "结论：系统声音几乎无声" "存疑：连麦这段的全部系统声音几乎无声，连麦者可能没在说话，下面按进程的「无声」不可信。请让对方持续说话后重跑。" "$(conclude 20 500 2 "")"
expect "结论：找到出声进程" "测试 A 通过：这台 Mac 上能采到系统声音。请试听 A-全部系统声音.wav，确认里面是连麦者在说话。
测试 B 通过：出声的进程是 101(Media Engine)。请试听对应的 B-进程*.wav。" "$(conclude 20 8000 15 " 101(Media Engine)")"
expect "结论：没定位到进程" "测试 B 未定位到进程：按进程采集暂不可用，需要换关键词重跑，或退回采集全部系统声音。" "$(conclude 20 8000 15 "" | tail -n 1)"

# —— 同时采、量、列表：用假的 audiotee ——
# 假 audiotee 按 --include-processes 的 PID 吐不同的录音：101 有声，103 像 Core Audio 里没有它那样报错退出，
# 其余吐一秒底噪；不带 --include-processes 时是全部系统声音（有声）。吐完一直等到被杀。
: > "$TMP/loud.pcm"; second "$TMP/loud.pcm" '\xb8\x0b\x48\xf4'; second "$TMP/loud.pcm" '\xb8\x0b\x48\xf4'
: > "$TMP/floor.pcm"; second "$TMP/floor.pcm" '\x01\x00\x00\x00'
cat > "$TMP/audiotee" <<EOF
#!/bin/bash
pid=""
while [ \$# -gt 0 ]; do [ "\$1" = "--include-processes" ] && pid="\$2"; shift; done
case "\$pid" in
  "") cat "$TMP/loud.pcm" ;;
  101) cat "$TMP/loud.pcm" ;;
  103) echo '{"message_type":"error","data":{"message":"Failed to translate process IDs to audio objects"}}' >&2; exit 1 ;;
  *) cat "$TMP/floor.pcm" ;;
esac
exec sleep 30
EOF
chmod +x "$TMP/audiotee"
BIN="$TMP/audiotee"; OUT="$TMP/out"; REPORT="$TMP/report.txt"
mkdir -p "$OUT"; : > "$REPORT"
capture_group 2 "$OUT/连麦" "$TMP/cands.txt"
measure_group "$OUT/连麦" "$TMP/cands.txt"
expect "同时采：每个候选的结果" \
"100 无声 1 1 0 . 1
101 有声 2 3000 2 ## 3000,3000
102 无声 1 1 0 . 1
104 无声 1 1 0 . 1
103 没登记音频 0 0 0 - -" "$(cat "$OUT/连麦/results.txt")"
expect "同时采：全部系统声音也采了" "2 3000 2 ## 3000,3000" "$(analyze "$OUT/连麦/all.pcm")"
expect "audiotee.log 收齐每个实例的日志" "6" "$(grep -c '^== 连麦 ' "$OUT/audiotee.log")"
print_rows "$OUT/连麦" "$TMP/cands.txt" > /dev/null
expect "列表按进程树缩进" "102     101     1      0          AudioWorker [子孙，无声]" "$(grep '^102 ' "$REPORT")"
echo "—— 列表原样 ——"; cat "$REPORT"

[ $FAILED -eq 0 ] && echo "全部通过" || { echo "有失败"; exit 1; }
