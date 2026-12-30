// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ToastProvider } from '../../components/Toast';
import JobsPage from './JobsPage';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test('求职模块暂不可用时显示原因，重试可恢复看板且不触发外部操作', async () => {
  let attempts = 0;
  const requests = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.startsWith('/api/jobs/overview?')) {
      if (++attempts === 1) return Response.json({ error: '求职工具未安装' }, { status: 503 });
      return Response.json({ stats: { total: 17, newCount: 0 }, jobs: [], runner: {} });
    }
    return Response.json({ items: [], stats: {}, enabled: false, dailyLimit: 5 });
  });
  vi.stubGlobal('fetch', requests);
  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  expect(await screen.findByText(/加载失败：求职工具未安装/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(await screen.findByText('17')).toBeTruthy();
  expect(screen.getByText('当前筛选下还没有职位')).toBeTruthy();
  expect(screen.queryByText(/加载失败/)).toBeNull();
  expect(attempts).toBe(2);
  expect(requests.mock.calls.every(([, options]) => (options?.method ?? 'GET') === 'GET')).toBe(true);
});

function renderJobsFixture() {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  const schedule = {
    enabled: 'false', autoEnqueue: '0', messengerSyncEnabled: true, messengerSyncLive: 'true',
    time: '10:00', keyword: '测试', city: '上海', pages: 1, minScore: 80, dailyLimit: 5, lastRunDate: '',
  };
  const messages = [{ id: 1, sender: 'ai', content: '周三下午方便吗？', isDraft: true }];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      if (url.endsWith('/drafts')) messages.push({ id: 2, sender: 'me', content: payload.content, isDraft: true });
      return Response.json({ ok: true, schedule: payload, runner: {} });
    }
    if (url.endsWith('/schedule')) return Response.json(schedule);
    if (url.endsWith('/conversations')) return Response.json({
      items: [1, 2].map(id => ({ id, company: '公司' + id, aiMode: true, status: 'active_ai' })),
      stats: { total: 2 },
    });
    if (url.endsWith('/messages')) return Response.json({ messages: url.includes('/1/') ? messages : [] });
    return Response.json({ jobs: [], items: [], stats: {}, runner: {} });
  });
  render(<ToastProvider><JobsPage /></ToastProvider>);
  return posts;
}

test('人工回复只保存本地草稿，切换会话不串稿，也不批准 AI 草稿', async () => {
  const posts = renderJobsFixture();
  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  fireEvent.click(await screen.findByRole('button', { name: '载入草稿' }));
  const input = screen.getByPlaceholderText(/撰写本地草稿/) as HTMLInputElement;
  expect(input.value).toBe('周三下午方便吗？');
  fireEvent.change(input, { target: { value: '改到周四下午' } });
  fireEvent.click(screen.getByRole('button', { name: /公司2/ }));
  expect(input.value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: /公司1/ }));
  expect(input.value).toBe('改到周四下午');
  expect(posts).toEqual([]);
  fireEvent.click(screen.getByRole('button', { name: '保存本地草稿' }));
  expect(await screen.findByText('人工草稿（未发送）')).toBeTruthy();
  expect(screen.getByText('AI草稿（未发送）')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
  expect(posts).toEqual([{ url: '/api/jobs/conversations/1/drafts', payload: { content: '改到周四下午' } }]);
});

test('调度表单忽略非法开关和隐藏字段，真实动作只在明确确认后提交', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const posts = renderJobsFixture();
  fireEvent.click(screen.getByRole('tab', { name: /投递队列/ }));
  await screen.findByDisplayValue('测试');
  expect((screen.getByLabelText('开启每日定时采集') as HTMLInputElement).checked).toBe(false);
  expect((screen.getByLabelText('采完自动将高分岗位入队') as HTMLInputElement).checked).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '保存调度配置' }));
  expect(posts[0].payload).toMatchObject({ enabled: false, autoEnqueue: false });
  expect(posts[0].payload).not.toHaveProperty('messengerSyncEnabled');
  expect(posts[0].payload).not.toHaveProperty('messengerSyncLive');
  fireEvent.click(screen.getByRole('button', { name: '开始真实自动投递' }));
  fireEvent.click(screen.getByRole('tab', { name: /简历中心/ }));
  fireEvent.click(screen.getAllByRole('button', { name: '确认上传' })[0]);
  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  fireEvent.click(screen.getByRole('button', { name: /LIVE 同步/ }));
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(posts).toHaveLength(1);
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole('button', { name: /LIVE 同步/ }));
  expect(posts[1]).toEqual({ url: '/api/jobs/messenger/sync', payload: { platform: 'all', live: true } });
});

