/**
 * @desc 求职职位库：SQLite 持久化两平台职位，按平台+职位ID去重，记录首次/最近出现时间、屏蔽结果和后续投递状态
 * @usage const store = require('./job_store.cjs'); const db = store.open(); store.upsertJobs(db, jobs)
 * @keywords 求职 职位库 去重 SQLite 投递状态
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { GLOBAL_OUTPUT_DIR } = require('./config.cjs');

const DEFAULT_DB_PATH = path.join(GLOBAL_OUTPUT_DIR, 'job_search', 'jobs.db');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  platform TEXT NOT NULL,
  job_id TEXT NOT NULL,
  title TEXT,
  company TEXT,
  company_full_name TEXT,
  industry TEXT,
  scale TEXT,
  stage TEXT,
  city TEXT,
  district TEXT,
  salary TEXT,
  experience TEXT,
  degree TEXT,
  tags TEXT,
  recruiter_name TEXT,
  recruiter_title TEXT,
  recruiter_type TEXT,
  url TEXT,
  publish_time TEXT,
  keywords TEXT,
  first_seen_at TEXT,
  last_seen_at TEXT,
  seen_count INTEGER DEFAULT 1,
  blocked INTEGER DEFAULT 0,
  block_reason TEXT,
  risk_flags TEXT,
  status TEXT DEFAULT 'new',
  description TEXT DEFAULT '',
  description_fetched_at TEXT DEFAULT '',
  match_score INTEGER DEFAULT -1,
  match_tier TEXT DEFAULT '',
  match_summary TEXT DEFAULT '',
  raw TEXT,
  PRIMARY KEY (platform, job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen_at);
CREATE TABLE IF NOT EXISTS crawl_runs (
  run_id TEXT PRIMARY KEY,
  started_at TEXT,
  ended_at TEXT,
  platforms TEXT,
  keywords TEXT,
  status TEXT,
  summary TEXT
);
CREATE TABLE IF NOT EXISTS apply_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  job_id TEXT NOT NULL,
  resume_variant TEXT DEFAULT 'default',
  greeting_text TEXT DEFAULT '',
  status TEXT DEFAULT 'pending',
  dry_run INTEGER DEFAULT 1,
  error_msg TEXT DEFAULT '',
  scheduled_at TEXT DEFAULT '',
  applied_at TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(platform, job_id)
);
CREATE INDEX IF NOT EXISTS idx_apply_queue_status ON apply_queue(status);
CREATE TABLE IF NOT EXISTS hr_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform TEXT NOT NULL,
  job_id TEXT DEFAULT '',
  hr_name TEXT DEFAULT '',
  hr_title TEXT DEFAULT '',
  company TEXT DEFAULT '',
  job_title TEXT DEFAULT '',
  status TEXT DEFAULT 'active_ai',
  ai_mode INTEGER DEFAULT 1,
  extracted_info TEXT DEFAULT '{}',
  red_line_hit TEXT DEFAULT '',
  unread_count INTEGER DEFAULT 0,
  last_message_at TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hr_conv_status ON hr_conversations(status);
CREATE TABLE IF NOT EXISTS hr_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  sender TEXT NOT NULL,
  content TEXT NOT NULL,
  is_draft INTEGER DEFAULT 0,
  sent_at TEXT NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES hr_conversations(id)
);
CREATE INDEX IF NOT EXISTS idx_hr_msg_conv ON hr_messages(conversation_id);
CREATE TABLE IF NOT EXISTS interviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER,
  platform TEXT DEFAULT '',
  job_id TEXT DEFAULT '',
  company TEXT DEFAULT '',
  job_title TEXT DEFAULT '',
  format TEXT DEFAULT 'online',
  proposed_times TEXT DEFAULT '[]',
  confirmed_time TEXT DEFAULT '',
  location_or_link TEXT DEFAULT '',
  status TEXT DEFAULT 'pending_confirm',
  notes TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_interviews_status ON interviews(status);
`;

function open(dbPath = DEFAULT_DB_PATH) {
  const Database = require('better-sqlite3');
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 8000');
  db.exec(SCHEMA);
  // 兼容旧库自动补齐 description / match_score 等列
  const cols = new Set(db.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name));
  if (!cols.has('description')) db.exec("ALTER TABLE jobs ADD COLUMN description TEXT DEFAULT ''");
  if (!cols.has('description_fetched_at')) db.exec("ALTER TABLE jobs ADD COLUMN description_fetched_at TEXT DEFAULT ''");
  if (!cols.has('match_score')) db.exec('ALTER TABLE jobs ADD COLUMN match_score INTEGER DEFAULT -1');
  if (!cols.has('match_tier')) db.exec("ALTER TABLE jobs ADD COLUMN match_tier TEXT DEFAULT ''");
  if (!cols.has('match_summary')) db.exec("ALTER TABLE jobs ADD COLUMN match_summary TEXT DEFAULT ''");
  const ivCols = new Set(db.prepare('PRAGMA table_info(interviews)').all().map((c) => c.name));
  if (!ivCols.has('round')) db.exec("ALTER TABLE interviews ADD COLUMN round TEXT DEFAULT '一面在线初聊'");
  if (!ivCols.has('interviewer')) db.exec("ALTER TABLE interviews ADD COLUMN interviewer TEXT DEFAULT ''");
  if (!ivCols.has('meeting_platform')) db.exec("ALTER TABLE interviews ADD COLUMN meeting_platform TEXT DEFAULT ''");
  if (!ivCols.has('scheduled_start_at')) db.exec("ALTER TABLE interviews ADD COLUMN scheduled_start_at TEXT DEFAULT ''");
  if (!ivCols.has('duration_min')) db.exec('ALTER TABLE interviews ADD COLUMN duration_min INTEGER DEFAULT 45');
  const convCols = new Set(db.prepare('PRAGMA table_info(hr_conversations)').all().map((c) => c.name));
  if (!convCols.has('tags')) db.exec("ALTER TABLE hr_conversations ADD COLUMN tags TEXT DEFAULT '[]'");
  if (!convCols.has('followup_round')) db.exec('ALTER TABLE hr_conversations ADD COLUMN followup_round INTEGER DEFAULT 0');
  if (!convCols.has('pending_action')) db.exec("ALTER TABLE hr_conversations ADD COLUMN pending_action TEXT DEFAULT ''");
  if (!convCols.has('resume_sent_at')) db.exec("ALTER TABLE hr_conversations ADD COLUMN resume_sent_at TEXT DEFAULT ''");
  return db;
}

/** 返回 { inserted, updated }。已存在的职位只刷新最近出现时间、关键词与屏蔽结果，不覆盖人工设置的 status */
function upsertJobs(db, jobs, now = new Date().toISOString()) {
  const getStmt = db.prepare('SELECT keywords FROM jobs WHERE platform = ? AND job_id = ?');
  const insertStmt = db.prepare(`INSERT INTO jobs (platform, job_id, title, company, company_full_name, industry, scale, stage, city, district,
    salary, experience, degree, tags, recruiter_name, recruiter_title, recruiter_type, url, publish_time, keywords,
    first_seen_at, last_seen_at, seen_count, blocked, block_reason, risk_flags, status, description, description_fetched_at, raw)
    VALUES (@platform, @jobId, @title, @company, @companyFullName, @industry, @scale, @stage, @city, @district,
    @salary, @experience, @degree, @tags, @recruiterName, @recruiterTitle, @recruiterType, @url, @publishTime, @keywords,
    @now, @now, 1, @blocked, @blockReason, @riskFlags, @status, @description, @descriptionFetchedAt, @raw)`);
  const updateStmt = db.prepare(`UPDATE jobs SET title=@title, company=@company, company_full_name=@companyFullName, industry=@industry,
    scale=@scale, stage=@stage, city=@city, district=@district, salary=@salary, experience=@experience, degree=@degree, tags=@tags,
    recruiter_name=@recruiterName, recruiter_title=@recruiterTitle, recruiter_type=@recruiterType, url=@url,
    publish_time=COALESCE(NULLIF(@publishTime,''), publish_time), keywords=@keywords, last_seen_at=@now, seen_count=seen_count+1,
    blocked=@blocked, block_reason=@blockReason, risk_flags=@riskFlags,
    status=CASE WHEN @blocked=1 THEN 'blocked' WHEN status='blocked' THEN 'new' ELSE status END,
    description=COALESCE(NULLIF(@description,''), description),
    description_fetched_at=CASE WHEN @description != '' THEN @descriptionFetchedAt ELSE description_fetched_at END,
    raw=@raw
    WHERE platform=@platform AND job_id=@jobId`);

  let inserted = 0;
  let updated = 0;
  const tx = db.transaction((items) => {
    for (const job of items) {
      if (!job.jobId) continue;
      const existing = getStmt.get(job.platform, job.jobId);
      const prevKeywords = existing ? safeJson(existing.keywords, []) : [];
      const keywords = Array.from(new Set([...prevKeywords, job.keyword].filter(Boolean)));
      const row = {
        ...job,
        title: job.title || '',
        company: job.company || '',
        companyFullName: job.companyFullName || '',
        industry: job.industry || '',
        scale: job.scale || '',
        stage: job.stage || '',
        city: job.city || '',
        district: job.district || '',
        salary: job.salary || '',
        experience: job.experience || '',
        degree: job.degree || '',
        recruiterName: job.recruiterName || '',
        recruiterTitle: job.recruiterTitle || '',
        recruiterType: job.recruiterType || 'company',
        url: job.url || '',
        publishTime: job.publishTime || '',
        tags: JSON.stringify(job.tags || []),
        keywords: JSON.stringify(keywords),
        blocked: job.blocked ? 1 : 0,
        blockReason: job.blockReason || '',
        riskFlags: JSON.stringify(job.riskFlags || []),
        status: job.blocked ? 'blocked' : 'new',
        description: String(job.description || '').trim(),
        descriptionFetchedAt: job.description ? (job.descriptionFetchedAt || now) : '',
        raw: JSON.stringify(job.raw || {}),
        now,
      };
      if (existing) {
        updateStmt.run(row);
        updated += 1;
      } else {
        insertStmt.run(row);
        inserted += 1;
      }
    }
  });
  tx(jobs);
  return { inserted, updated };
}

