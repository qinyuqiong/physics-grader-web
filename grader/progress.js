/**
 * grader/progress.js — 任务进度（P1-3 进度实时化）
 *
 * - mergeProgress(progress, stage, patch)：不可变合并，保留其它阶段（如 gate），覆盖目标阶段字段
 * - snapshot(task)：渲染用快照 {stage, done, failed, total, percent, label}；无进度返回 null
 * - createProgressSaver(saveFn)：至多一个在途写入，期间的多次 push 合并为一次补写。
 *   目的：① 逐生落库不淹没服务端；② 写入串行化，避免旧值后到覆盖新值。
 *
 * 浏览器挂 window.GraderProgress；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderProgress = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  function mergeProgress(progress, stage, patch) {
    const base = Object.assign({}, progress || {})
    base[stage] = Object.assign({}, base[stage] || {}, patch || {})
    return base
  }

  function snapshot(task) {
    const g = task && task.progress && task.progress.grading
    if (!g) return null
    const total = Math.max(0, Number(g.total) || 0)
    const rawDone = Math.max(0, Number(g.done) || 0)
    const done = total ? Math.min(total, rawDone) : rawDone
    return {
      stage: g.stage || '',
      done: done,
      failed: Number(g.failed) || 0,
      total: total,
      percent: total ? Math.round(done / total * 100) : 0,
      label: total ? done + ' / ' + total : '',
    }
  }

  /**
   * 串行化进度写入器。
   * saveFn(payload) 返回 Promise；失败只吞掉（判分不能因进度落库失败而中断），
   * 下一次 push 会带着最新值重写。
   */
  function createProgressSaver(saveFn) {
    let inFlight = null
    let queued = null
    let closed = false

    function drain() {
      if (closed || inFlight || queued == null) return inFlight || Promise.resolve()
      const payload = queued
      queued = null
      inFlight = Promise.resolve()
        .then(function () { return saveFn(payload) })
        .catch(function () { /* 落库失败不阻断；下次 push 带最新值重试 */ })
        .then(function () {
          inFlight = null
          return drain()
        })
      return inFlight
    }

    return {
      push: function (payload) { queued = payload; return drain() },
      flush: function () { return drain() },
      close: function () { closed = true },
    }
  }

  return { mergeProgress, snapshot, createProgressSaver }
})
