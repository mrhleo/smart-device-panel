"use strict";
/* Smart Device Panel · 智能设备管理面板（Beszel 家庭探针） —— 原生 JS，零依赖。
   独立静态前端，读 Beszel Hub 的 PocketBase API 展示家庭设备：
     POST /api/collections/users/auth-with-password   Beszel 账号登录拿 token
     GET  /api/collections/systems/records            设备列表 + info 实时指标
     GET  /api/collections/system_details/records     静态信息（主机名/系统/CPU…）
     GET  /api/collections/system_stats/records       历史指标（详情曲线）
     GET  /api/collections/containers/records         Docker 容器（计数）
   未配置 beszelUrl 或未登录时自动演示模式（虚构家里设备，界面明确标注）。
   所有服务端字符串一律用 textContent 渲染，不拼 innerHTML。 */
const SHORT = "my-world-beszel";
const CFG = (typeof window !== "undefined" && window.MY_WORLD_CONFIG) || {};
const DEFAULTS = {
  color_mode: CFG.colorMode || "auto", accent: CFG.accent || "aurora", notice: "",
  footer: CFG.footer || "",
};
const params = new URLSearchParams(location.search);
let BESZEL_URL = String(localStorage.getItem(SHORT + ":beszelUrl") || CFG.beszelUrl || "").replace(/\/+$/, "");
let DEMO = params.get("demo") === "1" || !BESZEL_URL || !localStorage.getItem(SHORT + ":token");

const state = {
  config: { ...DEFAULTS }, me: null, nodes: null, error: null,
  search: "", status: "all", sort: localStorage.getItem(SHORT + ":sort") || "default",
  catSel: {}, catOpen: null, /* 多级分类：维度名 -> 选中路径；catOpen 为当前展开的维度 */
  detailId: null, detailHours: 6, connected: false,
};
const $ = (id) => document.getElementById(id);
const els = {};
["siteName","siteSub","connBadge","connText","demoBanner","notice","errorBar","errorText","retryBtn","loginBtn","accountBtn","wizard","wzInput","wzInputLabel","wzMsg","wzTest","wzSave","wzSkip","account","accountClose","accountForm","accountUser","accountCurrent","accountPassword","accountError","accountOk","accountLogout","accountBeszelUrl","accountBeszelSave",
 "panels","topoTag","topoStage","topoFoot","locPanel","locTitle","locTag","locStage","locFoot",
 "trafficTag","trafficStage","trafficFoot","statusTag","statusStage","statusFoot","modeBtn","search","sort","catBar","catDims","catOptions","catSelected","resultMeta","grid","empty","emptyTitle","emptyText","footerText",
 "locSettingsBtn","panelSettings","panelSettingsClose","panelSourceList","panelIncludeList","panelTitleInput","panelSettingsSave","panelSettingsReset",
 "detail","detailTitle","detailSub","detailBody","detailClose",
 "login","loginForm","loginEmail","loginPassword","loginError","loginClose","logoutBtn"].forEach((id) => { els[id] = $(id); });

/* ---------- 小工具 ---------- */
function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = String(text);
  return n;
}
const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === "string" ? v : "");
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function bytes(n, base) {
  base = base === 1000 ? 1000 : 1024;
  if (!num(n) || n < 1) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(base)), units.length - 1);
  const v = n / base ** i;
  return v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2) + " " + units[i];
}
const rate = (n) => bytes(n) + "/s";
const pct = (used, total) => (num(used) != null && num(total) > 0 ? (used / total) * 100 : null);
const fmtPct = (p) => (p == null ? "—" : (p >= 100 ? Math.round(p) : p.toFixed(1)) + "%");
function duration(sec) {
  if (!num(sec) || sec < 0) return "—";
  sec = Math.floor(sec);
  const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
  if (d > 0) return d + " 天 " + h + " 小时";
  if (h > 0) return h + " 小时 " + m + " 分";
  if (m > 0) return m + " 分钟";
  return sec + " 秒";
}
function offlineLabel(node) {
  return num(node.offline_ago) ? "离线 " + duration(node.offline_ago) : "离线";
}
function offlineShort(node) {
  if (!num(node.offline_ago)) return "离线";
  const sec = node.offline_ago;
  if (sec >= 86400) return "离线 " + Math.floor(sec / 86400) + " 天";
  if (sec >= 3600) return "离线 " + (sec / 3600).toFixed(1).replace(/\.0$/, "") + " 小时";
  return "离线 " + Math.max(1, Math.floor(sec / 60)) + " 分钟";
}
/* ---------- 多级分类模型（全自定义、交叉不限） ----------
   config.categories 是分类树数组，每棵树一个一级维度（设备种类/设备位置/…），
   层级不限、名称全自定义。每台设备 categories 是路径数组，一台可同时属于
   多个维度、多个路径（交叉添加次数不限制），如
   ["设备种类/NAS", "设备位置/家里/客厅", "连接方式/有线"]。
   旧 group/location/place/room 写法自动转换成对应路径并合并去重。
   设备路径里出现但树里没写的分类，菜单与面板会自动补上。 */
const normPath = (v) => str(v).split("/").map((x) => x.trim()).filter(Boolean).join("/");
const pathSegs = (path) => normPath(path).split("/").filter(Boolean);
const pathIn = (path, prefix) => path === prefix || path.startsWith(prefix + "/");
function deviceCategories(over, fallbackGroup) {
  const out = [];
  const push = (path) => { const p = normPath(path); if (p && !out.includes(p)) out.push(p); };
  if (Array.isArray(over?.categories)) over.categories.forEach(push);
  if (str(over?.group)) push("设备种类/" + over.group);
  const loc = str(over?.location) || str(over?.place) || str(over?.room);
  if (loc) push("设备位置/" + loc);
  if (fallbackGroup && !out.some((p) => pathSegs(p)[0] === "设备种类")) push("设备种类/" + fallbackGroup);
  if (!out.some((p) => pathSegs(p)[0] === "设备位置")) push("设备位置/未分类");
  return out;
}
/* 界面设置的分类（存服务端同步，优先于 config.js） */
function savedCategories() {
  try { return JSON.parse(localStorage.getItem(SHORT + ":deviceCategories") || "{}") || {}; } catch { return {}; }
}
/* 从 categories 派生 group/location（图标、拓扑中心、卡片副标题沿用） */
function deriveGroupLocation(n) {
  const kind = (n.categories || []).find((p) => pathSegs(p)[0] === "设备种类");
  const loc = (n.categories || []).find((p) => pathSegs(p)[0] === "设备位置");
  n.group = kind ? pathSegs(kind).slice(1).join("/") : str(n.group);
  n.location = loc ? pathSegs(loc).slice(1).join("/") : (str(n.location) || "未分类");
  return n;
}
function locationOf(node) { return str(node.location).trim() || "未分类"; }
function locationLabel(loc) {
  return String(loc || "未分类").split("/").map((x) => x.trim()).filter(Boolean).join(" · ");
}
/* 分类树：config 定义顺序在前，设备实际路径补齐缺失节点。
   节点形状 { name, path, children: [] }，维度根 path = 维度名。 */
function buildCategoryTree(nodes, includeConfig = true) {
  const roots = [];
  const byPath = new Map();
  const ensure = (path) => {
    const segs = pathSegs(path);
    let parent = null, cur = "";
    for (const seg of segs) {
      cur = cur ? cur + "/" + seg : seg;
      let node = byPath.get(cur);
      if (!node) {
        node = { name: seg, path: cur, children: [] };
        byPath.set(cur, node);
        if (parent) parent.children.push(node); else roots.push(node);
      }
      parent = node;
    }
    return parent;
  };
  const walk = (item, prefix) => {
    const name = typeof item === "string" ? item : str(item?.name);
    if (!name.trim()) return;
    const path = prefix ? prefix + "/" + name.trim() : name.trim();
    ensure(path);
    const kids = (item && typeof item === "object" && Array.isArray(item.children)) ? item.children : [];
    kids.forEach((k) => walk(k, path));
  };
  if (includeConfig) (Array.isArray(CFG.categories) ? CFG.categories : []).forEach((t) => walk(t, ""));
  for (const n of nodes || []) (n.categories || []).forEach(ensure);
  return { roots, byPath };
}
const nodeInPath = (n, prefix) => (n.categories || []).some((p) => pathIn(p, prefix));
/* 位置框配置：source 指向分类路径、include 只显示指定子分区、title 标题。
   URL ?panel=路径 / ?panelInclude=a,b 可临时覆盖（方便预览两种呈现）。 */
function panelConfig() {
  /* 优先级：URL ?panel= 临时预览 > 界面设置（localStorage）> config 默认值 */
  const cfg = (CFG.locationPanel && typeof CFG.locationPanel === "object") ? CFG.locationPanel : {};
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(SHORT + ":panel") || "null"); } catch { saved = null; }
  const source = normPath(params.get("panel") || saved?.source || cfg.source || "设备位置");
  const incParam = params.get("panelInclude");
  const include = incParam != null
    ? incParam.split(",").map((x) => x.trim()).filter(Boolean)
    : (Array.isArray(saved?.include) ? saved.include.map((x) => str(x).trim()).filter(Boolean)
      : saved ? null
      : (Array.isArray(cfg.include) ? cfg.include.map((x) => str(x).trim()).filter(Boolean) : null));
  return { title: str(saved?.title) || str(cfg.title) || "位置分布", source, include };
}

/* 内部统一设备模型（演示与 Beszel 真实数据都映射成这个形状）：
   { id, name, categories[], group, location（由 categories 派生）, os, kernel, arch, cpu_name, cpu_cores,
     containers, temp, online, offline_ago, agent_version, remark,
     month_rx/tx, day_rx/tx, total_rx/tx,
     metrics: { cpu, load[3], mem_total, mem_used, swap_total, swap_used,
                disk_total, disk_used, net_rx, net_tx, uptime } | null } */
const monthUsed = (n) => (num(n.month_rx) || 0) + (num(n.month_tx) || 0);
const totalTraffic = (n) => (num(n.total_rx) || 0) + (num(n.total_tx) || 0);
const dayTraffic = (n) => (num(n.day_rx) || 0) + (num(n.day_tx) || 0);

/* ---------- Beszel 数据层 ----------
   Beszel 字段是压缩短键（info.cpu/mp/dp/bb/la/efs/dt…，stats.cpu/m/mu/d/du/ns/nr/b…），
   映射全部容错：字段缺失只让对应指标显示 —，不拖垮整页。
   注意：token 失效时 PocketBase 列表接口可能返回空列表而非 401，
   所以登录时先验证凭据，轮询拿到空列表且此前有数据时提示重新登录。 */
