/**
 * @desc HR 消息监控 + AI 自动沟通二筛 + 约面触发引擎：复用 job_crawler.cjs 的 withPlatformSession/openPage，默认 Dry-run 仅同步消息并生成 AI 草稿，--live=1 真实发送
 * @usage node engine/job_messenger.cjs --platforms=boss,liepin --live=0
 * @keywords 求职 HR消息 AI二筛 自动沟通 约面日程 dry-run
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { GLOBAL_OUTPUT_DIR, DATA_DIR } = require('./config.cjs');
const { acquireRunLock, releaseRunLock } = require('./run_lock.cjs');
const aiClient = require('./ai_client.cjs');
const { parseArgs, splitList, withPlatformSession, settle, traceLog, emitProgress, PLATFORMS } = require('./job_crawler.cjs');
const { parseSalaryRange } = require('./job_matcher.cjs');
const store = require('./job_store.cjs');

const DEFAULT_RULES_PATH = path.join(DATA_DIR, 'screening_rules.json');
const LOCK_FILE = path.join(GLOBAL_OUTPUT_DIR, 'locks', 'job_search_messenger.lock');

const DEFAULT_SCREENING_RULES = {
  _说明: 'HR 自动沟通二筛规则配置：定义必问维度、硬性淘汰底线和可约面试时段偏好。',
  requiredDimensions: [
    { key: 'location', label: '具体工作地点', question: '请问具体的办公地点在哪里？' },
    { key: 'schedule', label: '工作时间与作息', question: '请问团队日常工作时间和作息安排是怎样的（是否双休）？' },
    { key: 'salary', label: '薪资结构', question: '请问该岗位的薪资范围和年终/绩效结构大概是怎样的？' },
    { key: 'benefits', label: '福利待遇', question: '五险一金和福利待遇方便简单介绍一下吗？' },
    { key: 'responsibilities', label: '核心工作内容', question: '这个岗位入职后前半年最核心的业务目标和团队规模是怎样的？' },
  ],
  redLines: ['单休', '大小周', '996', '无底薪', '纯提成', '不买社保'],
  minMonthlySalaryK: 25,
  preferredInterviewSlots: [
    '工作日 19:00-21:00（优先线上视频）',
    '周六 10:00-12:00 / 14:00-17:00',
  ],
  refuseWechat: true,
  wechatRefusalTemplate: '不好意思，目前不太方便加微信，我们直接在这里沟通岗位详情和后续安排就好。',
  resumeRevisionPolicy: 'evaluate',
  unreasonableRevisionKeywords: ['造假', '虚构', '编造', '写高', '改学历', '改年龄', '假项目', '挂靠', '包装成', '随便编', '抹掉空白', '改工作时间'],
  reasonableRevisionKeywords: ['补充数据', '量化', '突出', '细化', '项目细节', '英文版', 'pdf', 'word', '版本', '精简', '针对岗位', '补充说明'],
  maxAutoFollowupRounds: 4,
  useAiGateway: false,
};

const PLATFORM_CHAT_URLS = {
  boss: 'https://www.zhipin.com/web/geek/chat',
  liepin: 'https://c.liepin.com/',
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function shanghaiDate(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(d);
}

function runIdOf(d = new Date()) {
  const t = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
    .format(d).replace(/:/g, '');
  return `${shanghaiDate(d).replace(/-/g, '')}_${t}`;
}

function loadScreeningRules(rulesPath = DEFAULT_RULES_PATH) {
  try {
    if (!fs.existsSync(rulesPath)) {
      fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
      fs.writeFileSync(rulesPath, JSON.stringify(DEFAULT_SCREENING_RULES, null, 2) + '\n', 'utf8');
      return { ...DEFAULT_SCREENING_RULES };
    }
    const raw = JSON.parse(fs.readFileSync(rulesPath, 'utf8'));
    return {
      ...DEFAULT_SCREENING_RULES,
      ...(raw || {}),
      requiredDimensions: Array.isArray(raw?.requiredDimensions) && raw.requiredDimensions.length
        ? raw.requiredDimensions
        : DEFAULT_SCREENING_RULES.requiredDimensions,
      redLines: Array.isArray(raw?.redLines) ? raw.redLines : DEFAULT_SCREENING_RULES.redLines,
      preferredInterviewSlots: Array.isArray(raw?.preferredInterviewSlots)
        ? raw.preferredInterviewSlots
        : DEFAULT_SCREENING_RULES.preferredInterviewSlots,
      refuseWechat: raw?.refuseWechat === undefined ? DEFAULT_SCREENING_RULES.refuseWechat : Boolean(raw.refuseWechat),
      wechatRefusalTemplate: String(raw?.wechatRefusalTemplate || DEFAULT_SCREENING_RULES.wechatRefusalTemplate),
      resumeRevisionPolicy: ['evaluate', 'refuse_all'].includes(raw?.resumeRevisionPolicy) ? raw.resumeRevisionPolicy : DEFAULT_SCREENING_RULES.resumeRevisionPolicy,
      unreasonableRevisionKeywords: Array.isArray(raw?.unreasonableRevisionKeywords) ? raw.unreasonableRevisionKeywords : DEFAULT_SCREENING_RULES.unreasonableRevisionKeywords,
      reasonableRevisionKeywords: Array.isArray(raw?.reasonableRevisionKeywords) ? raw.reasonableRevisionKeywords : DEFAULT_SCREENING_RULES.reasonableRevisionKeywords,
      maxAutoFollowupRounds: Math.max(1, Math.min(Number(raw?.maxAutoFollowupRounds ?? DEFAULT_SCREENING_RULES.maxAutoFollowupRounds) || 4, 8)),
    };
  } catch (_) {
    return { ...DEFAULT_SCREENING_RULES };
  }
}

function saveScreeningRules(patch, rulesPath = DEFAULT_RULES_PATH) {
  const prev = loadScreeningRules(rulesPath);
  const next = {
    ...prev,
    ...(patch || {}),
    minMonthlySalaryK: Math.max(0, Number(patch?.minMonthlySalaryK ?? prev.minMonthlySalaryK) || 0),
    redLines: Array.isArray(patch?.redLines)
      ? patch.redLines.map((s) => String(s || '').trim()).filter(Boolean)
      : prev.redLines,
    preferredInterviewSlots: Array.isArray(patch?.preferredInterviewSlots)
      ? patch.preferredInterviewSlots.map((s) => String(s || '').trim()).filter(Boolean)
      : prev.preferredInterviewSlots,
    refuseWechat: patch?.refuseWechat === undefined ? prev.refuseWechat : Boolean(patch.refuseWechat),
    wechatRefusalTemplate: patch?.wechatRefusalTemplate !== undefined ? (String(patch.wechatRefusalTemplate).trim() || DEFAULT_SCREENING_RULES.wechatRefusalTemplate) : prev.wechatRefusalTemplate,
    resumeRevisionPolicy: ['evaluate', 'refuse_all'].includes(patch?.resumeRevisionPolicy) ? patch.resumeRevisionPolicy : prev.resumeRevisionPolicy,
    unreasonableRevisionKeywords: Array.isArray(patch?.unreasonableRevisionKeywords)
      ? patch.unreasonableRevisionKeywords.map((s) => String(s || '').trim()).filter(Boolean)
      : prev.unreasonableRevisionKeywords,
    reasonableRevisionKeywords: Array.isArray(patch?.reasonableRevisionKeywords)
      ? patch.reasonableRevisionKeywords.map((s) => String(s || '').trim()).filter(Boolean)
      : prev.reasonableRevisionKeywords,
    maxAutoFollowupRounds: Math.max(1, Math.min(Number(patch?.maxAutoFollowupRounds ?? prev.maxAutoFollowupRounds) || 4, 8)),
  };
  fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
  const tmp = `${rulesPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, rulesPath);
  return next;
}

/** 从 HR 聊天内容中规则提取结构化字段（地点、作息、薪资、福利、核心工作内容） */
function extractStructuredInfo(text, existing = {}) {
  const t = String(text || '');
  const info = { ...(existing || {}) };

  // 1. 地点
  const locMatch = t.match(/(?:办公地点|工作地点|地址|在|位于)[：:是为]?\s*([^\n，,。；;]{2,28}(?:区|路|大厦|园区|中心|广场|科技园|产业园|市|镇|街|号))/)
    || t.match(/([\u4e00-\u9fa5]{2,4}(?:天河|海珠|越秀|番禺|南山|福田|宝安|滨江|余杭|西湖|浦东|徐汇|静安|朝阳|海淀|高新)[^\n，,。；;]{0,16})/);
  if (locMatch) info.location = locMatch[1].trim();

  // 2. 作息
  const schedHits = [];
  if (/周末双休|双休/.test(t)) schedHits.push('双休');
  if (/大小周/.test(t)) schedHits.push('大小周');
  if (/单休/.test(t)) schedHits.push('单休');
  if (/996/.test(t)) schedHits.push('996');
  if (/弹性|不打卡|少加班|不加班/.test(t)) schedHits.push('弹性/少加班');
  const timeMatch = t.match(/(\d{1,2}[:：点]\d{0,2}\s*[-~到至]\s*\d{1,2}[:：点]\d{0,2}|早[八九十]晚[五六七八])/);
  if (timeMatch) schedHits.push(timeMatch[1]);
  if (schedHits.length) info.schedule = Array.from(new Set(schedHits)).join(' · ');

  // 3. 薪资
  const salMatch = t.match(/(\d+(?:\.\d+)?\s*[-~至]\s*\d+(?:\.\d+)?\s*[kK千万](?:\s*[·*×x]\s*\d+\s*薪)?)/);
  if (salMatch) info.salary = salMatch[1].replace(/\s+/g, '');

  // 4. 福利
  const benTokens = ['五险一金', '六险一金', '全额公积金', '年终奖', '餐补', '房补', '交通补贴', '带薪年假', '股票', '期权', '体检', '绩效奖金', '底薪加提成']
    .filter((k) => t.includes(k));
  if (benTokens.length) {
    const prevBen = info.benefits ? info.benefits.split('、') : [];
    info.benefits = Array.from(new Set([...prevBen, ...benTokens])).join('、');
  }

  // 5. 核心工作内容
  const respMatch = t.match(/(?:主要负责|核心职责|工作内容|岗位职责|负责)[：:是为]?\s*([^\n。；;]{8,80})/);
  if (respMatch) info.responsibilities = respMatch[1].trim();

  return info;
}

