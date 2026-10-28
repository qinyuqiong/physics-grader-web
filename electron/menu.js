/**
 * electron/menu.js — 应用菜单（P6-1 E3）
 *
 * 只放教师真的会用到的项，不做「功能大全」：
 *   文件：打开数据目录（备份/迁移）、退出
 *   视图：刷新、缩放、全屏（投影演示时会用）、开发者工具（排障）
 *   帮助：使用说明、关于（版本号可查，便于报问题）
 */
const path = require('path')
const fs = require('fs')
const { Menu, shell, dialog, app } = require('electron')

/**
 * @param {{dataDir:string, resourcesPath:string}} opts
 * @returns {Electron.Menu}
 */
function buildMenu(opts) {
  const dataDir = opts.dataDir || ''
  const resPath = opts.resourcesPath || ''

  function openDataDir() {
    if (!dataDir) return
    shell.openPath(dataDir).then(function (err) {
      if (err) {
        dialog.showErrorBox('无法打开数据目录', dataDir + '\n\n' + err)
      }
    })
  }

  function openManual() {
    const manual = path.join(resPath, '使用说明.txt')
    if (fs.existsSync(manual)) {
      shell.openPath(manual)
      return
    }
    dialog.showMessageBox({
      type: 'info',
      title: '使用说明',
      message: '使用说明',
      detail: '1. 首次使用：在「设置」页填写 API Key 与模型\n' +
              '2. 数据位置：' + dataDir + '\n' +
              '3. 备份方式：复制整个数据目录\n' +
              '4. 升级方式：解压新版本覆盖程序目录（数据在程序目录之外，不受影响）',
    })
  }

  function showAbout() {
    const pkgVersion = app.getVersion()
    dialog.showMessageBox({
      type: 'info',
      title: '关于',
      message: '物理作业批改',
      detail: '版本：' + pkgVersion + '\n' +
              'Electron：' + process.versions.electron + '\n' +
              'Chromium：' + process.versions.chrome + '\n' +
              'Node：' + process.versions.node + '\n\n' +
              '数据目录：' + dataDir + '\n\n' +
              '本机运行，作业图片与 API Key 不出本机。',
    })
  }

  return Menu.buildFromTemplate([
    {
      label: '文件',
      submenu: [
        { label: '打开数据目录', click: openDataDir },
        { type: 'separator' },
        { label: '退出', role: 'quit' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', role: 'reload' },
        { type: 'separator' },
        { label: '实际大小', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '全屏', role: 'togglefullscreen' },
        { label: '开发者工具', role: 'toggleDevTools' },
      ],
    },
    {
      label: '帮助',
      submenu: [
        { label: '使用说明', click: openManual },
        { label: '关于', click: showAbout },
      ],
    },
  ])
}

module.exports = { buildMenu: buildMenu }
