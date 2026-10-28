#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
scripts/make_icon.py — 生成应用图标（PNG + ICO），仅用标准库

为什么手写而不是引 Pillow：
  打包链要保持「零第三方依赖」，图标是构建产物，不该为此拉一个图像库。

图形语义（与视觉规范一致）：
  纸面底 + 墨蓝边框 = 批改单；三条灰线 = 题行；右下朱红对勾 = 批改痕。
  配色直接取自 styles/app.css 的令牌，图标与应用界面同源。

产物：
  assets/icon.png   128×128 RGBA（托盘与窗口图标）
  electron/build/icon.ico  含 256×256 PNG 的 ICO（exe 图标）

用法：python scripts/make_icon.py
"""
import os
import struct
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# 与 styles/app.css 一致的令牌色（RGBA）
PAPER = (238, 240, 236, 255)     # --paper  #eef0ec
INK = (20, 24, 27, 255)          # --ink    #14181b
ACCENT = (23, 69, 110, 255)      # --accent #17456e
SEAL = (169, 42, 31, 255)        # --seal   #a92a1f
LINE = (154, 163, 168, 255)      # 次要灰线
TRANSPARENT = (0, 0, 0, 0)


def blank(size):
    return [[TRANSPARENT for _ in range(size)] for _ in range(size)]


def put(px, x, y, color):
    if 0 <= y < len(px) and 0 <= x < len(px[0]):
        px[y][x] = color


def fill_rect(px, x0, y0, x1, y1, color):
    for y in range(max(0, y0), min(len(px), y1)):
        for x in range(max(0, x0), min(len(px[0]), x1)):
            px[y][x] = color


def stroke_rect(px, x0, y0, x1, y1, color, w):
    fill_rect(px, x0, y0, x1, y0 + w, color)
    fill_rect(px, x0, y1 - w, x1, y1, color)
    fill_rect(px, x0, y0, x0 + w, y1, color)
    fill_rect(px, x1 - w, y0, x1, y1, color)


def round_corners(px, x0, y0, x1, y1, r):
    """把矩形四角的直角削掉，做出近方形圆角（与 3px 圆角观感一致）"""
    for dy in range(r):
        for dx in range(r):
            # 只在圆弧外部的像素上裁切
            if (dx - r) ** 2 + (dy - r) ** 2 > r * r:
                px[y0 + dy][x0 + dx] = TRANSPARENT
                px[y0 + dy][x1 - 1 - dx] = TRANSPARENT
                px[y1 - 1 - dy][x0 + dx] = TRANSPARENT
                px[y1 - 1 - dy][x1 - 1 - dx] = TRANSPARENT


def thick_line(px, x0, y0, x1, y1, color, w):
    """粗线段（Bresenham + 方形笔头），用于画对勾"""
    dx = abs(x1 - x0)
    dy = -abs(y1 - y0)
    sx = 1 if x0 < x1 else -1
    sy = 1 if y0 < y1 else -1
    err = dx + dy
    x, y = x0, y0
    half = w // 2
    while True:
        fill_rect(px, x - half, y - half, x + half + 1, y + half + 1, color)
        if x == x1 and y == y1:
            break
        e2 = 2 * err
        if e2 >= dy:
            err += dy
            x += sx
        if e2 <= dx:
            err += dx
            y += sy


def draw_icon(size):
    px = blank(size)
    s = size / 128.0  # 以 128 为设计基准等比缩放

    def u(v):
        return int(round(v * s))

    # 纸面卡片
    fill_rect(px, u(10), u(8), u(118), u(120), PAPER)
    stroke_rect(px, u(10), u(8), u(118), u(120), ACCENT, max(1, u(3)))
    round_corners(px, u(10), u(8), u(118), u(120), max(2, u(6)))

    # 顶部墨线（标题栏）
    fill_rect(px, u(22), u(26), u(106), u(31), ACCENT)

    # 三条题行
    for i, (x1, y) in enumerate([(92, 48), (104, 62), (84, 76)]):
        fill_rect(px, u(22), u(y), u(x1), u(y) + max(1, u(3)), LINE)

    # 朱红对勾（批改痕）
    thick_line(px, u(52), u(94), u(68), u(108), SEAL, max(2, u(7)))
    thick_line(px, u(68), u(108), u(100), u(74), SEAL, max(2, u(7)))
    return px


def to_png(px):
    size = len(px)
    raw = b''
    for row in px:
        raw += b'\x00' + b''.join(struct.pack('BBBB', *p) for p in row)

    def chunk(tag, data):
        c = tag + data
        return struct.pack('>I', len(data)) + c + struct.pack('>I', zlib.crc32(c) & 0xFFFFFFFF)

    ihdr = struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)  # 8bit RGBA
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr) +
            chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))


def to_ico(png_bytes, size):
    """单尺寸 ICO（Vista+ 支持内嵌 PNG），头 6 字节 + 1 个目录项 16 字节"""
    header = struct.pack('<HHH', 0, 1, 1)
    w = 0 if size >= 256 else size
    entry = struct.pack('<BBBBHHII', w, w, 0, 0, 1, 32, len(png_bytes), 22)
    return header + entry + png_bytes


def main():
    assets = os.path.join(ROOT, 'assets')
    build = os.path.join(ROOT, 'electron', 'build')
    app_assets = os.path.join(ROOT, 'electron', 'assets')
    for d in (assets, build, app_assets):
        os.makedirs(d, exist_ok=True)

    png128 = to_png(draw_icon(128))
    png_path = os.path.join(assets, 'icon.png')
    with open(png_path, 'wb') as f:
        f.write(png128)
    # 托盘图标必须在 asar 内（tray.js 用 __dirname 定位），单独放一份
    with open(os.path.join(app_assets, 'icon.png'), 'wb') as f:
        f.write(png128)

    png256 = to_png(draw_icon(256))
    ico_path = os.path.join(build, 'icon.ico')
    with open(ico_path, 'wb') as f:
        f.write(to_ico(png256, 256))

    print('已生成：')
    print('  %s  (%d 字节, 128x128)' % (png_path, len(png128)))
    print('  %s  (%d 字节, 256x256)' % (ico_path, os.path.getsize(ico_path)))


if __name__ == '__main__':
    main()