test('快捷筛选预设透传查询参数并展示五维匹配条，缺 JD 卡片可一键补抓', async () => {
  const requestedUrls: string[] = [];
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true, taskId: 't_enrich', queued: false, runner: { running: true, action: 'enrich', platform: 'boss', logs: [] } });
    }
    requestedUrls.push(url);
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 2, newCount: 2, strongCount: 2, missingJdStrongCount: 1, filteredTotal: 2 },
        cities: ['上海'],
        jobs: [{
          platform: 'boss',
          jobId: 'j1',
          title: '电商运营总监',
          company: '测试科技',
          city: '上海',
          salary: '40-60K',
          tags: [],
          riskFlags: [],
          blocked: false,
          status: 'new',
          description: '',
          matchScore: 88,
          matchSummary: {
            score: 88,
            tier: 'strong',
            tierLabel: '强烈推荐',
            recommendedResume: '通用业务运营版',
            hasJd: false,
            reasons: [],
            gates: [],
            dimensions: { functionalFit: 4.5, industryFit: 4.8, managementScopeFit: 4.2, businessScaleFit: 4.0, differentiatedEdge: 3.6 },
          },
        }],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    return Response.json({ items: [], stats: {}, enabled: false, dailyLimit: 20 });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  expect(await screen.findByLabelText('五维匹配评分')).toBeTruthy();
  expect(screen.getByText('4.8')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '强烈推荐 ≥80' }));
  fireEvent.click(screen.getByRole('button', { name: '缺JD待补抓' }));
  fireEvent.click(screen.getByRole('button', { name: '排除门禁预警' }));

  await vi.waitFor(() => {
    expect(requestedUrls.some(u => u.includes('minScore=80') && u.includes('hasJd=0') && u.includes('hideGates=1'))).toBe(true);
  });

  fireEvent.click(screen.getByRole('button', { name: '补抓 JD' }));
  await vi.waitFor(() => {
    expect(posts[0]).toEqual({
      url: '/api/jobs/action',
      payload: { action: 'enrich', platform: 'boss', jobId: 'j1', limit: 1, background: true },
    });
  });
});

test('批量勾选岗位后可批量标有意向与批量加入投递队列', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true, updated: 2, added: 2, reactivated: 0, skipped: 0 });
    }
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 2, newCount: 2, filteredTotal: 2 },
        cities: ['上海'],
        jobs: [
          { platform: 'boss', jobId: 'a1', title: '岗位甲', company: '甲公司', tags: [], riskFlags: [], blocked: false, status: 'new' },
          { platform: 'liepin', jobId: 'b2', title: '岗位乙', company: '乙公司', tags: [], riskFlags: [], blocked: false, status: 'new' },
        ],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    return Response.json({ items: [], stats: {}, enabled: false, dailyLimit: 20 });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  const chk1 = await screen.findByLabelText('选择 岗位甲');
  const chk2 = screen.getByLabelText('选择 岗位乙');
  fireEvent.click(chk1);
  fireEvent.click(chk2);
  expect(screen.getByText('已选 2 条')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '批量标有意向' }));
  await vi.waitFor(() => {
    expect(posts[0]).toEqual({
      url: '/api/jobs/batch-status',
      payload: { items: [{ platform: 'boss', jobId: 'a1' }, { platform: 'liepin', jobId: 'b2' }], status: 'shortlisted' },
    });
    expect(screen.queryByText('已选 2 条')).toBeNull();
  });

  fireEvent.click(screen.getByLabelText('选择 岗位甲'));
  const enqueueBtn = await screen.findByRole('button', { name: '批量加入投递队列' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(enqueueBtn.disabled).toBe(false));
  fireEvent.click(enqueueBtn);
  await vi.waitFor(() => {
    expect(posts[1]).toEqual({
      url: '/api/jobs/apply-queue/enqueue',
      payload: { items: [{ platform: 'boss', jobId: 'a1' }] },
    });
  });
});

