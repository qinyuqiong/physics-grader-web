#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_launcher.py — 启动器单元 + 端到端测试（P5-1 M1，stdlib 零依赖）

覆盖：
  1. is_port_free / pick_port：占用端口跳过、全占时明确报错
  2. resolve_data_dir：环境变量覆盖、平台默认目录（不写进安装目录）
  3. runtime.json：写入/读取/清除
  4. build_env：PORT / HOST / GRADER_DATA_DIR 注入，且继承外部变量
  5. wait_healthy：死端口快速返回 False
  6. 端到端：真实拉起 launch.py → 服务健康 → 终止启动器 → 端口关闭 + runtime.json 清理

运行：python tests/test_launcher.py   （预期：全部通过，退出码 0）
"""
import importlib.util
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
LAUNCH = os.path.join(APP, 'launcher', 'launch.py')
SERVER = os.path.join(APP, 'server', 'app.py')


def load_launcher():
    """按路径加载 launcher/launch.py（它不是包，不能直接 import）"""
    spec = importlib.util.spec_from_file_location('grader_launch', LAUNCH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(('127.0.0.1', 0))
    port = s.getsockname()[1]
    s.close()
    return port


def bind_busy(port):
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(('127.0.0.1', port))
    s.listen(1)
    return s


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.L = load_launcher()

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='grader-launch-')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)


class PortTest(Base):
    """端口探测：双击时不该因为 8731 被占就启动失败"""

    def test_is_port_free_false_when_listening(self):
        port = free_port()
        s = bind_busy(port)
        try:
            self.assertFalse(self.L.is_port_free(port))
        finally:
            s.close()
        self.assertTrue(self.L.is_port_free(port))

    def test_pick_port_skips_busy(self):
        busy = free_port()
        s = bind_busy(busy)
        try:
            free = self.L.pick_port([busy, busy + 1, busy + 2])
            self.assertNotEqual(free, busy)
            self.assertIn(free, [busy + 1, busy + 2])
        finally:
            s.close()

    def test_pick_port_all_busy_raises(self):
        port = free_port()
        s = bind_busy(port)
        try:
            with self.assertRaises(RuntimeError) as ctx:
                self.L.pick_port([port])
            self.assertIn('端口', str(ctx.exception))
        finally:
            s.close()


class DataDirTest(Base):
    """数据目录必须在包外，且允许环境变量覆盖"""

    def test_env_override_wins(self):
        target = os.path.join(self.tmp, 'mydata')
        old = os.environ.get('GRADER_DATA_DIR')
        os.environ['GRADER_DATA_DIR'] = target
        try:
            self.assertEqual(os.path.abspath(self.L.resolve_data_dir()), os.path.abspath(target))
        finally:
            if old is None:
                os.environ.pop('GRADER_DATA_DIR', None)
            else:
                os.environ['GRADER_DATA_DIR'] = old

    def test_platform_default_not_inside_app_dir(self):
        old = os.environ.pop('GRADER_DATA_DIR', None)
        try:
            d = self.L.resolve_data_dir()
        finally:
            if old is not None:
                os.environ['GRADER_DATA_DIR'] = old
        self.assertTrue(os.path.isabs(d), d)
        self.assertFalse(os.path.abspath(d).startswith(os.path.abspath(APP) + os.sep), d)
        if sys.platform == 'win32':
            self.assertTrue(d.endswith('物理作业批改'), d)


class RuntimeFileTest(Base):
    """运行态文件：让"再双击一次"能复用已在跑的实例"""

    def test_roundtrip_and_clear(self):
        path = os.path.join(self.tmp, 'runtime.json')
        info = {'port': 9123, 'pid': 4242, 'url': 'http://127.0.0.1:9123/', 'started_at': '2026-10-28T10:00:00'}
        self.L.write_runtime(path, info)
        self.assertTrue(os.path.isfile(path))
        got = self.L.read_runtime(path)
        self.assertEqual(got['port'], 9123)
        self.assertEqual(got['pid'], 4242)
        self.assertEqual(got['url'], 'http://127.0.0.1:9123/')
        self.L.clear_runtime(path)
        self.assertFalse(os.path.exists(path))
        self.assertIsNone(self.L.read_runtime(path))


class EnvTest(Base):
    """子进程环境：端口/地址/数据目录全部显式注入，不依赖用户环境"""

    def test_build_env_injects(self):
        base = {'EXISTING': 'keep-me'}
        env = self.L.build_env(base, 8811, self.tmp)
        self.assertEqual(env['PORT'], '8811')
        # HOST 不再由启动器注入：监听地址交给服务端按设置决定
        self.assertNotIn('HOST', env, '启动器不应固定 HOST，否则局域网开关永不生效')
        self.assertEqual(env['GRADER_DATA_DIR'], self.tmp)
        self.assertEqual(env['EXISTING'], 'keep-me')
        self.assertEqual(env['PYTHONIOENCODING'], 'utf-8')

    def test_server_cmd_uses_runtime_python_when_present(self):
        cmd = self.L.build_server_cmd('/usr/bin/python3', SERVER)
        self.assertEqual(cmd, ['/usr/bin/python3', SERVER])


class HealthTest(Base):
    """探活：死端口必须快速失败，不能把双击卡成"无响应"""

    def test_wait_healthy_false_on_dead_port(self):
        port = free_port()
        t0 = time.time()
        ok = self.L.wait_healthy('http://127.0.0.1:%d' % port, timeout=1.0, interval=0.1)
        cost = time.time() - t0
        self.assertFalse(ok)
        self.assertLess(cost, 3.0, '死端口探活耗时 %.1fs 过长' % cost)


