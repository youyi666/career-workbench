/**
 * @desc Career Workbench 独立后端服务：管理本地 SQLite 职位库与屏蔽名单，提供候选筛选、状态流转、屏蔽管理、HR 多轮沟通筛选、面试日程与可选 AI/浏览器伴随采集接口
 * @usage const jobBoard = require('./job_board.cjs').createJobBoard();
 * @keywords 求职工作台 SQLite 职位看板 AI匹配 面试日程
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { PROJECT_ROOT, DATA_DIR, OUTPUT_DIR } = require('../engine/config.cjs');
const aiClient = require('../engine/ai_client.cjs');
const { seedDemoData } = require('../engine/seed_demo.cjs');

const VALID_STATUSES = new Set(['new', 'shortlisted', 'applied', 'ignored', 'blocked']);
const VALID_PLATFORMS = new Set(['boss', 'liepin']);
const VALID_ACTIONS = new Set(['watch', 'login', 'crawl', 'enrich']);

function json(res, status, data) {
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Length': body.length,
    });
    res.end(body);
}

function readJsonBody(req, maxBytes = 128 * 1024) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', chunk => {
            total += chunk.length;
            if (total > maxBytes) {
                reject(Object.assign(new Error('请求体过大'), { status: 413 }));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8');
                const body = raw ? JSON.parse(raw) : {};
                if (!body || typeof body !== 'object' || Array.isArray(body)) {
                    reject(Object.assign(new Error('请求体必须为 JSON 对象'), { status: 400 }));
                    return;
                }
                resolve(body);
            } catch {
                reject(Object.assign(new Error('请求不是有效的 JSON'), { status: 400 }));
            }
        });
        req.on('error', reject);
    });
}

function requireBoolean(value, name) {
    if (typeof value !== 'boolean') {
        throw Object.assign(new Error('参数 ' + name + ' 必须为布尔值 true 或 false'), { status: 400 });
    }
    return value;
}

function safeJson(text, fallback) {
    try { return JSON.parse(text); } catch { return fallback; }
}

function isPath(pathname) {
    return pathname === '/jobs' || pathname === '/jobs/' || pathname.startsWith('/api/jobs/');
}

function createJobBoard(options = {}) {
    const automationRoot = options.automationRoot || PROJECT_ROOT;
    const crawlerDir = options.crawlerDir || path.join(PROJECT_ROOT, 'engine');
    const crawlerScript = path.join(crawlerDir, 'job_crawler.cjs');
    const applierScript = path.join(crawlerDir, 'job_applier.cjs');
    const messengerScript = path.join(crawlerDir, 'job_messenger.cjs');
    const resumeSyncScript = path.join(crawlerDir, 'resume_sync.cjs');
    const resumeOutDir = options.resumeOutDir || path.join(OUTPUT_DIR, 'resumes');
    const dataDir = options.dataDir || DATA_DIR;
    const demoMode = Boolean(options.demoMode);

    let store, blocklistMod, matcherMod, messengerMod, dossierMod;
    try {
        store = options.store || require(path.join(crawlerDir, 'job_store.cjs'));
        blocklistMod = options.blocklistMod || require(path.join(crawlerDir, 'blocklist.cjs'));
        matcherMod = options.matcherMod || require(path.join(crawlerDir, 'job_matcher.cjs'));
        messengerMod = options.messengerMod || require(path.join(crawlerDir, 'job_messenger.cjs'));
        dossierMod = options.dossierMod || require(path.join(crawlerDir, 'personal_dossier.cjs'));
    } catch (error) {
        if (error.code !== 'MODULE_NOT_FOUND') throw error;
        console.warn('[career-workbench] 缺少核心引擎模块，已停用求职路由。', error.message.split('\n')[0]);
        return {
            isPath,
            async handle(req, res) {
                json(res, 503, { error: '本机未安装完整的求职核心引擎模块。' });
            },
        };
    }
    const dbPath = options.dbPath || store.DEFAULT_DB_PATH;
    const blocklistPath = options.blocklistPath || (options.dataDir ? path.join(dataDir, 'job_blocklist.json') : blocklistMod.BLOCKLIST_PATH);
    const rulesPath = options.rulesPath || (options.dataDir ? path.join(dataDir, 'screening_rules.json') : messengerMod.DEFAULT_RULES_PATH);
    const profilePath = options.profilePath || (options.dataDir ? path.join(dataDir, 'candidate_profile.json') : matcherMod.DEFAULT_PROFILE_PATH);
    const dossierPath = options.dossierPath || (options.dataDir
        ? path.join(dataDir, 'personal_dossier.json')
        : (options.profilePath
            ? path.join(path.dirname(profilePath), 'personal_dossier.json')
            : (options.dbPath ? path.join(path.dirname(dbPath), 'personal_dossier.json') : dossierMod.DEFAULT_DOSSIER_PATH)));
    const schedulePath = options.schedulePath || path.join(path.dirname(dbPath), 'schedule_config.json');
    const monitorStatusPath = options.monitorStatusPath || path.join(path.dirname(dbPath), 'monitor_status.json');
    if (!options.dbPath && dossierMod && typeof dossierMod.loadDossier === 'function') {
        try { dossierMod.loadDossier({ dossierPath, profilePath, blocklistPath, createIfMissing: true, ensureProfile: true }); } catch {}
    }
    const resumeLiveDir = options.resumeLiveDir || path.join(path.dirname(dbPath), 'resume_sync_live');
    const resumeLiveStatePath = path.join(resumeLiveDir, 'live_state.json');
    const resumeLiveFramePath = path.join(resumeLiveDir, 'live_frame.jpg');
    const htmlPath = options.htmlPath || path.join(PROJECT_ROOT, 'web', 'dist', 'index.html');
    const spawnImpl = options.spawn || spawn;

    let taskSeq = 0;
    const taskPool = [];

    function resourcesForPlatform(platform) {
        const p = String(platform || '').toLowerCase();
        if (!p || p === 'local' || p === 'none') return [];
        if (p === 'boss') return ['boss'];
        if (p === 'liepin') return ['liepin'];
        return ['boss', 'liepin'];
    }

    function runningTasks() {
        return taskPool.filter(t => t.status === 'running');
    }

    function queuedTasks() {
        return taskPool.filter(t => t.status === 'queued');
    }

    function findResourceConflicts(resources) {
        if (!resources || !resources.length) return [];
        const busy = new Set();
        for (const t of runningTasks()) {
            for (const r of (t.resources || [])) busy.add(r);
        }
        return resources.filter(r => busy.has(r));
    }

    function openDb() {
        return store.open(dbPath);
    }

    function readResumes() {
        try {
            if (!fs.existsSync(resumeOutDir)) return [];
            return fs.readdirSync(resumeOutDir)
                .filter(name => (name.endsWith('.pdf') || name.endsWith('.docx')) && !name.startsWith('_render_'))
                .map(name => {
                    const stat = fs.statSync(path.join(resumeOutDir, name));
                    return { name, updatedAt: stat.mtime.toISOString(), sizeKb: Math.round(stat.size / 1024) };
                })
                .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        } catch {
            return [];
        }
    }

    function defaultStageForAction(action) {
        if (action === 'crawl' || action === 'watch') return '采集列表';
        if (action === 'enrich') return '补抓 JD';
        if (action === 'apply_dry_run' || action === 'apply_live') return '自动投递';
        if (action === 'messenger_dry_run' || action === 'messenger_live') return 'HR 消息同步';
        if (action === 'resume_rebuild') return '渲染本地简历';
        if (action === 'resume_sync_dry_run' || action === 'resume_sync_live') return '简历同步';
        if (action === 'login') return '扫码登录';
        return '任务执行';
    }

    function pushRunnerLine(record, rawLine) {
        const trimmed = String(rawLine || '').trim();
        if (!trimmed || /UNDICI-EHPA|trace-warnings|ExperimentalWarning: SQLite/.test(trimmed)) return;

        record.rawLogs.push(trimmed);
        record.totalRawCount += 1;
        if (record.rawLogs.length > 300) record.rawLogs.splice(0, record.rawLogs.length - 300);

        const progMatch = trimmed.match(/^\[TRACE\]\[PROGRESS\]\s+(?:\d{2}:\d{2}:\d{2}\.\d{3}\s+)?(\{.+\})$/);
        if (progMatch) {
            const parsed = safeJson(progMatch[1], null);
            if (parsed && typeof parsed === 'object') {
                record.progress = {
                    stage: String(parsed.stage || record.progress.stage || '执行中'),
                    current: Math.max(0, Number(parsed.current) || 0),
                    total: Math.max(0, Number(parsed.total) || 0),
                    detail: String(parsed.detail || ''),
                };
            }
            return;
        }

        if (trimmed.startsWith('[TRACE]')) return;

        // 从自然语言业务日志兜底提取阶段与进度
        const jdMatch = trimmed.match(/(?:补齐完整 JD|检测到 JD 变化并更新)\s*\((\d+)\/(\d+)\)/);
        if (jdMatch) {
            record.progress = { stage: '补抓 JD', current: Number(jdMatch[1]), total: Number(jdMatch[2]), detail: trimmed };
        } else if (/^\[匹配引擎\]/.test(trimmed)) {
            record.progress = { stage: 'AI 匹配打分', current: 1, total: 1, detail: trimmed };
        } else if (/第\s*(\d+)\s*页：新增/.test(trimmed)) {
            const m = trimmed.match(/第\s*(\d+)\s*页/);
            record.progress = {
                stage: '采集列表',
                current: Math.max(record.progress.current, Number(m?.[1]) || 1),
                total: Math.max(record.progress.total, Number(m?.[1]) || 1),
                detail: trimmed,
            };
        }

        // 过滤掉脚本末尾打印的纯 JSON 摘要行，保持左屏人类可读日志干净
        if (/^[\[\]{},]+$/.test(trimmed) || /^"[a-zA-Z0-9_]+":/.test(trimmed)) return;

        record.summaryLogs.push(trimmed);
        if (record.summaryLogs.length > 120) record.summaryLogs.splice(0, record.summaryLogs.length - 120);
    }

    function pruneTaskPool() {
        while (taskPool.length > 12) {
            const idx = taskPool.findIndex(t => t.status !== 'running' && t.status !== 'queued');
            if (idx === -1) break;
            taskPool.splice(idx, 1);
        }
    }

    function launchTaskNow(record) {
        record.status = 'running';
        record.startedAt = new Date().toISOString();
        record.progress.stage = defaultStageForAction(record.action);
        const child = spawnImpl(process.execPath, record.args, {
            cwd: automationRoot,
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: false,
        });
        record.child = child;
        const appendLines = chunk => {
            const text = String(chunk || '').replace(/\r/g, '');
            for (const line of text.split('\n')) pushRunnerLine(record, line);
        };
        child.stdout?.on('data', appendLines);
        child.stderr?.on('data', appendLines);
        child.on('exit', code => {
            record.exitCode = code;
            record.endedAt = new Date().toISOString();
            record.status = code === 0 ? 'done' : 'failed';
            record.child = null;
            const endLine = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${record.endLabel}（exit=${code}）`;
            pushRunnerLine(record, endLine);
            if (code === 0 && record.progress.total > 0) {
                record.progress.current = record.progress.total;
            }
            if (typeof record.onExit === 'function') {
                try { record.onExit(code, record); } catch (err) { console.warn('[job_board] 任务结束回调异常：', err?.message || err); }
            }
            drainQueuedTasks();
        });
        child.on('error', err => {
            record.exitCode = -1;
            record.endedAt = new Date().toISOString();
            record.status = 'failed';
            record.child = null;
            pushRunnerLine(record, `${record.failLabel}：${err.message}`);
            drainQueuedTasks();
        });
    }

    function drainQueuedTasks() {
        for (const t of taskPool) {
            if (t.status !== 'queued') continue;
            if (findResourceConflicts(t.resources).length === 0) {
                pushRunnerLine(t, `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 平台通道已空闲，自动开始执行排队任务...`);
                launchTaskNow(t);
            }
        }
    }

    function submitRunnerTask({ action, platform, resources, args, startMessage, endLabel = '任务结束', failLabel = '启动失败', onExit } = {}) {
        const resList = resources !== undefined ? resources : resourcesForPlatform(platform);
        const conflicts = findResourceConflicts(resList);
        const record = {
            id: `t_${++taskSeq}`,
            action,
            platform: platform || 'local',
            resources: resList,
            args,
            endLabel,
            failLabel,
            onExit,
            status: conflicts.length ? 'queued' : 'running',
            startedAt: new Date().toISOString(),
            endedAt: null,
            exitCode: null,
            summaryLogs: [startMessage],
            rawLogs: [startMessage],
            totalRawCount: 1,
            progress: {
                stage: conflicts.length ? '排队等待中' : defaultStageForAction(action),
                current: 0,
                total: 0,
                detail: startMessage,
            },
            child: null,
        };
        record.logs = record.summaryLogs;
        taskPool.push(record);
        pruneTaskPool();

        if (conflicts.length) {
            pushRunnerLine(record, `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 检测到 ${conflicts.join('/')} 浏览器通道正在使用，已自动加入排队（不影响正在进行的任务，空闲后自动启动）`);
        } else {
            launchTaskNow(record);
        }
        return record;
    }

    function summarizeTask(t) {
        return {
            id: t.id,
            action: t.action,
            platform: t.platform,
            status: t.status,
            running: t.status === 'running',
            queued: t.status === 'queued',
            resources: t.resources || [],
            startedAt: t.startedAt,
            endedAt: t.endedAt || null,
            exitCode: t.exitCode ?? null,
            progress: { ...t.progress },
        };
    }

    function runnerSnapshot(taskId) {
        const activeList = runningTasks();
        const queuedList = queuedTasks();
        let cur = taskId ? taskPool.find(t => t.id === taskId) : null;
        if (!cur) cur = activeList[activeList.length - 1] || queuedList[0] || taskPool[taskPool.length - 1] || null;
        const tasks = taskPool.slice(-8).reverse().map(summarizeTask);
        if (!cur) {
            return {
                id: null,
                status: 'idle',
                running: false,
                anyActive: false,
                runningCount: 0,
                queuedCount: 0,
                action: null,
                platform: null,
                resources: [],
                startedAt: null,
                endedAt: null,
                exitCode: null,
                logs: [],
                summaryLogs: [],
                rawLogs: [],
                totalRawCount: 0,
                progress: { stage: '', current: 0, total: 0, detail: '' },
                tasks: [],
            };
        }
        return {
            id: cur.id,
            status: cur.status,
            running: cur.status === 'running',
            anyActive: activeList.length > 0 || queuedList.length > 0,
            runningCount: activeList.length,
            queuedCount: queuedList.length,
            action: cur.action,
            platform: cur.platform,
            resources: cur.resources || [],
            startedAt: cur.startedAt,
            endedAt: cur.endedAt || null,
            exitCode: cur.exitCode ?? null,
            logs: cur.summaryLogs.slice(-120),
            summaryLogs: cur.summaryLogs.slice(-120),
            rawLogs: cur.rawLogs.slice(-300),
            totalRawCount: cur.totalRawCount,
            progress: { ...cur.progress },
            tasks,
        };
    }

    function getResumeSyncLiveState() {
        const hasFrame = fs.existsSync(resumeLiveFramePath);
        const frameMtime = hasFrame ? fs.statSync(resumeLiveFramePath).mtimeMs : 0;
        try {
            if (!fs.existsSync(resumeLiveStatePath)) {
                return { status: 'idle', hasFrame, frameMtime, finished: false };
            }
            const data = JSON.parse(fs.readFileSync(resumeLiveStatePath, 'utf8'));
            return { ...data, hasFrame, frameMtime };
        } catch {
            return { status: 'idle', hasFrame, frameMtime, finished: false };
        }
    }

    function sendResumeSyncLiveFrame(res) {
        if (!fs.existsSync(resumeLiveFramePath)) {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: '暂无直播画面' }));
            return;
        }
        try {
            const buf = fs.readFileSync(resumeLiveFramePath);
            res.writeHead(200, {
                'Content-Type': 'image/jpeg',
                'Cache-Control': 'no-store, no-cache, must-revalidate',
                'Content-Length': buf.length,
            });
            res.end(buf);
        } catch {
            res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: '读取直播画面失败' }));
        }
    }

    function queryOverview(searchParams) {
        const db = openDb();
        try {
            const platform = (searchParams.get('platform') || '').trim();
            const city = (searchParams.get('city') || '').trim();
            const status = (searchParams.get('status') || 'all').trim();
            const q = (searchParams.get('q') || '').trim();
            const onlyHidden = searchParams.get('onlyHidden') === '1';
            const includeBlocked = status === 'blocked' || searchParams.get('includeBlocked') === '1';
            const limit = Math.max(1, Math.min(Number(searchParams.get('limit') || 150), 500));

            const countsRow = db.prepare(`SELECT
                COUNT(*) AS total,
                SUM(CASE WHEN blocked = 0 AND status = 'new' THEN 1 ELSE 0 END) AS newCount,
                SUM(CASE WHEN blocked = 0 AND status = 'shortlisted' THEN 1 ELSE 0 END) AS shortlistedCount,
                SUM(CASE WHEN blocked = 0 AND status = 'applied' THEN 1 ELSE 0 END) AS appliedCount,
                SUM(CASE WHEN blocked = 0 AND status = 'ignored' THEN 1 ELSE 0 END) AS ignoredCount,
                SUM(CASE WHEN blocked = 1 THEN 1 ELSE 0 END) AS blockedCount,
                SUM(CASE WHEN blocked = 0 AND risk_flags LIKE '%hidden_company%' THEN 1 ELSE 0 END) AS hiddenCount,
                SUM(CASE WHEN blocked = 0 AND match_score >= 80 THEN 1 ELSE 0 END) AS strongCount,
                SUM(CASE WHEN blocked = 0 AND match_score >= 65 AND match_score < 80 THEN 1 ELSE 0 END) AS recommendedCount,
                SUM(CASE WHEN blocked = 0 AND status IN ('new', 'shortlisted') AND match_score >= 65 AND LENGTH(TRIM(COALESCE(description, ''))) < 40 THEN 1 ELSE 0 END) AS missingJdStrongCount
                FROM jobs`).get();

            const sort = (searchParams.get('sort') || 'match').trim();
            const minScore = Number(searchParams.get('minScore') || 0);
            const hasJd = (searchParams.get('hasJd') || '').trim();
            const hideGates = searchParams.get('hideGates') === '1';
            const onlyToday = searchParams.get('onlyToday') === '1';
            const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
            const todayStartIso = new Date(`${todayDate}T00:00:00+08:00`).toISOString();
            const todayCountsRow = db.prepare(`SELECT
                SUM(CASE WHEN blocked = 0 AND first_seen_at >= ? THEN 1 ELSE 0 END) AS todayNewCount,
                SUM(CASE WHEN blocked = 0 AND match_score >= 80 AND first_seen_at >= ? THEN 1 ELSE 0 END) AS todayStrongCount
                FROM jobs`).get(todayStartIso, todayStartIso);
            const todayNewCount = Number(todayCountsRow?.todayNewCount || 0);
            const todayStrongCount = Number(todayCountsRow?.todayStrongCount || 0);
            const where = [];
            const params = [];
            if (!includeBlocked) where.push('blocked = 0');
            if (platform && VALID_PLATFORMS.has(platform)) { where.push('platform = ?'); params.push(platform); }
            if (minScore > 0) { where.push('match_score >= ?'); params.push(minScore); }
            if (onlyToday) {
                where.push('first_seen_at >= ?');
                params.push(todayStartIso);
            }
            if (hasJd === '1') {
                where.push("LENGTH(TRIM(COALESCE(description, ''))) >= 40");
            } else if (hasJd === '0') {
                where.push("LENGTH(TRIM(COALESCE(description, ''))) < 40");
            }
            if (hideGates) {
                where.push("(match_summary IS NULL OR match_summary = '' OR match_summary LIKE '%\"gates\":[]%')");
            }
            if (city) {
                const cityList = city.split(/[,，、;；/\s]+/).map(s => s.trim().replace(/市$/, '')).filter(Boolean);
                if (cityList.length === 1) {
                    where.push('city LIKE ?');
                    params.push(`%${cityList[0]}%`);
                } else if (cityList.length > 1) {
                    where.push(`(${cityList.map(() => 'city LIKE ?').join(' OR ')})`);
                    for (const c of cityList) params.push(`%${c}%`);
                }
            }
            if (status && status !== 'all' && VALID_STATUSES.has(status)) { where.push('status = ?'); params.push(status); }
            if (onlyHidden) where.push("risk_flags LIKE '%hidden_company%'");
            if (q) {
                where.push('(title LIKE ? OR company LIKE ? OR industry LIKE ? OR tags LIKE ?)');
                const like = `%${q}%`;
                params.push(like, like, like, like);
            }

            const orderClause = sort === 'recent'
                ? 'last_seen_at DESC, match_score DESC'
                : "CASE status WHEN 'shortlisted' THEN 0 WHEN 'new' THEN 1 WHEN 'applied' THEN 2 WHEN 'ignored' THEN 3 ELSE 4 END, match_score DESC, last_seen_at DESC";

            const whereClause = where.length ? 'WHERE ' + where.join(' AND ') : '';
            const filteredCountRow = db.prepare(`SELECT COUNT(*) AS cnt FROM jobs ${whereClause}`).get(...params);

            const sql = `SELECT platform, job_id, title, company, company_full_name, industry, scale, stage, city, district,
                salary, experience, degree, tags, recruiter_name, recruiter_title, recruiter_type, url, publish_time,
                keywords, first_seen_at, last_seen_at, seen_count, blocked, block_reason, risk_flags, status,
                description, description_fetched_at, match_score, match_tier, match_summary
                FROM jobs ${whereClause}
                ORDER BY ${orderClause}
                LIMIT ?`;
            params.push(limit);

            const jobs = db.prepare(sql).all(...params).map(r => ({
                platform: r.platform,
                jobId: r.job_id,
                title: r.title || '',
                company: r.company || '',
                companyFullName: r.company_full_name || '',
                industry: r.industry || '',
                scale: r.scale || '',
                stage: r.stage || '',
                city: r.city || '',
                district: r.district || '',
                salary: r.salary || '',
                experience: r.experience || '',
                degree: r.degree || '',
                tags: safeJson(r.tags, []),
                recruiterName: r.recruiter_name || '',
                recruiterTitle: r.recruiter_title || '',
                recruiterType: r.recruiter_type || 'company',
                url: r.url || '',
                publishTime: r.publish_time || '',
                keywords: safeJson(r.keywords, []),
                firstSeenAt: r.first_seen_at || '',
                lastSeenAt: r.last_seen_at || '',
                seenCount: r.seen_count || 1,
                blocked: Boolean(r.blocked),
                blockReason: r.block_reason || '',
                riskFlags: safeJson(r.risk_flags, []),
                status: r.status || 'new',
                description: r.description || '',
                descriptionFetchedAt: r.description_fetched_at || '',
                matchScore: typeof r.match_score === 'number' ? r.match_score : -1,
                matchTier: r.match_tier || '',
                matchSummary: safeJson(r.match_summary, null),
            }));

            const cities = db.prepare("SELECT DISTINCT city FROM jobs WHERE city IS NOT NULL AND city != '' ORDER BY city").all().map(r => r.city);

            let funnel = {
                total: countsRow?.total || 0,
                strong: countsRow?.strongCount || 0,
                shortlisted: countsRow?.shortlistedCount || 0,
                queued: 0,
                applied: countsRow?.appliedCount || 0,
                conversations: 0,
                interviewReady: 0,
                confirmedInterviews: 0,
                pendingInterviews: 0,
                upcomingInterviews24h: 0,
            };
            try {
                const qRow = db.prepare("SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending FROM apply_queue").get();
                const cRow = db.prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'interview_ready' THEN 1 ELSE 0 END) AS ready FROM hr_conversations").get();
                const ivRows = db.prepare('SELECT status, scheduled_start_at FROM interviews').all();
                const nowMs = Date.now();
                let confirmed = 0;
                let pendingIv = 0;
                let upcoming24h = 0;
                for (const r of ivRows) {
                    if (r.status === 'confirmed') {
                        confirmed += 1;
                        const ms = parseLocalDateTimeMs(r.scheduled_start_at);
                        if (Number.isFinite(ms) && ms >= nowMs - 30 * 60000 && ms <= nowMs + 24 * 3600000) {
                            upcoming24h += 1;
                        }
                    } else if (r.status === 'pending_confirm') {
                        pendingIv += 1;
                    }
                }
                funnel = {
                    ...funnel,
                    queued: Number(qRow?.pending || 0),
                    conversations: Number(cRow?.total || 0),
                    interviewReady: Number(cRow?.ready || 0),
                    confirmedInterviews: confirmed,
                    pendingInterviews: pendingIv,
                    upcomingInterviews24h: upcoming24h,
                };
            } catch { /* 兼容极简测试库 */ }

            const nextActions = [];
            if (todayStrongCount > 0) {
                nextActions.push({
                    id: 'today_strong',
                    tone: 'ok',
                    title: `今日新发现 ${todayStrongCount} 条高价值岗位`,
                    detail: '已按简历画像完成打分，建议优先速审并安排打招呼。',
                    count: todayStrongCount,
                    actionLabel: '看今日新增',
                    target: 'board',
                    preset: 'today',
                });
            }
            if (funnel.upcomingInterviews24h > 0) {
                nextActions.push({
                    id: 'upcoming_iv',
                    tone: 'warn',
                    title: `${funnel.upcomingInterviews24h} 场面试 24 小时内开场`,
                    detail: '打开面试日程核对会议链接与作战简报。',
                    count: funnel.upcomingInterviews24h,
                    actionLabel: '查看日程',
                    target: 'interviews',
                });
            }
            if (funnel.pendingInterviews > 0) {
                nextActions.push({
                    id: 'pending_iv',
                    tone: 'warn',
                    title: `${funnel.pendingInterviews} 场约面待你确认时间`,
                    detail: '选择合适时段并复制确认话术回复 HR。',
                    count: funnel.pendingInterviews,
                    actionLabel: '去确认约面',
                    target: 'interviews',
                });
            }
            if (funnel.interviewReady > 0) {
                nextActions.push({
                    id: 'conv_ready',
                    tone: 'ok',
                    title: `${funnel.interviewReady} 个会话已通过二筛待约面`,
                    detail: '可直接安排下一轮在线沟通或线下面聊。',
                    count: funnel.interviewReady,
                    actionLabel: '去安排约面',
                    target: 'chat',
                });
            }
            if (funnel.queued > 0) {
                nextActions.push({
                    id: 'apply_pending',
                    tone: 'info',
                    title: `投递队列有 ${funnel.queued} 条待处理`,
                    detail: '建议先跑 Dry-run 预检确认话术与简历版本。',
                    count: funnel.queued,
                    actionLabel: '管理队列',
                    target: 'apply',
                });
            }
            const missingStrong = countsRow?.missingJdStrongCount || 0;
            if (missingStrong > 0) {
                nextActions.push({
                    id: 'missing_jd',
                    tone: 'info',
                    title: `${missingStrong} 条高分岗位缺少完整 JD`,
                    detail: '补抓 JD 后五维匹配分与话术准备会更准。',
                    count: missingStrong,
                    actionLabel: '筛出并补抓',
                    target: 'board',
                    preset: 'missing_jd',
                });
            }
            if (funnel.strong > 0 && funnel.shortlisted === 0) {
                nextActions.push({
                    id: 'triage_strong',
                    tone: 'info',
                    title: `${funnel.strong} 条强烈推荐（≥80分）待初筛`,
                    detail: '用「专注速审」键盘流几分钟即可完成一轮精选。',
                    count: funnel.strong,
                    actionLabel: '去专注速审',
                    target: 'board',
                    preset: 'strong',
                });
            }

            return {
                demoMode,
                aiConfigured: aiClient.isConfigured(),
                stats: {
                    total: countsRow?.total || 0,
                    newCount: countsRow?.newCount || 0,
                    shortlistedCount: countsRow?.shortlistedCount || 0,
                    appliedCount: countsRow?.appliedCount || 0,
                    ignoredCount: countsRow?.ignoredCount || 0,
                    blockedCount: countsRow?.blockedCount || 0,
                    hiddenCount: countsRow?.hiddenCount || 0,
                    strongCount: countsRow?.strongCount || 0,
                    recommendedCount: countsRow?.recommendedCount || 0,
                    missingJdStrongCount: missingStrong,
                    todayNewCount,
                    todayStrongCount,
                    filteredTotal: filteredCountRow?.cnt || 0,
                },
                funnel,
                nextActions: nextActions.slice(0, 4),
                monitorStatus: readMonitorStatus(),
                cities,
                jobs,
                runner: runnerSnapshot(),
                resumes: readResumes(),
            };
        } finally {
            db.close();
        }
    }

    function updateJobStatus({ platform, jobId, status }) {
        if (!VALID_PLATFORMS.has(platform) || !jobId || !VALID_STATUSES.has(status)) {
            throw Object.assign(new Error('参数无效：请提供正确的平台、职位编号和状态'), { status: 400 });
        }
        const db = openDb();
        try {
            const info = db.prepare('UPDATE jobs SET status = ? WHERE platform = ? AND job_id = ?').run(status, platform, String(jobId));
            if (info.changes === 0) throw Object.assign(new Error('找不到这条职位记录'), { status: 404 });
            return { ok: true, platform, jobId: String(jobId), status };
        } finally {
            db.close();
        }
    }

    function batchUpdateJobStatus({ items, status }) {
        if (!Array.isArray(items) || items.length === 0 || items.length > 100 || !VALID_STATUSES.has(status)) {
            throw Object.assign(new Error('参数无效：请选择 1–100 条职位及有效状态'), { status: 400 });
        }
        const db = openDb();
        try {
            const stmt = db.prepare('UPDATE jobs SET status = ? WHERE platform = ? AND job_id = ?');
            let updated = 0;
            const tx = db.transaction(list => {
                for (const item of list) {
                    const p = String(item?.platform || '').trim();
                    const jid = String(item?.jobId || '').trim();
                    if (!VALID_PLATFORMS.has(p) || !jid) continue;
                    const info = stmt.run(status, p, jid);
                    updated += info.changes;
                }
            });
            tx(items);
            return { ok: true, updated, status };
        } finally {
            db.close();
        }
    }

    function readBlocklist() {
        const bl = blocklistMod.loadBlocklist(blocklistPath);
        return {
            source: bl.source,
            companies: bl.companies.map(({ name, reason }) => ({ name, reason })),
            reviewIndustries: bl.reviewIndustries || [],
        };
    }

    function saveBlocklist({ companies, reviewIndustries }) {
        if (!Array.isArray(companies)) throw Object.assign(new Error('companies 必须是数组'), { status: 400 });
        const cleanedCompanies = [];
        const seen = new Set();
        for (const item of companies) {
            const name = String(typeof item === 'string' ? item : item?.name || '').trim();
            const reason = String(typeof item === 'string' ? '屏蔽名单' : item?.reason || '屏蔽名单').trim() || '屏蔽名单';
            if (!name) continue;
            const key = blocklistMod.normalize(name);
            if (key.length < 2 || seen.has(key)) continue;
            seen.add(key);
            cleanedCompanies.push({ name, reason });
        }
        const cleanedIndustries = Array.isArray(reviewIndustries)
            ? Array.from(new Set(reviewIndustries.map(s => String(s || '').trim()).filter(Boolean)))
            : ['互联网', '消费科技', 'SaaS'];

        const payload = {
            _说明: '本地屏蔽公司名单（不入 Git）。修改后自动重新判定职位库。',
            companies: cleanedCompanies,
            reviewIndustries: cleanedIndustries,
        };
        fs.mkdirSync(path.dirname(blocklistPath), { recursive: true });
        const tmp = `${blocklistPath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, blocklistPath);

        const fresh = blocklistMod.loadBlocklist(blocklistPath);
        const db = openDb();
        try {
            const reeval = store.reevaluateBlocked(db, job => blocklistMod.evaluateCompany(job, fresh));
            return { ok: true, saved: cleanedCompanies.length, reeval, blocklist: readBlocklist() };
        } finally {
            db.close();
        }
    }

    function startRunner({ action, platform, keyword, city, pages, limit, status, jobId, background, onExit }) {
        if (!VALID_ACTIONS.has(action)) throw Object.assign(new Error('不支持的操作类型'), { status: 400 });
        const isAllCrawl = action === 'crawl' && (platform === 'all' || platform === 'boss,liepin' || platform === 'liepin,boss');
        if (!isAllCrawl && !VALID_PLATFORMS.has(platform)) throw Object.assign(new Error('请选择 BOSS直聘 或 猎聘'), { status: 400 });

        const args = [crawlerScript, action];
        if (action === 'crawl') {
            args.push(`--platforms=${isAllCrawl ? 'boss,liepin' : platform}`);
            if (keyword) args.push(`--keywords=${String(keyword).trim()}`);
            if (city) args.push(`--city=${String(city).trim()}`);
            args.push(`--pages=${Math.max(1, Math.min(Number(pages || 10), 20))}`);
            args.push(`--background=${background === false ? '0' : '1'}`);
        } else if (action === 'enrich') {
            args.push(`--platform=${platform}`);
            args.push(`--limit=${Math.max(1, Math.min(Number(limit || 20), 60))}`);
            if (status) args.push(`--status=${String(status).trim()}`);
            if (jobId) args.push(`--job-id=${String(jobId).trim()}`);
            args.push(`--background=${background === false ? '0' : '1'}`);
        } else if (action === 'watch') {
            args.push(`--platform=${platform}`);
            if (keyword) args.push(`--keyword=${String(keyword).trim()}`);
            if (city) args.push(`--city=${String(city).trim()}`);
        } else if (action === 'login') {
            args.push(`--platform=${platform}`);
        }

        const record = submitRunnerTask({
            action,
            platform,
            resources: resourcesForPlatform(isAllCrawl ? 'all' : platform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动：${action} (${platform})`,
            endLabel: '任务结束',
            failLabel: '启动失败',
            onExit,
        });

        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    function rescoreAllJobs({ platform } = {}) {
        const profile = matcherMod.loadCandidateProfile(profilePath);
        const db = openDb();
        try {
            const res = store.scoreAllJobs(db, job => matcherMod.scoreJob(job, profile), { platform });
            return { ok: true, ...res, profileSource: profile.source };
        } finally {
            db.close();
        }
    }

    function cleanKeywordList(value, fallback = []) {
        if (Array.isArray(value)) {
            return Array.from(new Set(value.map(s => String(s || '').trim()).filter(Boolean)));
        }
        if (typeof value === 'string') {
            return Array.from(new Set(value.split(/[,，、;；\n]+/).map(s => s.trim()).filter(Boolean)));
        }
        return Array.isArray(fallback) ? fallback : [];
    }

    function readProfile() {
        const profile = matcherMod.loadCandidateProfile(profilePath);
        return {
            source: profile.source,
            isCustom: fs.existsSync(profilePath),
            yearsExperience: profile.yearsExperience,
            englishLevel: profile.englishLevel,
            weights: { ...profile.weights },
            targetRoles: [...(profile.targetRoles || [])],
            coreFunctions: [...(profile.coreFunctions || [])],
            platforms: [...(profile.platforms || [])],
            primaryIndustries: [...(profile.primaryIndustries || [])],
            adjacentIndustries: [...(profile.adjacentIndustries || [])],
            aiEdgeSignals: [...(profile.aiEdgeSignals || [])],
            expectedMonthlySalaryK: {
                min: Number(profile.expectedMonthlySalaryK?.min ?? 25),
                ideal: Number(profile.expectedMonthlySalaryK?.ideal ?? 40),
            },
            resumeVariants: { ...(profile.resumeVariants || { default: '通用运营总监版', ai: 'AI 增效专项版' }) },
        };
    }

    function saveProfile(body = {}) {
        const prev = matcherMod.loadCandidateProfile(profilePath);
        const minSal = Math.max(0, Math.min(Number(body.expectedMonthlySalaryK?.min ?? prev.expectedMonthlySalaryK?.min ?? 25) || 0, 500));
        const rawIdeal = Number(body.expectedMonthlySalaryK?.ideal ?? prev.expectedMonthlySalaryK?.ideal ?? 40) || minSal;
        const idealSal = Math.max(minSal, Math.min(rawIdeal, 500));
        const years = Math.max(0, Math.min(Number(body.yearsExperience ?? prev.yearsExperience ?? 10) || 0, 50));
        const englishLevel = ['basic', 'working', 'fluent'].includes(body.englishLevel) ? body.englishLevel : (prev.englishLevel || 'basic');

        const weightKeys = ['functionalFit', 'industryFit', 'managementScopeFit', 'businessScaleFit', 'differentiatedEdge'];
        const rawWeights = {};
        let weightSum = 0;
        for (const k of weightKeys) {
            const v = Number(body.weights?.[k] ?? prev.weights?.[k] ?? 0.2);
            const safe = Number.isFinite(v) && v >= 0 ? v : 0;
            rawWeights[k] = safe;
            weightSum += safe;
        }
        const weights = {};
        if (weightSum > 0) {
            for (const k of weightKeys) {
                weights[k] = Number((rawWeights[k] / weightSum).toFixed(4));
            }
        } else {
            Object.assign(weights, matcherMod.DEFAULT_WEIGHTS);
        }

        const next = {
            _说明: '本地候选人匹配画像（不入 Git）。在求职工作台保存后立即按新权重重算全库。',
            yearsExperience: years,
            englishLevel,
            weights,
            targetRoles: cleanKeywordList(body.targetRoles, prev.targetRoles),
            coreFunctions: cleanKeywordList(body.coreFunctions, prev.coreFunctions),
            platforms: cleanKeywordList(body.platforms, prev.platforms),
            primaryIndustries: cleanKeywordList(body.primaryIndustries, prev.primaryIndustries),
            adjacentIndustries: cleanKeywordList(body.adjacentIndustries, prev.adjacentIndustries),
            managementSignals: prev.managementSignals || ['总监', '负责人', 'vp', '总经理', 'head', 'director', '团队', 'okr', '全盘'],
            scaleSignals: prev.scaleSignals || ['亿', '千万', '官旗', '旗舰店', '0-1', '冷启动', '损益', '毛利', '控价'],
            aiEdgeSignals: cleanKeywordList(body.aiEdgeSignals, prev.aiEdgeSignals),
            expectedMonthlySalaryK: { min: minSal, ideal: idealSal },
            resumeVariants: prev.resumeVariants || { default: '通用运营总监版', ai: 'AI 增效专项版' },
        };
        fs.mkdirSync(path.dirname(profilePath), { recursive: true });
        const tmp = `${profilePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, profilePath);

        const shouldRescore = body.rescore !== false;
        const rescore = shouldRescore ? rescoreAllJobs() : null;
        return { ok: true, profile: readProfile(), rescore };
    }

    function startResumeSync({ platform, variant = 'default', format = 'zh_pdf', rebuild = false, rebuildOnly = false, live = false } = {}) {
        requireBoolean(live, 'live');
        requireBoolean(rebuild, 'rebuild');
        requireBoolean(rebuildOnly, 'rebuildOnly');
        const safeVariant = variant === 'ai' ? 'ai' : 'default';
        const safeFormat = ['zh_pdf', 'boss_docx', 'bilingual_pdf'].includes(format) ? format : 'zh_pdf';
        if (rebuildOnly) {
            const args = [resumeSyncScript, `--variant=${safeVariant}`, `--format=${safeFormat}`, '--rebuild-only=1'];
            const record = submitRunnerTask({
                action: 'resume_rebuild',
                platform: 'local',
                resources: [],
                args,
                startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 本地重新渲染全部简历格式（中文单页 PDF + BOSS解析版 Word + 中英文 PDF）`,
                endLabel: '本地简历渲染结束',
                failLabel: '本地简历渲染失败',
            });
            return { ok: true, taskId: record.id, queued: false, runner: runnerSnapshot(record.id) };
        }
        if (!VALID_PLATFORMS.has(platform)) throw Object.assign(new Error('请选择 BOSS直聘 或 猎聘'), { status: 400 });
        const args = [resumeSyncScript, `--platform=${platform}`, `--variant=${safeVariant}`, `--format=${safeFormat}`];
        if (rebuild) args.push('--rebuild=1');
        if (live === true) args.push('--live=1');

        const actionLabel = live ? 'resume_sync_live' : 'resume_sync_dry_run';
        const record = submitRunnerTask({
            action: actionLabel,
            platform,
            resources: resourcesForPlatform(platform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动简历同步：${live ? '真实上传' : 'Dry-run 预检'} (${platform} / ${safeVariant})`,
            endLabel: '简历同步结束',
            failLabel: '简历同步启动失败',
        });

        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    const DEFAULT_SCHEDULE = {
        enabled: false,
        time: '09:00',
        keyword: '业务运营总监,增长负责人',
        city: '上海,深圳,杭州',
        pages: 10,
        autoEnqueue: false,
        minScore: 80,
        dailyLimit: 20,
        lastRunDate: '',
        messengerSyncEnabled: false,
        messengerSyncIntervalMin: 30,
        messengerSyncLive: false,
        lastMessengerSyncAt: '',
    };

    const scheduleFlags = ['enabled', 'autoEnqueue', 'messengerSyncEnabled', 'messengerSyncLive'];

    function readSchedule() {
        try {
            if (!fs.existsSync(schedulePath)) return { ...DEFAULT_SCHEDULE };
            const raw = JSON.parse(fs.readFileSync(schedulePath, 'utf8'));
            const cfg = { ...DEFAULT_SCHEDULE, ...(raw || {}) };
            // 旧配置可能包含字符串 "false" 或 "0"，仅布尔 true 授权启动。
            for (const key of scheduleFlags) cfg[key] = cfg[key] === true;
            return cfg;
        } catch {
            return { ...DEFAULT_SCHEDULE };
        }
    }

    function saveSchedule(patch = {}) {
        const prev = readSchedule();
        for (const key of scheduleFlags) {
            if (patch[key] !== undefined) requireBoolean(patch[key], key);
        }
        const timeStr = /^\d{2}:\d{2}$/.test(String(patch.time || '')) ? String(patch.time) : prev.time;
        const next = {
            enabled: patch.enabled ?? prev.enabled,
            time: timeStr,
            keyword: patch.keyword !== undefined ? String(patch.keyword).trim() : prev.keyword,
            city: patch.city !== undefined ? String(patch.city).trim() : prev.city,
            pages: Math.max(1, Math.min(Number(patch.pages ?? prev.pages) || 10, 20)),
            autoEnqueue: patch.autoEnqueue ?? prev.autoEnqueue,
            minScore: Math.max(0, Math.min(Number(patch.minScore ?? prev.minScore) || 80, 100)),
            dailyLimit: Math.max(1, Math.min(Number(patch.dailyLimit ?? prev.dailyLimit) || 20, 100)),
            lastRunDate: patch.lastRunDate !== undefined ? String(patch.lastRunDate) : prev.lastRunDate,
            messengerSyncEnabled: patch.messengerSyncEnabled ?? prev.messengerSyncEnabled,
            messengerSyncIntervalMin: Math.max(10, Math.min(Number(patch.messengerSyncIntervalMin ?? prev.messengerSyncIntervalMin) || 30, 360)),
            messengerSyncLive: patch.messengerSyncLive ?? prev.messengerSyncLive,
            lastMessengerSyncAt: patch.lastMessengerSyncAt !== undefined ? String(patch.lastMessengerSyncAt) : prev.lastMessengerSyncAt,
        };
        fs.mkdirSync(path.dirname(schedulePath), { recursive: true });
        const tmp = `${schedulePath}.${process.pid}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
        fs.renameSync(tmp, schedulePath);
        return { ok: true, schedule: next };
    }

    function getApplyQueue(searchParams) {
        const db = openDb();
        try {
            const status = (searchParams?.get?.('status') || 'all').trim();
            const platform = (searchParams?.get?.('platform') || '').trim();
            const items = store.listApplyQueue(db, { platform: platform || undefined, status, limit: 200 });
            const allItems = status === 'all' && !platform ? items : store.listApplyQueue(db, { status: 'all', limit: 300 });
            const stats = { pending: 0, applying: 0, applied: 0, failed: 0, skipped: 0 };
            for (const it of allItems) {
                if (stats[it.status] !== undefined) stats[it.status] += 1;
            }
            const schedule = readSchedule();
            return {
                items,
                stats,
                todayApplied: store.countTodayApplied(db),
                dailyLimit: schedule.dailyLimit || 20,
            };
        } finally {
            db.close();
        }
    }

    function enqueueApply({ platform, jobId, items, minScore, limit = 30, resumeVariant, greetingText } = {}) {
        const db = openDb();
        try {
            let rows = [];
            if (Array.isArray(items) && items.length > 0) {
                const capItems = items.slice(0, 100);
                const stmt = db.prepare('SELECT * FROM jobs WHERE platform = ? AND job_id = ?');
                const seen = new Set();
                for (const it of capItems) {
                    const p = String(it?.platform || '').trim();
                    const jid = String(it?.jobId || '').trim();
                    if (!VALID_PLATFORMS.has(p) || !jid) continue;
                    const key = `${p}:${jid}`;
                    if (seen.has(key)) continue;
                    seen.add(key);
                    const row = stmt.get(p, jid);
                    if (!row || row.blocked) continue;
                    rows.push(row);
                }
            } else if (platform && jobId) {
                const row = db.prepare('SELECT * FROM jobs WHERE platform = ? AND job_id = ?').get(platform, String(jobId));
                if (!row) throw Object.assign(new Error('找不到对应职位'), { status: 404 });
                if (row.blocked) throw Object.assign(new Error('该职位命中屏蔽名单，禁止加入投递队列'), { status: 400 });
                rows = [row];
            } else {
                const threshold = Math.max(0, Math.min(Number(minScore ?? readSchedule().minScore) || 80, 100));
                const cap = Math.max(1, Math.min(Number(limit) || 30, 100));
                rows = db.prepare(`SELECT * FROM jobs
                    WHERE blocked = 0 AND status IN ('new', 'shortlisted') AND match_score >= ?
                    ORDER BY match_score DESC, last_seen_at DESC
                    LIMIT ?`).all(threshold, cap);
            }

            const toInsert = rows.map(r => {
                const summary = safeJson(r.match_summary, null);
                const preview = buildRuleMatchPreview({
                    title: r.title || '',
                    company: r.company || '',
                    industry: r.industry || '',
                    tags: safeJson(r.tags, []),
                });
                const isAi = resumeVariant
                    ? resumeVariant === 'ai'
                    : /AI/i.test(summary?.recommendedResume || preview.recommendedResume || '');
                return {
                    platform: r.platform,
                    jobId: r.job_id,
                    resumeVariant: isAi ? 'ai' : 'default',
                    greetingText: greetingText ? String(greetingText).trim() : preview.greeting,
                    dryRun: 1,
                };
            });

            const res = store.enqueueApplyJobs(db, toInsert);
            return { ok: true, ...res, matched: rows.length };
        } finally {
            db.close();
        }
    }

    function patchApplyQueueItem(id, body = {}) {
        if (body.remove !== undefined) requireBoolean(body.remove, 'remove');
        const db = openDb();
        try {
            const updated = store.updateApplyQueueItem(db, id, body);
            if (!updated) throw Object.assign(new Error('队列记录不存在'), { status: 404 });
            return { ok: true, item: updated };
        } finally {
            db.close();
        }
    }

    function startApplyQueueRunner({ live = false, platform, limit = 20, dailyLimit } = {}) {
        requireBoolean(live, 'live');
        const cfg = readSchedule();
        const effectiveDaily = Math.max(1, Math.min(Number(dailyLimit || cfg.dailyLimit || 20), 100));
        const args = [
            applierScript,
            `--live=${live ? '1' : '0'}`,
            `--limit=${Math.max(1, Math.min(Number(limit) || 20, 60))}`,
            `--daily-limit=${effectiveDaily}`,
        ];
        if (platform && VALID_PLATFORMS.has(platform)) args.push(`--platform=${platform}`);
        if (dbPath && dbPath !== store.DEFAULT_DB_PATH) args.push(`--db=${dbPath}`);

        const targetPlatform = platform || 'all';
        const record = submitRunnerTask({
            action: live ? 'apply_live' : 'apply_dry_run',
            platform: targetPlatform,
            resources: resourcesForPlatform(targetPlatform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动自动投递：${live ? 'LIVE 真实投递' : 'Dry-run 预检'}（每日配额 ${effectiveDaily}）`,
            endLabel: '自动投递结束',
            failLabel: '自动投递启动失败',
        });

        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    function readMonitorStatus() {
        try {
            if (!fs.existsSync(monitorStatusPath)) return null;
            return JSON.parse(fs.readFileSync(monitorStatusPath, 'utf8'));
        } catch {
            return null;
        }
    }

    function writeMonitorStatus(patch = {}) {
        const prev = readMonitorStatus() || {};
        const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
        try {
            fs.mkdirSync(path.dirname(monitorStatusPath), { recursive: true });
            const tmp = `${monitorStatusPath}.${process.pid}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
            fs.renameSync(tmp, monitorStatusPath);
        } catch {}
        return next;
    }

    function readDossier({ syncFromResume = false } = {}) {
        return dossierMod.loadDossier({
            dossierPath,
            profilePath,
            blocklistPath,
            syncFromResume,
            createIfMissing: true,
            ensureProfile: !options.dbPath,
        });
    }

    function saveDossier(body = {}) {
        const saved = dossierMod.saveDossier(body, { dossierPath, profilePath, blocklistPath });
        // 同步关键沟通策略到 screening_rules.json，确保引擎与档案唯一口径一致
        try {
            messengerMod.saveScreeningRules({
                refuseWechat: saved.communicationPolicy.refuseWechat,
                wechatRefusalTemplate: saved.communicationPolicy.wechatRefusalTemplate,
                resumeRevisionPolicy: saved.communicationPolicy.resumeRevisionPolicy,
                maxAutoFollowupRounds: saved.communicationPolicy.maxAutoFollowupRounds,
                minMonthlySalaryK: saved.preferences.salaryExpectation.minK,
            }, rulesPath);
        } catch {}
        // 同步期望薪资底线/理想值到 candidate_profile.json（若已存在或真实环境）
        try {
            if (fs.existsSync(profilePath) || !options.dbPath) {
                saveProfile({
                    expectedMonthlySalaryK: {
                        min: saved.preferences.salaryExpectation.minK,
                        ideal: saved.preferences.salaryExpectation.idealK,
                    },
                    targetRoles: saved.preferences.preferredRoles,
                    rescore: body.rescore === true,
                });
            }
        } catch {}
        return { ok: true, dossier: saved };
    }

    function startSendResumeInChat(convId, { variant = 'default', live = false } = {}) {
        requireBoolean(live, 'live');
        const safeVariant = variant === 'ai' ? 'ai' : 'default';
        const db = openDb();
        let conv;
        try {
            conv = store.getConversation(db, convId);
            if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
        } finally {
            db.close();
        }
        const args = [messengerScript, '--action=send_resume', `--conv-id=${conv.id}`, `--variant=${safeVariant}`, `--live=${live ? '1' : '0'}`];
        if (dbPath && dbPath !== store.DEFAULT_DB_PATH) args.push(`--db=${dbPath}`);
        if (rulesPath && rulesPath !== messengerMod.DEFAULT_RULES_PATH) args.push(`--rules=${rulesPath}`);
        const record = submitRunnerTask({
            action: live ? 'send_resume_live' : 'send_resume_dry_run',
            platform: conv.platform,
            resources: resourcesForPlatform(conv.platform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动投递附件简历：${live ? 'LIVE 真实投递' : 'Dry-run 预检'}（${conv.company || conv.hrName} / ${safeVariant === 'ai' ? 'AI增效版' : '通用版'}）`,
            endLabel: '投递附件简历结束',
            failLabel: '投递附件简历失败',
        });
        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    function startDeliverReplyInChat(convId, { content, live = false } = {}) {
        requireBoolean(live, 'live');
        const text = typeof content === 'string' ? content.trim() : '';
        if (!text) throw Object.assign(new Error('回传回复内容不能为空'), { status: 400 });
        const db = openDb();
        let conv;
        try {
            conv = store.getConversation(db, convId);
            if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
        } finally {
            db.close();
        }
        const tmpDir = path.join(os.tmpdir(), 'job_board_replies');
        fs.mkdirSync(tmpDir, { recursive: true });
        const contentFile = path.join(tmpDir, `reply_${conv.id}_${Date.now()}.txt`);
        fs.writeFileSync(contentFile, text, 'utf8');
        const args = [messengerScript, '--action=deliver_reply', `--conv-id=${conv.id}`, `--content-file=${contentFile}`, `--live=${live ? '1' : '0'}`];
        if (dbPath && dbPath !== store.DEFAULT_DB_PATH) args.push(`--db=${dbPath}`);
        if (rulesPath && rulesPath !== messengerMod.DEFAULT_RULES_PATH) args.push(`--rules=${rulesPath}`);
        const record = submitRunnerTask({
            action: live ? 'deliver_reply_live' : 'deliver_reply_dry_run',
            platform: conv.platform,
            resources: resourcesForPlatform(conv.platform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动回复回传：${live ? 'LIVE 真实回传' : 'Dry-run 预检'}（${conv.company || conv.hrName}）`,
            endLabel: '回复回传结束',
            failLabel: '回复回传失败',
            onExit: () => {
                try { fs.unlinkSync(contentFile); } catch {}
            },
        });
        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    // 轻量级本地每日定时调度（每分钟检查一次上海时间，unref 不阻塞进程退出）
    if (options.enableScheduler === true && !options.dbPath) {
        const tick = () => {
            try {
                const cfg = readSchedule();
                if (runningTasks().length > 0) return;
                const now = new Date();
                const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now);
                const hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false }).format(now);
                if (cfg.enabled === true && cfg.lastRunDate !== today && hhmm === cfg.time) {
                    saveSchedule({ lastRunDate: today });
                    startRunner({
                        action: 'crawl',
                        platform: 'all',
                        keyword: cfg.keyword,
                        city: cfg.city,
                        pages: cfg.pages,
                        background: true,
                        onExit: (code, rec) => {
                            let enqueuedCount = 0;
                            let strongCount = 0;
                            if (code === 0) {
                                try {
                                    const scored = rescoreAllJobs();
                                    strongCount = scored.strong || 0;
                                    pushRunnerLine(rec, `[每日监控] 已重算 ${scored.total} 条岗位（强烈推荐 ${strongCount} 条）`);
                                } catch (e) {
                                    pushRunnerLine(rec, `[每日监控] 重算失败：${e.message}`);
                                }
                                if (cfg.autoEnqueue === true) {
                                    try {
                                        const r = enqueueApply({ minScore: cfg.minScore });
                                        enqueuedCount = r.added + r.reactivated;
                                        pushRunnerLine(rec, `[每日监控] 已自动将 ${enqueuedCount} 条高价值岗位（≥${cfg.minScore}分）加入投递队列`);
                                    } catch (e) {
                                        pushRunnerLine(rec, `[每日监控] 自动入队失败：${e.message}`);
                                    }
                                }
                            }
                            writeMonitorStatus({
                                lastCrawlAt: new Date().toISOString(),
                                lastCrawlExitCode: code,
                                lastStrongCount: strongCount,
                                lastAutoEnqueued: enqueuedCount,
                            });
                        },
                    });
                    return;
                }
                if (cfg.messengerSyncEnabled === true) {
                    const lastMs = cfg.lastMessengerSyncAt ? Date.parse(cfg.lastMessengerSyncAt) : 0;
                    const intervalMs = Math.max(10, Number(cfg.messengerSyncIntervalMin) || 30) * 60 * 1000;
                    if (!Number.isFinite(lastMs) || now.getTime() - lastMs >= intervalMs) {
                        saveSchedule({ lastMessengerSyncAt: now.toISOString() });
                        writeMonitorStatus({ lastMessengerSyncAt: now.toISOString(), lastMessengerLive: cfg.messengerSyncLive === true });
                        startMessengerSyncRunner({
                            platform: 'all',
                            live: cfg.messengerSyncLive === true,
                        });
                    }
                }
            } catch (err) {
                console.warn('[job_board] 调度检查异常：', err?.message || err);
            }
        };
        const timer = setInterval(tick, 60 * 1000);
        if (typeof timer.unref === 'function') timer.unref();
    }

    function getConversations(searchParams) {
        const db = openDb();
        try {
            const status = (searchParams?.get?.('status') || 'all').trim();
            const platform = (searchParams?.get?.('platform') || '').trim();
            const items = store.listConversations(db, { platform: platform || undefined, status, limit: 150 });
            const all = status === 'all' && !platform ? items : store.listConversations(db, { status: 'all', limit: 300 });
            const stats = {
                total: all.length,
                activeAi: all.filter(c => c.status === 'active_ai').length,
                humanTakeover: all.filter(c => c.status === 'human_takeover').length,
                interviewReady: all.filter(c => c.status === 'interview_ready').length,
                screenedOut: all.filter(c => c.status === 'screened_out').length,
                unreadTotal: all.reduce((sum, c) => sum + (c.unreadCount || 0), 0),
            };
            return { items, stats };
        } finally {
            db.close();
        }
    }

    function startDailyPipeline({ keyword, city, pages, autoEnqueue = false, minScore } = {}) {
        requireBoolean(autoEnqueue, 'autoEnqueue');
        const cfg = readSchedule();
        const effectiveMinScore = Math.max(0, Math.min(Number(minScore ?? cfg.minScore) || 80, 100));
        return startRunner({
            action: 'crawl',
            platform: 'all',
            keyword: keyword !== undefined && String(keyword).trim() ? String(keyword).trim() : cfg.keyword,
            city: city !== undefined && String(city).trim() ? String(city).trim() : cfg.city,
            pages: pages || cfg.pages,
            background: true,
            onExit: (code, rec) => {
                let enqueuedCount = 0;
                let strongCount = 0;
                let todayNewCount = 0;
                if (code === 0) {
                    try {
                        const scored = rescoreAllJobs();
                        strongCount = scored.strong || 0;
                        pushRunnerLine(rec, `[今日监控闭环] 已重算 ${scored.total} 条岗位（强烈推荐 ${strongCount} 条）`);
                    } catch (e) {
                        pushRunnerLine(rec, `[今日监控闭环] 重算失败：${e.message}`);
                    }
                    try {
                        const todayDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
                        const todayStartIso = new Date(`${todayDate}T00:00:00+08:00`).toISOString();
                        const db = openDb();
                        try {
                            const row = db.prepare('SELECT COUNT(*) AS cnt FROM jobs WHERE blocked = 0 AND first_seen_at >= ?').get(todayStartIso);
                            todayNewCount = Number(row?.cnt || 0);
                        } finally {
                            db.close();
                        }
                    } catch {}
                    if (autoEnqueue === true) {
                        try {
                            const r = enqueueApply({ minScore: effectiveMinScore });
                            enqueuedCount = r.added + r.reactivated;
                            pushRunnerLine(rec, `[今日监控闭环] 已自动将 ${enqueuedCount} 条高价值岗位（≥${effectiveMinScore}分）加入投递队列`);
                        } catch (e) {
                            pushRunnerLine(rec, `[今日监控闭环] 自动入队失败：${e.message}`);
                        }
                    }
                }
                writeMonitorStatus({
                    lastCrawlAt: new Date().toISOString(),
                    lastCrawlExitCode: code,
                    lastStrongCount: strongCount,
                    lastTodayNewCount: todayNewCount,
                    lastAutoEnqueued: enqueuedCount,
                });
            },
        });
    }

    function getConversationMessages(id) {
        const db = openDb();
        try {
            const conversation = store.getConversation(db, id);
            if (!conversation) throw Object.assign(new Error('会话不存在'), { status: 404 });
            const messages = store.listMessages(db, conversation.id);
            let linkedInterview = null;
            try {
                const allIvs = store.listInterviews(db, { status: 'all', limit: 200 });
                linkedInterview = allIvs.find(iv => iv.conversationId === conversation.id && iv.status !== 'cancelled')
                    || (conversation.jobId
                        ? allIvs.find(iv => iv.platform === conversation.platform && iv.jobId === conversation.jobId && iv.status !== 'cancelled')
                        : null)
                    || null;
            } catch {}
            return { conversation, messages, linkedInterview };
        } finally {
            db.close();
        }
    }

    async function createOrGetConversation(body = {}) {
        const platform = VALID_PLATFORMS.has(body.platform) ? body.platform : 'boss';
        const jobId = String(body.jobId || '').trim();
        const initialHrMessage = typeof body.initialHrMessage === 'string' ? body.initialHrMessage.trim() : '';
        const db = openDb();
        try {
            let jobRow = null;
            if (jobId) {
                jobRow = db.prepare('SELECT * FROM jobs WHERE platform = ? AND job_id = ?').get(platform, jobId) || null;
            }
            const hrName = String(body.hrName || jobRow?.recruiter_name || 'HR').trim();
            const hrTitle = String(body.hrTitle || jobRow?.recruiter_title || '').trim();
            const company = String(body.company || jobRow?.company || '').trim();
            const jobTitle = String(body.jobTitle || jobRow?.title || '在线沟通岗位').trim();
            const conv = store.upsertConversation(db, {
                platform,
                jobId,
                hrName,
                hrTitle,
                company,
                jobTitle,
                status: 'active_ai',
                aiMode: true,
            });
            let analysis = null;
            if (initialHrMessage) {
                store.appendMessage(db, {
                    conversationId: conv.id,
                    sender: 'hr',
                    content: initialHrMessage,
                    isDraft: false,
                    dedupe: true,
                });
                const rules = messengerMod.loadScreeningRules(rulesPath);
                analysis = await messengerMod.analyzeAndProcessConversation({
                    db,
                    conversationId: conv.id,
                    rules,
                    useAi: Boolean(rules.useAiGateway),
                    live: false,
                });
            }
            const freshConv = store.getConversation(db, conv.id);
            const messages = store.listMessages(db, conv.id);
            return { ok: true, conversation: freshConv, messages, analysis };
        } finally {
            db.close();
        }
    }

    async function ingestHrReply(id, body = {}) {
        const text = typeof body.content === 'string' ? body.content.trim() : '';
        if (!text) throw Object.assign(new Error('请先粘贴 HR 回复内容'), { status: 400 });
        const db = openDb();
        try {
            const conv = store.getConversation(db, id);
            if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
            const message = store.appendMessage(db, {
                conversationId: conv.id,
                sender: 'hr',
                content: text,
                isDraft: false,
                dedupe: false,
            });
            const runAnalysis = body.runAnalysis !== false;
            let analysis = null;
            if (runAnalysis) {
                const rules = messengerMod.loadScreeningRules(rulesPath);
                // 即时二筛只生成本地草稿与结构化提取结果，绝不向平台发消息。
                analysis = await messengerMod.analyzeAndProcessConversation({
                    db,
                    conversationId: conv.id,
                    rules,
                    useAi: Boolean(rules.useAiGateway),
                    live: false,
                });
            }
            const freshConv = store.getConversation(db, conv.id);
            const messages = store.listMessages(db, conv.id);
            return {
                ok: true,
                message,
                conversation: freshConv,
                messages,
                decision: analysis?.decision || 'recorded',
                redLineHit: analysis?.redLineHit || '',
                missingDimensions: analysis?.missingDimensions || [],
                reply: analysis?.reply || null,
                interview: analysis?.interview || null,
            };
        } finally {
            db.close();
        }
    }

    function setConversationMode(id, { aiMode, status, redLineHit, tags, pendingAction, resumeSentAt } = {}) {
        const db = openDb();
        try {
            const conv = store.getConversation(db, id);
            if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
            const patch = {};
            if (aiMode !== undefined) {
                patch.aiMode = requireBoolean(aiMode, 'aiMode');
                if (!status) patch.status = aiMode ? 'active_ai' : 'human_takeover';
            }
            if (status !== undefined) patch.status = String(status);
            if (redLineHit !== undefined) patch.redLineHit = String(redLineHit);
            if (Array.isArray(tags)) {
                patch.tags = Array.from(new Set(tags.map(t => String(t || '').trim()).filter(Boolean)));
            }
            if (pendingAction !== undefined) patch.pendingAction = String(pendingAction);
            if (resumeSentAt !== undefined) patch.resumeSentAt = String(resumeSentAt);
            const updated = store.updateConversation(db, id, patch);
            return { ok: true, conversation: updated };
        } finally {
            db.close();
        }
    }

    function resolveResumeRevision(id, { decision, note } = {}) {
        if (decision !== 'approve' && decision !== 'reject') {
            throw Object.assign(new Error('参数 decision 必须为 approve 或 reject'), { status: 400 });
        }
        const db = openDb();
        try {
            return db.transaction(() => {
                const conv = store.getConversation(db, id);
                if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
                const baseTags = (conv.tags || []).filter(t => t !== '要求改简历-合理待审');
                if (decision === 'approve') {
                    baseTags.push('要求改简历-合理已同意');
                    const updated = store.updateConversation(db, conv.id, {
                        status: 'human_takeover',
                        aiMode: false,
                        pendingAction: '',
                        tags: Array.from(new Set(baseTags)),
                    });
                    const message = store.appendMessage(db, {
                        conversationId: conv.id,
                        sender: 'me',
                        content: '好的，您的修改建议很合理，我补充量化项目细节后通过本平台发给您参考。',
                        isDraft: true,
                        dedupe: false,
                    });
                    return { ok: true, decision: 'approve', conversation: updated, message };
                }
                baseTags.push('要求改简历-无理已拒');
                const updated = store.updateConversation(db, conv.id, {
                    status: 'screened_out',
                    aiMode: false,
                    pendingAction: '',
                    redLineHit: String(note || '').trim() || '人工判定改简历要求不合理',
                    tags: Array.from(new Set(baseTags)),
                });
                const message = store.appendMessage(db, {
                    conversationId: conv.id,
                    sender: 'me',
                    content: '不好意思，经过评估这个简历修改要求不太合理，这次就不继续推进了，祝您招聘顺利！',
                    isDraft: true,
                    dedupe: false,
                });
                return { ok: true, decision: 'reject', conversation: updated, message };
            })();
        } finally {
            db.close();
        }
    }

    function saveConversationDraft(id, { content } = {}) {
        const text = typeof content === 'string' ? content.trim() : '';
        if (!text) throw Object.assign(new Error('草稿内容不能为空'), { status: 400 });
        const db = openDb();
        try {
            // 本地草稿不进入投递队列。同步器只根据新的 HR 消息二筛，不消费人工草稿。
            return db.transaction(() => {
                const conv = store.getConversation(db, id);
                if (!conv) throw Object.assign(new Error('会话不存在'), { status: 404 });
                const message = store.appendMessage(db, {
                    conversationId: conv.id,
                    sender: 'me',
                    content: text,
                    isDraft: true,
                    dedupe: false,
                });
                store.updateConversation(db, conv.id, { aiMode: false, status: 'human_takeover', unreadCount: 0 });
                return { ok: true, sent: false, message };
            })();
        } finally {
            db.close();
        }
    }

    function startMessengerSyncRunner({ platform = 'all', live = false } = {}) {
        requireBoolean(live, 'live');
        if (platform !== 'all' && !VALID_PLATFORMS.has(platform)) throw Object.assign(new Error('平台无效'), { status: 400 });
        const platformsArg = platform === 'all' ? 'liepin,boss' : platform;
        const args = [messengerScript, `--platforms=${platformsArg}`, `--live=${live ? '1' : '0'}`];
        if (dbPath && dbPath !== store.DEFAULT_DB_PATH) args.push(`--db=${dbPath}`);
        if (rulesPath && rulesPath !== messengerMod.DEFAULT_RULES_PATH) args.push(`--rules=${rulesPath}`);

        const targetPlatform = platform || 'all';
        const record = submitRunnerTask({
            action: live ? 'messenger_live' : 'messenger_dry_run',
            platform: targetPlatform,
            resources: resourcesForPlatform(targetPlatform),
            args,
            startMessage: `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 启动 HR 消息同步：${live ? 'LIVE 模式（不发送本地草稿）' : 'Dry-run 预检'} (${platformsArg})`,
            endLabel: 'HR 消息同步结束',
            failLabel: 'HR 消息同步失败',
        });
        return { ok: true, taskId: record.id, queued: record.status === 'queued', runner: runnerSnapshot(record.id) };
    }

    function getScreeningRules() {
        return messengerMod.loadScreeningRules(rulesPath);
    }

    function updateScreeningRules(body = {}) {
        const rules = messengerMod.saveScreeningRules(body, rulesPath);
        return { ok: true, rules };
    }

    function parseLocalDateTimeMs(value) {
        const s = String(value || '').trim();
        const m = s.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
        if (!m) return NaN;
        // 统一按 +08:00（Asia/Shanghai）解析无时区 local datetime 字符串
        return Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+08:00`);
    }

    function attachInterviewConflicts(items) {
        const active = items.filter(i => (i.status === 'pending_confirm' || i.status === 'confirmed') && Number.isFinite(parseLocalDateTimeMs(i.scheduledStartAt)));
        const conflictMap = new Map();
        for (const it of items) conflictMap.set(it.id, []);
        for (let i = 0; i < active.length; i += 1) {
            const a = active[i];
            const aStart = parseLocalDateTimeMs(a.scheduledStartAt);
            const aEnd = aStart + Math.max(15, Number(a.durationMin || 45)) * 60000;
            for (let j = i + 1; j < active.length; j += 1) {
                const b = active[j];
                const bStart = parseLocalDateTimeMs(b.scheduledStartAt);
                const bEnd = bStart + Math.max(15, Number(b.durationMin || 45)) * 60000;
                // 重叠或间隔不足 30 分钟视为冲突（同时涵盖 60 分钟内临近开场场景）
                const gapMs = Math.max(aStart, bStart) - Math.min(aEnd, bEnd);
                if (gapMs < 30 * 60000) {
                    conflictMap.get(a.id).push(b.id);
                    conflictMap.get(b.id).push(a.id);
                }
            }
        }
        return items.map(it => ({ ...it, conflictIds: conflictMap.get(it.id) || [] }));
    }

    function getInterviews(searchParams) {
        const db = openDb();
        try {
            const status = (searchParams?.get?.('status') || 'all').trim();
            const allRaw = store.listInterviews(db, { status: 'all', limit: 300 });
            const allWithConflicts = attachInterviewConflicts(allRaw);
            const items = status === 'all' ? allWithConflicts : allWithConflicts.filter(i => i.status === status);
            const stats = {
                total: allWithConflicts.length,
                pendingConfirm: allWithConflicts.filter(i => i.status === 'pending_confirm').length,
                confirmed: allWithConflicts.filter(i => i.status === 'confirmed').length,
                completed: allWithConflicts.filter(i => i.status === 'completed').length,
                conflictCount: allWithConflicts.filter(i => i.conflictIds.length > 0).length,
            };
            return { items, stats };
        } finally {
            db.close();
        }
    }

    function createInterview(body = {}) {
        const company = String(body.company || '').trim();
        const jobTitle = String(body.jobTitle || '').trim();
        if (!company && !jobTitle) {
            throw Object.assign(new Error('请至少填写公司名称或岗位名称'), { status: 400 });
        }
        const format = body.format === 'onsite' ? 'onsite' : 'online';
        const round = String(body.round || (format === 'onsite' ? '终面/面聊' : '一面在线初聊')).trim();
        const scheduledStartAt = String(body.scheduledStartAt || '').trim();
        const status = body.status && ['pending_confirm', 'confirmed', 'completed', 'cancelled'].includes(body.status)
            ? body.status
            : (scheduledStartAt || String(body.confirmedTime || '').trim() ? 'confirmed' : 'pending_confirm');
        const db = openDb();
        try {
            const created = store.upsertInterview(db, {
                conversationId: body.conversationId ? Number(body.conversationId) : null,
                platform: VALID_PLATFORMS.has(body.platform) ? body.platform : 'boss',
                jobId: String(body.jobId || '').trim(),
                company: company || '待补充公司',
                jobTitle: jobTitle || '待补充岗位',
                format,
                round,
                interviewer: String(body.interviewer || '').trim(),
                meetingPlatform: String(body.meetingPlatform || (format === 'onsite' ? '线下面聊' : '腾讯会议')).trim(),
                proposedTimes: Array.isArray(body.proposedTimes) ? body.proposedTimes : [],
                confirmedTime: String(body.confirmedTime || '').trim(),
                scheduledStartAt,
                durationMin: Math.max(15, Math.min(Number(body.durationMin) || 45, 240)),
                locationOrLink: String(body.locationOrLink || '').trim(),
                status,
                notes: String(body.notes || '').trim(),
                forceNew: true,
            });
            if (body.conversationId) {
                const conv = store.getConversation(db, Number(body.conversationId));
                if (conv && conv.status !== 'screened_out') {
                    store.updateConversation(db, conv.id, { status: 'interview_ready' });
                }
            }
            return { ok: true, interview: created };
        } finally {
            db.close();
        }
    }

    function escapeIcsText(text) {
        return String(text || '')
            .replace(/\\/g, '\\\\')
            .replace(/;/g, '\\;')
            .replace(/,/g, '\\,')
            .replace(/\r?\n/g, '\\n');
    }

    function formatIcsUtc(ms) {
        const d = new Date(ms);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
    }

    function buildInterviewIcs(id) {
        const db = openDb();
        try {
            const iv = store.listInterviews(db, { status: 'all', limit: 300 }).find(x => x.id === Number(id));
            if (!iv) throw Object.assign(new Error('面试记录不存在'), { status: 404 });
            const startMs = parseLocalDateTimeMs(iv.scheduledStartAt);
            if (!Number.isFinite(startMs)) {
                throw Object.assign(new Error('请先设置标准开始时间（YYYY-MM-DDTHH:mm）后再导出日历'), { status: 400 });
            }
            const duration = Math.max(15, Math.min(Number(iv.durationMin || 45), 240));
            const endMs = startMs + duration * 60000;
            const modeLabel = iv.format === 'onsite' ? '线下面聊' : '线上沟通';
            const summary = `[面试] ${iv.company} · ${iv.jobTitle}（${iv.round || modeLabel}）`;
            const descParts = [
                `形式：${modeLabel}${iv.meetingPlatform ? ` / ${iv.meetingPlatform}` : ''}`,
                iv.interviewer ? `面试官：${iv.interviewer}` : '',
                iv.locationOrLink ? `会议/地址：${iv.locationOrLink}` : '',
                iv.notes ? `备注：${iv.notes}` : '',
            ].filter(Boolean);
            const lines = [
                'BEGIN:VCALENDAR',
                'VERSION:2.0',
                'PRODID:-//FamilyHub JobBoard//CN',
                'CALSCALE:GREGORIAN',
                'BEGIN:VEVENT',
                `UID:job-interview-${iv.id}@familyhub.local`,
                `DTSTAMP:${formatIcsUtc(Date.now())}`,
                `DTSTART:${formatIcsUtc(startMs)}`,
                `DTEND:${formatIcsUtc(endMs)}`,
                `SUMMARY:${escapeIcsText(summary)}`,
                `LOCATION:${escapeIcsText(iv.locationOrLink || iv.meetingPlatform || modeLabel)}`,
                `DESCRIPTION:${escapeIcsText(descParts.join('\n'))}`,
                'BEGIN:VALARM',
                'TRIGGER:-PT30M',
                'ACTION:DISPLAY',
                `DESCRIPTION:${escapeIcsText('30 分钟后开始：' + summary)}`,
                'END:VALARM',
                'END:VEVENT',
                'END:VCALENDAR',
            ];
            return lines.join('\r\n') + '\r\n';
        } finally {
            db.close();
        }
    }

    function buildInterviewPrepBrief(id) {
        const db = openDb();
        try {
            const iv = store.listInterviews(db, { status: 'all', limit: 300 }).find(x => x.id === Number(id));
            if (!iv) throw Object.assign(new Error('面试记录不存在'), { status: 404 });

            let jobRow = null;
            if (iv.platform && iv.jobId) {
                jobRow = db.prepare('SELECT * FROM jobs WHERE platform = ? AND job_id = ?').get(iv.platform, iv.jobId) || null;
            }
            let conv = null;
            if (iv.conversationId) {
                conv = store.getConversation(db, iv.conversationId);
            } else if (iv.platform && iv.jobId) {
                const cRow = db.prepare('SELECT id FROM hr_conversations WHERE platform = ? AND job_id = ? ORDER BY id DESC LIMIT 1').get(iv.platform, iv.jobId);
                if (cRow) conv = store.getConversation(db, cRow.id);
            }

            const rules = messengerMod.loadScreeningRules(rulesPath);
            const extractedInfo = conv?.extractedInfo || {};
            const matchSummary = jobRow ? safeJson(jobRow.match_summary, null) : null;
            const tags = jobRow ? safeJson(jobRow.tags, []) : [];
            const description = String(jobRow?.description || '').trim();
            const text = `${iv.jobTitle} ${iv.company} ${jobRow?.industry || ''} ${tags.join(' ')} ${description}`.toLowerCase();

            const unverifiedDimensions = (rules.requiredDimensions || [])
                .filter(d => !String(extractedInfo[d.key] || '').trim())
                .map(d => ({ key: d.key, label: d.label, question: d.question }));

            const questionsToAsk = [];
            for (const d of unverifiedDimensions) {
                questionsToAsk.push({ category: `待核实 · ${d.label}`, question: d.question });
            }
            for (const g of (matchSummary?.gates || [])) {
                questionsToAsk.push({ category: '门禁澄清', question: `注意到岗位标注「${g}」，想确认实际业务场景中的具体要求与考核权重是怎样的？` });
            }
            questionsToAsk.push(
                { category: '业务目标', question: '这个岗位入职后 3–6 个月最关键的 2–3 项量化交付结果（营收/毛利/ROI/人效）是什么？' },
                { category: '组织与授权', question: '目前团队编制、上下游协作部门以及汇报线是怎样的？预算与定价权如何划分？' },
            );
            if (/ai|智能|自动化|数字化|数智|提效|数据/.test(text)) {
                questionsToAsk.push({ category: 'AI 提效空间', question: '公司目前对 AI 工具和自动化工作流的投入态度如何？哪些环节最痛、最希望先落地？' });
            }

            const starPrompts = [];
            const dossier = readDossier();
            const topHighlight = dossier?.resumeSummary?.highlights?.[0] || '代表性的业务增长与团队管理案例';
            if (/增长|渠道|用户|商业化|运营|留存|转化/.test(text)) {
                starPrompts.push({
                    title: '核心业务增长与漏斗拆解',
                    focus: `结合个人档案亮点（${topHighlight}），讲清指标体系与关键杠杆。`,
                    prompt: 'S：面临增长瓶颈或新业务起盘 → T：明确营收/留存/ROI 目标 → A：拆解漏斗与跨部门协同动作 → R：可量化业务结果。',
                });
            }
            if (/0-1|0到1|0→1|冷启动|起盘/.test(text)) {
                starPrompts.push({
                    title: '从 0→1 冷启动突破',
                    focus: '复盘一次从 0 到 1 搭建业务或新渠道的关键转折点与取舍。',
                    prompt: '讲清楚初期定位验证、冷启动获客/投放组合、团队搭建以及盈亏平衡拐点。',
                });
            }
            if (/毛利|损益|p&l|roi|预算|成本|商业化/.test(text)) {
                starPrompts.push({
                    title: '经营损益与 ROI 治理',
                    focus: '用数据说明如何兼顾业务规模增长与投入产出比、预算健康度。',
                    prompt: '准备 1 个低效链路优化或亏损扭转案例：监控机制、跨部门协调与最终 ROI 改善幅度。',
                });
            }
            if (/ai|自动化|数字化|数智|提效|工作台|agent|系统/.test(text)) {
                starPrompts.push({
                    title: 'AI 工作流与组织提效',
                    focus: '展示如何引入 AI 工具或自动化工作流解决高频痛点并沉淀成团队标准。',
                    prompt: '讲清痛点耗时 → 方案设计与落地节奏 → 每周节省的人力小时数与准确率提升。',
                });
            }
            if (starPrompts.length < 2) {
                starPrompts.push(
                    {
                        title: '全盘目标拆解与带队管理',
                        focus: '说明如何把年度/季度业务目标拆解到月周日并建立高效团队协作机制。',
                        prompt: '准备 1 个机制建设案例（周复盘、SOP、绩效激励）与核心成员培养结果。',
                    },
                    {
                        title: '复杂项目破局与跨部门协同',
                        focus: '展示与产品、研发、市场、销售、客服多部门对齐推进的掌控力。',
                        prompt: '讲清冲突来源、你的量化判断依据、协调方案与最终落地效果。',
                    },
                );
            }

            return {
                interview: iv,
                job: jobRow ? {
                    title: jobRow.title || '',
                    company: jobRow.company || '',
                    salary: jobRow.salary || '',
                    city: jobRow.city || '',
                    district: jobRow.district || '',
                    experience: jobRow.experience || '',
                    degree: jobRow.degree || '',
                    industry: jobRow.industry || '',
                    scale: jobRow.scale || '',
                    url: jobRow.url || '',
                    matchScore: typeof jobRow.match_score === 'number' ? jobRow.match_score : -1,
                    matchSummary,
                    description,
                } : null,
                extractedInfo,
                redLineHit: conv?.redLineHit || '',
                unverifiedDimensions,
                questionsToAsk,
                starPrompts: starPrompts.slice(0, 4),
            };
        } finally {
            db.close();
        }
    }

    function getReminders(nowMs = Date.now()) {
        const db = openDb();
        try {
            const items = [];
            let upcomingInterviews = 0;
            let staleConversations = 0;
            let appliedNoReply = 0;

            const ivRows = store.listInterviews(db, { status: 'confirmed', limit: 200 });
            for (const iv of ivRows) {
                const ms = parseLocalDateTimeMs(iv.scheduledStartAt);
                if (Number.isFinite(ms) && ms >= nowMs - 30 * 60000 && ms <= nowMs + 24 * 3600000) {
                    upcomingInterviews += 1;
                    items.push({
                        id: `iv_${iv.id}`,
                        type: 'upcoming_interview',
                        tone: 'warn',
                        title: `即将面试：${iv.company} · ${iv.jobTitle}`,
                        detail: `${iv.round || '面试'} · ${iv.scheduledStartAt.replace('T', ' ')}`,
                        target: 'interviews',
                        refId: iv.id,
                    });
                }
            }

            const staleCutoffMs = nowMs - 24 * 3600000;
            const convRows = store.listConversations(db, { status: 'all', limit: 200 });
            for (const c of convRows) {
                if (c.status !== 'active_ai' && c.status !== 'human_takeover') continue;
                const lastMs = Date.parse(c.lastMessageAt || c.createdAt || '');
                if (Number.isFinite(lastMs) && lastMs < staleCutoffMs) {
                    staleConversations += 1;
                    const hours = Math.floor((nowMs - lastMs) / 3600000);
                    items.push({
                        id: `conv_${c.id}`,
                        type: 'stale_conversation',
                        tone: 'info',
                        title: `沟通待跟进：${c.company || c.hrName} · ${c.jobTitle}`,
                        detail: `已停滞约 ${hours} 小时`,
                        target: 'chat',
                        refId: c.id,
                    });
                }
            }

            const appliedCutoffMs = nowMs - 3 * 86400000;
            const appliedJobs = db.prepare(`SELECT j.platform, j.job_id, j.title, j.company, j.last_seen_at,
                (SELECT MAX(q.applied_at) FROM apply_queue q WHERE q.platform = j.platform AND q.job_id = j.job_id AND q.status = 'applied') AS queue_applied_at
                FROM jobs j
                WHERE j.blocked = 0 AND j.status = 'applied'
                  AND NOT EXISTS (SELECT 1 FROM hr_conversations c WHERE c.platform = j.platform AND c.job_id = j.job_id)
                ORDER BY j.last_seen_at ASC
                LIMIT 100`).all();
            for (const j of appliedJobs) {
                const refTime = j.queue_applied_at || j.last_seen_at || '';
                const ms = Date.parse(refTime);
                if (Number.isFinite(ms) && ms < appliedCutoffMs) {
                    appliedNoReply += 1;
                    const days = Math.floor((nowMs - ms) / 86400000);
                    items.push({
                        id: `job_${j.platform}_${j.job_id}`,
                        type: 'applied_no_reply',
                        tone: 'info',
                        title: `已投无回复：${j.company || '(未公开)'} · ${j.title}`,
                        detail: `已过去 ${days} 天，建议核实或补发跟进`,
                        target: 'board',
                        platform: j.platform,
                        jobId: j.job_id,
                    });
                }
            }

            return {
                items: items.slice(0, 20),
                demoMode,
                aiConfigured: aiClient.isConfigured(),
                stats: {
                    total: upcomingInterviews + staleConversations + appliedNoReply,
                    upcomingInterviews,
                    staleConversations,
                    appliedNoReply,
                },
            };
        } finally {
            db.close();
        }
    }

    function quickSearch(query) {
        const q = String(query || '').trim();
        if (!q) return { query: '', jobs: [], conversations: [], interviews: [] };
        const like = `%${q}%`;
        const db = openDb();
        try {
            const jobs = db.prepare(`SELECT platform, job_id AS jobId, title, company, city, salary, match_score AS matchScore, status
                FROM jobs
                WHERE blocked = 0 AND (title LIKE ? OR company LIKE ? OR industry LIKE ?)
                ORDER BY match_score DESC, last_seen_at DESC
                LIMIT 6`).all(like, like, like);
            const conversations = db.prepare(`SELECT id, platform, company, job_title AS jobTitle, hr_name AS hrName, status
                FROM hr_conversations
                WHERE company LIKE ? OR job_title LIKE ? OR hr_name LIKE ?
                ORDER BY last_message_at DESC, id DESC
                LIMIT 5`).all(like, like, like);
            const interviews = db.prepare(`SELECT id, platform, company, job_title AS jobTitle, round, format, scheduled_start_at AS scheduledStartAt, status
                FROM interviews
                WHERE company LIKE ? OR job_title LIKE ? OR interviewer LIKE ?
                ORDER BY id DESC
                LIMIT 5`).all(like, like, like);
            return { query: q, jobs, conversations, interviews };
        } finally {
            db.close();
        }
    }

    function patchInterviewItem(id, body = {}) {
        const db = openDb();
        try {
            const updated = store.updateInterview(db, id, body);
            if (!updated) throw Object.assign(new Error('面试记录不存在'), { status: 404 });
            return { ok: true, interview: updated };
        } finally {
            db.close();
        }
    }

    function stopRunner({ taskId, all = false } = {}) {
        const targets = taskId
            ? taskPool.filter(t => t.id === taskId && (t.status === 'running' || t.status === 'queued'))
            : all
                ? taskPool.filter(t => t.status === 'running' || t.status === 'queued')
                : (() => {
                    const running = runningTasks();
                    if (running.length) return [running[running.length - 1]];
                    const queued = queuedTasks();
                    return queued.length ? [queued[0]] : [];
                })();
        if (!targets.length) return { ok: true, stopped: false, runner: runnerSnapshot(taskId) };
        for (const rec of targets) {
            if (rec.status === 'queued') {
                rec.status = 'failed';
                rec.exitCode = -2;
                rec.endedAt = new Date().toISOString();
                pushRunnerLine(rec, `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] 已取消排队任务`);
                continue;
            }
            try {
                if (rec.action === 'watch' && rec.child?.stdin && !rec.child.stdin.destroyed) {
                    pushRunnerLine(rec, '已发送回车信号，正在等待伴随采集落盘导出 CSV...');
                    rec.child.stdin.write('\n');
                    rec.child.stdin.end();
                } else {
                    rec.child?.kill();
                }
            } catch {
                try { rec.child?.kill(); } catch { /* 子进程可能已退出 */ }
            }
        }
        return { ok: true, stopped: true, runner: runnerSnapshot(taskId) };
    }

    function buildRuleMatchPreview(job) {
        const profile = matcherMod.loadCandidateProfile(profilePath);
        const dossier = readDossier();
        const text = `${job.title} ${job.industry} ${(job.tags || []).join(' ')} ${job.company}`.toLowerCase();
        const aiSignals = profile.aiEdgeSignals || ['ai', '自动化', '数字化', '数智', '提效'];
        const primaryIndustries = profile.primaryIndustries || [];
        const managementSignals = profile.managementSignals || ['总监', '负责人', 'vp', '总经理', 'head', 'director'];

        const isAiRole = aiSignals.some(kw => kw && text.includes(String(kw).toLowerCase()));
        const isLeadRole = managementSignals.some(kw => kw && text.includes(String(kw).toLowerCase()));
        const isPrimaryIndustry = primaryIndustries.some(kw => kw && text.includes(String(kw).toLowerCase()));

        const defaultVariant = profile.resumeVariants?.default || '通用业务运营版';
        const aiVariant = profile.resumeVariants?.ai || 'AI 增效专项版';
        const recommendedResume = isAiRole ? aiVariant : defaultVariant;

        const highlights = [];
        if (isPrimaryIndustry) highlights.push(`命中主攻赛道关键词，建议结合过往同行业代表案例与量化业绩`);
        if (isLeadRole) highlights.push('职级匹配管理/负责人岗位，建议重点突出目标拆解、预算管理与团队带队结果');
        if (isAiRole) highlights.push(`岗位看重数字化/AI 提效，建议优先投递「${aiVariant}」展示自动化落地成果`);
        if (!highlights.length) highlights.push('建议结合具体 JD 补强业务迁移思路、关键指标拆解与跨部门协同成果');

        let greeting = `您好，关注到贵司「${job.title}」岗位。我有多年业务运营与团队管理经验，注重数据驱动与效率提升，希望能进一步交流。`;
        if (dossierMod && typeof dossierMod.buildGreetingWithBasics === 'function') {
            try {
                greeting = dossierMod.buildGreetingWithBasics(job, dossier, isAiRole ? 'ai' : 'default');
            } catch { /* 回退默认通用话术 */ }
        }

        return { recommendedResume, highlights, greeting };
    }

    async function evaluateJob({ platform, jobId, jdText }) {
        let job = null;
        if (platform && jobId) {
            const db = openDb();
            try {
                const row = db.prepare('SELECT * FROM jobs WHERE platform = ? AND job_id = ?').get(platform, String(jobId));
                if (row) {
                    job = {
                        platform: row.platform,
                        jobId: row.job_id,
                        title: row.title || '',
                        company: row.company || '',
                        industry: row.industry || '',
                        city: row.city || '',
                        salary: row.salary || '',
                        experience: row.experience || '',
                        degree: row.degree || '',
                        tags: safeJson(row.tags, []),
                        recruiterTitle: row.recruiter_title || '',
                        description: row.description || '',
                    };
                }
            } finally {
                db.close();
            }
        }
        const preview = buildRuleMatchPreview(job || { title: '目标岗位', industry: '', tags: [], company: '', ...(jdText ? { title: jdText.slice(0, 40) } : {}) });
        const effectiveJdText = String(jdText || '').trim() || String(job?.description || '').trim();
        const fullJd = effectiveJdText
            ? (job ? `职位：${job.title}\n公司：${job.company}\n行业：${job.industry}\n城市：${job.city}\n薪资：${job.salary}\n经验/学历：${job.experience} / ${job.degree}\n\n${effectiveJdText}` : effectiveJdText)
            : (job
                ? `职位：${job.title}\n公司：${job.company}\n行业：${job.industry}\n城市：${job.city}\n薪资：${job.salary}\n经验/学历：${job.experience} / ${job.degree}\n标签：${job.tags.join('、')}\n招聘方：${job.recruiterTitle}`
                : '');

        // 若配置了 OpenAI 兼容接口且具备有效 JD 文本，则调用 LLM 生成结构化匹配评估报告
        if (effectiveJdText.length >= 40 && aiClient.isConfigured()) {
            try {
                const dossier = readDossier();
                const summary = dossier?.resumeSummary || {};
                const aiRes = await aiClient.chat({
                    messages: [
                        {
                            role: 'system',
                            content: '你是严谨的职业顾问与招聘评估助手。请结合候选人背景对岗位 JD 输出简洁的中文 Markdown 评估报告：1）匹配结论与分数；2）3条核心匹配优势；3）潜在门槛与风险点；4）面试建议追问问题。禁止编造候选人未提及的经历。',
                        },
                        {
                            role: 'user',
                            content: `候选人摘要：${summary.headline || '资深业务运营候选人'}\n亮点：${(summary.highlights || []).join('；')}\n\n目标岗位 JD：\n${fullJd}`,
                        },
                    ],
                    timeoutMs: 30000,
                });
                if (aiRes?.content) {
                    return { ok: true, mode: 'ai', ...preview, aiReport: aiRes.content };
                }
            } catch (e) {
                return { ok: true, mode: 'rule_fallback', ...preview, aiNote: `AI 评估调用失败（${e.message}），已先返回规则匹配建议。` };
            }
        }
        return { ok: true, mode: 'quick', ...preview, aiNote: '未配置 OPENAI_API_KEY 或 JD 文本不足 40 字，当前使用本地五维确定性规则评估。' };
    }

    function createManualJob(body = {}) {
        const title = String(body.title || '').trim();
        const company = String(body.company || '').trim();
        if (!title || !company) {
            throw Object.assign(new Error('岗位名称（title）与公司名称（company）为必填项'), { status: 400 });
        }
        const platform = VALID_PLATFORMS.has(String(body.platform || '').toLowerCase())
            ? String(body.platform).toLowerCase()
            : 'boss';
        const jobId = String(body.jobId || `manual-${Date.now()}`).trim();
        const tags = Array.isArray(body.tags)
            ? body.tags.map(s => String(s || '').trim()).filter(Boolean)
            : String(body.tags || '').split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean);
        const description = String(body.description || '').trim();
        const job = {
            platform,
            jobId,
            title,
            company,
            companyFullName: String(body.companyFullName || '').trim(),
            industry: String(body.industry || '').trim(),
            scale: String(body.scale || '').trim(),
            stage: String(body.stage || '').trim(),
            city: String(body.city || '').trim(),
            district: String(body.district || '').trim(),
            salary: String(body.salary || '').trim(),
            experience: String(body.experience || '').trim(),
            degree: String(body.degree || '').trim(),
            tags,
            recruiterName: String(body.recruiterName || '').trim(),
            recruiterTitle: String(body.recruiterTitle || '').trim(),
            url: String(body.url || '').trim(),
            publishTime: String(body.publishTime || '手动录入').trim(),
            keywords: tags.slice(0, 5),
            description,
        };
        const blocklist = blocklistMod.loadBlocklist(blocklistPath);
        const evaluated = blocklistMod.evaluateCompany(job, blocklist);
        const profile = matcherMod.loadCandidateProfile(profilePath);
        const scored = matcherMod.scoreJob(job, profile);
        const nowIso = new Date().toISOString();

        const db = openDb();
        try {
            store.upsertJobs(db, [{ ...job, ...evaluated }], nowIso);
            if (description) {
                store.updateJobDescription(db, { platform, jobId, description, fetchedAt: nowIso });
            }
            const nextStatus = evaluated.blocked
                ? 'blocked'
                : (VALID_STATUSES.has(body.status) ? body.status : 'new');
            db.prepare('UPDATE jobs SET status = ?, match_score = ?, match_tier = ?, match_summary = ? WHERE platform = ? AND job_id = ?')
                .run(nextStatus, scored.score, scored.tier, JSON.stringify(scored.summary), platform, jobId);
            return {
                ok: true,
                job: {
                    ...job,
                    ...evaluated,
                    status: nextStatus,
                    matchScore: scored.score,
                    matchTier: scored.tier,
                    matchSummary: scored.summary,
                },
            };
        } finally {
            db.close();
        }
    }

    function runDemoSeed(body = {}) {
        const force = Boolean(body.force);
        return { ok: true, ...seedDemoData({ dbPath, dataDir, force }) };
    }

    async function handle(req, res, urlObj, helpers = {}) {
        const pathname = urlObj.pathname;
        try {
            if (req.method === 'GET' && (pathname === '/jobs' || pathname === '/jobs/')) {
                const html = fs.readFileSync(htmlPath, 'utf8');
                if (helpers.sendPage) {
                    helpers.sendPage(req, res, helpers.versionPage ? helpers.versionPage(html) : html, { cache: 'private, no-cache' });
                } else {
                    const buf = Buffer.from(html, 'utf8');
                    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-cache', 'Content-Length': buf.length });
                    res.end(buf);
                }
                return;
            }
            if (req.method === 'GET' && pathname === '/api/jobs/overview') {
                return json(res, 200, queryOverview(urlObj.searchParams));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/blocklist') {
                return json(res, 200, readBlocklist());
            }
            if (req.method === 'GET' && pathname === '/api/jobs/runner') {
                return json(res, 200, runnerSnapshot(urlObj.searchParams.get('taskId') || undefined));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/status') {
                const body = await readJsonBody(req);
                return json(res, 200, updateJobStatus(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/batch-status') {
                const body = await readJsonBody(req);
                return json(res, 200, batchUpdateJobStatus(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/blocklist') {
                const body = await readJsonBody(req);
                return json(res, 200, saveBlocklist(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/action') {
                const body = await readJsonBody(req);
                return json(res, 200, startRunner(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/daily-pipeline') {
                const body = await readJsonBody(req);
                return json(res, 200, startDailyPipeline(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/stop') {
                const body = await readJsonBody(req).catch(() => ({}));
                return json(res, 200, stopRunner(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/score') {
                const body = await readJsonBody(req);
                return json(res, 200, rescoreAllJobs(body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/profile') {
                return json(res, 200, readProfile());
            }
            if (req.method === 'POST' && pathname === '/api/jobs/profile') {
                const body = await readJsonBody(req);
                return json(res, 200, saveProfile(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/resume-sync') {
                const body = await readJsonBody(req);
                return json(res, 200, startResumeSync(body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/resume-sync/live-state') {
                return json(res, 200, getResumeSyncLiveState());
            }
            if (req.method === 'GET' && pathname === '/api/jobs/resume-sync/live-frame') {
                return sendResumeSyncLiveFrame(res);
            }
            if (req.method === 'GET' && pathname === '/api/jobs/apply-queue') {
                return json(res, 200, getApplyQueue(urlObj.searchParams));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/apply-queue/enqueue') {
                const body = await readJsonBody(req);
                return json(res, 200, enqueueApply(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/apply-queue/run') {
                const body = await readJsonBody(req);
                return json(res, 200, startApplyQueueRunner(body));
            }
            if (req.method === 'PATCH' && pathname.startsWith('/api/jobs/apply-queue/')) {
                const id = Number(pathname.slice('/api/jobs/apply-queue/'.length));
                if (!Number.isFinite(id) || id <= 0) throw Object.assign(new Error('无效的队列 ID'), { status: 400 });
                const body = await readJsonBody(req);
                return json(res, 200, patchApplyQueueItem(id, body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/schedule') {
                return json(res, 200, readSchedule());
            }
            if (req.method === 'POST' && pathname === '/api/jobs/schedule') {
                const body = await readJsonBody(req);
                return json(res, 200, saveSchedule(body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/conversations') {
                return json(res, 200, getConversations(urlObj.searchParams));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/conversations') {
                const body = await readJsonBody(req);
                return json(res, 200, await createOrGetConversation(body));
            }
            const convIngestMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/ingest$/);
            if (req.method === 'POST' && convIngestMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, await ingestHrReply(Number(convIngestMatch[1]), body));
            }
            const convMsgMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/messages$/);
            if (req.method === 'GET' && convMsgMatch) {
                return json(res, 200, getConversationMessages(Number(convMsgMatch[1])));
            }
            const convModeMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/mode$/);
            if (req.method === 'POST' && convModeMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, setConversationMode(Number(convModeMatch[1]), body));
            }
            const convResolveRevMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/resolve-revision$/);
            if (req.method === 'POST' && convResolveRevMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, resolveResumeRevision(Number(convResolveRevMatch[1]), body));
            }
            if (req.method === 'POST' && /^\/api\/jobs\/conversations\/\d+\/send$/.test(pathname)) {
                return json(res, 410, { error: '发送入口已停用，未发送给 HR。请刷新后保存本地草稿。' });
            }
            const convDraftMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/drafts$/);
            if (req.method === 'POST' && convDraftMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, saveConversationDraft(Number(convDraftMatch[1]), body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/dossier') {
                const sync = urlObj.searchParams.get('sync') === '1';
                return json(res, 200, readDossier({ syncFromResume: sync }));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/dossier') {
                const body = await readJsonBody(req);
                return json(res, 200, saveDossier(body));
            }
            const convSendResumeMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/send-resume$/);
            if (req.method === 'POST' && convSendResumeMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, startSendResumeInChat(Number(convSendResumeMatch[1]), body));
            }
            const convDeliverMatch = pathname.match(/^\/api\/jobs\/conversations\/(\d+)\/deliver-draft$/);
            if (req.method === 'POST' && convDeliverMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, startDeliverReplyInChat(Number(convDeliverMatch[1]), body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/messenger/sync') {
                const body = await readJsonBody(req);
                return json(res, 200, startMessengerSyncRunner(body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/screening-rules') {
                return json(res, 200, getScreeningRules());
            }
            if (req.method === 'POST' && pathname === '/api/jobs/screening-rules') {
                const body = await readJsonBody(req);
                return json(res, 200, updateScreeningRules(body));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/reminders') {
                return json(res, 200, getReminders());
            }
            if (req.method === 'GET' && pathname === '/api/jobs/quick-search') {
                return json(res, 200, quickSearch(urlObj.searchParams.get('q') || ''));
            }
            if (req.method === 'GET' && pathname === '/api/jobs/interviews') {
                return json(res, 200, getInterviews(urlObj.searchParams));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/interviews') {
                const body = await readJsonBody(req);
                return json(res, 200, createInterview(body));
            }
            const interviewPrepMatch = pathname.match(/^\/api\/jobs\/interviews\/(\d+)\/prep-brief$/);
            if (req.method === 'GET' && interviewPrepMatch) {
                return json(res, 200, buildInterviewPrepBrief(Number(interviewPrepMatch[1])));
            }
            const interviewIcsMatch = pathname.match(/^\/api\/jobs\/interviews\/(\d+)\/ics$/);
            if (req.method === 'GET' && interviewIcsMatch) {
                const ivId = Number(interviewIcsMatch[1]);
                const ics = buildInterviewIcs(ivId);
                const buf = Buffer.from(ics, 'utf8');
                res.writeHead(200, {
                    'Content-Type': 'text/calendar; charset=utf-8',
                    'Content-Disposition': `attachment; filename="interview-${ivId}.ics"`,
                    'Cache-Control': 'private, no-store',
                    'Content-Length': buf.length,
                });
                res.end(buf);
                return;
            }
            const interviewMatch = pathname.match(/^\/api\/jobs\/interviews\/(\d+)$/);
            if (req.method === 'PATCH' && interviewMatch) {
                const body = await readJsonBody(req);
                return json(res, 200, patchInterviewItem(Number(interviewMatch[1]), body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/manual') {
                const body = await readJsonBody(req);
                return json(res, 200, createManualJob(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/demo-seed') {
                const body = await readJsonBody(req);
                return json(res, 200, runDemoSeed(body));
            }
            if (req.method === 'POST' && pathname === '/api/jobs/evaluate') {
                const body = await readJsonBody(req);
                return json(res, 200, await evaluateJob(body));
            }
            json(res, 404, { error: '接口不存在' });
        } catch (err) {
            json(res, err.status || 500, { error: err.message || '求职工作台服务异常' });
        }
    }

    return {
        isPath,
        handle,
        queryOverview,
        updateJobStatus,
        readBlocklist,
        saveBlocklist,
        buildRuleMatchPreview,
        createManualJob,
        runDemoSeed,
    };
}

module.exports = { createJobBoard, VALID_STATUSES, VALID_PLATFORMS };
