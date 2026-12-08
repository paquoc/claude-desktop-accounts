#!/usr/bin/env node
// Claude Desktop Accounts - run several Claude Desktop profiles (one account each) on Windows,
// see the quota each one last showed, and move Code-tab sessions between profiles.
//
//   node server.js              start the dashboard in the background (if needed) and open it
//   node server.js install      copy the app to ~/.claude/claude-desktop-accounts and add a Desktop shortcut
//   node server.js serve        run the server in the foreground (what the background process runs)
//
// Options: --port <n>  --no-browser
//
// How Claude Desktop (Microsoft Store build, 3.1623+) keeps its data:
//  - The default profile is %LOCALAPPDATA%\Claude-Data\claude_<family>. A copy started with
//    --user-data-dir=<dir> uses <dir> instead, with its own sign-in. Extra profiles here are %APPDATA%\Claude-<name>.
//  - <profile>\config.json has lastKnownAccountUuid (who is signed in). The OAuth tokens in it are encrypted; never read.
//  - Code-tab sessions are <profile>\claude-code-sessions\<accountUuid>\<orgUuid>\local_<id>.json. Each points at a
//    Claude Code transcript in ~/.claude/projects through cliSessionId, which every profile shares. Moving a session
//    to another account means moving that file into the other account's folder.
//  - <profile>\plan-usage-history.json holds the quota the app last saw, per org, without reset times.
//
// Live quota: the user can give an account a token from `claude setup-token`. The rate-limit headers of a 1-token
// Haiku request then give the 5-hour and weekly use with their reset times (the same probe Claude Usage makes).
// Tokens stay in tokens.json and in this process; the page only gets percentages, reset times and errors.
'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error('Claude Desktop Accounts cần Node.js 18 trở lên (đang có ' + process.version + ').');
  process.exit(1);
}
if (process.platform !== 'win32') {
  console.error('Claude Desktop Accounts chỉ chạy trên Windows.');
  process.exit(1);
}

/* ---------- options and paths ---------- */
const argv = process.argv.slice(2);
const opts = {};
const positional = [];
const optionArgs = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--no-browser') { opts['no-browser'] = true; optionArgs.push(a); }
  else if (a.startsWith('--')) { opts[a.slice(2)] = argv[++i]; optionArgs.push(a, argv[i]); }
  else positional.push(a);
}
const command = positional[0] || 'start';

const PORT = Number(opts.port) || 8766;
const URL_BASE = `http://localhost:${PORT}/`;
const CLAUDE_HOME = path.join(os.homedir(), '.claude');
const PROJECTS = path.join(CLAUDE_HOME, 'projects');
const APP_DIR = path.join(CLAUDE_HOME, 'claude-desktop-accounts');
const STATE = path.join(APP_DIR, 'state.json');
const BACKUPS = path.join(APP_DIR, 'backups');
const MOVES_LOG = path.join(APP_DIR, 'moves.log');
const TOKENS = path.join(APP_DIR, 'tokens.json');
const USAGE_ACCOUNTS = path.join(CLAUDE_HOME, 'accounts');   // Claude Usage's <name>.json token files
const HTML = path.join(__dirname, 'index.html');
const LOG = path.join(__dirname, 'server.log');

const LOCALAPPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const ALIAS = path.join(LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'claude-desktop.exe');
const START_MENU = path.join(APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const PROFILE_PREFIX = 'Claude-';
// The alias is an app-execution reparse point: stat (and so fs.existsSync) cannot follow it, lstat can.
const aliasExists = () => { try { fs.lstatSync(ALIAS); return true; } catch { return false; } };

const NAME_RE = /^[\w.-]{1,40}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_RE = /^local_[\w-]{1,80}$/;

const log = (msg) => console.log(`[${new Date().toLocaleTimeString('en-GB')}] ${msg}`);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
function tryJson(file) {
  try { return readJson(file); } catch { return null; }
}
function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try { fs.renameSync(tmp, file); } catch { fs.writeFileSync(file, text); fs.rmSync(tmp, { force: true }); }
}
const samePath = (a, b) => path.resolve(a).replace(/[\\/]+$/, '').toLowerCase() === path.resolve(b).replace(/[\\/]+$/, '').toLowerCase();
const subdirs = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name); } catch { return []; } };

/* ---------- state: names the user gave accounts, emails seen for them, the account each new profile is for ---------- */
// config.json keeps only the account's uuid. Emails come from caches (see accountEmails) and are remembered here,
// because the cache only holds the account signed in now.
const LABEL_MAX = 40;
function readState() {
  const s = tryJson(STATE) || {};
  const obj = (v) => (v && typeof v === 'object' ? v : {});
  return { labels: obj(s.labels), emails: obj(s.emails), intended: obj(s.intended) };
}
function writeState(s) {
  fs.mkdirSync(APP_DIR, { recursive: true });
  writeAtomic(STATE, JSON.stringify(s, null, 2) + '\n');
}

/* ---------- tokens and live quota ---------- */
// tokens.json: { "<accountUuid>": { "token": "sk-ant-oat01-...", "added": <unix time>, "org": "<org uuid or null>" } }
function readTokens() {
  const t = tryJson(TOKENS);
  return t && typeof t === 'object' ? t : {};
}
function writeTokens(t) {
  fs.mkdirSync(APP_DIR, { recursive: true });
  writeAtomic(TOKENS, JSON.stringify(t, null, 2) + '\n');
}

