/**
 * @desc 求职屏蔽名单：读取本地屏蔽公司清单，按全称/简称关键词判断职位是否属于需要回避的公司，并标记隐藏公司名的职位
 * @usage const { loadBlocklist, evaluateCompany } = require('./blocklist.cjs')
 * @keywords 求职 屏蔽公司 现雇主 回避 猎头隐藏公司
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { DATA_DIR } = require('./config.cjs');
const BLOCKLIST_PATH = path.join(DATA_DIR, 'job_blocklist.json');
const EXAMPLE_PATH = path.join(DATA_DIR, 'job_blocklist.example.json');

// 猎头/企业常用的隐藏公司名写法：这类职位无法确认是否为屏蔽公司，只能人工复核
const HIDDEN_COMPANY_RE = /^(某|一家|知名|国内知名|保密|匿名)|某.{0,12}(公司|集团|企业|品牌)|(公司|企业)保密/;

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s·・\-_()（）【】\[\]]/g, '')
    .replace(/(股份)?有限(责任)?公司$/, '');
}

function loadBlocklist(filePath) {
  const target = filePath || (fs.existsSync(BLOCKLIST_PATH) ? BLOCKLIST_PATH : EXAMPLE_PATH);
  if (!fs.existsSync(target)) return { source: null, companies: [], reviewIndustries: [] };
  const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
  const companies = (raw.companies || [])
    .map((c) => (typeof c === 'string' ? { name: c } : c))
    .filter((c) => c && c.name)
    .map((c) => ({ name: c.name, reason: c.reason || '屏蔽名单', key: normalize(c.name) }))
    .filter((c) => c.key.length >= 2);
  return { source: target, companies, reviewIndustries: raw.reviewIndustries || [] };
}

/**
 * 返回 { blocked, blockReason, riskFlags }。
 * blocked：命中屏蔽名单，后续任何投递流程都必须跳过。
 * riskFlags：hidden_company（公司名被隐藏，无法排除是屏蔽公司）等需要人工复核的提示。
 */
function evaluateCompany(job, blocklist) {
  const names = [job.company, job.companyFullName].filter(Boolean);
  const normalized = names.map(normalize);
  for (const entry of blocklist.companies) {
    if (normalized.some((n) => n.includes(entry.key))) {
      return { blocked: true, blockReason: `${entry.reason}：${entry.name}`, riskFlags: [] };
    }
  }
  const riskFlags = [];
  if (!names.length || names.some((n) => HIDDEN_COMPANY_RE.test(n))) {
    riskFlags.push('hidden_company');
    const industry = String(job.industry || '');
    if (blocklist.reviewIndustries.some((kw) => industry.includes(kw))) riskFlags.push('hidden_company_same_industry');
  }
  return { blocked: false, blockReason: '', riskFlags };
}

module.exports = { loadBlocklist, evaluateCompany, normalize, BLOCKLIST_PATH, EXAMPLE_PATH, HIDDEN_COMPANY_RE };
