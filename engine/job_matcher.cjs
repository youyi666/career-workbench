/**
 * @desc 简历 × 职位确定性匹配打分引擎：支持从 candidate_profile.json 或 Markdown 简历自动构建候选人画像，按五维加权计算 0–100 匹配分、硬性门禁提示与推荐简历版本（可配置、无 AI 成本、适合全库毫秒级批量排序）
 * @usage const { loadCandidateProfile, scoreJob } = require('./job_matcher.cjs');
 * @keywords 求职 匹配度 打分算法 简历对接 岗位筛选 五维评估
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./config.cjs');
const DEFAULT_PROFILE_PATH = path.join(DATA_DIR, 'candidate_profile.json');
const EXAMPLE_PROFILE_PATH = path.join(DATA_DIR, 'candidate_profile.example.json');
const DEFAULT_RESUME_MD = path.join(DATA_DIR, 'resume_content.md');
const AI_RESUME_MD = path.join(DATA_DIR, 'resume_content_ai.md');

const DEFAULT_WEIGHTS = {
  functionalFit: 0.30,
  industryFit: 0.20,
  managementScopeFit: 0.15,
  businessScaleFit: 0.15,
  differentiatedEdge: 0.20,
};

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (_) {
    return null;
  }
}

function readTextSafe(filePath) {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch (_) {
    return '';
  }
}

/** 从本地 candidate_profile.json（优先）或 example + Markdown 简历自动加载候选人画像 */
function loadCandidateProfile(profilePath = DEFAULT_PROFILE_PATH) {
  const custom = readJsonSafe(profilePath);
  const base = custom || readJsonSafe(EXAMPLE_PROFILE_PATH) || {};
  const resumeText = `${readTextSafe(DEFAULT_RESUME_MD)}\n${readTextSafe(AI_RESUME_MD)}`.toLowerCase();

  const profile = {
    source: custom ? profilePath : (fs.existsSync(DEFAULT_RESUME_MD) ? DEFAULT_RESUME_MD : EXAMPLE_PROFILE_PATH),
    yearsExperience: Number(base.yearsExperience || 8),
    englishLevel: base.englishLevel || 'working',
    weights: { ...DEFAULT_WEIGHTS, ...(base.weights || {}) },
    targetRoles: base.targetRoles || ['业务运营总监', '增长负责人', '产品运营负责人', '商业化负责人'],
    coreFunctions: base.coreFunctions || ['运营', '增长', '商业化', '渠道', '数据分析', '漏斗', '留存', 'roi', '投放', '全链路'],
    platforms: base.platforms || ['Web', 'App', '小程序', '内容渠道', '私域'],
    primaryIndustries: base.primaryIndustries || ['互联网', '消费科技', 'SaaS', '消费品牌'],
    adjacentIndustries: base.adjacentIndustries || ['企业服务', '零售', '软件', '人工智能', '数字内容'],
    managementSignals: base.managementSignals || ['总监', '负责人', 'vp', '总经理', 'head', 'director', '团队', 'okr', '全盘'],
    scaleSignals: base.scaleSignals || ['亿', '千万', '百万', '0-1', '冷启动', '损益', '毛利', '预算', '商业化'],
    aiEdgeSignals: base.aiEdgeSignals || ['ai', '自动化', '数字化', '数智', '提效', '工作台', '系统', '飞书', 'agent'],
    expectedMonthlySalaryK: base.expectedMonthlySalaryK || { min: 25, ideal: 40 },
    resumeVariants: base.resumeVariants || { default: '通用业务运营版', ai: 'AI 增效专项版' },
    hasAiResume: Boolean(resumeText && /ai|agent|数智|工作台/.test(resumeText)),
  };
  return profile;
}

/** 解析常见中文薪资字符串（如 30-50K·14薪、40-60k、50-80万）为月薪 K 区间与估算年薪（万） */
function parseSalaryRange(salaryStr) {
  const s = String(salaryStr || '').trim();
  if (!s || /面议/.test(s)) return null;

  const monthsMatch = s.match(/(\d+(?:\.\d+)?)\s*薪/);
  const months = monthsMatch ? Number(monthsMatch[1]) : 12;

  // 30-50K / 30-50k
  const kMatch = s.match(/(\d+(?:\.\d+)?)\s*[-~至]\s*(\d+(?:\.\d+)?)\s*[kK千]/);
  if (kMatch) {
    const lowK = Number(kMatch[1]);
    const highK = Number(kMatch[2]);
    return {
      lowK,
      highK,
      midK: (lowK + highK) / 2,
      months,
      annualLowW: Math.round((lowK * months) / 10),
      annualHighW: Math.round((highK * months) / 10),
    };
  }

  // 50-80万（年薪）
  const wMatch = s.match(/(\d+(?:\.\d+)?)\s*[-~至]\s*(\d+(?:\.\d+)?)\s*万/);
  if (wMatch) {
    const annualLowW = Number(wMatch[1]);
    const annualHighW = Number(wMatch[2]);
    const lowK = Math.round((annualLowW * 10) / 12);
    const highK = Math.round((annualHighW * 10) / 12);
    return { lowK, highK, midK: (lowK + highK) / 2, months: 12, annualLowW, annualHighW };
  }

  return null;
}

