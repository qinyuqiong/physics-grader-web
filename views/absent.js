/**
 * views/absent.js — 名册与缺交（P1-4 / M2），P2-2 从 app.js 抽出
 *
 * 职责：名册页（一行一名）、缺交勾选弹窗、判分前自动核对、详情页缺交卡与含缺交正确率。
 * 依赖由 app.js 通过 init(host) 注入，避免跨模块直接摸全局 state：
 *   host = { $, $$, escapeHtml, toast, showView, confirmModal, db(), currentTask(), tasks(), openTask() }
 *
 * 浏览器挂 window.AbsentView。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.AbsentView = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  let host = null

  function init(h) { host = h; return API }
  function need() {
    if (!host) throw new Error('AbsentView 未初始化：请先调用 init(host)')
    return host
  }

  function updateRosterCount() {
    const h = need()
    const names = globals().GraderRoster.parseNames(h.$('#rosterNames').value)
    h.$('#rosterCount').textContent = names.length ? names.length + ' 人' : '空'
  }

  function loadRosterIntoForm(key) {
    const h = need()
    if (!key) { h.$('#rosterNames').value = ''; updateRosterCount(); return Promise.resolve() }
    return h.db().getRoster(key).then(function (names) {
      // 用户正在编辑姓名时不要覆盖（切班级的异步载入可能晚于输入）
      if (document.activeElement === h.$('#rosterNames')) return
      h.$('#rosterNames').value = (names || []).join('\n')
      updateRosterCount()
    }).catch(function (e) { h.toast('读取名册失败：' + (e && e.message ? e.message : e)) })
  }

  function openRoster(classKey) {
    const h = need()
    const cur = h.currentTask()
    let key = classKey
    if (!key && cur) key = cur.task.class_key || cur.task.class_name || ''
    const tasks = h.tasks() || []
    if (!key && tasks.length) key = tasks[0].class_key || ''
    h.$('#rosterClass').value = key || ''
    h.$('#rosterNames').value = ''
    updateRosterCount()
    h.showView('roster')
    if (!key) return
    loadRosterIntoForm(key)
  }

  function saveRoster() {
    const h = need()
    const key = h.$('#rosterClass').value.trim()
    if (!key) { h.toast('请填写班级名称'); return }
    const names = globals().GraderRoster.parseNames(h.$('#rosterNames').value)
    h.db().saveRosterNames(key, names).then(function (saved) {
      h.toast('名册已保存：' + (saved || names).length + ' 人')
      updateRosterCount()
    }).catch(function (e) { h.toast('保存失败：' + (e && e.message ? e.message : e)) })
  }

  /** 缺交勾选弹窗：返回选中姓名数组；取消返回 null */
  function absentModal(candidates, rosterCount, existing) {
    const h = need()
    return new Promise(function (resolve) {
      const m = h.$('#modal')
      h.$('#modalTitle').textContent = '缺交确认'
      const rows = candidates.map(function (n, i) {
        const checked = existing.length === 0 || existing.indexOf(n) > -1
        return '<label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:13px">' +
          '<input type="checkbox" data-absent="' + i + '"' + (checked ? ' checked' : '') + '>' + h.escapeHtml(n) + '</label>'
      }).join('')
      h.$('#modalBody').innerHTML = '<p class="muted">名册 ' + rosterCount + ' 人，以下学生未出现在本次任务中' +
        '（勾选＝按缺交 0 分计入统计）：</p>' +
        '<div style="max-height:45vh;overflow:auto;margin-top:8px">' + (rows || '<p class="muted">无</p>') + '</div>'
      m.classList.remove('hidden')
      function done(v) {
        m.classList.add('hidden')
        m.onclick = null
        h.$('#modalOk').onclick = null
        h.$('#modalCancel').onclick = null
        resolve(v)
      }
      h.$('#modalOk').onclick = function () {
        const selected = []
        h.$$('#modalBody [data-absent]').forEach(function (cb) {
          if (cb.checked) selected.push(candidates[+cb.getAttribute('data-absent')])
        })
        done(selected)
      }
      h.$('#modalCancel').onclick = function () { done(null) }
      m.onclick = function (e) { if (e.target === m) done(null) }
    })
  }

  /** 缺交确认流程：读名册 → 勾选 → 落 task.progress.absent */
  function startAbsentFlow(opts) {
    const h = need()
    opts = opts || {}
    const cur = h.currentTask()
    if (!cur) return Promise.resolve(null)
    const task = cur.task
    const key = task.class_key || task.class_name || ''
    const existing = (task.progress && task.progress.absent && task.progress.absent.names) || []
    return h.db().getRoster(key).then(function (roster) {
      const names = roster || []
      if (!names.length) {
        if (opts.silent) return null
        return h.confirmModal('尚未维护名册', '<p>班级「' + h.escapeHtml(key) + '」还没有名册，无法判断缺交。</p>' +
          '<p class="muted">可先到「名册」页粘贴学生名单。</p>')
          .then(function (ok) { if (ok) openRoster(key); return null })
      }
      const list = globals().GraderRoster.absentCandidates(names, cur.students)
      existing.forEach(function (n) { if (list.indexOf(n) < 0) list.push(n) })
      if (!list.length) {
        if (!opts.silent) h.toast('名册内学生均已提交，无缺交')
        return null
      }
      return absentModal(list, names.length, existing)
    }).then(function (selected) {
      if (!selected) return null
      const merged = globals().GraderProgress.mergeProgress(task.progress || {}, 'absent', {
        names: selected, at: new Date().toISOString(),
      })
      return h.db().updateTask(task.task_id, { progress: merged }).then(function () {
        task.progress = merged
        const cur2 = h.currentTask()
        if (cur2 && cur2.task) cur2.task.progress = merged
        h.toast(selected.length ? '已记录缺交 ' + selected.length + ' 人' : '已清空缺交标记')
        return selected
      })
    })
  }

  /** 判分前自动核对缺交：仅首次、有名册且有候选时弹窗；取消不影响判分 */
  function maybeConfirmAbsent(task, students) {
    const h = need()
    const absent = task.progress && task.progress.absent && task.progress.absent.names
    if (absent && absent.length) return Promise.resolve(null)
    const key = task.class_key || task.class_name || ''
    return h.db().getRoster(key).then(function (roster) {
      const cands = globals().GraderRoster.absentCandidates(roster || [], students)
      if (!cands.length) return null
      return startAbsentFlow({ silent: true })
    }).catch(function () { return null })
  }

  /** 详情页：缺交名单 + 含缺交的全班正确率 */
  function render(task, students) {
    const h = need()
    const box = h.$('#absentBox')
    if (!box) return
    const absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    let html = '<div class="row"><h4 class="grow">缺交名单' + (absent.length ? '（' + absent.length + ' 人）' : '') + '</h4>' +
      '<button class="btn btn-sm" id="btnRosterLink" type="button">管理名册</button></div>'
    if (absent.length) {
      html += '<div style="margin-top:8px">' + absent.map(function (n) {
        return '<span class="st failed" style="margin:2px 6px 2px 0">' + h.escapeHtml(n) + '</span>'
      }).join('') + '</div>'
    } else {
      html += '<p class="muted" style="margin-top:6px">未标记缺交。点「缺交确认」按名册核对，缺交按 0 分计入全班统计。</p>'
    }
    const graded = (students || []).filter(function (s) { return s.grading_status === 'graded' })
    if (graded.length) {
      const sum = globals().GraderStats.summaryFromRows(graded, absent)
      html += '<p style="margin-top:10px">全班正确率 <b>' + (sum.overallAccuracy * 100).toFixed(1) + '%</b>' +
        '<span class="muted">（' + graded.length + ' 人已判' + (absent.length ? ' + 缺交 ' + absent.length + ' 人按 0 分计' : '') + '）</span></p>'
    }
    box.innerHTML = html
    box.classList.remove('hidden')
    const link = h.$('#btnRosterLink')
    if (link) link.onclick = function () { openRoster(task.class_key || task.class_name || '') }
  }

  /** 绑定本模块负责的按钮（在 app.js bindWizard 中调用一次） */
  function bind() {
    const h = need()
    const btnAbsent = h.$('#btnAbsent')
    if (btnAbsent) btnAbsent.onclick = function () {
      startAbsentFlow().then(function (sel) {
        const cur = h.currentTask()
        if (sel && cur) h.openTask(cur.task.task_id)
      })
    }
    h.$('#btnRosterNav').onclick = function () { openRoster() }
    h.$('#btnRosterBack').onclick = function () {
      const cur = h.currentTask()
      if (cur) h.openTask(cur.task.task_id)
      else h.loadTasks()
    }
    h.$('#btnSaveRoster').onclick = saveRoster
    h.$('#rosterNames').oninput = updateRosterCount
    // 切换班级名时重新载入该班名册，避免把 A 班名单存进 B 班
    h.$('#rosterClass').onchange = function () { loadRosterIntoForm(h.$('#rosterClass').value.trim()) }
  }

  const API = {
    init, bind,
    render, openRoster, saveRoster, startAbsentFlow, maybeConfirmAbsent, updateRosterCount,
  }
  return API

  function globals() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderRoster && globalThis.GraderProgress) return globalThis
    throw new Error('缺少依赖模块: GraderRoster / GraderProgress')
  }
})
