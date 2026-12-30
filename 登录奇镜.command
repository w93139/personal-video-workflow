#!/bin/zsh
set -eu
umask 077
cd "$(dirname "$0")"
bin="$HOME/Library/Application Support/QijingPersonal/bin"
mkdir -p "$bin"
helper="$bin/qijing-login"
if [[ ! -x "$helper" || mac/Login.swift -nt "$helper" ]]; then
  tmp="$(mktemp -d "$bin/build.XXXXXXXX")"
  trap 'rm -f "$tmp/qijing-login"; rmdir "$tmp"' EXIT
  /usr/bin/swiftc mac/Login.swift -o "$tmp/qijing-login"
  mv -f "$tmp/qijing-login" "$helper"
fi
if [[ "$#" -eq 1 && "$1" == "--check" ]]; then
  "$helper" --self-test
  print '直连登录组件已就绪。未打开登录窗口。'
elif [[ "$#" -eq 1 && "$1" == "--logout" ]]; then
  "$helper" --logout
elif [[ "$#" -ne 0 ]]; then
  print -u2 '可选 --check 或 --logout。'
  exit 2
else
  "$helper"
fi