// A terminal copy can carry wrap padding or surrounding text ("export CLAUDE_CODE_OAUTH_TOKEN=..."); keep just the token.
const cleanToken = (raw) => (String(raw || '').replace(/\s+/g, '').match(/sk-ant-[\w-]+/) || [''])[0];

// Claude Usage keeps one token per <name>.json; offering those saves running setup-token again.
function usageAccountToken(name) {
  if (!NAME_RE.test(name)) return null;
  try { return readJson(path.join(USAGE_ACCOUNTS, `${name}.json`)).env.CLAUDE_CODE_OAUTH_TOKEN || null; } catch { return null; }
}
function usageAccountNames() {
  try { return fs.readdirSync(USAGE_ACCOUNTS).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).filter(n => NAME_RE.test(n)).sort(); } catch { return []; }
}

const API = 'https://api.anthropic.com/v1/messages';
const PROBE_BODY = JSON.stringify({
  model: 'claude-haiku-5-5', max_tokens: 1,
  system: "You are Claude Code, Anthropic's official CLI for Claude.",
  messages: [{ role: 'user', content: 'hi' }],
});
const LIVE_MS = 60000;

// Tokens from `claude setup-token` lack the user:profile scope that /api/oauth/usage needs, so the quota is read
// from the rate-limit headers, which come on a 429 too.
async function probe(token) {
  const r = { ok: false, at: now() };
  try {
    const res = await fetch(API, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01', 'content-type': 'application/json',
      },
      body: PROBE_BODY,
      signal: AbortSignal.timeout(15000),
    });
    const body = await res.text();
    const h = (k) => res.headers.get('anthropic-ratelimit-unified-' + k);
    const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    r.httpStatus = res.status;
    r.org = res.headers.get('anthropic-organization-id') || null;
    r.status = h('status');
    // Utilization is a fraction; the page works in percent like Claude Desktop's own samples.
    const limit = (k) => { const u = num(h(`${k}-utilization`)); return { util: u == null ? null : u * 100, reset: num(h(`${k}-reset`)), status: h(`${k}-status`) }; };
    r.fiveHour = limit('5h');
    r.sevenDay = limit('7d');
    if (r.fiveHour.util != null || r.sevenDay.util != null) r.ok = true;
    else { try { r.error = JSON.parse(body).error.message; } catch { r.error = `HTTP ${res.status}`; } }
  } catch (e) {
    r.error = (e.cause && e.cause.message) || e.message;
  }
  return r;
}

const liveCache = new Map();   // accountUuid -> { token, result }
let livePending = null;

// One probe per account with a token, at most once a minute unless forced. A probe for a replaced token is dropped.
async function liveUsage(force) {
  while (livePending) await livePending;
  const tokens = readTokens();
  for (const uuid of liveCache.keys()) if (!tokens[uuid]) liveCache.delete(uuid);
  const due = Object.entries(tokens).filter(([uuid, t]) => {
    const hit = liveCache.get(uuid);
    return t && t.token && (force || !hit || hit.token !== t.token || Date.now() - hit.result.at * 1000 >= LIVE_MS);
  });
  if (due.length) {
    livePending = Promise.all(due.map(async ([uuid, t]) => {
      liveCache.set(uuid, { token: t.token, result: await probe(t.token) });
    })).then(() => {
      log('live quota: ' + due.map(([uuid]) => {
        const r = liveCache.get(uuid).result;
        return r.ok ? `${uuid.slice(0, 8)} 5h=${Math.round(r.fiveHour.util ?? 0)}% 7d=${Math.round(r.sevenDay.util ?? 0)}%` : `${uuid.slice(0, 8)} error`;
      }).join(' | '));
    }).finally(() => { livePending = null; });
    await livePending;
  }
  const out = {};
  for (const [uuid, t] of Object.entries(tokens)) {
    const hit = liveCache.get(uuid);
    out[uuid] = { added: t.added || null, tokenOrg: t.org || null, ...(hit ? hit.result : { ok: false, error: 'pending' }) };
  }
  return out;
}

/* ---------- profiles ---------- */
// The default profile moved out of the package in 2.42304; older installs still have it in the package's virtual AppData.
function defaultProfileDir() {
  const moved = path.join(LOCALAPPDATA, 'Claude-Data');
  const fam = subdirs(moved).find(n => /^claude_/i.test(n));
  if (fam) return path.join(moved, fam);
  const pkg = subdirs(path.join(LOCALAPPDATA, 'Packages')).find(n => /^Claude_/i.test(n));
  if (pkg) {
    const dir = path.join(LOCALAPPDATA, 'Packages', pkg, 'LocalCache', 'Roaming', 'Claude');
    if (fs.existsSync(dir)) return dir;
  }
  return path.join(APPDATA, 'Claude');
}

const shortcutFile = (name) => path.join(START_MENU, `Claude ${name}.lnk`);
const desktopShortcutFile = (p) => path.join(desktopDir(), `Claude ${p.isDefault ? 'Mặc định' : p.name}.lnk`);

function profileList() {
  const list = [{ id: 'default', name: null, dir: defaultProfileDir(), isDefault: true }];
  for (const n of subdirs(APPDATA)) {
    if (!n.startsWith(PROFILE_PREFIX)) continue;
    const name = n.slice(PROFILE_PREFIX.length);
    if (!NAME_RE.test(name)) continue;
    list.push({ id: name, name, dir: path.join(APPDATA, n), isDefault: false });
  }
  return list;
}
const findProfile = (id) => profileList().find(p => p.id === id);

