/**
 * config.js — 全局配置（模式 + 各适配器参数）
 *
 * 2026-12-04 决策：**云模式放弃，仅保留自部署**（桌面版 / 局域网 / 学校服务器同一形态）。
 * 背景：云应用域名与 publishableKey 的 Origin 不匹配导致登录不可用；双模式维护成本大于收益。
 * cloud 适配器（adapters/cloud.js）与 config/publicConfig* 暂留代码不删（可回滚），但不再启用。
 */
window.APP_CONFIG = {
  mode: 'selfhost',

  selfhost: {
    apiBase: '', // 空 = 同源（server/app.py 同端口服务）
  },

  cloud: {
    // 已弃用（2026-12-04）：保留结构仅为回滚；自部署模式不读取
    publicConfig: null,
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

// publicConfig.js 加载失败（selfhost 模式未部署该文件）时保持 null，cloud 模式会明确报错
window.PUBLIC_CONFIG = window.PUBLIC_CONFIG || null
