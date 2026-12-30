/**
 * @desc BOSS直聘职位列表：搜索页地址、被动截获的职位列表接口判定、职位归一化与登录/风控页面识别（只读）
 * @usage const boss = require('./platforms/boss.cjs')
 * @keywords BOSS直聘 职位 搜索 爬虫 只读
 */
'use strict';

const NAME = 'boss';
const LABEL = 'BOSS直聘';
const PROFILE = 'job_boss';
const HOME_URL = 'https://www.zhipin.com/';
const LOGIN_URL = 'https://www.zhipin.com/web/user/?ka=header-login';

// BOSS 常用城市代码（来自 BOSS 官方 cityGroup.json）；其余城市可用 --boss-city=<代码> 直接传入
const CITY_CODES = {
  全国: '100010000',
  北京: '101010100',
  上海: '101020100',
  天津: '101030100',
  重庆: '101040100',
  广州: '101280100',
  深圳: '101280600',
  佛山: '101280800',
  东莞: '101281600',
  珠海: '101280700',
  中山: '101281700',
  惠州: '101280300',
  杭州: '101210100',
  宁波: '101210400',
  南京: '101190100',
  苏州: '101190400',
  无锡: '101190200',
  合肥: '101220100',
  福州: '101230100',
  厦门: '101230200',
  成都: '101270100',
  武汉: '101200100',
  长沙: '101250100',
  青岛: '101120200',
  西安: '101110100',
  郑州: '101180100',
};

function cityCode(city) {
  const cleaned = String(city || '').trim().replace(/市$/, '');
  if (!cleaned) return CITY_CODES.全国;
  if (/^\d+$/.test(cleaned)) return cleaned;
  return CITY_CODES[cleaned] || null;
}

function searchUrl({ keyword, city }) {
  const params = new URLSearchParams({ query: keyword });
  const code = cityCode(city);
  if (code) params.set('city', code);
  return `https://www.zhipin.com/web/geek/jobs?${params.toString()}`;
}

// 新旧版列表接口都兼容；只读页面自己发出的请求，不自行构造带签名的请求
function isSearchResponse(url) {
  return /zhipin\.com\/wapi\/zpgeek\/(search\/joblist|pc\/recommend\/job\/list|search\/jobs)[^/]*\.json/.test(url);
}

function extractCards(json) {
  const list = json && json.zpData && (json.zpData.jobList || json.zpData.list);
  return Array.isArray(list) ? list : [];
}

function hasMore(json) {
  return Boolean(json && json.zpData && json.zpData.hasMore);
}

function normalizeCard(item, ctx = {}) {
  const jobId = item.encryptJobId || item.jobId || '';
  const bossTitle = item.bossTitle || '';
  return {
    platform: NAME,
    jobId: String(jobId),
    title: item.jobName || '',
    company: item.brandName || '',
    companyFullName: item.companyName || '',
    industry: item.brandIndustry || '',
    scale: item.brandScaleName || '',
    stage: item.brandStageName || '',
    city: item.cityName || '',
    district: [item.areaDistrict, item.businessDistrict].filter(Boolean).join('-'),
    salary: item.salaryDesc || '',
    experience: item.jobExperience || '',
    degree: item.jobDegree || '',
    tags: Array.from(new Set([...(item.skills || []), ...(item.jobLabels || []), ...(item.welfareList || [])].map(String).filter(Boolean))),
    recruiterName: item.bossName || '',
    recruiterTitle: bossTitle,
    recruiterType: /猎头|顾问/.test(bossTitle) || item.proxyJob ? 'headhunter' : 'company',
    url: jobId ? `https://www.zhipin.com/job_detail/${jobId}.html` : '',
    publishTime: '',
    keyword: ctx.keyword || '',
    raw: item,
  };
}

/** 页面状态：security.html 是平台自动校验页（一般几秒内自动通过），停留过久或出现滑块/验证页才算 challenge */
function detectState(url, title = '') {
  if (/\/web\/user\/(\?|$)|passport\/zp\/login|\/web\/user\/\?from=passport/i.test(url) || /注册登录/.test(title)) return 'need_login';
  if (/verify-slider|\/web\/user\/safe|captcha/i.test(url) || /验证|安全验证/.test(title)) return 'challenge';
  if (/passport\/zp\/security\.html/i.test(url)) return 'checking';
  return 'ok';
}

async function isLoggedIn(page) {
  try {
    const res = await page.evaluate(async () => {
      const r = await fetch('/wapi/zpuser/wap/getUserInfo.json', { credentials: 'include' });
      return r.json();
    });
    return res && res.code === 0;
  } catch (_) {
    return false;
  }
}

async function extractDescription(page) {
  return page.evaluate(() => {
    const el = document.querySelector('.job-sec-text, .job-detail-section .text, [class*="job-sec-text"]');
    return el ? (el.innerText || '').trim() : '';
  }).catch(() => '');
}

module.exports = {
  NAME, LABEL, PROFILE, HOME_URL, LOGIN_URL, CITY_CODES,
  cityCode, searchUrl, isSearchResponse, extractCards, hasMore, normalizeCard, detectState, isLoggedIn, extractDescription,
  pagingMode: 'scroll',
  requiresLogin: true,
};
