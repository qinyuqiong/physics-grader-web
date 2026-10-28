#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_electron.py — Electron 桌面壳的静态契约测试（P6-1）

设计原则：**不需要 Electron 二进制即可运行**。
Electron 本体约 120MB，若让 CI 依赖它，门禁就变成"联网才能跑"。
所以这里只做可确定验证的静态断言（文件结构 / 安全默认 / 进程契约 / 产物完整性），
真实窗口行为由 docs/Electron桌面化方案.md 的 A1–A10 人工清单覆盖。

覆盖：
  E1 骨架：package.json 版本精确锁定、main.js 安全默认（contextIsolation / nodeIntegration）
  E2 进程：backend.js 纯函数导出、env 注入项齐全、父进程 pid 传递
  E3 桌面：preload 暴露面最小（只有 notify）、菜单含数据目录与关于
  E4 打包：产物含 exe / 后端文件 / 运行时；体积预算；不含测试与文档

运行：python tests/test_electron.py   （预期：全部通过，退出码 0）
"""
import http.server
import importlib.util
import json
import os
import re
import socket
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
ELECTRON = os.path.join(APP, 'electron')


LAUNCH = os.path.join(APP, 'launcher', 'launch.py')
CONTRACT = os.path.join(HERE, 'contract_port.json')


def load_launcher():
    spec = importlib.util.spec_from_file_location('grader_launch_contract', LAUNCH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def free_port():
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def exists(*parts):
    return os.path.isfile(os.path.join(ELECTRON, *parts))


class SkeletonTest(unittest.TestCase):
    """E1：骨架与安全默认（安全默认不可回退，这条比功能重要）"""

    def test_package_json_exists(self):
        self.assertTrue(exists('package.json'), 'electron/package.json 不存在')

    def test_electron_version_pinned_exactly(self):
        """Electron 版本必须精确锁定：^ / ~ 会让不同机器装到不同内核，行为不可复现"""
        pkg = json.loads(read(os.path.join(ELECTRON, 'package.json')))
        dev = pkg.get('devDependencies') or {}
        ver = dev.get('electron') or ''
        self.assertRegex(ver, r'^\d+\.\d+\.\d+$',
                         'electron 版本须为精确版本号（当前 %r，不允许 ^ 或 ~ 前缀）' % ver)

    def test_product_name_is_chinese(self):
        """产物 exe 的名字来自 productName，必须是中文产品名而非包名"""
        pkg = json.loads(read(os.path.join(ELECTRON, 'package.json')))
        self.assertEqual(pkg.get('productName'), '物理作业批改')
        self.assertEqual(pkg.get('main'), 'main.js')

    def test_main_js_exists(self):
        self.assertTrue(exists('main.js'), 'electron/main.js 不存在')

    def test_security_defaults_locked(self):
        """安全三项：关闭 nodeIntegration、开启 contextIsolation 与 sandbox。
        前端是普通网页，不需要任何 Node 能力；放开一项就等于给页面任意文件读写权限。
        """
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('nodeIntegration: false', src, '必须显式关闭 nodeIntegration')
        self.assertIn('contextIsolation: true', src, '必须显式开启 contextIsolation')
        self.assertNotIn('nodeIntegration: true', src, '不得开启 nodeIntegration')
        self.assertNotIn('contextIsolation: false', src, '不得关闭 contextIsolation')

    def test_no_remote_module(self):
        """@electron/remote 会把主进程能力直接暴露给页面，等价于放弃进程隔离"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertNotIn("@electron/remote", src)
        self.assertNotIn('enableRemoteModule', src)

    def test_window_shown_after_ready(self):
        """先 show:false 再 ready-to-show：消除启动白屏（与方案 E5 一致）"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('ready-to-show', src)

    def test_guard_against_run_as_node(self):
        """ELECTRON_RUN_AS_NODE 会让 Electron 退化为纯 Node（app 为 undefined）。
        护栏必须在 require('electron') 之前，否则报错信息无法自解释。"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        # 锚点用完整语句而非关键词：注释里也会出现 require('electron') 字样，
        # 用 src.find("require('electron')") 会命中注释，得到错误的位置比较。
        i_guard = src.find('if (process.env.ELECTRON_RUN_AS_NODE)')
        # 锚点不绑定解构字段列表（新增 dialog 等会失效），只用赋值形态
        i_require = src.find("= require('electron')")
        self.assertGreater(i_guard, -1, '缺少 ELECTRON_RUN_AS_NODE 护栏')
        self.assertGreater(i_require, -1, '未找到 electron 模块导入语句')
        self.assertLess(i_guard, i_require, '护栏必须早于 electron 模块导入')
        self.assertIn('process.exit(2)', src)

    def test_loads_local_backend_url(self):
        """窗口载入本机后端地址（不是 file://）——这是"前端零改动"的前提。
        地址由 backend.js 产出（127.0.0.1:PORT），main.js 只负责 loadURL：
        载入 file:// 会让 fetch('/api/...') 全部变成 file 协议请求而失败。
        """
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('loadURL', src)
        self.assertNotIn('loadFile', src)
        with open(os.path.join(ELECTRON, 'backend.js'), encoding='utf-8') as f:
            bsrc = f.read()
        self.assertIn("const HOST = '127.0.0.1'", bsrc)
        self.assertIn("'http://' + HOST + ':' + port + '/'", bsrc)


