/**
 * @desc Career Workbench 独立 HTTP + SPA 服务入口：支持 --port / --host / --demo 一键启动
 * @usage node server/index.cjs [--port=9010] [--host=127.0.0.1] [--demo]
 */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { PROJECT_ROOT, DATA_DIR, OUTPUT_DIR } = require('../engine/config.cjs');
const { seedDemoData } = require('../engine/seed_demo.cjs');
const { createJobBoard } = require('./job_board.cjs');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function parseCliArgs(argv) {
  const opts = {};
  for (const arg of argv) {
    if (arg === '--demo') {
      opts.demo = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) opts[arg.slice(2, eq)] = arg.slice(eq + 1);
      else opts[arg.slice(2)] = true;
    }
  }
  return opts;
}

function sendStatic(req, res, distDir, pathname) {
  const decoded = decodeURIComponent(pathname || '/');
  const safeRel = path.normalize(decoded).replace(/^(\.\.(\/|\\|$))+/, '').replace(/^[/\\]+/, '');
  let target = path.join(distDir, safeRel || 'index.html');
  if (!target.startsWith(distDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    const fallback = path.join(distDir, 'index.html');
    if (!fs.existsSync(fallback)) {
      res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<!doctype html><meta charset="utf-8"><title>Career Workbench</title><body style="font-family:system-ui;padding:40px;line-height:1.6"><h1>前端尚未构建</h1><p>请先在项目根目录执行：<code>npm run build</code>，然后重新启动 <code>npm run demo</code> 或 <code>npm start</code>。</p></body>');
      return;
    }
    target = fallback;
  }

  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const isAsset = pathname.startsWith('/assets/');
  const data = fs.readFileSync(target);
  res.writeHead(200, {
    'Content-Type': mime,
    'Cache-Control': isAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    'Content-Length': data.length,
  });
  if (req.method === 'HEAD') res.end();
  else res.end(data);
}

function startServer() {
  const cli = parseCliArgs(process.argv.slice(2));
  const port = Number(cli.port || process.env.PORT || 9010);
  const host = String(cli.host || process.env.HOST || '127.0.0.1');
  const demoMode = Boolean(cli.demo || process.env.DEMO_MODE === '1' || process.env.DEMO_MODE === 'true');
  const distDir = path.join(PROJECT_ROOT, 'web', 'dist');

  const runtimeDbPath = demoMode
    ? path.join(OUTPUT_DIR, 'demo', 'jobs.db')
    : path.join(OUTPUT_DIR, 'job_search', 'jobs.db');
  const runtimeDataDir = demoMode
    ? path.join(OUTPUT_DIR, 'demo', 'data')
    : DATA_DIR;

  if (demoMode) {
    const seeded = seedDemoData({ dbPath: runtimeDbPath, dataDir: runtimeDataDir });
    if (seeded.seeded) {
      console.log(`[career-workbench] 已自动初始化演示数据：${seeded.jobsCount} 个岗位、${seeded.conversationsCount} 个会话、${seeded.interviewsCount} 场面试`);
    }
  }

  const jobBoard = createJobBoard({
    dbPath: runtimeDbPath,
    dataDir: runtimeDataDir,
    demoMode,
    enableScheduler: !demoMode,
    htmlPath: path.join(distDir, 'index.html'),
  });

  const server = http.createServer((req, res) => {
    const urlObj = new URL(req.url || '/', `http://${host}:${port}`);
    const { pathname } = urlObj;

    if (pathname === '/health') {
      const payload = Buffer.from(JSON.stringify({ ok: true, service: 'career-workbench', demoMode, time: new Date().toISOString() }), 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': payload.length });
      res.end(payload);
      return;
    }

    if (pathname.startsWith('/api/jobs/')) {
      jobBoard.handle(req, res, urlObj).catch((err) => {
        console.error('[career-workbench] API 错误:', err?.message || err);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        }
        res.end(JSON.stringify({ error: err?.message || '服务内部错误' }));
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    sendStatic(req, res, distDir, pathname);
  });

  server.listen(port, host, () => {
    console.log('');
    console.log(`  Career Workbench 已启动 (${demoMode ? 'DEMO 演示模式' : '本地个人模式'})`);
    console.log(`  访问地址: http://${host}:${port}`);
    console.log(`  数据目录: ${runtimeDataDir}`);
    console.log(`  数据库:   ${runtimeDbPath}`);
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      console.log('  提示: 未检测到 web/dist/index.html，请先运行 npm run build');
    }
    console.log('');
  });

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer };
