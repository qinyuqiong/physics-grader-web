/**
 * views/settings.js — 设置页（P4-1）
 *
 * 职责：展示与修改「LLM 凭据 + 判分参数」。
 *   - 自部署：凭据保存到服务端 data/settings.json（服务端持久化，跨浏览器共享，保存后即时生效）
 *   - 云模式：凭据由平台管理，本页只可调整判分参数（存本机 localStorage）
 *
 * 安全：前端永远拿不到明文 Key（服务端只回掩码）；「留空＝不修改」，勾选复选框才清除。
 * 依赖由 app.js 通过 init(host) 注入：
 *   host = { $, $$, escapeHtml, toast, showView, configAdapter(), applyGrading(grading), mode() }
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.SettingsView = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  let host = null
  let current = null // 最近一次读取到的设置视图

  function init(h) { host = h; return API }
  function need() {
    if (!host) throw new Error('SettingsView 未初始化：请先调用 init(host)')
    return host
  }
  function mod() {
    if (typeof globalThis !== 'undefined' && globalThis.GraderSettings) return globalThis.GraderSettings
    throw new Error('缺少依赖模块: GraderSettings')
  }

  var SOURCE_TEXT = { settings: '设置文件', env: '环境变量', default: '默认值', platform: '平台管理' }
  var FIELD_LABEL = {
    'llm.base': 'LLM 端点', 'llm.model': '模型 ID', 'llm.apiKey': 'API Key',
    'grading.concurrency': '判分并发', 'grading.maxRetries': '重试次数', 'grading.baseDelayMs': '退避基数',
  }

  function sourceTag(kind) {
    var cls = kind === 'settings' ? 'graded' : (kind === 'default' ? 'pending' : 'uploaded')
    return '<span class="st ' + cls + '">' + (SOURCE_TEXT[kind] || kind) + '</span>'
  }

  function render(view) {
    const h = need()
    const R = mod()
    current = view
    const llm = view.llm || {}
    const gr = view.grading || {}
    const src = (view.sources && view.sources.llm) || {}
    const cloud = !!view.cloud
    const editableLlm = view.editable !== false && !cloud

    let html = '<div class="card"><h4>大模型接入</h4>'
    if (cloud) {
      html += '<p class="muted" style="margin-top:6px">云模式的模型与凭据由平台统一管理，此处仅可调整判分参数。</p>'
    } else {
      html += '<p class="muted" style="margin-top:6px">凭据保存在本机服务端（<code>data/settings.json</code>，权限 0600），' +
        '网页与接口只回显掩码；保存后立即生效，无需重启服务。</p>'
    }
    html += '<label>LLM 端点（OpenAI 兼容）</label>' +
      '<input type="text" id="setBase" value="' + h.escapeHtml(llm.base || '') + '" placeholder="https://api.openai.com/v1"' +
      (editableLlm ? '' : ' disabled') + '>' +
      '<p class="muted" style="margin-top:4px">当前来源：' + sourceTag(src.base || 'default') + '</p>' +

      '<label>API Key</label>' +
      '<input type="password" id="setKey" placeholder="' + (llm.apiKeySet ? h.escapeHtml(llm.apiKeyMasked) : '粘贴你的 API Key') + '"' +
      (editableLlm ? '' : ' disabled') + ' autocomplete="off">' +
      '<p class="muted" style="margin-top:4px">当前状态：' +
      (llm.apiKeySet ? '已配置 <span class="mono">' + h.escapeHtml(llm.apiKeyMasked) + '</span>（留空表示不修改）' : '未配置') +
      '　来源：' + sourceTag(src.apiKey || 'default') + '</p>' +
      (editableLlm && llm.apiKeySet
        ? '<label style="display:flex;gap:8px;align-items:center;margin-top:8px;font-weight:400">' +
          '<input type="checkbox" id="setClearKey" style="width:auto;min-height:auto">清除已保存的 API Key</label>'
        : '') +

      '<label>模型 ID</label>' +
      '<input type="text" id="setModel" value="' + h.escapeHtml(llm.model || '') + '" placeholder="gpt-4o"' +
      (editableLlm ? '' : ' disabled') + '>' +
      '<p class="muted" style="margin-top:4px">当前来源：' + sourceTag(src.model || 'default') + '</p>' +
      '</div>'

    html += '<div class="card"><h4>判分参数</h4>' +
      '<label>判分并发（1–8）</label>' +
      '<input type="number" id="setConcurrency" min="1" max="8" step="1" value="' + (gr.concurrency || 3) + '" style="max-width:140px">' +
      '<label style="margin-top:14px">失败重试次数（0–5）</label>' +
      '<input type="number" id="setRetries" min="0" max="5" step="1" value="' + (gr.maxRetries != null ? gr.maxRetries : 3) + '" style="max-width:140px">' +
      '<label style="margin-top:14px">重试退避基数（毫秒，100–10000）</label>' +
      '<input type="number" id="setDelay" min="100" max="10000" step="100" value="' + (gr.baseDelayMs || 1000) + '" style="max-width:160px">' +
      '<p class="muted" style="margin-top:8px">并发越高判分越快，但上游限流概率上升；重试与退避用于应对网络抖动。</p>' +
      '</div>'

    // 局域网访问（仅自部署）：默认关闭；开启前必须已自定义口令
    if (!cloud) {
      const lan = view.lan || {}
      const canEnable = lan.canEnable !== false
      // 不用 disabled：灰掉的控件只会让人"点不动"，却不知道该去哪改。
      // 改为可点击 + 拦截 + 指路（滚到口令卡并聚焦新口令输入框）。
      html += '<div class="card"><h4>局域网访问</h4>' +
        '<label class="chk" style="margin-top:8px">' +
        '<input type="checkbox" id="setLanEnabled"' + (lan.enabled ? ' checked' : '') +
        (canEnable ? '' : ' data-blocked="1"') + '> ' +
        '允许同一 Wi‑Fi 下的手机或其他电脑访问</label>' +
        (canEnable
          ? '<p class="muted" style="margin-top:6px">' +
            '开启后页面底部会显示可复制的地址与二维码。修改监听地址需重启应用才生效（会要求重新登录）。</p>'
          : '<div class="lan-block">' +
            '<p class="lan-block-text">' + h.escapeHtml(lan.reason || '需先设置登录口令') + '</p>' +
            '<button class="btn btn-sm" id="btnGoSetPwd" type="button">先去设置登录口令 →</button>' +
            '</div>') +
        (lan.needRestart
          ? '<p class="muted" style="margin-top:4px;color:var(--warn)">已修改，重启应用后生效。</p>'
          : '') +
        '</div>'

      // 登录口令：改完立即生效，存 PBKDF2 哈希不存明文
      // 状态行：默认态直接给出出厂值（源码里就是明文，包内可读），
      // 避免「忘了口令又查不到」被挡在登录页外；自定义态只报状态、不回显。
      const pw = view.password || {}
      const pwState = pw.isDefault
        ? '<div class="pwd-state is-default">' +
            '<div class="pwd-line">' +
              '<span class="pwd-label">当前使用出厂默认口令</span>' +
              '<code class="mono pwd-value" id="pwdDefaultValue">' + h.escapeHtml(pw.value || '') + '</code>' +
              '<button class="btn btn-sm" id="btnCopyPwd" type="button">复制</button>' +
            '</div>' +
            '<p class="muted pwd-note">这个值写在安装包里，任何拿到安装包的人都能看到；' +
            '开放局域网或给其他老师使用前，请在下方改成自己的。</p>' +
          '</div>'
        : '<div class="pwd-state is-custom">' +
            '<b>已自定义口令</b>' +
            '<p class="muted pwd-note">出于安全考虑不回显。忘记时可删除数据目录下的 ' +
            '<span class="mono">settings.json</span> 恢复出厂默认（同时会清掉接口与判分配置）。</p>' +
          '</div>'

      html += '<div class="card" id="pwdCard"><h4>登录口令</h4>' +
        pwState +
        '<p class="muted" style="margin-top:10px">修改后立即生效，当前登录不会掉线；' +
        '口令以哈希形式保存，不存明文。</p>' +
        '<label>当前口令</label>' +
        '<input type="password" id="setOldPwd" autocomplete="current-password">' +
        '<label>新口令（至少 8 位）</label>' +
        '<input type="password" id="setNewPwd" autocomplete="new-password">' +
        '<div class="row" style="margin-top:10px">' +
        '<button class="btn btn-sm" id="btnChangePwd" type="button">修改口令</button>' +
        '<span class="muted" id="pwdHint"></span></div>' +
        '</div>'
    }

    // 数据与备份：数据在安装目录之外，老师必须知道"东西在哪"才谈得上备份
    html += '<div class="card"><h4>数据与备份</h4>' +
      '<label style="margin-top:10px">数据目录</label>' +
      '<p class="mono" id="dataDirPath" style="word-break:break-all;background:var(--surface-2);' +
      'border:1px solid var(--line);border-radius:2px;padding:8px 10px">' +
      h.escapeHtml(view.dataDir || '（未知）') + '</p>' +
      '<div class="row" style="margin-top:8px">' +
      '<button class="btn btn-sm" id="btnCopyDataDir" type="button">复制路径</button>' +
      '<span class="muted">备份＝整目录复制（含 app.db、files/、settings.json）</span></div>' +
      '<p class="muted" style="margin-top:8px">数据库、作业图片、接口凭据都在这个目录里；' +
      '复制它即完成备份，换机时把它放回同一路径即可恢复。</p>' +
      (view.logFile ? '<p class="muted" style="margin-top:4px">运行日志：<span class="mono">' +
        h.escapeHtml(view.logFile) + '</span></p>' : '') +
      '<p class="muted" style="margin-top:4px">日志与数据内含凭据与学情信息，拷贝给别人前请先清理。</p>' +
      '</div>'

    html += '<div class="card"><div class="row">' +
      '<button class="btn btn-primary" id="btnSaveSettings" type="button">保存设置</button>' +
      '<button class="btn" id="btnResetSettings" type="button">放弃修改</button>' +
      '<span class="grow"></span>' +
      '<span class="muted" id="setHint">' + (R.LIMITS ? '' : '') + '保存后对新建任务立即生效</span>' +
      '</div><div id="setErrors" class="grade-err" style="margin-top:8px"></div></div>'

    h.$('#settingsBody').innerHTML = html
    bindForm()
  }

  function readForm() {
    const h = need()
    const val = function (id) {
      const el = h.$('#' + id)
      return el ? el.value.trim() : ''
    }
    const clearEl = h.$('#setClearKey')
    const patch = {
      llm: {
        base: val('setBase'),
        model: val('setModel'),
        apiKey: val('setKey'),
        clearApiKey: !!(clearEl && clearEl.checked),
      },
      grading: {
        concurrency: Number(val('setConcurrency')) || 3,
        maxRetries: val('setRetries') === '' ? 3 : Number(val('setRetries')),
        baseDelayMs: Number(val('setDelay')) || 1000,
      },
    }
    if (patch.llm.clearApiKey) patch.llm.apiKey = ''
    return patch
  }

  function showErrors(errors) {
    const h = need()
    const box = h.$('#setErrors')
    if (!box) return
    box.innerHTML = (errors || []).map(function (e) {
      return (FIELD_LABEL[e.field] || e.field) + '：' + h.escapeHtml(e.msg)
    }).join('<br>')
  }

  function save() {
    const h = need()
    const R = mod()
    showErrors([])
    const patch = readForm()
    const check = R.validateSettings(patch)
    if (!check.ok) {
      showErrors(check.errors)
      h.toast('设置未保存：请检查标红的字段')
      return
    }
    h.$('#btnSaveSettings').disabled = true
    h.configAdapter().save(patch).then(function (view) {
      h.applyGrading(view.grading || {})
      render(view)
      const changed = view.changed || []
      h.toast(changed.length ? '设置已保存：' + changed.length + ' 项已更新' : '设置已保存（无改动）')
    }).catch(function (e) {
      if (e && e.errors && e.errors.length) {
        showErrors(e.errors)
        h.toast('设置未保存：请检查标红的字段')
      } else {
        h.toast('保存失败：' + (e && e.message ? e.message : e))
      }
    }).then(function () {
      const b = h.$('#btnSaveSettings')
      if (b) b.disabled = false
    })
  }

  /** 复制指定元素的文本（统一走 ui/clipboard.js：被拒会自动降级 execCommand） */
  function copyElementText(selector, okText) {
    const h = need()
    const el = h.$(selector)
    const text = el ? el.textContent.trim() : ''
    if (!text) return
    const clip = window.GraderClipboard
    const done = function () { h.toast(okText) }
    const fail = function (e) { h.toast('复制失败：' + (e && e.message ? e.message : e)) }
    if (!clip) { fail(new Error('剪贴板模块未加载')); return }
    clip.copyText(text).then(done).catch(fail)
  }

  function copyPath() {
    copyElementText('#dataDirPath', '数据目录路径已复制')
  }

  /** 修改登录口令：失败时保留输入，成功则刷新整页（canEnable 可能随之变化） */
  function changePassword() {
    const h = need()
    const oldEl = h.$('#setOldPwd')
    const newEl = h.$('#setNewPwd')
    const hint = h.$('#pwdHint')
    const oldPwd = oldEl ? oldEl.value : ''
    const newPwd = newEl ? newEl.value : ''
    if (!oldPwd || !newPwd) {
      if (hint) hint.textContent = '请填写当前口令与新口令'
      return
    }
    fetch('/api/auth/password', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword: oldPwd, newPassword: newPwd }),
    })
      .then(function (r) {
        return r.json().catch(function () { return {} }).then(function (j) {
          return { status: r.status, body: j }
        })
      })
      .then(function (res) {
        if (res.status !== 200) {
          const msg = (res.body && res.body.error) || ('请求失败 (' + res.status + ')')
          if (hint) hint.textContent = msg
          h.toast('修改失败：' + msg)
          return
        }
        h.toast('口令已修改')
        if (oldEl) oldEl.value = ''
        if (newEl) newEl.value = ''
        if (hint) hint.textContent = '已生效'
        if (window.LanView) window.LanView.refresh()
        open()
      })
      .catch(function (e) { h.toast('修改失败：' + (e && e.message ? e.message : e)) })
  }

  /** 保存局域网开关（与「保存设置」分开：它只影响一项，且需要重启才生效） */
  function saveLan(enabled) {
    const h = need()
    const adapter = h.configAdapter()
    adapter.save({ lan: { enabled: !!enabled } })
      .then(function () {
        h.toast(enabled ? '已开启，重启应用后生效' : '已关闭局域网访问')
        // 底部状态条要立刻反映新状态，否则用户返回列表仍看到「仅本机可访问」
        if (window.LanView) window.LanView.refresh()
        open()
      })
      .catch(function (e) {
        h.toast('保存失败：' + (e && e.message ? e.message : e))
        open()
      })
  }

  /** 把用户带到口令卡：滚动定位 + 短暂高亮 + 聚焦新口令输入框 */
  function goSetPassword() {
    const h = need()
    const card = h.$('#pwdCard')
    const input = h.$('#setNewPwd')
    if (card && card.scrollIntoView) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' })
      card.classList.add('is-highlight')
      setTimeout(function () { card.classList.remove('is-highlight') }, 1800)
    }
    const hint = h.$('#pwdHint')
    if (hint) hint.textContent = '设置口令后即可开启局域网访问'
    if (input) setTimeout(function () { input.focus({ preventScroll: true }) }, 320)
  }

  function bindForm() {
    const h = need()
    const pwdBtn = h.$('#btnChangePwd')
    if (pwdBtn) pwdBtn.onclick = changePassword
    const lanChk = h.$('#setLanEnabled')
    if (lanChk) {
      lanChk.onchange = function () {
        // 仍在用出厂默认口令：不静默吞掉，复位并向用户指路
        if (lanChk.getAttribute('data-blocked') === '1') {
          lanChk.checked = false
          h.toast('先设置登录口令，才能开启局域网访问')
          goSetPassword()
          return
        }
        saveLan(lanChk.checked)
      }
    }
    const goBtn = h.$('#btnGoSetPwd')
    if (goBtn) goBtn.onclick = goSetPassword
    const copyBtn = h.$('#btnCopyDataDir')
    if (copyBtn) copyBtn.onclick = copyPath
    const copyPwd = h.$('#btnCopyPwd')
    if (copyPwd) copyPwd.onclick = function () { copyElementText('#pwdDefaultValue', '口令已复制') }
    const saveBtn = h.$('#btnSaveSettings')
    if (saveBtn) saveBtn.onclick = save
    const resetBtn = h.$('#btnResetSettings')
    if (resetBtn) resetBtn.onclick = function () { open() }
  }

  function open() {
    const h = need()
    h.$('#settingsBody').innerHTML = '<span class="sk w40"></span><span class="sk w80"></span><span class="sk w60"></span>'
    h.showView('settings')
    return h.configAdapter().get().then(function (view) {
      render(view)
    }).catch(function (e) {
      h.$('#settingsBody').innerHTML = '<div class="empty" style="border-color:#f2c9c3">' +
        '<b style="color:#a92a1f">读取设置失败</b>' + h.escapeHtml(e && e.message ? e.message : e) + '</div>'
    })
  }

  /** 绑定顶栏入口（app.js bindWizard 中调用一次） */
  function bind() {
    const h = need()
    const btn = h.$('#btnSettings')
    if (btn) btn.onclick = function () { open() }
    const back = h.$('#btnSettingsBack')
    if (back) back.onclick = function () { h.loadTasks() }
  }

  const API = { init, bind, open, render, save }
  return API
})