/** 屏蔽名单变更后，按最新名单重新判定库里全部职位 */
function reevaluateBlocked(db, evaluate) {
  const rows = db.prepare('SELECT platform, job_id, company, company_full_name, industry FROM jobs').all();
  const stmt = db.prepare(`UPDATE jobs SET blocked=@blocked, block_reason=@blockReason, risk_flags=@riskFlags,
    status=CASE WHEN @blocked=1 THEN 'blocked' WHEN status='blocked' THEN 'new' ELSE status END
    WHERE platform=@platform AND job_id=@jobId`);
  let blocked = 0;
  db.transaction(() => {
    for (const r of rows) {
      const res = evaluate({ company: r.company, companyFullName: r.company_full_name, industry: r.industry });
      if (res.blocked) blocked += 1;
      stmt.run({ platform: r.platform, jobId: r.job_id, blocked: res.blocked ? 1 : 0, blockReason: res.blockReason, riskFlags: JSON.stringify(res.riskFlags) });
    }
  })();
  return { total: rows.length, blocked };
}

function recordRun(db, run) {
  db.prepare(`INSERT OR REPLACE INTO crawl_runs (run_id, started_at, ended_at, platforms, keywords, status, summary)
    VALUES (@runId, @startedAt, @endedAt, @platforms, @keywords, @status, @summary)`).run({
    runId: run.runId,
    startedAt: run.startedAt,
    endedAt: run.endedAt || null,
    platforms: JSON.stringify(run.platforms || []),
    keywords: JSON.stringify(run.keywords || []),
    status: run.status,
    summary: JSON.stringify(run.summary || {}),
  });
}

