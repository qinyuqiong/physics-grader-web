/**
 * electron/main.js — Electron 主进程（P6-1 E1 + E2）
 *
 * 设计要点（详见 docs/Electron桌面化方案.md）：
 *   1. Electron 只做壳：窗口载入本机后端地址，界面仍由 Python 伺服
 *      → 前端一行不改，109 项 E2E 断言全部继续有效
 *   2. 安全默认不可回退：nodeIntegration=false、contextIsolation=true、sandbox=true
 *      前端是普通网页，不需要任何 Node 能力；放开一项等于把文件系统交给页面
 *   3. 先 show:false 再 ready-to-show：消除启动白屏
 *   4. Electron 是宿主：自己解析数据目录、自己起 Python 后端、退出时显式收尸
 *      （服务端 GRADER_PARENT_PID watchdog 是第二道保险，不是第一道）
 *   5. 单实例锁：双击两次只允许一个窗口，避免两个后端抢同一个 SQLite
 */

/**
 * 纯 Node 模式护栏（必须在 require('electron') 之前）。
 * WorkBuddy 等 Electron 宿主会设置 ELECTRON_RUN_AS_NODE=1，子进程会继承；
 * 此时 Electron 退化为纯 Node，require('electron') 只返回包路径字符串，
 * app 为 undefined，报错是难懂的 "Cannot read properties of undefined (reading 'whenReady')"。
 * 双击 exe 不会有此变量，但从宿主终端启动会踩到——提前拦下并给可执行提示。
 */
if (process.env.ELECTRON_RUN_AS_NODE) {
  console.error('[错误] 检测到 ELECTRON_RUN_AS_NODE=1：Electron 已退化为纯 Node，无法创建窗口。')
  console.error('        启动前清除该变量：bash 用 unset ELECTRON_RUN_AS_NODE，cmd 用 set ELECTRON_RUN_AS_NODE=')
  process.exit(2)
}

const path = require('path')
const { app, BrowserWindow, dialog, Menu, ipcMain, Notification } = require('electron')
const B = require('./backend')
const trayMod = require('./tray')
const menuMod = require('./menu')

/** 纸面色，与 styles/app.css 的 --paper 一致，减少窗口出现的白闪 */
const BACKGROUND = '#eef0ec'

/**
 * 启动加载页（data: URI，不依赖网络也不依赖后端）。
 * 后端要 1~2 秒才就绪，这段时间必须有可见反馈——否则老师双击后看不到任何反应，
 * 会以为没启动成功而反复点击。配色与纸面一致，避免窗口出现时白闪。
 */
function loadingPage() {
  const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<style>' +
    'html,body{height:100%;margin:0}' +
    'body{background:#eef0ec;color:#14181b;display:flex;flex-direction:column;' +
    'align-items:center;justify-content:center;gap:14px;' +
    'font-family:"Source Han Sans SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif}' +
    '.t{font-size:15px;font-weight:700;letter-spacing:.02em}' +
    '.bar{width:180px;height:2px;background:rgba(23,69,110,.15);overflow:hidden;border-radius:2px}' +
    '.bar i{display:block;width:60px;height:100%;background:#17456e;animation:mv 1.1s ease-in-out infinite}' +
    '@keyframes mv{0%{transform:translateX(-60px)}100%{transform:translateX(180px)}}' +
    '.d{font-size:12px;color:#5d6469}' +
    '@media (prefers-reduced-motion:reduce){.bar i{animation:none;width:100%}}' +
    '</style></head><body>' +
    '<div class="t">正在启动本地服务…</div>' +
    '<div class="bar"><i></i></div>' +
    '<div class="d">首次启动需要几秒，请勿重复双击</div>' +
    '</body></html>'
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html)
}

let mainWindow = null
let backend = null
let tray = null
let dataDir = ''
let quitting = false

/** 通知节流：判分完成可能连续触发多条，同标题 4 秒内只弹一次 */
const notifySeen = Object.create(null)

/* ---------------- 窗口 ---------------- */

