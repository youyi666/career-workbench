'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { createJobBoard } = require('../job_board.cjs');

test('createManualJob scores and applies blocklist automatically', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-manual-'));
  const dataDir = path.join(dir, 'data');
  const dbPath = path.join(dir, 'jobs.db');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'job_blocklist.json'), JSON.stringify({
    companies: [{ name: '示例屏蔽科技', reason: '现雇主' }],
    reviewIndustries: ['互联网'],
  }), 'utf8');

  const board = createJobBoard({ dbPath, dataDir });
  const good = board.createManualJob({
    title: 'AI 业务运营总监',
    company: '星辰智联科技',
    industry: '互联网 / SaaS',
    city: '上海',
    salary: '40-60K·15薪',
    description: '负责千万级业务商业化增长、团队管理与 AI 自动化工作台落地。',
  });
  assert.equal(good.ok, true);
  assert.equal(good.job.blocked, false);
  assert.ok(good.job.matchScore >= 40);

  const blocked = board.createManualJob({
    title: '运营总监',
    company: '示例屏蔽科技有限公司',
    industry: '互联网',
  });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.job.blocked, true);
  assert.equal(blocked.job.status, 'blocked');

  fs.rmSync(dir, { recursive: true, force: true });
});
