/**
 * adapters/index.js — 适配层入口（惰性初始化）：返回自部署实现。
 * 判分 worker 与 UI 只面向本文件暴露的统一接口，不感知后端差异。
 */
(function () {
  window.getAdapters = function () {
    if (window.__adapters) return window.__adapters
    if (typeof window.LocalAdapters !== 'function') {
      throw new Error('缺少本地适配器：请确认 index.html 已加载 adapters/local.js')
    }
    window.__adapters = window.LocalAdapters()
    return window.__adapters
  }
})()