class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }
const token = () => localStorage.getItem(SHORT + ":token") || "";
async function beszelApi(path, opts) {
  let res;
  try {
    res = await fetch(BESZEL_URL + path, {
      ...opts,
      signal: AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined,
      headers: { accept: "application/json", ...(token() ? { Authorization: token() } : {}), ...(opts?.headers || {}) },
    });
  } catch { throw new ApiError(0, "连不上 Beszel Hub（" + BESZEL_URL + "），检查地址与局域网连接"); }
  if (!res.ok) throw new ApiError(res.status, res.status === 400 || res.status === 401
    ? "Beszel 登录失效或凭据错误，请重新登录" : "Beszel 请求失败（HTTP " + res.status + "）");
  try { return await res.json(); }
  catch { throw new ApiError(res.status, "Beszel 返回的不是数据，检查 beszelUrl 是否正确"); }
}
async function beszelLogin(email, password) {
  /* 普通用户走 users 集合；只读账号也建在这里并把设备分享给它 */
  const data = await beszelApi("/api/collections/users/auth-with-password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity: email, password }),
  });
  if (!data?.token) throw new ApiError(0, "登录成功但没拿到令牌，请检查 Beszel 版本");
  localStorage.setItem(SHORT + ":token", data.token);
  return data;
}
const GB = 1024 ** 3;
const osName = (v) => ({ 0: "Linux", 1: "macOS", 2: "Windows", 3: "FreeBSD" })[v] || str(v);
/* 访问设备地址：界面设置(localStorage) > config devices.url / 演示预设 */
function normalizeUrl(v) {
  let u = str(v).trim();
  if (!u) return "";
  if (!/^https?:\/\//i.test(u)) u = "http://" + u;
  try { const x = new URL(u); return (x.protocol === "http:" || x.protocol === "https:") ? x.href : ""; }
  catch { return ""; }
}
function accessUrls() {
  try { return JSON.parse(localStorage.getItem(SHORT + ":accessUrls") || "{}") || {}; } catch { return {}; }
}
function deviceUrl(n) {
  const saved = accessUrls()[str(n.name)];
  if (saved != null) return normalizeUrl(saved);
  return normalizeUrl(n.url);
}
/* 设置同步到主题服务端（跨浏览器）；静态部署无服务端时静默跳过 */
let serverAccount = null;
async function syncSettingsFromServer() {
  try {
    const r = await fetch("/api/settings", { headers: { accept: "application/json" } });
    if (!r.ok) return;
    const st = await r.json();
    if (typeof st.beszelUrl === "string" && st.beszelUrl) {
      BESZEL_URL = st.beszelUrl.replace(/\/+$/, "");
      localStorage.setItem(SHORT + ":beszelUrl", BESZEL_URL);
      if (els.accountBeszelUrl) els.accountBeszelUrl.value = BESZEL_URL;
      DEMO = params.get("demo") === "1" || !BESZEL_URL || !localStorage.getItem(SHORT + ":token");
    }
    if (st.accessUrls) localStorage.setItem(SHORT + ":accessUrls", JSON.stringify(st.accessUrls));
    if (st.deviceCategories) localStorage.setItem(SHORT + ":deviceCategories", JSON.stringify(st.deviceCategories));
    if (st.panel) localStorage.setItem(SHORT + ":panel", JSON.stringify(st.panel));
    render();
  } catch { /* 静态模式 */ }
}
function pushSettingsToServer(patch) {
  fetch("/api/settings", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(patch) }).catch(() => {});
}
async function initAccount() {
  try {
    const r = await fetch("/api/auth/status", { headers: { accept: "application/json" } });
    if (!r.ok) return;
    const st = await r.json();
    if (st.username) {
      serverAccount = st.username;
      els.accountBtn.hidden = false;
      els.accountBtn.textContent = "账号 · " + st.username;
      els.accountUser.value = st.username;
    }
  } catch { /* 静态模式无主题账号 */ }
}
function autoGroup(sys, info, details) {
  const name = (str(sys.name) + " " + str(details?.hostname)).toLowerCase();
  if (/fnos|飞牛|ugreen|绿联|dxp|nas|synology|群晖|qnap/.test(name)) return "NAS";
  if (/openwrt|router|路由器|软路由/.test(name)) return "网络";
  if (info?.os === 2 || info?.os === 1) return "电脑";
  return "服务器";
}
function mapBeszelSystem(sys, details, latestStats, containerCount) {
  const info = (sys.info && typeof sys.info === "object") ? sys.info : {};
  const st = (latestStats?.stats && typeof latestStats.stats === "object") ? latestStats.stats : {};
  const over = (CFG.devices && CFG.devices[sys.name]) || {};
  const online = sys.status === "up";
  /* 带宽：stats.b = [sent, recv] 字节/秒；info.bb = 总带宽字节/秒（无方向拆分时均分展示） */
  let netTx = Array.isArray(st.b) ? num(st.b[0]) : null;
  let netRx = Array.isArray(st.b) ? num(st.b[1]) : null;
  if (netRx == null && num(info.bb) != null) { netRx = info.bb / 2; netTx = info.bb / 2; }
  const memTotal = num(st.m) != null ? st.m * GB : num(details?.memory) || 0;
  const memUsed = num(st.mu) != null ? st.mu * GB : (num(info.mp) != null && memTotal ? memTotal * info.mp / 100 : 0);
  const diskTotal = num(st.d) != null ? st.d * GB : 0;
  const diskUsed = num(st.du) != null ? st.du * GB : (num(info.dp) != null && diskTotal ? diskTotal * info.dp / 100 : 0);
  const metrics = online ? {
    cpu: num(info.cpu) ?? num(st.cpu) ?? 0,
    load: Array.isArray(info.la) && info.la.length === 3 ? info.la.map((v) => num(v) || 0)
      : Array.isArray(st.la) && st.la.length === 3 ? st.la.map((v) => num(v) || 0) : [0, 0, 0],
    mem_total: memTotal, mem_used: memUsed,
    swap_total: (num(st.s) || 0) * GB, swap_used: (num(st.su) || 0) * GB,
    disk_total: diskTotal, disk_used: diskUsed,
    net_rx: netRx || 0, net_tx: netTx || 0,
    uptime: num(info.u) || 0,
  } : null;
  /* 累计流量：stats.ni 网卡累计 [上行,下行,总上行,总下行] 求和；本月/今日真实接入时
     由 system_stats 速率积分推导（原型先给累计，月/日为 0 并在 README 注明口径） */
  let totalRx = 0, totalTx = 0;
  if (st.ni && typeof st.ni === "object") {
    for (const v of Object.values(st.ni)) {
      if (Array.isArray(v)) { totalTx += num(v[2]) || 0; totalRx += num(v[3]) || 0; }
    }
  }
  const updatedMs = Date.parse(sys.updated || "");
  return deriveGroupLocation({
    id: sys.id, name: str(sys.name) || str(info.h) || "未命名设备",
    categories: savedCategories()[str(sys.name)] || deviceCategories(over, autoGroup(sys, info, details)),
    group: "", location: "", /* 由 deriveGroupLocation 从 categories 派生 */
    os: str(details?.os) || osName(info.os),
    kernel: str(details?.kernel) || str(info.k),
    arch: str(details?.arch) || "",
    cpu_name: str(details?.cpu) || str(info.m),
    cpu_cores: num(details?.cores) ?? num(info.c) ?? null,
    containers: containerCount,
    temp: num(info.dt),
    online,
    offline_ago: !online && Number.isFinite(updatedMs) ? Math.max(0, (Date.now() - updatedMs) / 1000) : null,
    agent_version: str(info.v),
    url: str(over.url),
    remark: str(over.remark),
    month_rx: 0, month_tx: 0, day_rx: 0, day_tx: 0,
    total_rx: totalRx, total_tx: totalTx,
    metrics,
  });
}
async function fetchBeszelNodes() {
  const [systems, details, containers] = await Promise.all([
    beszelApi("/api/collections/systems/records?perPage=200"),
    beszelApi("/api/collections/system_details/records?perPage=200").catch(() => ({ items: [] })),
    beszelApi("/api/collections/containers/records?perPage=500").catch(() => ({ items: [] })),
  ]);
  const sysItems = Array.isArray(systems.items) ? systems.items : [];
  /* 空列表是合法状态（还没添加设备），不误判为登录失效 */
  const detailBy = new Map((details.items || []).map((d) => [d.system || d.id, d]));
  const contBy = new Map();
  for (const c of containers.items || []) contBy.set(c.system, (contBy.get(c.system) || 0) + 1);
  /* 每台最新一条 1m stats（拿内存/硬盘总量与带宽方向） */
  const latest = new Map();
  try {
    const stats = await beszelApi("/api/collections/system_stats/records?perPage=200&sort=-created&filter=" +
      encodeURIComponent("type='1m'"));
    for (const r of stats.items || []) if (!latest.has(r.system)) latest.set(r.system, r);
  } catch { /* 没有 stats 也能用 info 展示 */ }
  return sysItems.map((sys) => mapBeszelSystem(
    sys, detailBy.get(sys.id), latest.get(sys.id), contBy.get(sys.id) ?? null));
}
async function loadDetailHistoryBeszel(n, hours) {
  const type = hours <= 24 ? "1m" : hours <= 168 ? "20m" : "120m";
  const since = new Date(Date.now() - hours * 3600e3).toISOString().replace("T", " ");
  const filter = "system='" + n.id + "' && type='" + type + "' && created>='" + since + "'";
  const data = await beszelApi("/api/collections/system_stats/records?perPage=500&sort=created&filter=" +
    encodeURIComponent(filter));
  const rows = (data.items || []).map((r) => {
    const st = r.stats || {};
    return {
      ts: Date.parse(r.created) / 1000,
      cpu: num(st.cpu), mem_pct: num(st.mp), disk_pct: num(st.dp),
      net_rx: Array.isArray(st.b) ? num(st.b[1]) : null,
      net_tx: Array.isArray(st.b) ? num(st.b[0]) : null,
    };
  }).filter((r) => Number.isFinite(r.ts));
  return { metrics: rows };
}

/* ---------- 亮暗模式 ----------
   夜间：深空夜色 + 深色液体玻璃 + 地球夜面灯光。
   白天：全套明亮玻璃——天空蓝背景，面板/卡片/地球仪框内颜色
   相应变亮与背景融为一体，地球昼面明亮渲染。
   优先级：URL ?mode= > 手动切换记忆 > 站点设置 color_mode > 跟随系统。 */
const systemLight = matchMedia("(prefers-color-scheme: light)");
let modeChangeHook = null; /* 预留：模式切换回调 */
let modeOverride = ["light", "dark"].includes(params.get("mode")) ? params.get("mode") : null;
function applyMode() {
  const stored = localStorage.getItem(SHORT + ":mode");
  const pref = modeOverride || (["light", "dark"].includes(stored) ? stored : null)
    || (["light", "dark"].includes(state.config.color_mode) ? state.config.color_mode : "auto");
  const light = pref === "light" || (pref === "auto" && systemLight.matches);
  document.documentElement.dataset.mode = light ? "light" : "dark";
  const label = light ? "切换到夜间配色" : "切换到白天明亮主题";
  els.modeBtn.setAttribute("aria-label", label);
  els.modeBtn.title = label;
  els.modeBtn.setAttribute("aria-pressed", String(light));
  if (modeChangeHook) modeChangeHook();
}
els.modeBtn.addEventListener("click", () => {
  modeOverride = document.documentElement.dataset.mode === "light" ? "dark" : "light";
  localStorage.setItem(SHORT + ":mode", modeOverride);
  applyMode();
});
systemLight.addEventListener?.("change", applyMode);

/* ---------- 渲染：四板块 / 分组 / 卡片 ---------- */
function setConn(kind, text) {
  state.connected = kind === "ok";
  els.connText.textContent = text;
  els.connBadge.querySelector(".dot").className = "dot " + (kind === "ok" ? "dot-ok" : kind === "bad" ? "dot-bad" : "dot-wait");
}
function showError(message) {
  state.error = message || null;
  els.errorBar.hidden = !message;
  if (message) els.errorText.textContent = message;
}
/* 分类筛选的共同作用域：卡片与顶部四板块都以此为准。
   多维度同时选 = 交集（AND）；同维度单选一条路径（选中父级包含其下全部）。 */
function scopedNodes(nodes, exceptDim) {
  let out = nodes;
  for (const [dim, path] of Object.entries(state.catSel)) {
    if (!path || dim === exceptDim) continue;
    out = out.filter((n) => nodeInPath(n, path));
  }
  return out;
}
/* ---------- 顶部四板块：网络拓扑 / 位置分布 / 实时流量 / 设备状态 ----------
   原总览 6 框数据并入四板块：节点情况→设备状态圆环，CPU/硬盘→小仪表，
   实时速率/本月/累计流量→实时流量板块，最忙设备→拓扑角标。
   四板块与卡片共用 scopedNodes 作用域（多级分类筛选跟随）。 */
