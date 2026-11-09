#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""忽略规则核验：数据/凭据/产物必须被忽略，源码与文档必须保留。

为什么单独有这组用例：
.gitignore 写错一个字符就会把学生作业照片或 settings.json（含 API Key）带进仓库，
而这类泄露一旦推到远程就收不回来。靠"提交前看一眼"不可靠，必须让 CI 拦住。

用法：python tests/test_gitignore.py
无 .git 时跳过（例如只拿到源码压缩包的环境）。
"""
import os
import subprocess
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)


def git(*args, **kwargs):
    return subprocess.run(['git', '-C', ROOT] + list(args),
                          capture_output=True, text=True,
                          encoding='utf-8', errors='replace', **kwargs)


def has_git():
    try:
        r = git('rev-parse', '--is-inside-work-tree')
        return r.returncode == 0 and r.stdout.strip() == 'true'
    except OSError:
        return False


@unittest.skipUnless(has_git(), '当前目录不是 git 工作区，跳过忽略规则核验')
class IgnoreTest(unittest.TestCase):
    # 必须被忽略：数据、凭据、构建产物
    MUST_IGNORE = [
        'data/app.db',
        'data/settings.json',
        'data/files/stu-01.png',
        'grading_data/805_20261103/results.json',
        'settings.json',
        'local.db',
        '.env',
        '.env.production',
        'config/publicConfig.js',
        'deploy.key',
        'secrets.yaml',
        'credentials.json',
        'dist-exe-0.13.0/app.zip',
        'dist-electron/app.exe',
        'dist-installer/物理作业批改-0.13.3-安装包.exe',
        'dist/physics-grader/使用说明.txt',
        '.cache/runtime/python.exe',
        '.workbuddy/memory/2026-11-03.md',
        'electron/node_modules/electron/package.json',
        'server/__pycache__/app.cpython-313.pyc',
        'runtime/python.exe',
        'app.asar',
        'build.zip',
        'debug.log',
        'Thumbs.db',
        'system-commandline-sentinel-files/dotnet-suggest-registration-x',
    ]

    # 必须保留：源码、文档、示例配置、图标
    MUST_KEEP = [
        'index.html',
        'app.js',
        'server/app.py',
        'config/publicConfig.example.js',
        'electron/main.js',
        'electron/package.json',
        'docs/sql/cloud_schema.sql',
        'ui/lightbox.js',
        'assets/icon.png',
        'grader/report.js',
        'views/settings.js',
        'styles/app.css',
        'tests/run_all.js',
        'scripts/build_desktop.py',
        'README.md',
        '.gitignore',
    ]

    def _ignored(self, path):
        # --no-index：允许对尚不存在的路径判断规则
        return git('check-ignore', '-q', '--no-index', '--', path).returncode == 0

    def test_data_and_secrets_are_ignored(self):
        missed = [p for p in self.MUST_IGNORE if not self._ignored(p)]
        self.assertEqual(missed, [],
                         '以下路径未被忽略，会把数据或凭据带进仓库：%s' % '、'.join(missed))

    def test_source_is_not_ignored(self):
        wrong = [p for p in self.MUST_KEEP if self._ignored(p)]
        self.assertEqual(wrong, [], '以下源码/文档被误忽略：%s' % '、'.join(wrong))

    def test_no_data_file_tracked(self):
        """已跟踪文件里不得出现数据/凭据/产物——这是最后一道闸"""
        out = git('ls-files').stdout.splitlines()
        bad = []
        for f in out:
            low = f.replace('\\', '/').lower()
            if (low.startswith('data/') or low.startswith('grading_data/')
                    or low.startswith('dist/') or low.startswith('dist-installer/')
                    or low.startswith('dist-desktop/') or low.startswith('dist-exe')
                    or 'node_modules/' in low
                    or low.endswith(('.db', '.sqlite', '.sqlite3', '.pyc',
                                     '.asar', '.zip', '.key', '.pem', '.exe'))
                    or low.endswith('settings.json')
                    or low == 'config/publicconfig.js'):
                bad.append(f)
        self.assertEqual(bad, [], '已有敏感文件被跟踪，需从索引移除：%s' % '、'.join(bad[:10]))

    def test_no_real_secret_in_tracked_text(self):
        """扫已跟踪文本文件：真实 Key 形态不得出现（测试用的假 Key 白名单）"""
        import re
        pat = re.compile(r'sk-[A-Za-z0-9]{20,}')
        # 测试里刻意构造的假值，用于验证掩码与校验逻辑
        allow = {'sk-abcdefghijklmnopqrstuvwx', 'sk-1234567890abcdef'}
        hits = []
        for f in git('ls-files').stdout.splitlines():
            if not f.lower().endswith(('.js', '.py', '.json', '.md', '.txt', '.sh', '.cmd')):
                continue
            full = os.path.join(ROOT, f)
            try:
                with open(full, encoding='utf-8', errors='ignore') as fh:
                    text = fh.read()
            except OSError:
                continue
            for m in pat.finditer(text):
                if m.group(0) not in allow:
                    hits.append('%s: %s…' % (f, m.group(0)[:12]))
        self.assertEqual(hits, [], '疑似真实 Key 被提交：%s' % '；'.join(hits[:5]))


if __name__ == '__main__':
    unittest.main(verbosity=2)
