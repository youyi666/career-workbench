/**
 * @desc 演示数据生成器：向隔离的 SQLite 与数据目录写入 100% 虚构中性的示例岗位、HR 多轮会话与面试日程，让开源用户克隆后 10 秒体验完整工作台
 * @usage node engine/seed_demo.cjs [--force=1]
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { OUTPUT_DIR, DATA_DIR } = require('./config.cjs');
const store = require('./job_store.cjs');
const { loadBlocklist, evaluateCompany } = require('./blocklist.cjs');
const { loadCandidateProfile, scoreJob } = require('./job_matcher.cjs');
const { saveDossier, parseResumeSummary } = require('./personal_dossier.cjs');

const DEMO_PROFILE = {
  yearsExperience: 8,
  englishLevel: 'working',
  weights: {
    functionalFit: 0.30,
    industryFit: 0.20,
    managementScopeFit: 0.15,
    businessScaleFit: 0.15,
    differentiatedEdge: 0.20,
  },
  targetRoles: ['业务运营总监', '增长负责人', '产品运营负责人', '商业化负责人', '运营负责人'],
  coreFunctions: ['运营', '增长', '商业化', '渠道', '用户增长', '数据分析', '漏斗', '留存', 'ROI', '投放', 'SOP', '全链路', '项目统筹'],
  platforms: ['Web', 'App', '小程序', '内容渠道', '私域', 'B2B', 'B2C'],
  primaryIndustries: ['互联网', '消费科技', 'SaaS', '消费品牌'],
  adjacentIndustries: ['企业服务', '零售', '软件', '人工智能', '数字内容', '电商'],
  managementSignals: ['总监', '负责人', 'vp', '总经理', 'head', 'director', '带队', '团队管理', '梯队', 'okr', 'sop', '跨部门', '全盘'],
  scaleSignals: ['亿', '千万', '百万', '0-1', '0到1', '0→1', '冷启动', '起盘', 'p&l', '损益', '毛利', '预算', '商业化'],
  aiEdgeSignals: ['ai', '人工智能', '智能体', 'agent', '自动化', '数字化', '数智', '提效', '工作台', '中台', '数据看板', '飞书', '系统化', '降本增效'],
  expectedMonthlySalaryK: { min: 25, ideal: 40 },
  resumeVariants: { default: '通用业务运营版', ai: 'AI 增效专项版' },
};

const DEMO_BLOCKLIST = {
  companies: [
    { name: '示例科技公司A', reason: '现雇主' },
    { name: 'Example Corp', reason: '关联公司' },
  ],
  reviewIndustries: ['互联网', '消费科技', 'SaaS'],
};

const DEMO_JOBS = [
  {
    platform: 'boss',
    jobId: 'demo-1001',
    title: 'AI 商业化与运营总监',
    company: '星辰智联科技',
    industry: '人工智能 / SaaS',
    scale: '500-999人',
    stage: 'C轮',
    city: '上海',
    district: '徐汇区',
    salary: '40-60K·15薪',
    experience: '5-10年',
    degree: '本科',
    tags: ['AI', '商业化', '运营总监', 'SaaS', 'OKR', '团队管理'],
    recruiterName: '林女士',
    recruiterTitle: '招聘负责人',
    url: 'https://example.com/jobs/demo-1001',
    publishTime: '今天发布',
    keywords: ['AI商业化', '运营总监'],
    status: 'shortlisted',
    description: '岗位职责：\n1. 负责核心 AI SaaS 产品商业化运营全盘工作，拆解年度千万级 ARR 目标与 P&L 预算；\n2. 搭建用户增长漏斗与留存转化 SOP，推进跨部门（产品/研发/销售）协同；\n3. 建设自动化数据看板与 AI 智能体提效工作台，带领 15 人运营梯队持续降本增效。\n任职要求：\n1. 5 年以上互联网/SaaS 业务运营或商业化负责人经验，有 0→1 起盘案例；\n2. 熟悉数据分析、ROI 核算与 OKR 管理机制，具备 AI 工具实战落地能力。',
  },
  {
    platform: 'liepin',
    jobId: 'demo-1002',
    title: '业务运营总监（增长与渠道）',
    company: '云帆数科',
    industry: '企业服务 / SaaS',
    scale: '1000-2000人',
    stage: 'D轮',
    city: '深圳',
    district: '南山区',
    salary: '38-55K·14薪',
    experience: '8年以上',
    degree: '本科',
    tags: ['增长', '渠道', '商业化', 'B2B', '数据分析', '团队管理'],
    recruiterName: '陈先生',
    recruiterTitle: '业务副总裁',
    url: 'https://example.com/jobs/demo-1002',
    publishTime: '今天发布',
    keywords: ['业务运营总监', '增长负责人'],
    status: 'applied',
    description: '岗位职责：\n1. 统筹 B2B SaaS 华南区商业化运营与渠道合作，负责千万级年度增长指标；\n2. 体系化管理内容渠道、投放 ROI 与销售转化漏斗，推进跨部门 OKR 对齐；\n3. 推动自动化报表与 AI 客服质检工作流落地，提升团队人效。\n任职要求：\n1. 具备 10 人以上团队管理经验与完整 0-1 冷启动案例；\n2. 擅长数据驱动决策与预算损益拆解，抗压与推进力强。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1003',
    title: '用户增长负责人',
    company: '青禾消费科技',
    industry: '消费科技',
    scale: '300-500人',
    stage: 'B轮',
    city: '杭州',
    district: '滨江区',
    salary: '32-45K·14薪',
    experience: '5-8年',
    degree: '本科',
    tags: ['用户增长', '私域', '消费科技', 'App', '留存', 'ROI'],
    recruiterName: '周女士',
    recruiterTitle: 'HRBP',
    url: 'https://example.com/jobs/demo-1003',
    publishTime: '今天发布',
    keywords: ['增长负责人'],
    status: 'shortlisted',
    description: '岗位职责：\n1. 负责 App 与小程序矩阵用户增长及留存提升，构建全链路指标监控看板；\n2. 优化投放预算分配与内容渠道 ROI 模型，达成年度营收千万级目标；\n3. 带领 8 人增长小组完成从 0→1 获客到私域复购闭环。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1004',
    title: '数智化运营负责人',
    company: '领航互动',
    industry: '互联网 / 数字内容',
    scale: '1000-2000人',
    stage: '已上市',
    city: '上海',
    district: '浦东新区',
    salary: '35-50K·16薪',
    experience: '6-10年',
    degree: '本科',
    tags: ['数字化', '工作台', 'AI', 'SOP', '中台', '数据分析'],
    recruiterName: '许女士',
    recruiterTitle: '高级招聘经理',
    url: 'https://example.com/jobs/demo-1004',
    publishTime: '今天发布',
    keywords: ['运营负责人', 'AI'],
    status: 'new',
    description: '岗位职责：\n1. 搭建全公司业务运营中台与自动化工作台，推动 AI 智能体在运营复盘、质检与排期环节落地；\n2. 统一多渠道指标口径，建立经营数据看板并定期向管理层输出损益分析。\n任职要求：\n1. 熟悉 Web/App/小程序全渠道运营，具备 AI 自动化与降本增效项目实战经验。',
  },
  {
    platform: 'liepin',
    jobId: 'demo-1005',
    title: '产品运营负责人',
    company: '极光软件',
    industry: 'SaaS / 软件',
    scale: '200-500人',
    stage: 'B轮',
    city: '深圳',
    district: '福田区',
    salary: '30-45K·13薪',
    experience: '5-8年',
    degree: '本科',
    tags: ['产品运营', 'SaaS', '漏斗', 'OKR', 'B2B'],
    recruiterName: '吴先生',
    recruiterTitle: '猎头顾问',
    url: 'https://example.com/jobs/demo-1005',
    publishTime: '昨天',
    keywords: ['产品运营负责人'],
    status: 'new',
    description: '岗位职责：\n1. 负责协同办公 SaaS 产品的激活、留存、付费转化全漏斗运营；\n2. 搭建客户成功 SOP 与季度续费预警机制，支撑年度千万级订阅收入增长。\n任职要求：\n1. 5 年以上 SaaS 产品运营经验，熟悉飞书生态与自动化工具者优先。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1006',
    title: '商业化增长总监',
    company: '某国内大型消费科技公司',
    industry: '消费科技',
    scale: '5000人以上',
    stage: '已上市',
    city: '上海',
    district: '静安区',
    salary: '45-70K·15薪',
    experience: '8年以上',
    degree: '本科',
    tags: ['商业化', '全盘', '0-1', '团队管理', 'P&L'],
    recruiterName: '沈女士',
    recruiterTitle: '资深猎头',
    url: 'https://example.com/jobs/demo-1006',
    publishTime: '今天发布',
    keywords: ['商业化负责人'],
    status: 'new',
    description: '岗位职责：\n1. 猎头保密岗位，负责头部消费科技企业新业务线商业化增长全盘操盘与损益管理；\n2. 组建跨职能运营与分析团队，推进亿元级业务目标拆解。\n注：公司名称暂未公开，投递前请核实是否属于屏蔽名单。',
  },
  {
    platform: 'liepin',
    jobId: 'demo-1007',
    title: '品牌运营负责人',
    company: '轻语消费品牌',
    industry: '消费品牌 / 零售',
    scale: '100-300人',
    stage: 'A轮',
    city: '杭州',
    district: '西湖区',
    salary: '25-35K·13薪',
    experience: '5年以上',
    degree: '本科',
    tags: ['消费品牌', '内容渠道', '私域', '冷启动'],
    recruiterName: '赵女士',
    recruiterTitle: '运营VP',
    url: 'https://example.com/jobs/demo-1007',
    publishTime: '2天前',
    keywords: ['运营负责人'],
    status: 'new',
    description: '岗位职责：\n1. 负责消费品牌新渠道冷启动、内容投放 ROI 管理与私域用户运营；\n2. 协同供应链与销售团队优化毛利结构，建立月度复盘 SOP。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1008',
    title: '战略运营总监',
    company: '远景企业服务',
    industry: '企业服务',
    scale: '500-999人',
    stage: 'C轮',
    city: '北京',
    district: '海淀区',
    salary: '40-58K·15薪',
    experience: '8年以上',
    degree: '本科',
    tags: ['战略运营', 'OKR', '跨部门', '商业化', '数据分析'],
    recruiterName: '刘先生',
    recruiterTitle: 'HRD',
    url: 'https://example.com/jobs/demo-1008',
    publishTime: '2天前',
    keywords: ['业务运营总监'],
    status: 'new',
    description: '岗位职责：\n1. 协助 CEO 推进年度战略规划、OKR 目标拆解与跨部门经营复盘；\n2. 主导新商业化项目试点评估，输出 ROI 与预算测算报告。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1009',
    title: 'AI 增长运营经理',
    company: '极简智能',
    industry: '人工智能',
    scale: '50-150人',
    stage: 'A轮',
    city: '杭州',
    district: '余杭区',
    salary: '22-32K·14薪',
    experience: '3-5年',
    degree: '本科',
    tags: ['AI', '智能体', '自动化', '增长'],
    recruiterName: '孙女士',
    recruiterTitle: '创始人助理',
    url: 'https://example.com/jobs/demo-1009',
    publishTime: '3天前',
    keywords: ['AI', '增长负责人'],
    status: 'new',
    description: '岗位职责：\n1. 围绕 AI 生产力工具开展 Web/内容渠道冷启动获客；\n2. 设计自动化运营工作流提升线索转化率与用户留存。',
  },
  {
    platform: 'liepin',
    jobId: 'demo-1010',
    title: '华东渠道运营负责人',
    company: '蓝海互联',
    industry: '互联网 / 电商',
    scale: '300-500人',
    stage: 'B轮',
    city: '上海',
    district: '长宁区',
    salary: '28-40K·13薪',
    experience: '5年以上',
    degree: '本科',
    tags: ['渠道', '运营', 'ROI', '团队管理'],
    recruiterName: '钱先生',
    recruiterTitle: '人事经理',
    url: 'https://example.com/jobs/demo-1010',
    publishTime: '3天前',
    keywords: ['渠道负责人'],
    status: 'ignored',
    description: '岗位职责：\n1. 负责华东区域渠道拓展与日常运营支持，月度预算管控；\n2. 协调市场活动执行与售后跟进，保障年度基础营收达成。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1011',
    title: '区域运营主管',
    company: '辰光软件',
    industry: '软件',
    scale: '100-200人',
    stage: '不需要融资',
    city: '深圳',
    district: '宝安区',
    salary: '18-24K·12薪',
    experience: '3年以上',
    degree: '大专',
    tags: ['运营', 'SOP', '客户服务'],
    recruiterName: '郑女士',
    recruiterTitle: '招聘专员',
    url: 'https://example.com/jobs/demo-1011',
    publishTime: '4天前',
    keywords: ['运营负责人'],
    status: 'new',
    description: '岗位职责：\n1. 跟进客户续费台账与日常工单处理；\n2. 按既定 SOP 输出周报和月度统计数据。',
  },
  {
    platform: 'boss',
    jobId: 'demo-1012',
    title: '业务运营总监',
    company: '示例科技公司A',
    industry: '互联网',
    scale: '2000人以上',
    stage: '已上市',
    city: '上海',
    district: '徐汇区',
    salary: '35-55K·15薪',
    experience: '6年以上',
    degree: '本科',
    tags: ['屏蔽示例', '运营总监', 'OKR'],
    recruiterName: '王女士',
    recruiterTitle: '招聘经理',
    url: 'https://example.com/jobs/demo-1012',
    publishTime: '今天发布',
    keywords: ['业务运营总监'],
    status: 'new',
    description: '该职位用于演示屏蔽公司名单自动拦截逻辑，命中现雇主后任何自动打招呼与投递流程均会跳过。',
  },
];

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function isoPlusHours(hours) {
  const d = new Date(Date.now() + hours * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${hours > 0 ? '00' : '30'}`;
}

function seedDemoData({
  dbPath = path.join(OUTPUT_DIR, 'demo', 'jobs.db'),
  dataDir = path.join(OUTPUT_DIR, 'demo', 'data'),
  force = false,
} = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const profilePath = path.join(dataDir, 'candidate_profile.json');
  const blocklistPath = path.join(dataDir, 'job_blocklist.json');
  const dossierPath = path.join(dataDir, 'personal_dossier.json');

  if (force || !fs.existsSync(profilePath)) writeJson(profilePath, DEMO_PROFILE);
  if (force || !fs.existsSync(blocklistPath)) writeJson(blocklistPath, DEMO_BLOCKLIST);

  const resumeExample = path.resolve(__dirname, '../data/resume_content.example.md');
  const resumePath = path.join(dataDir, 'resume_content.md');
  if ((force || !fs.existsSync(resumePath)) && fs.existsSync(resumeExample)) {
    fs.copyFileSync(resumeExample, resumePath);
  }

  if (force || !fs.existsSync(dossierPath)) {
    const resumeSummary = parseResumeSummary({
      resumeMdPath: resumePath,
      blocklistPath,
    });
    saveDossier({
      resumeSummary,
      preferences: {
        targetCities: ['上海', '深圳', '杭州'],
        acceptRelocation: false,
        acceptBusinessTravel: true,
        currentStatus: '在职看机会',
        noticePeriod: '一个月内',
        salaryExpectation: { minK: 28, idealK: 42, note: '期望税前 35-50K·14薪起，可面议期权/奖金' },
        workScheduleRule: '优先双休，单休/大小周/996一票否决',
        preferredRoles: ['业务运营总监', '增长负责人', '产品运营负责人', '商业化负责人'],
      },
      communicationPolicy: {
        refuseWechat: true,
        wechatRefusalTemplate: '不好意思，目前不太方便加微信，我们直接在这里沟通岗位详情和后续安排就好。',
        resumeRevisionPolicy: 'evaluate',
        greetingAskBasics: true,
        maxAutoFollowupRounds: 4,
        autoSendResumeOnAsk: false,
      },
      customNotes: '演示环境档案：所有数据均为虚构示例，可放心体验筛选、沟通与面试安排功能。',
    }, { dossierPath, createIfMissing: true, ensureProfile: false });
  }

  const db = store.open(dbPath);
  try {
    const existingCount = db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n;
    if (existingCount > 0 && !force) {
      return { seeded: false, reason: 'already_populated', existingCount, dbPath, dataDir };
    }

    if (force) {
      db.exec('DELETE FROM hr_messages; DELETE FROM hr_conversations; DELETE FROM interviews; DELETE FROM apply_queue; DELETE FROM jobs; DELETE FROM runs;');
    }

    const blocklist = loadBlocklist(blocklistPath);
    const profile = loadCandidateProfile(profilePath);
    const nowIso = new Date().toISOString();

    const prepared = DEMO_JOBS.map((raw) => {
      const evaluated = evaluateCompany(raw, blocklist);
      const scored = scoreJob(raw, profile);
      return {
        ...raw,
        ...evaluated,
        matchScore: scored.score,
        matchTier: scored.tier,
        matchSummary: scored.summary,
      };
    });

    store.upsertJobs(db, prepared, nowIso);
    for (const j of prepared) {
      store.updateJobDescription(db, { platform: j.platform, jobId: j.jobId, description: j.description, fetchedAt: nowIso });
      const rowStatus = j.blocked ? 'blocked' : j.status;
      db.prepare('UPDATE jobs SET status = ?, match_score = ?, match_tier = ?, match_summary = ? WHERE platform = ? AND job_id = ?')
        .run(rowStatus, j.matchScore, j.matchTier, JSON.stringify(j.matchSummary), j.platform, j.jobId);
    }

    // 4 个覆盖核心工作流的 HR 会话
    const conv1 = store.upsertConversation(db, {
      platform: 'boss',
      jobId: 'demo-1001',
      hrName: '林女士',
      hrTitle: '招聘负责人',
      company: '星辰智联科技',
      jobTitle: 'AI 商业化与运营总监',
      status: 'interview_ready',
      aiMode: true,
      extractedInfo: {
        location: '上海徐汇区漕河泾',
        schedule: '双休，弹性早9:30-晚6:30',
        salary: '40-60K·15薪',
        tags: ['高价值跟进', '已邀约面', '信息齐全'],
      },
      unreadCount: 1,
      lastMessageAt: nowIso,
    }, nowIso);
    store.appendMessage(db, { conversationId: conv1.id, sender: 'me', content: '您好，关注到贵司「AI 商业化与运营总监」机会。我有多年跨渠道运营与 AI 自动化工作台落地经验。想先了解下具体办公地点、是否双休以及薪资结构？', sentAt: isoPlusHours(-20) });
    store.appendMessage(db, { conversationId: conv1.id, sender: 'hr', content: '您好！我们在上海徐汇区漕河泾，双休弹性打卡，预算 40-60K·15薪。您的 AI 工作台经验很契合，方便明天下午 15:00 线上一面沟通吗？', sentAt: isoPlusHours(-2) });

    const conv2 = store.upsertConversation(db, {
      platform: 'liepin',
      jobId: 'demo-1002',
      hrName: '陈先生',
      hrTitle: '业务副总裁',
      company: '云帆数科',
      jobTitle: '业务运营总监（增长与渠道）',
      status: 'human_takeover',
      aiMode: false,
      tags: ['要求改简历-合理待审', '高价值跟进'],
      pendingAction: 'review_resume_revision',
      revisionRequest: {
        reason: '希望把简历里 B2B SaaS 线索漏斗和渠道 ROI 案例前置，方便 CEO 评审。',
        verdict: 'reasonable',
        status: 'pending',
      },
      extractedInfo: {
        location: '深圳南山区科技园',
        schedule: '双休',
        salary: '38-55K·14薪',
        tags: ['要求改简历-合理待审', '高价值跟进'],
      },
      unreadCount: 1,
      lastMessageAt: nowIso,
    }, nowIso);
    store.appendMessage(db, { conversationId: conv2.id, sender: 'hr', content: '我们双休，地点深圳南山科技园，薪资 38-55K·14薪。能不能麻烦微调一下简历，把 B2B SaaS 漏斗和渠道 ROI 案例放到前面，我好直接推给 CEO？', sentAt: isoPlusHours(-4) });

    const conv3 = store.upsertConversation(db, {
      platform: 'boss',
      jobId: 'demo-1003',
      hrName: '周女士',
      hrTitle: 'HRBP',
      company: '青禾消费科技',
      jobTitle: '用户增长负责人',
      status: 'active_ai',
      aiMode: true,
      tags: ['要求加微信-已拒', '待补薪资'],
      extractedInfo: {
        location: '杭州滨江区',
        schedule: '双休',
        tags: ['要求加微信-已拒', '待补薪资'],
      },
      redLineHit: '',
      unreadCount: 0,
      lastMessageAt: nowIso,
    }, nowIso);
    store.appendMessage(db, { conversationId: conv3.id, sender: 'hr', content: '您好，我们在杭州滨江双休，方便加个微信发我详细资料吗？', sentAt: isoPlusHours(-6) });
    store.appendMessage(db, { conversationId: conv3.id, sender: 'me', content: '不好意思，目前不太方便加微信，我们直接在这里沟通岗位详情和后续安排就好。方便透露下大概的薪资结构吗？', isDraft: true, sentAt: isoPlusHours(-5) });

    const conv4 = store.upsertConversation(db, {
      platform: 'boss',
      jobId: 'demo-1004',
      hrName: '许女士',
      hrTitle: '高级招聘经理',
      company: '领航互动',
      jobTitle: '数智化运营负责人',
      status: 'active_ai',
      aiMode: true,
      tags: ['待发简历', '高价值跟进'],
      pendingAction: 'need_send_resume',
      extractedInfo: {
        location: '上海浦东新区张江',
        schedule: '双休',
        salary: '35-50K·16薪',
        tags: ['待发简历', '高价值跟进'],
        resumeRequested: true,
      },
      unreadCount: 1,
      lastMessageAt: nowIso,
    }, nowIso);
    store.appendMessage(db, { conversationId: conv4.id, sender: 'hr', content: '岗位在张江，双休，35-50K·16薪。看起来挺匹配，方便在这里发一份附件简历吗？', sentAt: isoPlusHours(-1) });

    // 3 场演示面试（含 1 场已确认待参加、1 场待确认线下、1 场已完成）
    store.upsertInterview(db, {
      conversationId: conv1.id,
      platform: 'boss',
      jobId: 'demo-1001',
      company: '星辰智联科技',
      jobTitle: 'AI 商业化与运营总监',
      round: '一面在线初聊',
      format: 'online',
      interviewer: '林女士 / 业务负责人',
      meetingPlatform: '腾讯会议',
      scheduledStartAt: isoPlusHours(24),
      durationMin: 45,
      locationOrLink: 'https://meeting.example.com/demo-room-1001',
      status: 'confirmed',
      notes: '重点准备 AI 工作台提效量化数据与千万级商业化 P&L 拆解案例。',
    }, nowIso);

    store.upsertInterview(db, {
      conversationId: conv2.id,
      platform: 'liepin',
      jobId: 'demo-1002',
      company: '云帆数科',
      jobTitle: '业务运营总监（增长与渠道）',
      round: '二面业务深聊',
      format: 'onsite',
      interviewer: '陈先生（VP）',
      meetingPlatform: '',
      scheduledStartAt: isoPlusHours(72),
      durationMin: 60,
      locationOrLink: '深圳市南山区科技园示例大厦 B 座 18F',
      proposedTimes: [isoPlusHours(72), isoPlusHours(96)],
      status: 'pending_confirm',
      notes: '待确认是否先微调 B2B SaaS 案例版简历。',
    }, nowIso);

    store.upsertInterview(db, {
      conversationId: null,
      platform: 'boss',
      jobId: 'demo-1008',
      company: '远景企业服务',
      jobTitle: '战略运营总监',
      round: 'HR 初筛沟通',
      format: 'phone',
      interviewer: '刘先生（HRD）',
      scheduledStartAt: isoPlusHours(-48),
      durationMin: 30,
      locationOrLink: '语音沟通',
      status: 'completed',
      notes: '整体匹配度不错，等待业务部门反馈二面时间。',
    }, nowIso);

    store.recordRun(db, {
      startedAt: nowIso,
      endedAt: nowIso,
      platforms: ['boss', 'liepin'],
      keywords: ['业务运营总监', '增长负责人', 'AI商业化'],
      status: 'ok',
      summary: { total: prepared.length, inserted: prepared.length, demo: true },
    });

    return {
      seeded: true,
      jobsCount: prepared.length,
      conversationsCount: 4,
      interviewsCount: 3,
      dbPath,
      dataDir,
    };
  } finally {
    db.close();
  }
}

if (require.main === module) {
  const force = process.argv.some((a) => a === '--force' || a === '--force=1');
  const result = seedDemoData({ force });
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { seedDemoData, DEMO_PROFILE, DEMO_BLOCKLIST };