function countMatches(text, keywords) {
  const hits = [];
  for (const kw of keywords || []) {
    const needle = String(kw || '').trim().toLowerCase();
    if (needle && text.includes(needle)) hits.push(kw);
  }
  return hits;
}

function mapTier(score) {
  if (score >= 80) return { tier: 'strong', tierLabel: '强烈推荐' };
  if (score >= 65) return { tier: 'recommended', tierLabel: '建议投递' };
  if (score >= 50) return { tier: 'cautious', tierLabel: '谨慎考虑' };
  return { tier: 'low', tierLabel: '暂不推荐' };
}

/** 对单条职位做五维加权匹配评估（0–100 分） */
function scoreJob(job, profile = loadCandidateProfile()) {
  const title = String(job.title || '').trim();
  const company = String(job.company || '').trim();
  const industry = String(job.industry || '').trim();
  const tags = Array.isArray(job.tags) ? job.tags.join(' ') : String(job.tags || '');
  const description = String(job.description || '').trim();
  const experience = String(job.experience || '').trim();
  const scale = String(job.scale || '').trim();

  const titleLower = title.toLowerCase();
  const fullText = `${title} ${company} ${industry} ${tags} ${experience} ${scale} ${description}`.toLowerCase();
  const hasJd = description.length >= 40;

  // 1. 职能匹配度 (0-5)
  const roleHits = countMatches(titleLower, profile.targetRoles);
  const funcHits = countMatches(fullText, profile.coreFunctions);
  const platHits = countMatches(fullText, profile.platforms);
  let functionalFit = 1.5;
  if (roleHits.length > 0) functionalFit += 2.0;
  else if (/电商|运营|渠道|增长|品牌|商品|操盘/.test(titleLower)) functionalFit += 1.2;
  functionalFit += Math.min(1.0, funcHits.length * 0.25);
  functionalFit += Math.min(0.8, platHits.length * 0.3);
  if (/客服|美工|设计专员|仓库|物流专员|行政|财务|会计|人事|招聘|实习/.test(titleLower)) {
    functionalFit = Math.min(functionalFit, 1.0);
  }
  functionalFit = Math.max(0, Math.min(5, Number(functionalFit.toFixed(2))));

  // 2. 行业/品类匹配度 (0-5)
  const primaryIndHits = countMatches(`${industry} ${title} ${description}`.toLowerCase(), profile.primaryIndustries);
  const adjIndHits = countMatches(`${industry} ${title} ${tags}`.toLowerCase(), profile.adjacentIndustries);
  let industryFit = 2.0;
  if (primaryIndHits.length >= 2) industryFit = 5.0;
  else if (primaryIndHits.length === 1) industryFit = 4.5;
  else if (adjIndHits.length >= 2) industryFit = 3.8;
  else if (adjIndHits.length === 1) industryFit = 3.2;
  else if (/医疗|制药|金融|证券|银行|游戏|教育|地产|化工|建筑/.test(`${industry} ${titleLower}`)) industryFit = 1.4;
  industryFit = Math.max(0, Math.min(5, Number(industryFit.toFixed(2))));

  // 3. 管理幅度/职级匹配度 (0-5)
  const mgmtTitleHits = countMatches(titleLower, profile.managementSignals);
  const mgmtDescHits = countMatches(fullText, profile.managementSignals);
  let managementScopeFit = 2.2;
  if (mgmtTitleHits.length > 0) managementScopeFit = 4.5;
  else if (/高级经理|主管|经理/.test(titleLower)) managementScopeFit = 3.2;
  if (mgmtDescHits.length >= 3) managementScopeFit += 0.5;
  if (/10年以上|8年以上|5-10年/.test(experience)) managementScopeFit += 0.3;
  const isJunior = /应届|实习|专员|助理|1-3年|1年以内/.test(`${titleLower} ${experience}`);
  if (isJunior && mgmtTitleHits.length === 0) managementScopeFit = 1.0;
  managementScopeFit = Math.max(0, Math.min(5, Number(managementScopeFit.toFixed(2))));

  // 4. 业务量级与薪酬匹配度 (0-5)
  const salaryInfo = parseSalaryRange(job.salary);
  const scaleHits = countMatches(fullText, profile.scaleSignals);
  let businessScaleFit = 2.5;
  if (salaryInfo) {
    const { min, ideal } = profile.expectedMonthlySalaryK;
    if (salaryInfo.highK >= ideal) businessScaleFit = 4.4;
    else if (salaryInfo.midK >= min) businessScaleFit = 3.6;
    else if (salaryInfo.highK >= min) businessScaleFit = 3.0;
    else businessScaleFit = 1.8;
  }
  if (scaleHits.length >= 2) businessScaleFit += 0.6;
  else if (scaleHits.length === 1) businessScaleFit += 0.3;
  if (/1000|10000|上市|500-999/.test(scale)) businessScaleFit += 0.3;
  businessScaleFit = Math.max(0, Math.min(5, Number(businessScaleFit.toFixed(2))));

  // 5. 差异化加分项（AI/数智化/0→1/多平台）(0-5)
  const aiHits = countMatches(fullText, profile.aiEdgeSignals);
  let differentiatedEdge = 2.0;
  if (aiHits.length >= 3) differentiatedEdge = 5.0;
  else if (aiHits.length === 2) differentiatedEdge = 4.4;
  else if (aiHits.length === 1) differentiatedEdge = 3.6;
  if (/0-1|0到1|0→1|冷启动|从零/.test(fullText)) differentiatedEdge += 0.6;
  if (platHits.length >= 2) differentiatedEdge += 0.5;
  differentiatedEdge = Math.max(0, Math.min(5, Number(differentiatedEdge.toFixed(2))));

  const w = profile.weights;
  const weighted = (
    functionalFit * w.functionalFit +
    industryFit * w.industryFit +
    managementScopeFit * w.managementScopeFit +
    businessScaleFit * w.businessScaleFit +
    differentiatedEdge * w.differentiatedEdge
  );
  const score = Math.max(0, Math.min(100, Math.round((weighted / 5) * 100)));
  const { tier, tierLabel } = mapTier(score);

  // 硬性门禁提示（不自动淘汰，仅标记提醒人工确认）
  const gates = [];
  if (profile.englishLevel !== 'fluent' && /精通英语|全英文面试|英语流利|口语流利|native english|雅思|托福/i.test(fullText)) {
    gates.push('需确认英语要求');
  }
  if (isJunior && mgmtTitleHits.length === 0) {
    gates.push('职级/年限偏低');
  }
  if (/amazon|亚马逊|tiktok shop|shopee|lazada|独立站|跨境电商/.test(fullText) && platHits.length === 0) {
    gates.push('偏纯跨境/出海');
  }

  // 生成可解释的命中亮点（最多 3 条）
  const reasons = [];
  if (primaryIndHits.length) reasons.push(`同赛道命中：${primaryIndHits.slice(0, 3).join('/')}`);
  if (mgmtTitleHits.length) reasons.push(`职级匹配：${mgmtTitleHits.slice(0, 2).join('/')}`);
  if (platHits.length) reasons.push(`覆盖平台：${platHits.slice(0, 3).join('/')}`);
  if (aiHits.length) reasons.push(`AI/数智加分：${aiHits.slice(0, 3).join('/')}`);
  if (salaryInfo) reasons.push(`估算年薪约 ${salaryInfo.annualLowW}-${salaryInfo.annualHighW}万`);
  if (!hasJd) reasons.push('基于卡片摘要初评（补抓 JD 后更准）');

  const recommendedResume = (profile.hasAiResume && aiHits.length >= 1)
    ? profile.resumeVariants.ai
    : profile.resumeVariants.default;

  return {
    score,
    tier,
    tierLabel,
    recommendedResume,
    hasJd,
    reasons: reasons.slice(0, 3),
    gates,
    dimensions: {
      functionalFit,
      industryFit,
      managementScopeFit,
      businessScaleFit,
      differentiatedEdge,
    },
  };
}

module.exports = {
  loadCandidateProfile,
  parseSalaryRange,
  scoreJob,
  mapTier,
  DEFAULT_PROFILE_PATH,
  EXAMPLE_PROFILE_PATH,
  DEFAULT_WEIGHTS,
};