test('专注速审模式支持 J/K/S/Q/X/Esc 快捷键流转并自动推进', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      if (url === '/api/jobs/evaluate') {
        return Response.json({ recommendedResume: '通用业务运营版', highlights: ['匹配互联网赛道'], greeting: '您好，我对贵司岗位很感兴趣' });
      }
      return Response.json({ ok: true, added: 1, reactivated: 0, skipped: 0 });
    }
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 2, newCount: 2, filteredTotal: 2 },
        cities: ['上海'],
        jobs: [
          { platform: 'boss', jobId: 'f1', title: '业务运营总监一号', company: '公司A', city: '上海', salary: '40-60K', tags: [], riskFlags: [], blocked: false, status: 'new', description: '负责多渠道业务运营管理与营收增长目标达成，带领超过15人核心运营团队。', matchScore: 90 },
          { platform: 'liepin', jobId: 'f2', title: '运营总监二号', company: '公司B', city: '深圳', salary: '35-55K', tags: [], riskFlags: [], blocked: false, status: 'new', description: '', matchScore: 84 },
        ],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    return Response.json({ items: [], stats: {}, enabled: false, dailyLimit: 20 });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  const focusBtn = await screen.findByRole('button', { name: '专注速审' }) as HTMLButtonElement;
  await vi.waitFor(() => expect(focusBtn.disabled).toBe(false));
  fireEvent.click(focusBtn);

  expect(await screen.findByRole('dialog', { name: '极速筛岗专注模式' })).toBeTruthy();
  expect(screen.getByText('第 1 / 2 条')).toBeTruthy();

  fireEvent.keyDown(window, { key: 'j' });
  expect(await screen.findByText('第 2 / 2 条')).toBeTruthy();

  fireEvent.keyDown(window, { key: 'k' });
  expect(await screen.findByText('第 1 / 2 条')).toBeTruthy();

  fireEvent.keyDown(window, { key: 's' });
  await vi.waitFor(() => {
    expect(posts.some(p => p.url === '/api/jobs/status' && p.payload.jobId === 'f1' && p.payload.status === 'shortlisted')).toBe(true);
  });

  fireEvent.keyDown(window, { key: 'Escape' });
  await vi.waitFor(() => {
    expect(screen.queryByRole('dialog', { name: '极速筛岗专注模式' })).toBeNull();
  });
});

test('匹配画像弹窗支持编辑目标岗位、期望月薪并保存重算', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true, rescore: { total: 10, strong: 3, recommended: 4 } });
    }
    if (url === '/api/jobs/profile') {
      return Response.json({
        isCustom: false,
        yearsExperience: 15,
        englishLevel: 'basic',
        expectedMonthlySalaryK: { min: 25, ideal: 40 },
        weights: { functionalFit: 0.3, industryFit: 0.2, managementScopeFit: 0.15, businessScaleFit: 0.15, differentiatedEdge: 0.2 },
        targetRoles: ['业务运营总监'],
        primaryIndustries: ['互联网'],
        adjacentIndustries: ['家居'],
        aiEdgeSignals: ['ai'],
      });
    }
    return Response.json({ jobs: [], items: [], stats: { total: 10, newCount: 10 }, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  fireEvent.click(await screen.findByRole('button', { name: '匹配画像' }));

  const minInput = await screen.findByLabelText('期望月薪底线') as HTMLInputElement;
  expect(minInput.value).toBe('25');
  fireEvent.change(minInput, { target: { value: '35' } });
  fireEvent.change(screen.getByLabelText('目标岗位关键词'), { target: { value: '业务运营总监, AI增长负责人' } });
  fireEvent.click(screen.getByRole('button', { name: '保存并重算全库' }));

  await vi.waitFor(() => {
    expect(posts[0].url).toBe('/api/jobs/profile');
    expect(posts[0].payload).toMatchObject({
      expectedMonthlySalaryK: { min: 35, ideal: 40 },
      targetRoles: ['业务运营总监', 'AI增长负责人'],
      rescore: true,
    });
  });
});

