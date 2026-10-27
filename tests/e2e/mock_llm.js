/* mock LLM 上游（OpenAI 兼容 SSE）——本地 UI 测试用，非真实模型
 * - 判定请求类型：system 提示词含「试卷校验员」→ 闸门；否则 → 判分
 * - 判分：第 1 次干净 JSON，第 2 次带 markdown 围栏+杂音（测 parseLlmJson 容错）
 * - 闸门结果由 POST /mock/config {gateMatch:boolean} 切换（UI 测试用）
 */
const http = require('http')
let gradeCalls = 0
let gateCalls = 0
let gateMatch = true
let gradingDelayMs = 0 // 判分响应延迟（P1-3 进度测试用；闸门不受影响）
let nameConfidence = 'high' // 姓名置信度（P1-5 复核测试用）

const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/mock/config') {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      try {
        const j = JSON.parse(body || '{}')
        if (typeof j.gateMatch === 'boolean') gateMatch = j.gateMatch
        if (typeof j.gradingDelayMs === 'number') gradingDelayMs = j.gradingDelayMs
        if (j.nameConfidence === 'high' || j.nameConfidence === 'low') nameConfidence = j.nameConfidence
      } catch (e) { /* ignore */ }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ gateMatch: gateMatch, gradingDelayMs: gradingDelayMs, nameConfidence: nameConfidence }))
    })
    return
  }
  if (req.method === 'POST' && req.url.endsWith('/chat/completions')) {
    let body = ''
    req.on('data', (c) => { body += c })
    req.on('end', () => {
      let input = {}
      try { input = JSON.parse(body) } catch (e) { /* ignore */ }
      const sys = (input.messages && input.messages[0] && String(input.messages[0].content)) || ''
      const isGate = sys.indexOf('试卷校验员') > -1
      let content
      if (isGate) {
        gateCalls++
        const gate = gateMatch
          ? {
              match: true,
              evidence: [{ item: '题型数量', answerKey: '选择10/填空6/解答4', examPaper: '选择10/填空6/解答4', verdict: '一致' }],
              reason: '题型结构与抽样题目一致',
            }
          : {
              match: false,
              evidence: [{ item: '逐题抽样第3题', answerKey: 'B', examPaper: '题目内容与答案键不同', verdict: '不符' }],
              reason: '第3题答案键与试卷内容不符',
            }
        content = JSON.stringify(gate)
        console.log('[mock-llm] gate #' + gateCalls + ' → ' + (gateMatch ? 'match' : 'mismatch'))
      } else {
        gradeCalls++
        const result = {
          name: '李柯', nameConfidence: nameConfidence,
          questions: [
            { q: 1, correct: true, score: 5, studentAnswer: 'A', standardAnswer: 'A', comment: '' },
            { q: 2, correct: false, score: 0, studentAnswer: 'B', standardAnswer: 'C', comment: '概念混淆' },
          ],
          score: 5, totalScore: 10, summary: '第2题概念混淆，其余完成好',
        }
        const json = JSON.stringify(result)
        content = (gradeCalls % 2 === 1) ? json : '好的，结果如下：\n```json\n' + json + '\n```\n以上。'
        console.log('[mock-llm] grading #' + gradeCalls)
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
      const parts = content.match(/[\s\S]{1,40}/g) || [content]
      const send = function () {
        for (const p of parts) {
          res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: p } }] }) + '\n\n')
        }
        res.write('data: [DONE]\n\n')
        res.end()
      }
      if (isGate || gradingDelayMs <= 0) send()
      else setTimeout(send, gradingDelayMs)
    })
    return
  }
  res.writeHead(404)
  res.end()
})
const PORT = Number(process.env.MOCK_PORT || 8812)
server.listen(PORT, '127.0.0.1', () => console.log('[mock-llm] listening on 127.0.0.1:' + PORT))
