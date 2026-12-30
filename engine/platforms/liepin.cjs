/**
 * @desc 猎聘职位列表：搜索页地址、被动截获的搜索接口判定、职位卡片归一化与页面状态识别（只读）
 * @usage const liepin = require('./platforms/liepin.cjs')
 * @keywords 猎聘 职位 搜索 爬虫 只读
 */
'use strict';

const NAME = 'liepin';
const LABEL = '猎聘';
const PROFILE = 'job_liepin';
const HOME_URL = 'https://www.liepin.com/';
const LOGIN_URL = 'https://www.liepin.com/';
const PAGE_SIZE = 40;

// 猎聘地区代码（dq）。未列出的城市可用 --liepin-city=<代码> 直接传入
const CITY_CODES = {
  全国: '410',
  北京: '010',
  上海: '020',
  天津: '030',
  重庆: '040',
  广州: '050020',
  深圳: '050090',
  佛山: '050050',
  东莞: '050040',
  珠海: '050140',
  中山: '050130',
  惠州: '050060',
  杭州: '070020',
  宁波: '070030',
  南京: '060020',
  苏州: '060080',
  无锡: '060100',
  合肥: '080020',
  福州: '090020',
  厦门: '090040',
  成都: '280020',
  武汉: '170020',
  长沙: '180020',
  青岛: '250070',
  西安: '270020',
  郑州: '150020',
};

function cityCode(city) {
  const cleaned = String(city || '').trim().replace(/市$/, '');
  if (!cleaned) return CITY_CODES.全国;
  if (/^\d+$/.test(cleaned)) return cleaned;
  return CITY_CODES[cleaned] || null;
}

function searchUrl({ keyword, city, page = 0 }) {
  const code = cityCode(city);
  const params = new URLSearchParams({ key: keyword, currentPage: String(page), pageSize: String(PAGE_SIZE) });
  if (code) {
    params.set('city', code);
    params.set('dq', code);
  }
  return `https://www.liepin.com/zhaopin/?${params.toString()}`;
}

function isSearchResponse(url) {
  return /api-c\.liepin\.com\/api\/com\.liepin\.searchfront4c\.pc-search-job(\?|$)/.test(url);
}

function extractCards(json) {
  const list = json && json.data && json.data.data && json.data.data.jobCardList;
  return Array.isArray(list) ? list : [];
}

function normalizeCard(card, ctx = {}) {
  const job = card.job || {};
  const comp = card.comp || {};
  const rec = card.recruiter || {};
  const dq = String(job.dq || '');
  const [city, district] = dq.split('-');
  return {
    platform: NAME,
    jobId: String(job.jobId || ''),
    title: job.title || '',
    company: comp.compName || '',
    companyFullName: '',
    industry: comp.compIndustry || '',
    scale: comp.compScale || '',
    stage: comp.compStage || '',
    city: city || '',
    district: district || '',
    salary: job.salary || '',
    experience: job.requireWorkYears || '',
    degree: job.requireEduLevel || '',
    tags: Array.isArray(job.labels) ? job.labels.map(String) : [],
    recruiterName: rec.recruiterName || '',
    recruiterTitle: rec.recruiterTitle || '',
    recruiterType: /猎头/.test(rec.recruiterTitle || '') ? 'headhunter' : 'company',
    url: job.link || '',
    publishTime: formatRefreshTime(job.refreshTime),
    keyword: ctx.keyword || '',
    raw: card,
  };
}

function formatRefreshTime(t) {
  const s = String(t || '');
  if (!/^\d{14}$/.test(s)) return s;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
}

/** 页面状态：ok / need_login / challenge（验证码、风控）。猎聘搜索无需登录。 */
function detectState(url, title = '') {
  if (/captcha|verify|safe\/check|security/i.test(url) || /验证|安全检测/.test(title)) return 'challenge';
  return 'ok';
}

async function isLoggedIn(page) {
  try {
    const cookies = await page.context().cookies('https://www.liepin.com');
    return cookies.some((c) => /^(lt_auth|user_roles|UniqueKey)$/i.test(c.name) && c.value);
  } catch (_) {
    return false;
  }
}

function hasMore(json) {
  const pag = json && json.data && json.data.pagination;
  if (!pag || typeof pag.currentPage !== 'number' || typeof pag.totalPage !== 'number') return true;
  return pag.currentPage + 1 < pag.totalPage;
}

async function extractDescription(page) {
  return page.evaluate(() => {
    const el = document.querySelector('dd[data-selector="job-intro-content"], .job-intro-container dd, .job-intro-container, .paragraph-box, [class*="job-intro"]');
    const text = el ? (el.innerText || '').trim() : '';
    return text.replace(/^职位介绍\s*\n?/, '').trim();
  }).catch(() => '');
}

module.exports = {
  NAME, LABEL, PROFILE, HOME_URL, LOGIN_URL, PAGE_SIZE, CITY_CODES,
  cityCode, searchUrl, isSearchResponse, extractCards, hasMore, normalizeCard, detectState, isLoggedIn, extractDescription,
  pagingMode: 'scroll',
  requiresLogin: false,
};
