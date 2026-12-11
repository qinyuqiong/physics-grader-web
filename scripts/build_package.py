#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/build_package.py — 产出「双击即用」的分发目录

只做一件确定性的事：把**运行必需**的文件按白名单复制到 dist/，生成顶层双击入口、
包清单（含逐文件 sha256）与一页纸使用说明。不下载、不安装、不改系统。

用法：
  python scripts/build_package.py                    # → dist/物理作业批改-<版本>/
  python scripts/build_package.py --zip              # 额外产出 zip 与 sha256
  python scripts/build_package.py --runtime-dir DIR  # 附带便携 Python 运行时
  python scripts/build_package.py --out /tmp/x --version 0.11.0

白名单原则：**运行必需**才进包；tests/docs/scripts/.git/data/__pycache__ 一律不进。
凭据不进包：不含任何 Key。
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from datetime import datetime

APP_NAME = '物理作业批改'

# 运行必需：前端 + 判分纯逻辑 + 视图 + 适配层 + 自部署服务 + 启动器
INCLUDE_DIRS = ['styles', 'views', 'grader', 'adapters', 'ui', 'server', 'launcher']
INCLUDE_FILES = ['index.html', 'app.js', 'config.js', 'LICENSE', 'NOTICE']

# 明确不进包（即便将来出现在上述目录里）
EXCLUDE_NAMES = {'__pycache__', '.git', '.pytest_cache', 'node_modules', 'data', 'dist'}
EXCLUDE_SUFFIX = ('.pyc', '.pyo', '.log', '.tmp', '.db', '.db-wal', '.db-shm')

LAUNCH_VBS = '''Option Explicit
' 双击启动（无黑窗）。优先用包内运行时，否则用系统 pythonw
Dim fso, sh, base, py, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
base = fso.GetParentFolderName(WScript.ScriptFullName)
py = base & "\\runtime\\pythonw.exe"
If Not fso.FileExists(py) Then py = "pythonw.exe"
cmd = """" & py & """ """ & base & "\\launcher\\launch.py"""
sh.CurrentDirectory = base
sh.Run cmd, 0, False
'''

LAUNCH_CMD = '''@echo off
rem 双击启动（备用入口，杀软拦截脚本宿主时用它）
setlocal
set "BASE=%~dp0"
if exist "%BASE%runtime\\pythonw.exe" (
  start "" "%BASE%runtime\\pythonw.exe" "%BASE%launcher\\launch.py"
) else (
  start "" pythonw.exe "%BASE%launcher\\launch.py"
)
'''


# ---------------- 便携运行时 ----------------
RUNTIME_VERSION = '3.13.12'
RUNTIME_URL = 'https://www.python.org/ftp/python/{v}/python-{v}-embed-amd64.zip'
RUNTIME_SHA256 = {
    # 官方 CPython embeddable（amd64）字节级校验，防止被篡改或下到半截文件
    '3.13.12': '76f238f606250c87c6beac75dccd35ee99070a13490555936abb6cb64ecce3d0',
}


def fetch_runtime(version=RUNTIME_VERSION, cache_dir=None):
    """下载并解压便携 Python 运行时，返回解压目录（幂等：已存在且校验通过则复用）"""
    cache_dir = cache_dir or os.path.join(repo_root(), '.cache', 'runtime')
    os.makedirs(cache_dir, exist_ok=True)
    zip_path = os.path.join(cache_dir, 'python-%s-embed-amd64.zip' % version)
    want = RUNTIME_SHA256.get(version)

    def digest(path):
        h = hashlib.sha256()
        with open(path, 'rb') as f:
            for b in iter(lambda: f.read(65536), b''):
                h.update(b)
        return h.hexdigest()

    if not os.path.isfile(zip_path) or (want and digest(zip_path) != want):
        url = RUNTIME_URL.format(v=version)
        print('下载运行时：%s' % url)
        tmp = zip_path + '.part'
        with urllib.request.urlopen(url, timeout=180) as r, open(tmp, 'wb') as f:
            shutil.copyfileobj(r, f)
        got = digest(tmp)
        if want and got != want:
            os.remove(tmp)
            raise SystemExit('运行时校验失败：期望 %s，实际 %s' % (want, got))
        os.replace(tmp, zip_path)
        print('运行时 sha256：%s' % got)

    out_dir = os.path.join(cache_dir, 'py' + version.replace('.', ''))
    marker = os.path.join(out_dir, 'python.exe')
    if not os.path.isfile(marker):
        os.makedirs(out_dir, exist_ok=True)
        with zipfile.ZipFile(zip_path) as z:
            z.extractall(out_dir)
    if not os.path.isfile(marker):
        raise SystemExit('运行时解压失败：%s 不存在' % marker)
    return out_dir


