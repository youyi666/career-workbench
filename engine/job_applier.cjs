/**
 * @desc 求职自动投递执行器：复用 job_crawler.cjs 的 withPlatformSession / openPage，支持 Dry-run 预检截屏与 Live 人类节奏自动沟通/投递、每日防风控配额及遇滑块立即停止
 * @usage node engine/job_applier.cjs --live=0 --limit=5 --daily-limit=20
 * @keywords 求职 自动投递 队列 执行器 BOSS直聘 猎聘 dry-run 配额
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { GLOBAL_OUTPUT_DIR } = require('./config.cjs');
const { acquireRunLock, releaseRunLock } = require('./run_lock.cjs');
const { parseArgs, withPlatformSession, settle, PLATFORMS } = require('./job_crawler.cjs');
const { buildGreetingWithBasics } = require('./personal_dossier.cjs');
const store = require('./job_store.cjs');

const LOCK_FILE = path.join(GLOBAL_OUTPUT_DIR, 'locks', 'job_search_apply.lock');
const DEFAULT_DAILY_LIMIT = 20;

const APPLY_SELECTORS = {
  boss: [
    'a.btn-startchat',
    '.btn-startchat',
    'a:has-text("立即沟通")',
    'button:has-text("立即沟通")',
    'a:has-text("继续沟通")',
  ],
  liepin: [
    'button:has-text("聊一聊")',
    ':text-is("聊一聊")',
    ':text-is("投递简历")',
    ':text-is("立即投递")',
    ':text-is("立即沟通")',
    'button:has-text("投递简历")',
    'button:has-text("立即投递")',
    '[class*="apply-btn"]',
    '[class*="chat-btn"]',
  ],
};

const CHAT_INPUT_SELECTORS = {
  boss: [
    '#chat-input',
    '.chat-input',
    'div.input-area[contenteditable="true"]',
    'textarea[placeholder*="输入"]',
  ],
  liepin: [
    'textarea[placeholder*="输入"]',
    'div[contenteditable="true"]',
    '.im-input textarea',
  ],
};

const CHAT_SEND_SELECTORS = {
  boss: [
    'button.btn-send',
    '.btn-send',
    'button:has-text("发送")',
  ],
  liepin: [
    'button:has-text("发送")',
    '.send-btn',
  ],
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function jitter(minMs, maxMs) {
  return Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
}

function shanghaiDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d);
}

function runIdOf(d = new Date()) {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .format(d).replace(/:/g, '');
  return `${shanghaiDate(d).replace(/-/g, '')}_${t}`;
}

/** 按岗位、个人档案与简历版本生成默认打招呼话术（自动询问地点/作息/薪资基础信息） */
function buildDefaultGreeting(job, resumeVariant = 'default') {
  return buildGreetingWithBasics(job, undefined, resumeVariant);
}

async function findFirstVisible(page, selectors) {
  for (const sel of selectors) {
    try {
      const loc = page.locator(sel).first();
      if (await loc.isVisible({ timeout: 1200 }).catch(() => false)) {
        const text = (await loc.innerText().catch(() => '')).trim().slice(0, 30);
        return { locator: loc, selector: sel, text };
      }
    } catch (_) {}
  }
  return null;
}