class ContractTest(unittest.TestCase):
    """Python 侧跑 tests/contract_port.json。
    JS 侧在 tests/electron_contract.js 跑同一份文件——任一侧语义漂移即红。

    为什么需要契约而不是各测各的：
    端口/健康判定现在有两份实现（launcher/launch.py 与 electron/backend.js），
    如果只各测自己，两边慢慢会分别演化成"有响应就算就绪""只 bind 不 connect"等口径，
    表现为「启动器能起来、Electron 版一直等超时」——这类漂移靠人工很难发现。
    """

    @classmethod
    def setUpClass(cls):
        with open(CONTRACT, encoding='utf-8') as f:
            cls.C = json.load(f)
        cls.L = load_launcher()

    # ---- 端口 ----
    def test_listening_port_not_free(self):
        port = free_port()
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.bind(('127.0.0.1', port))
        srv.listen(4)
        try:
            got = self.L.is_port_free(port)
            self.assertEqual(got, self.C['port']['listening_is_free'], '实际 %r' % got)
        finally:
            srv.close()

    def test_closed_port_is_free(self):
        got = self.L.is_port_free(free_port())
        self.assertEqual(got, self.C['port']['closed_is_free'], '实际 %r' % got)

    # ---- 健康 ----
    def _serve(self, status):
        port = free_port()
        code = status

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(code)
                self.end_headers()
                self.wfile.write(b'{}')

            def log_message(self, *a):
                pass

        srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), H)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        return srv, port

    def test_health_path_from_contract(self):
        self.assertEqual(self.L.HEALTH_PATH, self.C['healthPath'])

    def test_health_200(self):
        srv, port = self._serve(200)
        try:
            got = self.L.health_ok('http://127.0.0.1:%d/' % port)
            self.assertEqual(got, self.C['health']['status_200'], '实际 %r' % got)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_health_404_not_ready(self):
        srv, port = self._serve(404)
        try:
            got = self.L.health_ok('http://127.0.0.1:%d/' % port)
            self.assertEqual(got, self.C['health']['status_404'], '实际 %r' % got)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_health_500_not_ready(self):
        srv, port = self._serve(500)
        try:
            got = self.L.health_ok('http://127.0.0.1:%d/' % port)
            self.assertEqual(got, self.C['health']['status_500'], '实际 %r' % got)
        finally:
            srv.shutdown()

    def test_health_no_server(self):
        got = self.L.health_ok('http://127.0.0.1:%d/' % free_port(), timeout=0.5)
        self.assertEqual(got, self.C['health']['no_server'], '实际 %r' % got)

    # ---- 环境变量 ----
    def test_env_keys_match_contract(self):
        env = self.L.build_env({}, 8731, 'D:/data')
        got = sorted(k for k in env.keys())
        want = sorted(self.C['envKeys'])
        self.assertEqual(got, want, '实际键：%s' % ','.join(got))

    def test_env_fixed_values(self):
        env = self.L.build_env({}, 8731, 'D:/data')
        for k, v in self.C['fixedEnv'].items():
            self.assertEqual(env[k], v, '%s 期望 %r 实际 %r' % (k, v, env[k]))

    # ---- 代理隔离（两端必须一致：本机回环直连）----
    def test_python_health_uses_explicit_no_proxy_opener(self):
        """urllib 默认读 http_proxy；必须用 ProxyHandler({}) 显式禁用。
        否则用户装了代理软件时，对 127.0.0.1 的请求被转给代理（502），
        表现为「服务起来了却一直判未就绪」。Node 的 http.get 天然直连，两边必须对齐。
        """
        self.assertTrue(self.C.get('noProxy', {}).get('python_must_use_explicit_no_proxy_opener'))
        with open(LAUNCH, encoding='utf-8') as f:
            src = f.read()
        self.assertIn('ProxyHandler({})', src, 'health 检查必须显式禁用代理')
        # health_ok 内不得直接调用会读代理变量的全局 urlopen
        start = src.index('def health_ok')
        end = src.index('def wait_healthy')
        self.assertNotIn('urllib.request.urlopen', src[start:end],
                         'health_ok 不得直接使用 urllib.request.urlopen（会读代理环境变量）')

    def test_js_health_is_proxy_free(self):
        """Node 侧断言：只用 http.get（不读代理变量），且不得引入代理库"""
        with open(os.path.join(ELECTRON, 'backend.js'), encoding='utf-8') as f:
            src = f.read()
        start = src.index('function healthOk')
        end = src.index('async function waitHealthy')
        body = src[start:end]
        self.assertIn('http.get', body)
        self.assertNotIn('proxy', body.lower())

    def test_health_works_with_broken_proxy_env(self):
        """行为护栏：设一个必败代理，健康检查仍须连通（直连才正确）"""
        srv, port = self._serve(200)
        saved = {}
        keys = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']
        for k in keys:
            saved[k] = os.environ.get(k)
            os.environ[k] = 'http://127.0.0.1:1'
        try:
            got = self.L.health_ok('http://127.0.0.1:%d/' % port, timeout=2.0)
        finally:
            for k in keys:
                if saved[k] is None:
                    os.environ.pop(k, None)
                else:
                    os.environ[k] = saved[k]
            srv.shutdown()
            srv.server_close()
        self.assertTrue(got, '设置坏代理后健康检查失败——说明请求走了代理')

    def test_env_dynamic_values(self):
        env = self.L.build_env({}, 8751, 'D:/x')
        self.assertEqual(env['PORT'], '8751')
        self.assertEqual(env['GRADER_DATA_DIR'], 'D:/x')
        self.assertTrue(env['GRADER_PARENT_PID'].isdigit(), '父进程 pid 必须是数字字符串')


