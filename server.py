#!/usr/bin/env python3
"""Smart Device Panel · 智能设备管理面板 小型服务端（Python 标准库，零依赖）。

- 首次打开设置管理员账号密码，之后必须登录才能看主题（访客只看到登录页）
- 密码 PBKDF2-HMAC-SHA256 加盐哈希存储；session cookie HttpOnly
- 设置（访问设备地址、位置框偏好）存服务端，跨浏览器登录同步
环境变量：PORT（默认 8088）、DATA_DIR（默认 ./data）、STATIC_DIR（默认脚本目录）
"""
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import threading
import time
from http import cookies
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

ROOT = Path(os.environ.get("STATIC_DIR", Path(__file__).resolve().parent))
DATA_DIR = Path(os.environ.get("DATA_DIR", ROOT / "data"))
DATA_FILE = DATA_DIR / "my-world.json"
PORT = int(os.environ.get("PORT", "8088"))
SESSION_TTL = 30 * 24 * 3600
LOCK = threading.Lock()
LOGIN_FAILS = {}  # ip -> [count, first_ts]

LOGIN_PAGE = """<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Smart Device Panel · 智能设备管理面板 · 登录</title>
<style>
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;min-height:100dvh;display:grid;place-items:center;
font-family:system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;color:#eef4ff;
background:radial-gradient(900px 600px at 15% 10%,#274b8f 0,transparent 60%),
radial-gradient(800px 600px at 85% 90%,#5b2a86 0,transparent 55%),#0a1230;padding:20px}
.card{width:min(400px,100%);background:rgba(255,255,255,.09);border:1px solid rgba(255,255,255,.22);
border-radius:24px;padding:30px 28px;backdrop-filter:blur(18px);box-shadow:0 24px 60px rgba(0,0,0,.45)}
h1{margin:0 0 6px;font-size:23px}p{margin:0 0 20px;color:#b9c8e8;font-size:13.5px;line-height:1.6}
label{display:block;font-size:13px;color:#b9c8e8;margin-bottom:14px}
input{width:100%;margin-top:6px;padding:12px 14px;border-radius:13px;border:1px solid rgba(255,255,255,.25);
background:rgba(255,255,255,.08);color:#fff;font:inherit;outline:none}
input:focus{border-color:#7db4ff}
button{width:100%;padding:13px;border:0;border-radius:13px;font:inherit;font-weight:700;color:#fff;cursor:pointer;
background:linear-gradient(120deg,#3b82f6,#8b5cf6)}
.err{color:#fda4af;font-size:13px;min-height:20px;margin:0 0 10px}
</style></head><body>
<form class="card" id="f">
<h1 id="t">Smart Device Panel · 智能设备管理面板</h1><p id="d">请输入账号密码打开主题。</p>
<label>账号<input id="u" autocomplete="username" required></label>
<label>密码<input id="p" type="password" autocomplete="current-password" required></label>
<label id="p2wrap" hidden>确认密码<input id="p2" type="password" autocomplete="new-password"></label>
<p class="err" id="e" role="alert"></p>
<button id="b" type="submit">登录</button>
</form>
<script>
let setup=false;
fetch('/api/auth/status').then(r=>r.json()).then(s=>{
  setup=!s.initialized;
  if(setup){document.getElementById('t').textContent='首次设置';
    document.getElementById('d').textContent='设置管理员账号密码，之后打开主题需要登录。';
    document.getElementById('p2wrap').hidden=false;
    document.getElementById('b').textContent='创建账号并进入';}
});
document.getElementById('f').addEventListener('submit',async ev=>{
  ev.preventDefault();
  const u=document.getElementById('u').value.trim(),p=document.getElementById('p').value;
  const e=document.getElementById('e');e.textContent='';
  if(setup&&p!==document.getElementById('p2').value){e.textContent='两次密码不一致';return;}
  if(setup&&p.length<8){e.textContent='密码至少 8 位';return;}
  const r=await fetch(setup?'/api/auth/setup':'/api/auth/login',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify({username:u,password:p})});
  if(r.ok){location.href='/';return;}
  const d=await r.json().catch(()=>({}));
  e.textContent=d.error||'登录失败，请重试';
});
</script></body></html>"""


def load_data():
    try:
        return json.loads(DATA_FILE.read_text("utf-8"))
    except Exception:
        return {"user": None, "sessions": {}, "settings": {}}


def save_data(data):
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    tmp = DATA_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), "utf-8")
    tmp.replace(DATA_FILE)


def hash_password(password, salt=None):
    salt = salt or secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), 210_000)
    return salt, dk.hex()


def verify_password(password, user):
    _, dk = hash_password(password, user["salt"])
    return hmac.compare_digest(dk, user["hash"])