/** 对照 screening_rules 检查是否命中硬性淘汰底线 */
function evaluateRedLines(fullHrText, extracted, rules) {
  const t = String(fullHrText || '');
  for (const kw of rules.redLines || []) {
    if (kw && t.includes(kw)) {
      return `命中底线关键词：${kw}`;
    }
  }
  const minK = Number(rules.minMonthlySalaryK || 0);
  if (minK > 0 && extracted.salary) {
    const parsed = parseSalaryRange(extracted.salary);
    if (parsed && parsed.highK < minK) {
      return `薪资上限 ${parsed.highK}K 低于底线 ${minK}K`;
    }
  }
  return '';
}

/** 识别 HR 是否提出约面，并提取候选时段与面试形式 */
function detectInterviewInvite(text, rules) {
  const t = String(text || '');
  const invited = /面试|约个时间|约面|视频聊|线上聊|电话沟通|来公司聊|安排一面|发个简历|约一下/.test(t);
  if (!invited) return null;
  const format = /线下|来公司|到司|现场/.test(t) ? 'onsite' : 'online';
  const timeMatches = t.match(/(?:今天|明天|后天|本周[一二三四五六日天]|下周[一二三四五六日天]|周[一二三四五六日天]|\d{1,2}月\d{1,2}日?)\s*(?:上午|下午|晚上)?\s*\d{1,2}[:：点]?\d{0,2}/g) || [];
  const proposedTimes = timeMatches.length
    ? Array.from(new Set(timeMatches.map((s) => s.trim())))
    : (rules.preferredInterviewSlots || []);
  return { format, proposedTimes };
}

/** 识别 HR 是否要求加微信 */
function detectWechatRequest(text) {
  const t = String(text || '');
  return /(?:加|留|给|发|换)(?:个|一下|我)?(?:微信|微信号|vx|wx|V信|威信)|(?:微信号|vx|wx)\s*(?:多少|发我|发一下|留一下)|加(?:您|你)?[vV](?![a-zA-Z])/.test(t);
}

/** 识别 HR 是否索要简历 */
function detectResumeRequest(text) {
  const t = String(text || '');
  return /(?:发|传|给|看|提供)(?:个|份|一下|我)?(?:附件)?简历|简历(?:发|传|发给|发我|看看)/.test(t)
    && !/(?:改|修改|调整|优化|重写|补充|完善)(?:一下)?简历/.test(t);
}

/** 评估 HR 提出的修改简历要求是否合理 */
function evaluateResumeRevisionRequest(text, rules = DEFAULT_SCREENING_RULES) {
  const t = String(text || '');
  const unreasonable = rules.unreasonableRevisionKeywords || DEFAULT_SCREENING_RULES.unreasonableRevisionKeywords;
  for (const kw of unreasonable) {
    if (kw && t.toLowerCase().includes(String(kw).toLowerCase())) {
      return { requested: true, verdict: 'unreasonable', reason: `涉及不合理/不实修改：${kw}` };
    }
  }
  const asked = /(?:改|修改|调整|优化|重写|完善|包装|重新做)(?:一下|个|份)?(?:你的|您)?简历|简历(?:里|上)?(?:改|写高|包装|虚构|补充|细化|调整|删掉|去掉|加一下)|(?:简历).{0,16}(?:补充|细化|量化|突出|针对岗位|修改|调整|优化|精简|重新发)|(?:针对岗位|补充数据|量化项目).{0,12}(?:发一下|再发|发我)/.test(t);
  if (!asked) return { requested: false, verdict: 'none', reason: '' };

  if (rules.resumeRevisionPolicy === 'refuse_all') {
    return { requested: true, verdict: 'unreasonable', reason: '个人策略已设为拒绝外部改简历要求' };
  }
  const reasonable = rules.reasonableRevisionKeywords || DEFAULT_SCREENING_RULES.reasonableRevisionKeywords;
  for (const kw of reasonable) {
    if (kw && t.toLowerCase().includes(String(kw).toLowerCase())) {
      return { requested: true, verdict: 'reasonable', reason: `属于合理补充/格式需求：${kw}` };
    }
  }
  return { requested: true, verdict: 'needs_review', reason: '对方提出修改简历要求，需人工判断是否合理' };
}