const SVGNS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs, text) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) n.setAttribute(k, String(v));
  if (text != null) n.textContent = String(text);
  return n;
}
const deviceRate = (n) => (n.online && n.metrics ? n.metrics.net_rx + n.metrics.net_tx : 0);
function deviceIcon(n) {
  const over = (CFG.devices && CFG.devices[n.name]) || {};
  if (str(over.icon)) return over.icon;
  const name = str(n.name).toLowerCase();
  if (/openwrt|router|路由/.test(name)) return "📡";
  if (/飞牛|fnos/.test(name)) return "🗄️";
  if (/绿联|dxp|ugreen/.test(name)) return "💾";
  if (/mac/.test(name)) return "💻";
  if (/windows|台式/.test(name)) return "🖥️";
  if (/debian|linux|服务器|server/.test(name)) return "🐧";
  if (/笔记本|laptop|notebook/.test(name)) return "💤";
  return ({ "NAS": "🗄️", "电脑": "🖥️", "服务器": "🐧", "网络": "📡" })[str(n.group)] || "📦";
}

function computeStats(nodes) {
  const online = nodes.filter((n) => n.online && n.metrics);
  const rx = online.reduce((s, n) => s + n.metrics.net_rx, 0);
  const tx = online.reduce((s, n) => s + n.metrics.net_tx, 0);
  const avgCpu = online.length ? online.reduce((s, n) => s + n.metrics.cpu, 0) / online.length : null;
  const memPcts = online.map((n) => pct(n.metrics.mem_used, n.metrics.mem_total)).filter((v) => v != null);
  const avgMem = memPcts.length ? memPcts.reduce((a, b) => a + b, 0) / memPcts.length : null;
  const diskNodes = online.filter((n) => n.metrics.disk_total > 0);
  const diskUsed = diskNodes.reduce((s, n) => s + n.metrics.disk_used, 0);
  const diskTotal = diskNodes.reduce((s, n) => s + n.metrics.disk_total, 0);
  const temps = online.map((n) => num(n.temp)).filter((v) => v != null);
  return {
    nodes, online, rx, tx, avgCpu, avgMem, diskUsed, diskTotal,
    diskPct: pct(diskUsed, diskTotal),
    maxTemp: temps.length ? Math.max(...temps) : null,
    busiestCpu: online.slice().sort((a, b) => b.metrics.cpu - a.metrics.cpu)[0] || null,
    month: nodes.reduce((s, n) => s + monthUsed(n), 0),
    day: nodes.reduce((s, n) => s + dayTraffic(n), 0),
    total: nodes.reduce((s, n) => s + totalTraffic(n), 0),
    onlineCount: nodes.filter((n) => n.online).length,
    offline: nodes.filter((n) => !n.online),
  };
}
/* 流量历史：每采样存各设备速率，波形按当前筛选范围求和（最近 60 个采样） */
const trafficHistory = [];
function pushTrafficSample() {
  if (!state.nodes) return;
  const rates = {};
  for (const n of state.nodes) rates[n.id] = n.online && n.metrics ? [n.metrics.net_rx, n.metrics.net_tx] : [0, 0];
  trafficHistory.push({ t: Date.now(), rates });
  if (trafficHistory.length > 60) trafficHistory.shift();
}
function clickableNode(g, n, label) {
  g.setAttribute("class", "panel-node");
  g.setAttribute("tabindex", "0");
  g.setAttribute("role", "button");
  g.setAttribute("aria-label", label || ("查看设备 " + str(n.name) + " 详情"));
  g.append(svgEl("title", {}, str(n.name) + (n.online && n.metrics
    ? " · ↓ " + rate(n.metrics.net_rx) + " ↑ " + rate(n.metrics.net_tx) + " · CPU " + fmtPct(n.metrics.cpu)
    : " · " + offlineLabel(n))));
  g.addEventListener("click", () => openDetail(n.id));
  g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openDetail(n.id); } });
  return g;
}
function shortName(name, max) {
  name = str(name);
  return name.length > max ? name.slice(0, max - 1) + "…" : name;
}

function renderTopology(st) {
  const nodes = st.nodes;
  const center = nodes.find((n) => CFG.centerDevice && str(n.name) === String(CFG.centerDevice))
    || nodes.find((n) => str(n.group) === "网络")
    || nodes.find((n) => n.online) || nodes[0];
  const others = nodes.filter((n) => n !== center);
  const busiest = others.filter((n) => n.online).sort((a, b) => deviceRate(b) - deviceRate(a))[0]
    || (center && center.online ? center : null);
  els.topoTag.textContent = busiest ? "最忙 · " + shortName(busiest.name, 10) : "暂无在线设备";
  els.topoFoot.replaceChildren(
    (() => { const s = el("span"); s.append(el("b", "", st.onlineCount), document.createTextNode(" 在线 · "), el("b", "", st.offline.length), document.createTextNode(" 离线")); return s; })(),
    el("span", "", "点击设备看详情"),
  );
  const W = 300, H = 272, cx = W / 2, cy = 128;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "panel-svg", role: "img",
    "aria-label": "网络拓扑：中心设备 " + (center ? str(center.name) : "无") + "，共 " + nodes.length + " 台，在线 " + st.onlineCount + " 台" });
  const defs = svgEl("defs");
  const grad = svgEl("radialGradient", { id: "topoGlow" });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": "var(--accent)", "stop-opacity": ".30" }),
    svgEl("stop", { offset: "100%", "stop-color": "var(--accent)", "stop-opacity": "0" }));
  defs.append(grad);
  svg.append(defs, svgEl("circle", { cx, cy, r: 104, fill: "url(#topoGlow)" }),
    svgEl("circle", { cx, cy, r: 80, class: "topo-ring" }),
    svgEl("circle", { cx, cy, r: 116, class: "topo-ring faint" }));
  if (!center) { els.topoStage.replaceChildren(svg); return; }
  const maxRate = Math.max(1, ...others.map(deviceRate));
  const rNode = others.length <= 6 ? 18 : others.length <= 10 ? 15 : 12;
  const pts = others.map((n, i) => {
    const ang = -Math.PI / 2 + (i / Math.max(1, others.length)) * Math.PI * 2;
    return { n, x: cx + Math.cos(ang) * 110, y: cy + Math.sin(ang) * 90 };
  });
  for (const p of pts) {
    const ratio = Math.sqrt(deviceRate(p.n) / maxRate);
    svg.append(svgEl("line", { x1: cx, y1: cy, x2: p.x.toFixed(1), y2: p.y.toFixed(1),
      class: "topo-line" + (p.n.online ? "" : " is-off"),
      "stroke-width": (1.2 + 3.8 * ratio).toFixed(2),
      "stroke-opacity": p.n.online ? (0.28 + 0.62 * ratio).toFixed(2) : 0.35 }));
    if (p.n.online) svg.append(svgEl("line", { x1: cx, y1: cy, x2: p.x.toFixed(1), y2: p.y.toFixed(1),
      class: "topo-flow", "stroke-opacity": (0.35 + 0.6 * ratio).toFixed(2) }));
  }
  const drawNode = (n, x, y, r, isCenter) => {
    const g = clickableNode(svgEl("g"), n);
    g.append(svgEl("circle", { cx: x, cy: y, r: r + 6, class: "node-halo" + (n.online ? "" : " is-off") }),
      svgEl("circle", { cx: x, cy: y, r, class: "node-disc" + (isCenter ? " is-center" : "") + (n.online ? "" : " is-off") }),
      svgEl("text", { x, y: y + r * 0.36, class: "node-icon" + (n.online ? "" : " is-off"), "font-size": Math.round(r * 0.92) }, deviceIcon(n)),
      svgEl("text", { x, y: y + r + 17, class: "node-name" + (n.online ? "" : " is-off"),
        "text-anchor": isCenter ? "middle" : x < 72 ? "start" : x > 228 ? "end" : "middle" },
        shortName(n.name, isCenter ? 14 : 9)),
      svgEl("text", { x, y: y + r + 31, class: "node-sub",
        "text-anchor": isCenter ? "middle" : x < 72 ? "start" : x > 228 ? "end" : "middle" },
        n.online && n.metrics ? "↓ " + rate(n.metrics.net_rx) : offlineShort(n)));
    return g;
  };
  for (const p of pts) svg.append(drawNode(p.n, p.x, p.y, rNode, false));
  svg.append(drawNode(center, cx, cy, 24, true));
  els.topoStage.replaceChildren(svg);
}

