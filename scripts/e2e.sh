#!/usr/bin/env bash
# scripts/e2e.sh — 真实浏览器全链路（mock LLM + 真实 server/app.py + Playwright）
#
# 前置：npm i playwright && npx playwright install chromium
#       （若 playwright 装在非项目目录，用 NODE_PATH 指向其 node_modules）
#
# 覆盖：登录 → 4 步向导（旋转/删除）→ 提交 → 详情 → 闸门（通过/不通过/确认框取消/重验）
#       → 判分（并发/进度/刷新恢复/续判）→ 复核改分与姓名确认 → 定稿 → 学情报告（数字/导出/打印）
#
# 环境变量：E2E_PORT（默认 8731）、E2E_MOCK_PORT（8812）、E2E_PASSWORD、
#           E2E_DIR（工作目录，默认临时目录）、E2E_KEEP=1（保留工作目录与截图）
set -euo pipefail
cd "$(dirname "$0")/.."

NODE=${NODE:-node}
PY=${PYTHON:-python}
PORT=${E2E_PORT:-8741}   # 避开本地常用 8731，避免与正在调试的服务抢端口
MOCK_PORT=${E2E_MOCK_PORT:-8822}
PASSWORD=${E2E_PASSWORD:-e2e-pass}
WORK=${E2E_DIR:-$(mktemp -d)}
KEEP=${E2E_KEEP:-0}

mkdir -p "$WORK"
"$NODE" tests/e2e/fixtures.js "$WORK" >/dev/null

MOCK_PID=""
SRV_PID=""
cleanup() {
  [ -n "$SRV_PID" ] && kill "$SRV_PID" 2>/dev/null || true
  [ -n "$MOCK_PID" ] && kill "$MOCK_PID" 2>/dev/null || true
  if [ "$KEEP" = "1" ]; then
    echo "工作目录保留：$WORK"
  else
    # 部分沙箱/受限环境会拒绝删除带盘符前缀的临时路径，不能因此让门禁失败
    rm -rf "$WORK" 2>/dev/null || echo "（未能自动清理，可手工删除：$WORK）"
  fi
}
trap cleanup EXIT

wait_http() { # url, 次数
  local url=$1 n=${2:-40}
  for _ in $(seq 1 "$n"); do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then return 0; fi
    sleep 0.25
  done
  echo "等待服务超时：$url" >&2
  return 1
}

echo "· 启动 mock LLM :$MOCK_PORT"
MOCK_PORT=$MOCK_PORT "$NODE" tests/e2e/mock_llm.js &
MOCK_PID=$!
wait_http "http://127.0.0.1:$MOCK_PORT/mock/config" 20 || {
  # mock 只接受 POST，GET 返回 404 也算「端口已开」
  sleep 0.5
}

echo "· 启动批改服务 :$PORT（数据目录 $WORK/data）"
GRADER_PASSWORD=$PASSWORD \
OPENAI_BASE="http://127.0.0.1:$MOCK_PORT/v1" \
OPENAI_API_KEY=sk-mock \
OPENAI_MODEL=mock-model \
PORT=$PORT HOST=127.0.0.1 GRADER_DATA_DIR="$WORK/data" \
  "$PY" server/app.py &
SRV_PID=$!
wait_http "http://127.0.0.1:$PORT/"

echo "· 运行 UI 全链路测试"
E2E_BASE="http://127.0.0.1:$PORT" \
E2E_MOCK="http://127.0.0.1:$MOCK_PORT" \
E2E_DIR="$WORK" E2E_PASSWORD="$PASSWORD" \
  "$NODE" tests/e2e/ui_flow.js
