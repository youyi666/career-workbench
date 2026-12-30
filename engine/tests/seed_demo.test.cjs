'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const store = require('../job_store.cjs');
const { seedDemoData } = require('../seed_demo.cjs');

test('seedDemoData populates fictional jobs, conversations and interviews idempotently', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-demo-'));
  const dbPath = path.join(dir, 'jobs.db');
  const dataDir = path.join(dir, 'data');

  const first = seedDemoData({ dbPath, dataDir });
  assert.equal(first.seeded, true);
  assert.ok(first.jobsCount >= 10);
  assert.equal(first.conversationsCount, 4);
  assert.equal(first.interviewsCount, 3);

  const second = seedDemoData({ dbPath, dataDir });
  assert.equal(second.seeded, false);
  assert.equal(second.reason, 'already_populated');

  const db = store.open(dbPath);
  try {
    const blockedCount = db.prepare('SELECT COUNT(*) AS n FROM jobs WHERE blocked = 1').get().n;
    const convs = store.listConversations(db, { status: 'all' });
    const ivs = store.listInterviews(db, { status: 'all' });
    assert.ok(blockedCount >= 1, 'demo should include a blocked employer example');
    assert.equal(convs.length, 4);
    assert.equal(ivs.length, 3);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
