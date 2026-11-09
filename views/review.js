/**
 * views/review.js — 人工复核与定稿（P1-5 / M5），P2-2 从 app.js 抽出
 *
 * 职责：复核卡（原因徽标/得分/入口）、改分弹窗（逐题对错与得分、姓名确认、无明细手工录分）、
 * 定稿写 class_summary。
 * 依赖由 app.js 通过 init(host) 注入：
 *   host = { $, $$, escapeHtml, toast, db(), currentTask(), openTask(id) }
 *
 * 浏览器挂 window.ReviewView。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.ReviewView = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  let host = null

  function init(h) { host = h; return API }
  function need() {
    if (!host) throw new Error('ReviewView 未初始化：请先调用 init(host)')
    return host
  }
  function reviewMod() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderReview) return globalThis.GraderReview
    throw new Error('缺少依赖模块: GraderReview')
  }

  function badgesHtml(student) {
    const h = need()
    return reviewMod().reviewReasons(student).map(function (r) {
      return '<span class="st matching_failed" style="margin-right:4px">' + h.escapeHtml(r.label) + '</span>'
    }).join('')
  }

  function render(task, students) {
    const h = need()
    const box = h.$('#reviewBox')
    if (!box) return
    const list = reviewMod().reviewList(students)
    const canFinalize = task.status === 'review' || task.status === 'graded'
    let html = '<div class="row"><h4 class="grow">人工复核' + (list.length ? '（' + list.length + ' 人）' : '') + '</h4>' +
      (canFinalize ? '<button class="btn btn-sm btn-primary" id="btnFinalize" type="button">定稿并写入班级统计</button>' : '') +
      '</div>'
    if (!list.length) {
      // 空状态必须区分「还没判分」和「判完了确实不用复核」：
      // 以前一律显示「全部学生均已出分」，未判分的任务会被误读为已完成。
      const all = students || []
      const total = all.length
      const graded = all.filter(function (s) { return s.grading_status === 'graded' }).length
      if (!total) {
        html += '<div class="empty" style="margin-top:8px"><b>暂无学生</b>先在上传向导里添加学生并上传作业。</div>'
      } else if (graded === 0) {
        html += '<div class="empty" style="margin-top:8px"><b>尚未判分</b>还没有学生出分。点「开始判分」后，判分失败、姓名待确认或分数不一致的学生会列在这里。</div>'
      } else if (graded < total) {
        html += '<div class="empty" style="margin-top:8px"><b>部分学生尚未判分</b>已出分 ' + graded + ' / ' + total +
          ' 人，还有 ' + (total - graded) + ' 人未出分；当前已出分的学生无需复核。</div>'
      } else {
        html += '<div class="empty" style="margin-top:8px"><b>无需复核</b>全部学生均已出分且姓名置信度高。</div>'
      }
    } else {
      html += list.map(function (s) {
        const who = s.idx + '. ' + (s.name || '（待识别）')
        const group = 'review-' + s.idx
        // 姓名图贴着姓名放：核对姓名时不用再滚到下面「学生答卷」找原图，点击即可放大
        const thumb = s.name_image_path
          ? '<img class="rv-thumb zoomable" data-src="' + h.escapeHtml(s.name_image_path) + '"' +
            ' data-zoom="1" data-zoom-group="' + group + '"' +
            ' data-zoom-caption="' + h.escapeHtml(who + ' · 姓名图') + '" alt="姓名图：点击放大">'
          : '<span class="rv-thumb rv-thumb-empty" title="未上传姓名图">无图</span>'
        return '<div class="row" style="margin-top:8px;padding-top:8px;border-top:1px dashed #e5e7eb">' +
          '<span class="rv-who">' + thumb + '<span class="rv-name">' + h.escapeHtml(who) + '</span></span>' +
          '<span class="grow">' + badgesHtml(s) + '</span>' +
          '<span class="muted">得分 ' + (s.score == null ? '-' : s.score) + ' / ' + (s.total_score == null ? '?' : s.total_score) + '</span>' +
          '<button class="btn btn-sm" data-review="' + s.idx + '" type="button">改分 / 确认姓名</button></div>'
      }).join('')
    }
    box.innerHTML = html
    box.classList.remove('hidden')
    // 与任务详情共用懒加载：拿到图片地址后同时补齐灯箱用的 data-zoom-src
    if (h.hydrateImages) h.hydrateImages('#reviewBox')
    h.$$('#reviewBox [data-review]').forEach(function (b) {
      b.onclick = function () {
        const idx = +b.getAttribute('data-review')
        const cur = h.currentTask()
        const st = ((cur && cur.students) || []).filter(function (x) { return x.idx === idx })[0]
        if (!st) return
        openReviewModal(st).then(function (payload) {
          if (!payload) return
          h.db().updateStudent(task.task_id, idx, patchFrom(st, payload)).then(function () {
            h.toast('已保存复核结果')
            h.openTask(task.task_id)
          }).catch(function (e) { h.toast('保存失败：' + (e && e.message ? e.message : e)) })
        })
      }
    })
    const fin = h.$('#btnFinalize')
    if (fin) fin.onclick = finalize
  }

  /** 复核结果 → students 更新 patch（人工确认后清除待确认标记） */
  function patchFrom(student, payload) {
    const patch = { name_confidence: 'high' }
    const name = payload.name == null ? '' : String(payload.name).trim()
    if (name) patch.name = name
    if (payload.result) {
      patch.score = payload.result.score
      patch.total_score = payload.result.totalScore == null ? student.total_score : payload.result.totalScore
      patch.grading_result = payload.result
      patch.grading_status = 'graded'
      patch.summary = payload.result.summary || ''
      patch.graded_at = new Date().toISOString()
      patch.error_summary = null
    } else if (payload.score != null) {
      patch.score = payload.score
      if (payload.totalScore != null) patch.total_score = payload.totalScore
      patch.grading_status = 'graded'
      patch.graded_at = new Date().toISOString()
      patch.error_summary = null
    }
    return patch
  }

  /** 改分弹窗：逐题对错/得分编辑（无逐题明细时改为手工录总分） */
  function openReviewModal(student) {
    const h = need()
    return new Promise(function (resolve) {
      const result = student.grading_result || {}
      const qs = Array.isArray(result.questions) ? result.questions : []
      const m = h.$('#modal')
      h.$('#modalTitle').textContent = '改分 · ' + (student.name || ('第 ' + student.idx + ' 位'))
      let body = '<label>姓名</label>' +
        '<input type="text" id="rvName" value="' + h.escapeHtml(student.name || '') + '" placeholder="（待识别）" style="max-width:220px">'
      if (qs.length) {
        body += '<table class="tb" style="margin-top:10px"><thead><tr><th>题</th><th>学生答案</th><th>标准答案</th>' +
          '<th style="width:46px">对</th><th style="width:90px">得分</th></tr></thead><tbody>' +
          qs.map(function (q, i) {
            return '<tr><td>' + h.escapeHtml(String(q.q)) + '</td>' +
              '<td>' + h.escapeHtml(q.studentAnswer || '') + '</td>' +
              '<td>' + h.escapeHtml(q.standardAnswer || '') + '</td>' +
              '<td style="text-align:center"><input type="checkbox" data-rv-correct="' + i + '"' + (q.correct ? ' checked' : '') + '></td>' +
              '<td><input type="number" step="0.5" min="0" style="width:72px" data-rv-score="' + i + '" value="' + (Number(q.score) || 0) + '"></td></tr>'
          }).join('') + '</tbody></table>' +
          '<p style="margin-top:8px">总分：<b id="rvTotal">' + (Number(result.score) || 0) + '</b> / ' +
          (student.total_score == null ? '?' : student.total_score) + '</p>'
      } else {
        body += '<p class="muted" style="margin-top:10px">无逐题明细（判分失败或未返回题目），可手工录入总分。</p>' +
          '<div class="row" style="margin-top:6px"><span>得分</span>' +
          '<input type="number" step="0.5" min="0" id="rvScore" value="' + (student.score == null ? 0 : student.score) + '" style="width:90px">' +
          '<span>满分</span>' +
          '<input type="number" step="0.5" min="0" id="rvTotalScore" value="' + (student.total_score == null ? 10 : student.total_score) + '" style="width:90px"></div>'
      }
      h.$('#modalBody').innerHTML = body
      m.classList.remove('hidden')
      if (qs.length) {
        const recompute = function () {
          let sum = 0
          h.$$('#modalBody [data-rv-score]').forEach(function (x) { sum += Number(x.value) || 0 })
          h.$('#rvTotal').textContent = sum
        }
        h.$$('#modalBody [data-rv-score]').forEach(function (x) { x.oninput = recompute })
        h.$$('#modalBody [data-rv-correct]').forEach(function (c) {
          c.onchange = function () {
            const i = c.getAttribute('data-rv-correct')
            const inp = h.$('#modalBody [data-rv-score="' + i + '"]')
            if (c.checked && inp && Number(inp.value) === 0) { inp.value = '1'; recompute() }
          }
        })
      }
      function done(v) {
        m.classList.add('hidden')
        m.onclick = null
        h.$('#modalOk').onclick = null
        h.$('#modalCancel').onclick = null
        resolve(v)
      }
      h.$('#modalOk').onclick = function () {
        const name = h.$('#rvName') ? h.$('#rvName').value : ''
        if (qs.length) {
          const edits = []
          h.$$('#modalBody [data-rv-score]').forEach(function (inp) {
            const i = +inp.getAttribute('data-rv-score')
            const cb = h.$('#modalBody [data-rv-correct="' + i + '"]')
            edits[i] = { score: Number(inp.value) || 0, correct: cb ? cb.checked : undefined }
          })
          done({ name: name, result: reviewMod().applyQuestionScores(result, edits) })
        } else {
          done({
            name: name,
            score: Number(h.$('#rvScore').value) || 0,
            totalScore: Number(h.$('#rvTotalScore').value) || 0,
          })
        }
      }
      h.$('#modalCancel').onclick = function () { done(null) }
      m.onclick = function (e) { if (e.target === m) done(null) }
    })
  }

  /** 定稿：写 class_summary（含缺交）+ status=graded */
  function finalize() {
    const h = need()
    const cur = h.currentTask()
    if (!cur) return
    const task = cur.task
    const absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    const summary = reviewMod().classSummary(cur.students, absent, new Date().toISOString())
    h.db().updateTask(task.task_id, {
      status: 'graded', class_summary: summary, graded_at: new Date().toISOString(),
    }).then(function () {
      h.toast('已定稿：正确率 ' + (summary.overallAccuracy * 100).toFixed(1) + '%（' + summary.gradedCount + ' 人已判' +
        (summary.absentCount ? ' + 缺交 ' + summary.absentCount + ' 人' : '') +
        (summary.ungradedCount ? '，另有 ' + summary.ungradedCount + ' 人未判未计入' : '') + '），可点「学情报告」查看')
      h.openTask(task.task_id)
    }).catch(function (e) { h.toast('定稿失败：' + (e && e.message ? e.message : e)) })
  }

  const API = { init, render, openReviewModal, patchFrom, finalize, badgesHtml }
  return API
})