test('AI 沟通页支持新建/关联会话、粘贴 HR 回复即时二筛并更新 5/5 进度清单', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  const conv = {
    id: 1,
    platform: 'boss',
    jobId: '2001',
    hrName: '林女士',
    hrTitle: 'HRBP',
    company: '星辰科技',
    jobTitle: '业务运营总监',
    status: 'active_ai',
    aiMode: true,
    extractedInfo: { location: '上海天河', salary: '40-60k' },
    redLineHit: '',
    unreadCount: 0,
    lastMessageAt: '2026-12-30T02:00:00.000Z',
  };
  let messages: { id: number; conversationId: number; sender: string; content: string; isDraft: boolean; sentAt: string }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      if (url.endsWith('/ingest')) {
        conv.extractedInfo = { ...conv.extractedInfo, schedule: '双休', benefits: '五险一金', responsibilities: '全盘负责电商营收' } as typeof conv.extractedInfo;
        conv.status = 'interview_ready';
        messages = [
          { id: 1, conversationId: 1, sender: 'hr', content: payload.content, isDraft: false, sentAt: '2026-12-30T02:01:00.000Z' },
          { id: 2, conversationId: 1, sender: 'ai', content: '好的，我这边周三晚上方便', isDraft: true, sentAt: '2026-12-30T02:01:01.000Z' },
        ];
        return Response.json({
          ok: true,
          conversation: conv,
          messages,
          decision: 'interview_ready',
          redLineHit: '',
          missingDimensions: [],
        });
      }
      return Response.json({ ok: true, conversation: conv, messages: [] });
    }
    if (url.endsWith('/conversations')) {
      return Response.json({ items: [conv], stats: { total: 1, activeAi: 1, humanTakeover: 0, interviewReady: 0, screenedOut: 0, unreadTotal: 0 } });
    }
    if (url.endsWith('/messages')) {
      return Response.json({ conversation: conv, messages });
    }
    if (url.endsWith('/schedule')) {
      return Response.json({ enabled: false, time: '09:00', keyword: '', city: '', pages: 5, autoEnqueue: false, minScore: 80, dailyLimit: 20, lastRunDate: '', messengerSyncEnabled: false, messengerSyncIntervalMin: 30, messengerSyncLive: false });
    }
    return Response.json({ jobs: [], items: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  expect(document.querySelector('.pm-page.jobs-paper.is-paper')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  expect(await screen.findByLabelText('二筛五维核查进度')).toBeTruthy();
  expect(screen.getByText('已核实 2 / 5')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '粘贴 HR 回复即时二筛' }));
  fireEvent.change(screen.getByPlaceholderText(/粘贴 HR 回复内容/), { target: { value: '双休，五险一金，主要负责全盘电商营收，约个时间视频聊？' } });
  fireEvent.click(screen.getByRole('button', { name: '记录并 AI 二筛' }));

  await vi.waitFor(() => {
    expect(posts[0]).toEqual({
      url: '/api/jobs/conversations/1/ingest',
      payload: { content: '双休，五险一金，主要负责全盘电商营收，约个时间视频聊？', runAnalysis: true },
    });
    expect(screen.getByText('已核实 5 / 5')).toBeTruthy();
    expect(screen.getByRole('button', { name: '复制话术' })).toBeTruthy();
  });
});

