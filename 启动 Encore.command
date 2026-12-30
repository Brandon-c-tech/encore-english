#!/bin/zsh -l
cd "${0:A:h}" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then echo "请先安装 Node.js 22.13 或以上版本"; read -k 1; exit 1; fi
# Use the same shell environment for checking the profile and launching the app.
if [[ -z "${OPENAI_API_KEY:-}" && -z "${ENCORE_SHELL_READY:-}" ]]; then
  export ENCORE_SHELL_READY=1
  exec /bin/zsh -lic 'cd "$1" && exec /bin/zsh "./启动 Encore.command"' encore "$PWD"
fi
info=$(node server.mjs --launch-info) || exit 1
read -r port packMode <<< "$info"
url="http://127.0.0.1:$port"
check_encore_running(){
  local result
  result=$(curl -fsS --max-time 1 "$url/api/health" 2>/dev/null) || return 1
  [[ "$result" == *'"app":"Encore"'* && "$result" == *"\"packMode\":\"$packMode\""* ]]
}
open_encore_studio(){ open -a "Google Chrome" "$url/" 2>/dev/null || open "$url/"; }
if check_encore_running; then open_encore_studio; exit 0; fi
if curl -s --max-time 1 "$url/api/health" >/dev/null 2>&1; then
  echo "端口 $port 正在使用。请先关闭原服务，或运行 npm run demo 单独打开示例。"
  exit 1
fi
(for attempt in {1..60}; do if check_encore_running; then open_encore_studio; break; fi; sleep .15; done) &
exec node server.mjs
