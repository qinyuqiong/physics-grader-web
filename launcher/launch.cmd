@echo off
rem launcher/launch.cmd — 备用双击入口（当杀软拦截 .vbs 时用它）
rem 用 start 分离启动，控制台窗口一闪即关；优先用便携包自带运行时
setlocal
set "BASE=%~dp0"
if exist "%BASE%..\runtime\pythonw.exe" (
  start "" "%BASE%..\runtime\pythonw.exe" "%BASE%launch.py"
) else (
  start "" pythonw.exe "%BASE%launch.py"
)