function renderLocations(st) {
  /* 「位置分布」框内容可自定义（config.locationPanel）：
     source 指向分类树任意路径，框内按该路径的下一级分区——
     source "设备位置" 显示大类（家里/单位/其他），
     source "设备位置/家里" 显示房间（书房/客厅/…），
     include 只显示指定分区，其余设备合并「其他」区；
     source 也可指向「设备种类」等任意维度，标题 title 可改。
     分区内若还有更深层级（如大类区内的房间）自动分子区。 */
  const panel = panelConfig();
  const tree = buildCategoryTree(state.nodes || [], false);
  els.locTitle.textContent = "📍 " + panel.title;
  els.locPanel.setAttribute("aria-label", panel.title);
  const srcSegs = pathSegs(panel.source);
  /* 每台设备在 source 下的分区名：路径比 source 深一段取该段，
     恰好等于 source 归「直属」，不属于 source 归 null（→其他区）。
     一台设备交叉挂了多个 source 下路径时，取第一个命中的分区。 */
  const partitionOf = (n) => {
    for (const path of n.categories || []) {
      if (!pathIn(path, panel.source)) continue;
      const segs = pathSegs(path);
      return segs.length > srcSegs.length ? segs[srcSegs.length] : "";
    }
    return null;
  };
  const subOf = (n, part) => {
    for (const path of n.categories || []) {
      const segs = pathSegs(path);
      if (pathIn(path, panel.source) && segs[srcSegs.length] === part && segs.length > srcSegs.length + 1) {
        return segs.slice(srcSegs.length + 1).join("/");
      }
    }
    return null;
  };
  /* 分区顺序：include 顺序 > 分类树子级顺序 > 设备出现顺序；「其他」最后 */
  const treeKids = (tree.byPath.get(panel.source)?.children || []).map((c) => c.name);
  const present = [...new Set(st.nodes.map(partitionOf))];
  let parts;
  if (panel.include && panel.include.length) {
    parts = panel.include.filter((x) => present.includes(x));
  } else {
    parts = [...treeKids.filter((x) => present.includes(x)),
      ...present.filter((x) => x !== null && x !== "" && !treeKids.includes(x))];
    if (present.includes("")) parts.push("");
  }
  const inParts = (n) => parts.includes(partitionOf(n));
  const otherDevs = st.nodes.filter((n) => !inParts(n));
  const zones = parts.map((part) => ({
    part, label: part === "" ? "直属" : part,
    devs: st.nodes.filter((n) => partitionOf(n) === part),
  }));
  if (otherDevs.length) zones.push({ part: null, label: "其他", devs: otherDevs });
  if (!zones.length) zones.push({ part: null, label: "其他", devs: [] });
  const subCount = new Set(zones.flatMap((z) => z.part === null ? []
    : z.devs.map((n) => subOf(n, z.part)).filter(Boolean).map((x) => z.part + "/" + x))).size;
  els.locTag.textContent = zones.length + " 个分区" + (subCount ? " · " + subCount + " 个子区" : "");
  const offLocs = [...new Set(st.offline.map((n) => locationLabel(locationOf(n))))];
  els.locFoot.replaceChildren(
    el("span", "", "按「" + srcSegs.join(" · ") + "」分布"),
    el("span", "", st.offline.length ? offLocs.join("、") + " " + st.offline.length + " 台离线" : "全部在线"),
  );
  const W = 300, H = 272, gap = 6;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "panel-svg", role: "img",
    "aria-label": panel.title + "：共 " + zones.length + " 个分区" + (subCount ? "、" + subCount + " 个子区" : "") });
  /* 分区布局：1 个铺满；2 个并排；3 个时设备最多的分区横跨整行
     （占约 58% 高，子区更舒展），其余两个并排在下；4 个 2×2；更多 3 列网格。 */
  let cells;
  if (zones.length === 1) {
    cells = [{ zone: zones[0], x: gap, y: gap, w: W - gap * 2, h: H - gap * 2 }];
  } else if (zones.length === 2) {
    const cw = (W - gap * 3) / 2;
    cells = zones.map((zone, i) => ({ zone, x: gap + i * (cw + gap), y: gap, w: cw, h: H - gap * 2 }));
  } else if (zones.length === 3) {
    const big = zones.filter((z) => z.part !== null).slice()
      .sort((a, b) => b.devs.length - a.devs.length)[0] || zones[0];
    const rest = zones.filter((z) => z !== big);
    const bigH = Math.round((H - gap * 3) * 0.58), cw = (W - gap * 3) / 2;
    cells = [{ zone: big, x: gap, y: gap, w: W - gap * 2, h: bigH },
      ...rest.map((zone, i) => ({ zone, x: gap + i * (cw + gap), y: gap + bigH + gap, w: cw, h: H - gap * 3 - bigH }))];
  } else {
    const cols = zones.length === 4 ? 2 : 3;
    const rows = Math.ceil(zones.length / cols);
    const cw = (W - gap * (cols + 1)) / cols, ch = (H - gap * (rows + 1)) / rows;
    cells = zones.map((zone, i) => ({ zone,
      x: gap + (i % cols) * (cw + gap), y: gap + Math.floor(i / cols) * (ch + gap), w: cw, h: ch }));
  }

  /* 设备落点：宽子区横排（图标+名称+CPU），窄子区竖排（图标在上名称在下）；
     设备多时自动缩小图标与字号，保证不溢出 */
  const drawDevices = (devs, x, y, w, h) => {
    if (!devs.length || w < 30 || h < 24) return;
    const stack = w < 96;
    const cols = stack ? 1 : (devs.length > 2 && w > 170 ? 2 : 1);
    const rows = Math.ceil(devs.length / cols);
    const cellW = w / cols, cellH = h / rows;
    devs.forEach((n, j) => {
      const cx0 = x + (j % cols) * cellW, cy0 = y + Math.floor(j / cols) * cellH;
      const g = clickableNode(svgEl("g"), n);
      if (stack) {
        const r = clamp(Math.min(cellW, cellH - 14) / 2 - 2, 7, 14);
        const dx = cx0 + cellW / 2, dy = cy0 + Math.max(r + 3, (cellH - 16) / 2);
        g.append(svgEl("circle", { cx: dx, cy: dy, r, class: "node-disc" + (n.online ? "" : " is-off") }),
          svgEl("text", { x: dx, y: dy + r * 0.38, class: "node-icon" + (n.online ? "" : " is-off"), "font-size": Math.round(r * 0.95) }, deviceIcon(n)),
          svgEl("circle", { cx: dx + r * 0.78, cy: dy - r * 0.78, r: 3.4, class: n.online ? "dot-on" : "dot-off" }),
          svgEl("text", { x: dx, y: dy + r + 13, class: "loc-dev loc-dev-stack" + (n.online ? "" : " is-off"),
            "font-size": cellW < 62 ? 9.5 : 10.5 }, shortName(n.name, cellW < 62 ? 5 : 7)));
      } else {
        const r = clamp(cellH / 2 - 3, 8, 14);
        const dx = cx0 + r + 8, dy = cy0 + cellH / 2;
        const showSub = cols === 1 && cellH >= 34 && cellW >= 130;
        g.append(svgEl("circle", { cx: dx, cy: dy, r, class: "node-disc" + (n.online ? "" : " is-off") }),
          svgEl("text", { x: dx, y: dy + r * 0.38, class: "node-icon" + (n.online ? "" : " is-off"), "font-size": Math.round(r * 0.95) }, deviceIcon(n)),
          svgEl("circle", { cx: dx + r * 0.78, cy: dy - r * 0.78, r: 3.4, class: n.online ? "dot-on" : "dot-off" }),
          svgEl("text", { x: dx + r + 7, y: dy + (showSub ? -1 : 4), class: "loc-dev" + (n.online ? "" : " is-off") },
            shortName(n.name, cols === 2 ? 8 : cellW < 120 ? 6 : 11)));
        if (showSub) g.append(svgEl("text", { x: dx + r + 7, y: dy + 13, class: "node-sub loc-sub" },
          n.online && n.metrics ? "CPU " + fmtPct(n.metrics.cpu) : offlineShort(n)));
      }
      svg.append(g);
    });
  };

  for (const { zone, x, y, w, h } of cells) {
    const devs = zone.devs;
    svg.append(svgEl("rect", { x, y, width: w, height: h, rx: 12, class: "loc-box" }),
      svgEl("text", { x: x + 11, y: y + 21, class: "loc-name" }, zone.label),
      svgEl("text", { x: x + w - 11, y: y + 21, class: "node-sub loc-count" },
        devs.filter((n) => n.online).length + "/" + devs.length + " 在线"));
    const innerX = x + 6, innerY = y + 28, innerW = w - 12, innerH = h - 34;
    if (zone.part === null) { drawDevices(devs, innerX, innerY, innerW, innerH); continue; }
    /* 子区：分区内还有更深层级才分子区（如大类区内的房间） */
    const subTreeKids = (tree.byPath.get(panel.source + "/" + zone.part)?.children || []).map((c) => c.name);
    const presentSubs = [...new Set(devs.map((n) => subOf(n, zone.part)))];
    const subs = [...subTreeKids.filter((x) => presentSubs.includes(x)),
      ...presentSubs.filter((x) => x !== null && !subTreeKids.includes(x)),
      ...(presentSubs.includes(null) ? [null] : [])];
    if (subs.length === 1 && subs[0] === null) {
      drawDevices(devs, innerX, innerY, innerW, innerH);
      continue;
    }
    let cols;
    if (subs.length <= 4 && innerW / subs.length >= 62) cols = subs.length;
    else if (innerW >= 240) cols = Math.min(3, subs.length);
    else cols = Math.min(2, subs.length);
    const rows = Math.ceil(subs.length / cols);
    const sgap = 5;
    const sh = (innerH - sgap * (rows - 1)) / rows;
    subs.forEach((sub, i) => {
      const row = Math.floor(i / cols), col = i % cols;
      /* 末行子区少时拉伸铺满整行，不留空格 */
      const inRow = Math.min(cols, subs.length - row * cols);
      const sw = (innerW - sgap * (inRow - 1)) / inRow;
      const sx = innerX + col * (sw + sgap);
      const sy = innerY + row * (sh + sgap);
      const subDevs = devs.filter((n) => subOf(n, zone.part) === sub);
      svg.append(svgEl("rect", { x: sx, y: sy, width: sw, height: sh, rx: 9, class: "loc-subbox" }),
        svgEl("text", { x: sx + 8, y: sy + 16, class: "loc-room" },
          shortName(sub === null ? "未细分" : sub, sw < 76 ? 4 : 7)),
        svgEl("text", { x: sx + sw - 8, y: sy + 16, class: "node-sub loc-room-count" }, subDevs.length + " 台"));
      drawDevices(subDevs, sx + 3, sy + 20, sw - 6, sh - 23);
    });
  }
  els.locStage.replaceChildren(svg);
}
function renderTraffic(st) {
  const spanMin = trafficHistory.length > 1
    ? Math.max(1, Math.round((trafficHistory[trafficHistory.length - 1].t - trafficHistory[0].t) / 60000)) : 0;
  els.trafficTag.textContent = spanMin ? "近 " + spanMin + " 分钟" : "实时";
  const ids = new Set(st.nodes.map((n) => n.id));
  const series = trafficHistory.map((s) => {
    let rx = 0, tx = 0;
    for (const id of ids) { const r = s.rates[id]; if (r) { rx += r[0]; tx += r[1]; } }
    return [rx, tx];
  });
  if (series.length < 2) series.push([st.rx, st.tx], [st.rx, st.tx]);
  const max = Math.max(1, ...series.flat()) * 1.15;
  const W = 292, H = 104;
  const path = (idx) => series.map((v, i) =>
    (i ? "L" : "M") + (i / (series.length - 1) * W).toFixed(1) + " " + (H - 6 - v[idx] / max * (H - 16)).toFixed(1)).join(" ");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "traffic-svg", preserveAspectRatio: "none",
    role: "img", "aria-label": "全家实时流量波形：下行 " + rate(st.rx) + "，上行 " + rate(st.tx) });
  for (const y of [24, 52, 80]) svg.append(svgEl("line", { x1: 0, y1: y, x2: W, y2: y, class: "traffic-grid" }));
  svg.append(svgEl("path", { d: path(0) + ` L${W} ${H} L0 ${H} Z`, class: "wave-down-fill" }),
    svgEl("path", { d: path(0), class: "wave-down" }),
    svgEl("path", { d: path(1) + ` L${W} ${H} L0 ${H} Z`, class: "wave-up-fill" }),
    svgEl("path", { d: path(1), class: "wave-up" }));
  const rateBox = (dir, arrow, val) => {
    const d = el("div", "panel-rate " + dir);
    const small = el("small");
    small.append(el("span", "arr", arrow), document.createTextNode(dir === "down" ? " 下行" : " 上行"));
    const m = /^(.*?)\s((?:KB|MB|GB|TB|PB|B)\/s)$/.exec(rate(val));
    d.append(small, document.createTextNode(m ? m[1] + " " : rate(val)));
    if (m) d.append(el("span", "unit", m[2]));
    return d;
  };
  const rates = el("div", "panel-rates");
  rates.append(rateBox("down", "↓", st.rx), rateBox("up", "↑", st.tx));
  const top = st.online.slice().sort((a, b) => deviceRate(b) - deviceRate(a)).slice(0, 3);
  const topBox = el("div", "top3");
  topBox.append(el("div", "t", "流量排行"));
  const topMax = Math.max(1, ...top.map(deviceRate));
  top.forEach((n, i) => {
    const row = el("div", "trow");
    row.append(el("span", "", i + 1), el("span", "nm", str(n.name)), el("b", "", rate(deviceRate(n))));
    const bar = el("div", "bar top-bar");
    const fill = el("i"); fill.style.width = (deviceRate(n) / topMax * 100) + "%";
    bar.append(fill);
    topBox.append(row, bar);
  });
  if (!top.length) topBox.append(el("div", "trow", "暂无在线设备"));
  els.trafficStage.replaceChildren(rates, svg, topBox);
  const footL = el("span");
  footL.append(document.createTextNode("本月 "), el("b", "", bytes(st.month)),
    document.createTextNode(" · 今日 " + bytes(st.day)));
  const footR = el("span");
  footR.append(document.createTextNode("累计 "), el("b", "", bytes(st.total)));
  els.trafficFoot.replaceChildren(footL, footR);
}

