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
if command -v swiftc >/dev/null && xcode-select -p >/dev/null 2>&1; then
  /bin/zsh 登录奇镜.command --check
  "$node_bin" --input-type=module -e "import {checkLoginPipe} from './lib/session.mjs'; if(!checkLoginPipe()) throw Error('登录组件通信检查失败。')"
elif [[ "${1:-}" != --check ]] && ! command -v aside >/dev/null; then
  fail '请安装 Xcode 命令行工具以启用直连，或安装 Aside 作为备用。'
fi
if [[ "$#" -gt 0 && "$1" == --check ]]; then exit 0; fi
command -v codex >/dev/null || fail '未找到 Codex。先安装并打开 Codex 桌面应用，再双击该文件。'
"$node_bin" register.mjs
print '安装完成。双击「登录奇镜.command」扫码直连。备用通道及画布实显验收需在 Aside 登录奇镜。'
if [[ "$#" -eq 0 || "$1" != --no-open ]]; then codex app "$PWD"; fi