function safeJson(text, fallback) {
  try { return JSON.parse(text); } catch (_) { return fallback; }
}

/** 更新职位 JD：自动检测内容是否变化，返回 { updated, changed, hadPrevious } */
function updateJobDescription(db, { platform, jobId, description, fetchedAt = new Date().toISOString() }) {
  const clean = String(description || '').trim();
  const prev = db.prepare('SELECT description FROM jobs WHERE platform = ? AND job_id = ?').get(platform, String(jobId));
  const oldDesc = String(prev?.description || '').trim();
  const changed = Boolean(clean && clean !== oldDesc);
  const info = db.prepare('UPDATE jobs SET description = ?, description_fetched_at = ? WHERE platform = ? AND job_id = ?')
    .run(clean || oldDesc, fetchedAt, platform, String(jobId));
  return { updated: info.changes > 0, changed, hadPrevious: Boolean(oldDesc) };
}

/** 批量按候选人画像重算全库（或指定平台）职位的匹配分并持久化 */
function scoreAllJobs(db, scoreFn, { platform } = {}) {
  const where = platform ? 'WHERE platform = ?' : '';
  const rows = db.prepare(`SELECT platform, job_id, title, company, industry, scale, city, salary, experience, degree, tags, description FROM jobs ${where}`)
    .all(...(platform ? [platform] : []));
  const stmt = db.prepare('UPDATE jobs SET match_score = @score, match_tier = @tier, match_summary = @summary WHERE platform = @platform AND job_id = @jobId');
  let strong = 0;
  let recommended = 0;
  db.transaction(() => {
    for (const r of rows) {
      const res = scoreFn({
        platform: r.platform,
        jobId: r.job_id,
        title: r.title,
        company: r.company,
        industry: r.industry,
        scale: r.scale,
        city: r.city,
        salary: r.salary,
        experience: r.experience,
        degree: r.degree,
        tags: safeJson(r.tags, []),
        description: r.description || '',
      });
      if (res.tier === 'strong') strong += 1;
      else if (res.tier === 'recommended') recommended += 1;
      stmt.run({
        platform: r.platform,
        jobId: r.job_id,
        score: res.score,
        tier: res.tier,
        summary: JSON.stringify(res),
      });
    }
  })();
  return { total: rows.length, strong, recommended };
}

/** 查出需要抓取或复检 JD 的职位：优先补齐缺失 JD 的职位，其次复检超过 refreshDays 天未更新的职位以发现 JD 变化 */
function listJobsNeedingDescription(db, { platform, status = 'all', jobId, limit = 30, refreshDays = 7 } = {}) {
  const where = ["url IS NOT NULL AND url != ''"];
  const params = [];
  if (jobId) {
    where.push('job_id = ?');
    params.push(String(jobId));
  } else {
    where.push('blocked = 0');
    const cutoff = new Date(Date.now() - Math.max(1, Number(refreshDays) || 7) * 86400000).toISOString();
    where.push("(description IS NULL OR description = '' OR description_fetched_at IS NULL OR description_fetched_at = '' OR description_fetched_at < ?)");
    params.push(cutoff);
    if (status && status !== 'all') {
      where.push('status = ?');
      params.push(status);
    } else {
      where.push("status IN ('shortlisted', 'new', 'applied')");
    }
  }
  if (platform) {
    where.push('platform = ?');
    params.push(platform);
  }
  const sql = `SELECT platform, job_id AS jobId, title, company, url, status, description, description_fetched_at AS descriptionFetchedAt
    FROM jobs WHERE ${where.join(' AND ')}
    ORDER BY
      CASE WHEN description IS NULL OR description = '' THEN 0 ELSE 1 END,
      CASE status WHEN 'shortlisted' THEN 0 WHEN 'new' THEN 1 ELSE 2 END,
      last_seen_at DESC
    LIMIT ?`;
  params.push(Math.max(1, Math.min(Number(limit) || 30, 100)));
  return db.prepare(sql).all(...params);
}

