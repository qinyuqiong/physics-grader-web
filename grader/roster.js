/**
 * grader/roster.js — 班级名册（P1-4 / M2）
 *
 * - parseNames(text)：文本域内容 → 姓名数组（按行/中英文逗号/顿号/分号切分，去空白、保序去重）
 * - absentCandidates(rosterNames, students)：名册中未出现在本次任务学生名单里的姓名（缺交候选）
 *
 * 浏览器挂 window.GraderRoster；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderRoster = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  function parseNames(text) {
    const seen = {}
    const out = []
    String(text == null ? '' : text).split(/[\r\n,，、;；]+/).forEach(function (raw) {
      const n = raw.trim()
      if (!n || seen[n]) return
      seen[n] = 1
      out.push(n)
    })
    return out
  }

  function absentCandidates(rosterNames, students) {
    const submitted = {}
    ;(students || []).forEach(function (s) {
      if (!s) return
      const n = s.name == null ? '' : String(s.name).trim()
      if (n) submitted[n] = 1
    })
    const out = []
    const seen = {}
    ;(rosterNames || []).forEach(function (raw) {
      const n = raw == null ? '' : String(raw).trim()
      if (!n || submitted[n] || seen[n]) return
      seen[n] = 1
      out.push(n)
    })
    return out
  }

  return { parseNames, absentCandidates }
})
