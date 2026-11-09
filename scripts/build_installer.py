#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/build_installer.py — 打 Windows 安装包（向导 + 桌面快捷方式）

产出：
  dist-installer/物理作业批改-<版本>-安装包.exe    双击进向导，装完桌面出现图标
  dist-installer/物理作业批改-<版本>-安装包.exe.sha256
  dist-installer/build-installer.json              本次构建清单（体积/哈希/来源目录）

与 scripts/build_desktop.py 的分工：
  build_desktop.py  产出「解压即用」的应用目录（exe + resources + 便携 Python）
  本脚本            只做一层封装：把那个目录塞进 NSIS 安装包，不重复打包逻辑
  因此 install 出来的程序和绿色版内容完全一致，只是多了向导、快捷方式与卸载入口。

用法：
  python scripts/build_installer.py --reuse        # 复用已有应用目录，只打安装包（最快）
  python scripts/build_installer.py                # 先重打应用目录，再打安装包
  python scripts/build_installer.py --product <目录>   # 指定现成的应用目录
  python scripts/build_installer.py --version 0.13.3   # 覆盖版本号（默认取 electron/package.json）

依赖：electron/ 下已安装 electron-builder（npm i 已在仓库 lock 中固定）。
首次运行会从镜像下载 NSIS 二进制（约 2MB），之后复用本地缓存。
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