function listCandidates(db, { platform, city, status = 'new', includeBlocked = false, limit = 30 } = {}) {
  const where = [];
  const params = [];
  if (!includeBlocked) where.push('blocked = 0');
  if (platform) { where.push('platform = ?'); params.push(platform); }
  if (city) { where.push('city LIKE ?'); params.push(`%${city}%`); }
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const sql = `SELECT platform, job_id, title, company, salary, city, district, experience, degree, industry,
    recruiter_name, recruiter_title, recruiter_type, blocked, block_reason, risk_flags, status,
    description, description_fetched_at, match_score, match_tier, match_summary, publish_time, last_seen_at, url
    FROM jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY match_score DESC, last_seen_at DESC LIMIT ?`;
  params.push(Math.max(1, Math.min(Number(limit) || 30, 500)));
  return db.prepare(sql).all(...params).map((r) => ({
    ...r,
    blocked: Boolean(r.blocked),
    riskFlags: safeJson(r.risk_flags, []),
    matchSummary: safeJson(r.match_summary, null),
  }));
}

/** 将单条或多条岗位加入投递队列（按 platform+job_id 去重；若原状态为 failed/skipped 可重新激活为 pending） */
function enqueueApplyJobs(db, items, now = new Date().toISOString()) {
  const getStmt = db.prepare('SELECT id, status FROM apply_queue WHERE platform = ? AND job_id = ?');
  const insertStmt = db.prepare(`INSERT INTO apply_queue
    (platform, job_id, resume_variant, greeting_text, status, dry_run, error_msg, scheduled_at, applied_at, created_at)
    VALUES (@platform, @jobId, @resumeVariant, @greetingText, 'pending', @dryRun, '', @scheduledAt, '', @now)`);
  const reactivateStmt = db.prepare(`UPDATE apply_queue
    SET resume_variant=@resumeVariant, greeting_text=@greetingText, status='pending', dry_run=@dryRun, error_msg='', scheduled_at=@scheduledAt
    WHERE id=@id`);

  let added = 0;
  let reactivated = 0;
  let skipped = 0;
  const ids = [];
  db.transaction((list) => {
    for (const item of list) {
      if (!item.platform || !item.jobId) continue;
      const existing = getStmt.get(item.platform, String(item.jobId));
      const payload = {
        platform: item.platform,
        jobId: String(item.jobId),
        resumeVariant: item.resumeVariant === 'ai' ? 'ai' : 'default',
        greetingText: String(item.greetingText || '').trim(),
        dryRun: item.dryRun === false || item.dryRun === 0 ? 0 : 1,
        scheduledAt: item.scheduledAt || '',
        now,
      };
      if (!existing) {
        const info = insertStmt.run(payload);
        ids.push(Number(info.lastInsertRowid));
        added += 1;
      } else if (existing.status === 'failed' || existing.status === 'skipped') {
        reactivateStmt.run({ ...payload, id: existing.id });
        ids.push(existing.id);
        reactivated += 1;
      } else {
        ids.push(existing.id);
        skipped += 1;
      }
    }
  })(items);
  return { added, reactivated, skipped, ids };
}

function listApplyQueue(db, { platform, status = 'all', limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (platform) { where.push('q.platform = ?'); params.push(platform); }
  if (status && status !== 'all') { where.push('q.status = ?'); params.push(status); }
  const sql = `SELECT
      q.id, q.platform, q.job_id AS jobId, q.resume_variant AS resumeVariant,
      q.greeting_text AS greetingText, q.status, q.dry_run AS dryRun,
      q.error_msg AS errorMsg, q.scheduled_at AS scheduledAt,
      q.applied_at AS appliedAt, q.created_at AS createdAt,
      j.title, j.company, j.salary, j.city, j.url, j.match_score AS matchScore,
      j.match_summary AS matchSummary, j.blocked, j.status AS jobStatus
    FROM apply_queue q
    LEFT JOIN jobs j ON j.platform = q.platform AND j.job_id = q.job_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY
      CASE q.status WHEN 'applying' THEN 0 WHEN 'pending' THEN 1 WHEN 'failed' THEN 2 WHEN 'applied' THEN 3 ELSE 4 END,
      COALESCE(j.match_score, -1) DESC,
      q.id ASC
    LIMIT ?`;
  params.push(Math.max(1, Math.min(Number(limit) || 100, 300)));
  return db.prepare(sql).all(...params).map((r) => ({
    ...r,
    dryRun: Boolean(r.dryRun),
    blocked: Boolean(r.blocked),
    matchSummary: safeJson(r.matchSummary, null),
  }));
}

function updateApplyQueueItem(db, id, patch = {}) {
  const row = db.prepare('SELECT * FROM apply_queue WHERE id = ?').get(Number(id));
  if (!row) return null;
  if (patch.remove) {
    db.prepare('DELETE FROM apply_queue WHERE id = ?').run(row.id);
    return { id: row.id, deleted: true };
  }
  const nextVariant = patch.resumeVariant !== undefined ? (patch.resumeVariant === 'ai' ? 'ai' : 'default') : row.resume_variant;
  const nextGreeting = patch.greetingText !== undefined ? String(patch.greetingText).trim() : row.greeting_text;
  const nextStatus = patch.status !== undefined ? String(patch.status).trim() : row.status;
  const nextDryRun = patch.dryRun !== undefined ? (patch.dryRun ? 1 : 0) : row.dry_run;
  const nextError = patch.errorMsg !== undefined ? String(patch.errorMsg) : row.error_msg;
  db.prepare(`UPDATE apply_queue
    SET resume_variant = ?, greeting_text = ?, status = ?, dry_run = ?, error_msg = ?
    WHERE id = ?`).run(nextVariant, nextGreeting, nextStatus, nextDryRun, nextError, row.id);
  return {
    id: row.id,
    platform: row.platform,
    jobId: row.job_id,
    resumeVariant: nextVariant,
    greetingText: nextGreeting,
    status: nextStatus,
    dryRun: Boolean(nextDryRun),
    errorMsg: nextError,
  };
}

/** 记录单条投递执行结果；真实投递成功（live && status === 'applied'）时同步将 jobs.status 更新为 applied */
function markApplyResult(db, { id, status, dryRun = true, errorMsg = '', appliedAt = '' }) {
  const row = db.prepare('SELECT id, platform, job_id FROM apply_queue WHERE id = ?').get(Number(id));
  if (!row) return false;
  const now = appliedAt || new Date().toISOString();
  const isLiveApplied = !dryRun && status === 'applied';
  db.transaction(() => {
    db.prepare(`UPDATE apply_queue
      SET status = ?, dry_run = ?, error_msg = ?, applied_at = CASE WHEN ? != '' THEN ? ELSE applied_at END
      WHERE id = ?`).run(
      status,
      dryRun ? 1 : 0,
      String(errorMsg || ''),
      status === 'applied' ? now : '',
      status === 'applied' ? now : '',
      row.id,
    );
    if (isLiveApplied) {
      db.prepare("UPDATE jobs SET status = 'applied' WHERE platform = ? AND job_id = ?").run(row.platform, row.job_id);
    }
  })();
  return true;
}

/** 统计今日（上海时区自然日）已完成的真实投递数 */
function countTodayApplied(db, now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now);
  const row = db.prepare(`SELECT COUNT(*) AS cnt FROM apply_queue
    WHERE status = 'applied' AND dry_run = 0 AND substr(applied_at, 1, 10) = ?`).get(today);
  return row ? Number(row.cnt || 0) : 0;
}

