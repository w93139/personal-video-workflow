#!/bin/zsh
set -eu
umask 077
cd "$(dirname "$0")"
bin="$HOME/Library/Application Support/QijingPersonal/bin"
mkdir -p "$bin"
helper="$bin/qijing-login"
stamp="$helper.source.sha256"
lock="$bin/login.lock"
if [[ ! -O "$bin" || -L "$bin" || -L "$helper" || -L "$stamp" || -L "$lock" ]] ||
   (( 8#$(/usr/bin/stat -f '%Lp' "$bin") & 8#022 )); then
  print -u2 '登录组件目录权限异常，已停止。'
  exit 1
fi
# Cover first-time compilation and the entire sign-in, including verification.
: >> "$lock"
if ! zmodload zsh/system || ! zsystem flock -t 0 -f login_fd "$lock" 2>/dev/null; then
  print -u2 '未能独占启动登录组件，请先检查是否已打开。'
  exit 1
fi
if [[ -f "$helper" ]] && (( 8#$(/usr/bin/stat -f '%Lp' "$helper") & 8#022 )); then
  print -u2 '登录组件文件权限异常，已停止。'
  exit 1
fi
# Re-checking out the same source must not replace a locally signed app.
digest="$(/usr/bin/shasum -a 256 < mac/Login.swift)"
digest="${digest%% *}"
if [[ ! -f "$helper" || ! -O "$helper" || ! -x "$helper" ||
      ! -f "$stamp" || ! -O "$stamp" || "$(<"$stamp")" != "$digest" ]]; then
  tmp="$(mktemp -d "$bin/build.XXXXXXXX")"
  trap 'rm -f "$tmp/qijing-login" "$tmp/source.sha256"; rmdir "$tmp"' EXIT
  /usr/bin/swiftc mac/Login.swift -o "$tmp/qijing-login"
  "$tmp/qijing-login" --self-test
  print -r -- "$digest" > "$tmp/source.sha256"
  mv -f "$tmp/qijing-login" "$helper"
  mv -f "$tmp/source.sha256" "$stamp"
fi
if [[ "$#" -eq 1 && "$1" == "--check" ]]; then
  "$helper" --self-test
  print '直连登录组件已就绪。未打开登录窗口。'
elif [[ "$#" -eq 1 && "$1" == "--logout" ]]; then
  "$helper" --logout
elif [[ "$#" -eq 1 && "$1" == "--check-entry" ]]; then
  "$helper" --check-entry
elif [[ "$#" -ne 0 ]]; then
  print -u2 '可选 --check、--check-entry 或 --logout。'
  exit 2
else
  node_bin=''
  for candidate in "$(command -v node || true)" '/Applications/ChatGPT.app/Contents/Resources/node' '/Applications/Codex.app/Contents/Resources/node' "$HOME/.local/bin/node" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "$candidate" ]] && "$candidate" -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1)' 2>/dev/null; then
      node_bin="$candidate"
      break
    fi
  done
  if [[ -z "$node_bin" ]]; then
    print -u2 '请先安装 Node 24 或更新版本。未启动扫码。'
    exit 1
  fi
  if "$node_bin" check-live.mjs --direct-only; then
    print '直连可用，无需重复扫码。'
    exit 0
  else
    result=$?
    if [[ "$result" -ne 3 ]]; then exit "$result"; fi
  fi
  print '新增登录可能会让最早登录的设备退出。请只确认一次。'
  "$helper"
  if ! "$node_bin" check-live.mjs --direct-only; then
    print -u2 '本机登录已保存，但 MCP 未能确认直连，请先检查连接，勿重复扫码。'
    exit 1
  fi
fi
