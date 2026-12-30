'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const store = require('../job_store.cjs');
const { runApplyQueue, buildDefaultGreeting } = require('../job_applier.cjs');

function setupTestDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-applier-test-'));
  const dbPath = path.join(dir, 'jobs.db');
  const db = store.open(dbPath);
  store.upsertJobs(db, [
    {
      platform: 'liepin', jobId: '9001', title: '电商运营总监', company: '星辰科技A',
      companyFullName: '', industry: '互联网', scale: '1000人', stage: '', city: '上海', district: '',
      salary: '40-60k', experience: '10年', degree: '本科', tags: [], recruiterName: '王女士',
      recruiterTitle: 'HR', recruiterType: 'company', url: 'https://www.liepin.com/a/9001.shtml',
      publishTime: '', keyword: '电商总监', raw: {}, blocked: false, blockReason: '', riskFlags: [],
    },
    {
      platform: 'boss', jobId: '9002', title: 'AI 增长负责人', company: '示例科技B',
      companyFullName: '', industry: '智能硬件', scale: '500人', stage: '', city: '深圳', district: '',
      salary: '50-80k', experience: '10年', degree: '本科', tags: [], recruiterName: '李先生',
      recruiterTitle: '总监', recruiterType: 'company', url: 'https://www.zhipin.com/job_detail/9002.html',
      publishTime: '', keyword: '电商总监', raw: {}, blocked: false, blockReason: '', riskFlags: [],
    },
    {
      platform: 'boss', jobId: '9003', title: '渠道总监', company: '示例科技C',
      companyFullName: '', industry: '互联网', scale: '500人', stage: '', city: '深圳', district: '',
      salary: '30-50k', experience: '10年', degree: '本科', tags: [], recruiterName: '陈先生',
      recruiterTitle: 'HR', recruiterType: 'company', url: 'https://www.zhipin.com/job_detail/9003.html',
      publishTime: '', keyword: '电商总监', raw: {}, blocked: false, blockReason: '', riskFlags: [],
    },
  ]);
  db.close();
  return { dir, dbPath };
}

test('job_store.apply_queue：入队去重、编辑话术、Dry-run 不改 jobs.status、Live 成功同步 jobs.status=applied', () => {
  const { dbPath } = setupTestDb();
  const db = store.open(dbPath);
  try {
    const enq = store.enqueueApplyJobs(db, [
      { platform: 'liepin', jobId: '9001', resumeVariant: 'default', greetingText: '你好，期待交流' },
      { platform: 'liepin', jobId: '9001', resumeVariant: 'ai', greetingText: '重复入队应跳过' },
    ]);
    assert.equal(enq.added, 1);
    assert.equal(enq.skipped, 1);

    const list1 = store.listApplyQueue(db);
    assert.equal(list1.length, 1);
    assert.equal(list1[0].greetingText, '你好，期待交流');

    store.updateApplyQueueItem(db, list1[0].id, { resumeVariant: 'ai', greetingText: '已修改话术' });
    const list2 = store.listApplyQueue(db);
    assert.equal(list2[0].resumeVariant, 'ai');
    assert.equal(list2[0].greetingText, '已修改话术');

    // Dry-run 成功：更新 apply_queue 状态，但不改 jobs.status 且不计入今日真实配额
    store.markApplyResult(db, { id: list1[0].id, status: 'applied', dryRun: true, errorMsg: 'Dry-run OK' });
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='9001'").get().status, 'new');
    assert.equal(store.countTodayApplied(db), 0);

    // Live 成功：同步将 jobs.status 更新为 applied 且计入今日配额
    store.markApplyResult(db, { id: list1[0].id, status: 'applied', dryRun: false });
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='9001'").get().status, 'applied');
    assert.equal(store.countTodayApplied(db), 1);
  } finally {
    db.close();
  }
});

test('runApplyQueue：支持 Dry-run、Live 每日配额拦截、以及命中风控时立即停止该平台', async () => {
  const { dbPath } = setupTestDb();
  const db = store.open(dbPath);
  store.enqueueApplyJobs(db, [
    { platform: 'liepin', jobId: '9001', resumeVariant: 'default', greetingText: buildDefaultGreeting({ title: '电商运营总监' }, 'default') },
    { platform: 'boss', jobId: '9002', resumeVariant: 'ai', greetingText: buildDefaultGreeting({ title: 'AI 增长负责人' }, 'ai') },
    { platform: 'boss', jobId: '9003', resumeVariant: 'default', greetingText: buildDefaultGreeting({ title: '渠道总监' }, 'default') },
  ]);
  db.close();

  const visited = [];
  const res = await runApplyQueue({
    db: dbPath,
    live: true,
    dailyLimit: 2,
    minDelayMs: 0,
    maxDelayMs: 0,
    skipLock: true,
    withSessionFn: async (plat, _opts, fn) => fn({ openPage: async () => ({}), platform: plat }),
    processItemFn: async (_session, plat, item) => {
      visited.push(`${plat.NAME}:${item.jobId}`);
      if (item.jobId === '9002') {
        return { status: 'failed', stopPlatform: true, errorMsg: '触发安全滑块' };
      }
      return { status: 'applied', errorMsg: '' };
    },
  }, () => {});

  assert.equal(res.succeeded, 1);
  assert.equal(res.failed, 1);
  // 9002 触发 stopPlatform 后，同平台的 9003 不应再继续尝试
  assert.deepEqual(visited, ['liepin:9001', 'boss:9002']);

  const dbCheck = store.open(dbPath);
  try {
    assert.equal(dbCheck.prepare("SELECT status FROM jobs WHERE job_id='9001'").get().status, 'applied');
    assert.equal(dbCheck.prepare("SELECT status FROM apply_queue WHERE job_id='9002'").get().status, 'failed');
    assert.equal(dbCheck.prepare("SELECT status FROM apply_queue WHERE job_id='9003'").get().status, 'pending');
    const convs = store.listConversations(dbCheck);
    assert.equal(convs.length, 1);
    assert.equal(convs[0].jobId, '9001');
    assert.ok(convs[0].tags.includes('已打招呼待回复'));
    const msgs = store.listMessages(dbCheck, convs[0].id);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].sender, 'me');
  } finally {
    dbCheck.close();
  }

  // Dry-run 预检通过应保持 pending，不消耗待投队列
  const dryRes = await runApplyQueue({
    db: dbPath,
    live: false,
    minDelayMs: 0,
    maxDelayMs: 0,
    skipLock: true,
    withSessionFn: async (plat, _opts, fn) => fn({ openPage: async () => ({}), platform: plat }),
    processItemFn: async () => ({ status: 'pending', dryRunPassed: true, errorMsg: 'Dry-run OK' }),
  }, () => {});
  assert.equal(dryRes.succeeded, 1);
  const dbCheck2 = store.open(dbPath);
  try {
    assert.equal(dbCheck2.prepare("SELECT status FROM apply_queue WHERE job_id='9003'").get().status, 'pending');
  } finally {
    dbCheck2.close();
  }
});
