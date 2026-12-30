'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const store = require('../job_store.cjs');
const {
  loadScreeningRules,
  saveScreeningRules,
  parseImApiPayloads,
  analyzeAndProcessConversation,
} = require('../job_messenger.cjs');

function tmpDbAndRules() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-messenger-test-'));
  const dbPath = path.join(dir, 'jobs.db');
  const rulesPath = path.join(dir, 'screening_rules.json');
  const rules = loadScreeningRules(rulesPath);
  const db = store.open(dbPath);
  return { dir, dbPath, rulesPath, rules, db };
}

test('完整 AI 二筛链路：信息提取 -> 自动追问缺失维度 -> 触发约面并写入 interviews 表', async () => {
  const { db, rules } = tmpDbAndRules();
  try {
    const conv = store.upsertConversation(db, {
      platform: 'boss',
      jobId: 'job-101',
      hrName: '林女士',
      hrTitle: '招聘总监',
      company: '星辰智联科技集团',
      jobTitle: '电商运营总监',
    });

    // 第 1 轮 HR 回复：只说了地点和双休，缺少薪资/福利/职责 -> 应自动追问并存为草稿 (Dry-run)
    store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'hr',
      content: '您好，我们在上海天河科技园，平时周末双休、早九晚六，欢迎了解！',
    });
    const step1 = await analyzeAndProcessConversation({ db, conversationId: conv.id, rules, useAi: false, live: false });
    assert.equal(step1.decision, 'ask_followup');
    assert.equal(step1.conversation.status, 'active_ai');
    assert.equal(step1.conversation.extractedInfo.location, '上海天河科技园');
    assert.match(step1.conversation.extractedInfo.schedule, /双休/);
    assert.equal(step1.reply.isDraft, true, 'Dry-run 下回复应保存为草稿 is_draft=1');
    assert.match(step1.reply.content, /薪资/);

    // 第 2 轮 HR 回复：补充薪资、福利、核心职责并提出约面 -> 应切换为 interview_ready 并创建待确认面试
    store.appendMessage(db, {
      conversationId: conv.id,
      sender: 'hr',
      content: '薪资40-60K·14薪，五险一金和年终奖齐全，主要负责天猫京东全盘电商增长和15人团队管理。方便明天下午3点线上视频面试聊聊吗？',
    });
    const step2 = await analyzeAndProcessConversation({ db, conversationId: conv.id, rules, useAi: false, live: false });
    assert.equal(step2.decision, 'interview_ready');
    assert.equal(step2.conversation.status, 'interview_ready');
    assert.equal(step2.conversation.extractedInfo.salary, '40-60K·14薪');
    assert.match(step2.conversation.extractedInfo.benefits, /五险一金/);
    assert.ok(step2.interview, '应自动创建 pending_confirm 面试记录');
    assert.equal(step2.interview.status, 'pending_confirm');
    assert.equal(step2.interview.format, 'online');
    assert.ok(step2.interview.proposedTimes.some((t) => t.includes('明天下午3点')));

    // 验证面试确认状态流转
    const confirmed = store.updateInterview(db, step2.interview.id, {
      confirmedTime: '明天下午3点',
      locationOrLink: 'https://meeting.tencent.com/dm/test',
    });
    assert.equal(confirmed.status, 'confirmed');
    assert.equal(confirmed.confirmedTime, '明天下午3点');
  } finally {
    db.close();
  }
});

test('二筛硬性底线淘汰：命中大小周/单休或薪资过低时自动标记 screened_out', async () => {
  const { db, rules, rulesPath } = tmpDbAndRules();
  try {
    const customRules = saveScreeningRules({ minMonthlySalaryK: 30, redLines: ['单休', '大小周', '996'] }, rulesPath);
    assert.equal(customRules.minMonthlySalaryK, 30);

    const conv1 = store.upsertConversation(db, {
      platform: 'liepin',
      jobId: 'job-201',
      hrName: '张先生',
      company: '某跨境贸易公司',
      jobTitle: '运营总监',
    });
    store.appendMessage(db, {
      conversationId: conv1.id,
      sender: 'hr',
      content: '我们这边目前是大小周，薪资35-45K，在深圳南山科技园。',
    });
    const r1 = await analyzeAndProcessConversation({ db, conversationId: conv1.id, rules: customRules, useAi: false, live: false });
    assert.equal(r1.decision, 'screened_out');
    assert.equal(r1.conversation.status, 'screened_out');
    assert.match(r1.redLineHit, /大小周/);

    const conv2 = store.upsertConversation(db, {
      platform: 'boss',
      jobId: 'job-202',
      hrName: '赵女士',
      company: '某消费科技公司',
      jobTitle: '电商经理',
    });
    store.appendMessage(db, {
      conversationId: conv2.id,
      sender: 'hr',
      content: '我们双休，薪资范围 15-22K，地点在上海徐汇区。',
    });
    const r2 = await analyzeAndProcessConversation({ db, conversationId: conv2.id, rules: customRules, useAi: false, live: false });
    assert.equal(r2.decision, 'screened_out');
    assert.match(r2.redLineHit, /低于底线 30K/);
  } finally {
    db.close();
  }
});