// ---------- HR 会话、消息与面试日程 ----------

function formatConversationRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    platform: r.platform,
    jobId: r.job_id || '',
    hrName: r.hr_name || '',
    hrTitle: r.hr_title || '',
    company: r.company || '',
    jobTitle: r.job_title || '',
    status: r.status || 'active_ai',
    aiMode: Boolean(r.ai_mode),
    extractedInfo: safeJson(r.extracted_info, {}),
    redLineHit: r.red_line_hit || '',
    tags: safeJson(r.tags, []),
    followupRound: Number(r.followup_round || 0),
    pendingAction: r.pending_action || '',
    resumeSentAt: r.resume_sent_at || '',
    unreadCount: Number(r.unread_count || 0),
    lastMessageAt: r.last_message_at || '',
    createdAt: r.created_at || '',
  };
}

function upsertConversation(db, conv, now = new Date().toISOString()) {
  const platform = String(conv.platform || '').trim();
  const jobId = String(conv.jobId || '').trim();
  const hrName = String(conv.hrName || '').trim();
  const company = String(conv.company || '').trim();

  let existing = null;
  if (conv.id) {
    existing = db.prepare('SELECT * FROM hr_conversations WHERE id = ?').get(Number(conv.id));
  } else if (jobId) {
    existing = db.prepare('SELECT * FROM hr_conversations WHERE platform = ? AND job_id = ?').get(platform, jobId);
  } else if (hrName || company) {
    existing = db.prepare('SELECT * FROM hr_conversations WHERE platform = ? AND hr_name = ? AND company = ?').get(platform, hrName, company);
  }

  if (existing) {
    const mergedInfo = { ...safeJson(existing.extracted_info, {}), ...(conv.extractedInfo || {}) };
    const mergedTags = Array.isArray(conv.tags)
      ? Array.from(new Set([...safeJson(existing.tags, []), ...conv.tags].map(String).filter(Boolean)))
      : safeJson(existing.tags, []);
    db.prepare(`UPDATE hr_conversations
      SET hr_name = COALESCE(NULLIF(@hrName,''), hr_name),
          hr_title = COALESCE(NULLIF(@hrTitle,''), hr_title),
          company = COALESCE(NULLIF(@company,''), company),
          job_title = COALESCE(NULLIF(@jobTitle,''), job_title),
          status = COALESCE(NULLIF(@status,''), status),
          ai_mode = COALESCE(@aiMode, ai_mode),
          extracted_info = @extractedInfo,
          red_line_hit = COALESCE(@redLineHit, red_line_hit),
          tags = @tags,
          followup_round = COALESCE(@followupRound, followup_round),
          pending_action = COALESCE(@pendingAction, pending_action),
          resume_sent_at = COALESCE(NULLIF(@resumeSentAt,''), resume_sent_at),
          unread_count = COALESCE(@unreadCount, unread_count),
          last_message_at = COALESCE(NULLIF(@lastMessageAt,''), last_message_at)
      WHERE id = @id`).run({
      id: existing.id,
      hrName,
      hrTitle: String(conv.hrTitle || ''),
      company,
      jobTitle: String(conv.jobTitle || ''),
      status: String(conv.status || ''),
      aiMode: conv.aiMode === undefined ? null : (conv.aiMode ? 1 : 0),
      extractedInfo: JSON.stringify(mergedInfo),
      redLineHit: conv.redLineHit === undefined ? null : String(conv.redLineHit || ''),
      tags: JSON.stringify(mergedTags),
      followupRound: conv.followupRound === undefined ? null : Number(conv.followupRound),
      pendingAction: conv.pendingAction === undefined ? null : String(conv.pendingAction || ''),
      resumeSentAt: String(conv.resumeSentAt || ''),
      unreadCount: conv.unreadCount === undefined ? null : Number(conv.unreadCount),
      lastMessageAt: String(conv.lastMessageAt || ''),
    });
    return formatConversationRow(db.prepare('SELECT * FROM hr_conversations WHERE id = ?').get(existing.id));
  }

  const initTags = Array.isArray(conv.tags) ? Array.from(new Set(conv.tags.map(String).filter(Boolean))) : [];
  const info = db.prepare(`INSERT INTO hr_conversations
    (platform, job_id, hr_name, hr_title, company, job_title, status, ai_mode, extracted_info, red_line_hit, tags, followup_round, pending_action, resume_sent_at, unread_count, last_message_at, created_at)
    VALUES (@platform, @jobId, @hrName, @hrTitle, @company, @jobTitle, @status, @aiMode, @extractedInfo, @redLineHit, @tags, @followupRound, @pendingAction, @resumeSentAt, @unreadCount, @lastMessageAt, @now)`).run({
    platform,
    jobId,
    hrName,
    hrTitle: String(conv.hrTitle || ''),
    company,
    jobTitle: String(conv.jobTitle || ''),
    status: String(conv.status || 'active_ai'),
    aiMode: conv.aiMode === false ? 0 : 1,
    extractedInfo: JSON.stringify(conv.extractedInfo || {}),
    redLineHit: String(conv.redLineHit || ''),
    tags: JSON.stringify(initTags),
    followupRound: Number(conv.followupRound || 0),
    pendingAction: String(conv.pendingAction || ''),
    resumeSentAt: String(conv.resumeSentAt || ''),
    unreadCount: Number(conv.unreadCount || 0),
    lastMessageAt: String(conv.lastMessageAt || now),
    now,
  });
  return formatConversationRow(db.prepare('SELECT * FROM hr_conversations WHERE id = ?').get(Number(info.lastInsertRowid)));
}