class Handler(BaseHTTPRequestHandler):
    server_version = "MyWorldBeszel/0.3"

    def log_message(self, fmt, *args):
        pass

    # ---------- helpers ----------
    def send_json(self, obj, status=200, extra=None):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            return json.loads(self.rfile.read(n) or b"{}")
        except Exception:
            return {}

    def session_user(self, data):
        raw = self.headers.get("Cookie") or ""
        jar = cookies.SimpleCookie()
        try:
            jar.load(raw)
        except Exception:
            return None
        morsel = jar.get("mw_session")
        if not morsel:
            return None
        token_hash = hashlib.sha256(morsel.value.encode()).hexdigest()
        sess = data.get("sessions", {}).get(token_hash)
        if not sess or sess.get("exp", 0) < time.time():
            return None
        return sess.get("username")

    def start_session(self, data, username):
        token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(token.encode()).hexdigest()
        now = time.time()
        data["sessions"] = {k: v for k, v in data.get("sessions", {}).items() if v.get("exp", 0) > now}
        data["sessions"][token_hash] = {"username": username, "exp": now + SESSION_TTL}
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return f"mw_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={SESSION_TTL}{secure}"

    # ---------- routes ----------
    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        with LOCK:
            data = load_data()
        if path == "/api/auth/status":
            return self.send_json({"initialized": bool(data.get("user")),
                                   "username": self.session_user(data)})
        if path == "/api/settings":
            if not self.session_user(data):
                return self.send_json({"error": "未登录"}, 401)
            return self.send_json(data.get("settings") or {})
        if path.startswith("/api/"):
            return self.send_json({"error": "not found"}, 404)
        if not self.session_user(data):
            body = LOGIN_PAGE.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        self.serve_static(path)

    def serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        target = (ROOT / path.lstrip("/")).resolve()
        if ROOT.resolve() not in target.parents and target != ROOT.resolve():
            return self.send_json({"error": "forbidden"}, 403)
        if not target.is_file() or target.name in ("server.py", "Dockerfile") or "data" in target.parts:
            return self.send_json({"error": "not found"}, 404)
        body = target.read_bytes()
        ctype = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "image/svg+xml"):
            ctype += "; charset=utf-8"
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache" if target.name in ("index.html", "config.js") else "public, max-age=3600")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        body = self.read_json()
        with LOCK:
            data = load_data()
            if path == "/api/auth/setup":
                if data.get("user"):
                    return self.send_json({"error": "账号已设置，请直接登录"}, 409)
                username = str(body.get("username") or "").strip()
                password = str(body.get("password") or "")
                if not username or len(password) < 8:
                    return self.send_json({"error": "账号不能为空，密码至少 8 位"}, 400)
                salt, dk = hash_password(password)
                data["user"] = {"username": username, "salt": salt, "hash": dk}
                cookie = self.start_session(data, username)
                save_data(data)
                return self.send_json({"ok": True, "username": username}, extra={"Set-Cookie": cookie})
            if path == "/api/auth/login":
                ip = self.client_address[0]
                now = time.time()
                fails = LOGIN_FAILS.get(ip, [0, now])
                if now - fails[1] > 900:
                    fails = [0, now]
                if fails[0] >= 10:
                    return self.send_json({"error": "失败次数过多，请 15 分钟后再试"}, 429)
                user = data.get("user")
                ok = bool(user) and str(body.get("username") or "") == user["username"] \
                    and verify_password(str(body.get("password") or ""), user)
                if not ok:
                    LOGIN_FAILS[ip] = [fails[0] + 1, fails[1]]
                    return self.send_json({"error": "账号或密码错误"}, 401)
                LOGIN_FAILS.pop(ip, None)
                cookie = self.start_session(data, user["username"])
                save_data(data)
                return self.send_json({"ok": True, "username": user["username"]}, extra={"Set-Cookie": cookie})
            if path == "/api/auth/logout":
                raw = self.headers.get("Cookie") or ""
                jar = cookies.SimpleCookie()
                try:
                    jar.load(raw)
                except Exception:
                    pass
                morsel = jar.get("mw_session")
                if morsel:
                    data.get("sessions", {}).pop(hashlib.sha256(morsel.value.encode()).hexdigest(), None)
                    save_data(data)
                return self.send_json({"ok": True},
                                      extra={"Set-Cookie": "mw_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"})
            if path == "/api/auth/change":
                if not self.session_user(data):
                    return self.send_json({"error": "未登录"}, 401)
                user = data["user"]
                if not verify_password(str(body.get("currentPassword") or ""), user):
                    return self.send_json({"error": "当前密码错误"}, 401)
                new_user = str(body.get("username") or "").strip() or user["username"]
                new_pass = str(body.get("password") or "")
                if new_pass and len(new_pass) < 8:
                    return self.send_json({"error": "新密码至少 8 位"}, 400)
                user["username"] = new_user
                if new_pass:
                    user["salt"], user["hash"] = hash_password(new_pass)
                data["sessions"] = {}
                cookie = self.start_session(data, new_user)
                save_data(data)
                return self.send_json({"ok": True, "username": new_user}, extra={"Set-Cookie": cookie})
            if path == "/api/settings":
                if not self.session_user(data):
                    return self.send_json({"error": "未登录"}, 401)
                settings = data.get("settings") or {}
                for key in ("accessUrls", "panel", "beszelUrl", "deviceCategories"):
                    if key in body:
                        settings[key] = body[key]
                data["settings"] = settings
                save_data(data)
                return self.send_json({"ok": True, "settings": settings})
        return self.send_json({"error": "not found"}, 404)


if __name__ == "__main__":
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Smart Device Panel server on :{PORT}, data={DATA_FILE}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