class EndToEndTest(Base):
    """真实拉起 → 探活 → 终止 → 端口释放 + 运行态清理"""

    def test_launch_and_shutdown(self):
        port = free_port()
        data_dir = os.path.join(self.tmp, 'data')
        runtime = os.path.join(data_dir, 'runtime.json')
        env = dict(os.environ)
        env['GRADER_PASSWORD'] = 'launch-test'
        env['OPENAI_API_KEY'] = ''            # 无 Key 也能启动（只是判分不可用）
        proc = subprocess.Popen(
            [sys.executable, LAUNCH, '--port', str(port), '--data-dir', data_dir, '--no-browser'],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            ok = self.L.wait_healthy('http://127.0.0.1:%d' % port, timeout=20.0, interval=0.2)
            self.assertTrue(ok, '服务未在 20s 内健康')
            info = self.L.read_runtime(runtime)
            self.assertIsNotNone(info, '未写 runtime.json')
            self.assertEqual(info['port'], port)
            self.assertEqual(info['url'], 'http://127.0.0.1:%d/' % port)
            # 首页可访问
            with urllib.request.urlopen('http://127.0.0.1:%d/' % port, timeout=5) as r:
                self.assertEqual(r.status, 200)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        # 终止后：端口释放 + 运行态清理
        deadline = time.time() + 6
        while time.time() < deadline and not self.L.is_port_free(port):
            time.sleep(0.2)
        self.assertTrue(self.L.is_port_free(port), '启动器退出后端口 %d 仍被占用（子进程未清理）' % port)
        self.assertFalse(os.path.exists(runtime), '启动器退出后 runtime.json 未清理')


class ReuseTest(Base):
    """再双击一次：应复用已在跑的实例，而不是再起一个服务（避免端口堆积与数据竞争）"""

    def test_second_launch_reuses_running_instance(self):
        port = free_port()
        data_dir = os.path.join(self.tmp, 'data')
        runtime = os.path.join(data_dir, 'runtime.json')
        env = dict(os.environ)
        env['GRADER_PASSWORD'] = 'launch-test'
        env['OPENAI_API_KEY'] = ''
        first = subprocess.Popen(
            [sys.executable, LAUNCH, '--port', str(port), '--data-dir', data_dir, '--no-browser'],
            env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        try:
            self.assertTrue(self.L.wait_healthy('http://127.0.0.1:%d' % port, timeout=20.0, interval=0.2))
            # 服务可访问 ≠ 运行态已落盘：轮询等待，不用时序巧合做断言
            info1 = None
            deadline = time.time() + 10.0
            while time.time() < deadline and not info1:
                info1 = self.L.read_runtime(runtime)
                if not info1:
                    time.sleep(0.1)
            self.assertIsNotNone(info1, '服务已就绪但 runtime.json 10s 内仍未出现')
            t0 = time.time()
            second = subprocess.run(
                [sys.executable, LAUNCH, '--port', str(port), '--data-dir', data_dir, '--no-browser'],
                env=env, capture_output=True, timeout=30, text=True, encoding='utf-8', errors='replace')
            cost = time.time() - t0
            self.assertEqual(second.returncode, 0, second.stdout + second.stderr)
            self.assertIn('已在运行', (second.stdout or '') + (second.stderr or ''))
            self.assertLess(cost, 10.0, '复用路径耗时 %.1fs，像是又起了一个服务' % cost)
            info2 = self.L.read_runtime(runtime)
            self.assertEqual(info2['pid'], info1['pid'], '复用时应保持同一个服务进程')
        finally:
            first.terminate()
            try:
                first.wait(timeout=10)
            except subprocess.TimeoutExpired:
                first.kill()


class RuntimeOrderTest(Base):
    """运行态必须在"服务就绪"之前落盘——否则连点两下会起两个服务操作同一个数据库"""

    def test_runtime_written_before_health_wait(self):
        """静态断言：首次 write_runtime 调用必须早于 wait_healthy 调用

        语义：runtime.json 是「有人正在使用这个数据目录」的唯一信号。
        若等 wait_healthy 通过后才写，则"服务已监听、文件未写入"的窗口里，
        第二个实例会读不到文件 → 另选端口 → 起第二个服务 → 同一 SQLite 并发写入。
        """
        with open(LAUNCH, encoding='utf-8') as f:
            src = f.read()
        # 只在 main() 内比较：函数定义处也含 'wait_healthy(base_url'，全局 find 会误命中定义
        main_src = src[src.index('def main('):]
        i_write = main_src.find('write_runtime(runtime,')
        i_wait = main_src.find('wait_healthy(base_url')
        self.assertGreater(i_write, -1, '源码中未找到 write_runtime(runtime, 调用')
        self.assertGreater(i_wait, -1, '源码中未找到 wait_healthy(base_url 调用')
        self.assertLess(i_write, i_wait,
                        '运行态写入早于探活：应先把"正在启动"落盘，再等健康检查')

    def test_status_goes_starting_then_ready(self):
        """两阶段：先写 starting 占位，就绪后转 ready；
        第二个实例据此判断"该等一会儿"而不是"没有实例" """
        port = free_port()
        data_dir = os.path.join(self.tmp, 'data')
        runtime = os.path.join(data_dir, 'runtime.json')
        env = dict(os.environ)
        env['GRADER_PASSWORD'] = 'launch-test'
        env['OPENAI_API_KEY'] = ''
        proc = subprocess.Popen(
            [sys.executable, LAUNCH, '--port', str(port), '--data-dir', data_dir, '--no-browser'],
            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            self.assertTrue(self.L.wait_healthy('http://127.0.0.1:%d' % port, timeout=20.0, interval=0.2))
            info = None
            deadline = time.time() + 10.0
            while time.time() < deadline:
                info = self.L.read_runtime(runtime)
                if info and info.get('status') == 'ready':
                    break
                time.sleep(0.1)
            self.assertIsNotNone(info, 'runtime.json 未出现')
            self.assertEqual(info.get('status'), 'ready', '就绪后状态应转为 ready：%s' % info)
            self.assertEqual(info.get('port'), port)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()


class StartingAwareTest(Base):
    """第二个实例遇到"正在启动"的运行态：应短暂等待，而不是立刻另起服务"""

    def test_second_instance_waits_for_starting(self):
        """手工造一个 status=starting 的运行态，指向"端口已连、HTTP 不应答"的占位监听。

        判据：第二个实例**放弃等待、另起服务**的时刻必须 ≥1.5s。
        若它把 starting 当成"没有实例"，会在毫秒级直接启动新服务（旧行为）。
        启动器正常启动后会一直守护子进程（不返回），所以用 Popen + 观察落盘时刻，
        不能用 subprocess.run。
        """
        port = free_port()
        data_dir = os.path.join(self.tmp, 'data')
        os.makedirs(data_dir, exist_ok=True)
        runtime = os.path.join(data_dir, 'runtime.json')
        # 占位监听：accept 但不响应 → TCP 可连、HTTP 超时，模拟"服务正在初始化"
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(('127.0.0.1', port))
        srv.listen(8)
        self.L.write_runtime(runtime, {
            'port': port, 'pid': os.getpid(), 'url': 'http://127.0.0.1:%d/' % port,
            'started_at': '2026-01-01T00:00:00', 'data_dir': data_dir, 'status': 'starting',
        })
        env = dict(os.environ)
        env['GRADER_PASSWORD'] = 'launch-test'
        env['OPENAI_API_KEY'] = ''
        t0 = time.time()
        proc2 = subprocess.Popen(
            [sys.executable, LAUNCH, '--port', str(port + 1), '--data-dir', data_dir,
             '--no-browser', '--wait', '2'],
            env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        changed_at = None
        try:
            deadline = t0 + 40
            while time.time() < deadline:
                info = self.L.read_runtime(runtime)
                # pid 不再是"测试进程"→ 说明它已放弃等待、起了自己的服务并覆盖运行态
                if info and info.get('pid') != os.getpid():
                    changed_at = time.time() - t0
                    break
                time.sleep(0.05)
        finally:
            srv.close()
            proc2.terminate()
            try:
                proc2.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc2.kill()

        self.assertIsNotNone(changed_at, '第二个实例 40s 内既未等待也未启动，行为异常')
        self.assertGreaterEqual(changed_at, 1.5,
                                '放弃等待仅用 %.2fs，说明未识别 starting（会另起服务抢同一数据库）'
                                % changed_at)


if __name__ == '__main__':
    unittest.main(verbosity=2)
