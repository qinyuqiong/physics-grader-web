/**
 * grader/report.js — 班级学情报告（P2-1）
 *
 * 把已落库的判分结果整理成教师可直接使用的结论，并支持导出：
 *   - buildReport(students, absentNames, meta)：概览 / 逐题错误率 / 需重讲题 /
 *     薄弱学生 / 常见错误 / 缺交名单
 *   - toTextReport(report)：纯文本（可直接粘贴到班级群、家校沟通）
 *   - toCsv(report)：逐题表 CSV（Excel 可开，带 BOM 由调用方负责）
 *   - toScoreCsv(report)：成绩表 CSV（含缺交 0 分行）
 *   - formatPercent / formatTime：显示格式化
 *
 * 口径：全班正确率与逐题错误率一律复用 grader/stats.js（含缺交按 0 分补入分母），
 * 未判学生不计入分母——与 P1-4/P1-5 的详情页、定稿统计保持一致，不另立口径。
 *
 * 浏览器挂 window.GraderReport；node 走 module.exports。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderReport = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  const PASS_RATE = 0.6   // 及格线（单生正确率）
  const HARD_RATE = 0.5   // 需重讲：半数以上答错
  const WATCH_RATE = 0.3  // 需关注
  const WEAK_RATE = 0.6   // 薄弱学生：正确率低于及格线

  function resolveStats() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderStats) return globalThis.GraderStats
    if (typeof require === 'function') return require('./stats.js')
    throw new Error('缺少依赖模块: GraderStats')
  }

  function round4(x) { return Math.round(x * 10000) / 10000 }

  function formatPercent(rate) {
    const n = Number(rate)
    if (!isFinite(n)) return '—'
    return (n * 100).toFixed(1) + '%'
  }

  function formatTime(iso) {
    if (!iso) return ''
    const d = new Date(iso)
    if (isNaN(d.getTime())) return String(iso)
    const p = function (n) { return String(n).length < 2 ? '0' + n : String(n) }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }

  function isGraded(row) {
    // 兼容纯统计入参（无 grading_status 字段者视为已判）
    return (row && row.grading_status ? row.grading_status === 'graded' : true)
  }
  function qsOf(row) {
    const r = (row && row.grading_result) || {}
    return Array.isArray(r.questions) ? r.questions : []
  }
  function isCorrect(row, q) {
    return qsOf(row).some(function (x) { return x.q === q && x.correct })
  }
  function wrongQsOf(row) {
    return qsOf(row).filter(function (x) { return !x.correct }).map(function (x) { return x.q })
      .sort(function (a, b) { return a - b })
  }
  function nameOf(row, i) {
    const n = (row && row.name) || ''
    return n || ('第' + (i + 1) + '位（未命名）')
  }

  /** 逐题错误率：分母 = 已判 + 缺交（未判不计），错误名单按「已判错误者 → 缺交」排列 */
  function buildPerQuestion(graded, absent) {
    const statsMod = resolveStats()
    const sum = statsMod.summaryFromRows(graded, absent)
    const checked = graded.length + absent.length
    return (sum.perQuestionStats || []).map(function (ps) {
      const wrongNames = graded
        .map(function (row, i) { return isCorrect(row, ps.q) ? null : nameOf(row, i) })
        .filter(function (x) { return !!x })
        .concat(absent)
      const level = ps.errorRate >= HARD_RATE ? 'hard' : (ps.errorRate >= WATCH_RATE ? 'watch' : 'ok')
      return {
        q: ps.q,
        correctCount: ps.correctCount,
        totalCount: checked,
        errorRate: ps.errorRate,
        level: level,
        wrongNames: wrongNames,
      }
    }).sort(function (a, b) { return (b.errorRate - a.errorRate) || (a.q - b.q) })
  }

  /**
   * 生成报告。students 为 DB students 行（snake_case）；absentNames 为已确认缺交名单。
   * meta = {taskId, className, hwCount, generatedAt, finalizedAt}
   */
  function buildReport(students, absentNames, meta) {
    const statsMod = resolveStats()
    const all = Array.isArray(students) ? students.slice() : []
    const absent = Array.isArray(absentNames) ? absentNames.slice() : []
    const graded = all.filter(isGraded)
    const sum = statsMod.summaryFromRows(graded, absent)

    let fullScore = 0
    graded.forEach(function (r) { if ((Number(r.total_score) || 0) > fullScore) fullScore = Number(r.total_score) })

    const scores = graded.map(function (r) { return Number(r.score) || 0 })
    const avgScore = scores.length
      ? Math.round(scores.reduce(function (a, b) { return a + b }, 0) / scores.length * 100) / 100 : 0

    const perQuestion = buildPerQuestion(graded, absent)
    const checked = graded.length + absent.length
    const passed = graded.filter(function (r) {
      const total = Number(r.total_score) || 0
      return total > 0 && (Number(r.score) || 0) / total >= PASS_RATE
    }).length

    const studentRows = graded.map(function (row, i) {
      const total = Number(row.total_score) || 0
      const score = Number(row.score) || 0
      return {
        name: nameOf(row, i),
        score: score,
        totalScore: total,
        accuracy: total > 0 ? round4(score / total) : 0,
        wrongQs: wrongQsOf(row),
      }
    })
    const weakStudents = studentRows
      .filter(function (w) { return w.totalScore > 0 && w.accuracy < WEAK_RATE })
      .sort(function (a, b) { return (a.accuracy - b.accuracy) || (a.name < b.name ? -1 : 1) })

    const m = meta || {}
    return {
      meta: {
        taskId: m.taskId || '',
        className: m.className || '',
        hwCount: m.hwCount == null ? null : m.hwCount,
        generatedAt: m.generatedAt || null,
        finalizedAt: m.finalizedAt || null,
      },
      counts: {
        submitted: all.length,
        graded: graded.length,
        absent: absent.length,
        ungraded: Math.max(0, all.length - graded.length),
        total: all.length + absent.length, // 名单人数（含未判与缺交）
        counted: checked,                  // 计入统计的人数（已判 + 缺交）
      },
      overall: {
        accuracy: sum.overallAccuracy,
        accuracyPercent: formatPercent(sum.overallAccuracy),
        avgScore: avgScore,
        maxScore: scores.length ? Math.max.apply(null, scores) : 0,
        minScore: scores.length ? Math.min.apply(null, scores) : 0,
        fullScore: fullScore,
        passRate: checked ? round4(passed / checked) : 0,
      },
      perQuestion: perQuestion,
      hardQuestions: perQuestion.filter(function (x) { return x.level === 'hard' }),
      watchQuestions: perQuestion.filter(function (x) { return x.level === 'watch' }),
      students: studentRows,
      weakStudents: weakStudents,
      commonErrors: sum.commonErrors || [],
      absentNames: absent,
    }
  }

  function titleOf(report) {
    const m = report.meta || {}
    const cls = m.className || m.taskId || '（未命名班级）'
    return cls + (m.hwCount ? ' · 第' + m.hwCount + '次作业' : '')
  }

  /** 纯文本报告：教师可直接粘贴到班级群/家校沟通 */
  function toTextReport(report) {
    const c = report.counts, o = report.overall
    const lines = []
    lines.push('【班级学情报告】' + titleOf(report))
    if (report.meta.generatedAt) lines.push('生成时间：' + formatTime(report.meta.generatedAt))
    if (report.meta.finalizedAt) lines.push('定稿时间：' + formatTime(report.meta.finalizedAt))
    lines.push('')
    lines.push('应答 ' + c.total + ' 人：已判 ' + c.graded + ' 人' +
      (c.absent ? '，缺交 ' + c.absent + ' 人（按 0 分计）' : '') +
      (c.ungraded ? '，未判 ' + c.ungraded + ' 人（未计入统计）' : ''))
    lines.push('全班正确率 ' + o.accuracyPercent +
      '｜平均分 ' + o.avgScore + '/' + o.fullScore +
      '｜最高 ' + o.maxScore + '｜最低 ' + o.minScore +
      '｜及格率 ' + formatPercent(o.passRate))
    lines.push('')

    if (report.hardQuestions.length) {
      lines.push('■ 需重讲的题（错误率 ≥ ' + formatPercent(HARD_RATE) + '）')
      report.hardQuestions.forEach(function (x) {
        lines.push('  第' + x.q + '题 错误率 ' + formatPercent(x.errorRate) +
          '（' + x.correctCount + '/' + x.totalCount + ' 正确）· 错：' + x.wrongNames.join('、'))
      })
      lines.push('')
    }
    if (report.watchQuestions.length) {
      lines.push('■ 需关注的题（错误率 ' + formatPercent(WATCH_RATE) + '~' + formatPercent(HARD_RATE) + '）')
      report.watchQuestions.forEach(function (x) {
        lines.push('  第' + x.q + '题 错误率 ' + formatPercent(x.errorRate) +
          '（' + x.correctCount + '/' + x.totalCount + ' 正确）· 错：' + x.wrongNames.join('、'))
      })
      lines.push('')
    }
    if (!report.hardQuestions.length && !report.watchQuestions.length) {
      lines.push('■ 逐题情况良好：没有错误率超过 ' + formatPercent(WATCH_RATE) + ' 的题目。')
      lines.push('')
    }
    if (report.weakStudents.length) {
      lines.push('■ 薄弱学生（正确率 < ' + formatPercent(WEAK_RATE) + '）')
      report.weakStudents.forEach(function (w) {
        lines.push('  ' + w.name + ' ' + w.score + '/' + w.totalScore +
          '（' + formatPercent(w.accuracy) + '）' +
          (w.wrongQs.length ? '· 失分题：' + w.wrongQs.join('、') : ''))
      })
      lines.push('')
    }
    if (report.commonErrors.length) {
      lines.push('■ 常见错误')
      report.commonErrors.forEach(function (s) { lines.push('  ' + s) })
      lines.push('')
    }
    if (report.absentNames.length) {
      lines.push('■ 缺交（按 0 分计入统计）')
      lines.push('  ' + report.absentNames.join('、'))
    }
    return lines.join('\n')
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v)
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
  }

  const LEVEL_LABEL = { hard: '重讲', watch: '关注', ok: '通过' }

  /** 逐题表 CSV（按错误率降序） */
  function toCsv(report) {
    const rows = [['题号', '正确人数', '应答人数', '错误率', '处置', '错误学生']]
    report.perQuestion.forEach(function (x) {
      rows.push([x.q, x.correctCount, x.totalCount, formatPercent(x.errorRate),
        LEVEL_LABEL[x.level] || '', x.wrongNames.join(' / ')])
    })
    return rows.map(function (r) { return r.map(csvCell).join(',') }).join('\n')
  }

  /** 成绩表 CSV（已判按正确率降序，缺交 0 分置末） */
  function toScoreCsv(report) {
    const rows = [['姓名', '得分', '满分', '正确率', '失分题']]
    const gradedList = (report.students || []).slice().sort(function (a, b) {
      return (b.accuracy - a.accuracy) || (a.name < b.name ? -1 : 1)
    })
    gradedList.forEach(function (s) {
      rows.push([s.name, s.score, s.totalScore, formatPercent(s.accuracy), s.wrongQs.join('、')])
    })
    ;(report.absentNames || []).forEach(function (n) {
      rows.push([n, 0, report.overall.fullScore, formatPercent(0), '缺交'])
    })
    return rows.map(function (r) { return r.map(csvCell).join(',') }).join('\n')
  }

  return {
    buildReport, toTextReport, toCsv, toScoreCsv, formatPercent, formatTime,
    PASS_RATE, HARD_RATE, WATCH_RATE, WEAK_RATE,
  }
})
