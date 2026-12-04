#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_lan.py — 局域网访问与口令（P7-1）

为什么单独一个文件而不是塞进 smoke_server：
  本组测试要**改口令**与**改监听开关**，这两件事会影响服务的后续行为；
  放在独立的临时服务实例里跑，不污染其他冒烟用例的状态。

覆盖：
  A. 口令已自定义的实例：/api/lan 结构、canEnable=true、开 lan 成功、needRestart 正确、
     settings.json 只存 PBKDF2 哈希（不含明文）
  B. 出厂默认口令的实例：canEnable=false、开 lan 被 400 拒绝、reason 有可读提示
  C. 改口令：旧口令错 401 / 新口令过短 400 / 用回默认口令 400 / 成功 200

运行：python tests/test_lan.py   （预期：全部通过，退出码 0）
"""
import http.cookiejar
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
SERVER = os.path.join(APP, 'server', 'app.py')

LEGACY_PW = 'local-grading'           # 旧版出厂口令：新版必须失效（无出厂口令）
INIT_PW = 'setup-pass-8891'           # 首次设置流程里使用的口令
CUSTOM_PW = 'lan-test-pass-8891'
NEW_PW = 'lan-test-pass-9922'


def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Server(object):
    """起一个临时服务实例（127.0.0.1 + 临时数据目录）"""

    def __init__(self, password=None):
        self.port = free_port()
        self.tmp = tempfile.mkdtemp(prefix='grader-lan-')
        env = dict(os.environ)
        env['PORT'] = str(self.port)
        env['HOST'] = '127.0.0.1'
        env['GRADER_DATA_DIR'] = self.tmp
        env['PYTHONIOENCODING'] = 'utf-8'
        env.pop('OPENAI_API_KEY', None)
        if password is None:
            env.pop('GRADER_PASSWORD', None)
        else:
            env['GRADER_PASSWORD'] = password
        self.proc = subprocess.Popen(
            [sys.executable, SERVER], env=env,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        # urllib 默认读 http_proxy：本机回环必须显式绕开
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        # 匿名通道（不带 cookie），用来验证"未登录"行为
        self.anon = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def base(self):
        return 'http://127.0.0.1:%d' % self.port

    def wait(self, timeout=25.0):
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                with self.opener.open(self.base() + '/api/session', timeout=1) as r:
                    if r.status == 200:
                        return True
            except (urllib.error.URLError, OSError):
                pass
            time.sleep(0.2)
        return False

    def req(self, method, path, body=None, timeout=10, anon=False):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode('utf-8')
            headers['Content-Type'] = 'application/json'
        req = urllib.request.Request(self.base() + path, data=data,
                                     headers=headers, method=method)
        opener = self.anon if anon else self.opener
        try:
            with opener.open(req, timeout=timeout) as r:
                return r.status, json.loads(r.read().decode('utf-8') or '{}')
        except urllib.error.HTTPError as e:
            raw = e.read().decode('utf-8')
            try:
                return e.code, json.loads(raw or '{}')
            except ValueError:
                return e.code, {'raw': raw}

    def login(self, password):
        return self.req('POST', '/api/session', {'password': password})

    def setup(self, password):
        """首次设置口令（未初始化实例用；成功服务端直接下发会话）"""
        return self.req('POST', '/api/setup', {'password': password})

    def settings_path(self):
        return os.path.join(self.tmp, 'settings.json')

    def stop(self):
        try:
            self.proc.terminate()
            self.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.proc.kill()
        shutil.rmtree(self.tmp, ignore_errors=True)


class CustomPasswordTest(unittest.TestCase):
    """口令已自定义：可以开启局域网访问"""

    @classmethod
    def setUpClass(cls):
        cls.srv = Server(password=CUSTOM_PW)
        assert cls.srv.wait(), '服务未在超时内就绪'
        st, _ = cls.srv.login(CUSTOM_PW)
        assert st == 200, '自定义口令登录失败：%s' % st

    @classmethod
    def tearDownClass(cls):
        cls.srv.stop()

    def setUp(self):
        """每个用例都从「关闭」开始，避免用例间靠执行顺序传递状态"""
        self.srv.req('PUT', '/api/settings', {'lan': {'enabled': False}})

    def test_lan_requires_session(self):
        st, _ = self.srv.req('GET', '/api/lan', anon=True)
        self.assertEqual(st, 401, '未登录不应读到局域网信息')

    def test_lan_shape(self):
        st, j = self.srv.req('GET', '/api/lan')
        self.assertEqual(st, 200)
        for k in ('enabled', 'ip', 'port', 'url', 'listening', 'needRestart', 'canEnable'):
            self.assertIn(k, j, '缺少字段 %s' % k)
        self.assertEqual(j['port'], self.srv.port)
        self.assertFalse(j['enabled'], '局域网访问应默认关闭')
        self.assertTrue(j['canEnable'], '已自定义口令，应允许开启')

    def test_ip_is_lan_or_empty(self):
        st, j = self.srv.req('GET', '/api/lan')
        ip = j.get('ip') or ''
        if ip:
            self.assertFalse(ip.startswith('127.'), '不应把回环地址当局域网地址')
            self.assertFalse(ip.startswith('169.254.'), 'APIPA 地址扫码打不开')

    def test_enable_then_need_restart(self):
        st, j = self.srv.req('PUT', '/api/settings', {'lan': {'enabled': True}})
        self.assertEqual(st, 200, json.dumps(j, ensure_ascii=False)[:200])
        self.assertTrue(j['lan']['enabled'])
        st, lan = self.srv.req('GET', '/api/lan')
        self.assertTrue(lan['needRestart'], '当前监听 127.0.0.1，开启后应提示需重启')
        if lan.get('ip'):
            self.assertEqual(lan['url'], 'http://%s:%d/' % (lan['ip'], self.srv.port),
                             'url 与 ip/port 不一致')

    def test_disable_then_no_url(self):
        st, _ = self.srv.req('PUT', '/api/settings', {'lan': {'enabled': False}})
        self.assertEqual(st, 200)
        st, lan = self.srv.req('GET', '/api/lan')
        self.assertEqual(lan['url'], '', '关闭后不应再给出可访问地址')
        self.assertFalse(lan['needRestart'], '关闭后监听已一致，不该提示重启')


class FirstRunSetupTest(unittest.TestCase):
    """首次运行：没有出厂口令，必须由使用者自行设置后才能登录、才能开局域网

    每个用例独立起一个实例：首个用例会把实例「初始化」，共用实例会让断言依赖执行顺序。
    """

    def setUp(self):
        self.srv = Server(password=None)          # 既无哈希，也无环境变量
        assert self.srv.wait(), '服务未在超时内就绪'

    def tearDown(self):
        self.srv.stop()

    def test_setup_state_reports_uninitialized(self):
        st, j = self.srv.req('GET', '/api/setup/state', anon=True)
        self.assertEqual(st, 200)
        self.assertFalse(j.get('initialized'), json.dumps(j, ensure_ascii=False))
        self.assertEqual(j.get('minLength'), 8)
        self.assertNotIn('value', j, '状态接口不得返回任何口令值')

    def test_login_rejected_before_setup(self):
        st, j = self.srv.login(LEGACY_PW)
        self.assertEqual(st, 409, '未设口令时任何口令都不该登录成功（含旧版出厂口令）')
        self.assertTrue(j.get('setupRequired'), '应提示前端切到「首次设置」')

    def test_setup_flow_then_login(self):
        srv = self.srv
        st, _ = srv.setup('123')
        self.assertEqual(st, 400, '过短口令应拒绝')

        st, j = srv.setup(INIT_PW)
        self.assertEqual(st, 200, json.dumps(j, ensure_ascii=False)[:200])
        self.assertTrue(j.get('initialized'))

        st, view = srv.req('GET', '/api/settings')
        pwd = view.get('password') or {}
        self.assertTrue(pwd.get('initialized'))
        self.assertEqual(pwd.get('source'), 'settings')
        self.assertNotIn('value', pwd, '口令值不得回显')

        st, _ = srv.login(INIT_PW)
        self.assertEqual(st, 200, '设置后应能用自己设的口令登录')
        st, _ = srv.login(LEGACY_PW)
        self.assertEqual(st, 401, '旧版出厂口令必须失效')

        st, lan = srv.req('GET', '/api/lan')
        self.assertTrue(lan['canEnable'], '设置口令后应允许开启局域网访问')

        path = srv.settings_path()
        with open(path, encoding='utf-8') as f:
            raw = f.read()
        self.assertNotIn(INIT_PW, raw, 'settings.json 不得存明文口令')
        self.assertIn('pbkdf2$', raw, '口令应以 PBKDF2 哈希存储')

    def test_second_setup_forbidden(self):
        self.assertEqual(self.srv.setup(INIT_PW)[0], 200)
        st, j = self.srv.setup('another-pass-2026')
        self.assertEqual(st, 403, '已初始化后不允许再次设置（防抢占）')
        self.assertIn('已设置', j.get('error', ''))

class ChangePasswordTest(unittest.TestCase):
    """改口令：校验、哈希存储、改完能否开启局域网（独立实例，走首次设置后再改）"""

    @classmethod
    def setUpClass(cls):
        cls.srv = Server(password=None)
        assert cls.srv.wait(), '服务未在超时内就绪'
        st, _ = cls.srv.setup(INIT_PW)
        assert st == 200, '首次设置口令失败：%s' % st

    @classmethod
    def tearDownClass(cls):
        cls.srv.stop()

    def test_change_password_full_flow(self):
        """一个用例走完全部断言：避免用例间靠执行顺序传递状态"""
        srv = self.srv

        st, _ = srv.req('POST', '/api/auth/password',
                        {'oldPassword': 'wrong-pass', 'newPassword': NEW_PW})
        self.assertEqual(st, 401, '旧口令错误应拒绝')

        st, _ = srv.req('POST', '/api/auth/password',
                        {'oldPassword': INIT_PW, 'newPassword': '123'})
        self.assertEqual(st, 400, '新口令过短应拒绝')

        st, j = srv.req('POST', '/api/auth/password',
                        {'oldPassword': INIT_PW, 'newPassword': NEW_PW})
        self.assertEqual(st, 200, json.dumps(j, ensure_ascii=False)[:200])
        self.assertTrue(j.get('ok'))

        st, lan = srv.req('GET', '/api/lan')
        self.assertTrue(lan['canEnable'], '改过口令后应允许开启局域网访问')

        # 改完之后：只报「已设置」，不回显任何口令值
        st, view = srv.req('GET', '/api/settings')
        pwd = view.get('password') or {}
        self.assertTrue(pwd.get('initialized'))
        self.assertEqual(pwd.get('source'), 'settings')
        self.assertNotIn('value', pwd, '口令不得回显')

        # 新口令可登录
        st, _ = srv.login(NEW_PW)
        self.assertEqual(st, 200, '改完口令后新口令应能登录')
        # 旧口令不再可用
        st, _ = srv.login(INIT_PW)
        self.assertEqual(st, 401, '旧口令应失效')

        # 落盘只存哈希
        path = srv.settings_path()
        self.assertTrue(os.path.isfile(path), 'settings.json 未生成')
        with open(path, encoding='utf-8') as f:
            raw = f.read()
        self.assertNotIn(NEW_PW, raw, 'settings.json 不得存明文口令')
        data = json.loads(raw)
        stored = (data.get('auth') or {}).get('passwordHash') or ''
        self.assertTrue(stored.startswith('pbkdf2$'), '口令应以 pbkdf2 哈希存储：%r' % stored)

        # 回归：改完口令后再保存任意设置 / 切换局域网开关，不得把 auth 段抹掉。
        # 早期 merge_settings 只重建 llm/grading/lan 三个键，会静清掉口令哈希，
        # 服务端随即以为「未初始化」（用户看到的就是「口令忽然失效」）。
        st, _ = srv.req('PUT', '/api/settings', {'grading': {'concurrency': 4}})
        self.assertEqual(st, 200, '保存判分参数失败')
        st, _ = srv.req('PUT', '/api/settings', {'lan': {'enabled': True}})
        self.assertEqual(st, 200, '开启局域网访问失败')

        st, view = srv.req('GET', '/api/settings')
        self.assertTrue((view.get('password') or {}).get('initialized'),
                        '保存设置 / 开关局域网后口令状态被重置')
        with open(path, encoding='utf-8') as f:
            data2 = json.load(f)
        self.assertTrue((data2.get('auth') or {}).get('passwordHash'),
                        'auth.passwordHash 不应被保存设置覆盖')

        st, _ = srv.login(NEW_PW)
        self.assertEqual(st, 200, '保存设置后新口令仍应可登录')
        st, _ = srv.login(INIT_PW)
        self.assertEqual(st, 401, '保存设置后旧口令仍应失效')


class ClientScopeTest(unittest.TestCase):
    """局域网客户端网段限制（防把服务误暴露到公网）

    规则：监听 0.0.0.0 时只放行私有网段（RFC1918 + 回环 + 链路本地）；
    白名单命中最优先；GRADER_ALLOW_PUBLIC=1 可整体关闭限制（公网部署自担风险）。
    """

    @classmethod
    def setUpClass(cls):
        import importlib.util
        # 用临时数据目录导入，避免读到本机真实 data/
        cls._tmp = tempfile.mkdtemp(prefix='grader-scope-')
        os.environ['GRADER_DATA_DIR'] = cls._tmp
        spec = importlib.util.spec_from_file_location('grader_app_scope', SERVER)
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        cls.app = mod

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls._tmp, ignore_errors=True)

    def test_private_ranges_allowed(self):
        for ip in ('192.168.1.9', '10.1.2.3', '172.16.5.4', '127.0.0.1'):
            self.assertTrue(self.app.client_allowed(ip, True), ip + ' 应放行')

    def test_public_blocked(self):
        self.assertFalse(self.app.client_allowed('8.8.8.8', True))
        self.assertFalse(self.app.client_allowed('2001:4860:4860::8888', True))

    def test_localhost_listening_not_restricted(self):
        # 只听 127.0.0.1 时无需限制（连接必然来自本机）
        self.assertTrue(self.app.client_allowed('8.8.8.8', False))

    def test_whitelist_and_explicit_public(self):
        self.assertTrue(self.app.client_allowed('8.8.8.8', True, {'8.8.8.8'}))
        self.assertTrue(self.app.client_allowed('8.8.8.8', True, set(), True))

    def test_invalid_ip_blocked(self):
        self.assertFalse(self.app.client_allowed('not-an-ip', True))


if __name__ == '__main__':
    unittest.main(verbosity=2)
