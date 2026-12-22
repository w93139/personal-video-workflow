#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS:/Applications/Codex.app/Contents/Resources"
fail() { print -u2 -- "$1"; exit 1; }
node_bin=''
for candidate in "$(command -v node || true)" '/Applications/ChatGPT.app/Contents/Resources/node' '/Applications/Codex.app/Contents/Resources/node' "$HOME/.local/bin/node" /opt/homebrew/bin/node /usr/local/bin/node; do
  if [[ -x "$candidate" ]] && "$candidate" -e 'if(Number(process.versions.node.split(".")[0])<24 || !require("node:sqlite").DatabaseSync)process.exit(1)' 2>/dev/null; then
    node_bin="$candidate"
    break
  fi
done
[[ -n "$node_bin" ]] || fail '请先安装自带 Node 24 或更新版本的桌面应用，或安装 Node 24 以上版本。'
[[ -f node_modules/@modelcontextprotocol/sdk/package.json && -f node_modules/zod/package.json ]] || fail '请在仓库根目录先运行 npm ci --ignore-scripts --no-audit --no-fund，再执行安装或检查。'
"$node_bin" verify.mjs
if [[ "$#" -gt 0 && "$1" == --check ]]; then exit 0; fi
command -v codex >/dev/null || fail '未找到 Codex。先安装并打开 Codex 桌面应用，再双击该文件。'
if ! command -v ego-browser >/dev/null; then
  print '请安装 ego lite 并完成首次设置，再双击本安装文件。无需同步旧电脑的浏览器数据。'
  open 'https://lite.ego.app/'
  exit 1
fi
"$node_bin" register.mjs
print '安装完成。请在 ego lite 登录奇镜，在 Codex 新对话中使用 GoodCase 和奇镜。'
if [[ "$#" -eq 0 || "$1" != --no-open ]]; then codex app "$PWD"; fi
