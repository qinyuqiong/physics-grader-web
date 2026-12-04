#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
physics-grader-web/server/app.py — 自部署模式单端口服务（纯标准库，零依赖）

职责（对应 adapters/local.js 的接口契约）：
  1. 静态托管 index.html / config / adapters / grader（同目录向上两级为应用根）
  2. /api/session        口令登录（HttpOnly cookie 会话）
  3. /api/db/*           SQLite 数据接口（tasks/students/rosters/answer_keys，schema 同云四表）
  4. /api/files          多文件上传（multipart 手写解析，Py3.13 无 cgi）+ 取图
  5. /api/llm/*          OpenAI 兼容 LLM 代理（SSE 流式转发，Key 只在服务端环境变量）

运行：
  python server/app.py                                      # 首次打开网页设置口令；默认 127.0.0.1:8731
  GRADER_PASSWORD=x OPENAI_BASE=https://api.openai.com/v1 OPENAI_API_KEY=sk-... python server/app.py
  PORT=3000 python server/app.py                            # sites 沙箱部署时由平台注入 PORT

环境变量：
  GRADER_PASSWORD  可选：运维显式指定登录口令（缺省无口令，首次启动在网页里自行设置）
  OPENAI_BASE      OpenAI 兼容端点（缺省 https://api.openai.com/v1）
  OPENAI_API_KEY   LLM Key（缺省空 → /api/llm/models 返回空列表，判分不可用）
  OPENAI_MODEL     模型 ID（缺省 gpt-4o-mini）
  HOST/PORT        监听地址/端口（缺省 127.0.0.1:8731；settings.lan.enabled 后听 0.0.0.0）
  GRADER_LAN_ALLOW 局域网客户端白名单（逗号分隔 IP；缺省只放行私有网段）
  GRADER_ALLOW_PUBLIC=1  关闭「仅私有网段」限制（公网部署自担风险）
"""
import hashlib
import http.server
import ipaddress
import json
import os
import re
import secrets
import socket
import sqlite3
import threading
import time
import urllib.parse
import uuid
from datetime import datetime
from http.client import HTTPSConnection, HTTPConnection

APP_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # physics-grader-web/
DATA_DIR = os.environ.get('GRADER_DATA_DIR', os.path.join(APP_ROOT, 'data'))
FILES_DIR = os.path.join(DATA_DIR, 'files')
DB_PATH = os.path.join(DATA_DIR, 'app.db')
SETTINGS_PATH = os.path.join(DATA_DIR, 'settings.json')

PORT = int(os.environ.get('PORT', '8731'))
# 无出厂口令：首次启动必须在登录页由使用者自行设置（存 PBKDF2 哈希）。
# 源码里写死的默认口令等于公开——任何拿到安装包的人都能进来。
# GRADER_PASSWORD 仅保留给运维显式指定口令（学校服务器 / 容器部署），优先级低于用户自设值。
GRADER_PASSWORD = os.environ.get('GRADER_PASSWORD', '')
PASSWORD_MIN_LENGTH = 8
OPENAI_BASE = os.environ.get('OPENAI_BASE', 'https://api.openai.com/v1').rstrip('/')
OPENAI_API_KEY = os.environ.get('OPENAI_API_KEY', '')
OPENAI_MODEL = os.environ.get('OPENAI_MODEL', 'gpt-4o-mini')

SESSION_COOKIE = 'grader_session'
# 启动器注入：父进程消失时服务自杀，避免强杀启动器后留下孤儿进程（打包场景必需）
PARENT_PID = int(os.environ.get('GRADER_PARENT_PID', '0') or 0)
_sessions = set()            # 内存会话集合（单进程够用；重启需重新登录）
_sessions_lock = threading.Lock()

CONTENT_TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.svg': 'image/svg+xml', '.md': 'text/plain; charset=utf-8',
}
# 允许 Unicode 单词字符（班级名/任务 ID 含中文，如 9年级2班_第1次作业_xxx）；
# 仍阻断控制符、空格、%?#& 等特殊字符；路径穿越由 safe_rel_path 的 '..' 段检查兜底
SAFE_PATH_RE = re.compile(r'^[\w./-]+$')
IMAGE_EXT_RE = re.compile(r'\.(png|jpe?g)$', re.IGNORECASE)

# 静态资源放行规则：按扩展名放行 + 敏感目录/文件显式拒绝。
# 历史教训：早期用「目录白名单」（config/adapters/grader/ui），每新增一个前端目录
# （ui/、views/…）就 404 一次，冒烟测试「每个脚本可伺服」已连抓 6 次。改为扩展名白名单后，
# 新增前端目录无需登记；同时数据目录、服务端代码、测试与文档一律不对外。
STATIC_EXT = frozenset({'.html', '.htm', '.js', '.css', '.ico', '.png', '.svg', '.webmanifest'})
STATIC_DENY_TOP = frozenset({'data', 'server', 'tests', 'scripts', 'docs',
                             'node_modules', '.git', '.workbuddy'})
STATIC_DENY_NAMES = frozenset({'app.db', 'app.db-wal', 'app.db-shm'})


def static_serve_ok(rel):
    """静态资源是否允许伺服（rel 为相对应用根的 POSIX 路径）"""
    parts = rel.split('/')
    if parts[0] in STATIC_DENY_TOP:
        return False
    if parts[-1].lower() in STATIC_DENY_NAMES:
        return False
    return os.path.splitext(rel)[1].lower() in STATIC_EXT


# ---------------- 设置（settings.json） ----------------
# 优先级：设置文件 > 环境变量 > 内置默认。
# 明文 API Key 只落在这一个文件（0600 权限，data/ 已 gitignore），对外一律只给掩码。
# 掩码规则与 grader/settings.js 的 maskKey 必须一致（冒烟用固定 Key 断言两端口径相同）。

def mask_key(key):
    s = key or ''
    if not s:
        return '（未设置）'
    if len(s) < 12:
        return '••••••'
    return s[:4] + '…' + s[-4:]


def load_settings():
    """读取设置文件；不存在或损坏时返回空（不因配置问题让服务起不来）"""
    try:
        with open(SETTINGS_PATH, encoding='utf-8') as f:
            data = json.load(f)
        return data if isinstance(data, dict) else {}
    except FileNotFoundError:
        return {}
    except Exception:
        return {}


def save_settings(data):
    """原子写设置文件（临时文件 + rename），权限 0600"""
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = SETTINGS_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, SETTINGS_PATH)


def effective_llm():
    """生效的 LLM 配置：设置文件优先，其次环境变量。返回 {base, apiKey, model, source}"""
    s = load_settings()
    sl = s.get('llm') or {}
    base = (sl.get('base') or OPENAI_BASE or '').rstrip('/')
    # 语义：设置文件里「有 apiKey 这个键」即为显式取值（空串＝用户主动清除，不再回落环境变量）；
    #       完全没有该键才回落环境变量。
    if 'apiKey' in sl:
        api_key = sl.get('apiKey') or ''
    else:
        api_key = OPENAI_API_KEY
    model = sl.get('model') or OPENAI_MODEL
    source = {
        'base': 'settings' if sl.get('base') else 'env',
        'model': 'settings' if sl.get('model') else 'env',
        'apiKey': ('settings' if 'apiKey' in sl else ('env' if OPENAI_API_KEY else 'default')),
    }
    return {'base': base, 'apiKey': api_key, 'model': model, 'source': source}


def validate_settings_patch(patch):
    """校验设置补丁，返回错误列表 [{field, msg}]（规则与 grader/settings.js 一致）"""
    errors = []
    p = patch or {}
    llm = p.get('llm') or {}
    gr = p.get('grading') or {}
    base = llm.get('base')
    if base:
        b = str(base).strip()
        if not re.match(r'^https?://\S+$', b):
            errors.append({'field': 'llm.base', 'msg': 'LLM 端点须是 http:// 或 https:// 开头的完整地址'})
        elif len(b) > 200:
            errors.append({'field': 'llm.base', 'msg': 'LLM 端点过长（上限 200 字符）'})
    model = llm.get('model')
    if model:
        m = str(model).strip()
        if re.search(r'\s', m):
            errors.append({'field': 'llm.model', 'msg': '模型 ID 不能含空格'})
        elif len(m) > 100:
            errors.append({'field': 'llm.model', 'msg': '模型 ID 过长（上限 100 字符）'})
    key = llm.get('apiKey')
    if key:
        k = str(key)
        if len(k) < 8:
            errors.append({'field': 'llm.apiKey', 'msg': 'API Key 长度不足（至少 8 位）'})
        elif len(k) > 200:
            errors.append({'field': 'llm.apiKey', 'msg': 'API Key 过长'})
    lan = p.get('lan') or {}
    if lan.get('enabled') is True and not initialized():
        errors.append({'field': 'lan.enabled',
                       'msg': '请先在登录页设置登录口令，再开启局域网访问：'
                              '未设口令时任何人都能进入'})
    for field, lo, hi in (('concurrency', 1, 8), ('maxRetries', 0, 5), ('baseDelayMs', 100, 10000)):
        v = gr.get(field)
        if v is None or v == '':
            continue
        try:
            iv = int(v)
        except (TypeError, ValueError):
            errors.append({'field': 'grading.' + field, 'msg': '须为整数'})
            continue
        if iv < lo or iv > hi:
            errors.append({'field': 'grading.' + field, 'msg': '须为 %d~%d 的整数' % (lo, hi)})
    return errors


def merge_settings(cur, patch):
    """部分合并设置；空 Key 表示不改，clearApiKey=true 才清除。返回 (next, changed)

    必须原样保留 cur 中本函数不处理的段（尤其 auth.passwordHash）：这里构造的是
    「可编辑子树」，不是整个文件。早期版本只重建 llm/grading/lan 三个键，导致改过
    的登录口令在下一次「保存设置 / 切换局域网」时被静默抹掉，服务端回落到出厂
    默认口令 —— 表现为「修改口令没生效」。
    """
    c = cur or {}
    nxt = dict(c)  # 保留 auth 等未知段，以及后续新增的配置段
    nxt['llm'] = dict(c.get('llm') or {})
    nxt['grading'] = dict(c.get('grading') or {'concurrency': 3, 'maxRetries': 3, 'baseDelayMs': 1000})
    nxt['lan'] = dict(c.get('lan') or {'enabled': False})
    changed = []
    pl = (patch or {}).get('llm') or {}
    if pl.get('base'):
        b = str(pl['base']).strip()
        if b != nxt['llm'].get('base'):
            nxt['llm']['base'] = b
            changed.append('llm.base')
    if pl.get('model'):
        m = str(pl['model']).strip()
        if m != nxt['llm'].get('model'):
            nxt['llm']['model'] = m
            changed.append('llm.model')
    if pl.get('clearApiKey') is True:
        if nxt['llm'].get('apiKey'):
            nxt['llm']['apiKey'] = ''
            changed.append('llm.apiKey')
    elif pl.get('apiKey'):
        k = str(pl['apiKey'])
        if k != nxt['llm'].get('apiKey'):
            nxt['llm']['apiKey'] = k
            changed.append('llm.apiKey')
    pg = (patch or {}).get('grading') or {}
    for f in ('concurrency', 'maxRetries', 'baseDelayMs'):
        v = pg.get(f)
        if v is None or v == '':
            continue
        try:
            iv = int(v)
        except (TypeError, ValueError):
            continue
        if iv != nxt['grading'].get(f):
            nxt['grading'][f] = iv
            changed.append('grading.' + f)
    pl = (patch or {}).get('lan') or {}
    if 'enabled' in pl:
        want = bool(pl.get('enabled'))
        if want != bool(nxt['lan'].get('enabled')):
            nxt['lan']['enabled'] = want
            changed.append('lan.enabled')
    return nxt, changed


def settings_public_view():
    """对外视图：只给掩码，永不回明文 Key"""
    s = load_settings()
    eff = effective_llm()
    gr = s.get('grading') or {}
    return {
        'llm': {
            'base': eff['base'],
            'model': eff['model'],
            'apiKeySet': bool(eff['apiKey']),
            'apiKeyMasked': mask_key(eff['apiKey']),
        },
        'grading': {
            'concurrency': int(gr.get('concurrency', 3)),
            'maxRetries': int(gr.get('maxRetries', 3)),
            'baseDelayMs': int(gr.get('baseDelayMs', 1000)),
        },
        'sources': {'llm': eff['source']},  # 与 grader/settings.js 的 describeSources 同构
        'editable': True,
        # 数据在包外：告诉老师"东西存在哪"，备份/迁移才有落点（P5-1 M5）
        'dataDir': DATA_DIR,
        'logFile': os.path.join(DATA_DIR, 'logs', 'app.log'),
        # 局域网状态随设置一起返回：设置页要同时显示开关与"当前是否需重启"
        'lan': lan_view(),
        # 口令状态：默认态回显出厂值（源码公开），自定义态只报状态
        'password': password_view(),
    }


# ---------------- 口令（可改，PBKDF2 存储） ----------------
# 出厂默认口令写在源码里等于公开；一旦允许局域网访问，它就挡不住任何人。
# 因此改口令后存 PBKDF2 哈希（不存明文），并据此判断"是否仍用默认口令"。

PASSWORD_ITERATIONS = 120000


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(8)
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt.encode('utf-8'),
                             PASSWORD_ITERATIONS)
    return 'pbkdf2$%s$%s' % (salt, dk.hex())


def stored_password_hash():
    return str((load_settings().get('auth') or {}).get('passwordHash') or '')


def verify_password(password):
    """校验口令，返回 True/False。

    优先级：设置文件里的 PBKDF2 哈希（用户自设）> 环境变量 GRADER_PASSWORD（运维指定）。
    两者都不存在 → 一律拒绝（此时应走 /api/setup 首次设置）。
    """
    stored = stored_password_hash()
    if stored:
        try:
            algo, salt, want = stored.split('$')
        except ValueError:
            return False
        if algo != 'pbkdf2':
            return False
        got = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'),
                                  salt.encode('utf-8'), PASSWORD_ITERATIONS)
        return secrets.compare_digest(got.hex(), want)
    if GRADER_PASSWORD:
        return secrets.compare_digest(str(password), str(GRADER_PASSWORD))
    return False


def initialized():
    """是否已具备登录口令（用户自设哈希，或运维显式给定的环境变量）。

    未初始化时：登录接口返回 409 setupRequired，前端显示「首次设置口令」，
    局域网开关也不可开启（canEnable 依赖本函数）。
    """
    return bool(stored_password_hash()) or bool(GRADER_PASSWORD)


def password_view():
    """口令对外状态（不含任何口令值，也无出厂值可回显）。"""
    return {
        'initialized': initialized(),
        'source': 'settings' if stored_password_hash() else ('env' if GRADER_PASSWORD else 'none'),
        'minLength': PASSWORD_MIN_LENGTH,
    }


# ---------------- 监听地址与局域网 ----------------
# 默认只听本机。开局域网访问后听 0.0.0.0，改动需重启进程才生效。
CURRENT_HOST = '127.0.0.1'

# 局域网访问的客户端约束（防误把服务暴露到公网）：
#   GRADER_LAN_ALLOW=192.168.1.23,10.0.0.5 → 只允许这些地址（白名单优先）
#   GRADER_ALLOW_PUBLIC=1                 → 关闭私网限制（公网部署时自担风险）
LAN_ALLOW = {ip.strip() for ip in os.environ.get('GRADER_LAN_ALLOW', '').split(',') if ip.strip()}
ALLOW_PUBLIC = os.environ.get('GRADER_ALLOW_PUBLIC', '').lower() in ('1', 'true', 'yes')


def client_allowed(ip, listening_all, allow=None, allow_public=False):
    """监听 0.0.0.0 时只接受私有网段（或显式白名单）客户端。

    为什么需要：开局域网后服务对整张网卡可达，若学校网络做了端口映射/公网 IP，
    等于把「学生成绩 + 无速率限制的登录口令」暴露到互联网。默认只放行 RFC1918/回环，
    公网场景由运维显式提供白名单或 GRADER_ALLOW_PUBLIC=1。
    """
    if not listening_all or allow_public:
        return True
    allow = allow or set()
    if ip in allow:
        return True
    try:
        return ipaddress.ip_address(ip).is_private
    except ValueError:
        return False


def resolve_host():
    """监听地址决策：环境变量显式指定 > 设置里的 lan.enabled > 默认仅本机"""
    explicit = os.environ.get('HOST')
    if explicit:
        return explicit
    if (load_settings().get('lan') or {}).get('enabled'):
        return '0.0.0.0'
    return '127.0.0.1'


def lan_ipv4():
    """主网卡的 IPv4（UDP connect 只查路由表，不发包）。
    过滤回环与 APIPA（169.254.x.x，未拿到 DHCP 时会出现，扫码打不开）。"""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.settimeout(0.2)
        sock.connect(('8.8.8.8', 80))
        ip = sock.getsockname()[0]
    except OSError:
        ip = ''
    finally:
        sock.close()
    if ip and not ip.startswith(('127.', '169.254.')):
        return ip
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            cand = info[4][0]
            if not cand.startswith(('127.', '169.254.')):
                return cand
    except OSError:
        pass
    return ''


def lan_view():
    """局域网访问状态：地址、开关、能否开启、是否需重启"""
    st = load_settings()
    enabled = bool((st.get('lan') or {}).get('enabled'))
    ip = lan_ipv4()
    listening_all = (CURRENT_HOST == '0.0.0.0')
    need_restart = (enabled != listening_all)
    return {
        'enabled': enabled,
        'ip': ip,
        'port': PORT,
        'url': ('http://%s:%d/' % (ip, PORT)) if (enabled and ip) else '',
        'listening': CURRENT_HOST,
        'needRestart': need_restart,
        'canEnable': initialized(),
        'reason': '' if initialized() else '尚未设置登录口令：请先在登录页设置自己的口令，再开启局域网访问',
    }


# ---------------- 父进程监护（打包启动器场景） ----------------
def parent_alive(pid):
    """跨平台判断进程是否存活：不要用 os.kill(pid, 0)（Windows 上会真的杀进程）"""
    if pid <= 0:
        return True
    if os.name == 'nt':
        import ctypes
        SYNCHRONIZE = 0x00100000
        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(SYNCHRONIZE, False, pid)
        if not handle:
            return False
        try:
            WAIT_OBJECT_0 = 0
            return kernel32.WaitForSingleObject(handle, 0) != WAIT_OBJECT_0
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def clear_runtime_if_mine(path, pid):
    """仅当 runtime.json 记录的是自己时才删除——避免误删新实例写的运行态"""
    try:
        with open(path, encoding='utf-8') as f:
            info = json.load(f)
        if int(info.get('pid', -1)) != int(pid):
            return
    except (FileNotFoundError, ValueError, OSError):
        return
    try:
        os.remove(path)
    except OSError:
        pass


def start_parent_watchdog(httpd, pid, interval=1.5):
    """后台线程盯着父进程；父进程没了就关服务（不留孤儿端口，也不留陈旧运行态）"""
    runtime_path = os.path.join(DATA_DIR, 'runtime.json')

    def loop():
        while True:
            time.sleep(interval)
            if not parent_alive(pid):
                print('[提示] 启动器已退出，服务自动关闭')
                clear_runtime_if_mine(runtime_path, os.getpid())
                httpd.shutdown()
                return
    threading.Thread(target=loop, daemon=True, name='parent-watchdog').start()


# ---------------- 存储 ----------------
def init_storage():
    os.makedirs(FILES_DIR, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.executescript("""
CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY, owner_id TEXT DEFAULT 'local',
  class_name TEXT, class_key TEXT, hw_count INTEGER,
  created_at TEXT, status TEXT DEFAULT 'uploaded',
  standard_answer_images TEXT DEFAULT '[]', student_count INTEGER DEFAULT 0,
  results TEXT, class_summary TEXT, graded_at TEXT,
  answer_key_id TEXT, duplicate_of TEXT, progress TEXT, grading_concurrency INTEGER DEFAULT 3
);
CREATE TABLE IF NOT EXISTS students (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id TEXT DEFAULT 'local',
  task_id TEXT, idx INTEGER, name TEXT, name_source TEXT, name_confidence TEXT,
  name_image_path TEXT, homework_image_paths TEXT DEFAULT '[]',
  grading_status TEXT DEFAULT 'pending', grading_result TEXT,
  score REAL, total_score REAL, summary TEXT, duplicate_of INTEGER,
  grading_started_at TEXT, retry_count INTEGER DEFAULT 0, error_summary TEXT, graded_at TEXT,
  created_at TEXT, UNIQUE(task_id, idx)
);
CREATE TABLE IF NOT EXISTS rosters (
  class_key TEXT, owner_id TEXT DEFAULT 'local', names TEXT DEFAULT '[]', updated_at TEXT,
  PRIMARY KEY (class_key, owner_id)
);
CREATE TABLE IF NOT EXISTS answer_keys (
  key_id TEXT PRIMARY KEY, owner_id TEXT DEFAULT 'local',
  title TEXT, total_score REAL, structure TEXT DEFAULT '[]', answers TEXT DEFAULT '[]',
  grading_rules TEXT, fingerprint TEXT, created_at TEXT
);
""")
    conn.commit()
    conn.close()


def db():
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    return conn


def jdump(obj):
    return json.dumps(obj, ensure_ascii=False)


def row_to_dict(row):
    d = dict(row)
    for k in ('standard_answer_images', 'homework_image_paths', 'results', 'class_summary', 'progress', 'names', 'structure', 'answers', 'grading_result'):
        if k in d and isinstance(d[k], str):
            try:
                d[k] = json.loads(d[k])
            except Exception:
                pass
    return d


def safe_rel_path(p):
    """文件相对路径清洗：拒绝对话穿越与绝对路径"""
    p = (p or '').strip().replace('\\', '/')
    if not p or p.startswith('/') or '..' in p.split('/'):
        return None
    if not SAFE_PATH_RE.match(p) or not IMAGE_EXT_RE.search(p):
        return None
    return p


def parse_multipart(body, boundary):
    """最小 multipart/form-data 解析（Py3.13 已无 cgi 模块）"""
    parts = []
    delim = b'--' + boundary
    for seg in body.split(delim):
        if not seg or seg in (b'--\r\n', b'--') or seg.startswith(b'--'):
            continue
        seg = seg.lstrip(b'\r\n')
        head, sep, content = seg.partition(b'\r\n\r\n')
        if not sep:
            continue
        if content.endswith(b'\r\n'):
            content = content[:-2]
        name = filename = None
        for line in head.decode('utf-8', 'replace').split('\r\n'):
            if 'Content-Disposition' in line and 'name=' in line:
                m = re.search(r'name="([^"]*)"', line)
                if m:
                    name = m.group(1)
                m2 = re.search(r'filename="([^"]*)"', line)
                if m2:
                    filename = m2.group(1)
        parts.append((name, filename, content))
    return parts


# ---------------- HTTP 服务 ----------------
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    server_version = 'physics-grader-web/0.1.0'

    def log_message(self, fmt, *args):
        pass  # 保持安静；排障时改为 sys.stdout.write

    # ---- 基础响应 ----
    def _send_json(self, obj, code=200, extra_headers=None):
        body = jdump(obj).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path):
        try:
            with open(path, 'rb') as f:
                data = f.read()
        except OSError:
            self._send_json({'error': 'Not Found'}, 404)
            return
        ext = os.path.splitext(path)[1].lower()
        self.send_response(200)
        self.send_header('Content-Type', CONTENT_TYPES.get(ext, 'application/octet-stream'))
        self.send_header('Content-Length', str(len(data)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(data)

    def _send_chunk(self, data):
        self.wfile.write(b'%X\r\n' % len(data) + data + b'\r\n')
        self.wfile.flush()

    def _session_ok(self):
        cookie = self.headers.get('Cookie') or ''
        m = re.search(SESSION_COOKIE + r'=([A-Za-z0-9\-]+)', cookie)
        if not m:
            return False
        with _sessions_lock:
            return m.group(1) in _sessions

    def _require_session(self):
        if not self._session_ok():
            self._send_json({'error': '未登录或会话已过期'}, 401)
            return False
        return True

    def _lan_scope_ok(self):
        """开局域网监听时把非私有网段客户端挡在门外（403），本机监听不限制。"""
        ip = (self.client_address or ('', 0))[0]
        if client_allowed(ip, CURRENT_HOST == '0.0.0.0', LAN_ALLOW, ALLOW_PUBLIC):
            return True
        self._send_json({
            'error': '仅允许局域网（私有网段）访问；如需公网访问，请设置 GRADER_LAN_ALLOW 白名单',
        }, 403)
        return False

    def _read_body(self):
        length = int(self.headers.get('Content-Length', 0) or 0)
        return self.rfile.read(length) if length else b''

    def _json_body(self):
        try:
            return json.loads(self._read_body().decode('utf-8'))
        except Exception:
            return None

    # ---- 路由 ----
    def do_GET(self):
        if not self._lan_scope_ok():
            return
        path = urllib.parse.urlparse(self.path).path
        if path in ('/', '/index.html'):
            self._send_file(os.path.join(APP_ROOT, 'index.html'))
        elif path.startswith('/api/'):
            self._route_api_get(path)
        else:
            self._serve_static(path)

    def do_POST(self):
        if not self._lan_scope_ok():
            return
        path = urllib.parse.urlparse(self.path).path
        if path == '/api/session':
            self._login()
        elif path == '/api/setup':
            self._setup_password()
        elif path == '/api/auth/password':
            if not self._require_session():
                return
            self._change_password()
        elif path == '/api/files':
            if not self._require_session():
                return
            self._upload_file()
        elif path == '/api/llm/chat':
            if not self._require_session():
                return
            self._llm_chat()
        elif path == '/api/db/tasks':
            if not self._require_session():
                return
            self._create_task()
        elif re.match(r'^/api/db/tasks/[^/]+/students$', path):
            if not self._require_session():
                return
            self._add_students(path)
        else:
            self._send_json({'error': 'Not Found'}, 404)

    def do_PATCH(self):
        path = urllib.parse.urlparse(self.path).path
        if not self._require_session():
            return
        m = re.match(r'^/api/db/tasks/([^/]+)$', path)
        if m:
            return self._update_task(urllib.parse.unquote(m.group(1)))
        m = re.match(r'^/api/db/tasks/([^/]+)/students/(\d+)$', path)
        if m:
            return self._update_student(urllib.parse.unquote(m.group(1)), int(m.group(2)))
        self._send_json({'error': 'Not Found'}, 404)

    def do_PUT(self):
        path = urllib.parse.urlparse(self.path).path
        if not self._require_session():
            return
        if path == '/api/settings':
            return self._save_settings()
        m = re.match(r'^/api/db/rosters/(.+)$', path)
        if m:
            return self._save_roster(urllib.parse.unquote(m.group(1)))
        self._send_json({'error': 'Not Found'}, 404)

    def do_DELETE(self):
        if not self._lan_scope_ok():
            return
        path = urllib.parse.urlparse(self.path).path
        if path == '/api/session':
            cookie = self.headers.get('Cookie') or ''
            m = re.search(SESSION_COOKIE + r'=([A-Za-z0-9\-]+)', cookie)
            if m:
                with _sessions_lock:
                    _sessions.discard(m.group(1))
            self.send_response(204)
            self.send_header('Set-Cookie', SESSION_COOKIE + '=; HttpOnly; Path=/; Max-Age=0')
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        self._send_json({'error': 'Not Found'}, 404)

    def _route_api_get(self, path):
        if path == '/api/session':
            return self._send_json({'signedIn': self._session_ok()})
        if path == '/api/setup/state':
            return self._setup_state()
        if not self._require_session():
            return
        if path == '/api/db/tasks':
            return self._list_tasks()
        if path == '/api/llm/models':
            eff = effective_llm()
            models = []
            if eff['apiKey']:
                models.append({'id': eff['model'], 'name': '本地模型（OpenAI 兼容）', 'supportsImages': True})
            return self._send_json({'models': models})
        if path == '/api/settings':
            return self._send_json(settings_public_view())
        if path == '/api/lan':
            if not self._require_session():
                return
            return self._send_json(lan_view())
        m = re.match(r'^/api/db/tasks/([^/]+)$', path)
        if m:
            return self._get_task(urllib.parse.unquote(m.group(1)))
        m = re.match(r'^/api/db/tasks/([^/]+)/students$', path)
        if m:
            return self._list_students(urllib.parse.unquote(m.group(1)))
        m = re.match(r'^/api/db/rosters/(.+)$', path)
        if m:
            return self._get_roster(urllib.parse.unquote(m.group(1)))
        m = re.match(r'^/api/files/(.+)$', path)
        if m:
            rel = urllib.parse.unquote(m.group(1))
            if not safe_rel_path(rel):
                return self._send_json({'error': '非法路径'}, 400)
            fp = os.path.join(FILES_DIR, rel)
            if not os.path.isfile(fp):
                return self._send_json({'error': '文件不存在'}, 404)
            return self._send_file(fp)
        self._send_json({'error': 'Not Found'}, 404)

    def _serve_static(self, path):
        rel = path.lstrip('/')
        if not rel or not SAFE_PATH_RE.match(rel):
            return self._send_json({'error': 'Not Found'}, 404)
        fp = os.path.normpath(os.path.join(APP_ROOT, rel))
        if not fp.startswith(APP_ROOT) or not os.path.isfile(fp):
            return self._send_json({'error': 'Not Found'}, 404)
        # 只放行前端可加载的静态扩展名；数据目录/服务端代码/测试/文档一律拒绝
        if not static_serve_ok(rel):
            return self._send_json({'error': 'Not Found'}, 404)
        self._send_file(fp)

    # ---- 会话 ----
    def _login(self):
        if not initialized():
            # 未设置口令时不允许任何口令登录（没有出厂值可试）
            return self._send_json({'error': '尚未设置登录口令，请先设置', 'setupRequired': True}, 409)
        body = self._json_body() or {}
        if not verify_password(body.get('password')):
            return self._send_json({'error': '口令错误'}, 401)
        token = uuid.uuid4().hex
        with _sessions_lock:
            _sessions.add(token)
        self._send_json(
            {'signedIn': True},
            200,
            {'Set-Cookie': SESSION_COOKIE + '=' + token + '; HttpOnly; Path=/; SameSite=Strict'},
        )

    # ---- 首次设置口令 ----
    def _setup_state(self):
        self._send_json({'initialized': initialized(), 'minLength': PASSWORD_MIN_LENGTH})

    def _setup_password(self):
        """首次设置登录口令：仅在未初始化时可用，且仅本机可调用。

        限制本机的原因：监听 0.0.0.0 的极端部署下，若同网段他人先到达，
        就能抢先设置口令把真正的使用者锁在门外。
        """
        if initialized():
            return self._send_json({'error': '口令已设置，请直接登录'}, 403)
        ip = (self.client_address or ('', 0))[0]
        try:
            is_local = ipaddress.ip_address(ip).is_loopback
        except ValueError:
            is_local = False
        if not is_local:
            return self._send_json({'error': '首次设置口令只允许在本机进行'}, 403)
        body = self._json_body() or {}
        pw = str(body.get('password') or '')
        if len(pw) < PASSWORD_MIN_LENGTH:
            return self._send_json({'error': '口令至少 %d 位' % PASSWORD_MIN_LENGTH}, 400)
        cur = load_settings()
        nxt = dict(cur)
        auth = dict(cur.get('auth') or {})
        auth['passwordHash'] = hash_password(pw)
        nxt['auth'] = auth
        save_settings(nxt)
        token = uuid.uuid4().hex
        with _sessions_lock:
            _sessions.add(token)
        self._send_json(
            {'ok': True, 'initialized': True},
            200,
            {'Set-Cookie': SESSION_COOKIE + '=' + token + '; HttpOnly; Path=/; SameSite=Strict'},
        )

    # ---- Db: tasks ----
    def _list_tasks(self):
        conn = db()
        rows = conn.execute('SELECT * FROM tasks ORDER BY created_at DESC').fetchall()
        conn.close()
        self._send_json([row_to_dict(r) for r in rows])

    def _create_task(self):
        body = self._json_body()
        if not body or not body.get('task_id') or not body.get('class_name'):
            return self._send_json({'error': '缺少 task_id 或 class_name'}, 400)
        body.setdefault('status', 'uploaded')
        body.setdefault('created_at', datetime.now().isoformat(timespec='seconds'))
        body.setdefault('grading_concurrency', 3)
        conn = db()
        try:
            conn.execute(
                'INSERT INTO tasks (task_id, class_name, class_key, hw_count, created_at, status,'
                ' standard_answer_images, student_count, grading_concurrency)'
                ' VALUES (?,?,?,?,?,?,?,?,?)',
                (
                    body['task_id'], body['class_name'], body.get('class_key'),
                    body.get('hw_count'), body['created_at'], body['status'],
                    jdump(body.get('standard_answer_images') or []),
                    body.get('student_count') or 0, body['grading_concurrency'],
                ),
            )
            conn.commit()
        except sqlite3.IntegrityError:
            conn.close()
            return self._send_json({'error': '任务已存在（同班同次请归并）'}, 409)
        row = conn.execute('SELECT * FROM tasks WHERE task_id=?', (body['task_id'],)).fetchone()
        conn.close()
        self._send_json(row_to_dict(row), 201)

    def _get_task(self, task_id):
        conn = db()
        row = conn.execute('SELECT * FROM tasks WHERE task_id=?', (task_id,)).fetchone()
        conn.close()
        if not row:
            return self._send_json({'error': '任务不存在'}, 404)
        self._send_json(row_to_dict(row))

    def _update_task(self, task_id):
        patch = self._json_body()
        if not patch:
            return self._send_json({'error': '空更新'}, 400)
        allowed = {'status', 'results', 'class_summary', 'graded_at', 'progress', 'student_count',
                   'answer_key_id', 'duplicate_of', 'grading_concurrency', 'standard_answer_images'}
        sets, vals = [], []
        for k, v in patch.items():
            if k not in allowed:
                continue
            sets.append(k + '=?')
            vals.append(jdump(v) if isinstance(v, (dict, list)) else v)
        if not sets:
            return self._send_json({'error': '无可更新字段'}, 400)
        vals.append(task_id)
        conn = db()
        cur = conn.execute('UPDATE tasks SET ' + ','.join(sets) + ' WHERE task_id=?', vals)
        conn.commit()
        row = conn.execute('SELECT * FROM tasks WHERE task_id=?', (task_id,)).fetchone()
        conn.close()
        if cur.rowcount == 0 or not row:
            return self._send_json({'error': '任务不存在'}, 404)
        self._send_json(row_to_dict(row))

    # ---- Db: students ----
    def _add_students(self, path):
        m = re.match(r'^/api/db/tasks/([^/]+)/students$', path)
        task_id = urllib.parse.unquote(m.group(1))
        body = self._json_body() or {}
        students = body.get('students') or []
        if not students:
            return self._send_json({'error': 'students 为空'}, 400)
        conn = db()
        out = []
        for s in students:
            cur = conn.execute(
                'INSERT INTO students (task_id, idx, name, name_source, name_confidence,'
                ' name_image_path, homework_image_paths, grading_status, created_at)'
                ' VALUES (?,?,?,?,?,?,?,?,?)',
                (
                    task_id, s.get('idx'), s.get('name'), s.get('name_source'),
                    s.get('name_confidence'), s.get('name_image_path'),
                    jdump(s.get('homework_image_paths') or []),
                    s.get('grading_status') or 'pending',
                    datetime.now().isoformat(timespec='seconds'),
                ),
            )
            out.append({'id': cur.lastrowid, 'idx': s.get('idx'), 'name': s.get('name')})
        conn.execute('UPDATE tasks SET student_count=? WHERE task_id=?',
                     (len(students), task_id))
        conn.commit()
        conn.close()
        self._send_json(out, 201)

    def _list_students(self, task_id):
        conn = db()
        rows = conn.execute('SELECT * FROM students WHERE task_id=? ORDER BY idx', (task_id,)).fetchall()
        conn.close()
        self._send_json([row_to_dict(r) for r in rows])

    def _update_student(self, task_id, idx):
        patch = self._json_body()
        if not patch:
            return self._send_json({'error': '空更新'}, 400)
        allowed = {'name', 'name_confidence', 'grading_status', 'grading_result', 'score',
                   'total_score', 'summary', 'duplicate_of', 'grading_started_at', 'retry_count',
                   'error_summary', 'graded_at'}
        sets, vals = [], []
        for k, v in patch.items():
            if k not in allowed:
                continue
            sets.append(k + '=?')
            vals.append(jdump(v) if isinstance(v, (dict, list)) else v)
        if not sets:
            return self._send_json({'error': '无可更新字段'}, 400)
        vals.extend([task_id, idx])
        conn = db()
        cur = conn.execute('UPDATE students SET ' + ','.join(sets) + ' WHERE task_id=? AND idx=?', vals)
        conn.commit()
        row = conn.execute('SELECT * FROM students WHERE task_id=? AND idx=?', (task_id, idx)).fetchone()
        conn.close()
        if cur.rowcount == 0 or not row:
            return self._send_json({'error': '学生不存在'}, 404)
        self._send_json(row_to_dict(row))

    # ---- Db: rosters ----
    def _get_roster(self, class_key):
        conn = db()
        row = conn.execute('SELECT names FROM rosters WHERE class_key=? AND owner_id=?', (class_key, 'local')).fetchone()
        conn.close()
        names = json.loads(row['names']) if row else []
        self._send_json({'names': names})

    def _save_roster(self, class_key):
        body = self._json_body() or {}
        names = body.get('names') or []
        conn = db()
        conn.execute(
            'INSERT INTO rosters (class_key, owner_id, names, updated_at) VALUES (?,?,?,?)'
            ' ON CONFLICT(class_key, owner_id) DO UPDATE SET names=excluded.names, updated_at=excluded.updated_at',
            (class_key, 'local', jdump(names), datetime.now().isoformat(timespec='seconds')),
        )
        conn.commit()
        conn.close()
        self._send_json({'names': names})

    # ---- 文件上传 ----
    def _upload_file(self):
        ctype = self.headers.get('Content-Type', '')
        m = re.match(r'multipart/form-data;\s*boundary=(.+)', ctype)
        if not m:
            return self._send_json({'error': '需要 multipart/form-data'}, 400)
        body = self._read_body()
        if len(body) > 30 * 1024 * 1024:
            return self._send_json({'error': '文件过大（>30MB）'}, 413)
        rel = None
        content = None
        for name, filename, data in parse_multipart(body, m.group(1).encode()):
            if name == 'path':
                rel = data.decode('utf-8', 'replace')
            elif name == 'file':
                content = data
        rel = safe_rel_path(rel)
        if not rel or content is None:
            return self._send_json({'error': '缺少 path 或 file，或路径不合法'}, 400)
        fp = os.path.join(FILES_DIR, rel)
        os.makedirs(os.path.dirname(fp), exist_ok=True)
        with open(fp, 'wb') as f:
            f.write(content)
        self._send_json({'path': rel, 'bytes': len(content)}, 201)

    def _change_password(self):
        """修改登录口令。旧口令必须是当前生效口令；新口令长度 >= 8。
        成功后写 PBKDF2 哈希，不存明文。"""
        body = self._json_body() or {}
        old = body.get('oldPassword') or ''
        new = body.get('newPassword') or ''
        if not verify_password(old):
            return self._send_json({'error': '当前口令不正确'}, 401)
        if len(str(new)) < PASSWORD_MIN_LENGTH:
            return self._send_json({'error': '新口令至少 %d 位' % PASSWORD_MIN_LENGTH}, 400)
        cur = load_settings()
        nxt = dict(cur)
        auth = dict(cur.get('auth') or {})
        auth['passwordHash'] = hash_password(str(new))
        nxt['auth'] = auth
        save_settings(nxt)
        return self._send_json({'ok': True, 'lan': lan_view()})

    def _save_settings(self):
        """保存设置：校验 → 部分合并 → 原子写 → 返回对外视图（只含掩码）"""
        patch = self._json_body() or {}
        errors = validate_settings_patch(patch)
        if errors:
            return self._send_json({'error': '设置不合法', 'errors': errors}, 400)
        cur = load_settings()
        nxt, changed = merge_settings(cur, patch)
        save_settings(nxt)
        view = settings_public_view()
        view['changed'] = changed
        return self._send_json(view)

    # ---- LLM 代理（SSE 流式转发）----
    def _llm_chat(self):
        eff = effective_llm()
        if not eff['apiKey']:
            return self._send_json({'error': '未配置 API Key（可在「设置」页填写），判分不可用'}, 400)
        body = self._json_body() or {}
        payload = {
            'model': body.get('model') or eff['model'],
            'messages': body.get('messages') or [],
            'stream': True,
            # 推理模型的 reasoning_content 计入 completion 预算，必须给足上限，
            # 否则正文 JSON 可能被推理内容挤空（finish_reason=length、content=""）。
            'max_tokens': int(body.get('max_tokens') or 8000),
        }
        if body.get('response_format'):
            payload['response_format'] = body['response_format']
        parsed = urllib.parse.urlparse(eff['base'])
        conn_cls = HTTPSConnection if parsed.scheme == 'https' else HTTPConnection
        conn = conn_cls(parsed.hostname, parsed.port or (443 if parsed.scheme == 'https' else 80), timeout=180)
        upstream_path = (parsed.path or '') + '/chat/completions'
        try:
            conn.request('POST', upstream_path, body=json.dumps(payload).encode('utf-8'), headers={
                'Content-Type': 'application/json',
                'Authorization': 'Bearer ' + eff['apiKey'],
                'Accept': 'text/event-stream',
            })
            resp = conn.getresponse()
        except Exception as e:
            conn.close()
            return self._send_json({'error': 'LLM 上游连接失败: %s' % e}, 502)
        if resp.status != 200:
            detail = resp.read(512).decode('utf-8', 'replace')
            conn.close()
            return self._send_json({'error': 'LLM 上游返回 %s: %s' % (resp.status, detail)}, 502)

        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()
        try:
            while True:
                line = resp.readline()
                if not line:
                    break
                if line.strip():
                    self._send_chunk(line if line.endswith(b'\n') else line + b'\n')
        except (BrokenPipeError, ConnectionResetError):
            pass  # 客户端断开
        finally:
            try:
                self._send_chunk(b'')  # 终止块 0\r\n\r\n
            except Exception:
                pass
            conn.close()


def main():
    init_storage()
    if not initialized():
        print('[提示] 尚未设置登录口令：首次打开网页时按提示设置（仅限本机操作）')
    elif GRADER_PASSWORD and not stored_password_hash():
        print('[提示] 登录口令来自环境变量 GRADER_PASSWORD')
    eff = effective_llm()
    if not eff['apiKey']:
        print('[提示] 未配置 API Key：上传/任务可用，AI 判分不可用（可在网页「设置」页填写）')
    print('[提示] LLM 端点: %s  模型: %s  （设置文件: %s）' % (
        eff['base'], eff['model'], SETTINGS_PATH if os.path.exists(SETTINGS_PATH) else '未创建'))
    global CURRENT_HOST
    CURRENT_HOST = resolve_host()
    httpd = http.server.ThreadingHTTPServer((CURRENT_HOST, PORT), Handler)
    if PARENT_PID:
        start_parent_watchdog(httpd, PARENT_PID)
    httpd.serve_forever()


if __name__ == '__main__':
    main()
