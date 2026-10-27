@echo off
rem scripts/ci.cmd — 提交前门禁（Windows 双击或 CI 调用；等价于 scripts/ci.bat）
rem 追加 --e2e 需要先安装 playwright
setlocal
cd /d "%~dp0.."

echo == 语法检查 ==
node --check app.js || exit /b 1
for %%f in (config.js adapters\*.js grader\*.js ui\*.js views\*.js) do (
  node --check "%%f" || exit /b 1
)
python -c "import ast,io;ast.parse(io.open('server/app.py',encoding='utf-8').read());print('python 语法 OK')" || exit /b 1

echo == 纯逻辑单测 ==
node tests/run_all.js || exit /b 1

echo == 服务端冒烟 ==
python tests/smoke_server.py || exit /b 1

if /I "%1"=="--e2e" (
  echo == 真实浏览器全链路 ==
  bash scripts/e2e.sh || exit /b 1
)

echo == 门禁通过 ==
