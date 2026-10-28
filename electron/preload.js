/**
 * electron/preload.js — 页面与主进程之间唯一的桥（P6-1 E3）
 *
 * 暴露面必须最小：**只给 notify 一个方法**。
 * 不暴露 ipcRenderer 本体（等于把任意 IPC 通道交给页面）、不暴露 require、
 * 不暴露文件系统——只要页面能碰到这些，nodeIntegration=false + sandbox=true 就白做了。
 *
 * 前端用法（非 Electron 环境自动跳过，浏览器打开时 window.desktop 为 undefined）：
 *   window.desktop && window.desktop.notify('判分完成', '6 人全部出分')
 */
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktop', {
  /**
   * 发一条系统通知。
   * @param {string} title 标题
   * @param {string} body  正文
   */
  notify: function (title, body) {
    ipcRenderer.send('grader:notify', {
      title: String(title == null ? '' : title).slice(0, 120),
      body: String(body == null ? '' : body).slice(0, 400),
    })
  },
})
