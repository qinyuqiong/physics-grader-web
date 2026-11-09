#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_package.py — 打包脚本测试（P5-1 M3，stdlib 零依赖）

覆盖：
  1. 产物完整性：运行必需文件都在（前端/判分/视图/适配/服务/启动器/入口/清单/说明）
  2. 边界：tests/docs/scripts/.git/data/__pycache__/*.pyc 不进包；不含云模式真值与任何 Key
  3. 清单可信：包清单.json 的 sha256 与磁盘文件逐项一致
  4. 幂等：连打两次，文件集合一致
  5. 体积合理（无运行时 < 5MB）
  6. 便携运行时缺目录时明确报错（不静默产出残包）

运行：python tests/test_package.py   （预期：全部通过，退出码 0）
"""
import hashlib
import importlib.util
import json
import os
import shutil
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
BUILD = os.path.join(APP, 'scripts', 'build_package.py')


def load_build():
    spec = importlib.util.spec_from_file_location('grader_build', BUILD)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(65536), b''):
            h.update(b)
    return h.hexdigest()


class PackageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.B = load_build()

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='grader-pkg-')
        self.out = os.path.join(self.tmp, 'pkg')
        self.out, self.manifest = self.B.build(self.out, '9.9.9')

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def p(self, rel):
        return os.path.join(self.out, rel.replace('/', os.sep))

    def test_required_files_present(self):
        required = [
            'index.html', 'app.js', 'config.js',
            'styles/app.css',
            'views/absent.js', 'views/review.js', 'views/report.js', 'views/settings.js',
            'grader/settings.js', 'grader/report.js', 'grader/worker.js',
            'adapters/local.js', 'adapters/cloud.js', 'adapters/index.js',
            'ui/thumb.js',
            'server/app.py',
            'launcher/launch.py',
            '启动.vbs', '启动.cmd',
            '包清单.json', '使用说明.txt',
        ]
        missing = [r for r in required if not os.path.isfile(self.p(r))]
        self.assertEqual(missing, [], '缺少文件：%s' % missing)

    def test_forbidden_not_packaged(self):
        bad = []
        for dirpath, _, filenames in os.walk(self.out):
            rel_dir = os.path.relpath(dirpath, self.out).replace(os.sep, '/')
            if rel_dir.split('/')[0] in ('tests', 'docs', 'scripts', '.git', 'data', 'node_modules'):
                bad.append(rel_dir + '/')
            for name in filenames:
                if name.endswith(('.pyc', '.pyo', '.db', '.log')) or name == 'publicConfig.js':
                    bad.append(os.path.join(rel_dir, name))
        self.assertEqual(bad, [], '不该进包的东西：%s' % bad[:5])

    def test_no_secret_leaked(self):
        leaks = []
        for dirpath, _, filenames in os.walk(self.out):
            for name in filenames:
                if not name.endswith(('.js', '.py', '.txt', '.json', '.cmd', '.vbs')):
                    continue
                path = os.path.join(dirpath, name)
                try:
                    with open(path, encoding='utf-8', errors='ignore') as f:
                        text = f.read()
                except OSError:
                    continue
                if 'sk-' in text and name not in ('使用说明.txt',):
                    # 代码里出现 sk- 只应是说明文案或掩码示例，不允许像真 Key
                    for line in text.splitlines():
                        if 'sk-' in line and len(line) > 200:
                            leaks.append(name)
        self.assertEqual(leaks, [], '疑似 Key 泄漏：%s' % leaks)

    def test_manifest_sha256_matches_disk(self):
        m = self.manifest
        self.assertEqual(m['name'], '物理作业批改')
        self.assertEqual(m['version'], '9.9.9')
        self.assertFalse(m['portable'])
        self.assertEqual(m['fileCount'], len(m['files']))
        wrong = []
        for e in m['files']:
            path = self.p(e['path'])
            if not os.path.isfile(path):
                wrong.append(e['path'] + '(缺失)')
                continue
            if os.path.getsize(path) != e['bytes']:
                wrong.append(e['path'] + '(大小不符)')
            elif sha256_of(path) != e['sha256']:
                wrong.append(e['path'] + '(sha 不符)')
        self.assertEqual(wrong, [], '清单与磁盘不一致：%s' % wrong[:5])

    def test_size_reasonable(self):
        mb = self.manifest['totalBytes'] / 1024.0 / 1024.0
        self.assertLess(mb, 5.0, '无运行时包体积 %.2f MB 偏大' % mb)
        self.assertGreater(mb, 0.05, '包体积 %.3f MB 小得可疑' % mb)

    def test_idempotent_rebuild(self):
        first = sorted(e['path'] for e in self.manifest['files'])
        out2, m2 = self.B.build(self.out, '9.9.9')
        second = sorted(e['path'] for e in m2['files'])
        self.assertEqual(first, second, '重复打包文件集合发生变化')

    def test_runtime_dir_missing_raises(self):
        with self.assertRaises(SystemExit):
            self.B.build(os.path.join(self.tmp, 'p2'), '9.9.9',
                         runtime_dir=os.path.join(self.tmp, 'no-such-runtime'))

    def test_zip_and_digest(self):
        zip_path = os.path.join(self.tmp, 'pkg.zip')
        digest = self.B.make_zip(self.out, zip_path)
        self.assertTrue(os.path.isfile(zip_path))
        self.assertEqual(len(digest), 64)
        side = zip_path + '.sha256'
        self.assertTrue(os.path.isfile(side))
        with open(side, encoding='utf-8') as f:
            content = f.read()
        self.assertIn(digest, content)


RUNTIME_CACHE = os.path.join(APP, '.cache', 'runtime')


@unittest.skipUnless(os.path.isfile(os.path.join(RUNTIME_CACHE,
                    'python-3.13.12-embed-amd64.zip')), '本地无便携运行时缓存，跳过便携包测试')
class PortableTest(unittest.TestCase):
    """带运行时的包：目标机没装 Python 也能跑（M4）"""

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix='grader-pkg-portable-')
        self.B = load_build()
        # 目录名由 fetch_runtime 决定（py + 去点版本号，如 py31312），不要硬编码
        self.rt = self.B.fetch_runtime(cache_dir=RUNTIME_CACHE)
        self.out, self.manifest = self.B.build(os.path.join(self.tmp, 'pkg'), '9.9.9', runtime_dir=self.rt)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_runtime_bundled_and_runnable(self):
        py = os.path.join(self.out, 'runtime', 'python.exe')
        self.assertTrue(os.path.isfile(py), '包内缺少 runtime/python.exe')
        self.assertTrue(os.path.isfile(os.path.join(self.out, 'runtime', 'pythonw.exe')), '缺少无窗口解释器')
        self.assertTrue(self.manifest['portable'])
        out = subprocess_run([py, '-c', 'import http.server, sqlite3, json, urllib.request; print("ok")'])
        self.assertEqual(out.strip(), 'ok', out)

    def test_portable_size_under_budget(self):
        mb = self.manifest['totalBytes'] / 1024.0 / 1024.0
        self.assertLess(mb, 30.0, '便携包体积 %.1f MB 超出预算' % mb)

    def test_no_test_or_doc_files(self):
        bad = []
        for dirpath, _, filenames in os.walk(self.out):
            rel = os.path.relpath(dirpath, self.out).replace(os.sep, '/')
            if rel.split('/')[0] in ('tests', 'docs', 'scripts'):
                bad.append(rel)
            for name in filenames:
                if name.endswith(('.pyc', '.pdb')):
                    bad.append(os.path.join(rel, name))
        self.assertEqual(bad, [], '运行时里混入测试/文档文件：%s' % bad[:5])


def subprocess_run(cmd):
    import subprocess
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise AssertionError(r.stdout + r.stderr)
    return r.stdout


if __name__ == '__main__':
    unittest.main(verbosity=2)
