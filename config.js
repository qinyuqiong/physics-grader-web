/**
 * config.js — 全局配置
 */
window.APP_CONFIG = {
  selfhost: {
    apiBase: '', // 空 = 同源（server/app.py 同端口服务）
  },

  upload: {
    maxEdge: 1600,     // 客户端压缩长边
    quality: 0.85,     // JPEG 质量
    concurrency: 4,    // 并行上传并发
  },

  grading: {
    concurrency: 3,    // 判分并发池
    maxRetries: 3,     // 失败重试次数（指数退避）
    baseDelayMs: 1000,
  },
}