// Account folders under claude-code-sessions, plus the signed-in account (with the org the app last used),
// so a fresh profile can receive sessions before its Code tab has written anything.
function profileInfo(p) {
  const cfg = tryJson(path.join(p.dir, 'config.json')) || {};
  const accountUuid = UUID_RE.test(cfg.lastKnownAccountUuid || '') ? cfg.lastKnownAccountUuid : null;
  const accounts = new Map();   // accountUuid -> Set(orgUuid)
  const root = path.join(p.dir, 'claude-code-sessions');
  for (const a of subdirs(root)) {
    if (!UUID_RE.test(a)) continue;
    accounts.set(a, new Set(subdirs(path.join(root, a)).filter(o => UUID_RE.test(o))));
  }
  // The Code-tab sidebar lists only the org the app is using, so sessions in the account's other org folders are
  // hidden there. The latched org is not tied to an account, so it counts only when the account has that folder.
  const ssh = cfg.sshTransportFlagLastAnswer;
  let activeOrg = null;
  if (accountUuid) {
    if (!accounts.has(accountUuid)) accounts.set(accountUuid, new Set());
    const orgs = accounts.get(accountUuid);
    if (ssh && ssh.accountUuid === accountUuid && UUID_RE.test(ssh.orgUuid || '')) activeOrg = ssh.orgUuid;
    else {
      const latched = (tryJson(path.join(p.dir, 'claude_desktop_config.json')) || {}).keptLaunchLatchedOrganization;
      if (UUID_RE.test(latched || '') && orgs.has(latched)) activeOrg = latched;
    }
    if (activeOrg) orgs.add(activeOrg);
  }
  // The quota the app itself last showed, per org (percent, sampled when the tray menu opened).
  const lastSample = {};
  const hist = tryJson(path.join(p.dir, 'plan-usage-history.json'));
  for (const s of (hist && Array.isArray(hist.samples) ? hist.samples : [])) {
    if (!s || !s.org || !s.u) continue;
    if (!lastSample[s.org] || lastSample[s.org].t < s.t) lastSample[s.org] = { t: Math.floor(s.t / 1000), fiveHour: s.u.fh, sevenDay: s.u.sd };
  }
  return {
    exists: fs.existsSync(p.dir),
    signedIn: Boolean(accountUuid),
    accountUuid,
    accounts: [...accounts].map(([uuid, orgs]) => ({ uuid, orgs: [...orgs], activeOrg: uuid === accountUuid ? activeOrg : null })),
    lastSample,
  };
}

/* ---------- account emails ---------- */
// Two local places pair an accountUuid with its email:
//  - the claude.ai page inside each profile caches the signed-in account in IndexedDB, V8-serialized as
//    ...uuid"$<36-char uuid>"\x0demail_address"<length byte><email>... (one-byte strings: '"' tag, then length);
//  - the Claude Code CLI keeps oauthAccount { accountUuid, emailAddress } in ~/.claude.json and its backups.
// Neither holds tokens that this reads; only these two fields are taken.
const EMAIL_RE = /^[^\s@"]+@[^\s@"]+\.[a-z]{2,}$/i;
const IDB_PAIR = /uuid"\$([0-9a-f-]{36})"\remail_address"([\s\S])/g;
const fileCache = new Map();   // path -> { key: mtime|size, pairs }

function cachedPairs(file, parse) {
  let st;
  try { st = fs.statSync(file); } catch { return []; }
  const key = `${st.mtimeMs}|${st.size}`;
  const hit = fileCache.get(file);
  if (hit && hit.key === key) return hit.pairs;
  let pairs = [];
  try { pairs = parse(fs.readFileSync(file)); } catch { /* locked or unreadable */ }
  fileCache.set(file, { key, pairs });
  return pairs;
}

function idbPairs(buf) {
  const text = buf.toString('latin1');
  const out = [];
  for (const m of text.matchAll(IDB_PAIR)) {
    const len = m[2].charCodeAt(0);
    const start = m.index + m[0].length;
    const email = text.slice(start, start + len);
    if (UUID_RE.test(m[1]) && EMAIL_RE.test(email)) out.push([m[1].toLowerCase(), email]);
  }
  return out;
}

function cliPairs(buf) {
  const o = JSON.parse(buf.toString('utf8').replace(/^﻿/, '')).oauthAccount || {};
  return UUID_RE.test(o.accountUuid || '') && EMAIL_RE.test(o.emailAddress || '') ? [[o.accountUuid.toLowerCase(), o.emailAddress]] : [];
}

function accountEmails(profiles) {
  const found = [];
  for (const p of profiles) {
    const dir = path.join(p.dir, 'IndexedDB', 'https_claude.ai_0.indexeddb.leveldb');
    let files = [];
    try { files = fs.readdirSync(dir).filter(f => /\.(log|ldb)$/.test(f)); } catch { continue; }
    for (const f of files) found.push(...cachedPairs(path.join(dir, f), idbPairs));
  }
  const cli = [path.join(os.homedir(), '.claude.json')];
  try { for (const f of fs.readdirSync(path.join(CLAUDE_HOME, 'backups'))) if (f.startsWith('.claude.json')) cli.push(path.join(CLAUDE_HOME, 'backups', f)); } catch { /* none */ }
  for (const f of cli) found.push(...cachedPairs(f, cliPairs));
  return found;
}

// Adds newly seen emails to state.json, so they stay after the cache forgets them.
function rememberEmails(state, profiles) {
  let changed = false;
  for (const [uuid, email] of accountEmails(profiles)) {
    if (state.emails[uuid] !== email) { state.emails[uuid] = email; changed = true; }
  }
  if (changed) writeState(state);
  return state.emails;
}

