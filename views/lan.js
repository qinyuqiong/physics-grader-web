/**
 * views/lan.js — 页面底部的局域网访问状态条（P7-1）
 *
 * 三种状态，对应三种真实处境：
 *   关闭       → 提示"仅本机可访问"，给一个去设置页的入口
 *   已开待重启 → 明确说"重启应用后生效"（监听地址是启动参数，热切换要拆 socket）
 *   已开生效   → 显示地址 + 复制 + 二维码
 *
 * 云模式没有 /api/lan（拉不到就整条隐藏），因此不影响既有部署形态。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.LanView = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  let host = null
  let state = null

  function need() {
    if (!host) throw new Error('LanView 未初始化：请先调用 init(host)')
    return host
  }

  function fetchLan() {
    return fetch('/api/lan', { credentials: 'include' })
      .then(function (r) {
        if (!r.ok) return null
        return r.json()
      })
      .catch(function () { return null })
  }

  function setText(el, text) {
    if (el) el.textContent = text || ''
  }

  function show(el, on) {
    if (el) el.classList.toggle('hidden', !on)
  }

  function render(j) {
    const h = need()
    const bar = h.$('#lanBar')
    const text = h.$('#lanText')
    const copyBtn = h.$('#btnCopyLan')
    const qrBtn = h.$('#btnQrLan')
    const openBtn = h.$('#btnOpenLanSettings')
    const dot = bar ? bar.querySelector('.lan-dot') : null

    state = j
    if (!bar) return

    // 拉不到（云模式、未登录、接口不存在）→ 整条不显示
    if (!j || typeof j.enabled !== 'boolean') {
      show(bar, false)
      return
    }
    show(bar, true)

    const ready = j.enabled && !j.needRestart && j.url
    if (dot) {
      dot.className = 'lan-dot' + (ready ? ' on' : '')
    }

    if (!j.enabled) {
      setText(text, '仅本机可访问')
      show(copyBtn, false)
      show(qrBtn, false)
      show(openBtn, true)
      if (openBtn) openBtn.textContent = '开启局域网访问'
      return
    }

    if (j.needRestart) {
      setText(text, '局域网访问已开启，重启应用后生效')
      show(copyBtn, false)
      show(qrBtn, false)
      show(openBtn, true)
      if (openBtn) openBtn.textContent = '去设置查看'
      return
    }

    if (!j.ip) {
      setText(text, '已开启，但没找到局域网地址（检查是否已连 Wi‑Fi 或网线）')
      show(copyBtn, false)
      show(qrBtn, false)
      show(openBtn, false)
      return
    }

    setText(text, j.url)
    show(copyBtn, true)
    show(qrBtn, true)
    show(openBtn, false)
  }

  function refresh() {
    return fetchLan().then(function (j) {
      render(j)
      return j
    })
  }

  function copyAddress() {
    const h = need()
    if (!state || !state.url) return
    const done = function () { h.toast('局域网地址已复制') }
    const fail = function (e) { h.toast('复制失败：' + (e && e.message ? e.message : e)) }
    const clip = window.GraderClipboard
    if (!clip) { fail(new Error('剪贴板模块未加载')); return }
    clip.copyText(state.url).then(done).catch(fail)
  }

  function openQr() {
    const h = need()
    if (!state || !state.url) return
    const box = h.$('#qrBox')
    const urlEl = h.$('#qrUrl')
    if (!box) return
    try {
      if (!window.GraderQr) throw new Error('二维码库未加载')
      box.innerHTML = window.GraderQr.toSvg(state.url, { size: 220 })
    } catch (e) {
      box.innerHTML = '<p class="muted">二维码生成失败：' + h.escapeHtml(e.message) + '</p>'
    }
    setText(urlEl, state.url)
    h.$('#qrModal').classList.remove('hidden')
  }

  function closeQr() {
    const h = need()
    const m = h.$('#qrModal')
    if (m) m.classList.add('hidden')
  }

  function bind() {
    const h = need()
    const on = function (sel, fn) {
      const el = h.$(sel)
      if (el) el.onclick = fn
    }
    on('#btnCopyLan', copyAddress)
    on('#btnQrLan', openQr)
    on('#btnCloseQr', closeQr)
    on('#btnOpenLanSettings', function () {
      closeQr()
      if (typeof h.openSettings === 'function') h.openSettings()
    })
    const modal = h.$('#qrModal')
    if (modal) {
      modal.onclick = function (e) {
        if (e.target === modal) closeQr()
      }
    }
    return api
  }

  function init(h) {
    host = h
    return api
  }

  const api = { init: init, bind: bind, refresh: refresh, copyAddress: copyAddress, openQr: openQr, closeQr: closeQr }
  return api
})