/** 处理单条队列任务（支持 Dry-run 预检与 Live 真实投递） */
async function processSingleItem(session, platform, item, { live, outDir, log = console.log }) {
  if (!item.url) {
    return { status: 'failed', errorMsg: '缺少职位链接 URL' };
  }
  const tab = await session.openPage(item.url);
  try {
    const state = await settle(tab, platform, { headless: Boolean(session._headless), challengeWaitMs: 5000, log });
    if (state === 'need_login') {
      return { status: 'failed', stopPlatform: true, errorMsg: `${platform.LABEL}未登录，请先扫码登录` };
    }
    if (state === 'challenge') {
      const shot = path.join(outDir, `challenge_${item.platform}_${item.jobId}.png`);
      await tab.screenshot({ path: shot }).catch(() => {});
      return { status: 'failed', stopPlatform: true, errorMsg: `触发平台安全验证，已暂停并截图：${shot}` };
    }

    await sleep(jitter(1200, 2200));
    const applyBtn = await findFirstVisible(tab, APPLY_SELECTORS[platform.NAME] || []);
    const shotPath = path.join(outDir, `${live ? 'live_before' : 'dry_run'}_${item.platform}_${item.jobId}.png`);
    await tab.screenshot({ path: shotPath }).catch(() => {});

    if (!applyBtn) {
      return { status: 'failed', errorMsg: `未定位到沟通/投递按钮（截图：${shotPath}）`, screenshot: shotPath };
    }

    if (!live) {
      log(`[自动投递][Dry-run] 预检通过：${item.title}（${item.company}）｜已定位「${applyBtn.text || applyBtn.selector}」｜截图：${shotPath}`);
      return {
        status: 'pending',
        dryRunPassed: true,
        errorMsg: `Dry-run 预检通过：已定位「${applyBtn.text || applyBtn.selector}」（未发送，可转 LIVE 执行）`,
        screenshot: shotPath,
      };
    }

    // 避免对已沟通过的职位重复打招呼
    if (/继续沟通/.test(applyBtn.text || '')) {
      log(`[自动投递][Live] 跳过已沟通过职位：${item.title}（${item.company}）`);
      return {
        status: 'skipped',
        alreadyChatted: true,
        errorMsg: '检测到平台显示「继续沟通」，已自动跳过避免重复打招呼',
        screenshot: shotPath,
      };
    }

    // Live 真实投递：点击沟通/投递按钮，若弹出聊天输入框则发送定制打招呼话术
    await applyBtn.locator.click();
    await sleep(jitter(2000, 3500));

    const postTitle = await tab.title().catch(() => '');
    const postState = platform.detectState(tab.url(), postTitle);
    if (postState === 'challenge' || postState === 'need_login') {
      return { status: 'failed', stopPlatform: true, errorMsg: `点击投递后触发 ${postState}，已立即停止` };
    }

    const greeting = String(item.greetingText || '').trim();
    if (greeting) {
      const inputHit = await findFirstVisible(tab, CHAT_INPUT_SELECTORS[platform.NAME] || []);
      if (inputHit) {
        await inputHit.locator.click().catch(() => {});
        await inputHit.locator.fill(greeting).catch(async () => {
          await tab.keyboard.insertText(greeting);
        });
        await sleep(jitter(600, 1200));
        const sendHit = await findFirstVisible(tab, CHAT_SEND_SELECTORS[platform.NAME] || []);
        if (sendHit) {
          await sendHit.locator.click();
          await sleep(jitter(1000, 2000));
        } else {
          await tab.keyboard.press('Enter').catch(() => {});
          await sleep(jitter(1000, 2000));
        }
      }
    }

    const afterShot = path.join(outDir, `live_after_${item.platform}_${item.jobId}.png`);
    await tab.screenshot({ path: afterShot }).catch(() => {});
    log(`[自动投递][Live] 投递/沟通完成：${item.title}（${item.company}）`);
    return { status: 'applied', errorMsg: '', screenshot: afterShot };
  } catch (err) {
    return { status: 'failed', errorMsg: err.message || '投递过程异常' };
  } finally {
    await tab.close().catch(() => {});
  }
}