/* ---------- running Claude Desktop windows ---------- */
// One long-lived PowerShell answers process queries in ~0.1 s; spawning a new one each time costs ~0.6 s.
const PS_QUERY = "$r = @(Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | ForEach-Object { [pscustomobject]@{ pid = $_.ProcessId; exe = [string]$_.ExecutablePath; cmd = [string]$_.CommandLine } }); [Console]::Out.WriteLine((ConvertTo-Json -InputObject $r -Compress)); [Console]::Out.WriteLine('<<END>>')";
let ps = null, psBuf = '';
const psJobs = [];

function psQuery() {
  return new Promise((resolve, reject) => {
    if (!ps) {
      ps = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '-'], { windowsHide: true });
      ps.stdout.setEncoding('utf8');
      ps.stdout.on('data', (d) => {
        psBuf += d;
        let i;
        while ((i = psBuf.indexOf('<<END>>')) >= 0) {
          const out = psBuf.slice(0, i).trim();
          psBuf = psBuf.slice(i + 7);
          const job = psJobs.shift();
          if (job) { clearTimeout(job.timer); job.resolve(out); }
        }
      });
      ps.stderr.on('data', (d) => log('powershell: ' + String(d).trim().slice(0, 200)));
      ps.on('exit', () => { ps = null; psBuf = ''; psJobs.splice(0).forEach(j => j.reject(new Error('powershell exited'))); });
      ps.stdin.write('[Console]::OutputEncoding = [Text.Encoding]::UTF8\n');
    }
    const job = { resolve, reject };
    job.timer = setTimeout(() => { if (ps) ps.kill(); reject(new Error('process query timed out')); }, 15000);
    psJobs.push(job);
    ps.stdin.write(PS_QUERY + '\n');
  });
}

// "--user-data-dir=C:\x", --user-data-dir="C:\x y" and "--user-data-dir=C:\x y" all occur.
function userDataDirArg(cmd) {
  const i = cmd.indexOf('--user-data-dir=');
  if (i < 0) return null;
  const rest = cmd.slice(i + 16);
  if (rest[0] === '"') { const j = rest.indexOf('"', 1); return rest.slice(1, j < 0 ? undefined : j); }
  return rest.match(/^([^"]*?)(?:"|\s+--|\s*$)/)[1].trim();
}

let runningCache = { at: 0, value: [] };
// Main processes of Claude Desktop (the Store app lives under WindowsApps; the Claude Code CLI does not),
// each with the profile folder it runs on (null = default profile).
async function runningDesktops() {
  if (Date.now() - runningCache.at < 2000) return runningCache.value;
  let list = [];
  try { list = JSON.parse((await psQuery()) || '[]'); } catch (e) { log('process scan failed: ' + e.message); }
  const value = list
    .filter(p => p.cmd && !/\s--type=/.test(p.cmd) && /\\WindowsApps\\/i.test(p.exe || p.cmd))
    .map(p => ({ pid: p.pid, dir: userDataDirArg(p.cmd) }));
  runningCache = { at: Date.now(), value };
  return value;
}

function runningPid(profile, running) {
  const hit = running.find(r => (r.dir ? samePath(r.dir, profile.dir) : profile.isDefault));
  return hit ? hit.pid : null;
}

function openProfile(p) {
  if (!aliasExists()) throw new Error('Không thấy Claude Desktop bản Microsoft Store (thiếu ' + ALIAS + ')');
  // A second launch of a running profile only brings its window forward (Electron single-instance lock per folder).
  const args = p.isDefault ? [] : [`--user-data-dir=${p.dir}`];
  spawn(ALIAS, args, { detached: true, stdio: 'ignore', windowsHide: false }).on('error', (e) => log('open: ' + e.message)).unref();
  runningCache.at = 0;
}

// Claude Desktop ignores a polite close (taskkill without /F leaves it running in the tray), so this ends the
// profile's process tree the way the tray's Quit would, Code-tab sessions running in it included.
async function quitProfile(p) {
  runningCache.at = 0;
  const pid = runningPid(p, await runningDesktops());
  if (!pid) return false;
  await new Promise((resolve) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => resolve()));
  for (let i = 0; i < 25; i++) {
    runningCache.at = 0;
    if (!runningPid(p, await runningDesktops())) return true;
    await sleep(200);
  }
  throw new Error('Claude Desktop vẫn đang chạy sau khi tắt');
}

/* ---------- create / remove profiles ---------- */
// The alias is a reparse point with no icon of its own, so shortcuts get claude.ico, built from the logo PNGs in the
// Store package (its install folder changes with each update, so the icon is copied out instead of pointed at).
const ICON = path.join(APP_DIR, 'claude.ico');
const ICON_SIZES = [16, 20, 24, 32, 40, 48, 64, 256];

function packageDir() {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "(Get-AppxPackage | Where-Object PackageFamilyName -like 'Claude_*' | Select-Object -First 1).InstallLocation"],
    { encoding: 'utf8', windowsHide: true }).trim() || null;
  } catch { return null; }
}