function gaugeSvg(pctVal, valueText, name, color) {
  const r = 30, c = 2 * Math.PI * r;
  const svg = svgEl("svg", { viewBox: "0 0 84 118", class: "gauge-svg", role: "img", "aria-label": name + " " + valueText });
  svg.append(svgEl("circle", { cx: 42, cy: 42, r, class: "gauge-track" }),
    svgEl("circle", { cx: 42, cy: 42, r, class: "gauge-arc", stroke: color,
      "stroke-dasharray": c.toFixed(1),
      "stroke-dashoffset": (c * (1 - clamp(pctVal || 0, 0, 100) / 100)).toFixed(1),
      transform: "rotate(-90 42 42)" }),
    svgEl("text", { x: 42, y: 47, class: "gauge-val" }, valueText),
    svgEl("text", { x: 42, y: 94, class: "gauge-name" }, name));
  return svg;
}
function renderStatus(st) {
  els.statusTag.textContent = "健康总览";
  const total = st.nodes.length;
  const R = 62, C = 2 * Math.PI * R;
  const ring = svgEl("svg", { viewBox: "0 0 148 220", class: "ring-svg", role: "img",
    "aria-label": "设备状态：" + st.onlineCount + " / " + total + " 台在线" });
  const defs = svgEl("defs");
  const grad = svgEl("linearGradient", { id: "statusGrad" });
  grad.append(svgEl("stop", { offset: "0%", "stop-color": "var(--accent)" }),
    svgEl("stop", { offset: "100%", "stop-color": "var(--accent2)" }));
  defs.append(grad);
  ring.append(defs,
    svgEl("circle", { cx: 74, cy: 86, r: R, class: "ring-track" }),
    svgEl("circle", { cx: 74, cy: 86, r: R, class: "ring-arc", stroke: "url(#statusGrad)",
      "stroke-dasharray": C.toFixed(1),
      "stroke-dashoffset": (C * (1 - (total ? st.onlineCount / total : 0))).toFixed(1),
      transform: "rotate(-90 74 86)" }),
    svgEl("text", { x: 74, y: 88, class: "ring-val" }, st.onlineCount + "/" + total),
    svgEl("text", { x: 74, y: 112, class: "ring-label" }, "设备在线"));
  if (st.offline.length) {
    const first = st.offline[0];
    ring.append(svgEl("text", { x: 74, y: 182, class: "ring-warn" },
        "● " + shortName(first.name, 5) + " " + offlineShort(first) + (st.offline.length > 1 ? " 等" : "")),
      svgEl("text", { x: 74, y: 202, class: "ring-sub" }, "共 " + st.offline.length + " 台离线"));
  } else {
    ring.append(svgEl("text", { x: 74, y: 182, class: "ring-ok" }, "● 全部运行正常"),
      svgEl("text", { x: 74, y: 202, class: "ring-sub" }, "无离线设备"));
  }
  const gauges = el("div", "gauges");
  gauges.append(
    gaugeSvg(st.avgCpu, fmtPct(st.avgCpu), "CPU 使用率", "var(--accent)"),
    gaugeSvg(st.diskPct, fmtPct(st.diskPct), "硬盘容量", "var(--accent3)"),
    gaugeSvg(st.avgMem, fmtPct(st.avgMem), "平均内存", "var(--accent2)"),
    gaugeSvg(st.maxTemp, st.maxTemp == null ? "—" : Math.round(st.maxTemp) + "°C", "最高温度", "var(--warn)"),
  );
  const dash = el("div", "dash");
  dash.append(ring, gauges);
  els.statusStage.replaceChildren(dash);
  const footL = el("span");
  footL.append(document.createTextNode("最高 CPU "),
    el("b", "", st.busiestCpu ? fmtPct(st.busiestCpu.metrics.cpu) + " · " + shortName(st.busiestCpu.name, 7) : "—"));
  const footR = el("span");
  footR.append(document.createTextNode("硬盘 "),
    el("b", "", st.diskTotal > 0 ? bytes(st.diskUsed).replace(" ", "") + "/" + bytes(st.diskTotal) : "—"));
  els.statusFoot.replaceChildren(footL, footR);
}
function renderPanels() {
  const show = !!state.nodes;
  els.panels.hidden = !show;
  if (!show) return;
  const st = computeStats(scopedNodes(state.nodes));
  renderTopology(st);
  renderLocations(st);
  renderTraffic(st);
  renderStatus(st);
}
function renderFilters() {
  /* 多级分类菜单（不再左右分）：一行一级维度 tabs（全部 + 设备种类/设备位置/…），
     点维度展开其选项行；有子级的选项选中后展开下一级行（如家里→房间行），
     层级不限。选项台数按「其他维度已选条件」计数（分面计数口径，
     本维度已选不影响本维度各选项台数）。多维度同时选 = 交集；
     已选条件以可关闭 chips 汇总，点 × 取消单个、可全部清除；
     同维度单选一条路径，再点已选选项取消该维度。 */
  const nodes = state.nodes || [];
  const tree = buildCategoryTree(nodes);
  const dims = tree.roots.map((r) => r.name);
  for (const dim of Object.keys(state.catSel)) if (!dims.includes(dim)) delete state.catSel[dim];
  if (state.catOpen && !dims.includes(state.catOpen)) state.catOpen = null;
  els.catBar.hidden = !nodes.length || !dims.length;
  if (els.catBar.hidden) return; /* 数据未到时保留 URL 预选，不清条件 */

  const chipBtn = (label, count, on, dataset, onClick, extraCls) => {
    const b = el("button", "chip" + (extraCls ? " " + extraCls : "") + (on ? " is-on" : ""));
    b.type = "button";
    for (const [k, v] of Object.entries(dataset || {})) b.dataset[k] = v;
    b.setAttribute("aria-pressed", String(on));
    b.append(el("span", "", label));
    if (count != null) b.append(el("span", "chip-count", count));
    b.addEventListener("click", onClick);
    return b;
  };

  /* 一级维度 tabs */
  const anySel = Object.values(state.catSel).some(Boolean);
  const dimBtns = [chipBtn("全部", nodes.length, !anySel && !state.catOpen, { catDim: "all" }, () => {
    state.catSel = {}; state.catOpen = null; render();
  }, "cat-dim")];
  for (const root of tree.roots) {
    const sel = state.catSel[root.name];
    const label = root.name + (sel ? "：" + pathSegs(sel).slice(1).join(" · ") : "");
    dimBtns.push(chipBtn(label, null, state.catOpen === root.name || !!sel,
      { catDim: root.name }, () => {
        state.catOpen = state.catOpen === root.name ? null : root.name;
        render();
      }, "cat-dim" + (sel ? " has-sel" : "")));
  }
  els.catDims.replaceChildren(...dimBtns);

  /* 展开维度的选项行：逐级展开到已选路径的下一级 */
  const optionRows = [];
  if (state.catOpen) {
    const dim = state.catOpen;
    const base = scopedNodes(nodes, dim);
    let parentPath = dim;
    let depth = 1;
    while (true) {
      const levelNodes = tree.byPath.get(parentPath)?.children || [];
      if (!levelNodes.length) break;
      const row = el("div", "cat-row");
      row.style.paddingLeft = ((depth - 1) * 22) + "px";
      row.dataset.catLevel = String(depth);
      const sel = state.catSel[dim] || null;
      for (const opt of levelNodes) {
        if (!nodes.some((n) => nodeInPath(n, opt.path))) continue; /* 无设备的分类不显示 */
        const count = base.filter((n) => nodeInPath(n, opt.path)).length;
        const on = sel === opt.path;
        const ancestor = sel && pathIn(sel, opt.path) && !on;
        row.append(chipBtn(opt.name + (opt.children.length ? " ›" : ""), count, on || ancestor,
          { catPath: opt.path }, () => {
            if (state.catSel[dim] === opt.path) delete state.catSel[dim];
            else state.catSel[dim] = opt.path;
            render();
          }, "cat-opt" + (ancestor ? " is-ancestor" : "")));
      }
      optionRows.push(row);
      /* 已选路径在本行或更深、且该节点还有子级时，展开下一级行；
         选到叶子（书房）时保留其所在行，方便改选/取消 */
      if (!sel || pathSegs(sel).length < depth + 1) break;
      const nextParent = pathSegs(sel).slice(0, depth + 1).join("/");
      if (!tree.byPath.get(nextParent)?.children.length) break;
      parentPath = nextParent;
      depth += 1;
    }
  }
  els.catOptions.replaceChildren(...optionRows);
  els.catOptions.hidden = !optionRows.length;

  /* 已选条件汇总 chips */
  const selEntries = Object.entries(state.catSel).filter(([, v]) => v);
  els.catSelected.hidden = !selEntries.length;
  if (selEntries.length) {
    const items = [el("span", "cat-sel-label", "已选")];
    for (const [dim, path] of selEntries) {
      const c = el("button", "chip cat-sel-chip");
      c.type = "button";
      c.dataset.catClear = dim;
      c.setAttribute("aria-label", "取消分类条件 " + dim + " " + pathSegs(path).slice(1).join(" "));
      c.append(el("span", "", dim + "：" + pathSegs(path).slice(1).join(" · ")), el("span", "cat-x", "×"));
      c.addEventListener("click", () => { delete state.catSel[dim]; render(); });
      items.push(c);
    }
    const clear = el("button", "chip cat-clear-all", "全部清除");
    clear.type = "button";
    clear.addEventListener("click", () => { state.catSel = {}; render(); });
    items.push(clear);
    els.catSelected.replaceChildren(...items);
  }
}
function visibleNodes() {
  let nodes = scopedNodes(state.nodes || []);
  if (state.status === "online") nodes = nodes.filter((n) => n.online);
  if (state.status === "offline") nodes = nodes.filter((n) => !n.online);
  const q = state.search.trim().toLowerCase();
  if (q) nodes = nodes.filter((n) => [n.name, n.group, locationOf(n), locationLabel(locationOf(n)),
    ...(n.categories || []), ...(n.categories || []).map((p) => pathSegs(p).join(" ")),
    n.os, n.arch, n.cpu_name, n.remark]
    .map(str).join(" ").toLowerCase().includes(q));
  const m = (n) => n.metrics;
  const by = {
    name: (a, b) => str(a.name).localeCompare(str(b.name), "zh-CN"),
    cpu: (a, b) => (m(b)?.cpu ?? -1) - (m(a)?.cpu ?? -1),
    mem: (a, b) => (pct(m(b)?.mem_used, m(b)?.mem_total) ?? -1) - (pct(m(a)?.mem_used, m(a)?.mem_total) ?? -1),
    disk: (a, b) => (pct(m(b)?.disk_used, m(b)?.disk_total) ?? -1) - (pct(m(a)?.disk_used, m(a)?.disk_total) ?? -1),
    traffic: (a, b) => monthUsed(b) - monthUsed(a),
    rate: (a, b) => ((m(b)?.net_rx || 0) + (m(b)?.net_tx || 0)) - ((m(a)?.net_rx || 0) + (m(a)?.net_tx || 0)),
  };
  if (by[state.sort]) nodes = nodes.slice().sort(by[state.sort]);
  return nodes;
}
function meter(label, percent, valueText) {
  const row = el("div", "meter");
  const bar = el("div", "bar");
  bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", label + "占用");
  if (percent != null) { bar.setAttribute("aria-valuenow", String(Math.round(clamp(percent, 0, 100)))); bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100"); }
  const fill = el("i", percent != null && percent >= 90 ? "hot" : "");
  fill.style.width = (percent == null ? 0 : clamp(percent, 0, 100)) + "%";
  bar.append(fill);
  row.append(el("span", "mk", label), bar, el("span", "mv", valueText));
  return row;
}
function kv(k, v) {
  const d = el("div", "kv");
  d.append(el("span", "k", k), el("span", "v", v));
  return d;
}
function nodeCard(n) {
  const card = el("button", "card glass" + (n.online ? "" : " is-offline"));
  card.type = "button";
  card.dataset.nodeId = String(n.id);
  card.setAttribute("aria-label", "查看设备 " + str(n.name) + " 详情");
  const m = n.metrics;
  const top = el("div", "card-top");
  top.append(el("span", "status-dot " + (n.online ? "on" : "off")));
  const titleBox = el("div");
  titleBox.append(el("div", "card-name", str(n.name) || "未命名设备"));
  const sub = [locationLabel(locationOf(n)), str(n.group), [str(n.os), str(n.arch)].filter(Boolean).join(" · ")].filter(Boolean).join("  ·  ");
  if (sub) titleBox.append(el("div", "card-sub", sub));
  top.append(titleBox, el("span", "badge " + (n.online ? "badge-on" : "badge-off"), n.online ? (m ? "在线" : "连接中") : "离线"));
  card.append(top);
  if (str(n.remark)) card.append(el("div", "remark", n.remark));

  const meters = el("div", "meters");
  if (m) {
    meters.append(
      meter("CPU", m.cpu, fmtPct(m.cpu)),
      meter("内存", pct(m.mem_used, m.mem_total), fmtPct(pct(m.mem_used, m.mem_total)) + " · " + bytes(m.mem_used) + "/" + bytes(m.mem_total)),
      meter("磁盘", pct(m.disk_used, m.disk_total), fmtPct(pct(m.disk_used, m.disk_total)) + " · " + bytes(m.disk_used) + "/" + bytes(m.disk_total)),
    );
  } else {
    meters.append(meter("CPU", null, "—"), meter("内存", null, "—"), meter("磁盘", null, "—"));
  }
  card.append(meters);

  const grid = el("div", "kv-grid");
  if (m) {
    grid.append(
      kv("下行", "↓ " + rate(m.net_rx)), kv("上行", "↑ " + rate(m.net_tx)),
      kv("负载", m.load.map((v) => v.toFixed(2)).join(" / ")), kv("运行", duration(m.uptime)),
      kv("容器", num(n.containers) != null ? n.containers + " 个" : "—"),
      kv("温度", num(n.temp) != null ? Math.round(n.temp) + " °C" : "—"),
    );
  } else {
    grid.append(kv("状态", n.online ? "等待首次上报" : offlineLabel(n)), kv("累计流量", bytes(totalTraffic(n))));
  }
  card.append(grid);

  const foot = el("div", "card-foot");
  const cpuInfo = [str(n.cpu_name).replace(/\((R|TM)\)/gi, "").trim(), num(n.cpu_cores) ? n.cpu_cores + " 核" : ""].filter(Boolean).join(" · ");
  if (cpuInfo) foot.append(el("span", "", cpuInfo));
  if (!n.online) foot.append(el("span", "bad-text", offlineLabel(n)));
  const url = deviceUrl(n);
  if (url) {
    const a = el("a", "access-btn", "访问设备 ↗");
    a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer";
    a.title = url;
    a.addEventListener("click", (e) => e.stopPropagation());
    foot.append(a);
  }
  if (foot.childNodes.length) card.append(foot);
  card.addEventListener("click", () => openDetail(n.id));
  return card;
}
function render() {
  applyMode();
  document.documentElement.dataset.accent = ["aurora","emerald","violet","amber","rose"].includes(state.config.accent) ? state.config.accent : "aurora";
  const site = str(CFG.siteName) || "Smart Device Panel · 智能设备管理面板";
  els.siteName.textContent = site;
  document.title = site;
  els.siteSub.textContent = DEMO ? "演示模式" : (str(CFG.siteSub) || "Beszel 家庭设备");
  els.demoBanner.hidden = !DEMO;
  els.notice.hidden = !str(state.config.notice).trim();
  if (!els.notice.hidden) els.notice.textContent = state.config.notice;
  els.footerText.textContent = str(state.config.footer);
  els.footerText.hidden = !str(state.config.footer);

  renderFilters();
  renderPanels();
  if (!state.nodes) {
    els.resultMeta.textContent = state.error ? "" : "正在加载设备…";
    els.empty.hidden = true;
    return;
  }
  const nodes = visibleNodes();
  const focusedId = document.activeElement?.dataset?.nodeId;
  els.grid.replaceChildren(...nodes.map(nodeCard));
  if (focusedId) els.grid.querySelector('[data-node-id="' + CSS.escape(focusedId) + '"]')?.focus({ preventScroll: true });
  const selText = Object.entries(state.catSel).filter(([, v]) => v)
    .map(([dim, path]) => dim + "「" + pathSegs(path).slice(1).join(" · ") + "」").join(" + ");
  els.resultMeta.textContent = "共 " + state.nodes.length + " 台 · 当前显示 " + nodes.length + " 台"
    + (selText ? " · 分类 " + selText : "");
  els.empty.hidden = nodes.length > 0;
  if (!nodes.length) {
    if (!state.nodes.length) { els.emptyTitle.textContent = "暂无设备"; els.emptyText.textContent = "Beszel 里还没有设备，或当前账号没有被分享任何设备。在 Beszel 后台添加 Agent 后，这里会自动出现。"; }
    else { els.emptyTitle.textContent = "没有符合条件的设备"; els.emptyText.textContent = "换个关键词，或清除状态 / 分类筛选再试。"; }
  }
}

/* ---------- 详情与 Canvas 曲线 ---------- */
/* 白天浅底上曲线色加深，保证对比度 */
const palette = () => document.documentElement.dataset.mode === "light"
  ? ["#0284c7", "#c026d3", "#059669", "#d97706", "#6366f1", "#e11d48"]
  : ["#22d3ee", "#e879f9", "#34d399", "#fbbf24", "#818cf8", "#fb7185"];
function historyWindows() {
  return [1, 6, 24, 168, 720].map((hours) => ({
    hours, label: hours < 24 ? hours + " 小时" : (hours / 24) + " 天",
  }));
}
function drawChart(canvas, series, yFmt, fixedMax) {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);
  const muted = getComputedStyle(document.documentElement).getPropertyValue("--muted").trim() || "#888";
  const padL = 58, padR = 10, padT = 10, padB = 24;
  const iw = w - padL - padR, ih = h - padT - padB;
  const all = series.flatMap((s) => s.points);
  const xs = all.map((p) => p.x), ys = all.map((p) => p.y).filter((v) => num(v) != null);
  ctx.font = "11px " + getComputedStyle(document.body).fontFamily;
  if (!xs.length || !ys.length) {
    ctx.fillStyle = muted; ctx.textAlign = "center";
    ctx.fillText("这段时间没有数据", w / 2, h / 2);
    return;
  }
  const x0 = Math.min(...xs), x1 = Math.max(...xs) === x0 ? x0 + 1 : Math.max(...xs);
  let yMax = fixedMax || Math.max(...ys) * 1.15 || 1;
  if (!fixedMax && yMax <= 0) yMax = 1;
  ctx.strokeStyle = "rgba(140,150,190,.28)"; ctx.fillStyle = muted; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = padT + ih - ih * i / 4;
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.textAlign = "right"; ctx.fillText(yFmt(yMax * i / 4), padL - 7, y + 4);
  }
  ctx.textAlign = "center";
  const fmtT = (t) => {
    const d = new Date(t);
    return x1 - x0 > 36 * 3600e3
      ? (d.getMonth() + 1) + "/" + d.getDate()
      : String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  };
  for (let i = 0; i <= 3; i++) {
    const t = x0 + (x1 - x0) * i / 3;
    ctx.fillText(fmtT(t), padL + iw * i / 3, h - 7);
  }
  for (const s of series) {
    ctx.strokeStyle = s.color; ctx.lineWidth = 1.8; ctx.lineJoin = "round";
    ctx.beginPath();
    let pen = false;
    for (const p of s.points) {
      if (num(p.y) == null) { pen = false; continue; }
      const x = padL + (p.x - x0) / (x1 - x0) * iw;
      const y = padT + ih - clamp(p.y / yMax, 0, 1) * ih;
      if (!pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
    /* 面积填充（仅第一条，避免糊成一团） */
    if (s === series[0] && series.length <= 2) {
      ctx.lineTo(padL + iw, padT + ih); ctx.lineTo(padL, padT + ih); ctx.closePath();
      ctx.fillStyle = s.color + "22"; ctx.fill();
    }
  }
}
function chartBox(title, series, yFmt, fixedMax, note) {
  const box = el("div", "chart-box");
  box.append(el("h3", "", title));
  const legend = el("div", "chart-legend");
  for (const s of series) {
    const item = el("span");
    const sw = el("span", "sw"); sw.style.background = s.color;
    item.append(sw, document.createTextNode(s.name + (s.suffix ? " · " + s.suffix : "")));
    legend.append(item);
  }
  box.append(legend);
  const canvas = el("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", title + "历史曲线：" + series.map((s) => s.name).join("、"));
  box.append(canvas);
  if (note) box.append(el("p", "chart-note", note));
  requestAnimationFrame(() => drawChart(canvas, series, yFmt, fixedMax));
  return box;
}
function detailCells(n) {
  const m = n.metrics;
  const cells = [];
  const add = (k, v) => { if (v !== "" && v != null) cells.push([k, v]); };
  add("状态", n.online ? (m ? "在线" : "已连接，等待上报") : offlineLabel(n));
  add("位置", locationLabel(locationOf(n)));
  add("分类", (n.categories || []).map((p) => pathSegs(p).join(" · ")).join("；"));
  add("系统", [str(n.os), str(n.arch)].filter(Boolean).join(" · "));
  add("内核", str(n.kernel));
  add("CPU", [str(n.cpu_name), num(n.cpu_cores) ? n.cpu_cores + " 核" : ""].filter(Boolean).join(" · "));
  if (m) {
    add("CPU 占用", fmtPct(m.cpu));
    add("负载 1/5/15 分", m.load.map((v) => v.toFixed(2)).join(" / "));
    add("内存", bytes(m.mem_used) + " / " + bytes(m.mem_total) + "（" + fmtPct(pct(m.mem_used, m.mem_total)) + "）");
    if (m.swap_total > 0) add("Swap", bytes(m.swap_used) + " / " + bytes(m.swap_total));
    add("磁盘", bytes(m.disk_used) + " / " + bytes(m.disk_total) + "（" + fmtPct(pct(m.disk_used, m.disk_total)) + "）");
    add("实时速率", "↓ " + rate(m.net_rx) + "  ↑ " + rate(m.net_tx));
    if (num(n.containers) != null) add("Docker 容器", n.containers + " 个");
    if (num(n.temp) != null) add("温度", Math.round(n.temp) + " °C");
    add("运行时间", duration(m.uptime));
  }
  add("今日流量", bytes(dayTraffic(n)));
  add("本月流量", bytes(monthUsed(n)));
  add("累计流量", bytes(totalTraffic(n)));
  add("Agent 版本", str(n.agent_version));
  add("备注", str(n.remark));
  const grid = el("div", "detail-grid");
  for (const [k, v] of cells) {
    const c = el("div", "dcell");
    c.append(el("div", "k", k), el("div", "v", v));
    grid.append(c);
  }
  return grid;
}
async function loadDetailHistory(n) {
  const body = els.detailBody;
  const old = body.querySelector(".history");
  if (old) old.remove();
  const wrap = el("div", "history");
  wrap.append(el("p", "chart-note", "正在加载历史曲线…"));
  body.append(wrap);
  try {
    const hours = state.detailHours;
    const h = DEMO ? demoHistory(n, hours) : await loadDetailHistoryBeszel(n, hours);
    if (state.detailId !== n.id || !els.detail.open) return;
    wrap.replaceChildren();
    const rows = Array.isArray(h.metrics) ? h.metrics : [];
    wrap.append(
      chartBox("CPU 与内存", [
        { name: "CPU", color: palette()[0], points: rows.map((r) => ({ x: r.ts * 1000, y: num(r.cpu) })) },
        { name: "内存", color: palette()[1], points: rows.map((r) => ({ x: r.ts * 1000, y: num(r.mem_pct) })) },
        { name: "磁盘", color: palette()[2], points: rows.map((r) => ({ x: r.ts * 1000, y: num(r.disk_pct) })) },
      ], (v) => Math.round(v) + "%", 100),
      chartBox("网络速率", [
        { name: "下行", color: palette()[0], points: rows.map((r) => ({ x: r.ts * 1000, y: num(r.net_rx) })) },
        { name: "上行", color: palette()[3], points: rows.map((r) => ({ x: r.ts * 1000, y: num(r.net_tx) })) },
      ], (v) => bytes(v) + "/s"),
    );
    if (DEMO) wrap.append(el("p", "chart-note", "演示数据：以上曲线由本地模拟生成。"));
  } catch (e) {
    if (state.detailId !== n.id) return;
    wrap.replaceChildren(el("p", "chart-note", "历史曲线加载失败：" + (e.message || e)));
  }
}
function openDetail(id) {
  const n = (state.nodes || []).find((x) => String(x.id) === String(id));
  if (!n) return;
  state.detailId = n.id;
  els.detailTitle.textContent = str(n.name) || "设备详情";
  els.detailSub.textContent = [locationLabel(locationOf(n)), str(n.group), n.online ? "在线" : offlineLabel(n)].filter(Boolean).join("  ·  ");
  els.detailBody.replaceChildren(detailCells(n));

  /* 分类设置（菜单化，存服务端） */
  const catRow = el("div", "access-row");
  catRow.append(el("span", "lbl", "分类设置"));
  const seg = (dim, idx) => { const p = (n.categories || []).find((x) => pathSegs(x)[0] === dim); return p ? (pathSegs(p)[idx] || "") : ""; };
  const mkField = (label, value, options) => {
    const wrap = el("label", "cat-field");
    wrap.append(el("span", "", label));
    const input = el("input", "access-input");
    input.value = value;
    const list = el("datalist"); list.id = "dl-" + label + "-" + n.id;
    options.forEach((o) => { const op = el("option"); op.value = o; list.append(op); });
    input.setAttribute("list", list.id);
    wrap.append(input, list);
    catRow.append(wrap);
    return input;
  };
  const fKind = mkField("种类", seg("设备种类", 1), ["NAS", "电脑", "服务器", "网络", "手机", "平板"]);
  const fPlace = mkField("位置", seg("设备位置", 1) === "未分类" ? "" : seg("设备位置", 1), ["家里", "单位", "其他"]);
  const fRoom = mkField("房间", seg("设备位置", 2), ["客厅", "书房", "主卧", "地下室", "弱电箱", "办公室", "机房"]);
  const fConn = mkField("连接", seg("连接方式", 1), ["有线", "无线"]);
  const catSave = el("button", "chip", "保存分类");
  catSave.type = "button";
  catSave.addEventListener("click", () => {
    const cats = [];
    if (fKind.value.trim()) cats.push("设备种类/" + fKind.value.trim());
    const loc = [fPlace.value.trim(), fRoom.value.trim()].filter(Boolean).join("/");
    cats.push("设备位置/" + (loc || "未分类"));
    if (fConn.value.trim()) cats.push("连接方式/" + fConn.value.trim());
    const map = savedCategories();
    map[str(n.name)] = cats;
    localStorage.setItem(SHORT + ":deviceCategories", JSON.stringify(map));
    pushSettingsToServer({ deviceCategories: map });
    n.categories = cats;
    deriveGroupLocation(n);
    render();
    catSave.textContent = "已保存 ✓";
  });
  catRow.append(catSave);
  els.detailBody.append(catRow);
  const acc = el("div", "access-row");
  acc.append(el("span", "lbl", "访问地址"));
  const accInput = el("input", "access-input");
  accInput.type = "url"; accInput.placeholder = "如 192.168.1.10:5666（留空则无访问按钮）";
  accInput.value = deviceUrl(n);
  const accSave = el("button", "chip", "保存");
  accSave.type = "button";
  const accOpen = el("button", "chip", "访问设备 ↗");
  accOpen.type = "button";
  accOpen.hidden = !deviceUrl(n);
  accOpen.addEventListener("click", () => { const u = normalizeUrl(accInput.value); if (u) window.open(u, "_blank", "noopener"); });
  accSave.addEventListener("click", () => {
    const raw = accInput.value.trim();
    const u = normalizeUrl(raw);
    if (raw && !u) { accInput.focus(); accInput.setCustomValidity("请输入有效的 http/https 地址"); accInput.reportValidity(); return; }
    accInput.setCustomValidity("");
    const map = accessUrls();
    if (u) map[str(n.name)] = u; else delete map[str(n.name)];
    localStorage.setItem(SHORT + ":accessUrls", JSON.stringify(map)); pushSettingsToServer({ accessUrls: map });
    accInput.value = u;
    accOpen.hidden = !u;
    render();
  });
  acc.append(accInput, accSave, accOpen);
  els.detailBody.append(acc);
  const range = el("div", "range-row");
  range.append(el("span", "lbl", "历史范围"));
  for (const w of historyWindows()) {
    const b = el("button", "chip" + (state.detailHours === w.hours ? " is-on" : ""), w.label);
    b.type = "button";
    b.addEventListener("click", () => { state.detailHours = w.hours; openDetail(id); });
    range.append(b);
  }
  els.detailBody.append(range);
  if (!els.detail.open) els.detail.showModal();
  loadDetailHistory(n);
}
els.detailClose.addEventListener("click", () => els.detail.close());
els.detail.addEventListener("click", (e) => { if (e.target === els.detail) els.detail.close(); });
els.detail.addEventListener("close", () => { state.detailId = null; });

/* ---------- 演示模式（未配置/未登录自动进入，界面明确标注） ----------
   演示设备交叉分类：种类 + 位置（家里房间/单位办公室/其他）+ 连接方式，
   一台同时挂三个维度。 */
const GiB = 1024 ** 3;
function demoDevice(id, name, group, os, kernel, arch, cpuName, cores, memGiB, diskGiB, seed, extra) {
  const m = {
    uptime: 86400 * (2 + seed * 6) + 3600 * seed, cpu: 10 + seed * 5,
    load: [0.3 + seed * 0.18, 0.28 + seed * 0.14, 0.25 + seed * 0.1],
    mem_total: memGiB * GiB, mem_used: memGiB * GiB * (0.32 + seed * 0.06),
    swap_total: 2 * GiB, swap_used: GiB * 0.1,
    disk_total: diskGiB * GiB, disk_used: diskGiB * GiB * (0.28 + seed * 0.07),
    net_rx: (1.5 + seed * 2.8) * 1024 ** 2, net_tx: (0.8 + seed * 1.5) * 1024 ** 2,
  };
  return deriveGroupLocation({
    id, name, group, location: "家里", categories: [],
    os, kernel, arch, cpu_name: cpuName, cpu_cores: cores,
    containers: null, temp: null, online: true, offline_ago: null,
    agent_version: "demo", remark: "",
    month_rx: (30 + seed * 42) * GiB, month_tx: (22 + seed * 33) * GiB,
    day_rx: (1.6 + seed * 0.7) * GiB, day_tx: (1.1 + seed * 0.5) * GiB,
    total_rx: (420 + seed * 510) * GiB, total_tx: (310 + seed * 390) * GiB,
    metrics: m, _seed: seed, ...extra,
  });
}
function demoFleet() {
  return [
    demoDevice("demo-fnnas", "飞牛 NAS", "NAS", "fnOS", "6.12.18", "x86_64", "Intel N100", 4, 16, 12000, 1,
      { categories: ["设备种类/NAS", "设备位置/家里/客厅", "连接方式/有线"], containers: 14, temp: 42, remark: "Hub 与影音库", url: "http://192.168.1.10:5666" }),
    demoDevice("demo-dxp", "绿联 DXP4800", "NAS", "UGOS Pro", "6.1.0", "x86_64", "Intel N100", 4, 8, 8000, 2,
      { categories: ["设备种类/NAS", "设备位置/家里/地下室", "连接方式/有线"], containers: 6, temp: 45, url: "http://192.168.1.11:9999" }),
    demoDevice("demo-win", "Windows 台式机", "电脑", "Windows 11", "10.0.26100", "x86_64", "AMD Ryzen 7 7800X3D", 8, 32, 2000, 3,
      { categories: ["设备种类/电脑", "设备位置/家里/书房", "连接方式/有线"], temp: 58 }),
    demoDevice("demo-mac", "MacBook Pro", "电脑", "macOS 15", "24.2.0", "arm64", "Apple M3 Pro", 11, 18, 512, 4,
      { categories: ["设备种类/电脑", "设备位置/家里/书房", "连接方式/无线"], temp: 51 }),
    demoDevice("demo-debian", "Debian 服务器", "服务器", "Debian 12", "6.1.0-28", "x86_64", "Intel i5-12400", 6, 32, 4000, 5,
      { categories: ["设备种类/服务器", "设备位置/单位/办公室", "连接方式/有线"], containers: 22, temp: 47, remark: "单位服务都在这", url: "http://192.168.2.10:9090" }),
    demoDevice("demo-openwrt", "OpenWrt 路由器", "网络", "OpenWrt 24.10", "6.6.73", "aarch64", "MediaTek MT7986", 4, 1, 8, 6,
      { categories: ["设备种类/网络", "设备位置/家里/弱电箱", "连接方式/有线"], temp: 55, url: "http://192.168.1.1" }),
    demoDevice("demo-old", "旧笔记本（离线示例）", "电脑", "Windows 10", "10.0.19045", "x86_64", "Intel i5-8265U", 4, 8, 256, 7,
      { categories: ["设备种类/电脑", "设备位置/其他", "连接方式/无线"], online: false, metrics: null, offline_ago: 5400 }),
  ];
}
function demoTick() {
  const t = Date.now() / 1000;
  for (const n of state.nodes || []) {
    if (!n.metrics) continue;
    const sd = n._seed || 1;
    n.metrics.cpu = clamp(24 + 18 * Math.sin(t / 17 + sd * 1.7) + 7 * Math.sin(t / 5 + sd), 2, 96);
    n.metrics.net_rx = Math.max(0.15, 5 + 4.5 * Math.sin(t / 11 + sd * 2.3)) * 1024 ** 2 * (0.5 + sd * 0.22);
    n.metrics.net_tx = Math.max(0.08, 3 + 2.6 * Math.sin(t / 13 + sd)) * 1024 ** 2 * (0.5 + sd * 0.18);
    n.metrics.mem_used = n.metrics.mem_total * clamp(0.46 + 0.11 * Math.sin(t / 47 + sd), 0.1, 0.95);
    n.metrics.uptime += 2;
    n.metrics.load = n.metrics.load.map((v, i) => Math.max(0.02, v + Math.sin(t / 19 + sd + i) * 0.03));
    if (num(n.temp) != null) n.temp = clamp(n.temp + Math.sin(t / 23 + sd) * 0.4, 35, 75);
  }
  pushTrafficSample();
  render();
}
function demoHistory(n, hours) {
  const points = Math.min(360, Math.max(180, hours * 6));
  const now = Math.floor(Date.now() / 1000);
  const span = hours * 3600;
  const sd = n._seed || 1;
  const metrics = [];
  for (let i = 0; i < points; i++) {
    const ts = now - span + Math.floor(span * i / (points - 1));
    const ph = i / points * Math.PI * 6 + sd;
    metrics.push({
      ts, cpu: clamp(28 + 20 * Math.sin(ph) + 6 * Math.sin(ph * 3.1), 1, 98),
      mem_pct: clamp(48 + 12 * Math.sin(ph * 0.6), 5, 95),
      disk_pct: 40 + sd * 4,
      net_rx: Math.max(0.1, 6 + 5 * Math.sin(ph * 1.3)) * 1024 ** 2,
      net_tx: Math.max(0.1, 3.5 + 3 * Math.cos(ph * 1.1)) * 1024 ** 2,
    });
  }
  return { metrics };
}

/* ---------- 实时连接：Beszel 轮询（5 秒）/ 演示 tick ---------- */
let pollTimer = null, demoTimer = null;
function receive(list) {
  state.nodes = list;
  pushTrafficSample();
  showError(null);
  setConn("ok", DEMO ? "演示数据" : "实时连接");
  render();
}
async function fetchNodes() {
  if (DEMO) return;
  try {
    receive(await fetchBeszelNodes());
  } catch (e) {
    setConn("bad", "连接中断");
    showError(e.message + (state.nodes ? "（下方为上次成功获取的数据）" : ""));
    if (e.status === 400 || e.status === 401) openLogin();
  }
}
function startLive() {
  stopLive();
  if (DEMO) {
    state.nodes = demoFleet();
    trafficHistory.length = 0;
    /* 预填约 2 分钟演示波形，避免首屏只有一条直线 */
    for (let i = 59; i >= 0; i--) {
      const rates = {};
      for (const n of state.nodes) {
        const sd = n._seed || 1;
        rates[n.id] = n.metrics ? [
          Math.max(0.15, 5 + 4.5 * Math.sin(-i / 5.5 + sd * 2.3)) * 1024 ** 2 * (0.5 + sd * 0.22),
          Math.max(0.08, 3 + 2.6 * Math.sin(-i / 6.5 + sd)) * 1024 ** 2 * (0.5 + sd * 0.18),
        ] : [0, 0];
      }
      trafficHistory.push({ t: Date.now() - i * 2000, rates });
    }
    setConn("ok", "演示数据");
    render();
    demoTimer = setInterval(() => { if (!document.hidden) demoTick(); }, 2000);
  } else {
    fetchNodes();
    pollTimer = setInterval(() => { if (!document.hidden) fetchNodes(); }, 5000);
  }
  updateLoginBtn();
}
function stopLive() {
  clearInterval(pollTimer); clearInterval(demoTimer);
  pollTimer = demoTimer = null;
}
els.retryBtn.addEventListener("click", () => { if (DEMO) openLogin(); else fetchNodes(); });

/* ---------- 登录 ---------- */
function updateLoginBtn() {
  els.loginBtn.textContent = DEMO ? "登录 Beszel" : "已登录 · 退出";
  els.logoutBtn.hidden = DEMO;
}
function openLogin() {
  if (!BESZEL_URL) {
    showError("尚未配置 Beszel Hub 地址：点顶栏「账号」填写 Beszel 地址，或在 config.js 里填写 beszelUrl。当前为演示模式。");
    return;
  }
  els.loginError.hidden = true;
  if (!els.login.open) els.login.showModal();
}
els.loginBtn.addEventListener("click", () => {
  if (!DEMO) { /* 已登录：退出回演示 */
    localStorage.removeItem(SHORT + ":token");
    DEMO = true;
    startLive();
    return;
  }
  openLogin();
});
els.loginClose.addEventListener("click", () => els.login.close());
els.login.addEventListener("click", (e) => { if (e.target === els.login) els.login.close(); });
els.logoutBtn.addEventListener("click", () => {
  localStorage.removeItem(SHORT + ":token");
  DEMO = true;
  els.login.close();
  startLive();
});
els.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.loginError.hidden = true;
  try {
    await beszelLogin(els.loginEmail.value.trim(), els.loginPassword.value);
    els.loginPassword.value = "";
    DEMO = false;
    els.login.close();
    startLive();
  } catch (err) {
    els.loginError.textContent = err.message || "登录失败";
    els.loginError.hidden = false;
  }
});

