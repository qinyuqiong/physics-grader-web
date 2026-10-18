/**
 * grader/prompt.js — 判分 Prompt 模板（纯函数）
 * 评分规则源自 grading_data/_rot2/_判分说明.md（《第十四章测试卷》口径），
 * 固化为可编辑模板（设计文档 M3：判分口径模板化，消灭「一次性判分说明」）。
 */
(function (root, factory) {
  const api = factory()
  if (typeof module !== 'undefined' && module.exports) module.exports = api
  else root.GraderPrompt = api
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict'

  /** 逐学生判分的系统提示词（messages[0] 必须由应用自带，平台要求） */
  function buildGradingSystemPrompt() {
    return [
      '你是初中物理作业阅卷老师。传入的图片依次为：标准答案页、学生姓名页、学生作业页（可能多张）。',
      '请逐题批改该学生的作业，严格遵守以下评分规则：',
      '1. 选择题/填空题：学生所选与答案键一致=得分，错、未作答=0分；',
      '2. 填空题/实验题以「空」为单位计分，该题全部空都对时 correct 才为 true；',
      '3. 解答题按「解题步骤+最终答案」评判：步骤且答案都对=全对；思路/公式正确但结果或单位错=该小问一半（半对，score 给半分）；完全未作答=0分；',
      '4. 学生答案与答案键逐空比对；物理量等价写法视为正确（如 2.76×10⁶J = 2760000J = 2.76×10^6 J）；数值只差笔误但方法正确，按规则给分并在 comment 说明；',
      '5. 答案表述意思相同即可（意思对即给分）；',
      '6. 字迹确实无法辨认时按错处理，并在 comment 写明「字迹无法辨认，按错处理」；未作答的 studentAnswer 写「未作答」。',
      '严格输出 JSON 对象（不要 markdown 代码块、不要多余文字），格式：',
      '{"name":"识别出的姓名，(待识别)表示无法确认","nameConfidence":"high或low",',
      '"questions":[{"q":1,"correct":true,"score":2,"studentAnswer":"","standardAnswer":"","comment":""}],',
      '"score":0,"totalScore":0,"summary":"一句话概述整体情况与主要失分点"}',
      '注意：score=全部 questions 的 score 之和（可含 0.5 半分），totalScore 为该生应得满分。',
    ].join('\n')
  }

  /** 答案匹配闸门（Step 2.5 产品化）的系统提示词 */
  function buildGateSystemPrompt() {
    return [
      '你是初中物理试卷校验员。传入的图片依次为：标准答案页、学生试卷页（用于抽样比对）。',
      '请校验「标准答案」与「学生试卷」是否为同一份试卷，逐项检查：',
      '1. 题型数量比对：选择题/填空题/解答题的数量与分值结构是否一致；',
      '2. 逐题内容抽样比对：至少抽 3 题（覆盖前/中/后段），把答案键中该题的答案与试卷上该题号的题目原文对照；',
      '3. 物理事实反查：答案键的答案是否与物理事实明显冲突（如概念张冠李戴）。',
      '严格输出 JSON：{"match":true或false,"evidence":[{"item":"对比项","answerKey":"答案键内容","examPaper":"试卷内容","verdict":"一致或不符"}],"reason":"一句话结论"}',
      '任一项不符即 match=false，并在 reason 中说明最关键的不符点。',
    ].join('\n')
  }

  /**
   * 图片消息 content 片段（三候选由 P0 spike 定稿）：
   *   V1 dataURL（首选）：{kind:'dataurl', url:'data:image/jpeg;base64,…'}
   *   V2 裸 base64：{kind:'bare64', url:'…'}
   *   V3 签名 URL：{kind:'url', url:'https://…'}（先传存储再取签名 URL）
   */
  function imageParts(images) {
    return (images || []).map((im) => ({
      type: 'image_url',
      image_url: { url: im.url },
    }))
  }

  return { buildGradingSystemPrompt, buildGateSystemPrompt, imageParts }
})
