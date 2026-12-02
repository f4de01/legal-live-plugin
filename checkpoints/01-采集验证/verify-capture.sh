#!/bin/bash
# 检查点 1：验证连麦者的声音能否在律师的 Mac 上被采集到，找出是哪个进程在出声，
# 并量出开播软件没连麦时的底噪。上门怎么跑见同目录的 README.md。
#
# 用法（必须在 macOS 自带的"终端"里运行，其他终端可能不弹授权框而录到全静音）：
#   bash verify-capture.sh                    # 用默认关键词找开播软件的进程
#   bash verify-capture.sh "关键词1|关键词2"    # 自己指定进程名关键词
#
# 脚本分两段，中间等人按回车：先在开播软件开着、还没连麦时量底噪，再接通连麦、让对方持续说话时采。
# 结果写到 桌面/采集验证-<时间>/，把其中的 report.txt 和 audiotee.log 发回给工程师。
# 录下的 wav 含连麦者的声音，听完确认后请删除。
#
# 只用 macOS 自带的命令（bash 3.2、awk、od、pgrep、ps、plutil/defaults、system_profiler、sw_vers、curl、shasum、tar）。
# 不碰 Mac 的函数（analyze、build_candidates、chain_of、parse_input_devices、conclude）由 selftest.sh 在 Git Bash 里测。

set -u

AUDIOTEE_VERSION="0.0.7"
TARBALL_SHA256="c4bbed2fbc750203510cc7df492ccc5c2b8b9ef310798f33d5d8c9b10c9eebe3"
URLS="https://registry.npmmirror.com/audiotee/-/audiotee-${AUDIOTEE_VERSION}.tgz
https://registry.npmjs.org/audiotee/-/audiotee-${AUDIOTEE_VERSION}.tgz"

RATE=16000
NOISE_SECONDS=10
CALL_SECONDS=20
MAX_PIDS=30
# 有声秒数少于这个数，全部系统声音那段就算「几乎无声」，按进程的「无声」不可信
MIN_LOUD_SECONDS=3
# 和检查点 1W 一样不默认纳入微信：律师的 Mac 上它多半开着，子进程多，会挤掉开播软件的候选
DEFAULT_KEYWORDS="直播伴侣|抖音|douyin|webcast|OBS.app|视频号|快手|kuaishou"

# ---------- 不碰 Mac 的部分 ----------

# 输出一行："<秒数> <峰值> <有声音的秒数> <每秒音量条> <每秒峰值，逗号分隔>"
# 每秒算一次均方根，到 100（满幅 32767）算有声，和 Windows 的检查点 1W 一致。
# 每秒峰值是这一秒里采样绝对值的最大值，给 #60 定「有声」门槛用（实时小工具按幅度算，见 docs/采集.md）。
analyze() {
  od -An -v -t d2 "$1" | awk -v rate="$RATE" '
    function flush() {
      if (n == 0) return
      rms = sqrt(sum / n); secs++
      if (rms >= 100) { loud++; bar = bar "#" }
      else if (sp > 0) { bar = bar "." }
      else { bar = bar "_" }
      peaks = peaks (peaks == "" ? "" : ",") (sp + 0)
      sum = 0; n = 0; sp = 0
    }
    { for (i = 1; i <= NF; i++) { v = $i; a = v < 0 ? -v : v; if (a > peak) peak = a; if (a > sp) sp = a; sum += v * v; if (++n == rate) flush() } }
    END { flush(); printf "%d %d %d %s %s\n", secs, peak, loud, (bar == "" ? "-" : bar), (peaks == "" ? "-" : peaks) }'
}

