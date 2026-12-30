/**
 * @desc 求职职位只读采集：用本机浏览器与独立 Profile 打开 BOSS直聘/猎聘搜索页，被动截获页面自身的职位列表数据，按屏蔽名单标记后入库并导出 CSV；不点击投递/沟通，遇到验证码交给本人在窗口内处理
 * @usage node engine/job_crawler.cjs crawl --platforms=liepin,boss --keywords=业务运营总监,增长负责人 --city=上海 --pages=2
 * @keywords 求职 职位爬虫 BOSS直聘 猎聘 屏蔽公司 只读采集 职位库
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { GLOBAL_OUTPUT_DIR, resolveProfileDir } = require('./config.cjs');
const { acquireRunLock, releaseRunLock } = require('./run_lock.cjs');
const { loadBlocklist, evaluateCompany } = require('./blocklist.cjs');
const { loadCandidateProfile, scoreJob } = require('./job_matcher.cjs');
const store = require('./job_store.cjs');

const PLATFORMS = {
  boss: require('./platforms/boss.cjs'),
  liepin: require('./platforms/liepin.cjs'),
};

const LIMITS = { maxPages: 20, maxKeywords: 10, maxCities: 10, maxWatchTabs: 6 };
const DEFAULT_KEYWORDS = ['业务运营总监', '增长负责人', '运营负责人'];
const LOCK_FILE = path.join(GLOBAL_OUTPUT_DIR, 'locks', 'job_search_crawl.lock');

function parseArgs(argv) {
  const [command = 'help', ...rest] = argv;
  const opts = {};
  for (const arg of rest) {
    const m = arg.match(/^--([^=]+)(?:=(.*))?$/);
    if (m) opts[m[1]] = m[2] === undefined ? '1' : m[2];
  }
  return { command, opts };
}

function splitList(value, fallback) {
  const list = String(value || '').split(/[,，、;；/\s]+/).map((s) => s.trim()).filter(Boolean);
  return list.length ? Array.from(new Set(list)) : fallback;
}

function resolveCities(opts, platform) {
  const raw = opts[`${platform.NAME}-city`] || opts.cities || opts.city || '';
  return splitList(raw, ['全国']).slice(0, LIMITS.maxCities);
}

function shanghaiDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d);
}

function runIdOf(d = new Date()) {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .format(d).replace(/:/g, '');
  return `${shanghaiDate(d).replace(/-/g, '')}_${t}`;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function jitter(minMs, maxMs) {
  return Math.floor(minMs + Math.random() * (maxMs - minMs));
}

function loadChromium() {
  try {
    return require('patchright').chromium;
  } catch (_) {
    try {
      return require('playwright').chromium;
    } catch (__) {
      throw new Error('未安装浏览器引擎：请先运行 npm install playwright && npx playwright install chromium');
    }
  }
}

/** 使用 patchright（或 playwright）直连本机 Edge（channel: 'msedge'）与独立 Profile，返回会话对象供采集与后续页面交互复用 */
async function launch(platform, { headless = false, background = false, channel = 'msedge', chromiumImpl } = {}) {
  const chromium = chromiumImpl || loadChromium();
  const profileDir = resolveProfileDir(platform.PROFILE);
  fs.mkdirSync(profileDir, { recursive: true });
  // 猎聘支持纯无头（完全不弹窗）；BOSS 对无头及自定义窗口参数均有风控，保持原生干净窗口启动，采完自动关闭
  const useHeadless = Boolean(headless || (background && platform.NAME === 'liepin'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profileDir, {
      channel,
      headless: useHeadless,
      viewport: null,
      locale: 'zh-CN',
    });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/exitCode=21|PROFILE_IN_USE|SingletonLock/i.test(msg)) {
      throw new Error(`[${platform.LABEL}] 浏览器 Profile 目录（${profileDir}）正被另一个 Edge 窗口占用（exitCode=21），请先关闭占用该目录的浏览器窗口或等上一任务结束后重试。`);
    }
    throw err;
  }
  try {
    const existingPages = typeof context.pages === 'function' ? context.pages() : [];
    const page = existingPages[0] || await context.newPage();
    for (const p of existingPages) {
      if (p !== page && p.url() === 'about:blank') await p.close().catch(() => {});
    }
    const openPage = async (url, gotoOpts = {}) => {
      const nextPage = await context.newPage();
      if (url) {
        await nextPage.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000, ...gotoOpts });
      }
      return nextPage;
    };
    const close = async () => {
      await context.close().catch(() => {});
    };
    return { context, page, profileDir, openPage, close };
  } catch (err) {
    await context.close().catch(() => {});
    throw err;
  }
}

/** 预留给后续自动投递/自动沟通等页面交互复用的持久化上下文会话封装 */
async function withPlatformSession(platformOrName, opts, fn) {
  const callback = typeof opts === 'function' ? opts : fn;
  const launchOpts = typeof opts === 'function' ? {} : (opts || {});
  const platform = typeof platformOrName === 'string' ? PLATFORMS[platformOrName] : platformOrName;
  if (!platform) throw new Error(`不支持的平台：${platformOrName}（可选 boss, liepin）`);
  const session = await launch(platform, launchOpts);
  try {
    return await callback({ ...session, platform });
  } finally {
    await session.close();
  }
}

