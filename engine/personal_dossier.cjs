/**
 * @desc 个人求职档案管理：自动解析本地 Markdown 简历与成就日志（不读联系方式），合并求职偏好与沟通铁律，生成带基础问题询问的开场话术并初始化 candidate_profile.json
 * @usage const dossierMod = require('./personal_dossier.cjs'); const d = dossierMod.loadDossier();
 * @keywords 求职 个人档案 简历解析 偏好 沟通策略
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./config.cjs');
const DEFAULT_DOSSIER_PATH = path.join(DATA_DIR, 'personal_dossier.json');
const DEFAULT_PROFILE_PATH = path.join(DATA_DIR, 'candidate_profile.json');
const EXAMPLE_PROFILE_PATH = path.join(DATA_DIR, 'candidate_profile.example.json');
const RESUME_MD_PATH = path.join(DATA_DIR, 'resume_content.md');
const AI_RESUME_MD_PATH = path.join(DATA_DIR, 'resume_content_ai.md');
const ACHIEVEMENTS_MD_PATH = path.join(DATA_DIR, 'achievements_log.md');
const BLOCKLIST_PATH = path.join(DATA_DIR, 'job_blocklist.json');

function readTextSafe(filePath) {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch (_) {
    return '';
  }
}

function readJsonSafe(filePath) {
  try {
    return fs.existsSync(filePath) ? JSON.parse(fs.readFileSync(filePath, 'utf8')) : null;
  } catch (_) {
    return null;
  }
}

function writeJsonAtomic(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function cleanBullet(line) {
  return String(line || '')
    .replace(/^[-*]\s+/, '')
    .replace(/\*\*/g, '')
    .trim();
}

/** 从 Markdown 简历与成就日志解析非敏感事实摘要（刻意不读取 contact_info.md） */
function parseResumeSummary({
  resumeMdPath = RESUME_MD_PATH,
  aiResumeMdPath = AI_RESUME_MD_PATH,
  achievementsMdPath = ACHIEVEMENTS_MD_PATH,
  blocklistPath = BLOCKLIST_PATH,
} = {}) {
  const md = readTextSafe(resumeMdPath).replace(/\r/g, '');
  const aiMd = readTextSafe(aiResumeMdPath).replace(/\r/g, '');
  const achMd = readTextSafe(achievementsMdPath).replace(/\r/g, '');
  const blocklist = readJsonSafe(blocklistPath) || {};

  const sections = {};
  let current = '';
  let headline = '';
  for (const rawLine of md.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('# {{') || line.startsWith('{{CONTACT')) continue;
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) {
      current = h2[1].trim();
      sections[current] = [];
      continue;
    }
    if (!current && !headline) {
      headline = line;
      continue;
    }
    if (current) sections[current].push(line);
  }

  const highlights = (sections['核心亮点'] || sections['亮点数据'] || []).map(cleanBullet).filter(Boolean).slice(0, 6);
  const positioning = (sections['职业定位'] || sections['定位'] || []).map(cleanBullet).filter(Boolean).join(' ');
  const coverage = (sections['覆盖范围'] || []).map(cleanBullet).filter(Boolean);
  const coreSkills = (sections['核心技能'] || sections['核心能力'] || []).map(cleanBullet).filter(Boolean);
  const education = (sections['教育背景'] || []).map(cleanBullet).filter(Boolean);

  const experiences = [];
  let activeExp = null;
  for (const line of sections['工作经历'] || []) {
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) {
      const parts = h3[1].split('|').map((s) => s.trim());
      activeExp = {
        company: parts[0] || '',
        title: parts[1] || '',
        period: parts[2] || '',
      };
      experiences.push(activeExp);
    }
  }

  const recentAchievements = [];
  for (const line of achMd.replace(/\r/g, '').split('\n')) {
    const m = line.match(/^##\s+(\d{4}-\d{2}-\d{2})\s+(.+)$/);
    if (m) {
      recentAchievements.push({ date: m[1], title: m[2].trim() });
      if (recentAchievements.length >= 6) break;
    }
  }

  const currentEmployers = Array.isArray(blocklist.companies)
    ? blocklist.companies.filter((c) => /现雇主/.test(String(c?.reason || ''))).map((c) => c.name)
    : [];
  const blockedCompaniesCount = Array.isArray(blocklist.companies) ? blocklist.companies.length : 0;

  return {
    headline: headline || '资深业务运营负责人 · 多渠道增长与数智化提效',
    highlights,
    positioning,
    coverage,
    coreSkills,
    education,
    experiences: experiences.slice(0, 8),
    recentAchievements,
    hasAiVariant: Boolean(aiMd && aiMd.length > 100),
    currentEmployers,
    blockedCompaniesCount,
    syncedAt: new Date().toISOString(),
  };
}

