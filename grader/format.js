/**
 * grader/format.js — 班级键 / 文件名净化 / 任务 ID（纯函数）
 * 口径与 app.py（sanitize/class_key/now_stamp）保持一致，回归基线。
 * 浏览器挂 window.GraderFormat；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GraderFormat = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /** '9年级2班_第2次作业' → '9年级2班'；无后缀原样返回 */
  function classKey(className) {
    const raw = className == null ? '' : String(className)
    const stripped = raw.replace(/_第.*?次作业$/, '').trim()
    if (stripped) return stripped
    return raw.trim() || '未命名班级'
  }

  /** 清理文件名/目录名非法字符；空则回退「未命名」（同 app.py.sanitize） */
  function sanitizeName(name) {
    let n = name == null ? '' : String(name)
    n = n.trim()
    n = n.replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    n = n.replace(/^[ .]+/, '').replace(/[ .]+$/, '')
    return n || '未命名'
  }

  /** 任务 ID：班级键_第N次作业_时间戳 */
  function taskId(classKeyStr, hwCount, stamp) {
    return classKeyStr + '_第' + hwCount + '次作业_' + stamp
  }

  /** 本地时间戳 YYYYMMDD_HHMMSS */
  function nowStamp(date) {
    const d = date || new Date()
    const p = (n) => String(n).padStart(2, '0')
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds())
  }

  function fmtBytes(n) {
    const v = Number(n) || 0
    if (v < 1024) return v + ' B'
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + ' KB'
    return (v / 1024 / 1024).toFixed(1) + ' MB'
  }

  return { classKey, sanitizeName, taskId, nowStamp, fmtBytes }
})