test('面试日程中心支持新建约面、冲突提示、导出 .ics 与复制确认话术', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true, interview: { id: 9, ...payload } });
    }
    if (url.endsWith('/interviews')) {
      return Response.json({
        items: [{
          id: 5,
          conversationId: null,
          platform: 'boss',
          jobId: '2001',
          company: '星辰科技',
          jobTitle: '业务运营总监',
          format: 'online',
          round: '一面在线初聊',
          interviewer: '业务 VP',
          meetingPlatform: '腾讯会议',
          proposedTimes: [],
          confirmedTime: '',
          scheduledStartAt: '2026-12-31T19:00',
          durationMin: 45,
          locationOrLink: 'https://meeting.tencent.com/123',
          status: 'confirmed',
          notes: '',
          conflictIds: [6],
          createdAt: '2026-12-30T03:00:00.000Z',
        }],
        stats: { total: 1, pendingConfirm: 0, confirmed: 1, completed: 0, conflictCount: 1 },
      });
    }
    return Response.json({ jobs: [], items: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /面试日程/ }));
  expect(await screen.findByText(/时间重叠或间隔不足 30 分钟/)).toBeTruthy();
  const icsLink = screen.getByRole('link', { name: '导出 .ics 日历' }) as HTMLAnchorElement;
  expect(icsLink.getAttribute('href')).toBe('/api/jobs/interviews/5/ics');

  fireEvent.click(screen.getByRole('button', { name: '复制确认话术' }));
  await vi.waitFor(() => {
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String((writeText.mock.calls[0] as unknown[])[0])).toContain('一面在线初聊');
  });

  fireEvent.click(screen.getByRole('button', { name: '新建约面 / 面聊' }));
  fireEvent.change(screen.getByLabelText('面试公司'), { target: { value: '新公司' } });
  fireEvent.change(screen.getByLabelText('面试岗位'), { target: { value: '增长总监' } });
  fireEvent.change(screen.getByLabelText('面试形式'), { target: { value: 'onsite' } });
  fireEvent.click(screen.getByRole('button', { name: '创建面试日程' }));
  await vi.waitFor(() => {
    expect(posts[0].url).toBe('/api/jobs/interviews');
    expect(posts[0].payload).toMatchObject({ company: '新公司', jobTitle: '增长总监', format: 'onsite' });
  });
});

test('总览漏斗待办联动与面试作战简报弹窗正常加载并可复制反问清单', async () => {
  const writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/prep-brief')) {
      return Response.json({
        interview: { id: 5, company: '星辰科技', jobTitle: '业务运营总监', round: '一面在线初聊', format: 'online', scheduledStartAt: '2026-12-31T19:00' },
        job: { title: '业务运营总监', company: '星辰科技', salary: '40-60K', city: '上海', district: '', experience: '', degree: '', industry: '互联网', scale: '', url: '', matchScore: 90, matchSummary: { reasons: ['同赛道命中'], gates: [] }, description: '负责多渠道业务增长运营' },
        extractedInfo: { location: '上海' },
        redLineHit: '',
        unverifiedDimensions: [{ key: 'schedule', label: '工作作息', question: '是否双休？' }],
        questionsToAsk: [{ category: '待核实 · 工作作息', question: '是否双休？' }],
        starPrompts: [{ title: '多渠道增长操盘', focus: '互联网核心业务', prompt: 'S-T-A-R' }],
      });
    }
    if (url.endsWith('/interviews')) {
      return Response.json({
        items: [{ id: 5, conversationId: null, platform: 'boss', jobId: '2001', company: '星辰科技', jobTitle: '业务运营总监', format: 'online', round: '一面在线初聊', proposedTimes: [], confirmedTime: '', scheduledStartAt: '2026-12-31T19:00', durationMin: 45, locationOrLink: '', status: 'confirmed', notes: '', conflictIds: [], createdAt: '' }],
        stats: { total: 1, pendingConfirm: 0, confirmed: 1, completed: 0, conflictCount: 0 },
      });
    }
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 100, newCount: 90, strongCount: 20, missingJdStrongCount: 15, filteredTotal: 90 },
        funnel: { total: 100, strong: 20, shortlisted: 5, queued: 3, applied: 2, conversations: 2, interviewReady: 1, confirmedInterviews: 1 },
        nextActions: [{ id: 'missing_jd', tone: 'info', title: '15 条高分岗位缺少完整 JD', detail: '补抓后更准', count: 15, actionLabel: '筛出并补抓', target: 'board', preset: 'missing_jd' }],
        cities: [],
        jobs: [],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    return Response.json({ items: [], stats: {}, enabled: false, dailyLimit: 20 });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  expect(await screen.findByLabelText('全链路转化漏斗')).toBeTruthy();
  expect(screen.getByText('15 条高分岗位缺少完整 JD')).toBeTruthy();

  fireEvent.click(screen.getByRole('tab', { name: /面试日程/ }));
  fireEvent.click(await screen.findByRole('button', { name: '作战简报' }));
  expect(await screen.findByRole('dialog', { name: '面试作战简报' })).toBeTruthy();
  expect(screen.getByText('多渠道增长操盘')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '复制反问清单' }));
  await vi.waitFor(() => {
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(String((writeText.mock.calls[0] as unknown[])[0])).toContain('是否双休');
  });
});