function defaultPreferences() {
  return {
    targetCities: ['上海', '深圳', '杭州'],
    acceptRelocation: null,
    acceptBusinessTravel: null,
    currentStatus: '在职看机会',
    noticePeriod: '',
    salaryExpectation: { minK: 25, idealK: 40, note: '' },
    workScheduleRule: '优先双休，单休/大小周/996一票否决',
    preferredRoles: ['业务运营总监', '增长负责人', '产品运营负责人', '商业化负责人'],
  };
}

function defaultCommunicationPolicy() {
  return {
    refuseWechat: true,
    wechatRefusalTemplate: '不好意思，目前不太方便加微信，我们直接在这里沟通岗位详情和后续安排就好。',
    resumeRevisionPolicy: 'evaluate',
    greetingAskBasics: true,
    maxAutoFollowupRounds: 4,
    autoSendResumeOnAsk: false,
  };
}

function computeMissingFields(dossier) {
  const missing = [];
  const pref = dossier.preferences || {};
  if (!String(pref.noticePeriod || '').trim()) {
    missing.push({ key: 'noticePeriod', label: '最快到岗时间', question: '离职交接周期/最快多久能到岗（如两周内/一个月内）？' });
  }
  if (pref.acceptRelocation === null || pref.acceptRelocation === undefined) {
    missing.push({ key: 'acceptRelocation', label: '是否接受异地/搬迁', question: '除了当前偏好城市，是否接受其他城市常驻或搬迁（如上海/深圳/杭州/北京）？' });
  }
  if (pref.acceptBusinessTravel === null || pref.acceptBusinessTravel === undefined) {
    missing.push({ key: 'acceptBusinessTravel', label: '出差频率接受度', question: '能否接受高频出差？可接受的上限大概是多少？' });
  }
  if (!String(pref.salaryExpectation?.note || '').trim()) {
    missing.push({ key: 'salaryExpectation', label: '精确薪资期望与底线', question: '期望税前总包/月薪底线和理想范围大概是多少（例如底线 30K×14、期望 40K+）？' });
  }
  if (!Array.isArray(pref.targetCities) || pref.targetCities.length === 0) {
    missing.push({ key: 'targetCities', label: '目标工作城市', question: '最优先考虑哪些城市或区域（如上海/深圳/杭州）？' });
  }
  return missing;
}

/** 确保本机 candidate_profile.json 存在，基于 example 与个人档案初始化 */
function ensureCandidateProfileFile({
  profilePath = DEFAULT_PROFILE_PATH,
  examplePath = EXAMPLE_PROFILE_PATH,
  dossier = null,
} = {}) {
  if (fs.existsSync(profilePath)) return false;
  const base = readJsonSafe(examplePath) || {};
  const pref = dossier?.preferences || defaultPreferences();
  const next = {
    ...base,
    _说明: '本地候选人匹配画像（不入 Git）。由个人档案自动初始化，可在求职工作台随时调整。',
    yearsExperience: Number(base.yearsExperience || 15),
    targetRoles: Array.isArray(pref.preferredRoles) && pref.preferredRoles.length ? pref.preferredRoles : (base.targetRoles || ['电商总监', '运营总监']),
    expectedMonthlySalaryK: {
      min: Number(pref.salaryExpectation?.minK ?? base.expectedMonthlySalaryK?.min ?? 25),
      ideal: Number(pref.salaryExpectation?.idealK ?? base.expectedMonthlySalaryK?.ideal ?? 40),
    },
  };
  writeJsonAtomic(profilePath, next);
  return true;
}

