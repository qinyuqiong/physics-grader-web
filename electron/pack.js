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
const fs = require('fs')
const os = require('os')
const path = require('path')

const pkgLib = require('@electron/packager')
const packager = pkgLib.packager || pkgLib

const [backendDir, runtimeDir, outDir, version] = process.argv.slice(2)

if (!backendDir || !runtimeDir || !outDir) {
  console.error('用法：node electron/pack.js <backendStaging> <runtimeStaging> <outDir> [version]')
  process.exit(2)
}

const electronDir = path.resolve(__dirname)

/**
 * 找本机已缓存的官方 Electron zip，供离线打包使用。
 * 查找顺序：ELECTRON_ZIP_DIR 环境变量 → 仓库 .cache/electron/ →
 * %LOCALAPPDATA%/electron/Cache/ 下各 hash 子目录（@electron/get 的默认缓存）。
 *
 * 为什么需要它：@electron/get 即便命中 zip 缓存，也仍会联网拉 SHASUMS256.txt；
 * github.com 不可达时 packager 抛 "fetch failed"，而本机 zip 其实是完整可用的。
 */
function findLocalElectronZip() {
  const raw = require(path.join(electronDir, 'package.json')).devDependencies.electron
  const electronVersion = raw.replace(/^[^0-9]*/, '')
  const zipName = 'electron-v' + electronVersion + '-win32-x64.zip'
  const candidates = []
  if (process.env.ELECTRON_ZIP_DIR) candidates.push(process.env.ELECTRON_ZIP_DIR)
  candidates.push(path.resolve(electronDir, '..', '.cache', 'electron'))
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const cacheRoot = path.join(localAppData, 'electron', 'Cache')
  try {
    for (const entry of fs.readdirSync(cacheRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(path.join(cacheRoot, entry.name))
    }
  } catch (e) { /* 没有缓存目录，退回联网下载 */ }
  for (const dir of candidates) {
    const zip = path.join(dir, zipName)
    if (fs.existsSync(zip)) return { dir: dir, zip: zip }
  }
  return null
}

const options = {
  dir: electronDir,
  name: '物理作业批改',
  platform: 'win32',
  arch: 'x64',
  out: outDir,
  overwrite: true,
  icon: path.join(electronDir, 'build', 'icon.ico'),
  appVersion: version || '0.0.0',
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
}

// 找到本地 zip 就走 electronZipDir，完全跳过 @electron/get 的联网下载
const localZip = findLocalElectronZip()
if (localZip) {
  options.electronZipDir = localZip.dir
  console.log('离线使用本地 Electron：' + localZip.zip)
}

packager(options)
  .then(function (paths) {
    console.log('打包完成：')
    paths.forEach(function (p) { console.log('  ' + p) })
  })
  .catch(function (e) {
    console.error('打包失败：', e && e.message ? e.message : e)
    process.exit(1)
  })