def repo_root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def detect_version(explicit=None):
    if explicit:
        return explicit.lstrip('v')
    try:
        out = subprocess.run(['git', 'describe', '--tags', '--abbrev=0'],
                             cwd=repo_root(), capture_output=True, text=True, timeout=10)
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip().lstrip('v')
    except (OSError, subprocess.SubprocessError):
        pass
    return '0.0.0-dev'


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(65536), b''):
            h.update(block)
    return h.hexdigest()


def _excluded(name):
    return name in EXCLUDE_NAMES or name.lower().endswith(EXCLUDE_SUFFIX)


def collect_files(root):
    """返回 [(绝对路径, 包内相对路径)]，按相对路径排序（保证打包幂等）"""
    out = []

    def add(abs_path, rel):
        out.append((abs_path, rel.replace(os.sep, '/')))

    for f in INCLUDE_FILES:
        src = os.path.join(root, f)
        if os.path.isfile(src):
            add(src, f)

    for d in INCLUDE_DIRS:
        base = os.path.join(root, d)
        if not os.path.isdir(base):
            continue
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(n for n in dirnames if not _excluded(n))
            for name in sorted(filenames):
                if _excluded(name):
                    continue
                abs_path = os.path.join(dirpath, name)
                rel = os.path.relpath(abs_path, root)
                add(abs_path, rel)
    out.sort(key=lambda x: x[1])
    return out


def write_usage(path, version):
    text = '''物理作业批改（v%s）· 使用说明
========================================

一、怎么启动
  双击本目录下的「启动.vbs」。
  若杀毒软件拦截脚本宿主，改双击「启动.cmd」（会闪一下黑框，属正常）。

  首次启动会自动：
    · 在用户目录建数据目录（见「三、数据在哪」）
    · 选一个空闲端口起本地服务（默认 8731，被占用则自动往后找）
    · 打开浏览器进入界面

二、第一次使用
  1. 设置登录口令：程序没有出厂口令，首次打开网页会让你自己设一个（至少 8 位，仅本机可设）；
     如需由运维固定，可设置环境变量 GRADER_PASSWORD 后重启
  2. 设置：点右上角「设置」，填 LLM 端点、API Key、模型（例：https://api.openai.com/v1 / gpt-4o）
  3. 建任务：新建批改任务 → 传标准答案 → 逐位传学生作业 → 校验答案 → 开始判分

三、数据在哪（重要）
  数据不在本目录，而在用户目录下（启动器会在需要时创建）：
    Windows： %%APPDATA%%\\%s
    Linux/macOS： ~/.local/share/physics-grader 或 ~/Library/Application Support/%s
  接口里可在「设置 → 数据与备份」看到真实路径并一键复制。

  **备份 = 把这个目录整个复制走**（含数据库、作业图片、接口凭据）。
  换电脑时把它放回同一位置即可恢复。

四、升级
  用新版本的包覆盖本目录即可，数据目录不受影响。
  覆盖前建议先关掉正在运行的程序。

五、安全提醒
  · 数据目录含学生姓名与作业图片，以及 API Key，不要随手发给别人
  · 服务只监听本机 127.0.0.1，局域网内其它机器访问不到

六、出问题怎么办
  日志：数据目录下的 logs\\app.log（设置页也会显示路径）
  常见：提示"没有可用模型" → 设置页的 API Key 未填或无效
        端口被占 → 启动器会自动换端口，不会启动失败

七、版权与许可
  本软件原创代码以 Apache License 2.0 授权，Copyright 2026 yuqiong。
  本目录中的 LICENSE 为许可证全文，NOTICE 为版权与第三方组件声明。
  转载或再分发时请完整保留这两个文件，不得删除。
''' % (version, APP_NAME, APP_NAME)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(text)