/* ---------- 工具栏事件 ---------- */
els.search.addEventListener("input", () => { state.search = els.search.value; render(); });
document.querySelectorAll("[data-status]").forEach((b) => {
  b.addEventListener("click", () => {
    state.status = b.dataset.status;
    document.querySelectorAll("[data-status]").forEach((x) => {
      x.classList.toggle("is-on", x === b);
      x.setAttribute("aria-pressed", String(x === b));
    });
    render();
  });
});
if ([...els.sort.options].some((o) => o.value === state.sort)) els.sort.value = state.sort;
els.sort.addEventListener("change", () => {
  state.sort = els.sort.value;
  localStorage.setItem(SHORT + ":sort", state.sort);
  render();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || "")
      && !els.detail.open && !els.login.open) {
    e.preventDefault();
    els.search.focus();
  }
});

/* ---------- 位置框界面设置 ----------
   标题旁 ⚙ 打开：选显示层级（大类或某大类下的房间等任意分类路径）、
   勾选显示哪几个分区、改框标题；保存到 localStorage 立即生效，
   config.locationPanel 只作默认值，「恢复默认」清除本机设置。 */
let panelDraft = null;
function panelSourceOptions(tree) {
  /* 所有带子级的分类路径都可作显示层级 */
  const out = [];
  const walk = (node) => {
    if (node.children.length) out.push(node);
    node.children.forEach(walk);
  };
  tree.roots.forEach(walk);
  return out;
}
function renderPanelSettings() {
  /* 只同步设备实际设置的自定义分类，不显示 config 预置项 */
  const tree = buildCategoryTree(state.nodes || [], false);
  const sources = panelSourceOptions(tree);
  if (!sources.some((n) => n.path === panelDraft.source)) {
    panelDraft.source = sources[0]?.path || "设备位置";
    panelDraft.include = null;
  }
  els.panelSourceList.replaceChildren(...sources.map((node) => {
    const label = el("label", "panel-source-item" + (panelDraft.source === node.path ? " is-on" : ""));
    const radio = el("input");
    radio.type = "radio"; radio.name = "panelSource"; radio.value = node.path;
    radio.checked = panelDraft.source === node.path;
    radio.addEventListener("change", () => {
      panelDraft.source = node.path;
      panelDraft.include = null; /* 换层级默认全部分区都显示 */
      renderPanelSettings();
    });
    const kids = node.children.map((c) => c.name).join(" / ");
    const text = el("span");
    text.append(el("b", "", pathSegs(node.path).join(" · ")),
      el("small", "", "显示：" + kids));
    label.append(radio, text);
    return label;
  }));
  const srcNode = tree.byPath.get(panelDraft.source);
  const kids = srcNode ? srcNode.children : [];
  els.panelIncludeList.replaceChildren(...kids.map((kid) => {
    const checked = !panelDraft.include || panelDraft.include.includes(kid.name);
    const label = el("label", "panel-include-item" + (checked ? " is-on" : ""));
    const box = el("input");
    box.type = "checkbox"; box.value = kid.name; box.checked = checked;
    box.addEventListener("change", () => {
      const all = kids.map((k) => k.name);
      const cur = panelDraft.include ? [...panelDraft.include] : [...all];
      panelDraft.include = box.checked
        ? all.filter((x) => cur.includes(x) || x === kid.name)
        : cur.filter((x) => x !== kid.name);
      if (panelDraft.include.length === all.length) panelDraft.include = null;
      renderPanelSettings();
    });
    label.append(box, el("span", "", kid.name));
    return label;
  }));
  els.panelTitleInput.value = panelDraft.title || "";
}
function openPanelSettings() {
  const cur = panelConfig();
  panelDraft = { source: cur.source, include: cur.include ? [...cur.include] : null, title: cur.title };
  renderPanelSettings();
  if (!els.panelSettings.open) els.panelSettings.showModal();
}
els.locSettingsBtn.addEventListener("click", openPanelSettings);
els.panelSettingsClose.addEventListener("click", () => els.panelSettings.close());
els.panelSettings.addEventListener("click", (e) => { if (e.target === els.panelSettings) els.panelSettings.close(); });
els.panelSettingsSave.addEventListener("click", () => {
  const title = els.panelTitleInput.value.trim();
  const panelSaved = {
    source: panelDraft.source,
    include: panelDraft.include && panelDraft.include.length ? panelDraft.include : null,
    title: title || undefined,
  };
  localStorage.setItem(SHORT + ":panel", JSON.stringify(panelSaved));
  pushSettingsToServer({ panel: panelSaved });
  els.panelSettings.close();
  render();
});
els.panelSettingsReset.addEventListener("click", () => {
  localStorage.removeItem(SHORT + ":panel");
  pushSettingsToServer({ panel: null });
  const cfg = (CFG.locationPanel && typeof CFG.locationPanel === "object") ? CFG.locationPanel : {};
  panelDraft = {
    source: normPath(cfg.source || "设备位置"),
    include: Array.isArray(cfg.include) ? [...cfg.include] : null,
    title: str(cfg.title) || "位置分布",
  };
  renderPanelSettings();
  render();
});

