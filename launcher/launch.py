#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
launcher/launch.py — 桌面双击启动器（P5-1 / M1）

职责（只做这四件事，不掺业务逻辑）：
  1. 选端口：8731 起找首个空闲端口，避免"8731 被占就启动失败"
  2. 起服务：拉起 server/app.py，注入 PORT / HOST / GRADER_DATA_DIR，输出写日志文件
  3. 等就绪：轮询 /api/session，就绪后才开界面（避免白屏）
  4. 守生命周期：写 runtime.json 供"再次双击"复用；退出时清运行态、关子进程

设计约束：
  - 数据目录**必须在安装目录之外**（%APPDATA%），否则覆盖升级即丢数据
  - 子进程通过 GRADER_PARENT_PID 反向监护：启动器被强杀时服务自己退出（不留孤儿）
  - 零第三方依赖，仅标准库；Windows 下用 CREATE_NO_WINDOW 避免黑框

用法：
  python launcher/launch.py                 # 正常双击路径：起服务并打开浏览器
  python launcher/launch.py --no-browser     # 只起服务（自动化/调试）
  python launcher/launch.py --port 8800 --data-dir /tmp/g --force
"""
import argparse
import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
from datetime import datetime

APP_NAME = '物理作业批改'
DEFAULT_PORT = 8731
PORT_SCAN = 40           # 从 8731 起最多试 40 个端口
HOST = '127.0.0.1'
HEALTH_PATH = '/api/session'
CREATE_NO_WINDOW = 0x08000000 if os.name == 'nt' else 0


# ---------------- 路径 ----------------
def ensure_stdio():
    """pythonw 下 sys.stdout/stderr 为 None，print 会异常——统一兜底到空设备"""
    for name in ('stdout', 'stderr'):
        if getattr(sys, name) is None:
            setattr(sys, name, open(os.devnull, 'w', encoding='utf-8'))


def app_root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def server_path():
    return os.path.join(app_root(), 'server', 'app.py')


def resolve_data_dir():
    """数据目录：环境变量 > 平台用户目录。**永远不在安装目录内**（升级覆盖不丢数据）"""
    env = os.environ.get('GRADER_DATA_DIR')
    if env:
        return os.path.abspath(os.path.expanduser(env))
    if sys.platform == 'win32':
        base = os.environ.get('APPDATA') or os.path.expanduser('~')
        return os.path.join(base, APP_NAME)
    if sys.platform == 'darwin':
        return os.path.expanduser('~/Library/Application Support/' + APP_NAME)
    base = os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share')
    return os.path.join(base, 'physics-grader')


def python_exe():
    """便携包优先用自带运行时；否则用当前解释器"""
    bundled = os.path.join(app_root(), 'runtime', 'python.exe')
    if os.path.isfile(bundled):
        return bundled
    return sys.executable


# ---------------- 端口 ----------------
def is_port_free(port, host=HOST):
    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.settimeout(0.3)
    try:
        if probe.connect_ex((host, port)) == 0:
            return False
    finally:
        probe.close()
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    # Windows 上不要开 SO_REUSEADDR（会允许抢占他人端口），用独占语义
    if hasattr(socket, 'SO_EXCLUSIVEADDRUSE'):
        try:
            s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        except OSError:
            pass
    try:
        s.bind((host, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def pick_port(candidates, host=HOST):
    """返回首个空闲端口；全部被占则抛错（调用方给出可读提示）"""
    tried = []
    for p in candidates:
        tried.append(p)
        if is_port_free(p, host):
            return p
    raise RuntimeError('端口不可用：%d~%d 均被占用，请先关闭占用程序或加 --port 指定' %
                       (tried[0], tried[-1]))


# ---------------- 健康检查 ----------------
# 本机回环不得经过任何代理。
# urllib 默认读 http_proxy/HTTP_PROXY：用户机器上装了代理软件时，对 127.0.0.1 的请求
# 会被转给代理（返回 502），表现为「服务明明起来了却一直判未就绪、启动器等到超时」。
# Windows 上恰好因为系统 bypass 列表包含 127.0.0.1 而侥幸正常，但这是环境巧合，
# 换机器或 Linux 部署即失效。Node 侧 http.get 天然不读代理变量，这里必须对齐。
_NO_PROXY_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def health_ok(base_url, timeout=1.0):
    if not base_url:
        return False
    url = base_url.rstrip('/') + HEALTH_PATH
    try:
        with _NO_PROXY_OPENER.open(url, timeout=timeout) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError, ValueError):
        return False


def wait_healthy(base_url, timeout=15.0, interval=0.2):
    deadline = time.time() + timeout
    while time.time() < deadline:
        if health_ok(base_url):
            return True
        time.sleep(interval)
    return False


# ---------------- 运行态文件 ----------------
def write_runtime(path, info):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(info, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)


def read_runtime(path):
    try:
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (FileNotFoundError, ValueError, OSError):
        return None


def clear_runtime(path):
    try:
        os.remove(path)
    except FileNotFoundError:
        pass
    except OSError:
        pass


# ---------------- 子进程 ----------------
def instance_ready(info, wait_seconds=8.0):
    """运行态指向的实例是否可用（决定"再双击一次"是复用还是启动）

    - ready 且健康        → 复用（只开界面）
    - starting（另一实例正在启动）→ 短暂等待它就绪，**不能**自己另起一个服务
    - 陈旧记录 / 健康失败 → 视为不可用，由调用方重新启动

    starting 分支存在的理由：运行态在"服务已监听"之前就已落盘，此时 HTTP 尚未就绪。
    若第二个实例把它当作"没有实例"，会另选端口起第二个服务操作同一个 data_dir，
    两个进程并发写同一个 SQLite —— 这正是本函数要消灭的窗口。
    """
    info = info or {}
    url = info.get('url')
    if not url:
        return False
    if health_ok(url):
        return True
    if info.get('status') == 'starting':
        return wait_healthy(url, timeout=min(float(wait_seconds), 8.0), interval=0.3)
    return False


def build_env(base_env, port, data_dir):
    env = dict(base_env or {})
    env['PORT'] = str(port)
    # 不在这里固定 HOST：监听地址由服务端读设置决定（局域网开关）。
    # 外部若显式设置了 HOST，会经 dict(base_env) 继承下来，见下方说明。
    env['GRADER_DATA_DIR'] = data_dir
    env['PYTHONIOENCODING'] = 'utf-8'
    env['PYTHONUNBUFFERED'] = '1'
    env['GRADER_PARENT_PID'] = str(os.getpid())  # 服务反向监护：父死则自退
    return env


def build_server_cmd(python, server):
    return [python, server]


def _open_log(data_dir):
    logs = os.path.join(data_dir, 'logs')
    os.makedirs(logs, exist_ok=True)
    path = os.path.join(logs, 'app.log')
    # 简易滚动：超过 2MB 轮转一份
    try:
        if os.path.isfile(path) and os.path.getsize(path) > 2 * 1024 * 1024:
            backup = path + '.1'
            if os.path.exists(backup):
                os.remove(backup)
            os.replace(path, backup)
    except OSError:
        pass
    return open(path, 'ab'), path


def _tail(path, lines=15):
    try:
        with open(path, 'rb') as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - 8000))
            text = f.read().decode('utf-8', 'replace')
        return '\n'.join(text.strip().splitlines()[-lines:])
    except OSError:
        return ''


def stop_child(proc, grace=5.0):
    """先礼后兵：terminate → 等待 → kill"""
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
    except OSError:
        return
    deadline = time.time() + grace
    while time.time() < deadline:
        if proc.poll() is not None:
            return
        time.sleep(0.1)
    try:
        proc.kill()
    except OSError:
        pass
    try:
        proc.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass


# ---------------- 主流程 ----------------
def parse_args(argv=None):
    ap = argparse.ArgumentParser(prog='launch', add_help=True)
    ap.add_argument('--port', type=int, default=DEFAULT_PORT, help='首选端口（默认 8731）')
    ap.add_argument('--data-dir', default=None, help='数据目录（默认平台用户目录）')
    ap.add_argument('--no-browser', action='store_true', help='不打开浏览器')
    ap.add_argument('--force', action='store_true', help='忽略已在运行的实例，强制新起一个')
    ap.add_argument('--wait', type=float, default=20.0, help='等待服务就绪的秒数')
    return ap.parse_args(argv)


def main(argv=None):
    ensure_stdio()
    args = parse_args(argv)
    data_dir = args.data_dir or resolve_data_dir()
    os.makedirs(data_dir, exist_ok=True)
    runtime = os.path.join(data_dir, 'runtime.json')

    # 已在跑 → 直接开界面（"再双击一次"应该只是聚焦，不是再起一个服务）
    if not args.force:
        info = read_runtime(runtime)
        if info and instance_ready(info, args.wait):
            print('已在运行：' + info['url'])
            if not args.no_browser:
                webbrowser.open(info['url'])
            return 0

    try:
        port = pick_port(range(args.port, args.port + PORT_SCAN))
    except RuntimeError as e:
        print('[错误] ' + str(e))
        return 2

    base_url = 'http://%s:%d/' % (HOST, port)
    log_fp, log_path = _open_log(data_dir)
    env = build_env(os.environ, port, data_dir)
    flags = CREATE_NO_WINDOW if os.name == 'nt' else 0
    try:
        proc = subprocess.Popen(
            build_server_cmd(python_exe(), server_path()),
            cwd=app_root(), env=env, stdout=log_fp, stderr=subprocess.STDOUT,
            creationflags=flags)
    except OSError as e:
        log_fp.close()
        print('[错误] 无法启动服务：%s' % e)
        return 3

    try:
        # 两阶段写运行态：先落 starting 占位，再等探活，就绪后转 ready。
        # 顺序不能反——若等 wait_healthy 通过后才写，则在"服务已监听、文件未写"的窗口里，
        # 连点两下的第二个实例读不到运行态 → 另选端口 → 第二个服务并发操作同一个 SQLite。
        runtime_info = {
            'port': port, 'pid': proc.pid, 'url': base_url,
            'started_at': datetime.now().isoformat(timespec='seconds'),
            'data_dir': data_dir, 'app_root': app_root(),
        }
        write_runtime(runtime, dict(runtime_info, status='starting'))
        if not wait_healthy(base_url, timeout=args.wait):
            print('[错误] 服务未在 %.0f 秒内就绪，日志末尾：\n%s' % (args.wait, _tail(log_path)))
            stop_child(proc)
            return 4
        write_runtime(runtime, dict(runtime_info, status='ready'))
        print('服务已就绪：' + base_url)
        if not args.no_browser:
            webbrowser.open(base_url)
        # 守护：子进程死 → 退出；Ctrl+C/终止 → 关子进程
        while proc.poll() is None:
            time.sleep(0.3)
        return 0
    except KeyboardInterrupt:
        return 0
    finally:
        stop_child(proc)
        clear_runtime(runtime)
        log_fp.close()


if __name__ == '__main__':
    sys.exit(main())
