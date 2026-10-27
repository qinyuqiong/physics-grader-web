/**
 * grader/stats.js — 统计口径（纯函数）
 * 逐行回归基线：.workbuddy/skills/grading-dir-grader/scripts/grade_results.py
 *   - overallAccuracy = Σscore / ΣtotalScore，保留 4 位
 *   - perQuestionStats.totalCount 含缺交；errorRate = 1 - correct/total，保留 4 位
 *   - commonErrors 缺省从错题 comment 归纳（可被调用方覆盖）
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderStats = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  const round4 = (x) => Math.round(x * 10000) / 10000

  /** 单生得分：Σquestions.score（无 score 字段时 correct=1/0）；支持半对 0.5 */
  function studentScoreOf(questions) {
    return (questions || []).reduce((acc, q) => {
      const s = Number.isFinite(q.score) ? q.score : (q.correct ? 1 : 0)
      return acc + s
    }, 0)
  }

  /** 全班统计（students: [{name, score, totalScore, questions:[{q, correct, standardAnswer, ...}]}]） */
  function computeClassSummary(students, opts) {
    opts = opts || {}
    const list = Array.isArray(students) ? students : []
    const totalQ = list.reduce((a, s) => a + (Number(s.totalScore) || 0), 0) || 1
    const gotQ = list.reduce((a, s) => a + (Number(s.score) || 0), 0)
    const overallAccuracy = round4(gotQ / totalQ)

    const qSet = Array.from(new Set(
      list.flatMap((s) => (s.questions || []).map((q) => q.q))
    )).sort((a, b) => a - b)
    const nStu = list.length || 1

    const perQuestionStats = qSet.map((q) => {
      const correctCount = list.filter((s) =>
        (s.questions || []).some((x) => x.q === q && x.correct)
      ).length
      return { q, correctCount, totalCount: nStu, errorRate: round4(1 - correctCount / nStu) }
    })

    let commonErrors = opts.commonErrors
    if (!commonErrors) {
      commonErrors = []
      const stdMap = {}
      for (const s of list) {
        for (const q of (s.questions || [])) {
          if (!(q.q in stdMap)) stdMap[q.q] = q.standardAnswer || ''
        }
      }
      for (const q of qSet) {
        const wrong = list
          .filter((s) => !(s.questions || []).some((x) => x.q === q && x.correct))
          .map((s) => s.name)
        if (wrong.length) {
          const std = q in stdMap ? stdMap[q] : '?'
          commonErrors.push('第' + q + '题：标准答案「' + std + '」，错误/缺交：' + wrong.join('、') + '。')
        }
      }
    }
    return { overallAccuracy, perQuestionStats, commonErrors }
  }

  /**
   * 名册缺交补 0（回归 grade_results.py 第 2 步）。
   * 注意：产品化流程中「是否计入缺交」由 M2 弹窗确认后决定，调用方只传确认过的 absentNames。
   */
  function withAbsentStudents(students, absentNames, stdMap, totalQuestions) {
    const list = (students || []).slice()
    const submitted = new Set(list.map((s) => s.name))
    const qs = Object.keys(stdMap || {}).map(Number).sort((a, b) => a - b)
    for (const name of (absentNames || [])) {
      if (submitted.has(name)) continue
      list.push({
        name,
        imagePaths: [],
        questions: qs.map((q) => ({
          q,
          correct: false,
          studentAnswer: '缺交',
          standardAnswer: stdMap[q] || '',
          comment: '名册中有该学生，但本次未提交作业（缺交），按0分计。',
        })),
        score: 0,
        totalScore: totalQuestions || qs.length,
        summary: '本次未提交作业，缺交。',
      })
    }
    return list
  }

  /** DB students 行 → 统计入参（snake_case → {name, score, totalScore, questions}） */
  function rowsToStudents(rows) {
    return (rows || []).map(function (s) {
      const r = (s && s.grading_result) || {}
      return {
        name: (s && s.name) || '',
        score: Number(s && s.score) || 0,
        totalScore: Number(s && s.total_score) || 0,
        questions: Array.isArray(r.questions) ? r.questions : [],
      }
    })
  }

  /**
   * 含缺交的全班统计（P1-4）：已判学生 + 缺交名单按 0 分补入分母。
   * 缺交学生满分取已判学生中的最高总分（无则回退 0）。
   */
  function summaryFromRows(rows, absentNames, opts) {
    opts = opts || {}
    const list = rowsToStudents(rows)
    if (!list.length) return computeClassSummary([])
    let full = 0
    list.forEach(function (s) { if (s.totalScore > full) full = s.totalScore })
    const stdMap = {}
    list.forEach(function (s) {
      (s.questions || []).forEach(function (q) {
        if (!(q.q in stdMap)) stdMap[q.q] = q.standardAnswer || ''
      })
    })
    const withAbsent = withAbsentStudents(list, absentNames || [], stdMap,
      opts.fullScore != null ? opts.fullScore : full)
    return computeClassSummary(withAbsent)
  }

  return { computeClassSummary, withAbsentStudents, studentScoreOf, rowsToStudents, summaryFromRows }
})
