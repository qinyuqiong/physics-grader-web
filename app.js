/**
 * app.js — 物理作业批改 Web 工作台（P0：M1 上传与任务管理）
 *
 * 视图：登录 → 上传向导（4 步）→ 任务列表 → 任务详情
 * 能力：客户端压缩（长边 1600/JPEG 0.85）+ 手动旋转 + 并行上传（并发 4）+
 *       同班同次归并 + 名册自动并入 + 任务详情图片预览 + 进度阶段条骨架。
 * 判分闭环（M3/M4/M5）为 P1，grader/worker.js 已就绪待接入。
 */
;(function () {
  'use strict'

  var $ = function (s) { return document.querySelector(s) }
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)) }

  var state = {
    adapters: null,
    mode: null,
    user: null,
    draft: { className: '', hwCount: 1, stdImages: [], students: [] },
    tasks: [],
    currentTask: null,
    grading: { running: false },
    gate: { running: false },
    report: null,
    urlCache: {},
  }
  var seq = 0
  var nextId = function () { return 'x' + (++seq) + '_' + Date.now().toString(36) }

  /* ---------------- 基础 UI ---------------- */
  var toastTimer = null
  function toast(msg) {
    var t = $('#toast')
    t.textContent = msg
    t.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(function () { t.classList.remove('show') }, 2400)
  }
  function showErr(el, msg) {
    var e = $(el)
    if (!e) return
    e.textContent = msg || ''
    e.classList.toggle('hidden', !msg)
  }
  function showView(name) {
    stopPollers()
    $$('main > section').forEach(function (s) { s.classList.add('hidden') })
    var v = $('#view-' + name)
    if (v) v.classList.remove('hidden')
    if (name === 'tasks') startListPoll()
    window.scrollTo(0, 0)
  }
  function setHeader(user) {
    $('#modeBadge').classList.remove('hidden')
    $('#modeBadge').textContent = state.mode === 'cloud' ? '云模式' : '自部署'
    $('#modeBadge').className = 'badge ' + (state.mode === 'cloud' ? 'cloud' : 'selfhost')
    if (user) {
      $('#userLabel').textContent = user.name || '已登录'
      $('#userLabel').classList.remove('hidden')
      $('#btnLogout').classList.remove('hidden')
      $('#btnRosterNav').classList.remove('hidden')
    } else {
      $('#userLabel').classList.add('hidden')
      $('#btnLogout').classList.add('hidden')
      $('#btnRosterNav').classList.add('hidden')
    }
  }

  /* ---------------- 图片预处理（压缩+旋转） ---------------- */
  function loadBitmap(file) {
    if (window.createImageBitmap) return window.createImageBitmap(file)
    return new Promise(function (resolve, reject) {
      var img = new Image()
      img.onload = function () { resolve(img) }
      img.onerror = reject
      img.src = URL.createObjectURL(file)
    })
  }
  /** rotation: 0/90/180/270（顺时针） */
  function prepareImage(file, rotation) {
    var cfg = window.APP_CONFIG.upload
    return loadBitmap(file).then(function (bmp) {
      var w = bmp.width, h = bmp.height
      var scale = Math.min(1, cfg.maxEdge / Math.max(w, h))
      var dw = Math.max(1, Math.round(w * scale)), dh = Math.max(1, Math.round(h * scale))
      var rot = ((rotation || 0) % 360 + 360) % 360
      var canvas = document.createElement('canvas')
      if (rot === 90 || rot === 270) { canvas.width = dh; canvas.height = dw } else { canvas.width = dw; canvas.height = dh }
      var ctx = canvas.getContext('2d')
      if (rot === 90) { ctx.translate(canvas.width, 0); ctx.rotate(Math.PI / 2) }
      else if (rot === 180) { ctx.translate(canvas.width, canvas.height); ctx.rotate(Math.PI) }
      else if (rot === 270) { ctx.translate(0, canvas.height); ctx.rotate(-Math.PI / 2) }
      ctx.drawImage(bmp, 0, 0, dw, dh)
      return new Promise(function (resolve) {
        canvas.toBlob(function (blob) {
          var name = (file.name || 'image').replace(/\.(png|jpe?g|heic|heif)$/i, '') + '.jpg'
          resolve(new File([blob], name, { type: 'image/jpeg' }))
        }, 'image/jpeg', cfg.quality)
      })
    })
  }

  /* ---------------- 并行池 ---------------- */
  function runPool(items, concurrency, fn, onProgress) {
    var i = 0, done = 0
    var results = new Array(items.length)
    function lane() {
      if (i >= items.length) return Promise.resolve()
      var k = i++
      return Promise.resolve()
        .then(function () { return fn(items[k], k) })
        .then(function (v) { results[k] = { ok: true, value: v } })
        .catch(function (e) { results[k] = { ok: false, error: e } })
        .then(function () {
          done++
          if (onProgress) onProgress(done, items.length)
          return lane()
        })
    }
    var lanes = []
    for (var n = 0; n < Math.min(concurrency, items.length); n++) lanes.push(lane())
    return Promise.all(lanes).then(function () { return results })
  }

  /* ---------------- 缩略图 ---------------- */
  function thumbHtml(item, label) {
    var warn = item.natural && item.natural.w > item.natural.h ? '<span class="warn">横向？旋转</span>' : ''
    return '<div class="thumb" data-id="' + item.id + '">' + warn +
      window.UiThumb.thumbImgHtml(item, 110, 82) +
      '<button class="x" data-act="del" title="移除">×</button>' +
      '<button class="rot" data-act="rot">旋转' + (item.rot ? ' ' + item.rot + '°' : '') + '</button>' +
      '<div class="t">' + label + '</div></div>'
  }
  function bindThumbs(container, list, onChange) {
    container.querySelectorAll('.thumb').forEach(function (el) {
      var id = el.getAttribute('data-id')
      el.querySelector('[data-act=del]').onclick = function () {
        var idx = list.findIndex(function (x) { return x.id === id })
        if (idx > -1) { if (list[idx].url) URL.revokeObjectURL(list[idx].url); list.splice(idx, 1); onChange() }
      }
      el.querySelector('[data-act=rot]').onclick = function () {
        var it = list.find(function (x) { return x.id === id })
        if (it) { it.rot = ((it.rot || 0) + 90) % 360; onChange() }
      }
    })
  }
  function readFiles(fileList, list, naturalFlag) {
    Array.prototype.forEach.call(fileList, function (f) {
      if (!/^image\//.test(f.type)) { toast('仅支持图片文件'); return }
      var item = { id: nextId(), file: f, url: URL.createObjectURL(f), rot: 0 }
      if (naturalFlag) {
        // 探测原始尺寸用于「横向？旋转」提示；不得 revoke item.url——缩略图仍在引用它
        if (window.createImageBitmap) {
          window.createImageBitmap(f).then(function (bmp) {
            item.natural = { w: bmp.width, h: bmp.height }
            if (bmp.close) bmp.close()
          }).catch(function () {})
        } else {
          var img = new Image()
          img.onload = function () { item.natural = { w: img.naturalWidth, h: img.naturalHeight } }
          img.src = item.url
        }
      }
      list.push(item)
    })
  }

  /* ---------------- 向导 ---------------- */
  function setStep(n) {
    for (var i = 1; i <= 4; i++) {
      $('#wiz' + i).classList.toggle('hidden', i !== n)
      var st = document.querySelector('.step[data-step="' + i + '"]')
      st.classList.toggle('active', i === n)
      st.classList.toggle('done', i < n)
    }
  }
  function bindDrop(dropEl, fileEl, onFiles) {
    dropEl.onclick = function () { fileEl.click() }
    ;['dragenter', 'dragover'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.add('over') })
    })
    ;['dragleave', 'drop'].forEach(function (ev) {
      dropEl.addEventListener(ev, function (e) { e.preventDefault(); dropEl.classList.remove('over') })
    })
    dropEl.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files) onFiles(e.dataTransfer.files)
    })
    fileEl.onchange = function () { onFiles(fileEl.files); fileEl.value = '' }
  }

  function renderStd() {
    var box = $('#stdThumbs')
    box.innerHTML = state.draft.stdImages.map(function (it) {
      return thumbHtml(it, '答案图')
    }).join('')
    bindThumbs(box, state.draft.stdImages, renderStd)
  }

  function renderStudents() {
    var box = $('#stuList')
    if (!state.draft.students.length) { box.innerHTML = '<p class="muted">尚未添加学生。</p>'; return }
    box.innerHTML = state.draft.students.map(function (st, si) {
      var namePart = st.nameImg
        ? '<div class="thumb" data-id="' + st.nameImg.id + '" data-si="' + si + '" data-kind="name">' +
          window.UiThumb.thumbImgHtml(st.nameImg, 110, 82) +
          '<button class="x" data-act="del">×</button>' +
          '<button class="rot" data-act="rot">旋转' + (st.nameImg.rot ? ' ' + st.nameImg.rot + '°' : '') + '</button>' +
          '<div class="t">姓名图</div></div>'
        : '<div class="thumb" data-si="' + si + '" data-kind="name" style="height:82px;display:flex;align-items:center;justify-content:center;color:#94a3b8;font-size:12px">未传姓名图</div>'
      var hwPart = st.hwImgs.map(function (it) {
        return '<div class="thumb" data-id="' + it.id + '" data-si="' + si + '" data-kind="hw">' +
          window.UiThumb.thumbImgHtml(it, 110, 82) +
          '<button class="x" data-act="del">×</button>' +
          '<button class="rot" data-act="rot">旋转' + (it.rot ? ' ' + it.rot + '°' : '') + '</button>' +
          '<div class="t">作业图</div></div>'
      }).join('')
      return '<div class="stu"><h5>' + (si + 1) + '. ' + (st.name ? escapeHtml(st.name) : '（待识别）') +
        ' <button class="btn btn-sm btn-bad" data-rmstu="' + si + '">删除</button></h5>' +
        '<div class="row"><span class="muted">姓名图：</span></div><div class="thumbs">' + namePart +
        '<label class="thumb" style="display:flex;align-items:center;justify-content:center;cursor:pointer;color:#2563eb;font-size:22px;border-style:dashed">＋<input type="file" accept="image/*" class="hidden" data-addname="' + si + '"></label></div>' +
        '<div class="row" style="margin-top:8px"><span class="muted">作业图：</span></div><div class="thumbs">' + hwPart +
        '<label class="thumb" style="display:flex;align-items:center;justify-content:center;cursor:pointer;color:#2563eb;font-size:22px;border-style:dashed">＋<input type="file" accept="image/*" multiple class="hidden" data-addhw="' + si + '"></label></div></div>'
    }).join('')
    // 绑定
    box.querySelectorAll('[data-rmstu]').forEach(function (b) {
      b.onclick = function () {
        var ri = +b.getAttribute('data-rmstu')
        var st = state.draft.students[ri]
        if (st) { // 删学生时释放其图片 URL，避免 blob 泄漏
          if (st.nameImg && st.nameImg.url) URL.revokeObjectURL(st.nameImg.url)
          ;(st.hwImgs || []).forEach(function (im) { if (im.url) URL.revokeObjectURL(im.url) })
        }
        state.draft.students.splice(ri, 1); renderStudents()
      }
    })
    box.querySelectorAll('[data-addname]').forEach(function (inp) {
      inp.onchange = function () {
        var si = +inp.getAttribute('data-addname')
        if (inp.files && inp.files[0]) {
          var st = state.draft.students[si]
          if (st.nameImg) URL.revokeObjectURL(st.nameImg.url)
          var it = { id: nextId(), file: inp.files[0], url: URL.createObjectURL(inp.files[0]), rot: 0 }
          var img = new Image(); img.onload = function () { it.natural = { w: img.naturalWidth, h: img.naturalHeight } }; img.src = it.url
          st.nameImg = it
          renderStudents()
        }
      }
    })
    box.querySelectorAll('[data-addhw]').forEach(function (inp) {
      inp.onchange = function () {
        var si = +inp.getAttribute('data-addhw')
        readFiles(inp.files, state.draft.students[si].hwImgs, true)
        renderStudents()
      }
    })
    box.querySelectorAll('.thumb[data-kind]').forEach(function (el) {
      var si = +el.getAttribute('data-si'), kind = el.getAttribute('data-kind')
      var list = kind === 'name' ? [state.draft.students[si].nameImg] : state.draft.students[si].hwImgs
      var del = el.querySelector('[data-act=del]')
      if (del) del.onclick = function () {
        var id = el.getAttribute('data-id')
        if (kind === 'name') {
          // 姓名图删除必须清空 students[si].nameImg 本身：
          // 此前只 splice 临时数组 [nameImg]（状态未变→UI 不变），URL 却已 revoke（裂图）
          var cur = state.draft.students[si].nameImg
          if (cur && cur.id === id) {
            URL.revokeObjectURL(cur.url)
            state.draft.students[si].nameImg = null
            renderStudents()
          }
          return
        }
        var idx = list.findIndex(function (x) { return x && x.id === id })
        if (idx > -1) { URL.revokeObjectURL(list[idx].url); list.splice(idx, 1); renderStudents() }
      }
      var rot = el.querySelector('[data-act=rot]')
      if (rot) rot.onclick = function () {
        var it = list.find(function (x) { return x && x.id === el.getAttribute('data-id') })
        if (it) { it.rot = ((it.rot || 0) + 90) % 360; renderStudents() }
      }
    })
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    })
  }

  function renderSummary() {
    var d = state.draft
    var totalImgs = d.stdImages.length + d.students.reduce(function (a, s) {
      return a + (s.nameImg ? 1 : 0) + s.hwImgs.length
    }, 0)
    $('#summaryTable').querySelector('tbody').innerHTML =
      '<tr><th>班级</th><td>' + escapeHtml(d.className) + '</td><th>作业次数</th><td>第 ' + d.hwCount + ' 次</td></tr>' +
      '<tr><th>标准答案图</th><td>' + d.stdImages.length + ' 张</td><th>学生数</th><td>' + d.students.length + ' 人</td></tr>' +
      '<tr><th>图片总数</th><td>' + totalImgs + ' 张</td><th>任务 ID</th><td class="muted">提交时生成</td></tr>'
  }

  /* ---------------- 提交管线 ---------------- */
  function submitTask() {
    var d = state.draft
    var className = d.className.trim()
    if (!className) { toast('请填写班级名称'); setStep(1); return }
    if (!d.stdImages.length) { toast('请至少上传 1 张标准答案图'); setStep(2); return }
    if (!d.students.length) { toast('请至少添加 1 名学生'); setStep(3); return }
    for (var i = 0; i < d.students.length; i++) {
      if (!d.students[i].hwImgs.length) { toast('第 ' + (i + 1) + ' 位学生缺少作业图'); setStep(3); return }
    }
    var btn = $('#btnSubmit')
    btn.disabled = true
    btn.textContent = '提交中…'
    $('#uploadProgress').classList.remove('hidden')

    var a = state.adapters
    var cfg = window.APP_CONFIG.upload
    var classKey = window.GraderFormat.classKey(className)
    var taskId = window.GraderFormat.taskId(classKey, d.hwCount, window.GraderFormat.nowStamp())
    var totalSteps = 1 + d.stdImages.length + d.students.length * 2
    var doneSteps = 0
    function progress(label) {
      doneSteps++
      $('#upLabel').textContent = label
      $('#upCount').textContent = doneSteps + ' / ' + totalSteps
      $('#upBar').style.width = Math.round(doneSteps / totalSteps * 100) + '%'
    }

    a.db.createTask({
      task_id: taskId, class_name: className, class_key: classKey, hw_count: d.hwCount,
      status: 'uploaded', standard_answer_images: [],
    }).then(function () {
      progress('任务已创建')
      // 1) 标准答案图
      return runPool(d.stdImages, cfg.concurrency, function (im) {
        return prepareImage(im.file, im.rot).then(function (f) {
          return a.storage.uploadImage('tasks/' + taskId + '/std/' + (im.id) + '.jpg', f)
        })
      })
    }).then(function (stdRes) {
      var stdPaths = stdRes.filter(function (r) { return r.ok }).map(function (r) { return r.value.path })
      if (!stdPaths.length) throw new Error('标准答案图上传失败')
      return a.db.updateTask(taskId, {
        standard_answer_images: stdPaths.map(function (p, i) { return { index: i + 1, path: p } }),
      })
    }).then(function () {
      // 2) 逐学生：姓名图 + 作业图（学生间串行、图间并行）
      var rows = []
      var chain = Promise.resolve()
      d.students.forEach(function (st, si) {
        chain = chain.then(function () {
          var idx = si + 1
          var pName = st.nameImg
            ? prepareImage(st.nameImg.file, st.nameImg.rot).then(function (f) {
                return a.storage.uploadImage('tasks/' + taskId + '/students/' + idx + '/name.jpg', f)
              }).then(function (r) { progress('学生 ' + idx + ' 姓名图'); return r.path })
            : Promise.resolve(null)
          return pName.then(function (namePath) {
            return runPool(st.hwImgs, cfg.concurrency, function (im) {
              return prepareImage(im.file, im.rot).then(function (f) {
                return a.storage.uploadImage('tasks/' + taskId + '/students/' + idx + '/hw_' + im.id + '.jpg', f)
              })
            }).then(function (hwRes) {
              var hwPaths = hwRes.filter(function (r) { return r.ok }).map(function (r) { return r.value.path })
              progress('学生 ' + idx + ' 作业图')
              rows.push({
                idx: idx, name: st.name ? st.name.trim() : null,
                name_source: st.nameImg ? 'image' : 'text',
                name_image_path: namePath, homework_image_paths: hwPaths, grading_status: 'pending',
              })
            })
          })
        })
      })
      return chain.then(function () { return rows })
    }).then(function (rows) {
      return a.db.addStudents(taskId, rows).then(function () {
        progress('学生记录已写入')
        return a.db.updateTask(taskId, { student_count: rows.length })
      })
    }).then(function () {
      // 3) 名册并入（保留现状语义：本次真实姓名并入，可后续在名册页管理）
      var names = d.students.map(function (s) { return s.name ? s.name.trim() : '' }).filter(Boolean)
      if (!names.length) return null
      return a.db.getRoster(classKey).then(function (existing) {
        var merged = Array.from(new Set(existing.concat(names))).sort()
        return a.db.saveRosterNames(classKey, merged)
      }).catch(function () { return null }) // 名册失败不阻塞任务创建
    }).then(function () {
      btn.disabled = false
      btn.textContent = '生成任务并上传'
      toast('任务创建成功：' + taskId)
      // 重置草稿
      state.draft = { className: '', hwCount: 1, stdImages: [], students: [] }
      $('#className').value = ''; $('#hwCount').value = '1'
      renderStd(); renderStudents()
      loadTasks()
      showView('tasks')
    }).catch(function (err) {
      btn.disabled = false
      btn.textContent = '生成任务并上传'
      $('#upLabel').textContent = '上传失败'
      toast('失败：' + (err && err.message ? err.message : String(err)))
      console.error('[submit]', err)
    })
  }

  /** 任务状态徽标 + 阶段条（实时切换与全量渲染共用） */
  function setTaskStatusUi(status) {
    var st = $('#taskStatus')
    if (st) {
      st.textContent = STATUS_TEXT[status] || status
      st.className = 'st ' + status
    }
    renderStages(status)
  }
  /** 学生卡片头部（姓名 + 状态徽标 + 得分 + 姓名待确认），全量渲染与逐生增量更新共用 */
  function stuHeadHtml(s) {
    var gst = s.grading_status || 'pending'
    var gcls = gst === 'graded' ? 'graded' : (gst === 'failed' ? 'failed' : 'pending')
    var scorePart = (gst === 'graded' && s.score != null)
      ? ' <span class="muted">得分 ' + s.score + ' / ' + (s.total_score == null ? '?' : s.total_score) + '</span>' : ''
    return s.idx + '. ' + escapeHtml(s.name || '（待识别）') +
      ' <span class="st ' + gcls + '">' + (STU_STATUS_TEXT[gst] || gst) + '</span>' + scorePart +
      (s.name_confidence === 'low' ? ' <span class="st matching_failed">姓名待确认</span>' : '')
  }
  /** 判分中逐生更新卡片（不重绘整个列表，避免图片闪烁） */
  function updateStuCard(idx, patch) {
    var cur = state.currentTask
    if (!cur) return
    var s = null
    for (var i = 0; i < cur.students.length; i++) {
      if (cur.students[i].idx === idx) { s = cur.students[i]; break }
    }
    if (!s) return
    Object.assign(s, patch)
    var head = document.querySelector('#stuDetail .stu[data-idx="' + idx + '"] h5')
    if (head) head.innerHTML = stuHeadHtml(s)
  }

  /* ---------------- 进度与轮询（P1-3 进度实时化） ---------------- */
  var pollers = { list: null, detail: null }
  function stopPollers() {
    if (pollers.list) { clearInterval(pollers.list); pollers.list = null }
    if (pollers.detail) { clearInterval(pollers.detail); pollers.detail = null }
  }
  function startListPoll() {
    if (pollers.list) return
    pollers.list = setInterval(function () {
      if ($('#view-tasks').classList.contains('hidden')) return stopPollers()
      loadTasks(true)
    }, 3000)
  }
  /** 详情轮询：仅判分中任务需要；结束后全量刷新一次并停表 */
  function startDetailPoll(taskId) {
    if (pollers.detail) { clearInterval(pollers.detail); pollers.detail = null }
    pollers.detail = setInterval(function () {
      if (!state.currentTask || state.currentTask.task.task_id !== taskId ||
          $('#view-task').classList.contains('hidden')) return stopPollers()
      state.adapters.db.getTask(taskId).then(function (t) {
        if (!t || !state.currentTask || state.currentTask.task.task_id !== taskId) return
        var prevStatus = state.currentTask.task.status
        state.currentTask.task = t
        var st = $('#taskStatus')
        st.textContent = STATUS_TEXT[t.status] || t.status
        st.className = 'st ' + t.status
        renderStages(t.status)
        renderTaskProgress(t)
        renderGateResult(t)
        if (t.status !== 'grading' && prevStatus === 'grading') {
          stopPollers()
          if (t.status === 'graded' || t.status === 'review') openTask(taskId)
        }
      }).catch(function () {})
    }, 3000)
  }
  function statusCellHtml(t) {
    var snap = window.GraderProgress.snapshot(t)
    if (t.status === 'grading' && snap && snap.total) {
      return '<span class="st grading">判分中</span> <span class="muted">' + snap.done + '/' + snap.total + '</span>'
    }
    return '<span class="st ' + t.status + '">' + (STATUS_TEXT[t.status] || t.status) + '</span>'
  }
  /** 从持久化 progress 恢复进度条（本页正在判分时不覆盖实时值） */
  function renderTaskProgress(task) {
    var box = $('#gradeProgress')
    if (!box) return
    if (state.grading.running) return
    var snap = window.GraderProgress.snapshot(task)
    if (!snap || snap.stage === 'done') { box.classList.add('hidden'); return }
    box.classList.remove('hidden')
    $('#gradeBar').style.width = snap.percent + '%'
    $('#gradeCount').textContent = snap.label
    $('#gradeLabel').textContent = snap.stage === 'grading'
      ? '判分中…（如页面已刷新，可点「开始判分」继续，已完成的会自动跳过）'
      : '判分中断：已完成 ' + snap.label + '，可点「开始判分」继续'
  }

  /* ---------------- 任务列表 / 详情 ---------------- */
  var STATUS_TEXT = { uploaded: '已上传', matching: '闸门校验中', ready: '就绪', grading: '判分中', review: '复核中', graded: '已出分', matching_failed: '闸门未过' }
  var STU_STATUS_TEXT = { pending: '待判分', graded: '已出分', failed: '判分失败' }
  function loadTasks(silent) {
    if (!silent) showView('tasks')
    if (!silent) $('#taskRows').innerHTML = '<tr><td colspan="6" class="muted">加载中…</td></tr>'
    state.adapters.db.listTasks().then(function (tasks) {
      state.tasks = tasks
      if (!tasks.length) {
        $('#taskRows').innerHTML = '<tr><td colspan="6" class="muted">暂无任务，点右上角「新建批改任务」开始。</td></tr>'
        return
      }
      $('#taskRows').innerHTML = tasks.map(function (t) {
        return '<tr><td>' + escapeHtml(t.task_id) + '</td><td>' + escapeHtml(t.class_name) + '</td><td>第 ' + (t.hw_count || '-') + ' 次</td>' +
          '<td>' + (t.student_count || 0) + '</td><td>' + statusCellHtml(t) + '</td>' +
          '<td>' + escapeHtml(t.created_at || '') + '</td>' +
          '<td><button class="btn btn-sm" data-open="' + escapeHtml(t.task_id) + '">详情</button></td></tr>'
      }).join('')
      $$('#taskRows [data-open]').forEach(function (b) {
        b.onclick = function () { openTask(b.getAttribute('data-open')) }
      })
    }).catch(function (e) {
      if (silent) return // 轮询失败静默，避免打断当前操作
      $('#taskRows').innerHTML = '<tr><td colspan="6" style="color:#b91c1c">加载失败：' + escapeHtml(e.message) + '</td></tr>'
    })
  }

  function openTask(taskId) {
    var a = state.adapters
    $('#taskTitle').textContent = taskId
    $('#stdImgs').innerHTML = '<span class="muted">加载中…</span>'
    $('#stuDetail').innerHTML = '<span class="muted">加载中…</span>'
    showView('task')
    Promise.all([a.db.getTask(taskId), a.db.listStudents(taskId)]).then(function (rs) {
      var task = rs[0], students = rs[1]
      state.currentTask = { task: task, students: students }
      setTaskStatusUi(task.status)
      renderGateResult(task)
      renderAbsent(task, students)
      renderReview(task, students)
      renderTaskProgress(task)
      if (task.status === 'grading') startDetailPoll(taskId) // 刷新/重入后跟踪进度
      var canRun = task.status !== 'graded'
      $('#btnGate').classList.toggle('hidden', !canRun)
      $('#btnGrade').classList.toggle('hidden', !canRun)
      $('#btnAbsent').classList.remove('hidden') // 缺交随时可核对，含出分后补记
      // 学情报告：只要有学生出分即可查看（出分后长期可用）
      var gradedN = students.filter(function (s) { return s.grading_status === 'graded' }).length
      $('#btnReport').classList.toggle('hidden', !gradedN)
      if (!canRun) { setGateBtn(false); setGradeBtn(false) }
      // 答案图
      var stds = task.standard_answer_images || []
      if (!stds.length) { $('#stdImgs').innerHTML = '<span class="muted">无标准答案图</span>'; return }
      $('#stdImgs').innerHTML = stds.map(function (s) { return '<img data-src="' + escapeHtml(s.path) + '" alt="">' }).join('')
      $$('#stdImgs img').forEach(function (img) {
        Promise.resolve(a.storage.imageUrl(img.getAttribute('data-src'))).then(function (u) { if (u) img.src = u }).catch(function () {})
      })
      // 学生
      $('#stuDetail').innerHTML = students.map(function (s) {
        var imgs = (s.homework_image_paths || []).map(function (p) { return '<img data-src="' + escapeHtml(p) + '" alt="">' }).join('')
        var nameImg = s.name_image_path ? '<img data-src="' + escapeHtml(s.name_image_path) + '" alt="">' : ''
        var errPart = s.error_summary ? '<div class="grade-err">' + escapeHtml(s.error_summary) + '</div>' : ''
        return '<div class="stu" data-idx="' + s.idx + '"><h5>' + stuHeadHtml(s) +
          '</h5><div class="imgbox"><figure>' + (nameImg || '<span class="muted">无姓名图</span>') + '<figcaption>姓名图</figcaption></figure>' +
          '<figure style="width:auto;flex:1"><div class="imgs">' + (imgs || '<span class="muted">无作业图</span>') + '</div><figcaption>作业图（' + (s.homework_image_paths || []).length + ' 张）</figcaption></figure></div>' + errPart + '</div>'
      }).join('')
      $$('#stuDetail img[data-src]').forEach(function (img) {
        Promise.resolve(a.storage.imageUrl(img.getAttribute('data-src'))).then(function (u) { if (u) img.src = u }).catch(function () {})
      })
    }).catch(function (e) {
      toast('加载失败：' + e.message)
    })
  }

  function renderStages(status) {
    var order = ['uploaded', 'matching', 'ready', 'grading', 'review', 'graded']
    var cur = order.indexOf(status)
    if (status === 'matching_failed') cur = 1
    $$('#taskStages span').forEach(function (el) {
      var i = order.indexOf(el.getAttribute('data-stage'))
      el.classList.toggle('done', cur > -1 && i < cur)
      el.classList.toggle('on', i === cur)
    })
  }

  /* ---------------- 名册与缺交（M2 / P1-4） ---------------- */
  function updateRosterCount() {
    var names = window.GraderRoster.parseNames($('#rosterNames').value)
    $('#rosterCount').textContent = names.length ? names.length + ' 人' : '空'
  }
  function loadRosterIntoForm(key) {
    if (!key) { $('#rosterNames').value = ''; updateRosterCount(); return Promise.resolve() }
    return state.adapters.db.getRoster(key).then(function (names) {
      // 用户正在编辑姓名时不要覆盖（切班级的异步载入可能晚于输入）
      if (document.activeElement === $('#rosterNames')) return
      $('#rosterNames').value = (names || []).join('\n')
      updateRosterCount()
    }).catch(function (e) { toast('读取名册失败：' + (e && e.message ? e.message : e)) })
  }
  function openRoster(classKey) {
    var key = classKey
    if (!key && state.currentTask) key = state.currentTask.task.class_key || state.currentTask.task.class_name || ''
    if (!key && state.tasks && state.tasks.length) key = state.tasks[0].class_key || ''
    $('#rosterClass').value = key || ''
    $('#rosterNames').value = ''
    updateRosterCount()
    showView('roster')
    if (!key) return
    loadRosterIntoForm(key)
  }
  function saveRoster() {
    var key = $('#rosterClass').value.trim()
    if (!key) { toast('请填写班级名称'); return }
    var names = window.GraderRoster.parseNames($('#rosterNames').value)
    state.adapters.db.saveRosterNames(key, names).then(function (saved) {
      toast('名册已保存：' + (saved || names).length + ' 人')
      updateRosterCount()
    }).catch(function (e) { toast('保存失败：' + (e && e.message ? e.message : e)) })
  }
  /** 缺交勾选弹窗：返回选中姓名数组；取消返回 null */
  function absentModal(candidates, rosterCount, existing) {
    return new Promise(function (resolve) {
      var m = $('#modal')
      $('#modalTitle').textContent = '缺交确认'
      var rows = candidates.map(function (n, i) {
        var checked = existing.length === 0 || existing.indexOf(n) > -1
        return '<label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:13px">' +
          '<input type="checkbox" data-absent="' + i + '"' + (checked ? ' checked' : '') + '>' + escapeHtml(n) + '</label>'
      }).join('')
      $('#modalBody').innerHTML = '<p class="muted">名册 ' + rosterCount + ' 人，以下学生未出现在本次任务中' +
        '（勾选＝按缺交 0 分计入统计）：</p>' +
        '<div style="max-height:45vh;overflow:auto;margin-top:8px">' + (rows || '<p class="muted">无</p>') + '</div>'
      m.classList.remove('hidden')
      function done(v) {
        m.classList.add('hidden')
        m.onclick = null
        $('#modalOk').onclick = null
        $('#modalCancel').onclick = null
        resolve(v)
      }
      $('#modalOk').onclick = function () {
        var selected = []
        $$('#modalBody [data-absent]').forEach(function (cb) {
          if (cb.checked) selected.push(candidates[+cb.getAttribute('data-absent')])
        })
        done(selected)
      }
      $('#modalCancel').onclick = function () { done(null) }
      m.onclick = function (e) { if (e.target === m) done(null) }
    })
  }
  /** 缺交确认流程：读名册 → 勾选 → 落 task.progress.absent */
  function startAbsentFlow(opts) {
    opts = opts || {}
    var cur = state.currentTask
    if (!cur) return Promise.resolve(null)
    var task = cur.task
    var key = task.class_key || task.class_name || ''
    var existing = (task.progress && task.progress.absent && task.progress.absent.names) || []
    return state.adapters.db.getRoster(key).then(function (roster) {
      var names = roster || []
      if (!names.length) {
        if (opts.silent) return null
        return confirmModal('尚未维护名册', '<p>班级「' + escapeHtml(key) + '」还没有名册，无法判断缺交。</p>' +
          '<p class="muted">可先到「名册」页粘贴学生名单。</p>')
          .then(function (ok) { if (ok) openRoster(key); return null })
      }
      var list = window.GraderRoster.absentCandidates(names, cur.students)
      existing.forEach(function (n) { if (list.indexOf(n) < 0) list.push(n) })
      if (!list.length) {
        if (!opts.silent) toast('名册内学生均已提交，无缺交')
        return null
      }
      return absentModal(list, names.length, existing)
    }).then(function (selected) {
      if (!selected) return null
      var merged = window.GraderProgress.mergeProgress(task.progress || {}, 'absent', {
        names: selected, at: new Date().toISOString(),
      })
      return state.adapters.db.updateTask(task.task_id, { progress: merged }).then(function () {
        task.progress = merged
        state.currentTask.task.progress = merged
        toast(selected.length ? '已记录缺交 ' + selected.length + ' 人' : '已清空缺交标记')
        return selected
      })
    })
  }
  /** 判分前自动核对缺交：仅首次、有名册且有候选时弹窗；取消不影响判分 */
  function maybeConfirmAbsent(task, students) {
    var absent = task.progress && task.progress.absent && task.progress.absent.names
    if (absent && absent.length) return Promise.resolve(null)
    var key = task.class_key || task.class_name || ''
    return state.adapters.db.getRoster(key).then(function (roster) {
      var cands = window.GraderRoster.absentCandidates(roster || [], students)
      if (!cands.length) return null
      return startAbsentFlow({ silent: true })
    }).catch(function () { return null })
  }
  /** 详情页：缺交名单 + 含缺交的全班正确率 */
  function renderAbsent(task, students) {
    var box = $('#absentBox')
    if (!box) return
    var absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    var html = '<div class="row"><h4 class="grow">缺交名单' + (absent.length ? '（' + absent.length + ' 人）' : '') + '</h4>' +
      '<button class="btn btn-sm" id="btnRosterLink" type="button">管理名册</button></div>'
    if (absent.length) {
      html += '<div style="margin-top:8px">' + absent.map(function (n) {
        return '<span class="st failed" style="margin:2px 6px 2px 0">' + escapeHtml(n) + '</span>'
      }).join('') + '</div>'
    } else {
      html += '<p class="muted" style="margin-top:6px">未标记缺交。点「缺交确认」按名册核对，缺交按 0 分计入全班统计。</p>'
    }
    var graded = (students || []).filter(function (s) { return s.grading_status === 'graded' })
    if (graded.length) {
      var sum = window.GraderStats.summaryFromRows(graded, absent)
      html += '<p style="margin-top:10px">全班正确率 <b>' + (sum.overallAccuracy * 100).toFixed(1) + '%</b>' +
        '<span class="muted">（' + graded.length + ' 人已判' + (absent.length ? ' + 缺交 ' + absent.length + ' 人按 0 分计' : '') + '）</span></p>'
    }
    box.innerHTML = html
    box.classList.remove('hidden')
    var link = $('#btnRosterLink')
    if (link) link.onclick = function () { openRoster(task.class_key || task.class_name || '') }
  }

  /* ---------------- 人工复核（M5 / P1-5） ---------------- */
  function reviewBadgesHtml(student) {
    return window.GraderReview.reviewReasons(student).map(function (r) {
      return '<span class="st matching_failed" style="margin-right:4px">' + escapeHtml(r.label) + '</span>'
    }).join('')
  }
  function renderReview(task, students) {
    var box = $('#reviewBox')
    if (!box) return
    var list = window.GraderReview.reviewList(students)
    var canFinalize = task.status === 'review' || task.status === 'graded'
    var html = '<div class="row"><h4 class="grow">人工复核' + (list.length ? '（' + list.length + ' 人）' : '') + '</h4>' +
      (canFinalize ? '<button class="btn btn-sm btn-primary" id="btnFinalize" type="button">定稿并写入班级统计</button>' : '') +
      '</div>'
    if (!list.length) {
      html += '<p class="muted" style="margin-top:6px">无需复核：全部学生均已出分且姓名置信度高。</p>'
    } else {
      html += list.map(function (s) {
        return '<div class="row" style="margin-top:8px;padding-top:8px;border-top:1px dashed #e5e7eb">' +
          '<span style="min-width:110px">' + s.idx + '. ' + escapeHtml(s.name || '（待识别）') + '</span>' +
          '<span class="grow">' + reviewBadgesHtml(s) + '</span>' +
          '<span class="muted">得分 ' + (s.score == null ? '-' : s.score) + ' / ' + (s.total_score == null ? '?' : s.total_score) + '</span>' +
          '<button class="btn btn-sm" data-review="' + s.idx + '" type="button">改分 / 确认姓名</button></div>'
      }).join('')
    }
    box.innerHTML = html
    box.classList.remove('hidden')
    $$('#reviewBox [data-review]').forEach(function (b) {
      b.onclick = function () {
        var idx = +b.getAttribute('data-review')
        var st = (state.currentTask ? state.currentTask.students : []).filter(function (x) { return x.idx === idx })[0]
        if (!st) return
        openReviewModal(st).then(function (payload) {
          if (!payload) return
          state.adapters.db.updateStudent(task.task_id, idx, reviewPatch(st, payload)).then(function () {
            toast('已保存复核结果')
            openTask(task.task_id)
          }).catch(function (e) { toast('保存失败：' + (e && e.message ? e.message : e)) })
        })
      }
    })
    var fin = $('#btnFinalize')
    if (fin) fin.onclick = finalizeTask
  }
  /** 复核结果 → students 更新 patch（人工确认后清除待确认标记） */
  function reviewPatch(student, payload) {
    var patch = { name_confidence: 'high' }
    var name = payload.name == null ? '' : String(payload.name).trim()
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
    return new Promise(function (resolve) {
      var result = student.grading_result || {}
      var qs = Array.isArray(result.questions) ? result.questions : []
      var m = $('#modal')
      $('#modalTitle').textContent = '改分 · ' + (student.name || ('第 ' + student.idx + ' 位'))
      var body = '<label>姓名</label>' +
        '<input type="text" id="rvName" value="' + escapeHtml(student.name || '') + '" placeholder="（待识别）" style="max-width:220px">'
      if (qs.length) {
        body += '<table class="tb" style="margin-top:10px"><thead><tr><th>题</th><th>学生答案</th><th>标准答案</th>' +
          '<th style="width:46px">对</th><th style="width:90px">得分</th></tr></thead><tbody>' +
          qs.map(function (q, i) {
            return '<tr><td>' + escapeHtml(String(q.q)) + '</td>' +
              '<td>' + escapeHtml(q.studentAnswer || '') + '</td>' +
              '<td>' + escapeHtml(q.standardAnswer || '') + '</td>' +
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
      $('#modalBody').innerHTML = body
      m.classList.remove('hidden')
      if (qs.length) {
        var recompute = function () {
          var sum = 0
          $$('#modalBody [data-rv-score]').forEach(function (x) { sum += Number(x.value) || 0 })
          $('#rvTotal').textContent = sum
        }
        $$('#modalBody [data-rv-score]').forEach(function (x) { x.oninput = recompute })
        $$('#modalBody [data-rv-correct]').forEach(function (c) {
          c.onchange = function () {
            var i = c.getAttribute('data-rv-correct')
            var inp = $('#modalBody [data-rv-score="' + i + '"]')
            if (c.checked && inp && Number(inp.value) === 0) { inp.value = '1'; recompute() }
          }
        })
      }
      function done(v) {
        m.classList.add('hidden')
        m.onclick = null
        $('#modalOk').onclick = null
        $('#modalCancel').onclick = null
        resolve(v)
      }
      $('#modalOk').onclick = function () {
        var name = $('#rvName') ? $('#rvName').value : ''
        if (qs.length) {
          var edits = []
          $$('#modalBody [data-rv-score]').forEach(function (inp) {
            var i = +inp.getAttribute('data-rv-score')
            var cb = $('#modalBody [data-rv-correct="' + i + '"]')
            edits[i] = { score: Number(inp.value) || 0, correct: cb ? cb.checked : undefined }
          })
          done({ name: name, result: window.GraderReview.applyQuestionScores(result, edits) })
        } else {
          done({
            name: name,
            score: Number($('#rvScore').value) || 0,
            totalScore: Number($('#rvTotalScore').value) || 0,
          })
        }
      }
      $('#modalCancel').onclick = function () { done(null) }
      m.onclick = function (e) { if (e.target === m) done(null) }
    })
  }
  /** 定稿：写 class_summary（含缺交）+ status=graded */
  function finalizeTask() {
    var cur = state.currentTask
    if (!cur) return
    var task = cur.task
    var absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    var summary = window.GraderReview.classSummary(cur.students, absent, new Date().toISOString())
    state.adapters.db.updateTask(task.task_id, {
      status: 'graded', class_summary: summary, graded_at: new Date().toISOString(),
    }).then(function () {
      toast('已定稿：正确率 ' + (summary.overallAccuracy * 100).toFixed(1) + '%（' + summary.gradedCount + ' 人已判' +
        (summary.absentCount ? ' + 缺交 ' + summary.absentCount + ' 人' : '') +
        (summary.ungradedCount ? '，另有 ' + summary.ungradedCount + ' 人未判未计入' : '') + '），可点「学情报告」查看')
      openTask(task.task_id)
    }).catch(function (e) { toast('定稿失败：' + (e && e.message ? e.message : e)) })
  }

  /* ---------------- 班级学情报告（P2-1） ---------------- */
  function accClass(rate) {
    if (rate >= 0.75) return 'ok'
    if (rate >= 0.5) return 'warn'
    return 'bad'
  }
  function reportFileName(report, suffix) {
    var m = report.meta || {}
    var base = (m.className || m.taskId || '学情报告') + (m.hwCount ? '_第' + m.hwCount + '次作业' : '')
    return base.replace(/[\\/:*?"<>|\s]+/g, '_') + '_' + suffix + '.csv'
  }
  /** 下载文本文件（CSV 带 BOM，Excel 直接双击不乱码） */
  function downloadText(filename, text) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' })
    var url = URL.createObjectURL(blob)
    var a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    setTimeout(function () { URL.revokeObjectURL(url); if (a.parentNode) a.parentNode.removeChild(a) }, 0)
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text)
    }
    return new Promise(function (resolve, reject) {
      var ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      var ok = false
      try { ok = document.execCommand('copy') } catch (e) { ok = false }
      document.body.removeChild(ta)
      ok ? resolve() : reject(new Error('浏览器不允许剪贴板写入'))
    })
  }
  function renderReport(task, students) {
    var absent = (task.progress && task.progress.absent && task.progress.absent.names) || []
    var report = window.GraderReport.buildReport(students, absent, {
      taskId: task.task_id,
      className: task.class_name,
      hwCount: task.hw_count,
      generatedAt: new Date().toISOString(),
      finalizedAt: task.class_summary && task.class_summary.finalizedAt,
    })
    state.report = report
    $('#reportTitle').textContent = (task.class_name || task.task_id) + ' · 学情报告'
    var c = report.counts, o = report.overall
    var html = '<div class="card">' +
      '<div class="row"><h4 class="grow">概览</h4>' +
      '<span class="muted">生成于 ' + escapeHtml(window.GraderReport.formatTime(report.meta.generatedAt)) + '</span></div>' +
      '<div class="statgrid">' +
      '<div class="stat ' + accClass(o.accuracy) + '"><b>' + o.accuracyPercent + '</b><span>全班正确率</span></div>' +
      '<div class="stat"><b>' + o.avgScore + '</b><span>平均分（满分 ' + o.fullScore + '）</span></div>' +
      '<div class="stat"><b>' + window.GraderReport.formatPercent(o.passRate) + '</b><span>及格率（≥60%）</span></div>' +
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
          return '<li><b>第' + x.q + '题</b> 错误率 ' + window.GraderReport.formatPercent(x.errorRate) +
            '（' + x.correctCount + '/' + x.totalCount + ' 正确）· 错：' + escapeHtml(x.wrongNames.join('、')) + '</li>'
        }).join('') + '</ul></div>'
    }

    html += '<div class="card"><div class="row"><h4 class="grow">逐题错误率</h4>' +
      '<span class="muted">按错误率降序</span></div>' +
      (report.perQuestion.length
        ? '<table class="tb" style="margin-top:8px"><thead><tr><th>题号</th><th class="num">正确/应答</th>' +
          '<th class="num">错误率</th><th>处置</th><th>错误学生</th></tr></thead><tbody>' +
          report.perQuestion.map(function (x) {
            return '<tr><td>' + x.q + '</td><td class="num">' + x.correctCount + ' / ' + x.totalCount + '</td>' +
              '<td class="num">' + window.GraderReport.formatPercent(x.errorRate) + '</td>' +
              '<td><span class="lv ' + x.level + '">' + ({ hard: '重讲', watch: '关注', ok: '通过' }[x.level] || '') + '</span></td>' +
              '<td>' + escapeHtml(x.wrongNames.join('、') || '—') + '</td></tr>'
          }).join('') + '</tbody></table>'
        : '<p class="muted" style="margin-top:6px">暂无逐题数据（还没有学生出分）。</p>') +
      '</div>'

    if (report.weakStudents.length) {
      html += '<div class="card"><div class="row"><h4 class="grow">薄弱学生</h4>' +
        '<span class="muted">正确率 < 60%</span></div><ul class="rep-list">' +
        report.weakStudents.map(function (w) {
          return '<li><b>' + escapeHtml(w.name) + '</b> ' + w.score + '/' + w.totalScore +
            '（' + window.GraderReport.formatPercent(w.accuracy) + '）' +
            (w.wrongQs.length ? '· 失分题：' + w.wrongQs.join('、') : '') + '</li>'
        }).join('') + '</ul></div>'
    }

    if (report.commonErrors.length) {
      html += '<div class="card"><h4>常见错误</h4><ul class="rep-list">' +
        report.commonErrors.map(function (s) { return '<li>' + escapeHtml(s) + '</li>' }).join('') + '</ul></div>'
    }

    html += '<div class="card"><div class="row"><h4 class="grow">缺交名单' +
      (c.absent ? '（' + c.absent + ' 人）' : '') + '</h4>' +
      '<button class="btn btn-sm" id="btnReportAbsent" type="button">修改缺交</button></div>' +
      (report.absentNames.length
        ? '<div style="margin-top:8px">' + report.absentNames.map(function (n) {
          return '<span class="st failed" style="margin:2px 6px 2px 0">' + escapeHtml(n) + '</span>'
        }).join('') + '</div>'
        : '<p class="muted" style="margin-top:6px">未标记缺交。</p>') +
      '</div>'

    $('#reportBody').innerHTML = html
    var fix = $('#btnReportAbsent')
    if (fix) fix.onclick = function () {
      startAbsentFlow().then(function (sel) {
        if (sel) openReport(task.task_id)
      })
    }
  }
  function openReport(taskId) {
    var a = state.adapters
    $('#reportBody').innerHTML = '<p class="muted">加载中…</p>'
    showView('report')
    return Promise.all([a.db.getTask(taskId), a.db.listStudents(taskId)]).then(function (rs) {
      renderReport(rs[0], rs[1])
    }).catch(function (e) {
      $('#reportBody').innerHTML = '<p style="color:#b91c1c">报告生成失败：' + escapeHtml(e && e.message ? e.message : e) + '</p>'
    })
  }

  /* ---------------- 确认弹窗 ---------------- */
  function confirmModal(title, bodyHtml) {
    return new Promise(function (resolve) {
      var m = $('#modal')
      $('#modalTitle').textContent = title
      $('#modalBody').innerHTML = bodyHtml
      m.classList.remove('hidden')
      function done(v) {
        m.classList.add('hidden')
        m.onclick = null
        $('#modalOk').onclick = null
        $('#modalCancel').onclick = null
        resolve(v)
      }
      $('#modalOk').onclick = function () { done(true) }
      $('#modalCancel').onclick = function () { done(false) }
      m.onclick = function (e) { if (e.target === m) done(false) }
    })
  }

  /* ---------------- 闸门（M3 / P1-2） ---------------- */
  function setGateBtn(running) {
    var btn = $('#btnGate')
    if (!btn) return
    btn.disabled = !!running
    btn.textContent = running ? '校验中…' : '校验答案'
  }
  function pickModelId(a) {
    return a.llm.listModels().then(function (models) {
      var list = (models || []).filter(function (m) { return m && m.disabled !== true })
      if (!list.length) throw new Error('没有可用模型（自部署模式需配置 OPENAI_API_KEY）')
      return list[0].id
    })
  }
  /** 跑闸门并落库：status → ready/matching_failed，结果写 task.progress.gate */
  function runGateFlow(task, students) {
    var a = state.adapters
    return pickModelId(a).then(function (modelId) {
      return window.GraderGating.runGate({
        adapters: a,
        task: { taskId: task.task_id, standardAnswerImages: task.standard_answer_images || [] },
        students: students || [],
        model: modelId,
        sampleSize: 3,
      })
    }).then(function (agg) {
      var progress = Object.assign({}, task.progress || {})
      progress.gate = {
        match: agg.match, checked: agg.checked, failed: agg.failed,
        reason: agg.reason, at: agg.at || new Date().toISOString(),
      }
      return a.db.updateTask(task.task_id, {
        status: window.GraderGating.gateStatus(agg),
        progress: progress,
      }).then(function () { return agg })
    })
  }
  /** ISO 时间 → 本地可读（YYYY-MM-DD HH:mm），异常值原样返回 */
  function fmtTime(iso) {
    if (!iso) return ''
    var d = new Date(iso)
    if (isNaN(d.getTime())) return String(iso)
    var p = function (n) { return String(n).length < 2 ? '0' + n : String(n) }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
  }
  function gateSummaryHtml(gate) {
    var cls = gate.match ? 'gate-ok' : 'gate-bad'
    var failedN = (gate.failed || []).length
    var head = gate.match
      ? '<span class="' + cls + '">校验通过</span><span class="muted"> · 抽样 ' + gate.checked + ' 人</span>'
      : '<span class="' + cls + '">校验未通过</span><span class="muted"> · 抽样 ' + gate.checked + ' 人，' + failedN + ' 人不符</span>'
    var at = gate.at ? '<span class="muted"> · ' + escapeHtml(fmtTime(gate.at)) + '</span>' : ''
    var reason = gate.reason ? '<p class="' + cls + '" style="margin-top:6px">' + escapeHtml(gate.reason) + '</p>' : ''
    var rows = ''
    ;(gate.failed || []).forEach(function (f) {
      ;(f.evidence || []).forEach(function (e) {
        rows += '<tr><td>' + f.idx + (f.name ? ' ' + escapeHtml(f.name) : '') + '</td>' +
          '<td>' + escapeHtml(e.item || '') + '</td><td>' + escapeHtml(e.answerKey || '') + '</td>' +
          '<td>' + escapeHtml(e.examPaper || '') + '</td><td>' + escapeHtml(e.verdict || '') + '</td></tr>'
      })
    })
    var table = rows
      ? '<table class="tb" style="margin-top:8px"><thead><tr><th>学生</th><th>对比项</th><th>答案键</th><th>试卷</th><th>结论</th></tr></thead><tbody>' + rows + '</tbody></table>'
      : ''
    return '<h4>答案匹配校验</h4><div style="margin-top:6px">' + head + at + '</div>' + reason + table
  }
  function renderGateResult(task) {
    var box = $('#gateResult')
    if (!box) return
    var gate = task.progress && task.progress.gate
    if (!gate) { box.classList.add('hidden'); box.innerHTML = ''; return }
    box.innerHTML = gateSummaryHtml(gate)
    box.classList.remove('hidden')
  }
  function startGate() {
    var cur = state.currentTask
    if (!cur || state.gate.running || state.grading.running) return
    var task = cur.task
    var prevStatus = task.status
    var a = state.adapters
    state.gate.running = true
    setGateBtn(true)
    a.db.updateTask(task.task_id, { status: 'matching' }).catch(function () {})
    setTaskStatusUi('matching')
    runGateFlow(task, cur.students).then(function (agg) {
      toast(agg.match
        ? '答案校验通过（抽样 ' + agg.checked + ' 人）'
        : '答案校验未通过：' + (agg.reason || '存在不符项'))
    }).catch(function (err) {
      toast('校验失败：' + (err && err.message ? err.message : String(err)))
      a.db.updateTask(task.task_id, { status: prevStatus }).catch(function () {})
    }).then(function () {
      state.gate.running = false
      setGateBtn(false)
      if (state.currentTask && state.currentTask.task.task_id === task.task_id) openTask(task.task_id)
    })
  }

  /* ---------------- 判分（M4 / P1-1，闸门前置 P1-2） ---------------- */
  function setGradeBtn(running) {
    var btn = $('#btnGrade')
    if (!btn) return
    btn.disabled = !!running
    btn.textContent = running ? '判分中…' : '开始判分'
  }
  function startGrading() {
    var cur = state.currentTask
    if (!cur || state.grading.running || state.gate.running) return
    var task = cur.task
    var prevStatus = task.status
    var a = state.adapters
    var cfg = window.APP_CONFIG.grading
    var taskGate = task.progress && task.progress.gate
    var settledGate = null
    // 进度落库（P1-3）：逐生写入，串行化 + 在途合并，避免旧值后到覆盖新值
    var totalN = cur.students.length
    var alreadyGraded = cur.students.filter(function (s) { return s.grading_status === 'graded' }).length
    var progressState = Object.assign({}, task.progress || {})
    var saver = window.GraderProgress.createProgressSaver(function (p) {
      return a.db.updateTask(task.task_id, { progress: p })
    })
    function writeProgress(patch) {
      // 以最新 task.progress 为基座合并：闸门/缺交等并发写入的字段不能被旧快照覆盖
      var latest = (state.currentTask && state.currentTask.task.task_id === task.task_id)
        ? state.currentTask.task.progress
        : null
      progressState = window.GraderProgress.mergeProgress(latest || progressState, 'grading',
        Object.assign({ stage: 'grading', total: totalN, at: new Date().toISOString() }, patch))
      if (state.currentTask && state.currentTask.task.task_id === task.task_id) {
        state.currentTask.task.progress = progressState
      }
      return saver.push(progressState)
    }
    state.grading.running = true
    setGradeBtn(true)
    $('#gradeProgress').classList.remove('hidden')
    $('#gradeLabel').textContent = '准备中…'
    $('#gradeCount').textContent = ''
    $('#gradeBar').style.width = '0%'

    // 闸门前置：ready/review/grading（刷新后续判）视为已通过；matching_failed 复用既有结果；其余先跑闸门
    var gatePromise
    if (task.status === 'ready' || task.status === 'review' || task.status === 'grading' || (taskGate && taskGate.match)) {
      gatePromise = Promise.resolve(taskGate || { match: true })
    } else if (task.status === 'matching_failed' && taskGate) {
      gatePromise = Promise.resolve(taskGate)
    } else {
      $('#gradeLabel').textContent = '答案校验中…'
      a.db.updateTask(task.task_id, { status: 'matching' }).catch(function () {})
      gatePromise = runGateFlow(task, cur.students)
    }

    gatePromise.then(function (g) {
      settledGate = g || null
      if (g && !g.match) {
        var body = '<p>抽样 ' + (g.checked || 0) + ' 人比对不一致：</p>' +
          '<p class="gate-bad">' + escapeHtml(g.reason || '存在不符项') + '</p>' +
          '<p class="muted">标准答案图可能与本次试卷不匹配。仍要按当前答案判分吗？</p>'
        return confirmModal('答案校验未通过', body).then(function (ok) {
          if (!ok) { var e = new Error('已取消判分'); e.cancelled = true; throw e }
          return maybeConfirmAbsent(task, cur.students).then(function () { return pickModelId(a) })
        })
      }
      return maybeConfirmAbsent(task, cur.students).then(function () { return pickModelId(a) })
    }).then(function (modelId) {
      a.db.updateTask(task.task_id, { status: 'grading' }).catch(function () {})
      setTaskStatusUi('grading') // 实时反馈：阶段条/徽标立即切到判分中
      writeProgress({ done: alreadyGraded, failed: 0 }) // 续判基准：已完成学生计入 done
      var writeQueue = [] // 收集逐生落库 Promise：gradeTask 不等待 onStudentDone，收尾前必须全部落定
      var ctx = {
        adapters: a,
        task: { taskId: task.task_id, standardAnswerImages: task.standard_answer_images || [] },
        model: modelId,
        concurrency: cfg.concurrency,
        maxRetries: cfg.maxRetries,
        baseDelayMs: cfg.baseDelayMs,
        onProgress: function (p) {
          var done = p.done + p.failed
          $('#gradeLabel').textContent = '判分中…' + (p.last && p.last.name ? '（' + p.last.name + '）' : '')
          $('#gradeCount').textContent = done + ' / ' + p.total
          $('#gradeBar').style.width = Math.round(done / Math.max(1, p.total) * 100) + '%'
          writeProgress({ done: alreadyGraded + p.done, failed: p.failed })
        },
        onStudentDone: function (student, result) {
          var patch = window.GraderGrading.studentPatchFromResult(student, result, new Date().toISOString())
          updateStuCard(student.idx, patch) // 逐生即时更新卡片（不重绘列表，图片不闪）
          var p = a.db.updateStudent(task.task_id, student.idx, patch)
          writeQueue.push(p)
          return p
        },
      }
      return window.GraderWorker.gradeTask(
        { taskId: task.task_id, students: window.GraderGrading.toWorkerStudents(cur.students) },
        window.GraderGrading.createGradingDeps(ctx)
      ).then(function (out) { return { out: out, writeQueue: writeQueue } })
    }).then(function (r) {
      var out = r.out
      // 失败学生：落 error_summary，grading_status 保持 pending（再次判分即续判重试）
      var chain = Promise.resolve()
      out.results.filter(function (x) { return !x.ok }).forEach(function (x) {
        chain = chain.then(function () {
          return a.db.updateStudent(task.task_id, x.item.idx, window.GraderGrading.studentPatchFromError(x.error)).catch(function () {})
        })
      })
      return chain.then(function () {
        // 等全部成功落库完成（单条失败只记日志，不阻断收尾）
        return Promise.all(r.writeQueue.map(function (p) {
          return p.catch(function (e) { console.error('[grade] 落库失败', e) })
        }))
      }).then(function () {
        writeProgress({ stage: 'done', done: totalN, failed: out.failed })
        return saver.flush().then(function () {
          return a.db.updateTask(task.task_id, { status: out.failed ? 'review' : 'graded' }).catch(function () {})
            .then(function () {
              toast('判分完成：成功 ' + out.done + '，失败 ' + out.failed + '，跳过 ' + out.skipped)
            })
        })
      })
    }).catch(function (err) {
      var interrupted = Promise.resolve()
      if (progressState.grading) { // 有进度才标记中断，避免脏写
        progressState = window.GraderProgress.mergeProgress(progressState, 'grading', { stage: 'interrupted' })
        interrupted = saver.push(progressState).then(function () { return saver.flush() })
      }
      return interrupted.then(function () {
        if (err && err.cancelled) {
          toast('已取消判分')
          // 闸门刚跑过则保留其真实状态（ready/matching_failed），否则回滚原状态
          if (!settledGate) a.db.updateTask(task.task_id, { status: prevStatus }).catch(function () {})
        } else {
          toast('判分失败：' + (err && err.message ? err.message : String(err)))
          a.db.updateTask(task.task_id, {
            status: settledGate ? window.GraderGating.gateStatus(settledGate) : prevStatus,
          }).catch(function () {})
        }
      })
    }).then(function () {
      state.grading.running = false
      setGradeBtn(false)
      $('#gradeProgress').classList.add('hidden')
      if (state.currentTask && state.currentTask.task.task_id === task.task_id) openTask(task.task_id)
    })
  }

  /* ---------------- 登录 ---------------- */
  function showLogin() {
    state.user = null
    setHeader(null)
    showView('login')
    var cloud = $('#loginCloud'), local = $('#loginLocal')
    cloud.classList.toggle('hidden', state.mode !== 'cloud')
    local.classList.toggle('hidden', state.mode !== 'selfhost')
  }

  function afterLogin(user) {
    state.user = user
    setHeader(user)
    loadTasks()
  }

  function bindLogin() {
    // 云：手机 OTP
    $('#btnSendCode').onclick = function () {
      var phone = $('#phone').value.trim()
      showErr('#phoneErr', '')
      if (!/^1\d{10}$/.test(phone)) { showErr('#phoneErr', '请输入正确的 11 位手机号'); return }
      var btn = this
      btn.disabled = true
      state.adapters.auth.sendPhoneCode(phone).then(function () {
        toast('验证码已发送')
        var left = 60
        btn.textContent = left + 's 后重发'
        var t = setInterval(function () {
          left--
          btn.textContent = left + 's 后重发'
          if (left <= 0) { clearInterval(t); btn.disabled = false; btn.textContent = '获取验证码' }
        }, 1000)
      }).catch(function (e) {
        btn.disabled = false
        showErr('#loginErr', e.message)
      })
    }
    $('#btnVerify').onclick = function () {
      var phone = $('#phone').value.trim(), code = $('#code').value.trim()
      showErr('#loginErr', '')
      if (!/^\d{6}$/.test(code)) { showErr('#loginErr', '请输入 6 位验证码'); return }
      state.adapters.auth.verifyPhoneCode(phone, code).then(afterLogin).catch(function (e) { showErr('#loginErr', e.message) })
    }
    $('#btnWbLogin').onclick = function () {
      state.adapters.auth.signInWithWorkbuddy().catch(function (e) { showErr('#loginErr', e.message) })
    }
    // 本地：口令
    $('#btnPwdLogin').onclick = function () {
      showErr('#loginErr', '')
      state.adapters.auth.signInWithPassword($('#password').value).then(afterLogin).catch(function (e) { showErr('#loginErr', e.message) })
    }
    $('#btnLogout').onclick = function () {
      state.adapters.auth.signOut().then(showLogin).catch(function () { showLogin() })
    }
  }

  /* ---------------- 启动 ---------------- */
  function boot() {
    try {
      state.adapters = window.getAdapters()
      state.mode = window.APP_MODE
    } catch (e) {
      showView('login')
      showErr('#loginErr', '初始化失败：' + e.message + '（云模式需 config/publicConfig.js 真实配置）')
      return
    }
    bindLogin()
    setHeader(null)
    state.adapters.auth.restoreAuth().then(function (session) {
      if (session) afterLogin(session.user ? { name: session.user.name } : { name: '已登录' })
      else showLogin()
    }).catch(function (e) {
      showLogin()
      showErr('#loginErr', e.message)
    })
  }

  /* ---------------- 向导事件 ---------------- */
  function bindWizard() {
    $('#toStep2').onclick = function () {
      var cn = $('#className').value.trim()
      if (!cn) { toast('请填写班级名称'); return }
      state.draft.className = cn
      state.draft.hwCount = Math.max(1, Math.min(99, +$('#hwCount').value || 1))
      setStep(2)
    }
    $('#backStep1').onclick = function () { setStep(1) }
    $('#backStep2').onclick = function () { setStep(2) }
    $('#backStep3').onclick = function () { setStep(3) }
    $('#toStep3').onclick = function () {
      if (!state.draft.stdImages.length) { toast('请至少上传 1 张标准答案图'); return }
      setStep(3)
    }
    $('#toStep4').onclick = function () {
      if (!state.draft.students.length) { toast('请至少添加 1 名学生'); return }
      for (var i = 0; i < state.draft.students.length; i++) {
        if (!state.draft.students[i].hwImgs.length) { toast('第 ' + (i + 1) + ' 位学生缺少作业图'); return }
      }
      renderSummary()
      setStep(4)
    }
    $('#btnAddStu').onclick = function () {
      var name = $('#stuName').value.trim()
      state.draft.students.push({ id: nextId(), name: name, nameImg: null, hwImgs: [] })
      $('#stuName').value = ''
      renderStudents()
    }
    $('#btnSubmit').onclick = submitTask
    bindDrop($('#stdDrop'), $('#stdFile'), function (files) {
      readFiles(files, state.draft.stdImages, false)
      renderStd()
    })
    $('#btnNewTask').onclick = function () { setStep(1); showView('upload') }
    $('#btnRefreshTasks').onclick = function () { loadTasks() }
    $('#btnBackTasks').onclick = function () { loadTasks() }
    $('#btnGate').onclick = startGate
    $('#btnGrade').onclick = startGrading
    $('#btnAbsent').onclick = function () {
      startAbsentFlow().then(function (sel) {
        if (sel && state.currentTask) openTask(state.currentTask.task.task_id)
      })
    }
    $('#btnRosterNav').onclick = function () { openRoster() }
    $('#btnReport').onclick = function () {
      if (state.currentTask) openReport(state.currentTask.task.task_id)
    }
    $('#btnReportBack').onclick = function () {
      if (state.currentTask) openTask(state.currentTask.task.task_id)
      else loadTasks()
    }
    $('#btnCopyReport').onclick = function () {
      if (!state.report) return
      copyText(window.GraderReport.toTextReport(state.report))
        .then(function () { toast('文本报告已复制，可直接粘贴到班级群') })
        .catch(function (e) { toast('复制失败：' + (e && e.message ? e.message : e)) })
    }
    $('#btnCsvQuestions').onclick = function () {
      if (!state.report) return
      downloadText(reportFileName(state.report, '逐题'), window.GraderReport.toCsv(state.report))
      toast('已导出逐题 CSV')
    }
    $('#btnCsvScores').onclick = function () {
      if (!state.report) return
      downloadText(reportFileName(state.report, '成绩'), window.GraderReport.toScoreCsv(state.report))
      toast('已导出成绩 CSV')
    }
    $('#btnPrintReport').onclick = function () { window.print() }
    $('#btnRosterBack').onclick = function () {
      if (state.currentTask) openTask(state.currentTask.task.task_id)
      else loadTasks()
    }
    $('#btnSaveRoster').onclick = saveRoster
    $('#rosterNames').oninput = updateRosterCount
    // 切换班级名时重新载入该班名册，避免把 A 班名单存进 B 班
    $('#rosterClass').onchange = function () { loadRosterIntoForm($('#rosterClass').value.trim()) }
    renderStd()
    renderStudents()
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { boot(); bindWizard() })
  else { boot(); bindWizard() }
})()
