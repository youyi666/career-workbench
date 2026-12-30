'use strict';

// 求职职位采集的离线测试：不打开浏览器、不访问网络，用结构化样例覆盖解析、屏蔽、入库与导出
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { loadBlocklist, evaluateCompany, normalize } = require('../blocklist.cjs');
const { loadCandidateProfile, parseSalaryRange, scoreJob } = require('../job_matcher.cjs');
const liepin = require('../platforms/liepin.cjs');
const boss = require('../platforms/boss.cjs');
const store = require('../job_store.cjs');
const { parseArgs, splitList, resolveCities, toCsv, launch, withPlatformSession } = require('../job_crawler.cjs');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'job-crawler-'));
}

function writeBlocklist(dir, data) {
  const file = path.join(dir, 'blocklist.json');
  fs.writeFileSync(file, JSON.stringify(data), 'utf8');
  return file;
}

const LIEPIN_RESPONSE = {
  flag: 1,
  data: {
    data: {
      jobCardList: [
        {
          comp: { compName: '星辰智联科技有限公司', compIndustry: '互联网', compScale: '1000-2000人' },
          job: { jobId: '1001', title: '电商总监', dq: '上海-天河区', salary: '40-60k·14薪', requireWorkYears: '10年以上', requireEduLevel: '本科', labels: ['五险一金'], refreshTime: '20261218103000', link: 'https://www.liepin.com/a/1001.shtml' },
          recruiter: { recruiterName: '王女士', recruiterTitle: 'HRBP' },
        },
        {
          comp: { compName: '某国内大型科技公司', compIndustry: '互联网', compScale: '500-999人' },
          job: { jobId: '1002', title: '电商负责人', dq: '深圳', salary: '30-50k', link: 'https://www.liepin.com/a/1002.shtml' },
          recruiter: { recruiterName: '李女士', recruiterTitle: '猎头顾问' },
        },
        {
          comp: { compName: '示例科技A集团有限公司', compIndustry: '互联网' },
          job: { jobId: '1003', title: '天猫运营经理', dq: '深圳-高新区', salary: '15-25k', link: 'https://www.liepin.com/a/1003.shtml' },
          recruiter: { recruiterName: '张先生', recruiterTitle: 'HR' },
        },
      ],
    },
  },
};

const BOSS_RESPONSE = {
  code: 0,
  zpData: {
    hasMore: true,
    jobList: [
      { encryptJobId: 'abc123', jobName: '电商运营总监', salaryDesc: '35-55K·15薪', jobExperience: '10年以上', jobDegree: '本科', cityName: '上海', areaDistrict: '海珠区', businessDistrict: '琶洲', brandName: 'ExampleTech示例科技A', brandIndustry: '互联网', brandScaleName: '1000-9999人', skills: ['天猫', '京东'], bossName: '陈女士', bossTitle: '招聘经理' },
      { encryptJobId: 'def456', jobName: '电商总监', salaryDesc: '50-80K', cityName: '深圳', brandName: '示例出海品牌', brandIndustry: '跨境电商', bossName: '刘先生', bossTitle: '猎头顾问' },
    ],
  },
};

test('屏蔽名单按简称/全称包含匹配，并忽略空格、括号与公司后缀', () => {
  const dir = tmpDir();
  const list = loadBlocklist(writeBlocklist(dir, { companies: [{ name: '示例科技A', reason: '现雇主' }, 'ExampleTech'], reviewIndustries: ['互联网'] }));
  assert.equal(list.companies.length, 2);
  assert.equal(normalize('示例 科技A（集团）有限公司'), '示例科技a集团');

  const hit = evaluateCompany({ company: '示例科技A集团有限公司' }, list);
  assert.equal(hit.blocked, true);
  assert.match(hit.blockReason, /现雇主：示例科技A/);

  assert.equal(evaluateCompany({ company: 'ExampleTech示例科技A' }, list).blocked, true);
  assert.equal(evaluateCompany({ company: '星辰智联科技有限公司', industry: '互联网' }, list).blocked, false);
});

test('隐藏公司名的职位不能判定为安全，打上人工复核标记', () => {
  const dir = tmpDir();
  const list = loadBlocklist(writeBlocklist(dir, { companies: ['示例科技A'], reviewIndustries: ['互联网'] }));
  const res = evaluateCompany({ company: '某国内大型科技公司', industry: '互联网' }, list);
  assert.equal(res.blocked, false);
  assert.deepEqual(res.riskFlags, ['hidden_company', 'hidden_company_same_industry']);
  assert.deepEqual(evaluateCompany({ company: '某知名公司', industry: '批发/零售' }, list).riskFlags, ['hidden_company']);
  assert.deepEqual(evaluateCompany({ company: '', industry: '' }, list).riskFlags, ['hidden_company']);
});

