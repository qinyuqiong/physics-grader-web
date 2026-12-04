/**
 * grader/upload.js — 上传结果归一（纯函数）
 *
 * 为什么单独成模块：上传失败若被 filter(r.ok) 静默丢弃，会让「答案图缺一页」变成
 * 「页码整体顺延」——判分时答案键与题目错位，且界面上看不出任何异常（缺陷 D4）。
 * 这里统一做两件事：① 失败显式收集成可读文案；② 按真实页号（item.id）保序，
 * 不因丢页而让后续页面前移。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderUpload = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  function errText(e) {
    if (!e) return '未知错误'
    if (typeof e === 'string') return e
    return e.message ? String(e.message) : String(e)
  }

  /**
   * @param results Promise.all/runPool 的结果数组（元素 {ok:true,value} | {ok:false,error}）
   * @param items   与 results 同序的上传项（需带 id 作为真实页号）
   * @param label   失败文案前缀，如「标准答案图」「学生 3 作业图」
   * @returns {ok: [{page, path}], failures: [string]}   ok 已按 page 升序
   */
  function collectUploads(results, items, label) {
    const ok = []
    const failures = []
    ;(results || []).forEach(function (r, k) {
      const raw = items && items[k] ? items[k].id : null
      const page = Number(raw) || (k + 1)
      if (r && r.ok) {
        ok.push({ page: page, path: (r.value && r.value.path) || r.value })
        return
      }
      failures.push((label || '图片') + '第 ' + page + ' 页：' + errText(r && r.error))
    })
    ok.sort(function (a, b) { return a.page - b.page })
    return { ok: ok, failures: failures }
  }

  return { collectUploads }
})