APP_NAME = '物理作业批改'
ELECTRON_DIR = os.path.join(ROOT, 'electron')
BUILDER_CLI = os.path.join(ELECTRON_DIR, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')
DEFAULT_APP_OUT = os.path.join(ROOT, 'dist-desktop')
DEFAULT_INSTALLER_OUT = os.path.join(ROOT, 'dist-installer')

# NSIS 二进制默认走国内镜像：直连 GitHub 在本机常年因代理证书链失败
DEFAULT_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'


def log(msg):
    print(msg, flush=True)


def detect_version(explicit=None):
    if explicit:
        return explicit
    with open(os.path.join(ELECTRON_DIR, 'package.json'), encoding='utf-8') as f:
        return json.load(f)['version']


def find_product(app_out):
    """从 build_desktop.py 的输出目录里定位应用目录（packager 命名带平台后缀）"""
    if not os.path.isdir(app_out):
        return None
    cands = [os.path.join(app_out, n) for n in sorted(os.listdir(app_out))
             if n.endswith('win32-x64') and os.path.isdir(os.path.join(app_out, n))]
    if not cands:
        return None
    # 多个产品目录时取最新修改的那个，避免拿到历史残留
    return max(cands, key=lambda p: os.path.getmtime(p))


def validate_product(product):
    """应用目录必须是完整的 Electron 产物，否则打出来的包装了也启动不了"""
    checks = {
        '主程序': os.path.join(product, APP_NAME + '.exe'),
        'app.asar': os.path.join(product, 'resources', 'app.asar'),
        '后端 server/app.py': os.path.join(product, 'resources', 'app-backend', 'server', 'app.py'),
        '便携运行时 python.exe': os.path.join(product, 'resources', 'runtime', 'python.exe'),
    }
    missing = [k for k, v in checks.items() if not os.path.exists(v)]
    if missing:
        raise SystemExit(
            '应用目录不完整（%s），缺少：%s\n'
            '先执行 python scripts/build_desktop.py 重新打包，或改用 --reuse 指向正确目录。'
            % (product, '、'.join(missing)))
    return checks


def ensure_builder():
    if not os.path.isfile(BUILDER_CLI):
        raise SystemExit(
            '未找到 electron-builder：%s\n'
            '在 electron/ 目录执行：npm install' % BUILDER_CLI)


def node_exe():
    return os.environ.get('NODE') or 'node'


def run(cmd, cwd, env=None, label=''):
    if label:
        log('执行：%s' % label)
    r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    if r.returncode != 0:
        tail = '\n'.join([x for x in (r.stdout or '').splitlines()[-25:] +
                          (r.stderr or '').splitlines()[-25:] if x.strip()])
        raise SystemExit('失败（退出码 %d）：%s\n%s' % (r.returncode, label or cmd[0], tail))
    return r.stdout


def build_app(app_out, version):
    """调既有打链路产出应用目录（复用 build_desktop.py，不复制其逻辑）"""
    log('1/3 打应用目录（build_desktop.py）…')
    cmd = [sys.executable, os.path.join(HERE, 'build_desktop.py'), '--out', app_out]
    if version:
        cmd += ['--version', version]
    run(cmd, cwd=ROOT, label='python scripts/build_desktop.py --out %s' % app_out)
    product = find_product(app_out)
    if not product:
        raise SystemExit('build_desktop.py 已结束，但 %s 下没有 *win32-x64 产物' % app_out)
    return product


def build_installer(product, version, out_dir):
    """把应用目录包成 NSIS 安装包"""
    log('2/3 打安装包（electron-builder --prepackaged）…')
    os.makedirs(out_dir, exist_ok=True)
    env = dict(os.environ)
    env.setdefault('ELECTRON_BUILDER_BINARIES_MIRROR', DEFAULT_MIRROR)
    cmd = [
        node_exe(), BUILDER_CLI,
        '--prepackaged', os.path.abspath(product),
        '--win', 'nsis',
        '--config', 'builder.yml',
        '-c.extraMetadata.version=%s' % version,
        '-c.directories.output=%s' % os.path.abspath(out_dir),
        '--publish', 'never',
    ]
    out = run(cmd, cwd=ELECTRON_DIR, env=env, label='electron-builder（NSIS）')
    for line in out.splitlines():
        if 'building' in line or 'artifact' in line:
            log('    ' + line.strip())
    return find_artifact(out_dir, version)


def find_artifact(out_dir, version):
    """定位安装包：排除卸载器中间产物与 electron-builder 的调试文件"""
    exact = os.path.join(out_dir, '%s-%s-安装包.exe' % (APP_NAME, version))
    if os.path.isfile(exact):
        return exact
    cands = [os.path.join(out_dir, n) for n in sorted(os.listdir(out_dir))
             if n.endswith('.exe') and 'uninstaller' not in n.lower() and APP_NAME in n]
    if not cands:
        raise SystemExit('未找到安装包产物（%s 下无 *安装包.exe）' % out_dir)
    return max(cands, key=os.path.getmtime)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(65536), b''):
            h.update(block)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--version', default=None, help='覆盖版本号（默认取 electron/package.json）')
    ap.add_argument('--product', default=None, help='现成的应用目录（指定后不再重新打包）')
    ap.add_argument('--app-out', default=DEFAULT_APP_OUT, help='应用目录的输出根（默认 dist-desktop）')
    ap.add_argument('--out', default=DEFAULT_INSTALLER_OUT, help='安装包输出目录（默认 dist-installer）')
    ap.add_argument('--reuse', action='store_true', help='复用已有应用目录，只打安装包')
    args = ap.parse_args()

    ensure_builder()
    version = detect_version(args.version)
    out_dir = os.path.abspath(args.out)

    if args.product:
        product = os.path.abspath(args.product)
        log('1/3 使用指定应用目录：%s' % product)
    elif args.reuse:
        product = find_product(os.path.abspath(args.app_out))
        if not product:
            raise SystemExit('--reuse 失败：%s 下没有可用产物，去掉 --reuse 现场打一次'
                             % os.path.abspath(args.app_out))
        log('1/3 复用应用目录：%s' % product)
    else:
        product = build_app(os.path.abspath(args.app_out), version)

    validate_product(product)
    app_mb = round(sum(os.path.getsize(os.path.join(dp, f))
                       for dp, _, fs in os.walk(product) for f in fs) / 1048576.0, 1)
    log('    应用目录 %.1f MB' % app_mb)

    setup = build_installer(product, version, out_dir)
    size_mb = round(os.path.getsize(setup) / 1048576.0, 2)
    digest = sha256_of(setup)
    with open(setup + '.sha256', 'w', encoding='utf-8') as f:
        f.write('%s  %s\n' % (digest, os.path.basename(setup)))

    log('3/3 校验产物 …')
    log('    %s（%.1f MB）' % (setup, size_mb))
    log('    sha256 %s' % digest)

    plan = {
        'version': version,
        'installer': setup,
        'installerMB': size_mb,
        'sha256': digest,
        'appDir': product,
        'appMB': app_mb,
        'artifactName': os.path.basename(setup),
        'desktopShortcut': APP_NAME,
    }
    with open(os.path.join(out_dir, 'build-installer.json'), 'w', encoding='utf-8') as f:
        json.dump(plan, f, ensure_ascii=False, indent=2)
    log(json.dumps(plan, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
