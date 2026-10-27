/**
 * views/report.js — 班级学情报告视图（P2-1），P2-2 从 app.js 抽出
 *
 * 职责：把 grader/report.js 的纯数据渲染成报告页，并提供导出（复制文本 / 逐题 CSV /
 * 成绩 CSV / 打印）。统计口径全部来自 GraderReport，本模块不参与计算。
 * 依赖由 app.js 通过 init(host) 注入：
 *   host = { $, escapeHtml, toast, showView, db(), currentTask(), openTask(id), startAbsentFlow() }
 *
 * 浏览器挂 window.ReportView。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.ReportView = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  let host = null
  let current = null // 最近一次渲染的报告（导出用）

  function init(h) { host = h; return API }
  function need() {
    if (!host) throw new Error('ReportView 未初始化：请先调用 init(host)')
    return host
  }
  function reportMod() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderReport) return globalThis.GraderReport
    throw new Error('缺少依赖模块: GraderReport')
  }

  function accClass(rate) {
    if (rate >= 0.75) return 'ok'
    if (rate >= 0.5) return 'warn'
    return 'bad'
  }

  function fileName(report, suffix) {
    const m = report.meta || {}
    const base = (m.className || m.taskId || '学情报告') + (m.hwCount ? '_第' + m.hwCount + '次作业' : '')
    return base.replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + suffix + '.csv'
  }

  /** 下载文本文件（CSV 带 BOM，Excel 直接双击不乱码） */
  function downloadText(filename, text) {
    const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a) }, 0)
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text)
    return new Promise(function (resolve, reject) {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      let ok = false
      try { ok = document.execCommand('copy') } catch (e) { ok = false }
      document.body.removeChild(ta)
      ok ? resolve() : reject(new Error('浏览器不允许剪贴板写入'))
    })
  }

  function render(task, students) {
    const h = need()
    const R = reportMod()
    const absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    const report = R.buildReport(students, absent, {
      taskId: task.task_id,
      className: task.class_name,
      hwCount: task.hw_count,
      generatedAt: new Date().toISOString(),
      finalizedAt: task.class_summary && task.class_summary.finalizedAt,
    })
    current = report
    h.$('#reportTitle').textContent = (task.class_name || task.task_id) + ' · 学情报告'
    const c = report.counts, o = report.overall
    let html = '<div class="card">' +
      '<div class="row"><h4 class="grow">概览</h4>' +
      '<span class="muted">生成于 ' + h.escapeHtml(R.formatTime(report.meta.generatedAt)) + '</span></div>' +
      '<div class="statgrid">' +
      '<div class="stat ' + accClass(o.accuracy) + '"><b>' + o.accuracyPercent + '</b><span>全班正确率</span></div>' +
      '<div class="stat"><b>' + o.avgScore + '</b><span>平均分（满分 ' + o.fullScore + '）</span></div>' +
      '<div class="stat"><b>' + R.formatPercent(o.passRate) + '</b><span>及格率（≥60%）</span></div>' +
      '<div class="stat"><b>' + c.graded + ' / ' + c.total + '</b><span>已判 / 名单人数</span></div>' +
      '<div class="stat ' + (c.absent ? 'bad' : '') + '"><b>' + c.absent + '</b><span>缺交（按 0 分计）</span></div>' +
      '<div class="stat ' + (c.ungraded ? 'warn' : '') + '"><b>' + c.ungraded + '</b><span>未判（不计入统计）</span></div>' +
      '</div>' +
      '<p class="rep-note">正确率口径：已判学生得分 ÷（已判学生满分 + 缺交学生满分），未判学生不计入；与详情页、定稿统计一致。</p>' +
      '</div>'

    if (report.hardQuestions.length) {
      html += '<div class="card"><div class="row"><h4 class="grow">需重讲的题</h4>' +
        '<span class="muted">错误率 ≥ 50%</span></div><ul class="rep-list">' +
        report.hardQuestions.map(function (x) {
          return '<li><b>第' + x.q + '题</b> 错误率 ' + R.formatPercent(x.errorRate) +
            '（' + x.correctCount + '/' + x.totalCount + ' 正确）· 错：' + h.escapeHtml(x.wrongNames.join('、')) + '</li>'
        }).join('') + '</ul></div>'
    }

    html += '<div class="card"><div class="row"><h4 class="grow">逐题错误率</h4>' +
      '<span class="muted">按错误率降序</span></div>' +
      (report.perQuestion.length
        ? '<table class="tb" style="margin-top:8px"><thead><tr><th>题号</th><th class="num">正确/应答</th>' +
          '<th class="num">错误率</th><th>处置</th><th>错误学生</th></tr></thead><tbody>' +
          report.perQuestion.map(function (x) {
            return '<tr><td>' + x.q + '</td><td class="num">' + x.correctCount + ' / ' + x.totalCount + '</td>' +
              '<td class="num">' + R.formatPercent(x.errorRate) + '</td>' +
              '<td><span class="lv ' + x.level + '">' + ({ hard: '重讲', watch: '关注', ok: '通过' }[x.level] || '') + '</span></td>' +
              '<td>' + h.escapeHtml(x.wrongNames.join('、') || '—') + '</td></tr>'
          }).join('') + '</tbody></table>'
        : '<div class="empty" style="margin-top:8px"><b>还没有逐题数据</b>判分完成后这里会出现每题的正确率。</div>') +
      '</div>'

    if (report.weakStudents.length) {
      html += '<div class="card"><div class="row"><h4 class="grow">薄弱学生</h4>' +
        '<span class="muted">正确率 < 60%</span></div><ul class="rep-list">' +
        report.weakStudents.map(function (w) {
          return '<li><b>' + h.escapeHtml(w.name) + '</b> ' + w.score + '/' + w.totalScore +
            '（' + R.formatPercent(w.accuracy) + '）' +
            (w.wrongQs.length ? '· 失分题：' + w.wrongQs.join('、') : '') + '</li>'
        }).join('') + '</ul></div>'
    }

    if (report.commonErrors.length) {
      html += '<div class="card"><h4>常见错误</h4><ul class="rep-list">' +
        report.commonErrors.map(function (s) { return '<li>' + h.escapeHtml(s) + '</li>' }).join('') + '</ul></div>'
    }

    html += '<div class="card"><div class="row"><h4 class="grow">缺交名单' +
      (c.absent ? '（' + c.absent + ' 人）' : '') + '</h4>' +
      '<button class="btn btn-sm" id="btnReportAbsent" type="button">修改缺交</button></div>' +
      (report.absentNames.length
        ? '<div style="margin-top:8px">' + report.absentNames.map(function (n) {
          return '<span class="st failed" style="margin:2px 6px 2px 0">' + h.escapeHtml(n) + '</span>'
        }).join('') + '</div>'
        : '<div class="empty" style="margin-top:8px"><b>未标记缺交</b>点「缺交确认」按名册核对，缺交按 0 分计入统计。</div>') +
      '</div>'

    h.$('#reportBody').innerHTML = html
    const fix = h.$('#btnReportAbsent')
    if (fix) fix.onclick = function () {
      Promise.resolve(h.startAbsentFlow()).then(function (sel) { if (sel) open(task.task_id) })
    }
  }

  function open(taskId) {
    const h = need()
    h.$('#reportBody').innerHTML = '<span class="sk w40"></span><span class="sk w80"></span><span class="sk w60"></span>'
    h.showView('report')
    return Promise.all([h.db().getTask(taskId), h.db().listStudents(taskId)]).then(function (rs) {
      render(rs[0], rs[1])
    }).catch(function (e) {
      h.$('#reportBody').innerHTML = '<div class="empty" style="border-color:#f2c9c3">' +
        '<b style="color:#a92a1f">报告生成失败</b>' + h.escapeHtml(e && e.message ? e.message : e) + '</div>'
    })
  }

  /** 绑定本模块负责的按钮（在 app.js bindWizard 中调用一次） */
  function bind() {
    const h = need()
    const curId = function () {
      const cur = h.currentTask()
      return cur ? cur.task.task_id : null
    }
    h.$('#btnReport').onclick = function () {
      const id = curId()
      if (id) open(id)
    }
    h.$('#btnReportBack').onclick = function () {
      const id = curId()
      if (id) h.openTask(id)
      else h.loadTasks()
    }
    h.$('#btnCopyReport').onclick = function () {
      if (!current) return
      copyText(reportMod().toTextReport(current))
        .then(function () { h.toast('文本报告已复制，可直接粘贴到班级群') })
        .catch(function (e) { h.toast('复制失败：' + (e && e.message ? e.message : e)) })
    }
    h.$('#btnCsvQuestions').onclick = function () {
      if (!current) return
      downloadText(fileName(current, '逐题'), reportMod().toCsv(current))
      h.toast('已导出逐题 CSV')
    }
    h.$('#btnCsvScores').onclick = function () {
      if (!current) return
      downloadText(fileName(current, '成绩'), reportMod().toScoreCsv(current))
      h.toast('已导出成绩 CSV')
    }
    h.$('#btnPrintReport').onclick = function () { window.print() }
  }

  const API = { init, bind, render, open, downloadText, copyText }
  return API
})
