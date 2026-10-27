/**
 * tests/e2e/fixtures.js — e2e 测试图片夹具（纯 node 生成，零依赖）
 *
 * 生成 2×2 纯红 PNG：std1/std2（标准答案）、name（姓名图）、hw（作业图）。
 * 体积小、可用性稳定，避免把二进制图片塞进仓库。
 */
'use strict'

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

function crc32(buf) {
  if (typeof zlib.crc32 === 'function') return zlib.crc32(buf)
  let c, crc = 0xffffffff
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = c ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 生成 w×h 纯红 PNG */
function makePng(w, h) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8   // bit depth
  ihdr[9] = 2   // color type: truecolor
  const stride = 1 + w * 3
  const raw = Buffer.alloc(h * stride)
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0 // filter: none
    for (let x = 0; x < w; x++) {
      const o = y * stride + 1 + x * 3
      raw[o] = 255
      raw[o + 1] = 0
      raw[o + 2] = 0
    }
  }
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const FIXTURE_NAMES = ['std1.png', 'std2.png', 'name.png', 'hw.png']

/** 把夹具写入 dir（不存在则创建），返回已写入的文件名数组 */
function writeFixtures(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const png = makePng(2, 2)
  for (const n of FIXTURE_NAMES) fs.writeFileSync(path.join(dir, n), png)
  return FIXTURE_NAMES.slice()
}

module.exports = { makePng, writeFixtures, FIXTURE_NAMES }

if (require.main === module) {
  const dir = process.argv[2] || process.cwd()
  console.log('写入夹具: ' + writeFixtures(dir).join(', ') + ' → ' + dir)
}