/** 计算会话动态业务标签 */
function computeConversationTags({ existingTags = [], extracted = {}, rules = DEFAULT_SCREENING_RULES, redLineHit = '', wechatHit = false, resumeReq = false, revisionEval = null, invite = null, status = '', resumeSentAt = '' }) {
  const tags = new Set((existingTags || []).filter((t) => t !== '已打招呼待回复' && t !== '命中底线淘汰'));
  if (redLineHit) {
    tags.add('命中底线淘汰');
    tags.delete('高价值跟进');
    return Array.from(tags);
  }
  const minK = Number(rules.minMonthlySalaryK || 0);
  if (extracted.salary) {
    const parsed = parseSalaryRange(extracted.salary);
    if (parsed && (!minK || parsed.highK >= minK)) tags.add('薪资达标');
  }
  if (extracted.schedule && /双休/.test(extracted.schedule)) tags.add('双休确认');
  if (wechatHit && rules.refuseWechat !== false) tags.add('要求加微信-已拒');
  if (revisionEval?.requested) {
    if (revisionEval.verdict === 'unreasonable') tags.add('要求改简历-无理已拒');
    else tags.add('要求改简历-合理待审');
  }
  if (resumeSentAt) {
    tags.delete('待发简历');
    tags.add('已发简历');
  } else if (resumeReq) {
    tags.add('待发简历');
  }
  if (invite || status === 'interview_ready') {
    tags.add('已邀约面');
    tags.add('高价值跟进');
  } else if (extracted.salary && extracted.schedule && /双休/.test(extracted.schedule)) {
    tags.add('高价值跟进');
  }
  return Array.from(tags);
}

/** 可选调用 OpenAI 兼容 LLM 润色回复（未配置或不可用时静默回退规则话术） */
async function tryAiPolishReply({ conversation, hrText, draftReply, decision, useAi }) {
  if (!useAi || !aiClient.isConfigured()) return draftReply;
  try {
    const res = await aiClient.chat({
      messages: [
        { role: 'system', content: '你是一名资深求职者的专业沟通助手。请把草稿润色成简短、礼貌、自然、像真人的中文回复（不超过110字），严禁答应加微信或虚构经历。' },
        { role: 'user', content: `岗位：${conversation.jobTitle}（${conversation.company}）\nHR最新消息：${hrText}\n决策：${decision}\n回复草稿：${draftReply}` },
      ],
      timeoutMs: 12000,
    });
    const text = String(res?.content || res?.text || '').trim();
    return text.length >= 10 && text.length <= 240 ? text : draftReply;
  } catch (_) {
    return draftReply;
  }
}

/** 核心多轮二筛决策器：提取结构化信息 -> 判定底线/加微信/改简历/索要简历 -> 生成追问或触发约面 -> 更新标签与数据库 */
async function analyzeAndProcessConversation({ db, conversationId, rules = loadScreeningRules(), useAi = false, live = false, now = new Date().toISOString() }) {
  const conv = store.getConversation(db, conversationId);
  if (!conv) throw new Error(`找不到会话 ${conversationId}`);
  const messages = store.listMessages(db, conv.id);
  const hrMsgs = messages.filter((m) => m.sender === 'hr');
  if (!hrMsgs.length) {
    return { conversation: conv, decision: 'no_hr_message', reply: null, interview: null };
  }

  const allHrText = hrMsgs.map((m) => m.content).join('\n');
  const latestHrText = hrMsgs[hrMsgs.length - 1].content;
  const extracted = extractStructuredInfo(allHrText, conv.extractedInfo);
  const redLineHit = evaluateRedLines(allHrText, extracted, rules);
  const wechatHit = detectWechatRequest(latestHrText) || detectWechatRequest(allHrText);
  const resumeReq = detectResumeRequest(latestHrText);
  const revisionEval = evaluateResumeRevisionRequest(latestHrText, rules);
  const invite = detectInterviewInvite(latestHrText, rules) || detectInterviewInvite(allHrText, rules);
  const wechatPrefix = (wechatHit && rules.refuseWechat !== false)
    ? `${rules.wechatRefusalTemplate || DEFAULT_SCREENING_RULES.wechatRefusalTemplate}`
    : '';
  const resumeAck = resumeReq ? '附件简历我随后直接在本平台内发给您参考。' : '';

  // 1. 命中硬性底线 -> 标记淘汰
  if (redLineHit) {
    const baseReply = `感谢您的详细介绍和坦诚沟通，目前我的求职期望与贵司该岗位在作息/薪资方面略有差异，这次就不耽误您时间了，祝您早日招到合适人选！`;
    const replyText = await tryAiPolishReply({ conversation: conv, hrText: latestHrText, draftReply: baseReply, decision: 'screened_out', useAi });
    const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, redLineHit, wechatHit, resumeReq, revisionEval, status: 'screened_out', resumeSentAt: conv.resumeSentAt });
    const updated = store.updateConversation(db, conv.id, {
      status: 'screened_out',
      extractedInfo: extracted,
      redLineHit,
      tags,
      pendingAction: '',
      unreadCount: 0,
    });
    const msg = store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'ai',
      content: replyText,
      isDraft: !live,
      sentAt: now,
    });
    return { conversation: updated, decision: 'screened_out', redLineHit, wechatHit, revisionEval, reply: msg, interview: null };
  }

  // 2. 无理/不实改简历要求 -> 直接拒绝并淘汰
  if (revisionEval.requested && revisionEval.verdict === 'unreasonable') {
    const baseReply = `不好意思，我一贯坚持履历内容真实客观，不接受虚构或不合理的简历修改要求。感谢沟通，这次就不继续推进了。`;
    const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, wechatHit, resumeReq, revisionEval, status: 'screened_out', resumeSentAt: conv.resumeSentAt });
    const updated = store.updateConversation(db, conv.id, {
      status: 'screened_out',
      aiMode: false,
      extractedInfo: extracted,
      redLineHit: revisionEval.reason,
      tags,
      pendingAction: '',
      unreadCount: 0,
    });
    const msg = store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'ai',
      content: baseReply,
      isDraft: !live,
      sentAt: now,
    });
    return { conversation: updated, decision: 'resume_revision_rejected', redLineHit: revisionEval.reason, wechatHit, revisionEval, reply: msg, interview: null };
  }

  // 3. 合理或待评估改简历要求 -> 暂停自动回复，转人工决定
  if (revisionEval.requested) {
    const baseReply = [wechatPrefix, `收到您关于简历补充/调整的建议（${revisionEval.reason}），我评估一下合理性后如有合适版本再通过本平台发给您。`].filter(Boolean).join(' ');
    const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, wechatHit, resumeReq, revisionEval, status: 'human_takeover', resumeSentAt: conv.resumeSentAt });
    const updated = store.updateConversation(db, conv.id, {
      status: 'human_takeover',
      aiMode: false,
      extractedInfo: extracted,
      tags,
      pendingAction: 'review_resume_revision',
      unreadCount: 0,
    });
    const msg = store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'ai',
      content: baseReply,
      isDraft: !live,
      sentAt: now,
    });
    return { conversation: updated, decision: 'resume_revision_review', wechatHit, revisionEval, reply: msg, interview: null };
  }

  // 4. 检查缺失的必问维度
  const missingDims = (rules.requiredDimensions || []).filter((d) => !extracted[d.key]);
  const pendingAction = resumeReq && !conv.resumeSentAt ? 'need_send_resume' : (conv.pendingAction || '');

  // 5. 收到约面邀请 或 全部必问维度已核实达标 -> 进入待人工确认约面
  if (invite || missingDims.length === 0) {
    const slots = invite?.proposedTimes?.length ? invite.proposedTimes : (rules.preferredInterviewSlots || []);
    const coreReply = invite
      ? `好的，感谢安排！这个岗位与我的经验很契合，我这边方便的时间是：${slots.slice(0, 2).join(' 或 ')}，您看哪个时段方便？`
      : `了解清楚了，贵司的岗位方向、团队节奏和待遇都很契合我的预期。如方便的话，我们可以约个时间进一步面试沟通，我这边 ${slots[0] || '工作日晚上或周末'} 比较方便。`;
    const baseReply = [wechatPrefix, resumeAck, coreReply].filter(Boolean).join(' ');
    const replyText = await tryAiPolishReply({ conversation: conv, hrText: latestHrText, draftReply: baseReply, decision: 'interview_ready', useAi });
    const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, wechatHit, resumeReq, invite, status: 'interview_ready', resumeSentAt: conv.resumeSentAt });
    const updated = store.updateConversation(db, conv.id, {
      status: 'interview_ready',
      extractedInfo: extracted,
      redLineHit: '',
      tags,
      pendingAction,
      unreadCount: 0,
    });
    const interview = store.upsertInterview(db, {
      conversationId: conv.id,
      platform: conv.platform,
      jobId: conv.jobId,
      company: conv.company,
      jobTitle: conv.jobTitle,
      format: invite?.format || 'online',
      proposedTimes: slots,
      locationOrLink: extracted.location || '',
      status: 'pending_confirm',
      notes: `自动二筛通过：${Object.entries(extracted).map(([k, v]) => `${k}=${v}`).join('；')}`,
    }, now);
    const msg = store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'ai',
      content: replyText,
      isDraft: !live,
      sentAt: now,
    });
    return { conversation: updated, decision: 'interview_ready', redLineHit: '', wechatHit, resumeReq, reply: msg, interview };
  }

  // 6. 多轮追问上限保护：超过上限转人工接管
  const maxRounds = Math.max(1, Number(rules.maxAutoFollowupRounds || 4));
  const nextRound = Number(conv.followupRound || 0) + 1;
  if (nextRound > maxRounds) {
    const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, wechatHit, resumeReq, status: 'human_takeover', resumeSentAt: conv.resumeSentAt });
    tags.push('待人工接手');
    const updated = store.updateConversation(db, conv.id, {
      status: 'human_takeover',
      aiMode: false,
      extractedInfo: extracted,
      tags: Array.from(new Set(tags)),
      followupRound: nextRound,
      pendingAction: pendingAction || 'manual_followup',
      unreadCount: 0,
    });
    const msg = store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'ai',
      content: [wechatPrefix, resumeAck, `感谢您的耐心沟通，后续细节我这边会结合岗位要求再和您直接确认。`].filter(Boolean).join(' '),
      isDraft: !live,
      sentAt: now,
    });
    return { conversation: updated, decision: 'max_rounds_takeover', wechatHit, resumeReq, reply: msg, interview: null };
  }

  // 7. 信息不全 -> 挑最前面 1-2 个缺失维度继续追问
  const toAsk = missingDims.slice(0, 2);
  const askText = `为了更高效对齐，想再请教下：${toAsk.map((d, idx) => `${idx + 1}）${d.question}`).join(' ')}`;
  const baseReply = [wechatPrefix, resumeAck, wechatPrefix ? askText : `感谢回复！${askText}`].filter(Boolean).join(' ');
  const replyText = await tryAiPolishReply({ conversation: conv, hrText: latestHrText, draftReply: baseReply, decision: 'ask_followup', useAi });
  const tags = computeConversationTags({ existingTags: conv.tags, extracted, rules, wechatHit, resumeReq, status: 'active_ai', resumeSentAt: conv.resumeSentAt });
  const updated = store.updateConversation(db, conv.id, {
    status: 'active_ai',
    extractedInfo: extracted,
    redLineHit: '',
    tags,
    followupRound: nextRound,
    pendingAction,
    unreadCount: 0,
  });
  const msg = store.appendMessage(db, {
    conversationId: conv.id,
    sender: 'ai',
    content: replyText,
    isDraft: !live,
    sentAt: now,
  });
  return { conversation: updated, decision: 'ask_followup', wechatHit, resumeReq, missingDimensions: toAsk.map((d) => d.key), reply: msg, interview: null };
}