test('猎聘：搜索地址、接口识别与职位卡片归一化', () => {
  const url = liepin.searchUrl({ keyword: '电商总监', city: '上海', page: 1 });
  assert.match(url, /key=%E7%94%B5%E5%95%86%E6%80%BB%E7%9B%91/);
  assert.match(url, /currentPage=1/);
  assert.match(url, /dq=020/);
  assert.equal(liepin.isSearchResponse('https://api-c.liepin.com/api/com.liepin.searchfront4c.pc-search-job'), true);
  assert.equal(liepin.isSearchResponse('https://api-c.liepin.com/api/com.liepin.searchfront4c.pc-search-job-cond-init'), false);

  const cards = liepin.extractCards(LIEPIN_RESPONSE);
  assert.equal(cards.length, 3);
  const job = liepin.normalizeCard(cards[0], { keyword: '电商总监' });
  assert.equal(job.jobId, '1001');
  assert.equal(job.city, '上海');
  assert.equal(job.district, '天河区');
  assert.equal(job.publishTime, '2026-12-18 10:30');
  assert.equal(job.recruiterType, 'company');
  assert.equal(liepin.normalizeCard(cards[1]).recruiterType, 'headhunter');
  assert.equal(liepin.extractCards({ flag: 0 }).length, 0);
  assert.equal(liepin.pagingMode, 'scroll');
  assert.equal(liepin.hasMore({ data: { pagination: { currentPage: 0, totalPage: 5, hasNext: false } } }), true);
  assert.equal(liepin.hasMore({ data: { pagination: { currentPage: 4, totalPage: 5, hasNext: false } } }), false);
});

test('简历匹配打分引擎：薪资解析、五维加权、AI 专项推荐与硬性门禁提示', () => {
  assert.deepEqual(parseSalaryRange('40-60k·14薪'), { lowK: 40, highK: 60, midK: 50, months: 14, annualLowW: 56, annualHighW: 84 });
  assert.deepEqual(parseSalaryRange('50-80万'), { lowK: 42, highK: 67, midK: 54.5, months: 12, annualLowW: 50, annualHighW: 80 });
  assert.equal(parseSalaryRange('薪资面议'), null);

  const profile = { ...loadCandidateProfile(), hasAiResume: true };
  const strong = scoreJob({
    title: '业务运营总监（AI数智化增长）',
    company: '某互联网科技集团',
    industry: '互联网 / SaaS',
    scale: '1000-2000人',
    salary: '45-65K·14薪',
    experience: '8年以上',
    tags: ['Web', 'App', 'B2B', '增长', '商业化'],
    description: '负责互联网与SaaS产品0-1业务全盘操盘与15人团队管理，精通漏斗留存、预算损益与ROI核算，推动AI自动化工作台落地。',
  }, profile);
  assert.ok(strong.score >= 80, `Expected strong match >=80, got ${strong.score}`);
  assert.equal(strong.tier, 'strong');
  assert.equal(strong.recommendedResume, 'AI 增效专项版');
  assert.equal(strong.hasJd, true);

  const weak = scoreJob({
    title: '客服专员',
    company: '某教育机构',
    industry: '教育',
    salary: '6-8K',
    experience: '1-3年',
    description: '需要精通英语、全英文面试，负责日常学员咨询。',
  }, profile);
  assert.ok(weak.score < 50, `Expected weak match <50, got ${weak.score}`);
  assert.ok(weak.gates.includes('需确认英语要求'));
  assert.ok(weak.gates.includes('职级/年限偏低'));
});