// An .ico may hold PNG images as they are: a 6-byte header, a 16-byte entry per image, then the PNGs.
function buildIcon() {
  const dir = packageDir();
  if (!dir) return false;
  const pngs = [];
  for (const size of ICON_SIZES) {
    for (const suffix of ['_altform-unplated', '']) {
      const file = path.join(dir, 'assets', `Square44x44Logo.targetsize-${size}${suffix}.png`);
      let buf;
      try { buf = fs.readFileSync(file); } catch { continue; }
      if (buf.length < 24 || buf.readUInt32BE(12) !== 0x49484452) continue;   // 'IHDR'
      pngs.push({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20), buf });
      break;
    }
  }
  if (!pngs.length) return false;
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = head.length;
  pngs.forEach((img, i) => {
    const e = 6 + 16 * i;
    head.writeUInt8(img.w >= 256 ? 0 : img.w, e);
    head.writeUInt8(img.h >= 256 ? 0 : img.h, e + 1);
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(img.buf.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += img.buf.length;
  });
  fs.mkdirSync(APP_DIR, { recursive: true });
  writeAtomic(ICON, Buffer.concat([head, ...pngs.map(x => x.buf)]));
  return true;
}
function iconLocation() {
  if (fs.existsSync(ICON) || buildIcon()) return ICON + ',0';
  return ALIAS + ',0';
}

// The folder must exist in the real %APPDATA% before the first launch, or the Store app writes it into
// its package's virtual AppData instead. Paths travel through env vars to avoid quoting.
const PS_SHORTCUT = `
$sh = New-Object -ComObject WScript.Shell
$l = $sh.CreateShortcut($env:CDA_LNK)
$l.TargetPath = $env:CDA_EXE
$l.Arguments = $env:CDA_ARGS
$l.IconLocation = $env:CDA_ICON
$l.Description = 'Claude Desktop - profile ' + $env:CDA_NAME + ' (claude-desktop-accounts)'
$l.Save()`;

// WScript.Shell cannot save to a file name with non-ANSI characters ("Claude Mặc định"), so it saves under a
// temporary name and Node renames it.
function writeShortcut(lnk, p) {
  fs.mkdirSync(path.dirname(lnk), { recursive: true });
  const tmp = path.join(path.dirname(lnk), `cda-${process.pid}-${Date.now()}.lnk`);
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_SHORTCUT], {
      env: {
        ...process.env, CDA_LNK: tmp, CDA_EXE: ALIAS, CDA_ICON: iconLocation(),
        CDA_ARGS: p.isDefault ? '' : `--user-data-dir="${p.dir}"`, CDA_NAME: p.isDefault ? 'default' : p.name,
      },
      windowsHide: true, encoding: 'utf8',
    });
    fs.renameSync(tmp, lnk);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function createProfile(name) {
  const dir = path.join(APPDATA, PROFILE_PREFIX + name);
  if (fs.existsSync(dir)) throw Object.assign(new Error('exists'), { code: 'exists' });
  fs.mkdirSync(dir, { recursive: true });
  writeShortcut(shortcutFile(name), { name, dir, isDefault: false });
  return dir;
}

// Also rewrites the profile's Start Menu shortcut, so one made before claude.ico existed gets the icon too.
function createDesktopShortcut(p) {
  const lnk = desktopShortcutFile(p);
  writeShortcut(lnk, p);
  if (!p.isDefault && fs.existsSync(shortcutFile(p.name))) writeShortcut(shortcutFile(p.name), p);
  return lnk;
}

const PS_RECYCLE = `
Add-Type -AssemblyName Microsoft.VisualBasic
[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:CDA_DIR, 'OnlyErrorDialogs', 'SendToRecycleBin')`;

// Folder goes to the Recycle Bin, so a mistaken delete can be restored.
function removeProfile(p) {
  for (const lnk of [shortcutFile(p.name), desktopShortcutFile(p)]) if (fs.existsSync(lnk)) fs.rmSync(lnk, { force: true });
  if (fs.existsSync(p.dir)) {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PS_RECYCLE], {
      env: { ...process.env, CDA_DIR: p.dir }, windowsHide: true, encoding: 'utf8',
    });
  }
}

/* ---------- Code-tab sessions ---------- */
let transcriptCache = { at: 0, ids: new Set() };
function transcriptIds() {
  if (Date.now() - transcriptCache.at < 30000) return transcriptCache.ids;
  const ids = new Set();
  for (const d of subdirs(PROJECTS)) {
    try { for (const f of fs.readdirSync(path.join(PROJECTS, d))) if (f.endsWith('.jsonl')) ids.add(f.slice(0, -6)); } catch { /* skip */ }
  }
  transcriptCache = { at: Date.now(), ids };
  return ids;
}

function listSessions(profiles) {
  const ids = transcriptIds();
  const out = [];
  for (const p of profiles) {
    const root = path.join(p.dir, 'claude-code-sessions');
    for (const a of subdirs(root)) {
      if (!UUID_RE.test(a)) continue;
      for (const o of subdirs(path.join(root, a))) {
        if (!UUID_RE.test(o)) continue;
        const dir = path.join(root, a, o);
        let files = [];
        try { files = fs.readdirSync(dir).filter(f => /^local_.*\.json$/.test(f)); } catch { continue; }
        for (const f of files) {
          const s = tryJson(path.join(dir, f));
          if (!s) continue;
          out.push({
            profileId: p.id, accountUuid: a, orgUuid: o, sessionId: f.slice(0, -5),
            title: String(s.title || ''), cwd: String(s.cwd || ''),
            createdAt: Math.floor((s.createdAt || 0) / 1000), lastActivityAt: Math.floor((s.lastActivityAt || s.createdAt || 0) / 1000),
            turns: s.completedTurns || 0, model: s.model || '', archived: Boolean(s.isArchived),
            hasTranscript: s.cliSessionId ? ids.has(s.cliSessionId) : false,
          });
        }
      }
    }
  }
  return out.sort((x, y) => y.lastActivityAt - x.lastActivityAt);
}