/** 解析双平台拦截到的 IM 接口载荷（严格分离 sender: 'hr' vs 'me'，方向不明的系统提示绝不误标为 HR） */
function parseImApiPayloads(payloads = [], platformName = 'liepin') {
  const contactMap = new Map();
  const messages = [];
  const seenMsgs = new Set();

  const pickArr = (body) => {
    if (!body || typeof body !== 'object') return [];
    const data = body.data || body.zpData || body.result || body;
    if (Array.isArray(data)) return data;
    for (const key of ['list', 'contacts', 'imContacts', 'items', 'messages', 'chatList', 'friendList', 'historyMsg', 'rows', 'records']) {
      if (Array.isArray(data?.[key])) return data[key];
    }
    return [];
  };

  const upsertContact = (c) => {
    const hrName = String(c.hrName || '').trim().slice(0, 32);
    const company = String(c.company || '').trim().slice(0, 60);
    if (!hrName && !company) return;
    const key = `${company}|${hrName}`;
    const prev = contactMap.get(key) || {};
    contactMap.set(key, {
      hrName: hrName || prev.hrName || '',
      hrTitle: String(c.hrTitle || prev.hrTitle || '').trim().slice(0, 40),
      company: company || prev.company || '',
      jobTitle: String(c.jobTitle || prev.jobTitle || '').trim().slice(0, 60),
      unreadCount: Math.max(Number(prev.unreadCount || 0), Number(c.unreadCount || 0) || 0),
      lastMessage: String(c.lastMessage || prev.lastMessage || '').trim().slice(0, 200),
    });
  };

  const pushMsg = (m) => {
    if (m.sender !== 'hr' && m.sender !== 'me') return;
    const content = String(m.content || '').trim().replace(/\s+/g, ' ').slice(0, 500);
    if (!content) return;
    const hrName = String(m.hrName || '').trim().slice(0, 32);
    const company = String(m.company || '').trim().slice(0, 60);
    const contactKey = `${company}|${hrName}`;
    const dedupeKey = `${contactKey}|${m.sender}|${content}`;
    if (seenMsgs.has(dedupeKey)) return;
    seenMsgs.add(dedupeKey);
    messages.push({
      contactKey,
      hrName,
      company,
      sender: m.sender,
      content,
      sentAt: m.sentAt ? String(m.sentAt) : '',
    });
  };

  for (const entry of (Array.isArray(payloads) ? payloads : [])) {
    const url = String(entry?.url || '');
    const body = entry?.body;
    if (!body || typeof body !== 'object') continue;

    if (platformName === 'liepin') {
      if (/get-contact-list|my-contact-list-ext|job-preview/i.test(url)) {
        for (const item of pickArr(body)) {
          if (!item || typeof item !== 'object') continue;
          upsertContact({
            hrName: item.name || item.nickName || item.contactName || item.bUserName || '',
            hrTitle: item.title || item.userTitle || item.bUserTitle || item.position || '',
            company: item.compName || item.companyName || item.company || '',
            jobTitle: item.jobTitle || item.dqJobTitle || item.positionName || '',
            unreadCount: item.unreadCount ?? item.unReadCount ?? item.unread ?? 0,
            lastMessage: item.lastMsg?.content || item.lastMsg || item.lastMessage?.content || item.lastMessage || '',
          });
        }
      }
      if (/chat-list/i.test(url)) {
        for (const item of pickArr(body)) {
          if (!item || typeof item !== 'object') continue;
          let sender = '';
          const role = String(item.senderRole || '').toLowerCase();
          const st = String(item.senderType || '').toLowerCase();
          const dir = String(item.direction || '').toLowerCase();
          if (item.isSelf === true || item.fromSelf === true || item.isMine === true || dir === 'out' || st === 'c' || role === 'candidate') {
            sender = 'me';
          } else if (item.isSelf === false || item.fromSelf === false || dir === 'in' || st === 'b' || st === 'h' || role === 'hr' || role === 'recruiter') {
            sender = 'hr';
          }
          if (!sender) continue;
          const content = typeof item.content === 'string'
            ? item.content
            : (item.content?.text || item.body?.text || item.text || item.message || '');
          pushMsg({
            hrName: item.hrName || item.contactName || item.bUserName || '',
            company: item.compName || item.companyName || '',
            sender,
            content,
            sentAt: item.sendTime || item.sentAt || item.createTime || '',
          });
        }
      }
    } else if (platformName === 'boss') {
      if (/friend\/list|friendList/i.test(url)) {
        for (const item of pickArr(body)) {
          if (!item || typeof item !== 'object') continue;
          upsertContact({
            hrName: item.name || item.nickName || item.contactName || '',
            hrTitle: item.title || item.roleName || '',
            company: item.brandName || item.companyName || item.company || '',
            jobTitle: item.jobName || item.jobTitle || '',
            unreadCount: item.unreadMsgCount ?? item.unreadCount ?? item.unReadCount ?? 0,
            lastMessage: item.lastText || item.lastMsg || item.lastMessage || '',
          });
        }
      }
      if (/historyMsg/i.test(url)) {
        const myUid = body?.zpData?.myUid ?? body?.data?.myUid ?? null;
        for (const item of pickArr(body)) {
          if (!item || typeof item !== 'object') continue;
          let sender = '';
          const role = String(item.role || item.senderRole || '').toLowerCase();
          if (item.isSelf === true || item.fromSelf === true || item.isMine === true || role === 'geek' || role === 'candidate' || item.type === 'me') {
            sender = 'me';
          } else if (item.isSelf === false || item.fromSelf === false || role === 'boss' || role === 'hr' || role === 'recruiter' || item.type === 'hr') {
            sender = 'hr';
          } else if (myUid != null && item.from?.uid != null) {
            sender = String(item.from.uid) === String(myUid) ? 'me' : 'hr';
          }
          if (!sender) continue;
          const content = typeof item.text === 'string'
            ? item.text
            : (item.body?.text || item.content?.text || (typeof item.content === 'string' ? item.content : '') || '');
          pushMsg({
            hrName: item.from?.name || item.hrName || '',
            company: item.brandName || item.companyName || '',
            sender,
            content,
            sentAt: item.time || item.sendTime || item.sentAt || '',
          });
        }
      }
    }
  }

  return { contacts: Array.from(contactMap.values()), messages };
}