function listConversations(db, { platform, status = 'all', limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (platform) { where.push('platform = ?'); params.push(platform); }
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const sql = `SELECT * FROM hr_conversations ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY
      CASE status WHEN 'interview_ready' THEN 0 WHEN 'human_takeover' THEN 1 WHEN 'active_ai' THEN 2 WHEN 'screened_out' THEN 3 ELSE 4 END,
      last_message_at DESC, id DESC
    LIMIT ?`;
  params.push(Math.max(1, Math.min(Number(limit) || 100, 300)));
  return db.prepare(sql).all(...params).map(formatConversationRow);
}

function getConversation(db, id) {
  return formatConversationRow(db.prepare('SELECT * FROM hr_conversations WHERE id = ?').get(Number(id)));
}

function updateConversation(db, id, patch = {}) {
  const existing = db.prepare('SELECT * FROM hr_conversations WHERE id = ?').get(Number(id));
  if (!existing) return null;
  const mergedInfo = patch.extractedInfo
    ? { ...safeJson(existing.extracted_info, {}), ...patch.extractedInfo }
    : safeJson(existing.extracted_info, {});
  const nextStatus = patch.status !== undefined ? String(patch.status) : existing.status;
  const nextAiMode = patch.aiMode !== undefined ? (patch.aiMode ? 1 : 0) : existing.ai_mode;
  const nextRedLine = patch.redLineHit !== undefined ? String(patch.redLineHit) : existing.red_line_hit;
  const nextTags = patch.tags !== undefined
    ? JSON.stringify(Array.from(new Set((Array.isArray(patch.tags) ? patch.tags : []).map(String).filter(Boolean))))
    : (existing.tags || '[]');
  const nextRound = patch.followupRound !== undefined ? Number(patch.followupRound) : Number(existing.followup_round || 0);
  const nextPendingAction = patch.pendingAction !== undefined ? String(patch.pendingAction) : (existing.pending_action || '');
  const nextResumeSentAt = patch.resumeSentAt !== undefined ? String(patch.resumeSentAt) : (existing.resume_sent_at || '');
  const nextUnread = patch.unreadCount !== undefined ? Number(patch.unreadCount) : existing.unread_count;
  const nextLastAt = patch.lastMessageAt !== undefined ? String(patch.lastMessageAt) : existing.last_message_at;
  db.prepare(`UPDATE hr_conversations
    SET status = ?, ai_mode = ?, extracted_info = ?, red_line_hit = ?, tags = ?, followup_round = ?, pending_action = ?, resume_sent_at = ?, unread_count = ?, last_message_at = ?
    WHERE id = ?`).run(nextStatus, nextAiMode, JSON.stringify(mergedInfo), nextRedLine, nextTags, nextRound, nextPendingAction, nextResumeSentAt, nextUnread, nextLastAt, existing.id);
  return getConversation(db, existing.id);
}

function appendMessage(db, { conversationId, sender, content, isDraft = false, sentAt = new Date().toISOString(), dedupe = true }) {
  const clean = String(content || '').trim();
  if (!clean) return null;
  if (dedupe) {
    const dup = db.prepare('SELECT * FROM hr_messages WHERE conversation_id = ? AND sender = ? AND content = ? ORDER BY id DESC LIMIT 1')
      .get(Number(conversationId), sender, clean);
    if (dup) {
      return {
        id: dup.id,
        conversationId: dup.conversation_id,
        sender: dup.sender,
        content: dup.content,
        isDraft: Boolean(dup.is_draft),
        sentAt: dup.sent_at,
        duplicate: true,
      };
    }
  }
  const info = db.prepare('INSERT INTO hr_messages (conversation_id, sender, content, is_draft, sent_at) VALUES (?, ?, ?, ?, ?)')
    .run(Number(conversationId), sender, clean, isDraft ? 1 : 0, sentAt);
  db.prepare('UPDATE hr_conversations SET last_message_at = ?, unread_count = unread_count + ? WHERE id = ?')
    .run(sentAt, sender === 'hr' ? 1 : 0, Number(conversationId));
  return {
    id: Number(info.lastInsertRowid),
    conversationId: Number(conversationId),
    sender,
    content: clean,
    isDraft: Boolean(isDraft),
    sentAt,
    duplicate: false,
  };
}

function listMessages(db, conversationId, limit = 200) {
  return db.prepare('SELECT * FROM hr_messages WHERE conversation_id = ? ORDER BY id ASC LIMIT ?')
    .all(Number(conversationId), Math.max(1, Math.min(Number(limit) || 200, 500)))
    .map((r) => ({
      id: r.id,
      conversationId: r.conversation_id,
      sender: r.sender,
      content: r.content,
      isDraft: Boolean(r.is_draft),
      sentAt: r.sent_at,
    }));
}

function approveDraftMessage(db, messageId, sentAt = new Date().toISOString()) {
  const row = db.prepare('SELECT * FROM hr_messages WHERE id = ?').get(Number(messageId));
  if (!row) return null;
  db.prepare('UPDATE hr_messages SET is_draft = 0, sent_at = ? WHERE id = ?').run(sentAt, row.id);
  db.prepare('UPDATE hr_conversations SET last_message_at = ?, unread_count = 0 WHERE id = ?').run(sentAt, row.conversation_id);
  return {
    id: row.id,
    conversationId: row.conversation_id,
    sender: row.sender,
    content: row.content,
    isDraft: false,
    sentAt,
  };
}

function formatInterviewRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    conversationId: r.conversation_id,
    platform: r.platform || '',
    jobId: r.job_id || '',
    company: r.company || '',
    jobTitle: r.job_title || '',
    format: r.format || 'online',
    round: r.round || '一面在线初聊',
    interviewer: r.interviewer || '',
    meetingPlatform: r.meeting_platform || '',
    proposedTimes: safeJson(r.proposed_times, []),
    confirmedTime: r.confirmed_time || '',
    scheduledStartAt: r.scheduled_start_at || '',
    durationMin: Number(r.duration_min || 45),
    locationOrLink: r.location_or_link || '',
    status: r.status || 'pending_confirm',
    notes: r.notes || '',
    createdAt: r.created_at || '',
  };
}