test('智能跟进提醒条展示三类统计，跨模块快速定位可跳转会话', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/reminders')) {
      return Response.json({
        items: [],
        stats: { total: 4, upcomingInterviews: 1, staleConversations: 2, appliedNoReply: 1 },
      });
    }
    if (url.includes('/api/jobs/quick-search?q=')) {
      return Response.json({
        query: '示例',
        jobs: [{ platform: 'boss', jobId: 'j1', title: '业务运营总监', company: '星辰科技', city: '上海', salary: '40-60K', matchScore: 90, status: 'new' }],
        conversations: [{ id: 42, platform: 'boss', company: '星辰科技', jobTitle: '业务运营总监', hrName: '林女士', status: 'active_ai' }],
        interviews: [],
      });
    }
    if (url.endsWith('/conversations')) {
      return Response.json({
        items: [{ id: 42, platform: 'boss', jobId: 'j1', hrName: '林女士', hrTitle: '', company: '星辰科技', jobTitle: '业务运营总监', status: 'active_ai', aiMode: true, extractedInfo: {}, redLineHit: '', unreadCount: 0, lastMessageAt: '' }],
        stats: { total: 1, activeAi: 1, humanTakeover: 0, interviewReady: 0, screenedOut: 0, unreadTotal: 0 },
      });
    }
    return Response.json({ jobs: [], items: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  expect(await screen.findByLabelText('跟进提醒')).toBeTruthy();
  expect(screen.getByRole('button', { name: '24h 内面试 1 场' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '沟通停滞 2 条' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '已投无回复 1 条' })).toBeTruthy();

  fireEvent.change(screen.getByLabelText('跨模块快速定位'), { target: { value: '示例' } });
  const convBtn = await screen.findByRole('button', { name: /星辰科技 · 业务运营总监.*林女士/ });
  fireEvent.click(convBtn);
  expect(screen.getByRole('tab', { name: /AI 沟通/ }).getAttribute('aria-selected')).toBe('true');
});