/** 从平台消息页 DOM 提取可见的 HR 会话摘要（只读，不发消息） */
async function scrapePlatformConversations(page, platformName) {
  return page.evaluate((plat) => {
    const items = [];
    if (plat === 'boss') {
      const nodes = document.querySelectorAll('.friend-content, .geek-item, li[role="listitem"], .chat-list-item');
      for (const el of Array.from(nodes).slice(0, 20)) {
        const text = (el.innerText || '').trim();
        if (!text) continue;
        const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
        if (lines.length < 2) continue;
        items.push({
          hrName: lines[0].slice(0, 24),
          company: (lines[1] || '').slice(0, 40),
          lastMessage: lines[lines.length - 1].slice(0, 200),
        });
      }
    } else {
      const nodes = document.querySelectorAll('[class*="im-c-"] [class*="contact"], [class*="chat-item"], [class*="session"], .chat-list-item, .im-session-item, [class*="session-item"], [class*="contact-item"]');
      for (const el of Array.from(nodes).slice(0, 20)) {
        const text = (el.innerText || '').trim();
        if (!text) continue;
        const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
        if (lines.length < 2) continue;
        items.push({
          hrName: lines[0].slice(0, 24),
          company: (lines[1] || '').slice(0, 40),
          lastMessage: lines[lines.length - 1].slice(0, 200),
        });
      }
    }
    return { url: location.href, title: document.title, count: items.length, items };
  }, platformName).catch(() => ({ url: '', title: '', count: 0, items: [] }));
}

/** 猎聘新架构把「我的沟通」做成了首页右下角浮窗（/im/chat 已 404），先关弹窗再展开浮窗 */
async function openLiepinChatDrawer(tab) {
  await tab.keyboard.press('Escape').catch(() => {});
  for (const sel of ['.ant-modal-close', '[class*="close"]', 'button:has-text("我知道了")']) {
    try {
      const loc = tab.locator(sel);
      const cnt = await loc.count();
      for (let i = 0; i < Math.min(cnt, 3); i += 1) {
        if (await loc.nth(i).isVisible({ timeout: 300 }).catch(() => false)) {
          await loc.nth(i).click({ timeout: 1000 }).catch(() => {});
          await sleep(300);
        }
      }
    } catch (_) {}
  }
  await sleep(600);
  const alreadyOpen = await tab.locator(':text("我的沟通")').first().isVisible({ timeout: 500 }).catch(() => false);
  if (alreadyOpen) return true;
  const point = await tab.evaluate(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const hits = Array.from(document.querySelectorAll('div, button, a'))
      .map((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 28 || r.width > 120 || r.height < 28 || r.height > 120) return null;
        if (r.left < vw - 160 || r.top < vh - 220) return null;
        return { txt: (el.innerText || '').trim(), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      })
      .filter(Boolean);
    return hits.find((w) => /^\d+$/.test(w.txt)) || hits[0] || null;
  }).catch(() => null);
  if (point) {
    await tab.mouse.click(point.x, point.y);
    await sleep(2200);
    return true;
  }
  return false;
}

/** 读取当前打开会话里的消息气泡并严格区分 sender: 'hr' vs 'me' */
async function scrapeActiveChatMessages(page, platformName) {
  return page.evaluate((plat) => {
    const msgs = [];
    const selector = plat === 'boss'
      ? '.message-item, li[class*="item-myself"], li[class*="item-friend"], .chat-message .text'
      : '.msg-item, [class*="message-item"], [class*="chat-msg"]';
    const nodes = Array.from(document.querySelectorAll(selector)).slice(-30);
    for (const el of nodes) {
      const cls = String(el.className || '');
      if (/system|time|status|tip|notice/i.test(cls)) continue;
      const text = (el.innerText || '').trim().replace(/\s+/g, ' ');
      if (!text || text.length < 2) continue;
      const isMe = /myself|self|right|mine|sender-me|is-me/i.test(cls)
        || Boolean(el.closest('[class*="myself"], [class*="self"], [class*="right"], [class*="is-me"]'));
      const isHr = /friend|other|left|peer|hr/i.test(cls)
        || Boolean(el.closest('[class*="friend"], [class*="other"], [class*="left"], [class*="peer"]'));
      if (!isMe && !isHr) continue;
      msgs.push({ sender: isMe ? 'me' : 'hr', content: text.slice(0, 500) });
    }
    return msgs;
  }, platformName).catch(() => []);
}