/* ---------- 主题账号（服务端版） ---------- */

/* 新手向导：选 Beszel 位置 -> 测试连接 -> 保存 -> 登录 */
const WZ_PRESETS = {
  same: { label: "反代路径", value: "/beszel", hint: "和面板同域名，路径与反代规则一致即可。" },
  domain: { label: "Beszel 域名", value: "https://beszel.example.com", hint: "填 Beszel 自己的完整域名。" },
  lan: { label: "局域网地址", value: "http://192.168.1.10:8090", hint: "填 Beszel 所在设备的局域网 IP 和端口。" },
};
document.querySelectorAll('input[name="wzMode"]').forEach((r) => r.addEventListener("change", () => {
  const preset = WZ_PRESETS[r.value];
  els.wzInputLabel.firstChild.textContent = preset.label;
  els.wzInput.value = preset.value;
  els.wzMsg.textContent = preset.hint;
  els.wzSave.hidden = true;
}));
els.wzTest.addEventListener("click", async () => {
  const url = els.wzInput.value.trim().replace(/\/+$/, "");
  if (!url) { els.wzMsg.textContent = "先填地址。"; return; }
  els.wzMsg.textContent = "正在测试连接…";
  els.wzSave.hidden = true;
  try {
    const res = await fetch(url + "/api/health");
    if (!res.ok) throw new Error("status " + res.status);
    els.wzMsg.textContent = "连接成功！这是你的 Beszel Hub。";
    els.wzSave.hidden = false;
  } catch {
    els.wzMsg.textContent = "连不上。检查：Beszel 是否已启动、地址/路径是否与反代一致、浏览器能否打开这个地址。";
  }
});
els.wzSave.addEventListener("click", () => {
  const url = els.wzInput.value.trim().replace(/\/+$/, "");
  BESZEL_URL = url;
  localStorage.setItem(SHORT + ":beszelUrl", url);
  pushSettingsToServer({ beszelUrl: url });
  DEMO = !localStorage.getItem(SHORT + ":token");
  els.wizard.close();
  render();
  if (DEMO) { try { els.login.showModal(); } catch { /* ignore */ } }
});
els.wzSkip.addEventListener("click", () => {
  sessionStorage.setItem(SHORT + ":wzSkip", "1");
  els.wizard.close();
});

