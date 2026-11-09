#!/usr/bin/env node
/**
 * electron/pack.js — @electron/packager 的薄封装（P6-1 E4）
 *
 * 职责单一：把 electron/ 打成 win32-x64 目录，并把两个额外资源拷进 resources/：
 *   resources/app-backend/  Python 后端（由 scripts/build_desktop.py 暂存）
 *   resources/runtime/      便携 Python（同上）
 *
 * 为什么不在 Python 里直接拼 npx 命令行：
 *   路径含中文与空格，shell 转义易错；编程调用 packager API 更可靠。
 *
 * 用法：node electron/pack.js <backendStaging> <runtimeStaging> <outDir> <version>
 */
const path = require('path')

const pkgLib = require('@electron/packager')
const packager = pkgLib.packager || pkgLib

const [backendDir, runtimeDir, outDir, version] = process.argv.slice(2)

if (!backendDir || !runtimeDir || !outDir) {
  console.error('用法：node electron/pack.js <backendStaging> <runtimeStaging> <outDir> [version]')
  process.exit(2)
}

const electronDir = path.resolve(__dirname)

// Electron 内核 zip 的来源：
//   ELECTRON_ZIP_DIR 指向已解压缓存的目录时直接用本地 zip，完全离线、不校验下载；
//   未设置则由 @electron/packager 自行下载（走 ELECTRON_MIRROR 或官方源）。
const electronZipDir = process.env.ELECTRON_ZIP_DIR || undefined
if (electronZipDir) {
  console.log('使用本地 Electron 内核缓存：' + electronZipDir)
}

packager({
  dir: electronDir,
  name: '物理作业批改',
  platform: 'win32',
  arch: 'x64',
  out: outDir,
  overwrite: true,
  icon: path.join(electronDir, 'build', 'icon.ico'),
  appVersion: version || '0.0.0',
  ...(electronZipDir ? { electronZipDir: electronZipDir } : {}),
  appCopyright: '物理作业批改 · 本机运行',
  // 主进程只 require 内置 electron 与本地文件，运行期不需要任何 npm 依赖
  ignore: [/node_modules/, /\/dist\//, /\.map$/],
  prune: true,
  asar: true,
  extraResource: [backendDir, runtimeDir],
  win32metadata: {
    CompanyName: '',
    FileDescription: '物理作业批改',
    OriginalFilename: '物理作业批改.exe',
    ProductName: '物理作业批改',
    InternalName: '物理作业批改',
  },
})
  .then(function (paths) {
    console.log('打包完成：')
    paths.forEach(function (p) { console.log('  ' + p) })
  })
  .catch(function (e) {
    console.error('打包失败：', e && e.message ? e.message : e)
    process.exit(1)
  })