function createWindow(url) {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: '物理作业批改',
    backgroundColor: BACKGROUND,
    show: false,
    autoHideMenuBar: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })

  // 先隐藏、渲染就绪后再显示，避免白屏
  win.once('ready-to-show', function () {
    win.show()
  })

  win.on('closed', function () {
    mainWindow = null
  })

  win.loadURL(url)
  return win
}

/* ---------------- 后端 ---------------- */

/**
 * 解析窗口应加载的地址。
 * - GRADER_URL 存在：调试用，直接指向已在跑的服务（不起后端）
 * - 否则：自己起 Python 后端，等它就绪后返回其地址
 */
async function resolveTargetUrl() {
  if (process.env.GRADER_URL) {
    dataDir = B.resolveDataDir()
    return process.env.GRADER_URL
  }

  const appPath = app.getAppPath()
  const repoRoot = path.dirname(appPath)
  const paths = B.resolvePaths(repoRoot, process.resourcesPath)
  dataDir = B.resolveDataDir()

  backend = await B.startBackend({
    pythonExe: paths.runtimePython,
    serverPath: paths.serverPath,
    appRoot: paths.backendRoot,
    dataDir: dataDir,
    parentPid: process.pid,
    onLog: function (line) {
      const t = String(line).trim()
      if (t) console.log('[backend] ' + t)
    },
  })
  return backend.url
}

/** 显式收尸：不等子进程自然退出，避免关窗后端口仍被占用 */
function stopBackend() {
  if (!backend || !backend.child || backend.child.killed) {
    backend = null
    return
  }
  try {
    backend.child.kill()
  } catch (e) {
    /* 子进程已退出 */
  }
  backend = null
}

/* ---------------- 桌面能力（E3） ---------------- */

function setupDesktop() {
  Menu.setApplicationMenu(menuMod.buildMenu({
    dataDir: dataDir,
    resourcesPath: process.resourcesPath,
  }))

  tray = trayMod.createTray({
    onOpen: function () {
      if (!mainWindow) return
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    },
    onOpenDataDir: function () {
      require('electron').shell.openPath(dataDir)
    },
    onQuit: function () {
      app.quit()
    },
  })

  ipcMain.on('grader:notify', function (event, payload) {
    const title = (payload && payload.title) || '物理作业批改'
    const body = (payload && payload.body) || ''
    const now = Date.now()
    const last = notifySeen[title] || 0
    if (now - last < 4000) return
    notifySeen[title] = now
    if (!Notification.isSupported()) return
    new Notification({ title: title, body: body, silent: false }).show()
  })
}

/* ---------------- 启动 ---------------- */

async function boot() {
  // 先给可见反馈，再起后端（顺序不可反：反了就是"双击后一两秒毫无反应"）
  mainWindow = createWindow(loadingPage())
  setupDesktop()

  let url
  try {
    url = await resolveTargetUrl()
  } catch (e) {
    const detail = e && e.message ? e.message : String(e)
    dialog.showErrorBox(
      '后端启动失败',
      'Python 后端未能启动，界面无法加载。\n\n原因：' + detail +
      '\n\n排查：\n' +
      '1. 确认端口 8731~8770 未被占用\n' +
      '2. 确认安装目录完整（runtime\\python.exe 与 server\\app.py 存在）\n' +
      '3. 数据目录：' + B.resolveDataDir()
    )
    app.quit()
    return
  }

  if (mainWindow) mainWindow.loadURL(url)
}

/* 单实例：第二次双击只唤起已有窗口，不起第二个后端 */
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', function () {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
  })

  app.whenReady().then(boot)

  // macOS：点 Dock 图标且无窗口时重建
  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) boot()
  })

  app.on('window-all-closed', function () {
    app.quit()
  })

  // 退出前收后端；用标志防止重复 kill
  app.on('before-quit', function () {
    if (quitting) return
    quitting = true
    stopBackend()
  })

  // 兜底：进程即将结束时再收一次（异常退出路径）
  process.on('exit', stopBackend)
}
