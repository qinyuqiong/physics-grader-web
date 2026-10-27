/**
 * grader/review.js — 人工复核（P1-5 / M5）
 *
 * - reviewReasons(student)：需复核原因（判分失败 / 判分异常 / 姓名待确认 / 缺姓名 / 分数不一致）
 * - reviewList(students)：需复核学生（按 idx 升序）
 * - applyQuestionScores(result, edits)：按逐题编辑重算总分与对错（不可变，负分归零、缺省保留原值）
 * - classSummary(students, absentNames, nowIso)：定稿用班级统计（复用 stats.summaryFromRows，含缺交）
 *
 * 浏览器挂 window.GraderReview；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderReview = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  function resolveStats() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderStats) return globalThis.GraderStats
    if (typeof require === 'function') return require('./stats.js')
    throw new Error('缺少依赖模块: GraderStats')
  }

  function sumQuestions(questions) {
    return (questions || []).reduce(function (a, q) { return a + (Number(q.score) || 0) }, 0)
  }

  function reviewReasons(student) {
    const out = []
    if (!student) return out
    const gst = student.grading_status || 'pending'
    if (gst === 'failed') out.push({ code: 'failed', label: '判分失败' })
    if (gst === 'pending' && student.error_summary) out.push({ code: 'error', label: '判分异常' })
    if (gst === 'graded') {
      if (student.name_confidence === 'low') out.push({ code: 'name', label: '姓名待确认' })
      if (!student.name) out.push({ code: 'noname', label: '缺姓名' })
      const r = student.grading_result || {}
      if (Number.isFinite(r.score) && Math.abs(r.score - sumQuestions(r.questions)) > 1e-9) {
        out.push({ code: 'sum', label: '分数不一致' })
      }
    }
    return out
  }

  function reviewList(students) {
    return (students || [])
      .filter(function (s) { return reviewReasons(s).length > 0 })
      .slice()
      .sort(function (a, b) { return (a.idx || 0) - (b.idx || 0) })
  }

  /** 逐题编辑：[{score, correct}]（按 questions 顺序）；返回新 result（score = 逐题和） */
  function applyQuestionScores(result, edits) {
    const src = result || {}
    const qs = Array.isArray(src.questions) ? src.questions : []
    const next = qs.map(function (q, i) {
      const e = (edits || [])[i] || {}
      let score = Number(e.score)
      if (!isFinite(score) || score < 0) score = Number(q.score) || 0
      const correct = e.correct != null ? !!e.correct : score > 0
      return Object.assign({}, q, { score: score, correct: correct })
    })
    return Object.assign({}, src, { questions: next, score: sumQuestions(next) })
  }

  /** 定稿统计：已判学生 + 缺交按 0 分，附定稿元信息（ungradedCount = 未判且未计缺交者） */
  function classSummary(students, absentNames, nowIso) {
    const statsMod = resolveStats()
    const all = students || []
    const rows = all.filter(function (s) { return s.grading_status === 'graded' })
    const absent = absentNames || []
    const sum = statsMod.summaryFromRows(rows, absent)
    return Object.assign({}, sum, {
      gradedCount: rows.length,
      absentCount: absent.length,
      ungradedCount: Math.max(0, all.length - rows.length),
      finalizedAt: nowIso || null,
    })
  }

  return { reviewReasons, reviewList, applyQuestionScores, classSummary }
})
