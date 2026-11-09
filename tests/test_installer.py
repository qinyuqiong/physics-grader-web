#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/test_installer.py — Windows 安装器的静态契约测试

设计原则同 test_electron.py：**不需要真打 100MB 安装包即可运行**。
真实安装/启动/卸载由人工清单（docs/安装包构建与验证.md 的 I1–I8）覆盖；
这里只锁「配置一旦被改坏，用户体验必然受损」的硬约束。

覆盖：
  I1 配置：向导模式、桌面快捷方式 always、按用户安装、允许改目录、装完即启动
  I2 卸载：不删数据目录、注册表显示名与图标
  I3 构建脚本：存在、可编译、含产物完整性校验与镜像兜底
  I4 行为：应用目录不完整时必须拒绝打包（不能产出启动不了的安装包）
  I5 依赖：electron-builder 已进 devDependencies 并锁定

运行：python tests/test_installer.py   （预期：全部通过，退出码 0）
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
ELECTRON = os.path.join(APP, 'electron')
BUILDER_YML = os.path.join(ELECTRON, 'builder.yml')
BUILD_SCRIPT = os.path.join(APP, 'scripts', 'build_installer.py')
BUILDER_CLI = os.path.join(ELECTRON, 'node_modules', 'electron-builder', 'out', 'cli', 'cli.js')


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def yml_value(text, key):
    """从 yml 里取顶层/嵌套单层键的值（本文件结构简单，无需引入 yaml 依赖）"""
    m = re.search(r'^\s*%s:\s*(.+?)\s*$' % re.escape(key), text, re.M)
    return m.group(1).strip() if m else None


class ConfigTest(unittest.TestCase):
    """I1/I2：安装体验的硬约束，改坏了用户一定感知"""

    @classmethod
    def setUpClass(cls):
        cls.yml = read(BUILDER_YML)

    def test_wizard_mode(self):
        """必须是向导式（欢迎/选目录/完成），不能一键静默装到默认位置"""
        self.assertEqual(yml_value(self.yml, 'oneClick'), 'false')

    def test_desktop_shortcut_always(self):
        """桌面快捷方式是本次交付的核心诉求：always 表示用户取消勾选也创建"""
        self.assertEqual(yml_value(self.yml, 'createDesktopShortcut'), 'always')
        self.assertEqual(yml_value(self.yml, 'shortcutName'), '物理作业批改')

    def test_per_user_install_no_uac(self):
        """按用户安装到 %LOCALAPPDATA%\\Programs，避免 UAC 打断安装流程"""
        self.assertEqual(yml_value(self.yml, 'perMachine'), 'false')
        self.assertEqual(yml_value(self.yml, 'allowToChangeInstallationDirectory'), 'true')

    def test_run_after_finish(self):
        """装完直接启动，用户第一步就见到界面"""
        self.assertEqual(yml_value(self.yml, 'runAfterFinish'), 'true')

    def test_uninstall_keeps_data(self):
        """卸载不得删除 %APPDATA% 里的数据库与作业图片"""
        self.assertEqual(yml_value(self.yml, 'deleteAppDataOnUninstall'), 'false')

    def test_chinese_installer_ui(self):
        """安装界面走简体中文（2052 = zh-CN）"""
        self.assertIn('language: "2052"', self.yml)
        self.assertIn('zh_CN', self.yml)

    def test_icons_exist(self):
        """安装器/卸载器/主程序图标必须是真实存在的文件"""
        for rel in re.findall(r'(build/[\w.\-]+\.ico)', self.yml):
            self.assertTrue(os.path.isfile(os.path.join(ELECTRON, rel)), '图标缺失：%s' % rel)
        self.assertIn('icon: build/icon.ico', self.yml)
        self.assertIn('installerIcon: build/icon.ico', self.yml)

    def test_artifact_name_has_version(self):
        """安装包文件名带版本号，便于区分多个版本共存"""
        self.assertIn('物理作业批改-${version}-安装包', self.yml)

    def test_target_is_nsis_x64(self):
        self.assertIn('target: nsis', self.yml)
        self.assertIn('- x64', self.yml)


class ScriptTest(unittest.TestCase):
    """I3/I5：构建脚本自身的结构与依赖"""

    def test_script_exists_and_compiles(self):
        self.assertTrue(os.path.isfile(BUILD_SCRIPT), '缺少 scripts/build_installer.py')
        src = read(BUILD_SCRIPT)
        compile(src, BUILD_SCRIPT, 'exec')  # 语法错误会直接抛

    def test_script_guards_incomplete_app_dir(self):
        """脚本必须校验应用目录完整性，否则会打出启动不了的安装包"""
        src = read(BUILD_SCRIPT)
        for marker in ('app.asar', 'app-backend', 'runtime', 'validate_product'):
            self.assertIn(marker, src, '构建脚本缺少完整性校验项：%s' % marker)

    def test_script_uses_prepackaged(self):
        """复用 build_desktop.py 的产物，不重复实现打包逻辑"""
        self.assertIn('--prepackaged', read(BUILD_SCRIPT))

    def test_mirror_fallback(self):
        """首次构建要能从国内镜像取 NSIS/内核，避免直连 GitHub 失败"""
        self.assertIn('npmmirror.com', read(BUILD_SCRIPT))

    def test_electron_builder_pinned_in_dev_deps(self):
        pkg = json.loads(read(os.path.join(ELECTRON, 'package.json')))
        dep = (pkg.get('devDependencies') or {}).get('electron-builder')
        self.assertIsNotNone(dep, 'electron-builder 未进 devDependencies')
        self.assertRegex(dep, r'^[\^~]?\d+\.\d+\.\d+$', '版本写法异常：%r' % dep)

    def test_builder_cli_present_when_installed(self):
        """开发机上应已装好；CI 未装依赖时跳过，不把门禁变成『必须联网』"""
        if not os.path.isdir(os.path.join(ELECTRON, 'node_modules')):
            self.skipTest('electron/node_modules 未安装')
        self.assertTrue(os.path.isfile(BUILDER_CLI), 'electron-builder CLI 缺失')


class BehaviorTest(unittest.TestCase):
    """I4：拒绝打不完整的应用目录（真实执行，不联网、不打包）"""

    def test_rejects_incomplete_product_dir(self):
        if not os.path.isfile(BUILDER_CLI):
            self.skipTest('electron-builder 未安装')
        with tempfile.TemporaryDirectory() as tmp:
            r = subprocess.run(
                [sys.executable, BUILD_SCRIPT, '--product', tmp],
                capture_output=True, text=True, encoding='utf-8', errors='replace', cwd=APP)
            self.assertNotEqual(r.returncode, 0, '空目录竟然打包成功了')
            out = (r.stdout or '') + (r.stderr or '')
            self.assertIn('应用目录不完整', out)

    def test_help_works(self):
        r = subprocess.run([sys.executable, BUILD_SCRIPT, '--help'],
                           capture_output=True, text=True, encoding='utf-8', errors='replace', cwd=APP)
        self.assertEqual(r.returncode, 0)
        self.assertIn('--reuse', r.stdout)


if __name__ == '__main__':
    unittest.main(verbosity=2)