els.accountBtn.addEventListener("click", () => {
  els.accountError.hidden = true; els.accountOk.hidden = true;
  els.accountBeszelUrl.value = BESZEL_URL;
  els.accountCurrent.value = ""; els.accountPassword.value = "";
  if (!els.account.open) els.account.showModal();
});
els.accountClose.addEventListener("click", () => els.account.close());
els.account.addEventListener("click", (e) => { if (e.target === els.account) els.account.close(); });
els.accountBeszelSave.addEventListener("click", () => {
  const v = els.accountBeszelUrl.value.trim().replace(/\/+$/, "");
  BESZEL_URL = v;
  if (v) localStorage.setItem(SHORT + ":beszelUrl", v);
  else localStorage.removeItem(SHORT + ":beszelUrl");
  pushSettingsToServer({ beszelUrl: v });
  DEMO = params.get("demo") === "1" || !BESZEL_URL || !localStorage.getItem(SHORT + ":token");
  els.accountOk.textContent = "Beszel 地址已保存，刷新后生效。";
  els.accountOk.hidden = false;
});
els.accountLogout.addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
  location.href = "/";
});
els.accountForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  els.accountError.hidden = true; els.accountOk.hidden = true;
  const r = await fetch("/api/auth/change", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: els.accountUser.value.trim(),
      currentPassword: els.accountCurrent.value, password: els.accountPassword.value }) })
    .catch(() => null);
  if (r && r.ok) {
    const d = await r.json().catch(() => ({}));
    serverAccount = d.username || serverAccount;
    els.accountBtn.textContent = "账号 · " + serverAccount;
    els.accountOk.hidden = false;
    els.accountCurrent.value = ""; els.accountPassword.value = "";
  } else {
    const d = r ? await r.json().catch(() => ({})) : {};
    els.accountError.textContent = d.error || "保存失败";
    els.accountError.hidden = false;
  }
});

/* ---------- 启动 ---------- */
(function init() {
  for (const raw of params.getAll("cat")) {
    const path = normPath(raw);
    if (pathSegs(path).length > 1) {
      state.catSel[pathSegs(path)[0]] = path;
      state.catOpen = pathSegs(path)[0];
    }
  }
  render();
  initAccount();
  syncSettingsFromServer().then(() => {
    if (!BESZEL_URL && params.get("demo") !== "1" && !sessionStorage.getItem(SHORT + ":wzSkip")) {
      try { els.wizard.showModal(); } catch { /* ignore */ }
    }
  });
  startLive();
  const openId = params.get("node");
  if (openId) openDetail(openId);
})();