/** 同步双平台 HR 消息并执行 AI 二筛（严格区分我方招呼与 HR 新回复，支持 --probe=1 只读探测） */
async function runMessengerSync(opts = {}, log = console.log) {
  const platformNames = splitList(opts.platforms || opts.platform, ['liepin', 'boss']);
  const live = opts.live === '1' || opts.live === true;
  const probe = opts.probe === '1' || opts.probe === true;
  const rules = loadScreeningRules(opts.rules);
  const useAi = Boolean(rules.useAiGateway || opts['use-ai'] === '1');
  const withSessionFn = opts.withSessionFn || withPlatformSession;

  const startedAt = new Date();
  const runId = runIdOf(startedAt);
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_messenger', `${runId}_${probe ? 'probe' : (live ? 'live' : 'dry')}`);
  fs.mkdirSync(outDir, { recursive: true });

  const lock = opts.skipLock ? { acquired: true, record: null } : acquireRunLock(LOCK_FILE, { runId, command: probe ? 'probe' : 'messenger', live });
  if (!lock.acquired) {
    throw new Error(`已有消息同步任务在运行（PID ${lock.holder && lock.holder.pid}），请等它结束`);
  }

  const db = store.open(opts.db);
  const summary = {
    status: 'ok',
    runId,
    live,
    probe,
    outDir,
    platforms: {},
    syncedConversations: 0,
    newHrReplies: 0,
    newDrafts: 0,
    highValueHits: 0,
    wechatRefused: 0,
    revisionAlerts: 0,
    resumeRequests: 0,
    interviewsCreated: 0,
  };

  try {
    log(`[HR消息同步] 启动：模式=${probe ? 'PROBE 只读探测' : (live ? 'LIVE 同步' : 'DRY-RUN 预检（仅存草稿不发送）')}｜平台=${platformNames.join(',')}`);
    let platIdx = 0;
    for (const name of platformNames) {
      const platform = PLATFORMS[name];
      if (!platform) continue;
      platIdx += 1;
      emitProgress('HR 消息同步', platIdx, platformNames.length, `${platform.LABEL} · 扫描消息页`, log);
      const headless = !live && !probe && name === 'liepin' && opts.headless !== '0';
      const platRes = { status: 'ok', scraped: 0, processed: 0, newHrReplies: 0, apiHits: [], screenshot: '', url: '', title: '' };
      summary.platforms[name] = platRes;

      await withSessionFn(platform, { headless }, async ({ openPage }) => {
        const chatUrl = PLATFORM_CHAT_URLS[name];
        const navT0 = Date.now();
        const tab = await openPage(chatUrl);
        const capturedApis = new Set();
        const capturedPayloads = [];
        const pendingReads = [];
        const onResponse = (resp) => {
          const u = String(resp.url() || '');
          if (/friend|chat|msg|session|im\/|historyMsg/i.test(u)) {
            capturedApis.add(u.split('?')[0].slice(0, 120));
          }
          if (
            capturedPayloads.length < 30
            && /get-contact-list|my-contact-list-ext|chat-list|job-preview|friend\/list|historyMsg/i.test(u)
            && typeof resp.status === 'function' && resp.status() === 200
            && typeof resp.json === 'function'
          ) {
            const p = resp.json().then((body) => {
              if (body && capturedPayloads.length < 30) {
                capturedPayloads.push({ url: u, body });
              }
            }).catch(() => null);
            pendingReads.push(p);
          }
        };
        if (typeof tab.on === 'function') tab.on('response', onResponse);
        traceLog('NET', `OPEN ${chatUrl} platform=${name} headless=${headless} elapsed=${Date.now() - navT0}ms`, log);
        try {
          const state = await settle(tab, platform, { headless, challengeWaitMs: 5000, log });
          await sleep(3000);
          if (name === 'liepin') await openLiepinChatDrawer(tab);
          platRes.url = tab.url ? tab.url() : '';
          platRes.title = await tab.title().catch(() => '');
          platRes.apiHits = Array.from(capturedApis).slice(0, 15);
          const shot = path.join(outDir, `${name}_chat_${probe ? 'probe' : (live ? 'live' : 'dry')}.png`);
          await tab.screenshot({ path: shot }).catch(() => {});
          platRes.screenshot = shot;
          traceLog('DOM', `settle platform=${name} state=${state} apis=${platRes.apiHits.length} screenshot=${path.basename(shot)}`, log);

          if (state !== 'ok') {
            platRes.status = state;
            log(`[HR消息同步][${platform.LABEL}] 页面状态=${state}（URL：${platRes.url}｜截图：${shot}），已跳过。`);
            return;
          }

          const domT0 = Date.now();
          const scraped = await scrapePlatformConversations(tab, name);
          await Promise.allSettled(pendingReads);
          const apiParsed = parseImApiPayloads(capturedPayloads, name);
          const mergedMap = new Map();
          const mergeItem = (item, preferApi = false) => {
            const key = `${String(item.company || '').trim()}|${String(item.hrName || '').trim()}`;
            const prev = mergedMap.get(key) || {};
            mergedMap.set(key, {
              hrName: preferApi ? (item.hrName || prev.hrName || '') : (prev.hrName || item.hrName || ''),
              hrTitle: preferApi ? (item.hrTitle || prev.hrTitle || '') : (prev.hrTitle || item.hrTitle || ''),
              company: preferApi ? (item.company || prev.company || '') : (prev.company || item.company || ''),
              jobTitle: preferApi ? (item.jobTitle || prev.jobTitle || '') : (prev.jobTitle || item.jobTitle || ''),
              lastMessage: preferApi ? (item.lastMessage || prev.lastMessage || '') : (prev.lastMessage || item.lastMessage || ''),
              unreadCount: Math.max(Number(prev.unreadCount || 0), Number(item.unreadCount || 0) || 0),
              domIdx: prev.domIdx !== undefined ? prev.domIdx : item.domIdx,
            });
          };
          scraped.items.forEach((it, idx) => mergeItem({ ...it, domIdx: idx }, false));
          apiParsed.contacts.forEach((it) => mergeItem(it, true));
          const mergedItems = Array.from(mergedMap.values());
          platRes.scraped = mergedItems.length;
          platRes.apiContacts = apiParsed.contacts.length;
          platRes.apiMessages = apiParsed.messages.length;
          traceLog('DOM', `scrapeConversations platform=${name} dom=${scraped.count} apiContacts=${apiParsed.contacts.length} apiMessages=${apiParsed.messages.length} elapsed=${Date.now() - domT0}ms`, log);
          log(`[HR消息同步][${platform.LABEL}] 扫描消息页完成：DOM ${scraped.count} / API 联系人 ${apiParsed.contacts.length} / 合并 ${mergedItems.length} 个会话｜拦截 IM 接口 ${platRes.apiHits.length} 个`);

          if (probe) return;

          const itemSelector = name === 'boss'
            ? '.friend-content, .geek-item, li[role="listitem"], .chat-list-item'
            : '[class*="im-c-"] [class*="contact"], [class*="chat-item"], [class*="session"], .chat-list-item, .im-session-item, [class*="session-item"], [class*="contact-item"]';
          const sessionLocs = tab.locator ? tab.locator(itemSelector) : null;
          const scanCap = Math.min(mergedItems.length, 15);
          const apiMsgsByKey = new Map();
          for (const am of apiParsed.messages) {
            if (!apiMsgsByKey.has(am.contactKey)) apiMsgsByKey.set(am.contactKey, []);
            apiMsgsByKey.get(am.contactKey).push(am);
          }

          for (let idx = 0; idx < scanCap; idx += 1) {
            const rawConv = mergedItems[idx];
            const conv = store.upsertConversation(db, {
              platform: name,
              hrName: rawConv.hrName,
              hrTitle: rawConv.hrTitle || '',
              company: rawConv.company,
              jobTitle: rawConv.jobTitle || '在线沟通岗位',
            });
            summary.syncedConversations += 1;

            // 点开会话并按气泡方向严格区分我方招呼与 HR 新回复
            let bubbleMsgs = [];
            if (sessionLocs && rawConv.domIdx !== undefined) {
              try {
                await sessionLocs.nth(rawConv.domIdx).click({ timeout: 2500 });
                await sleep(1100);
                bubbleMsgs = await scrapeActiveChatMessages(tab, name);
              } catch (_) {
                bubbleMsgs = [];
              }
            }
            const contactKey = `${String(rawConv.company || '').trim()}|${String(rawConv.hrName || '').trim()}`;
            const combinedMsgs = [...(apiMsgsByKey.get(contactKey) || []), ...bubbleMsgs];

            // 只有真正识别出 sender === 'hr' 的新消息才触发二筛，绝不把我方打招呼当成 HR 回复
            const existingMeSet = new Set(store.listMessages(db, conv.id).filter((m) => m.sender === 'me').map((m) => m.content));
            let hasNewHr = false;
            for (const m of combinedMsgs) {
              if (m.sender === 'me') {
                store.appendMessage(db, { conversationId: conv.id, sender: 'me', content: m.content, isDraft: false });
                existingMeSet.add(m.content);
              } else if (!existingMeSet.has(m.content)) {
                const appended = store.appendMessage(db, { conversationId: conv.id, sender: 'hr', content: m.content, isDraft: false });
                if (appended && !appended.duplicate) {
                  hasNewHr = true;
                  platRes.newHrReplies += 1;
                  summary.newHrReplies += 1;
                }
              }
            }

            if (hasNewHr && conv.aiMode && conv.status !== 'screened_out') {
              const decision = await analyzeAndProcessConversation({ db, conversationId: conv.id, rules, useAi, live });
              traceLog('SCORE', `screening conv_id=${conv.id} decision=${decision.decision} redLine=${decision.redLineHit || 'none'}`, log);
              platRes.processed += 1;
              if (decision.reply) summary.newDrafts += 1;
              if (decision.wechatHit) summary.wechatRefused += 1;
              if (decision.revisionEval?.requested) summary.revisionAlerts += 1;
              if (decision.resumeReq) summary.resumeRequests += 1;
              if (decision.interview) {
                summary.interviewsCreated += 1;
                summary.highValueHits += 1;
              }
            }
          }
        } finally {
          if (typeof tab.off === 'function') tab.off('response', onResponse);
          await tab.close().catch(() => {});
        }
      });
    }

    fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8');
    log(`[HR消息同步] 结束：扫描会话 ${summary.syncedConversations}，真实新增 HR 回复 ${summary.newHrReplies}，生成草稿 ${summary.newDrafts}，拒加微信 ${summary.wechatRefused}，改简历告警 ${summary.revisionAlerts}，待确认约面 ${summary.interviewsCreated}`);
    return summary;
  } finally {
    db.close();
    if (!opts.skipLock) releaseRunLock(LOCK_FILE, lock.record);
  }
}

