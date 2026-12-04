#!/usr/bin/env bash
# scripts/ci.sh — 提交前门禁（零依赖，Git Bash / Linux / macOS 通用）
#
#   ./scripts/ci.sh          # 语法检查 + 纯逻辑单测 + 服务端冒烟（约 10s）
#   ./scripts/ci.sh --e2e    # 追加真实浏览器全链路（需 playwright + chromium，约 60s）
#
# 环境变量：
#   PYTHON=python3   指定解释器（Windows 默认 python）
set -euo pipefail
cd "$(dirname "$0")/.."

PY=${PYTHON:-python}
NODE=${NODE:-node}
WITH_E2E=0
[ "${1:-}" = "--e2e" ] && WITH_E2E=1

step() { printf '\n\033[1m== %s ==\033[0m\n' "$1"; }

# 最便宜的闸门放最前面：一旦 .gitignore 漏了数据/凭据，后面跑再多测试也没意义
step "忽略规则（数据/凭据/构建产物不得入库）"
"$PY" tests/test_gitignore.py

step "语法检查（前端 + 服务端）"
for f in app.js config.js adapters/*.js grader/*.js ui/*.js views/*.js electron/*.js tests/*.js tests/e2e/*.js scripts/*.js; do
  "$NODE" --check "$f"
done
"$PY" - <<'PY'
import ast, io, glob
for f in ['server/app.py'] + glob.glob('launcher/*.py') + glob.glob('tests/*.py'):
    ast.parse(io.open(f, encoding='utf-8').read())
print('python 语法 OK')
PY

step "纯逻辑单测（grader/* + 脚本图）"
"$NODE" tests/run_all.js

step "服务端冒烟（真实 HTTP + SQLite）"
"$PY" tests/smoke_server.py

step "局域网访问与口令（开关/改口令/哈希存储）"
"$PY" tests/test_lan.py

step "启动器（端口/探活/运行态/端到端启停）"
"$PY" tests/test_launcher.py

step "打包产物（完整性/边界/清单校验/幂等）"
"$PY" tests/test_package.py

step "Electron 契约（端口/健康/数据目录，Python 与 JS 同规格）"
"$NODE" tests/electron_contract.js

step "Electron 静态契约（安全默认/进程生命周期/产物）"
"$PY" tests/test_electron.py

step "安装包契约（向导/桌面快捷方式/卸载不删数据）"
"$PY" tests/test_installer.py

if [ "$WITH_E2E" = "1" ]; then
  step "真实浏览器全链路（Playwright）"
  ./scripts/e2e.sh
fi

step "门禁通过"