function upsertInterview(db, item, now = new Date().toISOString()) {
  let existing = null;
  if (item.id) {
    existing = db.prepare('SELECT * FROM interviews WHERE id = ?').get(Number(item.id));
  } else if (item.conversationId && !item.forceNew) {
    existing = db.prepare('SELECT * FROM interviews WHERE conversation_id = ?').get(Number(item.conversationId));
  }
  if (existing) {
    const mergedTimes = Array.isArray(item.proposedTimes) && item.proposedTimes.length
      ? Array.from(new Set([...safeJson(existing.proposed_times, []), ...item.proposedTimes]))
      : safeJson(existing.proposed_times, []);
    db.prepare(`UPDATE interviews
      SET format = COALESCE(NULLIF(@format,''), format),
          round = COALESCE(NULLIF(@round,''), round),
          interviewer = COALESCE(NULLIF(@interviewer,''), interviewer),
          meeting_platform = COALESCE(NULLIF(@meetingPlatform,''), meeting_platform),
          proposed_times = @proposedTimes,
          confirmed_time = COALESCE(NULLIF(@confirmedTime,''), confirmed_time),
          scheduled_start_at = COALESCE(NULLIF(@scheduledStartAt,''), scheduled_start_at),
          duration_min = COALESCE(@durationMin, duration_min),
          location_or_link = COALESCE(NULLIF(@locationOrLink,''), location_or_link),
          status = COALESCE(NULLIF(@status,''), status),
          notes = COALESCE(@notes, notes)
      WHERE id = @id`).run({
      id: existing.id,
      format: String(item.format || ''),
      round: String(item.round || ''),
      interviewer: String(item.interviewer || ''),
      meetingPlatform: String(item.meetingPlatform || ''),
      proposedTimes: JSON.stringify(mergedTimes),
      confirmedTime: String(item.confirmedTime || ''),
      scheduledStartAt: String(item.scheduledStartAt || ''),
      durationMin: item.durationMin === undefined ? null : Math.max(15, Math.min(Number(item.durationMin) || 45, 240)),
      locationOrLink: String(item.locationOrLink || ''),
      status: String(item.status || ''),
      notes: item.notes === undefined ? null : String(item.notes),
    });
    return formatInterviewRow(db.prepare('SELECT * FROM interviews WHERE id = ?').get(existing.id));
  }
  const info = db.prepare(`INSERT INTO interviews
    (conversation_id, platform, job_id, company, job_title, format, round, interviewer, meeting_platform, proposed_times, confirmed_time, scheduled_start_at, duration_min, location_or_link, status, notes, created_at)
    VALUES (@conversationId, @platform, @jobId, @company, @jobTitle, @format, @round, @interviewer, @meetingPlatform, @proposedTimes, @confirmedTime, @scheduledStartAt, @durationMin, @locationOrLink, @status, @notes, @now)`).run({
    conversationId: item.conversationId ? Number(item.conversationId) : null,
    platform: String(item.platform || ''),
    jobId: String(item.jobId || ''),
    company: String(item.company || ''),
    jobTitle: String(item.jobTitle || ''),
    format: String(item.format || 'online'),
    round: String(item.round || '一面在线初聊'),
    interviewer: String(item.interviewer || ''),
    meetingPlatform: String(item.meetingPlatform || ''),
    proposedTimes: JSON.stringify(Array.isArray(item.proposedTimes) ? item.proposedTimes : []),
    confirmedTime: String(item.confirmedTime || ''),
    scheduledStartAt: String(item.scheduledStartAt || ''),
    durationMin: Math.max(15, Math.min(Number(item.durationMin) || 45, 240)),
    locationOrLink: String(item.locationOrLink || ''),
    status: String(item.status || 'pending_confirm'),
    notes: String(item.notes || ''),
    now,
  });
  return formatInterviewRow(db.prepare('SELECT * FROM interviews WHERE id = ?').get(Number(info.lastInsertRowid)));
}