async function openChatTarget(tab, platformName, conversation) {
  const itemSelector = platformName === 'boss'
    ? '.friend-content, .geek-item, li[role="listitem"], .chat-list-item'
    : '[class*="im-c-"] [class*="contact"], [class*="chat-item"], [class*="session"], .chat-list-item, .im-session-item, [class*="session-item"], [class*="contact-item"]';
  const targetCompany = String(conversation?.company || '').trim();
  const targetHr = String(conversation?.hrName || '').trim();
  const items = tab.locator(itemSelector);
  const count = await items.count().catch(() => 0);
  for (let i = 0; i < Math.min(count, 40); i += 1) {
    const loc = items.nth(i);
    const txt = (await loc.innerText().catch(() => '')).trim();
    if ((targetCompany && txt.includes(targetCompany)) || (targetHr && txt.includes(targetHr))) {
      await loc.click({ timeout: 3000 });
      await sleep(1200);
      return true;
    }
  }
  // 浮窗条目兜底：按尺寸与文本定位右下角会话行并点击
  if (targetCompany || targetHr) {
    const pt = await tab.evaluate(({ company, hr }) => {
      const nodes = Array.from(document.querySelectorAll('div, li'));
      for (const el of nodes) {
        const r = el.getBoundingClientRect();
        if (r.width < 140 || r.height < 42 || r.height > 120) continue;
        if (r.bottom > window.innerHeight + 20 || r.right > window.innerWidth + 20) continue;
        const txt = (el.innerText || '').trim();
        if (!txt) continue;
        if ((company && txt.includes(company)) || (hr && txt.includes(hr))) {
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        }
      }
      return null;
    }, { company: targetCompany, hr: targetHr }).catch(() => null);
    if (pt && tab.mouse && typeof tab.mouse.click === 'function') {
      await tab.mouse.click(pt.x, pt.y);
      await sleep(1200);
      return true;
    }
  }
  return false;
}