test('BOSS：搜索地址、接口识别、登录/验证页识别与职位归一化', () => {
  assert.match(boss.searchUrl({ keyword: '电商总监', city: '深圳' }), /query=.+&city=101280600/);
  assert.equal(boss.isSearchResponse('https://www.zhipin.com/wapi/zpgeek/search/joblist.json?scene=1&query=x'), true);
  assert.equal(boss.isSearchResponse('https://www.zhipin.com/wapi/zpgeek/common/data/header.json'), false);

  assert.equal(boss.detectState('https://www.zhipin.com/web/user/?from=passport-zp&fromUrl=x'), 'need_login');
  assert.equal(boss.detectState('https://www.zhipin.com/web/passport/zp/security.html?callbackUrl=x'), 'checking');
  assert.equal(boss.detectState('https://www.zhipin.com/web/user/safe/verify-slider?x=1'), 'challenge');
  assert.equal(boss.detectState('https://www.zhipin.com/web/geek/jobs?query=x'), 'ok');

  const [first, second] = boss.extractCards(BOSS_RESPONSE).map((c) => boss.normalizeCard(c, { keyword: '电商总监' }));
  assert.equal(first.jobId, 'abc123');
  assert.equal(first.url, 'https://www.zhipin.com/job_detail/abc123.html');
  assert.equal(first.district, '海珠区-琶洲');
  assert.deepEqual(first.tags, ['天猫', '京东']);
  assert.equal(second.recruiterType, 'headhunter');
  assert.equal(boss.hasMore(BOSS_RESPONSE), true);
});

test('职位库：去重插入、二次出现只更新、屏蔽名单变更后可重新判定', () => {
  const dir = tmpDir();
  const db = store.open(path.join(dir, 'jobs.db'));
  try {
    const list = loadBlocklist(writeBlocklist(dir, { companies: ['示例科技A'], reviewIndustries: ['互联网'] }));
    const jobs = liepin.extractCards(LIEPIN_RESPONSE).map((c) => {
      const job = liepin.normalizeCard(c, { keyword: '电商总监' });
      return Object.assign(job, evaluateCompany(job, list));
    });
    assert.deepEqual(store.upsertJobs(db, jobs, '2026-12-20T00:00:00.000Z'), { inserted: 3, updated: 0 });

    const again = jobs.map((j) => ({ ...j, keyword: '电商负责人' }));
    assert.deepEqual(store.upsertJobs(db, again, '2026-12-20T01:00:00.000Z'), { inserted: 0, updated: 3 });

    const row = db.prepare("SELECT * FROM jobs WHERE platform='liepin' AND job_id='1001'").get();
    assert.equal(row.seen_count, 2);
    assert.equal(row.first_seen_at, '2026-12-20T00:00:00.000Z');
    assert.deepEqual(JSON.parse(row.keywords), ['电商总监', '电商负责人']);
    assert.equal(row.status, 'new');

    const blockedRow = db.prepare("SELECT status, blocked FROM jobs WHERE job_id='1003'").get();
    assert.deepEqual({ ...blockedRow }, { status: 'blocked', blocked: 1 });

    // 人工标记的状态在后续采集时保留
    db.prepare("UPDATE jobs SET status='shortlisted' WHERE job_id='1001'").run();
    store.upsertJobs(db, [again[0]], '2026-12-20T02:00:00.000Z');
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='1001'").get().status, 'shortlisted');

    const stricter = loadBlocklist(writeBlocklist(dir, { companies: ['示例科技A', '星辰智联'] }));
    const res = store.reevaluateBlocked(db, (job) => evaluateCompany(job, stricter));
    assert.deepEqual(res, { total: 3, blocked: 2 });
    assert.equal(db.prepare("SELECT status FROM jobs WHERE job_id='1001'").get().status, 'blocked');
  } finally {
    db.close();
  }
});

test('命令行参数与 CSV 导出（带 BOM，可直接用 Excel 打开）', () => {
  const { command, opts } = parseArgs(['crawl', '--platforms=liepin,boss', '--keywords=电商总监，电商负责人', '--headless']);
  assert.equal(command, 'crawl');
  assert.deepEqual(splitList(opts.platforms, []), ['liepin', 'boss']);
  assert.deepEqual(splitList(opts.keywords, []), ['电商总监', '电商负责人']);
  assert.equal(opts.headless, '1');
  assert.deepEqual(splitList('', ['默认']), ['默认']);

  const csv = toCsv([{ platform: 'liepin', title: '电商总监,华南', company: '示例"公司"', blocked: true, riskFlags: ['hidden_company'] }]);
  assert.ok(csv.startsWith('\ufeff平台,职位,公司'));
  assert.match(csv, /"电商总监,华南"/);
  assert.match(csv, /"示例""公司"""/);
  assert.match(csv, /,是,/);
  assert.match(csv, /hidden_company/);
});