test('个人档案弹窗可加载/保存偏好，沟通页支持标签展示与投递简历预检门禁', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true, runner: { running: false, logs: [] } });
    }
    if (url.startsWith('/api/jobs/dossier')) {
      return Response.json({
        resumeSummary: { headline: '资深业务运营总监', highlights: ['千万级增长标杆'], positioning: '', education: [], experiences: [], recentAchievements: [], currentEmployers: ['示例科技公司A'], blockedCompaniesCount: 8 },
        preferences: { targetCities: ['上海', '深圳'], acceptRelocation: null, acceptBusinessTravel: null, currentStatus: '在职看机会', noticePeriod: '', salaryExpectation: { minK: 25, idealK: 40, note: '' }, workScheduleRule: '双休', preferredRoles: ['业务运营总监'] },
        communicationPolicy: { refuseWechat: true, wechatRefusalTemplate: '不方便加微信', resumeRevisionPolicy: 'evaluate', greetingAskBasics: true, maxAutoFollowupRounds: 4, autoSendResumeOnAsk: false },
        missingFields: [{ key: 'noticePeriod', label: '最快到岗时间', question: '多久到岗？' }],
        customNotes: '',
      });
    }
    if (url.endsWith('/conversations')) {
      return Response.json({
        items: [{ id: 7, platform: 'boss', jobId: '2001', hrName: '王女士', hrTitle: 'HR', company: '目标公司', jobTitle: '业务运营总监', status: 'active_ai', aiMode: true, extractedInfo: {}, redLineHit: '', tags: ['要求加微信-已拒', '待发简历'], followupRound: 1, pendingAction: 'need_send_resume', unreadCount: 0, lastMessageAt: '' }],
        stats: { total: 1, activeAi: 1, humanTakeover: 0, interviewReady: 0, screenedOut: 0, unreadTotal: 0 },
      });
    }
    return Response.json({ jobs: [], items: [], messages: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('button', { name: '我的个人档案' }));
  expect(await screen.findByText(/尚有 1 项偏好待你补充确认/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('最快到岗时间'), { target: { value: '一个月内' } });
  fireEvent.click(screen.getByRole('button', { name: '保存个人档案' }));
  await vi.waitFor(() => {
    expect(posts[0].url).toBe('/api/jobs/dossier');
    expect((posts[0].payload.preferences as Record<string, unknown>).noticePeriod).toBe('一个月内');
  });

  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  expect((await screen.findAllByText('要求加微信-已拒')).length).toBeGreaterThanOrEqual(1);
  fireEvent.click(screen.getByRole('button', { name: '投递附件简历' }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(posts).toHaveLength(1); // 取消确认不发起真实投递

  fireEvent.click(screen.getByRole('button', { name: '预检投递简历' }));
  await vi.waitFor(() => {
    expect(posts[1]).toEqual({ url: '/api/jobs/conversations/7/send-resume', payload: { variant: 'default', live: false } });
  });
});

test('Phase 3：今日新增筛选透传 onlyToday=1、沟通页标签筛选、关联面试横幅与改简历人工审批', async () => {
  const requestedUrls: string[] = [];
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  const conv1 = {
    id: 11, platform: 'boss', jobId: '3001', hrName: '陈女士', hrTitle: 'HR', company: '品牌甲', jobTitle: '业务运营总监',
    status: 'human_takeover', aiMode: false, extractedInfo: {}, redLineHit: '',
    tags: ['要求改简历-合理待审'], followupRound: 1, pendingAction: 'review_resume_revision', unreadCount: 0, lastMessageAt: '',
  };
  const conv2 = {
    id: 12, platform: 'liepin', jobId: '3002', hrName: '赵先生', hrTitle: '猎头', company: '品牌乙', jobTitle: '渠道总监',
    status: 'active_ai', aiMode: true, extractedInfo: {}, redLineHit: '',
    tags: ['高价值跟进'], followupRound: 1, pendingAction: '', unreadCount: 0, lastMessageAt: '',
  };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      if (url.endsWith('/resolve-revision')) {
        const nextStatus = payload.decision === 'approve' ? 'human_takeover' : 'screened_out';
        const nextTag = payload.decision === 'approve' ? '要求改简历-合理已同意' : '要求改简历-无理已拒';
        return Response.json({
          ok: true,
          decision: payload.decision,
          conversation: { ...conv1, status: nextStatus, pendingAction: '', tags: [nextTag] },
          message: { id: 99, conversationId: 11, sender: 'me', content: '草稿内容', isDraft: true, sentAt: '2026-12-30T05:00:00.000Z' },
        });
      }
      return Response.json({ ok: true });
    }
    requestedUrls.push(url);
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 5, newCount: 5, todayNewCount: 2, todayStrongCount: 1, filteredTotal: 5 },
        cities: [],
        jobs: [],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    if (url.endsWith('/conversations')) {
      return Response.json({ items: [conv1, conv2], stats: { total: 2, activeAi: 1, humanTakeover: 1, interviewReady: 0, screenedOut: 0, unreadTotal: 0 } });
    }
    if (url.includes('/conversations/11/messages')) {
      return Response.json({
        conversation: conv1,
        messages: [],
        linkedInterview: { id: 21, company: '品牌甲', jobTitle: '业务运营总监', format: 'online', round: '一面在线初聊', scheduledStartAt: '2026-12-31T15:00', status: 'confirmed' },
      });
    }
    return Response.json({ jobs: [], items: [], messages: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  fireEvent.click(await screen.findByRole('button', { name: '今日新增 (2)' }));
  await vi.waitFor(() => {
    expect(requestedUrls.some(u => u.includes('onlyToday=1'))).toBe(true);
  });

  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  expect(await screen.findByLabelText('关联面试日程')).toBeTruthy();
  expect(screen.getByLabelText('改简历要求审批')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();

  // 标签筛选胶囊过滤
  fireEvent.click(screen.getByRole('button', { name: '高价值跟进' }));
  expect(screen.queryByRole('button', { name: /品牌甲/ })).toBeNull();
  expect(screen.getByRole('button', { name: /品牌乙/ })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '全部标签' }));

  // 点击合理同意修改并生成本地草稿
  fireEvent.click(screen.getByRole('button', { name: '合理 · 同意修改并生成草稿' }));
  await vi.waitFor(() => {
    expect(posts[0]).toEqual({ url: '/api/jobs/conversations/11/resolve-revision', payload: { decision: 'approve' } });
  });
});

test('Phase 4：候选职位 Master-Detail 右侧详情、流程看板流转与单全局活动栏', async () => {
  const posts: { url: string; payload: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      const payload = JSON.parse(String(init.body));
      posts.push({ url, payload });
      return Response.json({ ok: true });
    }
    if (url.startsWith('/api/jobs/overview?')) {
      return Response.json({
        stats: { total: 2, newCount: 2, strongCount: 2, filteredTotal: 2 },
        cities: ['上海'],
        jobs: [
          { platform: 'boss', jobId: 'm1', title: '岗位一号', company: '公司一', city: '上海', salary: '40-60K', tags: [], riskFlags: [], blocked: false, status: 'new', description: '这是一段超过四十个字符的完整职位描述，用来验证右侧详情工作区可直接完整阅读。', matchScore: 91 },
          { platform: 'liepin', jobId: 'm2', title: '岗位二号', company: '公司二', city: '深圳', salary: '35-55K', tags: [], riskFlags: [], blocked: false, status: 'new', description: '第二条岗位的完整职位描述文本，长度超过四十个字符以便触发详情完整展示。', matchScore: 84 },
        ],
        runner: { running: false, logs: [] },
        resumes: [],
      });
    }
    return Response.json({ jobs: [], items: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  expect(await screen.findByLabelText('五步求职自动化流水线')).toBeTruthy();
  expect(screen.getAllByLabelText('引擎活动栏')).toHaveLength(1);

  fireEvent.click(screen.getByRole('tab', { name: /候选职位/ }));
  expect(await screen.findByLabelText('岗位详情工作区')).toBeTruthy();
  expect(screen.getByText(/这是一段超过四十个字符的完整职位描述/)).toBeTruthy();

  fireEvent.click(screen.getByText('岗位二号'));
  expect(await screen.findByText(/第二条岗位的完整职位描述文本/)).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: '流程看板' }));
  expect(await screen.findByLabelText('岗位流程看板')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: '移至有意向' })[0]);
  await vi.waitFor(() => {
    expect(posts[0]).toEqual({
      url: '/api/jobs/status',
      payload: { platform: 'boss', jobId: 'm1', status: 'shortlisted' },
    });
  });
});

