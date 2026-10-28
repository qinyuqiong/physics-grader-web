/**
 * electron/tray.js — 系统托盘（P6-1 E3）
 *
 * 托盘解决的是「窗口被最小化后找不回来」：点图标恢复窗口，右键给出
 * 打开界面 / 打开数据目录（备份用）/ 退出 三个动作。
 *
 * 注意：关窗即退出（方案 A4），托盘不承担「常驻后台」职责——
 * 那会让老师以为关掉了，实际 python 还在跑，占着端口。
 */
const path = require('path')
const { Tray, Menu, nativeImage } = require('electron')

const TIP = '物理作业批改'

/**
 * @param {{onOpen:Function, onOpenDataDir:Function, onQuit:Function}} opts
 * @returns {Tray}
 */
function createTray(opts) {
  const iconPath = path.join(__dirname, 'assets', 'icon.png')
  let image = nativeImage.createFromPath(iconPath)
  if (image.isEmpty()) {
    // 图标缺失不该让整个应用起不来：退化为空图，托盘仍可用（只是看不见）
    console.warn('[警告] 托盘图标缺失：' + iconPath)
    image = nativeImage.createEmpty()
  } else {
    image = image.resize({ width: 16, height: 16 })
  }

  const tray = new Tray(image)
  tray.setToolTip(TIP)

  const menu = Menu.buildFromTemplate([
    {
      label: '打开界面',
      click: function () { opts.onOpen() },
    },
    {
      label: '打开数据目录',
      click: function () { opts.onOpenDataDir() },
    },
    { type: 'separator' },
    {
      label: '退出',
      click: function () { opts.onQuit() },
    },
  ])
  tray.setContextMenu(menu)

  // 左键单击恢复窗口（Windows 习惯）
  tray.on('click', function () { opts.onOpen() })

  return tray
}

module.exports = { createTray: createTray }
