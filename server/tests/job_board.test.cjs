'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const test = require('node:test');

const { createJobBoard } = require('../job_board.cjs');
const crawlerDir = path.resolve(__dirname, '../../engine');
const store = require(path.join(crawlerDir, 'job_store.cjs'));

function tmpSetup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-job-board-'));
    const dbPath = path.join(dir, 'jobs.db');
    const blocklistPath = path.join(dir, 'job_blocklist.json');
    fs.writeFileSync(blocklistPath, JSON.stringify({
        companies: [{ name: '示例科技A', reason: '现雇主' }],
        reviewIndustries: ['互联网'],
    }), 'utf8');

    const baseJob = {
        companyFullName: '', industry: '', scale: '', stage: '', city: '', district: '',
        salary: '', experience: '', degree: '', tags: [], recruiterName: '', recruiterTitle: '',
        recruiterType: 'company', url: '', publishTime: '', keyword: '电商总监', raw: {},
        blocked: false, blockReason: '', riskFlags: [],
    };
    const db = store.open(dbPath);
    store.upsertJobs(db, [
        {
            ...baseJob,
            platform: 'liepin', jobId: '2001', title: '电商总监', company: '星辰科技公司',
            industry: '互联网', city: '上海', district: '天河区', salary: '40-60k',
            url: 'https://www.liepin.com/a/2001.shtml',
        },
        {
            ...baseJob,
            platform: 'boss', jobId: '2002', title: 'AI 电商增长负责人', company: '某国内大型科技公司',
            industry: '互联网', city: '深圳', district: '南山区', salary: '50-80k',
            recruiterType: 'headhunter', url: 'https://www.zhipin.com/job_detail/2002.html',
            riskFlags: ['hidden_company', 'hidden_company_same_industry'],
        },
        {
            ...baseJob,
            platform: 'boss', jobId: '2003', title: '渠道负责人', company: '示例科技A集团有限公司',
            industry: '互联网', city: '深圳', district: '徐汇区', salary: '20-25k',
            url: 'https://www.zhipin.com/job_detail/2003.html',
            blocked: true, blockReason: '现雇主：示例科技A',
        },
    ], '2026-12-20T02:00:00.000Z');
    db.close();
    return { dir, dbPath, blocklistPath };
}