test('Phase 4：AI 沟通页常驻铁律状态条、空态能力速览与无「发送」按钮', async () => {
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.endsWith('/screening-rules')) {
      return Response.json({
        minMonthlySalaryK: 30,
        redLines: ['单休'],
        preferredInterviewSlots: [],
        refuseWechat: true,
        resumeRevisionPolicy: 'evaluate',
      });
    }
    if (url.endsWith('/conversations')) {
      return Response.json({ items: [], stats: { total: 0, activeAi: 0, humanTakeover: 0, interviewReady: 0, screenedOut: 0, unreadTotal: 0 } });
    }
    return Response.json({ jobs: [], items: [], stats: {}, runner: {}, resumes: [] });
  });

  render(<ToastProvider><JobsPage /></ToastProvider>);
  expect(document.querySelector('.pm-page.jobs-paper.is-paper')).toBeTruthy();
  fireEvent.click(screen.getByRole('tab', { name: /AI 沟通/ }));
  expect(await screen.findByLabelText('当前沟通铁律与监控状态')).toBeTruthy();
  expect(screen.getByRole('button', { name: '拒加微信：已开启' })).toBeTruthy();
  expect(screen.getByRole('button', { name: '薪资底线：≥30K' })).toBeTruthy();
  expect(screen.getByLabelText('AI 沟通能力速览')).toBeTruthy();
  expect(screen.getAllByLabelText('引擎活动栏')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /发送/ })).toBeNull();
});