test('候选清单查询默认排除屏蔽公司并支持按平台与城市筛选', () => {
  const dir = tmpDir();
  const db = store.open(path.join(dir, 'list.db'));
  try {
    const list = loadBlocklist(writeBlocklist(dir, { companies: ['示例科技A'], reviewIndustries: ['互联网'] }));
    const jobs = liepin.extractCards(LIEPIN_RESPONSE).map((c) => {
      const job = liepin.normalizeCard(c, { keyword: '电商总监' });
      return Object.assign(job, evaluateCompany(job, list));
    });
    store.upsertJobs(db, jobs, '2026-12-20T00:00:00.000Z');

    const safe = store.listCandidates(db, { platform: 'liepin' });
    assert.equal(safe.length, 2);
    assert.equal(safe.some((r) => r.job_id === '1003'), false);

    const gz = store.listCandidates(db, { city: '上海' });
    assert.equal(gz.length, 1);
    assert.equal(gz[0].job_id, '1001');

    const all = store.listCandidates(db, { status: 'all', includeBlocked: true });
    assert.equal(all.length, 3);
  } finally {
    db.close();
  }
});

test('多城市解析与扩展城市代码（支持逗号/顿号/空格分隔与去重，兼容末尾「市」字）', () => {
  assert.deepEqual(resolveCities({ city: '上海,杭州、深圳 南京/上海' }, boss), ['上海', '杭州', '深圳', '南京']);
  assert.deepEqual(resolveCities({}, liepin), ['全国']);
  assert.equal(boss.cityCode('深圳市'), '101280600');
  assert.equal(boss.cityCode('成都'), '101270100');
  assert.equal(liepin.cityCode('深圳市'), '050090');
  assert.equal(liepin.cityCode('东莞'), '050040');
  assert.equal(liepin.cityCode('武汉'), '170020');
  assert.equal(liepin.cityCode('成都'), '280020');
});

test('launch 使用 patchright 直连 Edge 持久化上下文，支持 openPage/withPlatformSession 复用与异常释放', async () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'job_crawler.cjs'), 'utf8');
  assert.equal(/require\(['"]patchright['"]\)/.test(source), true, '应优先使用 patchright 作为驱动');
  assert.equal(/require\(['"]playwright['"]\)/.test(source), true, '应支持 playwright 作为回退驱动');
  assert.equal(/browser_manager\.cjs/.test(source), false, '不应再依赖旧版 browser_manager.cjs 封装');
  assert.equal(/stealth/i.test(source.replace(/\/\*[\s\S]*?\*\//g, '')), false, '不应注入第三方 stealth');

  const calls = [];
  let blankClosed = false;
  let contextClosed = false;
  let openedUrl = null;
  const primaryPage = { url: () => 'https://www.zhipin.com/' };
  const extraBlankPage = { url: () => 'about:blank', close: async () => { blankClosed = true; } };
  const secondPage = { goto: async (u) => { openedUrl = u; } };
  const fakeContext = {
    pages: () => [primaryPage, extraBlankPage],
    newPage: async () => secondPage,
    close: async () => { contextClosed = true; },
  };
  const fakeChromium = {
    launchPersistentContext: async (dir, opts) => {
      calls.push({ dir, opts });
      return fakeContext;
    },
  };

  const res = await launch(boss, { headless: true, chromiumImpl: fakeChromium });
  assert.equal(calls.length, 1);
  assert.match(calls[0].dir, /job_boss$/);
  assert.deepEqual(calls[0].opts, { channel: 'msedge', headless: true, viewport: null, locale: 'zh-CN' });
  assert.equal(res.context, fakeContext);
  assert.equal(res.page, primaryPage);
  assert.equal(blankClosed, true);

  const tab = await res.openPage('https://www.zhipin.com/job_detail/abc123.html');
  assert.equal(tab, secondPage);
  assert.equal(openedUrl, 'https://www.zhipin.com/job_detail/abc123.html');
  await res.close();
  assert.equal(contextClosed, true);

  let closedOnError = false;
  await assert.rejects(
    () => launch(liepin, {
      headless: false,
      chromiumImpl: {
        launchPersistentContext: async () => ({
          pages: () => [],
          newPage: async () => { throw new Error('newPage failed'); },
          close: async () => { closedOnError = true; },
        }),
      },
    }),
    /newPage failed/,
  );
  assert.equal(closedOnError, true);

  let sessionClosed = false;
  await assert.rejects(
    () => withPlatformSession('boss', {
      chromiumImpl: {
        launchPersistentContext: async () => ({
          pages: () => [primaryPage],
          newPage: async () => secondPage,
          close: async () => { sessionClosed = true; },
        }),
      },
    }, async (session) => {
      assert.equal(session.platform.NAME, 'boss');
      assert.equal(session.page, primaryPage);
      throw new Error('interactive step failed');
    }),
    /interactive step failed/,
  );
  assert.equal(sessionClosed, true);
});