/** 平台内投递附件简历（默认 Dry-run 预检截屏，显式 --live=1 才真正点击投递） */
async function sendResumeInChat(opts = {}, log = console.log) {
  const convId = Number(opts['conv-id'] || opts.convId);
  const live = opts.live === '1' || opts.live === true;
  const variant = opts.variant === 'ai' ? 'ai' : 'default';
  const db = store.open(opts.db);
  const startedAt = new Date();
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_send_resume', `${runIdOf(startedAt)}_${live ? 'live' : 'dry'}`);
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const conv = store.getConversation(db, convId);
    if (!conv) throw new Error(`找不到会话 ${convId}`);
    const platform = PLATFORMS[conv.platform];
    if (!platform) throw new Error(`不支持的平台：${conv.platform}`);
    const withSessionFn = opts.withSessionFn || withPlatformSession;
    return await withSessionFn(platform, { headless: false }, async ({ openPage }) => {
      const tab = await openPage(PLATFORM_CHAT_URLS[conv.platform]);
      try {
        const state = await settle(tab, platform, { headless: false, challengeWaitMs: 5000, log });
        if (state !== 'ok') {
          const shot = path.join(outDir, `state_${state}.png`);
          await tab.screenshot({ path: shot }).catch(() => {});
          return { status: 'failed', reason: `页面状态=${state}`, screenshot: shot };
        }
        await sleep(2500);
        if (conv.platform === 'liepin') await openLiepinChatDrawer(tab);
        const found = await openChatTarget(tab, conv.platform, conv);
        const btnSel = ['button:has-text("发简历")', 'a:has-text("发简历")', 'button:has-text("发送简历")', '[class*="send-resume"]'];
        let hitBtn = null;
        for (const s of btnSel) {
          const loc = tab.locator(s).first();
          if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) {
            hitBtn = { loc, sel: s };
            break;
          }
        }
        const shot = path.join(outDir, `resume_${conv.id}_${live ? 'live' : 'dry'}.png`);
        await tab.screenshot({ path: shot }).catch(() => {});
        if (!found) return { status: 'failed', reason: `未在消息列表定位到 ${conv.company || conv.hrName}`, screenshot: shot };
        if (!hitBtn) return { status: 'failed', reason: `已定位会话但未找到发简历按钮（截图：${shot}）`, screenshot: shot };
        if (!live) {
          log(`[投递简历][Dry-run] 预检通过：${conv.company}（${variant}），已定位「${hitBtn.sel}」，截图：${shot}`);
          return { status: 'dry_run_ok', found: true, button: hitBtn.sel, screenshot: shot };
        }
        await hitBtn.loc.click();
        await sleep(1200);
        const confirmBtn = tab.locator('button:has-text("确定"), button:has-text("发送")').first();
        if (await confirmBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
          await confirmBtn.click();
          await sleep(1000);
        }
        const afterShot = path.join(outDir, `resume_${conv.id}_after.png`);
        await tab.screenshot({ path: afterShot }).catch(() => {});
        const nowIso = new Date().toISOString();
        const nextTags = Array.from(new Set([...(conv.tags || []).filter((t) => t !== '待发简历'), '已发简历']));
        store.updateConversation(db, conv.id, { resumeSentAt: nowIso, pendingAction: '', tags: nextTags });
        store.appendMessage(db, { conversationId: conv.id, sender: 'me', content: `[已通过平台投递附件简历 · ${variant === 'ai' ? 'AI增效版' : '通用版'}]`, isDraft: false, sentAt: nowIso });
        log(`[投递简历][Live] 已向 ${conv.company} 投递附件简历（截图：${afterShot}）`);
        return { status: 'sent', screenshot: afterShot };
      } finally {
        await tab.close().catch(() => {});
      }
    });
  } finally {
    db.close();
  }
}

/** 平台内回传单条回复草稿（默认 Dry-run 预检截屏，显式 --live=1 才真正填入回传） */
async function deliverReplyInChat(opts = {}, log = console.log) {
  const convId = Number(opts['conv-id'] || opts.convId);
  const live = opts.live === '1' || opts.live === true;
  const contentFile = opts['content-file'] || opts.contentFile;
  const content = String(opts.content || (contentFile && fs.existsSync(contentFile) ? fs.readFileSync(contentFile, 'utf8') : '')).trim();
  if (!content) throw new Error('回传回复内容不能为空');
  const db = store.open(opts.db);
  const startedAt = new Date();
  const outDir = path.join(GLOBAL_OUTPUT_DIR, shanghaiDate(startedAt), 'job_deliver_reply', `${runIdOf(startedAt)}_${live ? 'live' : 'dry'}`);
  fs.mkdirSync(outDir, { recursive: true });
  try {
    const conv = store.getConversation(db, convId);
    if (!conv) throw new Error(`找不到会话 ${convId}`);
    const platform = PLATFORMS[conv.platform];
    if (!platform) throw new Error(`不支持的平台：${conv.platform}`);
    const withSessionFn = opts.withSessionFn || withPlatformSession;
    return await withSessionFn(platform, { headless: false }, async ({ openPage }) => {
      const tab = await openPage(PLATFORM_CHAT_URLS[conv.platform]);
      try {
        const state = await settle(tab, platform, { headless: false, challengeWaitMs: 5000, log });
        if (state !== 'ok') {
          const shot = path.join(outDir, `state_${state}.png`);
          await tab.screenshot({ path: shot }).catch(() => {});
          return { status: 'failed', reason: `页面状态=${state}`, screenshot: shot };
        }
        await sleep(2500);
        if (conv.platform === 'liepin') await openLiepinChatDrawer(tab);
        const found = await openChatTarget(tab, conv.platform, conv);
        const inputSel = ['#chat-input', '.chat-input', 'div[contenteditable="true"]', 'textarea[placeholder*="输入"]'];
        let inputHit = null;
        for (const s of inputSel) {
          const loc = tab.locator(s).first();
          if (await loc.isVisible({ timeout: 1000 }).catch(() => false)) {
            inputHit = { loc, sel: s };
            break;
          }
        }
        const shot = path.join(outDir, `reply_${conv.id}_${live ? 'live' : 'dry'}.png`);
        await tab.screenshot({ path: shot }).catch(() => {});
        if (!found) return { status: 'failed', reason: `未在消息列表定位到 ${conv.company || conv.hrName}`, screenshot: shot };
        if (!inputHit) return { status: 'failed', reason: `已定位会话但未找到聊天输入框（截图：${shot}）`, screenshot: shot };
        if (!live) {
          log(`[回复回传][Dry-run] 预检通过：${conv.company}，已定位输入框「${inputHit.sel}」（未发送），截图：${shot}`);
          return { status: 'dry_run_ok', found: true, input: inputHit.sel, screenshot: shot };
        }
        await inputHit.loc.click().catch(() => {});
        await inputHit.loc.fill(content).catch(async () => { await tab.keyboard.insertText(content); });
        await sleep(800);
        const sendBtn = tab.locator('button.btn-send, .btn-send, button:has-text("发送")').first();
        if (await sendBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await sendBtn.click();
        } else {
          await tab.keyboard.press('Enter');
        }
        await sleep(1000);
        const afterShot = path.join(outDir, `reply_${conv.id}_after.png`);
        await tab.screenshot({ path: afterShot }).catch(() => {});
        store.appendMessage(db, { conversationId: conv.id, sender: 'me', content, isDraft: false });
        log(`[回复回传][Live] 已向 ${conv.company} 回传回复（截图：${afterShot}）`);
        return { status: 'sent', screenshot: afterShot };
      } finally {
        await tab.close().catch(() => {});
      }
    });
  } finally {
    db.close();
  }
}

async function main() {
  const { opts } = parseArgs(['messenger', ...process.argv.slice(2)]);
  if (opts.action === 'send_resume') {
    const res = await sendResumeInChat(opts);
    console.log(JSON.stringify(res, null, 2));
    if (res.status === 'failed') process.exitCode = 2;
    return;
  }
  if (opts.action === 'deliver_reply') {
    const res = await deliverReplyInChat(opts);
    console.log(JSON.stringify(res, null, 2));
    if (res.status === 'failed') process.exitCode = 2;
    return;
  }
  const res = await runMessengerSync(opts);
  console.log(JSON.stringify(res, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message || err);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_RULES_PATH,
  DEFAULT_SCREENING_RULES,
  loadScreeningRules,
  saveScreeningRules,
  extractStructuredInfo,
  evaluateRedLines,
  detectInterviewInvite,
  detectWechatRequest,
  detectResumeRequest,
  evaluateResumeRevisionRequest,
  computeConversationTags,
  parseImApiPayloads,
  analyzeAndProcessConversation,
  runMessengerSync,
  sendResumeInChat,
  deliverReplyInChat,
};
