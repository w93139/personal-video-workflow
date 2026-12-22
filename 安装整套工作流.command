#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH:/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS:/Applications/Codex.app/Contents/Resources"
mode=${1:---all}
case "$mode" in
  --all|--local|--mcp)
    command -v npm >/dev/null || { print -u2 '需要 Node 24+ 和 npm。'; exit 1; }
    node -e 'if (Number(process.versions.node.split(".")[0])<24) throw Error("需要 Node 24+")'
    npm ci --ignore-scripts --no-audit --no-fund
    ;;
esac
case "$mode" in
  --check|--local|--all) ;;
  --mcp) exec /bin/zsh 安装到这台Mac.command --no-open ;;
  *) print -u2 '可选 --check、--local、--mcp、--all'; exit 2 ;;
esac
/bin/zsh 安装到这台Mac.command --check
missing=()
for tool in git node npm ffmpeg ffprobe swift python3.12; do
  if ! command -v "$tool" >/dev/null; then missing+=("$tool"); fi
done
if [[ "$mode" == --all || "$mode" == --check ]]; then
  for tool in codex ego-browser; do
    if ! command -v "$tool" >/dev/null; then missing+=("$tool"); fi
  done
fi
if (( ${#missing} )); then print -u2 "缺少 $missing，请看《换机先读.md》。"; exit 1; fi
node -e 'if (Number(process.versions.node.split(".")[0])<24) throw Error("请将 Node 24+ 放在 PATH 首位")'
xcode-select -p >/dev/null
python3.12 -I mac/restore.py "$mode"
if [[ "$mode" == --all ]]; then /bin/zsh 安装到这台Mac.command --no-open; fi
