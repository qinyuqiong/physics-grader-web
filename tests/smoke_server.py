#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
tests/smoke_server.py — 自部署服务端到端冒烟（stdlib urllib，零依赖）

流程：起服务（临时数据目录）→ 静态页 → 会话（错口令/对口令/登出）→ 建任务 →
      上传 2 张图 → 取图字节一致 → 学生增查改 → 名册读写 → 任务列表/进度更新 →
      LLM 模型列表（无 Key 为空）→ 未登录 401。
运行：python tests/smoke_server.py   （预期：全部通过，退出码 0）
"""
import json
import os
import re
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
SERVER = os.path.join(APP, 'server', 'app.py')
PORT = 8799
BASE = 'http://127.0.0.1:%d' % PORT
PASSWORD = 'smoke-test'


def make_tiny_png():
    """1x1 红色 PNG（纯 stdlib 构造，字节确定）"""
    def chunk(tag, data):
        c = tag + data
        return struct.pack('>I', len(data)) + c + struct.pack('>I', zlib.crc32(c) & 0xffffffff)
    sig = b'\x89PNG\r\n\x1a\n'
    ihdr = struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0)
    idat = zlib.compress(b'\x00\xff\x00\x00')
    return sig + chunk(b'IHDR', ihdr) + chunk(b'IDAT', idat) + chunk(b'IEND', b'')


TINY_PNG = make_tiny_png()

passed = 0
failed = 0


def check(name, cond, detail=''):
    global passed, failed
    if cond:
        passed += 1
        print('  ok  ' + name)
    else:
        failed += 1
        print('  FAIL ' + name + (' :: ' + str(detail) if detail else ''))


def req(method, path, body=None, headers=None, raw_body=None):
    r = urllib.request.Request(BASE + urllib.parse.quote(path, safe='/'), method=method)
    for k, v in (headers or {}).items():
        r.add_header(k, v)
    data = None
    if raw_body is not None:
        data = raw_body
    elif body is not None:
        data = json.dumps(body).encode('utf-8')
        r.add_header('Content-Type', 'application/json')
    try:
        resp = urllib.request.urlopen(r, data=data, timeout=30)
        return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()


def multipart_upload(path_field, filename, content):
    boundary = '----smokeBoundary7f3a9'
    parts = []
    parts.append(('--' + boundary + '\r\nContent-Disposition: form-data; name="path"\r\n\r\n' +
                  path_field + '\r\n').encode('utf-8'))
    parts.append(('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' +
                  filename + '"\r\nContent-Type: image/jpeg\r\n\r\n').encode('utf-8') + content +
                 b'\r\n')
    parts.append(('--' + boundary + '--\r\n').encode('utf-8'))
    return b''.join(parts), 'multipart/form-data; boundary=' + boundary


def main():
    global passed, failed
    tmp = tempfile.mkdtemp(prefix='grader-smoke-')
    env = dict(os.environ)
    env['GRADER_PASSWORD'] = PASSWORD
    env['GRADER_DATA_DIR'] = tmp
    env['PORT'] = str(PORT)
    env['HOST'] = '127.0.0.1'
    proc = subprocess.Popen([sys.executable, SERVER], env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)

    try:
        # 等服务就绪
        ready = False
        for _ in range(50):
            try:
                s, _, _ = req('GET', '/')
                if s == 200:
                    ready = True
                    break
            except Exception:
                time.sleep(0.2)
        check('服务启动并返回 200', ready)

        print('\n== 冒烟：静态页与会话 ==')
        s, h, b = req('GET', '/')
        check('GET / 为 HTML', s == 200 and b'<!DOCTYPE html>' in b, s)
        s, _, b = req('GET', '/api/session')
        check('未登录 signedIn=false', s == 200 and json.loads(b)['signedIn'] is False)
        s, _, _ = req('POST', '/api/session', body={'password': 'wrong'})
        check('错误口令 401', s == 401, s)
        s, h, b = req('POST', '/api/session', body={'password': PASSWORD})
        cookie = h.get('Set-Cookie', '')
        token = cookie.split('grader_session=')[1].split(';')[0] if 'grader_session=' in cookie else ''
        check('正确口令登录并种 cookie', s == 200 and bool(token), (s, cookie[:40]))
        AUTH = {'Cookie': 'grader_session=' + token}

        print('\n== 冒烟：任务与上传 ==')
        s, _, b = req('POST', '/api/db/tasks', body={
            'task_id': '9年级2班_第2次作业_20261018_200000', 'class_name': '9年级2班_第2次作业',
            'class_key': '9年级2班', 'hw_count': 2, 'status': 'uploaded',
        }, headers=AUTH)
        check('创建任务 201', s == 201, (s, b[:120]))
        s, _, _ = req('POST', '/api/db/tasks', body={
            'task_id': '9年级2班_第2次作业_20261018_200000', 'class_name': '9年级2班_第2次作业',
            'class_key': '9年级2班', 'hw_count': 2, 'status': 'uploaded',
        }, headers=AUTH)
        check('同 task_id 重复创建 409', s == 409, s)

        body, ctype = multipart_upload('tasks/t1/std/01.png', 'std.png', TINY_PNG)
        s, _, b = req('POST', '/api/files', headers=dict(AUTH, **{'Content-Type': ctype}), raw_body=body)
        check('上传答案图 201', s == 201, (s, b[:120]))
        p1 = json.loads(b)['path']
        body, ctype = multipart_upload('tasks/t1/students/1/hw_x.png', 'hw.png', TINY_PNG)
        s, _, b = req('POST', '/api/files', headers=dict(AUTH, **{'Content-Type': ctype}), raw_body=body)
        p2 = json.loads(b)['path']
        s, _, b = req('POST', '/api/files', headers=dict(AUTH, **{'Content-Type': ctype}),
                      raw_body=multipart_upload('../evil.png', 'x.png', TINY_PNG)[0])
        check('路径穿越被拒 400', s == 400, s)

        s, h, b = req('GET', '/api/files/' + p1, headers=AUTH)
        check('取图字节一致', s == 200 and b == TINY_PNG, s)

        # 中文路径回归：班级名/任务 ID 含中文（9年级2班_第1次作业_…）曾因路径白名单不含中文被 400
        body, ctype = multipart_upload('tasks/9年级2班_第1次作业_20261018_200000/std/01.png', 'std.png', TINY_PNG)
        s, _, b = req('POST', '/api/files', headers=dict(AUTH, **{'Content-Type': ctype}), raw_body=body)
        check('中文路径上传 201', s == 201, (s, b[:120]))
        if s == 201:
            p3 = json.loads(b)['path']
            s, _, b = req('GET', '/api/files/' + p3, headers=AUTH)
            check('中文路径取图字节一致', s == 200 and b == TINY_PNG, s)

        s, _, b = req('POST', '/api/db/tasks/9年级2班_第2次作业_20261018_200000/students',
                      body={'students': [
                          {'idx': 1, 'name': '李柯', 'name_source': 'image', 'name_image_path': p1,
                           'homework_image_paths': [p2]},
                          {'idx': 2, 'name': None, 'name_source': 'text', 'homework_image_paths': []},
                      ]}, headers=AUTH)
        check('批量加学生 201', s == 201, (s, b[:120]))
        s, _, b = req('GET', '/api/db/tasks/9年级2班_第2次作业_20261018_200000/students', headers=AUTH)
        students = json.loads(b)
        check('学生列表 2 人', s == 200 and len(students) == 2, s)

        s, _, b = req('PATCH', '/api/db/tasks/9年级2班_第2次作业_20261018_200000/students/1',
                      body={'grading_status': 'graded', 'score': 56, 'total_score': 70}, headers=AUTH)
        check('更新学生判分状态', s == 200 and json.loads(b)['grading_status'] == 'graded', b[:120])

        s, _, b = req('PUT', '/api/db/rosters/9年级2班', body={'names': ['李柯', '曹弘瑞']}, headers=AUTH)
        check('写入名册', s == 200 and json.loads(b)['names'] == ['李柯', '曹弘瑞'], b[:120])
        s, _, b = req('GET', '/api/db/rosters/9年级2班', headers=AUTH)
        check('读取名册', json.loads(b)['names'] == ['李柯', '曹弘瑞'])

        s, _, b = req('PATCH', '/api/db/tasks/9年级2班_第2次作业_20261018_200000',
                      body={'status': 'grading', 'progress': {'stage': 'grading', 'total': 29, 'done': 17}}, headers=AUTH)
        check('更新任务进度', s == 200 and json.loads(b)['progress']['done'] == 17, b[:160])

        # standard_answer_images 回归：上传向导提交管线第 2 步（曾因不在 allowed 白名单 400）
        s, _, b = req('PATCH', '/api/db/tasks/9年级2班_第2次作业_20261018_200000',
                      body={'standard_answer_images': [{'index': 1, 'path': p1}, {'index': 2, 'path': p2}]}, headers=AUTH)
        ok = s == 200 and len(json.loads(b)['standard_answer_images']) == 2
        check('更新标准答案图列表', ok, (s, b[:160]))

        s, _, b = req('GET', '/api/db/tasks', headers=AUTH)
        tasks = json.loads(b)
        check('任务列表含该任务', any(t['task_id'].endswith('20261018_200000') for t in tasks), len(tasks))

        s, _, b = req('GET', '/api/llm/models', headers=AUTH)
        check('无 Key 时模型列表为空', s == 200 and json.loads(b)['models'] == [], b[:80])

        print('\n== 冒烟：脚本图可伺服性 ==')
        # 回归：index.html 引用的脚本必须在服务端可伺服（曾漏 adapters 双文件、ui/ 目录未放行）
        with open(os.path.join(APP, 'index.html'), encoding='utf-8') as f:
            html = f.read()
        for s in re.findall(r'<script src="([^"]+)"></script>', html):
            if '://' in s:
                continue
            st, _, _ = req('GET', '/' + s, headers=AUTH)
            if s == 'config/publicConfig.js':
                # 云模式真值文件：存在则 200（已配置云模式），缺失则 404（selfhost 设计内）
                check('脚本 %s 存在 200 / 缺失 404（设计内）' % s, st in (200, 404), st)
            else:
                check('脚本可伺服 %s' % s, st == 200, st)

        print('\n== 冒烟：样式表可伺服 ==')
        # 样式外链化（P3-1）后，<link rel=stylesheet> 必须与脚本同等对待
        for href in re.findall(r'<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"', html):
            if '://' in href:
                continue
            st, _, _ = req('GET', '/' + href, headers=AUTH)
            check('样式表可伺服 %s' % href, st == 200, st)

        print('\n== 冒烟：静态资源边界 ==')
        # 改为「扩展名放行 + 敏感目录拒绝」后，必须确认数据与源码不会外泄
        for p in ('data/app.db', 'server/app.py', 'tests/smoke_server.py', 'README.md',
                  'views/absent.js', 'views/nope.js'):
            st, _, _ = req('GET', '/' + p, headers=AUTH)
            if p.startswith('views/'):
                check('前端新目录可伺服 %s' % p, st == 200 if 'nope' not in p else 404, st)
            else:
                check('敏感路径被拒 %s → 404' % p, st == 404, st)

        print('\n== 冒烟：设置（API Key 与判分参数）==')
        # 未登录不得读写设置
        s, _, _ = req('GET', '/api/settings')
        check('未登录读设置 401', s == 401, s)
        s, _, _ = req('PUT', '/api/settings', body={'llm': {'apiKey': 'sk-leak-123456789'}})
        check('未登录写设置 401', s == 401, s)

        s, _, b = req('GET', '/api/settings', headers=AUTH)
        j = json.loads(b)
        check('读设置 200 且含结构', s == 200 and 'llm' in j and 'grading' in j, s)
        check('读设置只给掩码不回明文 Key',
              'apiKey' not in json.dumps(j.get('llm', {})) or j['llm'].get('apiKeySet') is not None,
              json.dumps(j.get('llm', {}))[:120])
        check('设置返回数据目录（备份落点）',
              os.path.abspath(j.get('dataDir', '')) == os.path.abspath(tmp), j.get('dataDir'))
        # 本实例用 GRADER_PASSWORD 指定口令 → 已初始化，且任何口令值都不回显
        pwd = j.get('password') or {}
        check('环境变量指定口令时只报状态不回显（initialized=True, source=env, 无 value）',
              pwd.get('initialized') is True and pwd.get('source') == 'env' and 'value' not in pwd,
              json.dumps(pwd, ensure_ascii=False))
        check('口令状态带最小长度约束', pwd.get('minLength') == 8, json.dumps(pwd, ensure_ascii=False))
        # 整个响应体不得出现实际生效的口令
        check('响应体不含生效口令明文', PASSWORD not in b.decode('utf-8'))

        check('设置含来源标记（settings/env）',
              j.get('sources', {}).get('llm', {}).get('base') in ('settings', 'env'),
              json.dumps(j.get('sources', {})))

        # 非法输入必须被拦
        s, _, b = req('PUT', '/api/settings', body={'llm': {'base': 'ftp://x'}}, headers=AUTH)
        check('非法端点被拒 400 且带字段错误', s == 400 and 'errors' in json.loads(b), s)
        s, _, b = req('PUT', '/api/settings', body={'grading': {'concurrency': 99}}, headers=AUTH)
        check('非法并发被拒 400', s == 400, s)

        # 合法保存：端点 / 模型 / Key / 判分参数
        KEY = 'sk-abcdefghijklmnopqrstuvwx'
        s, _, b = req('PUT', '/api/settings', body={
            'llm': {'base': 'https://api.example.com/v1', 'model': 'gpt-test', 'apiKey': KEY},
            'grading': {'concurrency': 5, 'maxRetries': 2, 'baseDelayMs': 500},
        }, headers=AUTH)
        j = json.loads(b)
        check('保存设置 200', s == 200, s)
        check('保存后回显新端点与模型',
              j['llm']['base'] == 'https://api.example.com/v1' and j['llm']['model'] == 'gpt-test',
              json.dumps(j.get('llm', {}))[:120])
        check('掩码口径与前端一致（sk-a…uvwx）', j['llm']['apiKeyMasked'] == 'sk-a…uvwx', j['llm']['apiKeyMasked'])
        check('响应中不含明文 Key', KEY not in b.decode('utf-8'))
        check('判分参数已保存', j['grading']['concurrency'] == 5 and j['grading']['baseDelayMs'] == 500,
              json.dumps(j.get('grading', {})))

        # 落盘：settings.json 存在且权限收紧
        sp = os.path.join(tmp, 'settings.json')
        check('settings.json 已落盘', os.path.isfile(sp), sp)
        if os.path.isfile(sp):
            raw = open(sp, encoding='utf-8').read()
            check('落盘内容含明文 Key（仅在本机）', KEY in raw)
            if os.name != 'nt':
                check('settings.json 权限 0600', oct(os.stat(sp).st_mode & 0o777) == '0o600',
                      oct(os.stat(sp).st_mode & 0o777))

        # 空 Key 表示不改；clearApiKey 才清除
        s, _, b = req('PUT', '/api/settings', body={'llm': {'base': 'https://api2.example.com/v1', 'apiKey': ''}}, headers=AUTH)
        j = json.loads(b)
        check('空 Key 不覆盖原值', j['llm']['apiKeyMasked'] == 'sk-a…uvwx', j['llm']['apiKeyMasked'])
        check('其余字段照常更新', j['llm']['base'] == 'https://api2.example.com/v1', j['llm']['base'])

        s, _, b = req('PUT', '/api/settings', body={'llm': {'clearApiKey': True}}, headers=AUTH)
        j = json.loads(b)
        check('clearApiKey 清除 Key', j['llm']['apiKeyMasked'] == '（未设置）' and j['llm']['apiKeySet'] is False,
              json.dumps(j.get('llm', {}))[:120])
        s, _, b = req('GET', '/api/llm/models', headers=AUTH)
        check('无 Key 时模型列表为空', json.loads(b).get('models') == [], b[:120])

        print('\n== 冒烟：登出与未登录 ==')
        s, _, _ = req('DELETE', '/api/session', headers=AUTH)
        check('登出 204', s == 204, s)
        s, _, _ = req('GET', '/api/db/tasks')
        check('未登录访问 401', s == 401, s)

        print('\n========================================')
        print('通过 %d / %d%s' % (passed, passed + failed, '，全部通过' if not failed else '，失败 %d' % failed))
        return 0 if not failed else 1
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        import shutil
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