function listInterviews(db, { status = 'all', limit = 100 } = {}) {
  const where = [];
  const params = [];
  if (status && status !== 'all') { where.push('status = ?'); params.push(status); }
  const sql = `SELECT * FROM interviews ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY
      CASE status WHEN 'pending_confirm' THEN 0 WHEN 'confirmed' THEN 1 WHEN 'completed' THEN 2 ELSE 3 END,
      id DESC
    LIMIT ?`;
  params.push(Math.max(1, Math.min(Number(limit) || 100, 300)));
  return db.prepare(sql).all(...params).map(formatInterviewRow);
}

function updateInterview(db, id, patch = {}) {
  const existing = db.prepare('SELECT * FROM interviews WHERE id = ?').get(Number(id));
  if (!existing) return null;
  const nextFormat = patch.format !== undefined ? String(patch.format) : existing.format;
  const nextRound = patch.round !== undefined ? String(patch.round).trim() || '一面在线初聊' : (existing.round || '一面在线初聊');
  const nextInterviewer = patch.interviewer !== undefined ? String(patch.interviewer).trim() : (existing.interviewer || '');
  const nextMeetingPlatform = patch.meetingPlatform !== undefined ? String(patch.meetingPlatform).trim() : (existing.meeting_platform || '');
  const nextConfirmed = patch.confirmedTime !== undefined ? String(patch.confirmedTime).trim() : existing.confirmed_time;
  const nextScheduledStartAt = patch.scheduledStartAt !== undefined ? String(patch.scheduledStartAt).trim() : (existing.scheduled_start_at || '');
  const nextDurationMin = patch.durationMin !== undefined
    ? Math.max(15, Math.min(Number(patch.durationMin) || 45, 240))
    : Number(existing.duration_min || 45);
  const nextLoc = patch.locationOrLink !== undefined ? String(patch.locationOrLink).trim() : existing.location_or_link;
  const nextStatus = patch.status !== undefined
    ? String(patch.status)
    : ((nextConfirmed || nextScheduledStartAt) && existing.status === 'pending_confirm' ? 'confirmed' : existing.status);
  const nextNotes = patch.notes !== undefined ? String(patch.notes) : existing.notes;
  const nextTimes = Array.isArray(patch.proposedTimes) ? JSON.stringify(patch.proposedTimes) : existing.proposed_times;
  db.prepare(`UPDATE interviews
    SET format = ?, round = ?, interviewer = ?, meeting_platform = ?, proposed_times = ?, confirmed_time = ?, scheduled_start_at = ?, duration_min = ?, location_or_link = ?, status = ?, notes = ?
    WHERE id = ?`).run(
    nextFormat,
    nextRound,
    nextInterviewer,
    nextMeetingPlatform,
    nextTimes,
    nextConfirmed,
    nextScheduledStartAt,
    nextDurationMin,
    nextLoc,
    nextStatus,
    nextNotes,
    existing.id,
  );
  return formatInterviewRow(db.prepare('SELECT * FROM interviews WHERE id = ?').get(existing.id));
}

module.exports = {
  open,
  upsertJobs,
  updateJobDescription,
  scoreAllJobs,
  listJobsNeedingDescription,
  reevaluateBlocked,
  recordRun,
  listCandidates,
  enqueueApplyJobs,
  listApplyQueue,
  updateApplyQueueItem,
  markApplyResult,
  countTodayApplied,
  upsertConversation,
  listConversations,
  getConversation,
  updateConversation,
  appendMessage,
  listMessages,
  approveDraftMessage,
  upsertInterview,
  listInterviews,
  updateInterview,
  DEFAULT_DB_PATH,
  SCHEMA,
};