/** 等待页面进入可读状态。验证码/风控页只提示本人在窗口内处理，程序不做任何绕过；无头模式下不盲等，直接返回 challenge */
async function settle(page, platform, { challengeWaitMs = 10 * 60 * 1000, headless = false, log = console.log } = {}) {
  const started = Date.now();
  let notified = false;
  for (;;) {
    const title = await page.title().catch(() => '');
    const state = platform.detectState(page.url(), title);
    if (state === 'ok' || state === 'need_login') return state;
    const waited = Date.now() - started;
    if (state === 'checking' && waited < 20000) {
      await sleep(1000);
      continue;
    }
    if (headless) {
      log(`[${platform.LABEL}] 无头模式下命中平台验证页面（${page.url().slice(0, 100)}｜${title}），无法人工操作，已立即跳过。`);
      return 'challenge';
    }
    if (!notified) {
      log(`[${platform.LABEL}] 出现平台验证页面（${page.url().slice(0, 120)}｜${title}），请在打开的浏览器窗口里自己完成验证；最多等待 ${+(challengeWaitMs / 60000).toFixed(1)} 分钟。`);
      notified = true;
    }
    if (waited > challengeWaitMs) return 'challenge';
    await sleep(3000);
  }
}

function traceLog(tag, message, log = console.log) {
  const now = new Date();
  const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`;
  log(`[TRACE][${tag}] ${ts} ${message}`);
}

function emitProgress(stage, current, total, detail, log = console.log) {
  traceLog('PROGRESS', JSON.stringify({ stage, current, total, detail }), log);
}

function collectResponses(page, platform, log = console.log) {
  const batches = [];
  const onResponse = async (res) => {
    if (!platform.isSearchResponse(res.url())) return;
    const t0 = Date.now();
    try {
      const text = await res.text();
      const elapsed = Date.now() - t0;
      const u = (() => { try { const parsed = new URL(res.url()); return `${parsed.pathname}${parsed.search.slice(0, 60)}`; } catch { return res.url().slice(0, 90); } })();
      const status = typeof res.status === 'function' ? res.status() : 200;
      const method = typeof res.request === 'function' && res.request() ? res.request().method() : 'GET';
      traceLog('NET', `${method} ${u} status=${status} bytes=${Buffer.byteLength(text, 'utf8')} latency=${elapsed}ms`, log);
      const json = JSON.parse(text);
      batches.push({ url: res.url(), json, at: Date.now() });
    } catch (_) { /* 非 JSON 或已被释放，忽略 */ }
  };
  page.on('response', onResponse);
  return {
    batches,
    dispose: () => {
      if (typeof page.off === 'function') page.off('response', onResponse);
      else if (typeof page.removeListener === 'function') page.removeListener('response', onResponse);
    },
  };
}

async function waitForBatches(batches, fromIndex, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (batches.length > fromIndex) {
      // 给同一次滚动触发的并发包留 300ms 收齐
      await sleep(300);
      return batches.slice(fromIndex);
    }
    await sleep(300);
  }
  return [];
}

/** 模拟人类向下滚动职位列表：自动识别独立列表滚动容器（如猎聘 .job-list-box）或主文档滚动（如 BOSS），避开右侧详情区，收到新批次即停 */
async function scrollJobListForNextBatch(page, batches, fromIndex, log = console.log) {
  const targetInfo = await page.evaluate(() => {
    const listBox = document.querySelector('.job-list-box, .search-job-result');
    if (listBox) {
      const style = getComputedStyle(listBox);
      if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && listBox.scrollHeight > listBox.clientHeight + 40) {
        const r = listBox.getBoundingClientRect();
        return {
          mode: 'container',
          x: Math.max(80, Math.min(r.left + r.width / 2, window.innerWidth - 100)),
          y: Math.max(160, Math.min(r.top + r.height / 2, window.innerHeight - 120)),
        };
      }
    }
    const cards = document.querySelectorAll('.job-card-box, .job-card-wrapper, li.job-card-box, [class*="job-card"]');
    const target = cards[cards.length - 1] || cards[0];
    if (target) {
      const r = target.getBoundingClientRect();
      return {
        mode: 'window',
        x: Math.max(80, Math.min(r.left + r.width / 2, 360)),
        y: Math.max(160, Math.min(r.top + r.height / 2, window.innerHeight - 120)),
      };
    }
    return { mode: 'window', x: 240, y: 480 };
  }).catch(() => ({ mode: 'window', x: 240, y: 480 }));

  await page.mouse.move(targetInfo.x, targetInfo.y).catch(() => {});

  for (let step = 0; step < 12; step += 1) {
    if (batches.length > fromIndex) return true;
    const delta = jitter(520, 900);
    await page.mouse.wheel(0, delta).catch(() => {});
    const scrollInfo = await page.evaluate(({ mode, d, toLast }) => {
      const cards = document.querySelectorAll('.job-card-box, .job-card-wrapper, li.job-card-box, [class*="job-card"]');
      if (mode === 'container') {
        const box = document.querySelector('.job-list-box, .search-job-result');
        if (box) {
          box.scrollTop += d;
          if (toLast) box.scrollTop = box.scrollHeight;
          return {
            top: Math.round(box.scrollTop),
            height: Math.round(box.scrollHeight),
            cards: cards.length,
            atBottom: box.scrollTop + box.clientHeight >= box.scrollHeight - 40,
          };
        }
      }
      window.scrollBy(0, d);
      if (toLast) {
        const last = cards[cards.length - 1];
        if (last) last.scrollIntoView({ behavior: 'auto', block: 'end' });
      }
      const el = document.scrollingElement || document.documentElement;
      return {
        top: Math.round(el.scrollTop),
        height: Math.round(el.scrollHeight),
        cards: cards.length,
        atBottom: el.scrollTop + window.innerHeight >= el.scrollHeight - 40,
      };
    }, { mode: targetInfo.mode, d: delta, toLast: step >= 1 }).catch(() => ({ top: 0, height: 0, cards: 0, atBottom: false }));

    traceLog('DOM', `scroll step=${step + 1} mode=${targetInfo.mode} delta=+${delta}px offset=${scrollInfo.top}/${scrollInfo.height} cards=${scrollInfo.cards} atBottom=${scrollInfo.atBottom}`, log);

    await sleep(jitter(350, 700));
    if (batches.length > fromIndex) return true;

    if (scrollInfo.atBottom) {
      await sleep(jitter(800, 1400));
      if (batches.length > fromIndex) return true;
      await page.mouse.wheel(0, 600).catch(() => {});
      await sleep(jitter(800, 1200));
      if (batches.length > fromIndex) return true;
    }
  }
  return batches.length > fromIndex;
}

async function crawlKeyword(page, platform, keyword, opts, log) {
  const collector = collectResponses(page, platform, log);
  const { batches } = collector;
  const jobs = [];
  const seen = new Set();
  const pages = Math.max(1, Math.min(Number(opts.pages || 10), LIMITS.maxPages));
  const city = opts.city !== undefined ? opts.city : (opts[`${platform.NAME}-city`] || '');
  if (city && !platform.cityCode(city)) {
    log(`[${platform.LABEL}] 未识别城市「${city}」，将不限城市（全国）搜索；也可直接传平台城市代码。`);
  }
  let status = 'ok';

  const addCards = (json) => {
    let added = 0;
    for (const card of platform.extractCards(json)) {
      const job = platform.normalizeCard(card, { keyword });
      if (!job.jobId || seen.has(job.jobId)) continue;
      seen.add(job.jobId);
      jobs.push(job);
      added += 1;
      traceLog('PARSE', JSON.stringify({
        platform: platform.NAME,
        job_id: job.jobId,
        title: (job.title || '').slice(0, 28),
        company: (job.company || '').slice(0, 20),
        salary: job.salary || '',
        city: job.city || '',
      }), log);
    }
    return added;
  };

  try {
    for (let p = 0; p < pages; p += 1) {
      const from = batches.length;
      if (p === 0 || platform.pagingMode === 'url') {
        const targetUrl = platform.searchUrl({ keyword, city, page: p });
        const navStart = Date.now();
        await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        traceLog('NET', `NAVIGATE ${targetUrl.slice(0, 110)} elapsed=${Date.now() - navStart}ms`, log);
        const state = await settle(page, platform, { log, headless: Boolean(opts._headless), challengeWaitMs: Number(opts['challenge-wait-min'] || 10) * 60 * 1000 });
        if (state !== 'ok') {
          status = state;
          break;
        }
      } else {
        await scrollJobListForNextBatch(page, batches, from, log);
      }

      const newBatches = await waitForBatches(batches, from, p === 0 ? 20000 : 12000);
      if (!newBatches.length) {
        log(`[${platform.LABEL}] 「${city || '全国'} · ${keyword}」第 ${p + 1} 页未加载出更多职位（已到底部），自动结束本词采集`);
        if (p === 0) status = 'no_data';
        break;
      }

      let added = 0;
      let rawCount = 0;
      let hasMoreFlag = true;
      for (const b of newBatches) {
        const cards = platform.extractCards(b.json);
        rawCount += cards.length;
        added += addCards(b.json);
        if (platform.hasMore && !platform.hasMore(b.json)) hasMoreFlag = false;
      }

      log(`[${platform.LABEL}] 「${city || '全国'} · ${keyword}」第 ${p + 1} 页：新增 ${added} 条（本词累计 ${jobs.length} 条）`);
      if (added === 0) {
        log(`[${platform.LABEL}] 「${city || '全国'} · ${keyword}」无新增职位，已到底部，自动结束本词采集`);
        break;
      }
      if (platform.NAME === 'liepin' && rawCount < platform.PAGE_SIZE) {
        log(`[${platform.LABEL}] 「${city || '全国'} · ${keyword}」本页不足 ${platform.PAGE_SIZE} 条，已到最后一页`);
        break;
      }
      if (!hasMoreFlag) {
        log(`[${platform.LABEL}] 「${city || '全国'} · ${keyword}」平台返回 hasMore=false，已到最后一页，自动结束本词采集`);
        break;
      }
      await sleep(jitter(2000, 4500));
    }
    return { jobs, status };
  } finally {
    collector.dispose();
  }
}

const CSV_COLUMNS = [
  ['platform', '平台'], ['title', '职位'], ['company', '公司'], ['salary', '薪资'], ['city', '城市'], ['district', '区域'],
  ['experience', '经验'], ['degree', '学历'], ['industry', '行业'], ['scale', '规模'], ['recruiterName', '招聘人'],
  ['recruiterTitle', '招聘人职位'], ['recruiterType', '招聘方类型'], ['blocked', '已屏蔽'], ['blockReason', '屏蔽原因'],
  ['riskFlags', '风险提示'], ['description', '职位描述与任职要求'], ['publishTime', '更新时间'], ['keyword', '搜索词'], ['url', '链接'],
];

function toCsv(jobs) {
  const esc = (v) => {
    const s = Array.isArray(v) ? v.join('|') : v === true ? '是' : v === false ? '' : String(v ?? '');
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [CSV_COLUMNS.map((c) => c[1]).join(',')];
  for (const job of jobs) lines.push(CSV_COLUMNS.map(([k]) => esc(job[k])).join(','));
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

/** 在已打开的持久化会话里逐条抓取完整职位职责与任职要求：自动补齐缺失 JD，并对已有 JD 检测变化更新 */
async function enrichJobsInSession(page, platform, db, targets, opts, log = console.log) {
  let enriched = 0;
  let updated = 0;
  let unchanged = 0;
  let failed = 0;
  const challengeWaitMs = Number(opts['challenge-wait-min'] || 10) * 60 * 1000;
  for (let i = 0; i < targets.length; i += 1) {
    const item = targets[i];
    if (!item.url) continue;
    emitProgress('补抓 JD', i + 1, targets.length, `${platform.LABEL} · ${item.title || item.jobId}`, log);
    try {
      const navT0 = Date.now();
      await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      traceLog('NET', `GET detail job_id=${item.jobId} elapsed=${Date.now() - navT0}ms`, log);
      const state = await settle(page, platform, { log, headless: Boolean(opts._headless), challengeWaitMs });
      if (state === 'need_login' || state === 'challenge') {
        log(`[${platform.LABEL}] 抓取详情遇到 ${state}，已停止本批详情抓取（补齐 ${enriched} / 变更更新 ${updated} / 未变 ${unchanged}，下次采集自动续补）`);
        return { enriched, updated, unchanged, failed, status: state };
      }
      await sleep(jitter(1200, 2200));
      const domT0 = Date.now();
      const desc = await platform.extractDescription(page);
      traceLog('DOM', `extractDescription job_id=${item.jobId} hit=${Boolean(desc && desc.length >= 15)} chars=${desc ? desc.length : 0} elapsed=${Date.now() - domT0}ms`, log);
      if (desc && desc.length >= 15) {
        const sqlT0 = Date.now();
        const res = store.updateJobDescription(db, { platform: platform.NAME, jobId: item.jobId, description: desc });
        traceLog('SQL', `UPDATE jobs SET description job_id=${item.jobId} changed=${Boolean(res.changed)} elapsed=${Date.now() - sqlT0}ms`, log);
        item.description = desc;
        if (!res.hadPrevious) {
          enriched += 1;
          log(`[${platform.LABEL}] 补齐完整 JD (${i + 1}/${targets.length})：${item.title}（${desc.length} 字）`);
        } else if (res.changed) {
          updated += 1;
          log(`[${platform.LABEL}] 检测到 JD 变化并更新 (${i + 1}/${targets.length})：${item.title}（${desc.length} 字）`);
        } else {
          unchanged += 1;
        }
      } else {
        failed += 1;
        log(`[${platform.LABEL}] 详情正文为空，跳过：${item.title}`);
      }
    } catch (err) {
      failed += 1;
      log(`[${platform.LABEL}] 详情抓取异常（${item.title}）：${err.message}`);
    }
    if (i < targets.length - 1) await sleep(jitter(2000, 3800));
  }
  return { enriched, updated, unchanged, failed, status: 'ok' };
}

async function runCrawl(opts, log = console.log) {
  const platformNames = splitList(opts.platforms, ['liepin', 'boss']);
  const unknown = platformNames.filter((n) => !PLATFORMS[n]);
  if (unknown.length) throw new Error(`不支持的平台：${unknown.join(',')}（可选 boss, liepin）`);
  const keywords = splitList(opts.keywords, DEFAULT_KEYWORDS).slice(0, LIMITS.maxKeywords);
  const headless = opts.headless === '1';
  const background = opts.background !== '0';
  const startedAt = new Date();
  const runId = runIdOf(startedAt);
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_search_crawl', runId);
  fs.mkdirSync(outDir, { recursive: true });

  const lock = acquireRunLock(LOCK_FILE, { runId, command: 'crawl' });
  if (!lock.acquired) throw new Error(`已有采集任务在运行（PID ${lock.holder && lock.holder.pid}），请等它结束`);

  const blocklist = loadBlocklist(opts.blocklist);
  const db = store.open(opts.db);
  const summary = { runId, outDir, blocklistSource: blocklist.source, platforms: {} };
  const allJobs = [];
  try {
    for (const name of platformNames) {
      const platform = PLATFORMS[name];
      const cities = resolveCities(opts, platform);
      const result = { status: 'ok', cities, keywords: {}, jobs: 0 };
      summary.platforms[name] = result;
      let context = null;
      try {
        const effectiveHeadless = Boolean(headless || (background && name === 'liepin'));
        const launched = await launch(platform, { headless, background });
        context = launched.context;
        const { page } = launched;
        let stoppedPlatform = false;
        const totalCombos = Math.max(1, cities.length * keywords.length);
        let comboIndex = 0;
        for (const city of cities) {
          for (const keyword of keywords) {
            comboIndex += 1;
            emitProgress('采集列表', comboIndex, totalCombos, `${platform.LABEL} · ${city || '全国'} · ${keyword}`, log);
            const { jobs, status } = await crawlKeyword(page, platform, keyword, { ...opts, city, _headless: effectiveHeadless }, log);
            const key = cities.length > 1 ? `${city}|${keyword}` : keyword;
            result.keywords[key] = { status, jobs: jobs.length };
            for (const job of jobs) Object.assign(job, evaluateCompany(job, blocklist));
            if (jobs.length) {
              const sqlT0 = Date.now();
              const up = store.upsertJobs(db, jobs);
              traceLog('SQL', `upsertJobs platform=${name} rows=${jobs.length} inserted=${up.inserted} updated=${up.updated} elapsed=${Date.now() - sqlT0}ms`, log);
            }
            allJobs.push(...jobs);
            result.jobs += jobs.length;
            if (status === 'need_login') {
              result.status = 'need_login';
              log(`[${platform.LABEL}] 需要登录：请先运行 node engine/job_crawler.cjs login --platform=${name}`);
              stoppedPlatform = true;
              break;
            }
            if (status === 'challenge') {
              result.status = 'challenge';
              await page.screenshot({ path: path.join(outDir, `${name}_challenge.png`) }).catch(() => {});
              log(`[${platform.LABEL}] 验证未完成，已停止该平台的采集`);
              stoppedPlatform = true;
              break;
            }
            await sleep(jitter(8000, 15000));
          }
          if (stoppedPlatform) break;
        }
        // 列表采集完成后，默认自动抓取缺失 JD 并复检超过 7 天的旧 JD（--enrich=0 可关闭）
        const enrichLimit = opts.enrich === undefined ? 30 : Math.max(0, Math.min(Number(opts.enrich) || 0, 100));
        if (!stoppedPlatform && enrichLimit > 0) {
          const pending = store.listJobsNeedingDescription(db, { platform: name, limit: enrichLimit, refreshDays: Number(opts['refresh-days'] || 7) });
          if (pending.length) {
            log(`[${platform.LABEL}] 列表采集完成，开始自动抓取/复检 ${pending.length} 条职位的完整岗位职责与任职要求...`);
            const enrichRes = await enrichJobsInSession(page, platform, db, pending, { ...opts, _headless: effectiveHeadless }, log);
            result.enriched = enrichRes.enriched;
            result.jdUpdated = enrichRes.updated;
            const descMap = new Map(pending.filter((p) => p.description).map((p) => [`${p.platform}:${p.jobId}`, p.description]));
            for (const job of allJobs) {
              const d = descMap.get(`${job.platform}:${job.jobId}`);
              if (d) job.description = d;
            }
          }
        }
      } finally {
        if (context) await context.close().catch(() => {});
      }
    }

    const sqlFinalT0 = Date.now();
    const counts = store.upsertJobs(db, allJobs);
    traceLog('SQL', `upsertJobs(final) rows=${allJobs.length} inserted=${counts.inserted} updated=${counts.updated} elapsed=${Date.now() - sqlFinalT0}ms`, log);
    const profile = loadCandidateProfile(opts.profile);
    emitProgress('AI 匹配打分', 0, Math.max(1, allJobs.length), '正在计算全库五维匹配向量', log);
    let scoreTraceCount = 0;
    const scoreT0 = Date.now();
    const scored = store.scoreAllJobs(db, (job) => {
      const r = scoreJob(job, profile);
      scoreTraceCount += 1;
      if (scoreTraceCount <= 40 || scoreTraceCount % 15 === 0) {
        const d = r.dimensions || {};
        traceLog('SCORE', `job_id=${job.jobId || job.job_id} vec={func:${d.functionalFit ?? 0},ind:${d.industryFit ?? 0},mgmt:${d.managementScopeFit ?? 0},scale:${d.businessScaleFit ?? 0},ai:${d.differentiatedEdge ?? 0}} -> total=${r.score} (${r.tierLabel})`, log);
      }
      return r;
    });
    emitProgress('AI 匹配打分', scored.total, Math.max(1, scored.total), `完成 ${scored.total} 条评分（强烈推荐 ${scored.strong}）`, log);
    traceLog('SQL', `scoreAllJobs updated=${scored.total} strong=${scored.strong} recommended=${scored.recommended} elapsed=${Date.now() - scoreT0}ms`, log);
    log(`[匹配引擎] 已按简历画像更新全库匹配分：共 ${scored.total} 条（强烈推荐 ${scored.strong}，建议投递 ${scored.recommended}）`);
    const blocked = allJobs.filter((j) => j.blocked);
    const hidden = allJobs.filter((j) => !j.blocked && (j.riskFlags || []).includes('hidden_company'));
    Object.assign(summary, {
      total: allJobs.length,
      inserted: counts.inserted,
      updated: counts.updated,
      blocked: blocked.length,
      blockedSamples: blocked.slice(0, 20).map((j) => `${j.platform}｜${j.company}｜${j.title}｜${j.blockReason}`),
      hiddenCompany: hidden.length,
      dbPath: db.name,
    });

    const lean = allJobs.map(({ raw, ...rest }) => rest);
    fs.writeFileSync(path.join(outDir, 'jobs.jsonl'), lean.map((j) => JSON.stringify(j)).join('\n'), 'utf8');
    fs.writeFileSync(path.join(outDir, 'jobs.csv'), toCsv(lean), 'utf8');
    const status = Object.values(summary.platforms).every((p) => p.status === 'ok') ? 'ok' : 'partial';
    summary.status = status;
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    store.recordRun(db, { runId, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), platforms: platformNames, keywords, status, summary });
    return summary;
  } finally {
    db.close();
    releaseRunLock(LOCK_FILE, lock.record);
  }
}

async function runLogin(opts, log = console.log) {
  const platform = PLATFORMS[opts.platform];
  if (!platform) throw new Error('请指定 --platform=boss 或 --platform=liepin');
  const waitMs = Number(opts['wait-min'] || 10) * 60 * 1000;
  let context = null;
  try {
    const launched = await launch(platform, { headless: false });
    context = launched.context;
    const { page, profileDir } = launched;
    log(`[${platform.LABEL}] 已打开登录/验证窗口（Profile：${profileDir}），最多等待 ${waitMs / 60000} 分钟。`);
    await page.goto(platform.LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    await sleep(2500);

    // 若本身已有登录 Cookie，主动打开搜索页以触发并展示可能存在的安全/短信验证，避免直接判定已登录而闪退
    const initiallyLoggedIn = await platform.isLoggedIn(page);
    if (initiallyLoggedIn) {
      log(`[${platform.LABEL}] 检测到已有登录态，正在打开搜索页检查是否需要通过安全验证...`);
      await page.goto(platform.searchUrl({ keyword: '电商总监', city: '广州', page: 0 }), { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
      await sleep(2500);
      const initTitle = await page.title().catch(() => '');
      const initState = platform.detectState(page.url(), initTitle);
      if (initState === 'ok') {
        log(`[${platform.LABEL}] 登录态正常且无安全验证。窗口将保持打开（供你核对或切换账号），手动关闭浏览器窗口即可结束。`);
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, waitMs);
          context.once('close', () => { clearTimeout(timer); resolve(); });
        });
        return { platform: platform.NAME, loggedIn: true };
      }
      log(`[${platform.LABEL}] 检测到平台安全验证页，请在打开的浏览器窗口中完成验证，通过后将自动保存并关闭...`);
    } else {
      log(`[${platform.LABEL}] 请在打开的浏览器窗口里扫码或输入验证码登录。`);
    }

    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (page.isClosed()) {
        log(`[${platform.LABEL}] 浏览器窗口已关闭。`);
        return { platform: platform.NAME, loggedIn: initiallyLoggedIn };
      }
      await sleep(2500);
      const title = await page.title().catch(() => '');
      const state = platform.detectState(page.url(), title);
      if (state === 'challenge' || state === 'checking') continue;
      if (await platform.isLoggedIn(page)) {
        log(`[${platform.LABEL}] 已检测到登录与验证全部通过，状态已保存在独立 Profile 中。`);
        await sleep(3000);
        return { platform: platform.NAME, loggedIn: true };
      }
    }
    log(`[${platform.LABEL}] 等待超时，未检测到登录或验证通过。`);
    return { platform: platform.NAME, loggedIn: false };
  } finally {
    if (context) await context.close().catch(() => {});
  }
}

async function runEnrich(opts, log = console.log) {
  const platform = PLATFORMS[opts.platform];
  if (!platform) throw new Error('请指定 --platform=boss 或 --platform=liepin');
  const limit = Math.max(1, Math.min(Number(opts.limit || 20), 60));
  const startedAt = new Date();
  const runId = runIdOf(startedAt);
  const lock = acquireRunLock(LOCK_FILE, { runId, command: 'enrich', platform: platform.NAME });
  if (!lock.acquired) throw new Error(`已有采集任务在运行（PID ${lock.holder && lock.holder.pid}），请等它结束`);

  const db = store.open(opts.db);
  let context = null;
  try {
    const targets = store.listJobsNeedingDescription(db, {
      platform: platform.NAME,
      status: opts.status || 'all',
      jobId: opts['job-id'],
      limit,
    });
    if (!targets.length) {
      log(`[${platform.LABEL}] 没有待补抓完整 JD 的职位。`);
      return { platform: platform.NAME, total: 0, enriched: 0, failed: 0, status: 'ok' };
    }
    log(`[${platform.LABEL}] 开始补抓 ${targets.length} 条职位的岗位职责与任职要求...`);
    const effectiveHeadless = Boolean(opts.headless === '1' || (opts.background !== '0' && platform.NAME === 'liepin'));
    const launched = await launch(platform, { headless: opts.headless === '1', background: opts.background !== '0' });
    context = launched.context;
    const res = await enrichJobsInSession(launched.page, platform, db, targets, { ...opts, _headless: effectiveHeadless }, log);
    const profile = loadCandidateProfile(opts.profile);
    store.scoreAllJobs(db, (job) => scoreJob(job, profile), { platform: platform.NAME });
    log(`[${platform.LABEL}] 详情补抓完成：成功 ${res.enriched} / ${targets.length} 条，并已按最新 JD 重算匹配分。`);
    return { platform: platform.NAME, total: targets.length, ...res };
  } finally {
    if (context) await context.close().catch(() => {});
    db.close();
    releaseRunLock(LOCK_FILE, lock.record);
  }
}

function runScore(opts, log = console.log) {
  const profile = loadCandidateProfile(opts.profile);
  const db = store.open(opts.db);
  try {
    const res = store.scoreAllJobs(db, (job) => scoreJob(job, profile), { platform: opts.platform });
    log(`已按简历画像（${profile.source}）重算 ${res.total} 条职位：强烈推荐 ${res.strong} 条，建议投递 ${res.recommended} 条`);
    return { ...res, profileSource: profile.source };
  } finally {
    db.close();
  }
}

function runReevaluate(opts, log = console.log) {
  const blocklist = loadBlocklist(opts.blocklist);
  const db = store.open(opts.db);
  try {
    const res = store.reevaluateBlocked(db, (job) => evaluateCompany(job, blocklist));
    log(`已按 ${blocklist.source} 重新判定 ${res.total} 条职位，其中屏蔽 ${res.blocked} 条`);
    return res;
  } finally {
    db.close();
  }
}

/** 人工伴随采集：打开独立 Profile 窗口由你正常登录、搜索、翻页，脚本被动记录页面加载出的职位并实时过滤入库 */
async function runWatch(opts, log = console.log) {
  const platform = PLATFORMS[opts.platform];
  if (!platform) throw new Error('请指定 --platform=boss 或 --platform=liepin');
  const startedAt = new Date();
  const runId = runIdOf(startedAt);
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_search_crawl', `${runId}_watch_${platform.NAME}`);
  fs.mkdirSync(outDir, { recursive: true });

  const lock = acquireRunLock(LOCK_FILE, { runId, command: 'watch', platform: platform.NAME });
  if (!lock.acquired) throw new Error(`已有采集任务在运行（PID ${lock.holder && lock.holder.pid}），请等它结束`);

  const blocklist = loadBlocklist(opts.blocklist);
  const db = store.open(opts.db);
  const seen = new Map();
  const keyword = splitList(opts.keyword || opts.keywords, [''])[0] || '';
  const cities = resolveCities(opts, platform).slice(0, LIMITS.maxWatchTabs);
  const startUrls = keyword
    ? cities.map((city) => {
        if (city && !platform.cityCode(city)) {
          log(`[${platform.LABEL}] 未识别城市「${city}」，将按全国打开搜索页。`);
        }
        return { city, url: platform.searchUrl({ keyword, city, page: 0 }) };
      })
    : [{ city: cities[0] || '全国', url: platform.HOME_URL }];

  let context = null;
  try {
    const launched = await launch(platform, { headless: false });
    context = launched.context;
    const { page, profileDir, openPage } = launched;
    context.on('response', async (res) => {
      if (!platform.isSearchResponse(res.url())) return;
      try {
        const json = JSON.parse(await res.text());
        const cards = platform.extractCards(json);
        if (!cards.length) return;
        const fresh = [];
        let blockedCount = 0;
        for (const card of cards) {
          const job = platform.normalizeCard(card, { keyword: keyword || 'watch' });
          if (!job.jobId || seen.has(job.jobId)) continue;
          Object.assign(job, evaluateCompany(job, blocklist));
          if (job.blocked) blockedCount += 1;
          seen.set(job.jobId, job);
          fresh.push(job);
        }
        if (fresh.length) {
          store.upsertJobs(db, fresh);
          log(`[${platform.LABEL}] 新捕获 ${fresh.length} 条（其中屏蔽 ${blockedCount} 条）｜本次累计 ${seen.size} 条`);
        }
      } catch (_) { /* 忽略非 JSON 或已关闭响应 */ }
    });

    log(`[${platform.LABEL}] 伴随采集已启动（Profile：${profileDir}｜目标城市：${cities.join('、')}）。`);
    log('请在打开的浏览器窗口中正常登录、搜索并翻页（多城市已自动打开对应标签页）；完成后回到此终端按回车（或直接关闭浏览器窗口）即可导出 CSV。');
    await page.goto(startUrls[0].url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    for (let i = 1; i < startUrls.length; i += 1) {
      await openPage(startUrls[i].url).catch(() => {});
    }

    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      context.on('close', finish);
      const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
      rl.once('line', () => { rl.close(); finish(); });
      context.once('close', () => { try { rl.close(); } catch (_) {} });
    });

    const allJobs = Array.from(seen.values());
    const lean = allJobs.map(({ raw, ...rest }) => rest);
    const blocked = allJobs.filter((j) => j.blocked);
    const hidden = allJobs.filter((j) => !j.blocked && (j.riskFlags || []).includes('hidden_company'));
    const summary = {
      runId, mode: 'watch', platform: platform.NAME, status: 'ok', outDir,
      blocklistSource: blocklist.source, total: allJobs.length, blocked: blocked.length,
      hiddenCompany: hidden.length, dbPath: db.name,
    };
    fs.writeFileSync(path.join(outDir, 'jobs.jsonl'), lean.map((j) => JSON.stringify(j)).join('\n'), 'utf8');
    fs.writeFileSync(path.join(outDir, 'jobs.csv'), toCsv(lean), 'utf8');
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    store.recordRun(db, { runId, startedAt: startedAt.toISOString(), endedAt: new Date().toISOString(), platforms: [platform.NAME], keywords: keyword ? [keyword] : ['watch'], status: 'ok', summary });
    return summary;
  } finally {
    if (context) await context.close().catch(() => {});
    db.close();
    releaseRunLock(LOCK_FILE, lock.record);
  }
}

function runList(opts, log = console.log) {
  const db = store.open(opts.db);
  try {
    const rows = store.listCandidates(db, {
      platform: opts.platform,
      city: opts.city,
      status: opts.status || 'new',
      includeBlocked: opts['include-blocked'] === '1',
      limit: opts.limit || 30,
    });
    if (!rows.length) {
      log('职位库中暂无符合条件的候选职位。');
      return rows;
    }
    log(`候选职位（共展示 ${rows.length} 条）：`);
    for (const r of rows) {
      const flag = r.riskFlags.length ? ` [${r.riskFlags.join(',')}]` : '';
      log(`  [${r.platform}] ${r.title} | ${r.company || '(未公开)'} | ${r.salary} | ${r.city}${flag} | ${r.url}`);
    }
    return rows;
  } finally {
    db.close();
  }
}

function printHelp() {
  console.log(`求职职位只读采集
  login   --platform=boss|liepin                 打开独立 Profile 的登录页，由你扫码登录
  watch   --platform=boss|liepin [--keyword=业务运营总监] [--city=上海,深圳,杭州]
                                                  人工浏览伴随采集（支持逗号分隔多城市自动开多标签；你翻页、程序实时屏蔽入库并导出 CSV）
  crawl   --platforms=liepin,boss --keywords=业务运营总监,增长负责人 --city=上海,深圳,杭州 --pages=10 [--enrich=15]
          [--boss-city=代码] [--liepin-city=代码] [--headless=1] [--challenge-wait-min=10]
  enrich  --platform=boss|liepin [--limit=20] [--status=all|shortlisted|new] [--job-id=xxx]
                                                  为库里缺少 JD 的未屏蔽职位补抓完整岗位职责与任职要求
  score   [--platform=boss|liepin]                按简历画像重算全库职位匹配分（0-100）并排序
  list    [--platform=boss|liepin] [--city=上海] [--limit=30] [--include-blocked=1]
                                                  查看库里未屏蔽的候选职位
  reeval                                          屏蔽名单修改后重新判定库里全部职位
说明：只读取搜索结果，不点击沟通/投递；遇到验证码请在浏览器窗口内自己处理。`);
}

async function main() {
  const { command, opts } = parseArgs(process.argv.slice(2));
  if (command === 'crawl') {
    const summary = await runCrawl(opts);
    console.log(JSON.stringify({ status: summary.status, total: summary.total, inserted: summary.inserted, blocked: summary.blocked, hiddenCompany: summary.hiddenCompany, outDir: summary.outDir, platforms: summary.platforms }, null, 2));
    if (summary.status !== 'ok') process.exitCode = 2;
  } else if (command === 'watch') {
    const summary = await runWatch(opts);
    console.log(JSON.stringify({ status: summary.status, total: summary.total, blocked: summary.blocked, hiddenCompany: summary.hiddenCompany, outDir: summary.outDir }, null, 2));
  } else if (command === 'list') {
    runList(opts);
  } else if (command === 'login') {
    const res = await runLogin(opts);
    if (!res.loggedIn) process.exitCode = 2;
  } else if (command === 'enrich') {
    const res = await runEnrich(opts);
    console.log(JSON.stringify(res, null, 2));
    if (res.status !== 'ok') process.exitCode = 2;
  } else if (command === 'score') {
    runScore(opts);
  } else if (command === 'reeval') {
    runReevaluate(opts);
  } else {
    printHelp();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, splitList, resolveCities, toCsv, launch, withPlatformSession, traceLog, emitProgress, crawlKeyword, enrichJobsInSession, settle, runCrawl, runEnrich, runScore, runWatch, runList, runLogin, runReevaluate, PLATFORMS, LIMITS };