function sessionDir(p, accountUuid, orgUuid) {
  return path.join(p.dir, 'claude-code-sessions', accountUuid, orgUuid);
}

// Moves session files into another account's folder. Every file is copied to backups/<time>/ first, and both
// profiles must be closed so the app does not rewrite its list over the change.
async function moveSessions(items, target) {
  const profiles = profileList();
  const byId = new Map(profiles.map(p => [p.id, p]));
  const tp = byId.get(target.profileId);
  if (!tp || !UUID_RE.test(target.accountUuid || '') || !UUID_RE.test(target.orgUuid || '')) return { ok: false, code: 'bad_target' };
  const known = profileInfo(tp).accounts.find(a => a.uuid === target.accountUuid);
  if (!known || !known.orgs.includes(target.orgUuid)) return { ok: false, code: 'bad_target' };
  if (!Array.isArray(items) || !items.length || items.length > 500) return { ok: false, code: 'bad_request' };
  for (const it of items) {
    if (!byId.has(it.profileId) || !UUID_RE.test(it.accountUuid || '') || !UUID_RE.test(it.orgUuid || '') || !SESSION_RE.test(it.sessionId || '')) {
      return { ok: false, code: 'bad_request' };
    }
  }
  runningCache.at = 0;
  const running = await runningDesktops();
  const involved = new Set([target.profileId, ...items.map(i => i.profileId)]);
  const busy = [...involved].map(id => byId.get(id)).filter(p => runningPid(p, running));
  if (busy.length) return { ok: false, code: 'running', detail: busy.map(p => p.id) };

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupRoot = path.join(BACKUPS, stamp);
  const destDir = sessionDir(tp, target.accountUuid, target.orgUuid);
  const moved = [], skipped = [];
  for (const it of items) {
    const sp = byId.get(it.profileId);
    const name = `${it.sessionId}.json`;
    const src = path.join(sessionDir(sp, it.accountUuid, it.orgUuid), name);
    const dest = path.join(destDir, name);
    if (samePath(src, dest)) { skipped.push({ sessionId: it.sessionId, reason: 'same' }); continue; }
    if (!fs.existsSync(src)) { skipped.push({ sessionId: it.sessionId, reason: 'missing' }); continue; }
    if (fs.existsSync(dest)) { skipped.push({ sessionId: it.sessionId, reason: 'exists' }); continue; }
    const backup = path.join(backupRoot, sp.id, it.accountUuid, it.orgUuid, name);
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(src, backup);
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(src, dest);
    fs.rmSync(src);
    moved.push(it.sessionId);
    fs.appendFileSync(MOVES_LOG, `${new Date().toISOString()} ${src} -> ${dest}\n`);
  }
  if (moved.length) log(`moved ${moved.length} session(s) to ${tp.id}/${target.accountUuid}/${target.orgUuid}`);
  return { ok: true, moved: moved.length, skipped, backup: moved.length ? backupRoot : null };
}

/* ---------- page state ---------- */
async function overview(force) {
  const profiles = profileList();
  const [running, live] = await Promise.all([runningDesktops(), liveUsage(force)]);
  const state = readState();
  const { labels } = state;
  const emails = rememberEmails(state, profiles);
  const seen = new Map();   // accountUuid -> { orgs, profiles }
  const outProfiles = profiles.map(p => {
    const info = profileInfo(p);
    for (const a of info.accounts) {
      const s = seen.get(a.uuid) || { uuid: a.uuid, orgs: new Set(), profiles: [] };
      a.orgs.forEach(o => s.orgs.add(o));
      s.profiles.push(p.id);
      seen.set(a.uuid, s);
    }
    return {
      id: p.id, name: p.name, isDefault: p.isDefault, dir: p.dir,
      shortcut: p.isDefault ? null : fs.existsSync(shortcutFile(p.name)),
      desktopShortcut: fs.existsSync(desktopShortcutFile(p)),
      pid: runningPid(p, running),
      intendedUuid: state.intended[p.id] || null,
      ...info,
    };
  });
  return {
    updated: now(),
    appFound: aliasExists(),
    profiles: outProfiles,
    accounts: [...seen.values()].map(s => ({ uuid: s.uuid, orgs: [...s.orgs], profiles: s.profiles, label: labels[s.uuid] || null, email: emails[s.uuid] || null })),
    sessions: listSessions(profiles),
    live,
    usageAccounts: usageAccountNames(),
  };
}

// Saves a token for an account after Anthropic accepts it. The org the token answers for is compared with the
// orgs the account's Code tab uses; a mismatch is reported, not refused, because an account can be in several orgs.
async function saveToken(body) {
  const uuid = String(body.accountUuid || '').toLowerCase();
  if (!UUID_RE.test(uuid)) return { ok: false, code: 'bad_request' };
  let token;
  if (body.usageAccount) {
    token = usageAccountToken(String(body.usageAccount));
    if (!token) return { ok: false, code: 'usage_missing' };
  } else {
    token = cleanToken(body.token);
    if (!/^sk-ant-[\w-]+$/.test(token)) return { ok: false, code: 'bad_token' };
  }
  const tokens = readTokens();
  const dupe = Object.entries(tokens).find(([u, t]) => u !== uuid && t && t.token === token);
  if (dupe) return { ok: false, code: 'token_exists', detail: dupe[0] };
  const check = await probe(token);
  if (!check.ok) return { ok: false, code: 'token_rejected', detail: check.error };
  const orgs = new Set();
  for (const p of profileList()) for (const a of profileInfo(p).accounts) if (a.uuid === uuid) a.orgs.forEach(o => orgs.add(o));
  const orgMismatch = Boolean(check.org && orgs.size && !orgs.has(check.org));
  tokens[uuid] = { token, added: now(), org: check.org };
  writeTokens(tokens);
  liveCache.set(uuid, { token, result: check });
  log(`token saved for ${uuid}${orgMismatch ? ` (org ${check.org} not among the account's orgs)` : ''}`);
  return { ok: true, orgMismatch };
}

/* ---------- opening the page ---------- */
function openUI() {
  if (opts['no-browser']) return;
  const detach = (cmd, args) => spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  const edge = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles]
    .filter(Boolean).map(p => path.join(p, 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find(p => fs.existsSync(p));
  if (edge) detach(edge, [`--app=${URL_BASE}`, '--window-size=980,720']);
  else detach('cmd.exe', ['/c', 'start', '', URL_BASE]);
}

async function ping() {
  try {
    const res = await fetch(`http://localhost:${PORT}/api/ping`, { signal: AbortSignal.timeout(1500) });
    return res.ok && (await res.json()).app === 'claude-desktop-accounts';
  } catch { return false; }
}

/* ---------- HTTP server ---------- */
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`]);

function send(res, status, type, body) {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
const json = (res, obj, status = 200) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(obj));

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handle(req, res) {
  // Host check blocks DNS rebinding; the custom header on writes forces a CORS preflight other sites cannot pass.
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, 'text/plain', 'forbidden');
  const url = new URL(req.url, URL_BASE);
  const isWrite = url.pathname.startsWith('/api/') && !['/api/ping', '/api/overview'].includes(url.pathname);
  let body = {};
  if (isWrite) {
    if (req.method !== 'POST' || req.headers['x-claude-desktop-accounts'] !== '1') return json(res, { ok: false, code: 'bad_request' }, 400);
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, { ok: false, code: 'bad_request' }); }
  }
  switch (url.pathname) {
    case '/':
      return send(res, 200, 'text/html; charset=utf-8', fs.readFileSync(HTML));
    case '/api/ping':
      return json(res, { ok: true, app: 'claude-desktop-accounts' });
    case '/api/overview':
      return json(res, await overview(url.searchParams.get('force') === '1'));
    case '/api/open': {
      const p = findProfile(String(body.profileId || ''));
      if (!p) return json(res, { ok: false, code: 'not_found' });
      try { openProfile(p); } catch (e) { return json(res, { ok: false, code: 'open_failed', detail: e.message }); }
      log(`open ${p.id}`);
      return json(res, { ok: true });
    }
    case '/api/close': {
      const ids = Array.isArray(body.profileIds) ? body.profileIds.map(String) : [];
      const profiles = ids.map(findProfile);
      if (!ids.length || profiles.some(p => !p)) return json(res, { ok: false, code: 'not_found' });
      try {
        for (const p of profiles) if (await quitProfile(p)) log(`closed ${p.id}`);
      } catch (e) { return json(res, { ok: false, code: 'close_failed', detail: e.message }); }
      return json(res, { ok: true });
    }
    case '/api/create': {
      const name = String(body.name || '').trim();
      if (!NAME_RE.test(name) || name.toLowerCase() === 'data') return json(res, { ok: false, code: 'bad_name' });
      if (profileList().some(p => p.id.toLowerCase() === name.toLowerCase())) return json(res, { ok: false, code: 'exists' });
      const intended = body.accountUuid ? String(body.accountUuid).toLowerCase() : null;
      if (intended && !UUID_RE.test(intended)) return json(res, { ok: false, code: 'bad_request' });
      try { createProfile(name); } catch (e) { return json(res, { ok: false, code: e.code || 'create_failed', detail: e.message }); }
      if (intended) { const s = readState(); s.intended[name] = intended; writeState(s); }
      log(`created profile ${name}${intended ? ` for account ${intended}` : ''}`);
      return json(res, { ok: true, id: name });
    }
    case '/api/remove': {
      const p = findProfile(String(body.profileId || ''));
      if (!p || p.isDefault) return json(res, { ok: false, code: 'not_found' });
      runningCache.at = 0;
      if (runningPid(p, await runningDesktops())) return json(res, { ok: false, code: 'running', detail: [p.id] });
      try { removeProfile(p); } catch (e) { return json(res, { ok: false, code: 'remove_failed', detail: e.message }); }
      const s = readState();
      if (s.intended[p.id]) { delete s.intended[p.id]; writeState(s); }
      log(`removed profile ${p.id} (folder sent to the Recycle Bin)`);
      return json(res, { ok: true });
    }
    case '/api/desktop-shortcut': {
      const p = findProfile(String(body.profileId || ''));
      if (!p) return json(res, { ok: false, code: 'not_found' });
      if (!aliasExists()) return json(res, { ok: false, code: 'shortcut_failed', detail: 'Không thấy Claude Desktop bản Microsoft Store' });
      let lnk;
      try { lnk = createDesktopShortcut(p); } catch (e) { return json(res, { ok: false, code: 'shortcut_failed', detail: e.message }); }
      log(`desktop shortcut for ${p.id}: ${lnk}`);
      return json(res, { ok: true, file: path.basename(lnk), icon: fs.existsSync(ICON) });
    }
    case '/api/label': {
      const uuid = String(body.accountUuid || '');
      const label = String(body.label || '').replace(/\s+/g, ' ').trim();
      if (!UUID_RE.test(uuid) || label.length > LABEL_MAX) return json(res, { ok: false, code: 'bad_request' });
      const s = readState();
      if (label) s.labels[uuid] = label; else delete s.labels[uuid];
      writeState(s);
      return json(res, { ok: true });
    }
    case '/api/token':
      return json(res, await saveToken(body));
    case '/api/token-remove': {
      const uuid = String(body.accountUuid || '').toLowerCase();
      const tokens = readTokens();
      if (!tokens[uuid]) return json(res, { ok: false, code: 'not_found' });
      delete tokens[uuid];
      writeTokens(tokens);
      liveCache.delete(uuid);
      log(`token removed for ${uuid}`);
      return json(res, { ok: true });
    }
    case '/api/move':
      return json(res, await moveSessions(body.items, body.target || {}));
    case '/api/reveal': {
      // Opens a profile folder or the backup folder in Explorer; only paths this app manages.
      const p = body.profileId ? findProfile(String(body.profileId)) : null;
      const dir = p ? p.dir : body.backups ? BACKUPS : null;
      if (!dir || !fs.existsSync(dir)) return json(res, { ok: false, code: 'not_found' });
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
      return json(res, { ok: true });
    }
    case '/api/quit':
      json(res, { ok: true });
      log('stopped from the page');
      setTimeout(() => process.exit(0), 100);
      return;
    default:
      return send(res, 404, 'text/plain', 'not found');
  }
}

function serve() {
  try { if (fs.statSync(LOG).size > 1024 * 1024) fs.truncateSync(LOG, 0); } catch { /* no log yet */ }
  fs.mkdirSync(APP_DIR, { recursive: true });
  const onRequest = (req, res) => handle(req, res).catch((e) => {
    log('error: ' + e.stack);
    if (!res.headersSent) send(res, 500, 'text/plain', e.message);
  });
  const v4 = http.createServer(onRequest);
  v4.on('error', (e) => { log(`cannot listen on ${PORT}: ${e.message}`); process.exit(1); });
  v4.listen(PORT, '127.0.0.1', () => log(`Claude Desktop Accounts on ${URL_BASE}`));
  const v6 = http.createServer(onRequest);
  v6.on('error', () => {});
  v6.listen(PORT, '::1');
  process.on('exit', () => { if (ps) ps.kill(); });
}

async function start(serverFile = __filename) {
  if (!(await ping())) {
    const logFile = path.join(path.dirname(serverFile), 'server.log');
    const out = fs.openSync(logFile, 'a');
    spawn(process.execPath, [serverFile, 'serve', ...optionArgs], { detached: true, stdio: ['ignore', out, out], windowsHide: true }).unref();
    let up = false;
    for (let i = 0; i < 60 && !up; i++) { await sleep(100); up = await ping(); }
    if (!up) { console.error(`Server không khởi động được, xem log: ${logFile}`); process.exitCode = 1; return; }
  }
  openUI();
}

/* ---------- install ---------- */
let desktopCache = null;
function desktopDir() {
  if (desktopCache) return desktopCache;
  try {
    // Handles a Desktop redirected to OneDrive.
    desktopCache = execFileSync('powershell.exe', ['-NoProfile', '-Command', "[Environment]::GetFolderPath('Desktop')"], { encoding: 'utf8', windowsHide: true }).trim();
  } catch { /* below */ }
  return desktopCache || (desktopCache = path.join(os.homedir(), 'Desktop'));
}

async function install() {
  fs.mkdirSync(APP_DIR, { recursive: true });
  if (path.resolve(__dirname) !== path.resolve(APP_DIR)) {
    for (const f of ['server.js', 'index.html']) fs.copyFileSync(path.join(__dirname, f), path.join(APP_DIR, f));
  }
  const server = path.join(APP_DIR, 'server.js');
  const nodeDir = path.dirname(process.execPath);
  const extra = `${opts.port ? ` --port ${PORT}` : ''}${opts['no-browser'] ? ' --no-browser' : ''}`;
  const shortcut = path.join(desktopDir(), 'Claude Desktop Accounts.bat');
  fs.writeFileSync(shortcut, [
    '@echo off',
    'rem Opens the Claude Desktop Accounts dashboard (created by claude-desktop-accounts install)',
    `where node >nul 2>nul || set "PATH=${nodeDir};%PATH%"`,
    `node "${server}"${extra}`,
    'if errorlevel 1 pause',
    '',
  ].join('\r\n'));
  if (await ping()) {
    try { await fetch(`http://localhost:${PORT}/api/quit`, { method: 'POST', headers: { 'x-claude-desktop-accounts': '1' }, body: '{}' }); } catch { /* gone */ }
    for (let i = 0; i < 20 && (await ping()); i++) await sleep(150);
  }
  console.log('\nĐã cài Claude Desktop Accounts.');
  console.log(`  App:      ${APP_DIR}`);
  console.log(`  Shortcut: ${shortcut}`);
  if (!aliasExists()) console.log('  Chưa thấy Claude Desktop bản Microsoft Store trên máy này.');
  console.log('');
  await start(server);
}

/* ---------- entry ---------- */
(async () => {
  switch (command) {
    case 'start': return start();
    case 'serve': return serve();
    case 'install': return install();
    default:
      console.error(`Không hiểu lệnh "${command}". Dùng: start | install | serve`);
      process.exitCode = 1;
  }
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