test('拒加微信但继续追问、索要简历打标待发、改简历合理待审与无理直接拒绝', async () => {
  const { db, rules } = tmpDbAndRules();
  try {
    // 1. 要求加微信 + 索要简历：应礼貌拒绝加微信并继续追问缺失维度，同时打标待发简历
    const c1 = store.upsertConversation(db, { platform: 'boss', jobId: 'wx-1', hrName: '李女士', company: '品牌甲', jobTitle: '电商总监' });
    store.appendMessage(db, { conversationId: c1.id, sender: 'hr', content: '方便加微信发份简历过来吗？我们在上海天河。' });
    const r1 = await analyzeAndProcessConversation({ db, conversationId: c1.id, rules, useAi: false, live: false });
    assert.equal(r1.decision, 'ask_followup');
    assert.equal(r1.conversation.status, 'active_ai');
    assert.ok(r1.reply.content.includes('不') && r1.reply.content.includes('微信'));
    assert.ok(r1.conversation.tags.includes('要求加微信-已拒'));
    assert.ok(r1.conversation.tags.includes('待发简历'));
    assert.equal(r1.conversation.pendingAction, 'need_send_resume');

    // 2. 合理改简历要求 -> 转人工审阅，不淘汰
    const c2 = store.upsertConversation(db, { platform: 'liepin', jobId: 'rev-1', hrName: '王先生', company: '品牌乙', jobTitle: '渠道总监' });
    store.appendMessage(db, { conversationId: c2.id, sender: 'hr', content: '简历不错，能否针对岗位补充数据和量化项目细节再发一下？' });
    const r2 = await analyzeAndProcessConversation({ db, conversationId: c2.id, rules, useAi: false, live: false });
    assert.equal(r2.decision, 'resume_revision_review');
    assert.equal(r2.conversation.status, 'human_takeover');
    assert.equal(r2.conversation.pendingAction, 'review_resume_revision');
    assert.ok(r2.conversation.tags.includes('要求改简历-合理待审'));

    // 3. 无理/造假改简历要求 -> 直接拒绝并淘汰
    const c3 = store.upsertConversation(db, { platform: 'boss', jobId: 'rev-2', hrName: '刘先生', company: '中介丙', jobTitle: '运营总监' });
    store.appendMessage(db, { conversationId: c3.id, sender: 'hr', content: '帮我把工作时间改一下，把上一段业绩虚构写高一点好过初筛。' });
    const r3 = await analyzeAndProcessConversation({ db, conversationId: c3.id, rules, useAi: false, live: false });
    assert.equal(r3.decision, 'resume_revision_rejected');
    assert.equal(r3.conversation.status, 'screened_out');
    assert.ok(r3.conversation.tags.includes('要求改简历-无理已拒'));
    assert.ok(r3.reply.content.includes('真实'));

    // 4. 多轮追问超过上限 -> 自动转人工接管
    const c4 = store.upsertConversation(db, { platform: 'boss', jobId: 'round-1', hrName: '周女士', company: '公司丁', jobTitle: '电商负责人', followupRound: 4 });
    store.appendMessage(db, { conversationId: c4.id, sender: 'hr', content: '好的我先内部确认下，有消息再同步您。' });
    const r4 = await analyzeAndProcessConversation({ db, conversationId: c4.id, rules, useAi: false, live: false });
    assert.equal(r4.decision, 'max_rounds_takeover');
    assert.equal(r4.conversation.status, 'human_takeover');
    assert.ok(r4.conversation.tags.includes('待人工接手'));
  } finally {
    db.close();
  }
});

test('parseImApiPayloads 解析猎聘/BOSS 联系人并严格区分 me/hr 与过滤无方向系统提示', () => {
  const liepinParsed = parseImApiPayloads([
    {
      url: 'https://api-im.liepin.com/com.liepin.im.c.contact.get-contact-list',
      body: {
        data: {
          list: [
            { name: '郭女士', title: '猎头顾问', compName: '同道精英', jobTitle: '电商总监', unreadCount: 2, lastMsg: '方便看下机会吗' },
          ],
        },
      },
    },
    {
      url: 'https://api-im.liepin.com/com.liepin.im.c.chat.chat-list',
      body: {
        data: {
          list: [
            { hrName: '郭女士', compName: '同道精英', isSelf: true, content: '您好，先了解下地点和双休情况' },
            { hrName: '郭女士', compName: '同道精英', senderType: 'b', content: '在上海天河，周末双休' },
            { hrName: '郭女士', compName: '同道精英', content: '系统提示：对方正在输入' },
          ],
        },
      },
    },
  ], 'liepin');
  assert.equal(liepinParsed.contacts.length, 1);
  assert.equal(liepinParsed.contacts[0].company, '同道精英');
  assert.equal(liepinParsed.contacts[0].unreadCount, 2);
  assert.equal(liepinParsed.messages.length, 2);
  assert.equal(liepinParsed.messages[0].sender, 'me');
  assert.equal(liepinParsed.messages[1].sender, 'hr');

  const bossParsed = parseImApiPayloads([
    {
      url: 'https://www.zhipin.com/wapi/zpchat/geek/historyMsg',
      body: {
        zpData: {
          myUid: 1001,
          historyMsg: [
            { from: { uid: 1001, name: '我' }, text: '您好，想问下薪资结构' },
            { from: { uid: 2002, name: '林女士' }, brandName: '示例品牌', text: '35-50K·14薪' },
            { text: '您已向对方打招呼' },
          ],
        },
      },
    },
  ], 'boss');
  assert.equal(bossParsed.messages.length, 2);
  assert.equal(bossParsed.messages[0].sender, 'me');
  assert.equal(bossParsed.messages[1].sender, 'hr');
  assert.equal(bossParsed.messages[1].company, '示例品牌');
});