def build(out_dir, version, runtime_dir=None, clean=True):
    root = repo_root()
    files = collect_files(root)
    if not any(rel == 'index.html' for _, rel in files):
        raise SystemExit('打包失败：index.html 未找到，检查脚本运行目录')

    if clean and os.path.isdir(out_dir):
        shutil.rmtree(out_dir, ignore_errors=True)
    os.makedirs(out_dir, exist_ok=True)

    entries = []
    for abs_path, rel in files:
        dst = os.path.join(out_dir, rel.replace('/', os.sep))
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(abs_path, dst)
        entries.append({'path': rel, 'bytes': os.path.getsize(dst), 'sha256': sha256_of(dst)})

    # 顶层双击入口
    for name, content in (('启动.vbs', LAUNCH_VBS), ('启动.cmd', LAUNCH_CMD)):
        p = os.path.join(out_dir, name)
        with open(p, 'w', encoding='utf-8-sig' if name.endswith('.cmd') else 'utf-8', newline='\r\n') as f:
            f.write(content)
        entries.append({'path': name, 'bytes': os.path.getsize(p), 'sha256': sha256_of(p)})

    # 运行时
    if runtime_dir:
        if not os.path.isdir(runtime_dir):
            raise SystemExit('运行时目录不存在：%s' % runtime_dir)
        dst = os.path.join(out_dir, 'runtime')
        shutil.copytree(runtime_dir, dst, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns('__pycache__', '*.pyc', '*.pdb', 'test*'))
        for dirpath, _, filenames in os.walk(dst):
            for name in sorted(filenames):
                abs_path = os.path.join(dirpath, name)
                rel = os.path.relpath(abs_path, out_dir).replace(os.sep, '/')
                entries.append({'path': rel, 'bytes': os.path.getsize(abs_path),
                                'sha256': sha256_of(abs_path)})

    write_usage(os.path.join(out_dir, '使用说明.txt'), version)
    entries.append({'path': '使用说明.txt',
                    'bytes': os.path.getsize(os.path.join(out_dir, '使用说明.txt')),
                    'sha256': sha256_of(os.path.join(out_dir, '使用说明.txt'))})

    entries.sort(key=lambda e: e['path'])
    manifest = {
        'name': APP_NAME,
        'version': version,
        'builtAt': datetime.now().isoformat(timespec='seconds'),
        'portable': bool(runtime_dir),
        'fileCount': len(entries),
        'totalBytes': sum(e['bytes'] for e in entries),
        'files': entries,
    }
    with open(os.path.join(out_dir, '包清单.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    return out_dir, manifest


def make_zip(out_dir, zip_path):
    with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as z:
        for dirpath, dirnames, filenames in os.walk(out_dir):
            dirnames.sort()
            for name in sorted(filenames):
                abs_path = os.path.join(dirpath, name)
                z.write(abs_path, os.path.relpath(abs_path, out_dir))
    digest = sha256_of(zip_path)
    with open(zip_path + '.sha256', 'w', encoding='utf-8') as f:
        f.write('%s  %s\n' % (digest, os.path.basename(zip_path)))
    return digest


def main(argv=None):
    ap = argparse.ArgumentParser(description='产出「双击即用」的分发目录')
    ap.add_argument('--out', default=None, help='输出目录（默认 dist/物理作业批改-<版本>）')
    ap.add_argument('--version', default=None, help='版本号（默认取 git tag）')
    ap.add_argument('--zip', action='store_true', help='额外打 zip 并写 sha256')
    ap.add_argument('--runtime-dir', default=None, help='便携 Python 运行时目录')
    ap.add_argument('--download-runtime', action='store_true',
                    help='下载官方 embeddable Python 并打入包内（离线可用）')
    ap.add_argument('--python-version', default=RUNTIME_VERSION, help='便携运行时版本')
    ap.add_argument('--no-clean', action='store_true', help='不清理已存在的输出目录')
    args = ap.parse_args(argv)

    version = detect_version(args.version)
    runtime_dir = args.runtime_dir
    if args.download_runtime:
        runtime_dir = fetch_runtime(args.python_version)
    out_dir = args.out or os.path.join(repo_root(), 'dist', '%s-%s' % (APP_NAME, version))
    out_dir, manifest = build(out_dir, version, runtime_dir, clean=not args.no_clean)

    print('产物目录：%s' % out_dir)
    print('文件数：%d　体积：%.2f MB　便携运行时：%s' % (
        manifest['fileCount'], manifest['totalBytes'] / 1024.0 / 1024.0,
        '是' if manifest['portable'] else '否'))
    if args.zip:
        zip_path = out_dir + '.zip'
        digest = make_zip(out_dir, zip_path)
        print('压缩包：%s（%.2f MB）' % (zip_path, os.path.getsize(zip_path) / 1024.0 / 1024.0))
        print('sha256：%s' % digest)
    return 0


if __name__ == '__main__':
    sys.exit(main())