function loadDossier(opts = {}) {
  const dossierPath = opts.dossierPath || DEFAULT_DOSSIER_PATH;
  const existing = readJsonSafe(dossierPath);
  const resumeSummary = (opts.syncFromResume || !existing?.resumeSummary)
    ? parseResumeSummary(opts)
    : existing.resumeSummary;

  const dossier = {
    version: 1,
    resumeSummary,
    preferences: {
      ...defaultPreferences(),
      ...(existing?.preferences || {}),
      salaryExpectation: {
        ...defaultPreferences().salaryExpectation,
        ...(existing?.preferences?.salaryExpectation || {}),
      },
    },
    communicationPolicy: {
      ...defaultCommunicationPolicy(),
      ...(existing?.communicationPolicy || {}),
    },
    customNotes: String(existing?.customNotes || ''),
    updatedAt: existing?.updatedAt || new Date().toISOString(),
  };
  dossier.missingFields = computeMissingFields(dossier);

  if (!existing && opts.createIfMissing !== false) {
    writeJsonAtomic(dossierPath, dossier);
  }
  if (opts.ensureProfile !== false) {
    ensureCandidateProfileFile({
      profilePath: opts.profilePath || DEFAULT_PROFILE_PATH,
      examplePath: opts.examplePath || EXAMPLE_PROFILE_PATH,
      dossier,
    });
  }
  return dossier;
}

function cleanList(value, fallback) {
  if (Array.isArray(value)) {
    return Array.from(new Set(value.map((s) => String(s || '').trim()).filter(Boolean)));
  }
  if (typeof value === 'string') {
    return Array.from(new Set(value.split(/[,，、;；\n]+/).map((s) => s.trim()).filter(Boolean)));
  }
  return fallback;
}

function saveDossier(patch = {}, opts = {}) {
  const dossierPath = opts.dossierPath || DEFAULT_DOSSIER_PATH;
  const prev = loadDossier({ ...opts, syncFromResume: Boolean(patch.syncFromResume), ensureProfile: false });
  const prefPatch = patch.preferences || {};
  const polPatch = patch.communicationPolicy || {};

  const minK = Math.max(0, Math.min(Number(prefPatch.salaryExpectation?.minK ?? prev.preferences.salaryExpectation.minK) || 0, 500));
  const idealK = Math.max(minK, Math.min(Number(prefPatch.salaryExpectation?.idealK ?? prev.preferences.salaryExpectation.idealK) || minK, 500));

  const next = {
    version: 1,
    resumeSummary: patch.syncFromResume ? parseResumeSummary(opts) : prev.resumeSummary,
    preferences: {
      targetCities: cleanList(prefPatch.targetCities, prev.preferences.targetCities),
      acceptRelocation: prefPatch.acceptRelocation === undefined ? prev.preferences.acceptRelocation : (prefPatch.acceptRelocation === null ? null : Boolean(prefPatch.acceptRelocation)),
      acceptBusinessTravel: prefPatch.acceptBusinessTravel === undefined ? prev.preferences.acceptBusinessTravel : (prefPatch.acceptBusinessTravel === null ? null : Boolean(prefPatch.acceptBusinessTravel)),
      currentStatus: prefPatch.currentStatus !== undefined ? String(prefPatch.currentStatus).trim() : prev.preferences.currentStatus,
      noticePeriod: prefPatch.noticePeriod !== undefined ? String(prefPatch.noticePeriod).trim() : prev.preferences.noticePeriod,
      salaryExpectation: {
        minK,
        idealK,
        note: prefPatch.salaryExpectation?.note !== undefined ? String(prefPatch.salaryExpectation.note).trim() : prev.preferences.salaryExpectation.note,
      },
      workScheduleRule: prefPatch.workScheduleRule !== undefined ? String(prefPatch.workScheduleRule).trim() : prev.preferences.workScheduleRule,
      preferredRoles: cleanList(prefPatch.preferredRoles, prev.preferences.preferredRoles),
    },
    communicationPolicy: {
      refuseWechat: polPatch.refuseWechat === undefined ? prev.communicationPolicy.refuseWechat : Boolean(polPatch.refuseWechat),
      wechatRefusalTemplate: polPatch.wechatRefusalTemplate !== undefined ? (String(polPatch.wechatRefusalTemplate).trim() || defaultCommunicationPolicy().wechatRefusalTemplate) : prev.communicationPolicy.wechatRefusalTemplate,
      resumeRevisionPolicy: ['evaluate', 'refuse_all'].includes(polPatch.resumeRevisionPolicy) ? polPatch.resumeRevisionPolicy : prev.communicationPolicy.resumeRevisionPolicy,
      greetingAskBasics: polPatch.greetingAskBasics === undefined ? prev.communicationPolicy.greetingAskBasics : Boolean(polPatch.greetingAskBasics),
      maxAutoFollowupRounds: Math.max(1, Math.min(Number(polPatch.maxAutoFollowupRounds ?? prev.communicationPolicy.maxAutoFollowupRounds) || 4, 8)),
      autoSendResumeOnAsk: polPatch.autoSendResumeOnAsk === undefined ? prev.communicationPolicy.autoSendResumeOnAsk : Boolean(polPatch.autoSendResumeOnAsk),
    },
    customNotes: patch.customNotes !== undefined ? String(patch.customNotes).trim() : prev.customNotes,
    updatedAt: new Date().toISOString(),
  };
  next.missingFields = computeMissingFields(next);
  writeJsonAtomic(dossierPath, next);
  return next;
}