async function withServer(board, fn) {
    const srv = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://127.0.0.1');
        if (board.isPath(u.pathname)) {
            board.handle(req, res, u);
        } else {
            res.writeHead(404); res.end();
        }
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${srv.address().port}`;
    try { return await fn(base); } finally { srv.close(); }
}

test('GET /jobs 页面与 /api/jobs/overview 统计、筛选正常', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const board = createJobBoard({ dbPath, blocklistPath });
    await withServer(board, async base => {
        const pageRes = await fetch(`${base}/jobs`);
        assert.equal(pageRes.status, 200);
        const html = await pageRes.text();
        assert.ok(html.includes('Career Workbench'));
        assert.ok(html.includes('is-paper'), '应使用白纸主题 class');

        const ov = await (await fetch(`${base}/api/jobs/overview?status=new`)).json();
        assert.equal(ov.stats.total, 3);
        assert.equal(ov.stats.newCount, 2);
        assert.equal(ov.stats.blockedCount, 1);
        assert.equal(ov.stats.hiddenCount, 1);
        assert.equal(ov.jobs.length, 2);

        const onlyHidden = await (await fetch(`${base}/api/jobs/overview?status=all&onlyHidden=1`)).json();
        assert.equal(onlyHidden.jobs.length, 1);
        assert.equal(onlyHidden.jobs[0].jobId, '2002');

        const multiCity = await (await fetch(`${base}/api/jobs/overview?status=all&city=${encodeURIComponent('上海,深圳')}`)).json();
        assert.equal(multiCity.jobs.length, 2);

        const scoreRes = await (await fetch(`${base}/api/jobs/score`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
        assert.equal(scoreRes.ok, true);
        assert.equal(scoreRes.total, 3);
        const ovScored = await (await fetch(`${base}/api/jobs/overview?status=new&sort=match`)).json();
        assert.ok(ovScored.jobs[0].matchScore >= ovScored.jobs[1].matchScore);
    });
});

test('POST /api/jobs/status 更新状态 & /api/jobs/blocklist 保存并重算全库', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const board = createJobBoard({ dbPath, blocklistPath });
    await withServer(board, async base => {
        const stRes = await fetch(`${base}/api/jobs/status`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'liepin', jobId: '2001', status: 'shortlisted' }),
        });
        assert.equal(stRes.status, 200);
        const ov1 = await (await fetch(`${base}/api/jobs/overview?status=shortlisted`)).json();
        assert.equal(ov1.stats.shortlistedCount, 1);
        assert.equal(ov1.jobs[0].jobId, '2001');

        const blRes = await fetch(`${base}/api/jobs/blocklist`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                companies: [{ name: '示例科技A', reason: '现雇主' }, { name: '星辰科技', reason: '测试屏蔽' }],
                reviewIndustries: ['互联网', '智能硬件'],
            }),
        });
        assert.equal(blRes.status, 200);
        const blData = await blRes.json();
        assert.equal(blData.reeval.blocked, 2);
    });
});

test('POST /api/jobs/evaluate 按岗位特征推荐通用版或 AI 增效专项版简历', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const board = createJobBoard({ dbPath, blocklistPath });
    await withServer(board, async base => {
        const r1 = await (await fetch(`${base}/api/jobs/evaluate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'boss', jobId: '2002' }),
        })).json();
        assert.equal(r1.recommendedResume, 'AI 增效专项版');
        assert.ok(r1.greeting.includes('AI'));

        const r2 = await (await fetch(`${base}/api/jobs/evaluate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'liepin', jobId: '2001' }),
        })).json();
        assert.equal(r2.recommendedResume, '通用业务运营版');
    });
});

test('自动投递队列与定时调度 API：入队、改话术、移出、保存/读取调度配置', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const schedulePath = path.join(dir, 'schedule.json');
    const board = createJobBoard({ dbPath, blocklistPath, schedulePath, enableScheduler: false });
    await withServer(board, async base => {
        const schPost = await (await fetch(`${base}/api/jobs/schedule`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true, time: '08:30', autoEnqueue: true, minScore: 75, dailyLimit: 15 }),
        })).json();
        assert.equal(schPost.ok, true);
        assert.equal(schPost.schedule.time, '08:30');
        assert.equal(schPost.schedule.dailyLimit, 15);

        const schGet = await (await fetch(`${base}/api/jobs/schedule`)).json();
        assert.equal(schGet.enabled, true);

        const enq = await (await fetch(`${base}/api/jobs/apply-queue/enqueue`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'liepin', jobId: '2001' }),
        })).json();
        assert.equal(enq.ok, true);
        assert.equal(enq.added, 1);

        const q1 = await (await fetch(`${base}/api/jobs/apply-queue`)).json();
        assert.equal(q1.items.length, 1);
        assert.equal(q1.dailyLimit, 15);

        const id = q1.items[0].id;
        const patched = await (await fetch(`${base}/api/jobs/apply-queue/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ greetingText: '定制问候语', resumeVariant: 'ai' }),
        })).json();
        assert.equal(patched.item.greetingText, '定制问候语');
        assert.equal(patched.item.resumeVariant, 'ai');

        await fetch(`${base}/api/jobs/apply-queue/${id}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ remove: true }),
        });
        const q2 = await (await fetch(`${base}/api/jobs/apply-queue`)).json();
        assert.equal(q2.items.length, 0);
    });
});

function postJson(url, payload) {
    return fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
}

function captureRuns() {
    const { EventEmitter } = require('node:events');
    const runs = [];
    function spawn(_exe, args) {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        runs.push(args);
        queueMicrotask(() => child.emit('exit', 0));
        return child;
    }
    return { spawn, runs };
}

test('真实投递、同步与上传只接受布尔开关，非布尔参数不启动任何任务', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const { spawn, runs } = captureRuns();
    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false, spawn });
    await withServer(board, async base => {
        for (const route of ['apply-queue/run', 'messenger/sync', 'resume-sync']) {
            const url = base + '/api/jobs/' + route;
            const count = runs.length;
            for (const live of ['false', '0', 'true', '1', 0, 1, null, [], {}]) {
                assert.equal((await postJson(url, { platform: 'boss', live })).status, 400);
            }
            assert.equal(runs.length, count);
            for (const live of [undefined, false, true]) {
                assert.equal((await postJson(url, { platform: 'boss', live })).status, 200);
                assert.equal(runs.at(-1).includes('--live=1'), live === true);
            }
            assert.equal(runs.length, count + 3);
        }
    });
});

test('调度拒绝非布尔开关，历史字符串默认关闭，启用同步后仅布尔 true 允许 LIVE', async t => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const { spawn, runs } = captureRuns();
    const schedulePath = path.join(dir, 'schedule.json');
    const flags = ['enabled', 'autoEnqueue', 'messengerSyncEnabled', 'messengerSyncLive'];
    const legacy = { enabled: 'false', autoEnqueue: '0', messengerSyncEnabled: 'true', messengerSyncLive: '1' };
    fs.writeFileSync(schedulePath, JSON.stringify(legacy));
    let tick;
    const mock = t.mock.method(global, 'setInterval', callback => {
        tick = callback;
        return { unref() {} };
    });
    const options = { store: { ...store, DEFAULT_DB_PATH: dbPath }, blocklistPath, schedulePath, spawn };
    createJobBoard({ ...options, enableScheduler: 'false' });
    assert.equal(tick, undefined);
    const board = createJobBoard({ ...options, enableScheduler: true });
    mock.mock.restore();
    tick();
    assert.equal(runs.length, 0);
    await withServer(board, async base => {
        const url = base + '/api/jobs/schedule';
        const config = await (await fetch(url)).json();
        for (const key of flags) {
            assert.equal(config[key], false);
            for (const value of ['false', '0', '1', 1, null]) {
                assert.equal((await postJson(url, { [key]: value })).status, 400);
            }
        }
        assert.deepEqual(JSON.parse(fs.readFileSync(schedulePath, 'utf8')), legacy);
        fs.writeFileSync(schedulePath, JSON.stringify({ ...legacy, messengerSyncEnabled: true }));
        tick();
        assert.equal(runs.length, 1);
        assert.ok(runs[0].includes('--live=0'));
        assert.equal((await postJson(url, { messengerSyncLive: true, lastMessengerSyncAt: '' })).status, 200);
        tick();
        assert.equal(runs.length, 2);
        assert.ok(runs[1].includes('--live=1'));
    });
});

test('HR 会话、二筛规则与面试日程 API 全链路正常', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const rulesPath = path.join(dir, 'screening_rules.json');
    const db = store.open(dbPath);
    const conv = store.upsertConversation(db, {
        platform: 'boss', jobId: '2001', hrName: '林女士', company: '星辰科技公司', jobTitle: '电商总监',
        status: 'interview_ready', extractedInfo: { location: '上海天河', schedule: '双休', salary: '40-60k' },
    });
    const draft = store.appendMessage(db, { conversationId: conv.id, sender: 'ai', content: 'AI 草稿回复', isDraft: true });
    const iv = store.upsertInterview(db, {
        conversationId: conv.id, platform: 'boss', jobId: '2001', company: '星辰科技公司', jobTitle: '电商总监',
        proposedTimes: ['周三 15:00', '周四 10:00'], status: 'pending_confirm',
    });
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, rulesPath, enableScheduler: false });
    await withServer(board, async base => {
        const rules1 = await (await fetch(`${base}/api/jobs/screening-rules`)).json();
        assert.ok(Array.isArray(rules1.redLines));
        const rules2 = await (await fetch(`${base}/api/jobs/screening-rules`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ minMonthlySalaryK: 30, redLines: ['单休', '996'] }),
        })).json();
        assert.equal(rules2.rules.minMonthlySalaryK, 30);

        const convs = await (await fetch(`${base}/api/jobs/conversations`)).json();
        assert.equal(convs.items.length, 1);
        assert.equal(convs.stats.interviewReady, 1);

        const detail = await (await fetch(`${base}/api/jobs/conversations/${conv.id}/messages`)).json();
        assert.equal(detail.messages.length, 1);
        assert.equal(detail.messages[0].isDraft, true);

        const endpoint = base + '/api/jobs/conversations/' + conv.id;
        for (const payload of [{ draftId: draft.id }, { content: '旧版本尝试发送' }]) {
            assert.equal((await postJson(endpoint + '/send', payload)).status, 410);
        }
        assert.equal((await postJson(endpoint + '/drafts', { draftId: draft.id })).status, 400);
        const saved = await (await postJson(endpoint + '/drafts', { content: '我周三下午方便' })).json();
        assert.equal(saved.sent, false);
        assert.equal(saved.message.sender, 'me');
        assert.equal(saved.message.isDraft, true);
        assert.equal((await postJson(endpoint + '/mode', { aiMode: 'false' })).status, 400);
        const detail2 = await (await fetch(endpoint + '/messages')).json();
        assert.equal(detail2.conversation.aiMode, false);
        assert.equal(detail2.conversation.status, 'human_takeover');
        assert.deepEqual(detail2.messages.map(m => [m.sender, m.isDraft]), [['ai', true], ['me', true]]);

        const modeRes = await (await fetch(`${base}/api/jobs/conversations/${conv.id}/mode`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ aiMode: true }),
        })).json();
        assert.equal(modeRes.conversation.aiMode, true);

        // 恢复托管后只执行本地二筛决策器，验证既有草稿不会被转正或作为 HR 输入。
        const messenger = require(path.join(crawlerDir, 'job_messenger.cjs'));
        const checkDb = store.open(dbPath);
        try {
            const decision = await messenger.analyzeAndProcessConversation({
                db: checkDb, conversationId: conv.id, rules: rules2.rules, useAi: false, live: false,
            });
            assert.equal(decision.decision, 'no_hr_message');
            assert.ok(store.listMessages(checkDb, conv.id).every(m => m.isDraft));
        } finally {
            checkDb.close();
        }

        const ivs = await (await fetch(`${base}/api/jobs/interviews`)).json();
        assert.equal(ivs.stats.pendingConfirm, 1);
        const upd = await (await fetch(`${base}/api/jobs/interviews/${iv.id}`, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmedTime: '周三 15:00', locationOrLink: '腾讯会议 123-456' }),
        })).json();
        assert.equal(upd.interview.status, 'confirmed');
        assert.equal(upd.interview.confirmedTime, '周三 15:00');
    });
});

test('双通道运行日志分流：summaryLogs 过滤 [TRACE]，rawLogs 保留全部遥测并解析结构化 progress', async () => {
    const { EventEmitter } = require('node:events');
    const { dbPath, blocklistPath } = tmpSetup();

    let fakeChild = null;
    const mockSpawn = () => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        fakeChild = child;
        return child;
    };

    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false, spawn: mockSpawn });
    await withServer(board, async base => {
        const startRes = await (await fetch(`${base}/api/jobs/action`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'crawl', platform: 'liepin', keyword: '电商总监', city: '上海' }),
        })).json();
        assert.equal(startRes.ok, true);
        assert.ok(fakeChild);

        fakeChild.stdout.emit('data', Buffer.from([
            '[TRACE][PROGRESS] 12:10:01.100 {"stage":"补抓 JD","current":3,"total":10,"detail":"猎聘 · 电商运营总监"}',
            '[TRACE][NET] 12:10:01.210 GET /api/search status=200 bytes=20480 latency=118ms',
            '[TRACE][DOM] 12:10:01.350 scroll step=1 mode=container delta=+640px offset=640/3200 cards=20 atBottom=false',
            '[TRACE][PARSE] 12:10:01.400 {"platform":"liepin","job_id":"lp1","title":"电商总监","salary":"35-55K"}',
            '[TRACE][SCORE] 12:10:01.450 job_id=lp1 vec={func:4.8,ind:4.5,mgmt:4.5,scale:4.4,ai:4.4} -> total=91 (强烈推荐)',
            '[TRACE][SQL] 12:10:01.460 upsertJobs platform=liepin rows=20 inserted=15 updated=5 elapsed=3.1ms',
            '[猎聘] 补齐完整 JD (3/10)：电商运营总监（620 字）',
            '{',
            '  "status": "ok"',
            '}',
        ].join('\n') + '\n'));

        const snap = await (await fetch(`${base}/api/jobs/runner`)).json();
        assert.equal(snap.running, true);
        assert.equal(snap.progress.stage, '补抓 JD');
        assert.equal(snap.progress.current, 3);
        assert.equal(snap.progress.total, 10);
        assert.ok(snap.summaryLogs.some(l => l.includes('补齐完整 JD (3/10)')));
        assert.ok(snap.summaryLogs.every(l => !l.startsWith('[TRACE]')));
        assert.ok(snap.summaryLogs.every(l => l !== '{' && !l.startsWith('"status"')));
        assert.ok(snap.rawLogs.some(l => l.includes('[TRACE][NET]')));
        assert.ok(snap.rawLogs.some(l => l.includes('[TRACE][SCORE]')));
        assert.ok(snap.rawLogs.some(l => l.includes('[TRACE][SQL]')));
        assert.ok(snap.totalRawCount >= 10);

        fakeChild.emit('exit', 0);
        const snapEnd = await (await fetch(`${base}/api/jobs/runner`)).json();
        assert.equal(snapEnd.running, false);
        assert.equal(snapEnd.progress.current, 10);
    });
});

test('候选人匹配画像 API：读取默认画像、保存自定义权重/薪资并立即重算全库', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const profilePath = path.join(dir, 'candidate_profile.json');
    const board = createJobBoard({ dbPath, blocklistPath, profilePath, enableScheduler: false });
    await withServer(board, async base => {
        const p0 = await (await fetch(`${base}/api/jobs/profile`)).json();
        assert.equal(p0.isCustom, false);
        assert.ok(Array.isArray(p0.targetRoles));

        const saved = await (await postJson(`${base}/api/jobs/profile`, {
            yearsExperience: 16,
            englishLevel: 'working',
            expectedMonthlySalaryK: { min: 35, ideal: 55 },
            targetRoles: ['AI电商总监', '电商总监'],
            primaryIndustries: ['互联网', '智能家居'],
            weights: {
                functionalFit: 40,
                industryFit: 20,
                managementScopeFit: 10,
                businessScaleFit: 10,
                differentiatedEdge: 20,
            },
            rescore: true,
        })).json();
        assert.equal(saved.ok, true);
        assert.equal(saved.profile.isCustom, true);
        assert.equal(saved.profile.yearsExperience, 16);
        assert.equal(saved.profile.englishLevel, 'working');
        assert.equal(saved.profile.expectedMonthlySalaryK.min, 35);
        assert.equal(saved.profile.weights.functionalFit, 0.4);
        assert.equal(saved.rescore.total, 3);

        const p1 = await (await fetch(`${base}/api/jobs/profile`)).json();
        assert.equal(p1.isCustom, true);
        assert.equal(p1.expectedMonthlySalaryK.ideal, 55);
        assert.deepEqual(p1.targetRoles, ['AI电商总监', '电商总监']);
    });
});

test('个人档案 API 与会话投递简历/回传回复布尔门禁校验', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const profilePath = path.join(dir, 'candidate_profile.json');
    const dossierPath = path.join(dir, 'personal_dossier.json');
    const rulesPath = path.join(dir, 'screening_rules.json');
    const { spawn, runs } = captureRuns();
    const db = store.open(dbPath);
    const conv = store.upsertConversation(db, {
        platform: 'boss', jobId: '2001', hrName: '林女士', company: '星辰科技公司', jobTitle: '电商总监',
    });
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, profilePath, dossierPath, rulesPath, enableScheduler: false, spawn });
    await withServer(board, async base => {
        const d0 = await (await fetch(`${base}/api/jobs/dossier`)).json();
        assert.ok(d0.resumeSummary && Array.isArray(d0.resumeSummary.highlights));
        assert.equal(d0.communicationPolicy.refuseWechat, true);
        assert.ok(Array.isArray(d0.missingFields));

        const saved = await (await postJson(`${base}/api/jobs/dossier`, {
            preferences: { noticePeriod: '一个月内', acceptRelocation: false, salaryExpectation: { minK: 30, idealK: 50, note: '30K*14起' } },
            communicationPolicy: { refuseWechat: true, resumeRevisionPolicy: 'evaluate', maxAutoFollowupRounds: 3 },
        })).json();
        assert.equal(saved.ok, true);
        assert.equal(saved.dossier.preferences.noticePeriod, '一个月内');
        assert.equal(saved.dossier.communicationPolicy.maxAutoFollowupRounds, 3);

        const rules = await (await fetch(`${base}/api/jobs/screening-rules`)).json();
        assert.equal(rules.refuseWechat, true);
        assert.equal(rules.maxAutoFollowupRounds, 3);

        // send-resume 严格校验布尔 live
        for (const badLive of ['true', '1', 1, 0, null]) {
            assert.equal((await postJson(`${base}/api/jobs/conversations/${conv.id}/send-resume`, { live: badLive })).status, 400);
        }
        assert.equal(runs.length, 0);
        const srDry = await (await postJson(`${base}/api/jobs/conversations/${conv.id}/send-resume`, { variant: 'ai', live: false })).json();
        assert.equal(srDry.ok, true);
        assert.ok(runs.at(-1).includes('--action=send_resume'));
        assert.ok(runs.at(-1).includes('--live=0'));
        const srLive = await (await postJson(`${base}/api/jobs/conversations/${conv.id}/send-resume`, { variant: 'ai', live: true })).json();
        assert.equal(srLive.ok, true);
        assert.ok(runs.at(-1).includes('--live=1'));

        // deliver-draft 严格校验布尔 live 且保留旧 /send 返回 410
        assert.equal((await postJson(`${base}/api/jobs/conversations/${conv.id}/send`, { content: 'legacy' })).status, 410);
        assert.equal((await postJson(`${base}/api/jobs/conversations/${conv.id}/deliver-draft`, { content: 'hi', live: '1' })).status, 400);
        const ddDry = await (await postJson(`${base}/api/jobs/conversations/${conv.id}/deliver-draft`, { content: '您好，我们在这里沟通即可', live: false })).json();
        assert.equal(ddDry.ok, true);
        assert.ok(runs.at(-1).includes('--action=deliver_reply'));
        assert.ok(runs.at(-1).includes('--live=0'));
    });
});

test('Phase 3：统一开场白询问基础信息、今日新增筛选、每日监控闭环、改简历审批与关联面试', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const profilePath = path.join(dir, 'candidate_profile.json');
    const dossierPath = path.join(dir, 'personal_dossier.json');
    const rulesPath = path.join(dir, 'screening_rules.json');
    const { spawn, runs } = captureRuns();
    const db = store.open(dbPath);
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 5 * 86400000).toISOString();
    db.prepare('UPDATE jobs SET first_seen_at = ?, match_score = ? WHERE platform = ? AND job_id = ?').run(nowIso, 88, 'liepin', '2001');
    db.prepare('UPDATE jobs SET first_seen_at = ?, match_score = ? WHERE platform = ? AND job_id = ?').run(oldIso, 70, 'boss', '2002');
    const convApprove = store.upsertConversation(db, {
        platform: 'liepin', jobId: '2001', hrName: '王女士', company: '星辰科技公司', jobTitle: '电商总监',
        status: 'human_takeover', aiMode: false, tags: ['要求改简历-合理待审'], pendingAction: 'review_resume_revision',
    });
    const convReject = store.upsertConversation(db, {
        platform: 'boss', jobId: '2002', hrName: '刘先生', company: '某中介', jobTitle: '运营总监',
        status: 'human_takeover', aiMode: false, tags: ['要求改简历-合理待审'], pendingAction: 'review_resume_revision',
    });
    const iv = store.upsertInterview(db, {
        conversationId: convApprove.id, platform: 'liepin', jobId: '2001', company: '星辰科技公司', jobTitle: '电商总监',
        format: 'online', round: '一面在线初聊', scheduledStartAt: '2026-12-31T15:00', status: 'confirmed',
    });
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, profilePath, dossierPath, rulesPath, enableScheduler: false, spawn });
    await withServer(board, async base => {
        // 1. 今日新增统计与 onlyToday=1 筛选
        const ovAll = await (await fetch(`${base}/api/jobs/overview?status=all`)).json();
        assert.equal(ovAll.stats.todayNewCount, 1);
        assert.equal(ovAll.stats.todayStrongCount, 1);
        assert.ok(ovAll.nextActions.some(a => a.id === 'today_strong' && a.preset === 'today'));
        const ovToday = await (await fetch(`${base}/api/jobs/overview?status=all&onlyToday=1`)).json();
        assert.equal(ovToday.jobs.length, 1);
        assert.equal(ovToday.jobs[0].jobId, '2001');

        // 2. enqueueApply 默认开场白包含询问基础信息
        const enq = await (await postJson(`${base}/api/jobs/apply-queue/enqueue`, { platform: 'liepin', jobId: '2001' })).json();
        assert.equal(enq.ok, true);
        const queue = await (await fetch(`${base}/api/jobs/apply-queue`)).json();
        const item = queue.items.find(x => x.jobId === '2001');
        assert.ok(item && item.greetingText.includes('办公地点') && item.greetingText.includes('双休'));

        // 3. daily-pipeline 校验布尔 autoEnqueue 并启动双平台采集
        assert.equal((await postJson(`${base}/api/jobs/daily-pipeline`, { autoEnqueue: 'true' })).status, 400);
        assert.equal(runs.length, 0);
        const pipe = await (await postJson(`${base}/api/jobs/daily-pipeline`, { autoEnqueue: false })).json();
        assert.equal(pipe.ok, true);
        assert.equal(runs.length, 1);

        // 4. 改简历审批 approve / reject（均只存本地草稿 isDraft=true）
        assert.equal((await postJson(`${base}/api/jobs/conversations/${convApprove.id}/resolve-revision`, { decision: 'maybe' })).status, 400);
        const appRes = await (await postJson(`${base}/api/jobs/conversations/${convApprove.id}/resolve-revision`, { decision: 'approve' })).json();
        assert.equal(appRes.ok, true);
        assert.equal(appRes.conversation.pendingAction, '');
        assert.ok(appRes.conversation.tags.includes('要求改简历-合理已同意'));
        assert.equal(appRes.message.isDraft, true);

        const rejRes = await (await postJson(`${base}/api/jobs/conversations/${convReject.id}/resolve-revision`, { decision: 'reject', note: '虚构经历' })).json();
        assert.equal(rejRes.ok, true);
        assert.equal(rejRes.conversation.status, 'screened_out');
        assert.ok(rejRes.conversation.tags.includes('要求改简历-无理已拒'));
        assert.equal(rejRes.message.isDraft, true);

        // 5. 会话消息接口返回 linkedInterview
        const msgData = await (await fetch(`${base}/api/jobs/conversations/${convApprove.id}/messages`)).json();
        assert.ok(msgData.linkedInterview && msgData.linkedInterview.id === iv.id);
    });
});

test('智能跟进提醒与跨模块快速检索 API', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const db = store.open(dbPath);
    const now = Date.now();
    const soonIso = new Date(now + 2 * 3600000 + 8 * 3600000).toISOString().slice(0, 16); // 粗略 +08:00 的 2h 后
    const oldMsgIso = new Date(now - 30 * 3600000).toISOString();
    const oldAppliedIso = new Date(now - 5 * 86400000).toISOString();

    db.prepare('UPDATE jobs SET status = ?, last_seen_at = ? WHERE platform = ? AND job_id = ?')
        .run('applied', oldAppliedIso, 'liepin', '2001');
    const c1 = store.upsertConversation(db, {
        platform: 'boss', jobId: '2002', hrName: '陈先生', company: '停滞公司', jobTitle: '渠道总监',
        status: 'active_ai', lastMessageAt: oldMsgIso,
    }, oldMsgIso);
    db.prepare('UPDATE hr_conversations SET last_message_at = ? WHERE id = ?').run(oldMsgIso, c1.id);
    store.upsertConversation(db, {
        platform: 'boss', jobId: '9999', hrName: '周女士', company: '已淘汰公司', jobTitle: '运营总监',
        status: 'screened_out', lastMessageAt: oldMsgIso,
    }, oldMsgIso);
    store.upsertInterview(db, {
        company: '即将面试科技', jobTitle: '电商总监', format: 'online',
        round: '二面业务深聊', scheduledStartAt: soonIso, status: 'confirmed',
    });
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false });
    await withServer(board, async base => {
        const rem = await (await fetch(`${base}/api/jobs/reminders`)).json();
        assert.equal(rem.stats.upcomingInterviews, 1);
        assert.equal(rem.stats.staleConversations, 1);
        assert.equal(rem.stats.appliedNoReply, 1);
        assert.equal(rem.stats.total, 3);

        const qs = await (await fetch(`${base}/api/jobs/quick-search?q=${encodeURIComponent('总监')}`)).json();
        assert.ok(qs.jobs.length >= 1);
        assert.ok(qs.conversations.length >= 1);
        assert.ok(qs.interviews.length >= 1);
    });
});

test('面试前 AI 作战简报与总览漏斗/待办 API', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const rulesPath = path.join(dir, 'screening_rules.json');
    const db = store.open(dbPath);
    const jd = '负责集团互联网品牌天猫、京东全渠道电商运营与团队管理，推动0-1新品增长与毛利控价，鼓励AI自动化提效。';
    store.updateJobDescription(db, { platform: 'liepin', jobId: '2001', description: jd });
    const conv = store.upsertConversation(db, {
        platform: 'liepin', jobId: '2001', hrName: '王女士', company: '星辰科技公司', jobTitle: '电商总监',
        status: 'interview_ready', extractedInfo: { location: '上海天河', salary: '40-60k' },
    });
    const iv = store.upsertInterview(db, {
        conversationId: conv.id, platform: 'liepin', jobId: '2001', company: '星辰科技公司', jobTitle: '电商总监',
        format: 'online', round: '一面在线初聊', scheduledStartAt: '2026-12-31T15:00', status: 'confirmed',
    });
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, rulesPath, enableScheduler: false });
    await withServer(board, async base => {
        const missing = await fetch(`${base}/api/jobs/interviews/9999/prep-brief`);
        assert.equal(missing.status, 404);

        const brief = await (await fetch(`${base}/api/jobs/interviews/${iv.id}/prep-brief`)).json();
        assert.equal(brief.interview.company, '星辰科技公司');
        assert.ok(brief.job && brief.job.description.includes('AI自动化'));
        assert.ok(brief.unverifiedDimensions.some(d => d.key === 'schedule'));
        assert.ok(brief.questionsToAsk.length >= 3);
        assert.ok(brief.starPrompts.length >= 2);

        const ov = await (await fetch(`${base}/api/jobs/overview?status=new`)).json();
        assert.equal(ov.funnel.conversations, 1);
        assert.equal(ov.funnel.interviewReady, 1);
        assert.equal(ov.funnel.confirmedInterviews, 1);
        assert.ok(Array.isArray(ov.nextActions) && ov.nextActions.length >= 1);
    });
});

test('面试日程中心：多轮次新建、线上/线下切换、时间冲突检测与 .ics 日历导出', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false });
    await withServer(board, async base => {
        const iv1Res = await (await postJson(`${base}/api/jobs/interviews`, {
            platform: 'boss',
            jobId: '2001',
            company: '星辰科技公司',
            jobTitle: '电商总监',
            format: 'online',
            round: '一面在线初聊',
            interviewer: '业务 VP',
            meetingPlatform: '腾讯会议',
            scheduledStartAt: '2026-12-31T19:00',
            durationMin: 45,
            locationOrLink: 'https://meeting.tencent.com/demo',
        })).json();
        assert.equal(iv1Res.ok, true);
        assert.equal(iv1Res.interview.status, 'confirmed');
        assert.equal(iv1Res.interview.round, '一面在线初聊');

        const iv2Res = await (await postJson(`${base}/api/jobs/interviews`, {
            platform: 'liepin',
            company: '第二家公司',
            jobTitle: '运营总监',
            format: 'onsite',
            round: '终面/面聊',
            scheduledStartAt: '2026-12-31T19:30',
            durationMin: 60,
            locationOrLink: '上海天河珠江新城',
        })).json();
        assert.equal(iv2Res.ok, true);

        const ivNoTime = await (await postJson(`${base}/api/jobs/interviews`, {
            company: '待排期公司',
            jobTitle: '增长负责人',
            format: 'online',
        })).json();
        assert.equal(ivNoTime.interview.status, 'pending_confirm');

        const list = await (await fetch(`${base}/api/jobs/interviews`)).json();
        assert.equal(list.stats.total, 3);
        assert.equal(list.stats.conflictCount, 2);
        const first = list.items.find(x => x.id === iv1Res.interview.id);
        assert.deepEqual(first.conflictIds, [iv2Res.interview.id]);

        const badIcs = await fetch(`${base}/api/jobs/interviews/${ivNoTime.interview.id}/ics`);
        assert.equal(badIcs.status, 400);

        const icsRes = await fetch(`${base}/api/jobs/interviews/${iv1Res.interview.id}/ics`);
        assert.equal(icsRes.status, 200);
        assert.ok(icsRes.headers.get('content-type').includes('text/calendar'));
        const icsText = await icsRes.text();
        assert.ok(icsText.includes('BEGIN:VCALENDAR'));
        assert.ok(icsText.includes('BEGIN:VEVENT'));
        assert.ok(icsText.includes('DTSTART:20261231T110000Z'));
        assert.ok(icsText.includes('TRIGGER:-PT30M'));
    });
});

test('HR 会话新建、粘贴 HR 回复即时二筛提取（含追问、底线淘汰与自动生成待确认约面）', async () => {
    const { dir, dbPath, blocklistPath } = tmpSetup();
    const rulesPath = path.join(dir, 'screening_rules.json');
    const board = createJobBoard({ dbPath, blocklistPath, rulesPath, enableScheduler: false });
    await withServer(board, async base => {
        const created = await (await postJson(`${base}/api/jobs/conversations`, {
            platform: 'liepin',
            jobId: '2001',
        })).json();
        assert.equal(created.ok, true);
        assert.equal(created.conversation.company, '星辰科技公司');
        const convId = created.conversation.id;

        const r1 = await (await postJson(`${base}/api/jobs/conversations/${convId}/ingest`, {
            content: '我们在上海天河区，周末双休，薪资40-60k，五险一金全额。',
        })).json();
        assert.equal(r1.ok, true);
        assert.equal(r1.decision, 'ask_followup');
        assert.equal(r1.conversation.extractedInfo.salary, '40-60k');
        assert.ok(r1.reply && r1.reply.isDraft === true);

        const r2 = await (await postJson(`${base}/api/jobs/conversations/${convId}/ingest`, {
            content: '主要负责集团天猫京东全渠道电商运营与15人团队管理，这周三下午3点方便线上视频聊吗？',
        })).json();
        assert.equal(r2.ok, true);
        assert.equal(r2.decision, 'interview_ready');
        assert.ok(r2.interview && r2.interview.status === 'pending_confirm');
        assert.ok(r2.conversation.extractedInfo.responsibilities);

        const c2 = await (await postJson(`${base}/api/jobs/conversations`, {
            platform: 'boss',
            company: '底线测试公司',
            jobTitle: '运营总监',
            initialHrMessage: '公司目前实行单休，薪资18-22k。',
        })).json();
        assert.equal(c2.ok, true);
        assert.equal(c2.conversation.status, 'screened_out');
        assert.ok(c2.conversation.redLineHit.includes('单休'));
    });
});

test('筛选增强（hasJd / hideGates / filteredTotal / missingJdStrongCount）、批量改状态与批量入队', async () => {
    const { dbPath, blocklistPath } = tmpSetup();
    const db = store.open(dbPath);
    const longJd = '负责集团品牌天猫、京东、拼多多、抖音全渠道电商运营与团队管理，推动营收从1亿增长到5亿，具备数据化与AI提效能力。';
    store.updateJobDescription(db, { platform: 'liepin', jobId: '2001', description: longJd });
    db.prepare('UPDATE jobs SET match_score = ?, match_tier = ?, match_summary = ? WHERE platform = ? AND job_id = ?')
        .run(88, 'strong', JSON.stringify({ score: 88, tier: 'strong', tierLabel: '强烈推荐', hasJd: true, gates: [], reasons: [] }), 'liepin', '2001');
    db.prepare('UPDATE jobs SET match_score = ?, match_tier = ?, match_summary = ? WHERE platform = ? AND job_id = ?')
        .run(82, 'strong', JSON.stringify({ score: 82, tier: 'strong', tierLabel: '强烈推荐', hasJd: false, gates: ['需确认英语要求'], reasons: [] }), 'boss', '2002');
    db.close();

    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false });
    await withServer(board, async base => {
        const ovAll = await (await fetch(`${base}/api/jobs/overview?status=new`)).json();
        assert.equal(ovAll.stats.missingJdStrongCount, 1);
        assert.equal(ovAll.stats.filteredTotal, 2);

        const ovWithJd = await (await fetch(`${base}/api/jobs/overview?status=new&hasJd=1`)).json();
        assert.equal(ovWithJd.stats.filteredTotal, 1);
        assert.equal(ovWithJd.jobs[0].jobId, '2001');

        const ovNoJd = await (await fetch(`${base}/api/jobs/overview?status=new&hasJd=0`)).json();
        assert.equal(ovNoJd.stats.filteredTotal, 1);
        assert.equal(ovNoJd.jobs[0].jobId, '2002');

        const ovNoGates = await (await fetch(`${base}/api/jobs/overview?status=new&hideGates=1`)).json();
        assert.equal(ovNoGates.stats.filteredTotal, 1);
        assert.equal(ovNoGates.jobs[0].jobId, '2001');

        const badBatch = await postJson(`${base}/api/jobs/batch-status`, { items: [], status: 'shortlisted' });
        assert.equal(badBatch.status, 400);

        const batchRes = await (await postJson(`${base}/api/jobs/batch-status`, {
            items: [{ platform: 'liepin', jobId: '2001' }, { platform: 'boss', jobId: '2002' }],
            status: 'shortlisted',
        })).json();
        assert.equal(batchRes.ok, true);
        assert.equal(batchRes.updated, 2);

        const ovShort = await (await fetch(`${base}/api/jobs/overview?status=shortlisted`)).json();
        assert.equal(ovShort.stats.shortlistedCount, 2);

        const enqBatch = await (await postJson(`${base}/api/jobs/apply-queue/enqueue`, {
            items: [
                { platform: 'liepin', jobId: '2001' },
                { platform: 'boss', jobId: '2002' },
                { platform: 'boss', jobId: '2003' }, // 已屏蔽应自动跳过
            ],
        })).json();
        assert.equal(enqBatch.ok, true);
        assert.equal(enqBatch.matched, 2);
        assert.equal(enqBatch.added, 2);
    });
});

test('多任务并发与按平台自动排队：采集中可同时渲染本地简历/操作另一平台，同平台自动排队并在空闲后自启', async () => {
    const { EventEmitter } = require('node:events');
    const { dbPath, blocklistPath } = tmpSetup();

    const spawned = [];
    const mockSpawn = (_cmd, args) => {
        const child = new EventEmitter();
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.kill = () => {};
        spawned.push({ args, child });
        return child;
    };

    const board = createJobBoard({ dbPath, blocklistPath, enableScheduler: false, spawn: mockSpawn });
    await withServer(board, async base => {
        // 1. 启动猎聘采集
        const t1 = await (await fetch(`${base}/api/jobs/action`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'crawl', platform: 'liepin', keyword: '电商总监', city: '上海' }),
        })).json();
        assert.equal(t1.ok, true);
        assert.equal(t1.queued, false);
        assert.equal(spawned.length, 1);

        // 2. 采集中并发启动「仅重新生成本地 PDF」（不占浏览器，立即并行）
        const t2 = await (await fetch(`${base}/api/jobs/resume-sync`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ variant: 'default', rebuildOnly: true }),
        })).json();
        assert.equal(t2.ok, true);
        assert.equal(t2.queued, false);
        assert.equal(t2.runner.runningCount, 2);
        assert.equal(spawned.length, 2);

        // 3. 采集中并发启动 BOSS 简历同步（不同平台 Profile，立即并行）
        const t3 = await (await fetch(`${base}/api/jobs/resume-sync`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'boss', variant: 'ai', live: false }),
        })).json();
        assert.equal(t3.ok, true);
        assert.equal(t3.queued, false);
        assert.equal(t3.runner.runningCount, 3);
        assert.equal(spawned.length, 3);

        // 4. 采集中触发同平台（猎聘）HR 消息同步 -> 不报错，自动排队，不打断采集
        const t4 = await (await fetch(`${base}/api/jobs/messenger/sync`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ platform: 'liepin', live: false }),
        })).json();
        assert.equal(t4.ok, true);
        assert.equal(t4.queued, true);
        assert.equal(t4.runner.status, 'queued');
        assert.equal(t4.runner.queuedCount, 1);
        assert.equal(spawned.length, 3); // 尚未 spawn，避免 Edge Profile 冲突

        // 5. 猎聘采集结束 -> 排队中的猎聘消息同步自动启动
        spawned[0].child.emit('exit', 0);
        assert.equal(spawned.length, 4);
        const snap4 = await (await fetch(`${base}/api/jobs/runner?taskId=${t4.taskId}`)).json();
        assert.equal(snap4.status, 'running');
        assert.equal(snap4.queuedCount, 0);

        // 清理全部 mock 子进程
        for (const s of spawned) s.child.emit('exit', 0);
    });
});