/** 批量执行 apply_queue 中的 pending 任务（按平台分组复用持久化浏览器会话） */
async function runApplyQueue(opts = {}, log = console.log) {
  const live = opts.live === '1' || opts.live === true;
  const dailyLimit = Math.max(1, Math.min(Number(opts['daily-limit'] || opts.dailyLimit || DEFAULT_DAILY_LIMIT), 100));
  const batchLimit = Math.max(1, Math.min(Number(opts.limit || 20), 60));
  const minDelayMs = Math.max(0, Number(opts['min-delay-ms'] ?? opts.minDelayMs ?? (live ? 15000 : 1200)));
  const maxDelayMs = Math.max(minDelayMs, Number(opts['max-delay-ms'] ?? opts.maxDelayMs ?? (live ? 35000 : 2500)));
  const withSessionFn = opts.withSessionFn || withPlatformSession;
  const processItemFn = opts.processItemFn || processSingleItem;

  const startedAt = new Date();
  const runId = runIdOf(startedAt);
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_apply', `${runId}_${live ? 'live' : 'dry'}`);
  fs.mkdirSync(outDir, { recursive: true });

  const lock = opts.skipLock ? { acquired: true, record: null } : acquireRunLock(LOCK_FILE, { runId, command: 'apply', live });
  if (!lock.acquired) {
    throw new Error(`已有自动投递任务在运行（PID ${lock.holder && lock.holder.pid}），请等它结束`);
  }

  const db = store.open(opts.db);
  try {
    let todayApplied = store.countTodayApplied(db);
    if (live && todayApplied >= dailyLimit) {
      log(`[自动投递] 今日已投递 ${todayApplied} 条，达到每日防风控配额上限（${dailyLimit} 条），已自动停止。`);
      return { status: 'quota_reached', live, todayApplied, dailyLimit, processed: 0, succeeded: 0, failed: 0, outDir };
    }

    const pending = store.listApplyQueue(db, {
      platform: opts.platform || undefined,
      status: 'pending',
      limit: batchLimit,
    }).filter((item) => !item.blocked);

    if (!pending.length) {
      log('[自动投递] 投递队列中没有待处理的岗位。');
      return { status: 'empty', live, todayApplied, dailyLimit, processed: 0, succeeded: 0, failed: 0, outDir };
    }

    // 按平台分组，每个平台仅启动一次持久化会话
    const byPlatform = new Map();
    for (const item of pending) {
      if (!PLATFORMS[item.platform]) continue;
      if (!byPlatform.has(item.platform)) byPlatform.set(item.platform, []);
      byPlatform.get(item.platform).push(item);
    }

    let processed = 0;
    let succeeded = 0;
    let failed = 0;
    let stoppedByQuota = false;
    const details = [];

    log(`[自动投递] 启动：模式=${live ? 'LIVE 真实投递' : 'DRY-RUN 预检（不发送）'}｜待处理 ${pending.length} 条｜今日配额 ${todayApplied}/${dailyLimit}`);

    for (const [platName, items] of byPlatform.entries()) {
      if (live && todayApplied >= dailyLimit) {
        stoppedByQuota = true;
        break;
      }
      const platform = PLATFORMS[platName];
      const headless = !live && platName === 'liepin' && opts.headless !== '0';

      await withSessionFn(platform, { headless }, async (session) => {
        session._headless = headless;
        for (let i = 0; i < items.length; i += 1) {
          if (live && todayApplied >= dailyLimit) {
            stoppedByQuota = true;
            log(`[自动投递] 已达到今日配额上限（${dailyLimit} 条），停止后续投递。`);
            break;
          }
          const item = items[i];
          store.updateApplyQueueItem(db, item.id, { status: 'applying', errorMsg: '' });
          const res = await processItemFn(session, platform, item, { live, outDir, log });
          processed += 1;

          store.markApplyResult(db, {
            id: item.id,
            status: res.status,
            dryRun: !live,
            errorMsg: res.errorMsg || '',
          });

          if (res.status === 'applied') {
            succeeded += 1;
            if (live) {
              todayApplied += 1;
              // 真实打招呼成功后自动建立/关联会话并记录我方招呼，为精准监控 HR 新回复建立基准
              try {
                const jobRow = db.prepare('SELECT recruiter_name, recruiter_title, company, title FROM jobs WHERE platform = ? AND job_id = ?').get(platName, String(item.jobId));
                const conv = store.upsertConversation(db, {
                  platform: platName,
                  jobId: String(item.jobId),
                  hrName: jobRow?.recruiter_name || 'HR',
                  hrTitle: jobRow?.recruiter_title || '',
                  company: item.company || jobRow?.company || '',
                  jobTitle: item.title || jobRow?.title || '',
                  status: 'active_ai',
                  aiMode: true,
                  tags: ['已打招呼待回复'],
                });
                const greeted = String(item.greetingText || '').trim();
                if (greeted) {
                  store.appendMessage(db, { conversationId: conv.id, sender: 'me', content: greeted, isDraft: false });
                }
              } catch (_) { /* 建会话失败不影响投递主结果 */ }
            }
          } else if (res.dryRunPassed) {
            succeeded += 1;
          } else if (res.status === 'skipped') {
            succeeded += 1;
          } else {
            failed += 1;
          }
          details.push({ id: item.id, platform: platName, jobId: item.jobId, title: item.title, ...res });

          if (res.stopPlatform) {
            log(`[自动投递][${platform.LABEL}] 命中风控/未登录，立即终止该平台本批队列。`);
            break;
          }
          if (i < items.length - 1 && maxDelayMs > 0) {
            await sleep(jitter(minDelayMs, maxDelayMs));
          }
        }
      });
    }

    const summary = {
      status: stoppedByQuota ? 'quota_reached' : (failed > 0 && succeeded === 0 ? 'failed' : 'ok'),
      runId,
      live,
      todayApplied,
      dailyLimit,
      processed,
      succeeded,
      failed,
      outDir,
      details,
    };
    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    log(`[自动投递] 结束：处理 ${processed} 条（成功 ${succeeded}，失败 ${failed}）｜今日真实投递 ${todayApplied}/${dailyLimit}`);
    return summary;
  } finally {
    db.close();
    if (!opts.skipLock) releaseRunLock(LOCK_FILE, lock.record);
  }
}

async function main() {
  const { opts } = parseArgs(['apply', ...process.argv.slice(2)]);
  const summary = await runApplyQueue(opts);
  console.log(JSON.stringify({
    status: summary.status,
    live: summary.live,
    processed: summary.processed,
    succeeded: summary.succeeded,
    failed: summary.failed,
    todayApplied: summary.todayApplied,
    dailyLimit: summary.dailyLimit,
    outDir: summary.outDir,
  }, null, 2));
  if (summary.status === 'failed') process.exitCode = 2;
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}

module.exports = {
  buildDefaultGreeting,
  runApplyQueue,
  processSingleItem,
  APPLY_SELECTORS,
  DEFAULT_DAILY_LIMIT,
};