class ProcessTest(unittest.TestCase):
    """E2：进程生命周期（单实例 / 自己起后端 / 退出时不留孤儿）"""

    def test_single_instance_lock(self):
        """必须加单实例锁：否则双击两次会有两个 Electron，各起一个后端抢同一个 SQLite"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('requestSingleInstanceLock', src)
        self.assertIn('second-instance', src)

    def test_starts_backend_itself(self):
        """Electron 是宿主：自己解析数据目录、自己起 Python 后端"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('startBackend', src)
        self.assertIn('resolveDataDir', src)

    def test_kills_backend_on_quit(self):
        """退出必须显式 kill 子进程；服务端 watchdog 是第二道保险，不是第一道"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertTrue('before-quit' in src or 'will-quit' in src,
                        '缺少退出钩子，关窗后后端会变成孤儿进程')
        self.assertIn('.kill()', src)

    def test_dev_url_override_for_debugging(self):
        """开发/调试时可用 GRADER_URL 指向已在跑的服务，跳过自起后端"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('GRADER_URL', src)

    def test_backend_failure_is_visible(self):
        """后端起不来必须让用户看到原因，而不是停在白屏"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertTrue('dialog' in src or 'showErrorBox' in src,
                        '后端启动失败没有可见反馈')


class DesktopTest(unittest.TestCase):
    """E3：托盘 / 通知 / 菜单（桌面软件观感的三件事）"""

    def test_icon_assets_exist(self):
        """托盘与 exe 图标都来自 scripts/make_icon.py，必须同源且存在"""
        png = os.path.join(ELECTRON, 'assets', 'icon.png')
        ico = os.path.join(ELECTRON, 'build', 'icon.ico')
        self.assertTrue(os.path.isfile(png), '缺少 electron/assets/icon.png（托盘用）')
        self.assertTrue(os.path.isfile(ico), '缺少 electron/build/icon.ico（exe 用）')
        with open(png, 'rb') as f:
            self.assertEqual(f.read(8), b'\x89PNG\r\n\x1a\n', '图标不是合法 PNG')
        with open(ico, 'rb') as f:
            self.assertEqual(f.read(4), b'\x00\x00\x01\x00', '图标不是合法 ICO')

    def test_tray_module(self):
        src = read(os.path.join(ELECTRON, 'tray.js'))
        self.assertIn('function createTray', src)
        self.assertIn('Tray', src)
        self.assertIn('setContextMenu', src)
        self.assertIn("__dirname", src)

    def test_menu_has_practical_entries(self):
        """菜单要给教师实用入口：打开数据目录（备份用）、关于（版本可查）"""
        src = read(os.path.join(ELECTRON, 'menu.js'))
        self.assertIn('function buildMenu', src)
        self.assertIn('打开数据目录', src)
        self.assertIn('关于', src)
        self.assertIn('shell.openPath', src)

    def test_preload_exposes_only_notify(self):
        """preload 的暴露面必须最小：只给 notify。
        暴露 ipcRenderer 本体等于把任意 IPC 通道交给页面；沙箱隔离就白做了。
        """
        src = read(os.path.join(ELECTRON, 'preload.js'))
        self.assertEqual(src.count('exposeInMainWorld'), 1,
                         '只允许一次 exposeInMainWorld')
        self.assertIn('contextBridge', src)
        self.assertNotIn('exposeInMainWorld(\'ipcRenderer', src)
        # window.desktop 上只应有 notify 一个函数
        self.assertIn('notify', src)
        self.assertNotIn('readFile', src)
        self.assertNotIn('exec', src)

    def test_main_wires_desktop_features(self):
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('createTray', src)
        self.assertIn('buildMenu', src)
        self.assertIn('preload', src)
        self.assertIn('grader:notify', src)


DIST = os.path.join(APP, 'dist-electron')


def find_product():
    if not os.path.isdir(DIST):
        return None
    for name in os.listdir(DIST):
        full = os.path.join(DIST, name)
        if os.path.isdir(full) and name.endswith('win32-x64'):
            return full
    return None


class PackageScriptTest(unittest.TestCase):
    """E4：打包脚本规则（不需真跑打包，产物断言单独一组）"""

    def test_build_script_exists(self):
        self.assertTrue(os.path.isfile(os.path.join(APP, 'scripts', 'build_desktop.py')))
        self.assertTrue(os.path.isfile(os.path.join(ELECTRON, 'pack.js')))

    def test_backend_whitelist_excludes_non_runtime(self):
        """打进包的只能是运行所需；tests/docs/electron/launcher 进去会让包变大且暴露内部"""
        src = read(os.path.join(APP, 'scripts', 'build_desktop.py'))
        m = re.search(r"INCLUDE_DIRS = \[(.*?)\]", src, re.S)
        self.assertIsNotNone(m, '未找到 INCLUDE_DIRS')
        dirs = m.group(1)
        for bad in ('tests', 'docs', 'electron', 'launcher'):
            self.assertNotIn("'%s'" % bad, dirs, '不应打包 %s' % bad)
        for must in ('server', 'grader', 'views', 'styles'):
            self.assertIn("'%s'" % must, dirs, '缺少必需目录 %s' % must)

    def test_prunes_locales(self):
        """Electron 自带 50+ 语言包约 49MB；我们只需中文与英文回退"""
        src = read(os.path.join(APP, 'scripts', 'build_desktop.py'))
        self.assertIn('prune_locales', src)
        self.assertIn("zh-CN.pak", src)

    def test_writes_manual_into_package(self):
        """老师拿到包需要一页纸说明：怎么启动、数据在哪、怎么备份"""
        src = read(os.path.join(APP, 'scripts', 'build_desktop.py'))
        self.assertIn('使用说明.txt', src)
        self.assertIn('数据在哪', src)


class PackageProductTest(unittest.TestCase):
    """E4：真实产物断言（无产物时跳过，避免 CI 依赖打包）"""

    @classmethod
    def setUpClass(cls):
        cls.product = find_product()
        if not cls.product:
            raise unittest.SkipTest('未发现打包产物（dist-electron/*win32-x64），跳过')

    def test_exe_present(self):
        exe = os.path.join(self.product, '物理作业批改.exe')
        self.assertTrue(os.path.isfile(exe), '缺少主程序 exe')

    def test_backend_bundled(self):
        base = os.path.join(self.product, 'resources', 'app-backend')
        for rel in ('server/app.py', 'index.html', 'app.js', 'grader/'):
            path = os.path.join(base, rel.replace('/', os.sep))
            self.assertTrue(os.path.exists(path), '包内缺少 %s' % rel)

    def test_runtime_bundled(self):
        py = os.path.join(self.product, 'resources', 'runtime', 'python.exe')
        self.assertTrue(os.path.isfile(py), '缺少便携运行时（目标机将无法启动）')

    def test_no_test_or_docs_shipped(self):
        bad = []
        for root, dirs, files in os.walk(self.product):
            if 'app-backend' not in root and 'runtime' not in root:
                continue
            rel = os.path.relpath(root, self.product).replace(os.sep, '/')
            for name in dirs + files:
                if name in ('tests', 'docs', 'node_modules', '__pycache__'):
                    bad.append(rel + '/' + name)
        self.assertEqual(bad, [], '包内混入非运行文件：%s' % bad[:5])

    def test_locales_pruned(self):
        d = os.path.join(self.product, 'locales')
        paks = [f for f in os.listdir(d) if f.endswith('.pak')]
        self.assertLessEqual(len(paks), 3, '语言包未裁剪：%d 个' % len(paks))
        self.assertIn('zh-CN.pak', paks, '中文语言包被误删')

    def test_size_budget(self):
        total = 0
        for root, _, files in os.walk(self.product):
            for f in files:
                total += os.path.getsize(os.path.join(root, f))
        mb = total / 1024.0 / 1024.0
        self.assertLess(mb, 400.0, '产物 %.1f MB 超出预算（Electron 基线约 300MB + 运行时 21MB）' % mb)


class FirstRunTest(unittest.TestCase):
    """E5：首屏体验——双击到后端就绪之间必须有可见反馈"""

    def test_shows_loading_page_before_backend(self):
        """后端启动要 1~2 秒。若这段时间没有窗口，用户会以为没反应并重复双击。
        正确顺序：先建窗口显示"正在启动"，后端就绪后再 loadURL 真实地址。"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        i_win = src.find('mainWindow = createWindow(')
        i_resolve = src.find('await resolveTargetUrl()')
        self.assertGreater(i_win, -1, '未找到创建窗口调用')
        self.assertGreater(i_resolve, -1, '未找到后端地址解析调用')
        self.assertLess(i_win, i_resolve,
                        '窗口必须在解析后端地址之前创建，否则启动期间无任何可见反馈')

    def test_loading_page_is_local_and_styled(self):
        """加载页用 data: URI（不依赖网络、不依赖后端），且与纸面配色一致，避免白闪"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        self.assertIn('data:text/html', src)
        self.assertIn('#eef0ec', src)

    def test_loads_real_url_after_ready(self):
        """后端就绪后必须把窗口切到真实地址（不是一直停在加载页）"""
        src = read(os.path.join(ELECTRON, 'main.js'))
        after = src[src.find('await resolveTargetUrl()'):]
        self.assertIn('loadURL', after, '后端就绪后未切换到真实界面')


if __name__ == '__main__':
    unittest.main(verbosity=2)