# bundle_of <可执行文件路径>：所在的最外层 .app 目录，不在应用包里时输出空。
bundle_of() {
  case "$1" in
    *.app/*) echo "$1" | awk '{ match($0, /\.app\//); print substr($0, 1, RSTART + 3) }' ;;
  esac
}

# build_candidates <命中关键词的 PID 文件> <ps -axo pid=,ppid=,comm= 的输出>
# 输出候选，每行 "<PID> <父PID> <层级> <来历> <名称>"，按进程树的先序排：
#   主程序     命中关键词、祖先里没有命中的进程
#   命中       命中关键词、但祖先里也有命中的进程
#   子孙       没命中关键词，是命中进程的子孙
#   同一应用包 和主程序在同一个 .app 里、但不是它的子孙（比如由 launchd 拉起的 XPC 服务），连同它的子孙
build_candidates() {
  awk '
    function base(p) { sub(/.*\//, "", p); return p }
    function bundle(p) { if (match(p, /\.app\//)) return substr(p, 1, RSTART + 3); return "" }
    function walk(p, depth, role,   ks, k, m, j) {
      if (p in done) return
      done[p] = 1
      if (p in hit) role = depth == 0 ? "主程序" : "命中"
      print p, par[p], depth, role, base(path[p])
      m = split(kids[p], ks, " ")
      for (j = 1; j <= m; j++) walk(ks[j], depth + 1, "子孙")
    }
    FNR == NR { if ($1 ~ /^[0-9]+$/) hit[$1] = 1; next }
    $1 ~ /^[0-9]+$/ {
      line = $0
      sub(/^[ \t]*[0-9]+[ \t]+[0-9]+[ \t]+/, "", line)
      path[$1] = line; par[$1] = $2; order[++n] = $1
      if ($1 != $2) kids[$2] = kids[$2] " " $1
    }
    END {
      for (i = 1; i <= n; i++) {
        p = order[i]
        if (!(p in hit)) continue
        root = 1; q = par[p]; guard = 0
        while ((q in par) && q != par[q] && guard++ < 100) { if (q in hit) { root = 0; break }; q = par[q] }
        if (root) { roots[++nr] = p; b = bundle(path[p]); if (b != "") apps[b] = 1 }
      }
      for (i = 1; i <= nr; i++) walk(roots[i], 0, "主程序")
      for (i = 1; i <= n; i++) {
        p = order[i]; b = bundle(path[p])
        if (!(p in done) && b != "" && (b in apps)) walk(p, 0, "同一应用包")
      }
    }' "$1" "$2"
}

# chain_of <PID> <候选文件>：从最上层的候选一路到这个进程的父子关系。
chain_of() {
  awk -v want="$1" '
    { par[$1] = $2; role[$1] = $4; line = $0; sub(/^[^ ]+ [^ ]+ [^ ]+ [^ ]+ /, "", line); name[$1] = line }
    END {
      p = want; chain = ""; guard = 0
      while ((p in par) && guard++ < 100) {
        chain = name[p] "(" p ")" (chain == "" ? "" : " → " chain)
        top = p; p = par[p]
      }
      if (role[top] == "同一应用包") chain = chain "，父进程 PID " par[top] "，不是主程序的子孙"
      print chain
    }' "$2"
}

# parse_input_devices <system_profiler SPAudioDataType 的输出>：每个输入设备一行，默认输入设备前面标「默认」。
parse_input_devices() {
  awk '
    /^        [^ ].*:[ \t]*$/ { name = $0; sub(/^ +/, "", name); sub(/:[ \t]*$/, "", name); next }
    /^ +Input Channels:/ { input[name] = 1; if (!(name in seen)) { seen[name] = 1; order[++n] = name } }
    /^ +Default Input Device: Yes/ { def[name] = 1; if (!(name in seen)) { seen[name] = 1; order[++n] = name } }
    END { for (i = 1; i <= n; i++) print ((order[i] in def) ? "默认" : "    "), order[i] }' "$1"
}

# conclude <连麦时全部系统声音的秒数> <峰值> <有声秒数> <有声进程，" PID(名称)" 连写>
conclude() {
  if [ "$1" -eq 0 ]; then
    echo "不通过：采集程序没有输出任何音频，详见 audiotee.log。"
  elif [ "$2" -eq 0 ]; then
    echo "不通过：录到的全是零。多半是没有授权。"
    echo "请到 系统设置 > 隐私与安全性 > 录屏与系统录音，在下方「仅系统录音」里加入「终端」，然后重跑。"
  elif [ "$3" -lt "$MIN_LOUD_SECONDS" ]; then
    echo "存疑：连麦这段的全部系统声音几乎无声，连麦者可能没在说话，下面按进程的「无声」不可信。请让对方持续说话后重跑。"
  else
    echo "测试 A 通过：这台 Mac 上能采到系统声音。请试听 A-全部系统声音.wav，确认里面是连麦者在说话。"
    if [ -n "$4" ]; then
      echo "测试 B 通过：出声的进程是$4。请试听对应的 B-进程*.wav。"
    else
      echo "测试 B 未定位到进程：按进程采集暂不可用，需要换关键词重跑，或退回采集全部系统声音。"
    fi
  fi
}

# ---------- 在 Mac 上跑的部分 ----------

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

# find_candidates <输出文件>：按关键词找进程，加上子孙和同一应用包里的进程，最多 MAX_PIDS 个。
find_candidates() {
  local dir="$OUT/进程" total
  mkdir -p "$dir"
  ps -axo pid=,ppid=,comm= > "$dir/ps.txt"
  # 排除本脚本自己（命令行里有关键词时 pgrep 会命中它和它的子 shell）
  ps -axo pid=,args= | awk '/verify-capture/ { print $1 }' > "$dir/self.txt"
  pgrep -if "$KEYWORDS" | awk 'FNR == NR { self[$1] = 1; next } !($1 in self)' "$dir/self.txt" - > "$dir/hits.txt"
  build_candidates "$dir/hits.txt" "$dir/ps.txt" > "$dir/all.txt"
  total=$(wc -l < "$dir/all.txt" | tr -d ' ')
  head -n "$MAX_PIDS" "$dir/all.txt" > "$1"
  if [ "$total" -gt "$MAX_PIDS" ]; then
    say "注意: 候选有 $total 个，只采前 $MAX_PIDS 个。关键词太宽时请自己指定开播软件的进程名重跑。"
  fi
}

# capture_group <秒数> <目录> <候选文件>：全部系统声音和每个候选进程同时采，每个一个 audiotee。
# audiotee 的 --include-processes 把 PID 换成 Core Audio 里的一个进程对象，只采这一个进程、不带子进程；
# 这个进程从没开过声音时 Core Audio 里没有它，audiotee 报 "Failed to translate process IDs to audio objects" 退出。
capture_group() {
  local seconds="$1" dir="$2" cands="$3" jobs pid rest f
  mkdir -p "$dir"
  "$BIN" --sample-rate $RATE < /dev/null > "$dir/all.pcm" 2> "$dir/all.log" &
  jobs="$!"
  while read -r pid rest; do
    "$BIN" --sample-rate $RATE --include-processes "$pid" < /dev/null > "$dir/$pid.pcm" 2> "$dir/$pid.log" &
    jobs="$jobs $!"
  done < "$cands"
  sleep "$seconds"
  # shellcheck disable=SC2086
  kill -TERM $jobs 2>/dev/null
  # shellcheck disable=SC2086
  wait $jobs 2>/dev/null
  for f in "$dir"/*.log; do
    { echo "== $(basename "$dir") $(basename "$f" .log) =="; cat "$f"; } >> "$OUT/audiotee.log"
  done
}

# measure_group <目录> <候选文件>：写 <目录>/results.txt，每行 "<PID> <结果> <analyze 的五项>"。
measure_group() {
  local dir="$1" cands="$2" pid rest status
  while read -r pid rest; do
    # shellcheck disable=SC2046
    set -- $(analyze "$dir/$pid.pcm")
    if [ "${1:-0}" -eq 0 ]; then
      if grep -q "Failed to translate" "$dir/$pid.log" 2>/dev/null; then status="没登记音频"; else status="没采到"; fi
    elif [ "${3:-0}" -gt 0 ]; then
      status="有声"
    else
      status="无声"
    fi
    echo "$pid $status $*"
  done < "$cands" > "$dir/results.txt"
}

# print_rows <目录> <候选文件>：按进程树列出每个候选的结果。
print_rows() {
  local dir="$1" cands="$2" pid ppid depth role name indent i
  say "结果: 有声 / 无声 / 没登记音频（Core Audio 里没有这个进程，它从没开过声音） / 没采到（见 audiotee.log）"
  say "每秒音量: # 有声（均方根≥100） . 很轻 _ 全零；每秒峰值: 每秒里采样绝对值的最大值（满幅 32767）"
  # 只给 ASCII 的列补齐：macOS 的 printf 按字节数补，中文对不齐
  say "PID     父PID   峰值   有声秒 名称（缩进=父子层级） [来历，结果]"
  while read -r pid ppid depth role name; do
    # 结果行: $1 PID  $2 结果  $3 秒数  $4 峰值  $5 有声秒  $6 每秒音量  $7 每秒峰值
    # shellcheck disable=SC2046
    set -- $(grep "^$pid " "$dir/results.txt")
    indent=""; i=0
    while [ $i -lt "$depth" ]; do indent="$indent  "; i=$((i + 1)); done
    say "$(printf '%-7s %-7s %-6s %-6s ' "$pid" "$ppid" "$4" "$5")$indent$name [${role}，$2]"
    if [ "$3" -gt 0 ]; then say "                每秒音量 $6  每秒峰值 $7"; fi
  done < "$cands"
}

# app_version <.app 目录>
app_version() {
  local plist="$1/Contents/Info.plist" key v
  for key in CFBundleShortVersionString CFBundleVersion; do
    v=$(plutil -extract "$key" raw -o - "$plist" 2>/dev/null || defaults read "$1/Contents/Info" "$key" 2>/dev/null)
    printf '%s %s; ' "$key" "${v:-读不到}"
  done
}

download_audiotee() {
  local url got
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
  [ -x "$BIN" ]
}

main() {
  KEYWORDS="${1:-$DEFAULT_KEYWORDS}"
  OUT="$HOME/Desktop/采集验证-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$OUT" || { echo "无法创建结果目录 $OUT"; exit 1; }
  REPORT="$OUT/report.txt"

  say "== 检查点 1：采集验证 =="
  say "时间: $(date '+%Y-%m-%d %H:%M:%S')"

  local osver major minor platform devices noise_cands call_cands b bundles version
  local pid ppid depth role name rest line a_secs a_peak a_loud hits noise
  local warm unread n_secs n_peak n_loud n_cand_peak
  osver=$(sw_vers -productVersion 2>/dev/null || echo "未知")
  say "系统: macOS $osver / $(uname -m) / 终端: ${TERM_PROGRAM:-未知}"
  major=$(echo "$osver" | cut -d. -f1); minor=$(echo "$osver" | cut -d. -f2)
  case "$major" in ''|*[!0-9]*) major=0 ;; esac
  case "$minor" in ''|*[!0-9]*) minor=0 ;; esac
  if [ "$major" -lt 14 ] || { [ "$major" -eq 14 ] && [ "$minor" -lt 2 ]; }; then
    say "结论: 不通过。系统低于 macOS 14.2，不支持按进程采集音频。"
    exit 1
  fi
  if [ "${TERM_PROGRAM:-}" != "Apple_Terminal" ]; then
    say "注意: 当前不是系统自带的终端，可能不弹授权框而录到全静音。"
  fi

  read -r -p "直播平台（如 抖音、快手、视频号），输入后按回车: " platform
  say "直播平台: ${platform:-未填写}"

  say ""
  say "-- 律师一路的输入设备 --"
  system_profiler SPAudioDataType > "$OUT/音频设备.txt" 2>/dev/null
  devices=$(parse_input_devices "$OUT/音频设备.txt")
  if [ -n "$devices" ]; then say "$devices"; else say "没读出输入设备，见报告末尾的 system_profiler 原文。"; fi

  if ! download_audiotee; then
    say "结论: 未完成。采集程序下载失败，请检查网络后重试。"
    exit 1
  fi
  say "采集程序: audiotee ${AUDIOTEE_VERSION}（--include-processes 只采指定的那一个进程，不带子进程）"

  # 先试采一下，让第一次运行的授权框在量底噪之前弹出；授权前录到的是全零，不能当底噪。
  echo
  echo "先试采 3 秒。第一次运行时系统会弹出「系统音频录制」授权框，请点「允许」。"
  "$BIN" --sample-rate $RATE < /dev/null > /dev/null 2>> "$OUT/audiotee.log" &
  warm=$!
  sleep 3
  kill -TERM "$warm" 2>/dev/null
  wait "$warm" 2>/dev/null
  read -r -p "弹了授权框并点了允许、或者没弹框，都按回车继续..." _

  # —— 第一段：没连麦时的底噪 ——
  echo
  echo "第一段：量底噪。请确认：开播软件已打开（可以已经开播），但还没有连麦；开播软件里没在放背景音乐。"
  noise_cands="$OUT/进程/底噪-候选.txt"
  while :; do
    read -r -p "准备好后按回车开始（约 $((NOISE_SECONDS + 3)) 秒）..." _
    say ""
    say "-- 第一段：没连麦时的底噪（所有候选和全部系统声音同时采 ${NOISE_SECONDS} 秒）--"
    say "关键词: $KEYWORDS"
    find_candidates "$noise_cands"
    [ -s "$noise_cands" ] && break
    say "没有找到匹配的进程。"
    echo "请确认开播软件已打开。还是找不到时，按 Ctrl+C 退出，用活动监视器查到它的进程名，再运行: bash verify-capture.sh \"进程名\""
  done

  bundles=""; unread=0
  while read -r pid ppid depth role name; do
    [ "$role" = "主程序" ] || continue
    b=$(bundle_of "$(ps -p "$pid" -o comm= 2>/dev/null)")
    [ -z "$b" ] && continue
    case "$bundles" in *"|$b|"*) continue ;; esac
    bundles="$bundles|$b|"
    version=$(app_version "$b")
    say "开播软件: $b  $version"
    case "$version" in *"CFBundleShortVersionString 读不到"*) unread=1 ;; esac
  done < "$noise_cands"
  if [ -z "$bundles" ] || [ "$unread" = 1 ]; then
    read -r -p "没读到开播软件的版本。请在开播软件菜单的「关于」里看版本号，输入后按回车: " version
    say "开播软件版本（手填）: ${version:-未填写}"
  fi

  capture_group "$NOISE_SECONDS" "$OUT/底噪" "$noise_cands"
  measure_group "$OUT/底噪" "$noise_cands"
  # shellcheck disable=SC2046
  set -- $(analyze "$OUT/底噪/all.pcm")
  n_secs=${1:-0}; n_peak=${2:-0}; n_loud=${3:-0}
  say "同一时段的全部系统声音: 峰值 ${n_peak}，有声秒 $n_loud/$n_secs  ${4:--}"
  if [ "$n_loud" -ge "$MIN_LOUD_SECONDS" ]; then
    say "注意: 量底噪时系统里有别的声音在放。按进程的底噪不受别的应用影响，但开播软件自己在放的声音会算进去。"
  fi
  print_rows "$OUT/底噪" "$noise_cands"
  n_cand_peak=$(awk '$4 > max { max = $4 } END { print max + 0 }' "$OUT/底噪/results.txt")
  if [ "$n_peak" -eq 0 ] && [ "$n_cand_peak" -eq 0 ]; then
    say "注意: 这一段全是零。可能开播软件不连麦时确实不出声，也可能还没授权、录到的是静音。"
    say "      第二段测试 A 能采到声音时，这里的零才算真实底噪；否则授权后整个重跑。"
  fi

  # —— 第二段：连麦 ——
  echo
  echo "第二段：现在接通连麦，律师戴着耳机，请对方持续说话（不要停顿）。"
  read -r -p "对方开始说话后按回车开始（约 $((CALL_SECONDS + 3)) 秒）..." _
  say ""
  say "-- 第二段：连麦中（所有候选和全部系统声音同时采 ${CALL_SECONDS} 秒）--"
  call_cands="$OUT/进程/连麦-候选.txt"
  find_candidates "$call_cands"
  capture_group "$CALL_SECONDS" "$OUT/连麦" "$call_cands"
  measure_group "$OUT/连麦" "$call_cands"

  # shellcheck disable=SC2046
  set -- $(analyze "$OUT/连麦/all.pcm")
  a_secs=${1:-0}; a_peak=${2:-0}; a_loud=${3:-0}
  say "测试 A，全部系统声音: 录到 ${a_secs} 秒，峰值 ${a_peak}/32767，有声秒 ${a_loud}"
  say "每秒音量: ${4:--}"
  [ "$a_secs" -gt 0 ] && pcm_to_wav "$OUT/连麦/all.pcm" "$OUT/A-全部系统声音.wav"
  if [ "$a_loud" -lt "$MIN_LOUD_SECONDS" ]; then
    say "注意: 这段时间里系统声音几乎为零，连麦者可能没在说话，下面的「无声」不可信，请让对方持续说话后重跑。"
  fi
  say ""
  say "测试 B，按进程（每个进程单采，不带子进程）:"
  print_rows "$OUT/连麦" "$call_cands"
  while read -r pid rest; do
    grep -q "^$pid " "$noise_cands" || say "连麦后新出现的进程: PID $pid"
  done < "$call_cands"

  hits=""
  say ""
  say "-- 有声进程的父子关系和底噪 --"
  while read -r pid ppid depth role name; do
    grep -q "^$pid 有声 " "$OUT/连麦/results.txt" || continue
    hits="$hits $pid($name)"
    pcm_to_wav "$OUT/连麦/$pid.pcm" "$OUT/B-进程${pid}.wav"
    say "$(chain_of "$pid" "$call_cands")  [$role]"
    noise=$(grep "^$pid " "$OUT/底噪/results.txt" 2>/dev/null)
    if [ -n "$noise" ]; then
      # shellcheck disable=SC2086
      set -- $noise
      say "  没连麦时: $2，峰值 $4，每秒峰值 $7"
    else
      say "  没连麦时还没有这个进程，量不到它的底噪。"
    fi
  done < "$call_cands"
  [ -z "$hits" ] && say "没有有声的进程。"

  say ""
  say "== 结论 =="
  conclude "$a_secs" "$a_peak" "$a_loud" "$hits" | while IFS= read -r line; do say "$line"; done

  rm -f "$OUT"/底噪/*.pcm "$OUT"/连麦/*.pcm
  say ""
  say "-- 附：system_profiler SPAudioDataType 原文 --"
  cat "$OUT/音频设备.txt" >> "$REPORT"
  rm -f "$OUT/音频设备.txt"
  echo
  echo "结果目录: $OUT"
  echo "请把 report.txt 和 audiotee.log 发回给工程师；wav 试听确认后请删除。"
}

if [ "${VERIFY_CAPTURE_LIB:-}" != 1 ]; then
  main "$@"
fi