/** 基于个人档案与岗位特征生成开场白，默认礼貌询问办公地点/作息/薪资基础信息 */
function buildGreetingWithBasics(job, dossier = loadDossier({ createIfMissing: false, ensureProfile: false }), resumeVariant = 'default') {
  const title = String(job?.title || '目标岗位').trim();
  const isAi = resumeVariant === 'ai';
  const summary = dossier?.resumeSummary || {};
  const headline = String(summary.headline || '').trim();
  const topHighlight = Array.isArray(summary.highlights) && summary.highlights[0] ? String(summary.highlights[0]).trim() : '';
  const positioning = String(summary.positioning || '').trim();

  let core;
  if (headline || topHighlight || positioning) {
    const pieces = [];
    if (headline) pieces.push(headline.replace(/[。！!]+$/, ''));
    if (topHighlight && !headline.includes(topHighlight)) pieces.push(topHighlight.replace(/[。！!]+$/, ''));
    if (!pieces.length && positioning) pieces.push(positioning.replace(/[。！!]+$/, ''));
    const aiNote = isAi ? '，同时具备 AI 自动化工作流落地提效经验' : '';
    core = `您好，关注到贵司「${title}」机会。我目前是${pieces.join('；')}${aiNote}。`;
  } else {
    core = isAi
      ? `您好，关注到贵司「${title}」机会。我有多年跨渠道业务运营与团队管理经验，注重数据驱动与 AI 自动化工作流提效落地。`
      : `您好，关注到贵司「${title}」岗位。我有多年业务运营与团队管理经验，熟悉全链路增长与预算损益拆解，希望能进一步交流。`;
  }
  const askBasics = dossier?.communicationPolicy?.greetingAskBasics !== false
    ? '如方便，想先了解下具体办公地点、日常作息（是否双休）以及大概的薪资结构？期待进一步交流！'
    : '希望能有机会进一步交流。';
  return `${core}${askBasics}`;
}

module.exports = {
  DEFAULT_DOSSIER_PATH,
  DEFAULT_PROFILE_PATH,
  parseResumeSummary,
  loadDossier,
  saveDossier,
  ensureCandidateProfileFile,
  computeMissingFields,
  buildGreetingWithBasics,
  defaultPreferences,
  defaultCommunicationPolicy,
};
