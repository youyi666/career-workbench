import { useCallback, useEffect, useRef, useState } from 'react';
import { useVisibilityInterval } from '../../hooks/useVisibilityInterval';
import { useToast } from '../../components/Toast';
import { MatchDimensionsBar, type MatchDimensions } from './MatchDimensionsBar';
import { FocusTriageDrawer } from './FocusTriageDrawer';
import { CandidateProfileModal } from './CandidateProfileModal';
import { ScreeningChecklist } from './ScreeningChecklist';
import { InterviewSchedulerTab, type InterviewItem, type InterviewPrefill, type InterviewStats } from './InterviewSchedulerTab';
import { OverviewFunnelCard, type FunnelData, type NextActionItem } from './OverviewFunnelCard';
import { QuickSearchBox } from './QuickSearchBox';
import { PersonalDossierModal } from './PersonalDossierModal';
import {
  BriefcaseBusiness,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Coins,
  FileCheck2,
  FileText,
  LayoutDashboard,
  ListChecks,
  MessageSquareText,
  Radar,
  Radio,
  RefreshCw,
  ShieldBan,
  ShieldCheck,
  Sparkles,
  Terminal,
  UserCheck,
} from 'lucide-react';
import { PipelineGuideCard } from './PipelineGuideCard';
import { JobDetailPane } from './JobDetailPane';
import { JobKanbanBoard } from './JobKanbanBoard';
import { CompanyBadge, ScoreRing } from './ScoreRing';
import './JobsPage.css';

type MatchSummary = {
  score: number;
  tier: 'strong' | 'recommended' | 'cautious' | 'low';
  tierLabel: string;
  recommendedResume: string;
  hasJd: boolean;
  reasons: string[];
  gates: string[];
  dimensions?: MatchDimensions;
};

type JobItem = {
  platform: 'boss' | 'liepin';
  jobId: string;
  title: string;
  company: string;
  industry: string;
  scale: string;
  city: string;
  district: string;
  salary: string;
  experience: string;
  degree: string;
  tags: string[];
  recruiterName: string;
  recruiterTitle: string;
  recruiterType: string;
  url: string;
  lastSeenAt: string;
  blocked: boolean;
  blockReason: string;
  riskFlags: string[];
  status: string;
  description?: string;
  descriptionFetchedAt?: string;
  matchScore?: number;
  matchTier?: string;
  matchSummary?: MatchSummary | null;
};

type RunnerProgress = {
  stage: string;
  current: number;
  total: number;
  detail: string;
};

type RunnerTaskSummary = {
  id: string;
  action: string;
  platform: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  running: boolean;
  queued: boolean;
  startedAt: string;
  endedAt: string | null;
  exitCode: number | null;
  progress: RunnerProgress;
};

type RunnerState = {
  id?: string | null;
  status?: 'idle' | 'queued' | 'running' | 'done' | 'failed';
  running: boolean;
  anyActive?: boolean;
  runningCount?: number;
  queuedCount?: number;
  action: string | null;
  platform: string | null;
  startedAt: string | null;
  endedAt: string | null;
  exitCode: number | null;
  logs: string[];
  summaryLogs?: string[];
  rawLogs?: string[];
  totalRawCount?: number;
  progress?: RunnerProgress;
  tasks?: RunnerTaskSummary[];
};

type OverviewResponse = {
  stats: {
    total: number;
    newCount: number;
    shortlistedCount: number;
    appliedCount: number;
    ignoredCount: number;
    blockedCount: number;
    hiddenCount: number;
    strongCount?: number;
    recommendedCount?: number;
    missingJdStrongCount?: number;
    todayNewCount?: number;
    todayStrongCount?: number;
    filteredTotal?: number;
  };
  funnel?: FunnelData;
  nextActions?: NextActionItem[];
  monitorStatus?: {
    lastCrawlAt?: string;
    lastCrawlExitCode?: number;
    lastStrongCount?: number;
    lastAutoEnqueued?: number;
    lastMessengerSyncAt?: string;
    lastMessengerLive?: boolean;
  } | null;
  cities: string[];
  jobs: JobItem[];
  runner: RunnerState;
  resumes: { name: string; updatedAt: string; sizeKb: number }[];
};

type BlocklistData = {
  companies: { name: string; reason: string }[];
  reviewIndustries: string[];
};

type ResumeLiveState = {
  status: string;
  step?: string;
  live?: boolean;
  finished?: boolean;
  platform?: string;
  platformLabel?: string;
  variant?: string;
  variantLabel?: string;
  localPdf?: { name: string; sizeKb: number; updatedAt: string } | null;
  url?: string;
  title?: string;
  remoteBefore?: { existingPdfs?: string[]; uploadBtnTexts?: string[]; title?: string } | null;
  remoteAfter?: { existingPdfs?: string[]; uploadBtnTexts?: string[]; title?: string } | null;
  note?: string;
  frameSeq?: number;
  hasFrame?: boolean;
  frameMtime?: number;
  updatedAt?: string;
};

type EvalResult = {
  recommendedResume: string;
  highlights: string[];
  greeting: string;
  aiReport?: string;
  aiNote?: string;
};

type RemindersResponse = {
  items: { id: string; type: 'upcoming_interview' | 'stale_conversation' | 'applied_no_reply'; tone: 'warn' | 'info'; title: string; detail: string; target: 'board' | 'chat' | 'interviews' }[];
  stats: { total: number; upcomingInterviews: number; staleConversations: number; appliedNoReply: number };
};

type ApplyQueueItem = {
  id: number;
  platform: 'boss' | 'liepin';
  jobId: string;
  resumeVariant: 'default' | 'ai';
  greetingText: string;
  status: 'pending' | 'applying' | 'applied' | 'failed' | 'skipped';
  dryRun: boolean;
  errorMsg: string;
  appliedAt: string;
  createdAt: string;
  title?: string;
  company?: string;
  salary?: string;
  city?: string;
  url?: string;
  matchScore?: number;
};

type ApplyQueueResponse = {
  items: ApplyQueueItem[];
  stats: { pending: number; applying: number; applied: number; failed: number; skipped: number };
  todayApplied: number;
  dailyLimit: number;
};

type ScheduleConfig = {
  enabled: boolean;
  time: string;
  keyword: string;
  city: string;
  pages: number;
  autoEnqueue: boolean;
  minScore: number;
  dailyLimit: number;
  lastRunDate: string;
  messengerSyncEnabled?: boolean;
  messengerSyncIntervalMin?: number;
  messengerSyncLive?: boolean;
  lastMessengerSyncAt?: string;
};

type HrSyncSchedule = {
  messengerSyncEnabled: boolean;
  messengerSyncIntervalMin: number;
  messengerSyncLive: boolean;
  lastMessengerSyncAt: string;
};

// 只读写本表单展示的定时采集字段，避免带回不可见的 HR 同步开关或覆盖最新运行时间。
function scheduleForm(data: ScheduleConfig) {
  const { time, keyword, city, pages, minScore, dailyLimit } = data;
  return { time, keyword, city, pages, minScore, dailyLimit, enabled: data.enabled === true, autoEnqueue: data.autoEnqueue === true };
}

const APPLY_STATUS_LABELS: Record<string, string> = {
  pending: '待投递',
  applying: '执行中',
  applied: '已完成',
  failed: '失败',
  skipped: '已跳过',
};

type HrConversation = {
  id: number;
  platform: string;
  jobId: string;
  hrName: string;
  hrTitle: string;
  company: string;
  jobTitle: string;
  status: 'active_ai' | 'human_takeover' | 'screened_out' | 'interview_ready' | 'closed';
  aiMode: boolean;
  extractedInfo: Record<string, string>;
  redLineHit: string;
  tags?: string[];
  followupRound?: number;
  pendingAction?: string;
  resumeSentAt?: string;
  unreadCount: number;
  lastMessageAt: string;
};

type HrMessage = {
  id: number;
  conversationId: number;
  sender: 'hr' | 'ai' | 'me';
  content: string;
  isDraft: boolean;
  sentAt: string;
};

type ScreeningRules = {
  minMonthlySalaryK: number;
  redLines: string[];
  preferredInterviewSlots: string[];
  refuseWechat?: boolean;
  wechatRefusalTemplate?: string;
  resumeRevisionPolicy?: 'evaluate' | 'refuse_all';
  maxAutoFollowupRounds?: number;
  useAiGateway?: boolean;
};

const CONV_STATUS_LABELS: Record<string, string> = {
  active_ai: 'AI 沟通中',
  human_takeover: '人工接管',
  interview_ready: '待人工约面',
  screened_out: '已淘汰',
  closed: '已关闭',
};

const STATUS_LABELS: Record<string, string> = {
  new: '待看',
  shortlisted: '有意向',
  applied: '已投递',
  ignored: '已忽略',
  blocked: '已屏蔽',
};

const CITY_PRESETS = [
  { label: '长三角', value: '上海,杭州,南京,苏州' },
  { label: '一线+杭州', value: '北京,上海,广州,深圳,杭州' },
  { label: '珠三角', value: '广州,深圳,东莞' },
  { label: '全国', value: '全国' },
];

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error || `请求失败（${res.status}）`);
  return data as T;
}

function renderHighlightedRawLine(line: string, idx: number) {
  const traceMatch = line.match(/^\[TRACE\]\[(NET|DOM|PARSE|SCORE|SQL|PROGRESS)\]\s+(\d{2}:\d{2}:\d{2}\.\d{3})\s+(.*)$/);
  if (traceMatch) {
    const [, tag, ts, body] = traceMatch;
    const tagClass =
      tag === 'NET' ? 'jobs-tok-net' :
      tag === 'DOM' ? 'jobs-tok-dom' :
      tag === 'PARSE' ? 'jobs-tok-parse' :
      tag === 'SCORE' ? 'jobs-tok-score' :
      tag === 'SQL' ? 'jobs-tok-sql' : 'jobs-tok-prog';
    const isJson = body.startsWith('{') && body.endsWith('}');
    const parts = body.split(/(\b(?:latency|elapsed)=[0-9.]+ms\b)/g);
    return (
      <div key={idx} className="jobs-term-raw__line">
        <span className="jobs-tok-ts">{ts} </span>
        <span className={tagClass}>[{tag}]</span>{' '}
        {isJson ? (
          <span className="jobs-tok-json">{body}</span>
        ) : (
          parts.map((part, pIdx) =>
            /^(?:latency|elapsed)=[0-9.]+ms$/.test(part)
              ? <span key={pIdx} className="jobs-tok-ms">{part}</span>
              : <span key={pIdx}>{part}</span>
          )
        )}
      </div>
    );
  }
  const tsMatch = line.match(/^(\[\d{2}:\d{2}:\d{2}\])\s*(.*)$/);
  if (tsMatch) {
    return (
      <div key={idx} className="jobs-term-raw__line">
        <span className="jobs-tok-ts">{tsMatch[1]} </span>
        <span>{tsMatch[2]}</span>
      </div>
    );
  }
  return <div key={idx} className="jobs-term-raw__line">{line}</div>;
}

function DualChannelTerminal({
  runner,
  emptyHint,
  onStop,
  onSelectTask,
}: {
  runner: RunnerState;
  emptyHint: string;
  onStop: (taskId?: string | null) => void;
  onSelectTask?: (taskId: string) => void;
}) {
  const [displayedRaw, setDisplayedRaw] = useState<string[]>([]);
  const [ratePerSec, setRatePerSec] = useState<number>(0);
  const queueRef = useRef<string[]>([]);
  const seenTotalRef = useRef<number>(0);
  const lastRunKeyRef = useRef<string>('');
  const emitTimesRef = useRef<number[]>([]);
  const rawBoxRef = useRef<HTMLDivElement | null>(null);
  const sumBoxRef = useRef<HTMLDivElement | null>(null);

  const summaryLogs = runner.summaryLogs ?? runner.logs ?? [];
  const incomingRaw = runner.rawLogs ?? runner.logs ?? [];
  const totalRawCount = runner.totalRawCount ?? incomingRaw.length;
  const runKey = `${runner.id || ''}|${runner.startedAt || ''}|${runner.action || ''}`;

  useEffect(() => {
    if (runKey !== lastRunKeyRef.current) {
      lastRunKeyRef.current = runKey;
      queueRef.current = [];
      emitTimesRef.current = [];
      setRatePerSec(0);
      if (!runner.running) {
        setDisplayedRaw(incomingRaw.slice(-300));
        seenTotalRef.current = totalRawCount;
        return;
      }
      setDisplayedRaw([]);
      seenTotalRef.current = 0;
    }

    const delta = totalRawCount - seenTotalRef.current;
    if (delta > 0) {
      const fresh = incomingRaw.slice(-Math.min(delta, incomingRaw.length));
      if (runner.running) {
        queueRef.current.push(...fresh);
      } else {
        setDisplayedRaw(incomingRaw.slice(-300));
      }
      seenTotalRef.current = totalRawCount;
    } else if (!runner.running && displayedRaw.length < incomingRaw.length) {
      setDisplayedRaw(incomingRaw.slice(-300));
      seenTotalRef.current = totalRawCount;
    }
  }, [runKey, totalRawCount, incomingRaw, runner.running, displayedRaw.length]);

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      const q = queueRef.current;
      if (q.length > 0) {
        const batchSize = q.length > 40 ? 4 : q.length > 18 ? 2 : 1;
        const popped = q.splice(0, batchSize);
        setDisplayedRaw(prev => {
          const next = prev.length + popped.length > 300
            ? [...prev.slice(prev.length + popped.length - 300), ...popped]
            : [...prev, ...popped];
          return next;
        });
        for (let i = 0; i < popped.length; i += 1) emitTimesRef.current.push(now);
      }
      const cutoff = now - 3000;
      emitTimesRef.current = emitTimesRef.current.filter(t => t >= cutoff);
      const nextRate = Number((emitTimesRef.current.length / 3).toFixed(1));
      setRatePerSec(prev => (prev === nextRate ? prev : nextRate));
    }, 45);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (rawBoxRef.current) rawBoxRef.current.scrollTop = rawBoxRef.current.scrollHeight;
  }, [displayedRaw]);

  useEffect(() => {
    if (sumBoxRef.current) sumBoxRef.current.scrollTop = sumBoxRef.current.scrollHeight;
  }, [summaryLogs.length]);

  const progress = runner.progress || { stage: '', current: 0, total: 0, detail: '' };
  const stageLabel = progress.stage || (runner.running ? '执行中' : runner.endedAt ? '已完成' : '空闲');
  const pct = progress.total > 0 ? Math.min(100, Math.round((progress.current / progress.total) * 100)) : (runner.endedAt && runner.exitCode === 0 ? 100 : 0);
  const counterText = progress.total > 0
    ? `${runner.running ? '进行中' : '进度'} ${progress.current} / ${progress.total} (${pct}%)`
    : runner.running
      ? '引擎运转中...'
      : runner.endedAt
        ? `exit=${runner.exitCode}`
        : '等待任务';

  const tasks = runner.tasks || [];
  const canStopSelected = runner.running || runner.status === 'queued';

  return (
    <div className="jobs-box">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <h2 style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
          <span className={`jobs-dot ${runner.running ? '' : 'jobs-dot--muted'}`} />
          {runner.running
            ? `运行中：${runner.action}（${runner.platform === 'all' ? 'BOSS直聘 + 猎聘' : runner.platform === 'boss' ? 'BOSS直聘' : runner.platform === 'local' ? '本地并发' : runner.platform || '全部'}）`
            : runner.status === 'queued'
              ? `自动排队中：${runner.action}（${runner.platform}，等待通道空闲后自动启动）`
              : runner.endedAt
                ? `最近任务已结束（${runner.action}，exit=${runner.exitCode}）`
                : '运行状态双通道终端：空闲'}
          {(runner.runningCount || 0) > 1 && (
            <span className="jobs-chip jobs-chip--ok">并发 {runner.runningCount} 个任务</span>
          )}
          {(runner.queuedCount || 0) > 0 && (
            <span className="jobs-chip jobs-chip--warn">排队 {runner.queuedCount}</span>
          )}
        </h2>
        <button type="button" className="jobs-btn jobs-btn--danger jobs-btn--sm" disabled={!canStopSelected} onClick={() => onStop(runner.id)}>
          {runner.status === 'queued' ? '取消排队' : '停止当前任务'}
        </button>
      </div>

      {tasks.length > 1 && onSelectTask && (
        <div className="jobs-task-strip" aria-label="并发任务切换">
          {tasks.map(t => (
            <button
              key={t.id}
              type="button"
              className={`jobs-task-pill ${t.id === runner.id ? 'is-selected' : ''}`}
              onClick={() => onSelectTask(t.id)}
            >
              <span className={`jobs-task-pill__dot is-${t.status}`} />
              <span>{t.progress?.stage || t.action}</span>
              <span style={{ color: 'var(--muted)' }}>
                {t.platform === 'local' ? '本地' : t.platform}
                {t.status === 'queued' ? ' · 排队' : t.status === 'running' ? ' · 运行中' : ''}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="jobs-term-grid">
        {/* 左屏：人类可读任务进度面板 */}
        <div className="jobs-term-left">
          <div className="jobs-term-progress-head">
            <span className={`jobs-term-stage ${runner.running ? 'is-active' : ''}`}>
              {stageLabel}
            </span>
            <span className="jobs-term-counter">{counterText}</span>
          </div>
          <div className="jobs-term-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div
              className={`jobs-term-bar__fill ${runner.running && progress.total === 0 ? 'is-indeterminate' : ''}`}
              style={runner.running && progress.total === 0 ? undefined : { width: `${pct}%` }}
            />
          </div>
          {progress.detail && <div className="jobs-term-detail" title={progress.detail}>{progress.detail}</div>}
          <div ref={sumBoxRef} className="jobs-term-summary">
            {summaryLogs.length > 0 ? (
              summaryLogs.map((line, i) => (
                <div key={i} className="jobs-term-summary__line">{line}</div>
              ))
            ) : (
              <div style={{ color: 'var(--muted)' }}>{emptyHint}</div>
            )}
          </div>
        </div>

        {/* 右屏：底层引擎实时流（Raw Engine Stream） */}
        <div className="jobs-term-right">
          <div className="jobs-term-stream-bar">
            <div className="jobs-term-stream-bar__left">
              <span>ENGINE STREAM</span>
              <span className={`jobs-term-live-badge ${runner.running ? '' : 'is-idle'}`}>
                <span className="jobs-term-live-dot" />
                {runner.running ? 'LIVE' : 'IDLE'}
              </span>
            </div>
            <div className="jobs-term-stream-bar__left">
              <span className="jobs-term-rate">{ratePerSec.toFixed(1)} lines/s</span>
              <span>· {totalRawCount}L</span>
            </div>
          </div>
          <div ref={rawBoxRef} className="jobs-term-raw">
            {displayedRaw.length > 0 ? (
              displayedRaw.map((line, i) => renderHighlightedRawLine(line, i))
            ) : (
              <div className="jobs-tok-ts">// awaiting telemetry stream [NET] [DOM] [PARSE] [SCORE] [SQL] ...</div>
            )}
            {runner.running && <span className="jobs-term-cursor" aria-hidden="true" />}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function JobsPage() {
  const { toast } = useToast();
  const [tab, setTab] = useState<'overview' | 'board' | 'apply' | 'chat' | 'interviews' | 'resume' | 'blocklist'>('overview');
  const [queueFilter, setQueueFilter] = useState<'all' | 'pending' | 'applied' | 'failed'>('all');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // 筛选条件
  const [q, setQ] = useState('');
  const [platform, setPlatform] = useState('');
  const [status, setStatus] = useState('new');
  const [city, setCity] = useState('');
  const [sort, setSort] = useState<'match' | 'recent'>('match');
  const [onlyHidden, setOnlyHidden] = useState(false);
  const [minScore, setMinScore] = useState<number>(0);
  const [hasJd, setHasJd] = useState<'' | '1' | '0'>('');
  const [hideGates, setHideGates] = useState(false);
  const [onlyToday, setOnlyToday] = useState(false);
  const [boardView, setBoardView] = useState<'split' | 'kanban'>('split');
  const [activeJobKey, setActiveJobKey] = useState<string>('');
  const [dockExpanded, setDockExpanded] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  const [focusOpen, setFocusOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [dossierOpen, setDossierOpen] = useState(false);
  const [chatResumeVariant, setChatResumeVariant] = useState<'default' | 'ai'>('default');
  const [scoring, setScoring] = useState(false);

  // 采集表单（合并双平台）
  const [crawlKeyword, setCrawlKeyword] = useState('业务运营总监');
  const [crawlCity, setCrawlCity] = useState('广州');
  const [syncVariant, setSyncVariant] = useState<'default' | 'ai'>('default');
  const [syncFormat, setSyncFormat] = useState<'boss_docx' | 'zh_pdf' | 'bilingual_pdf'>('boss_docx');
  const [syncRebuild, setSyncRebuild] = useState(true);
  const [runner, setRunner] = useState<RunnerState>({ running: false, action: null, platform: null, startedAt: null, endedAt: null, exitCode: null, logs: [] });
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  // 自动投递队列 & 定时采集调度
  const [applyQueue, setApplyQueue] = useState<ApplyQueueResponse | null>(null);
  const [queueDrafts, setQueueDrafts] = useState<Record<number, { greetingText: string; resumeVariant: 'default' | 'ai' }>>({});
  const [schedule, setSchedule] = useState<ScheduleConfig>({
    enabled: false,
    time: '09:00',
    keyword: '业务运营总监,增长负责人',
    city: '上海,深圳,杭州',
    pages: 10,
    autoEnqueue: false,
    minScore: 80,
    dailyLimit: 20,
    lastRunDate: '',
  });
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [hrSchedule, setHrSchedule] = useState<HrSyncSchedule>({
    messengerSyncEnabled: false,
    messengerSyncIntervalMin: 30,
    messengerSyncLive: false,
    lastMessengerSyncAt: '',
  });
  const [savingHrSchedule, setSavingHrSchedule] = useState(false);

  // HR 沟通与二筛 / 面试日程
  const [conversations, setConversations] = useState<HrConversation[]>([]);
  const [convFilter, setConvFilter] = useState<'all' | 'active_ai' | 'interview_ready' | 'human_takeover' | 'screened_out'>('all');
  const [convTagFilter, setConvTagFilter] = useState<string>('all');
  const [convSearch, setConvSearch] = useState<string>('');
  const [convStats, setConvStats] = useState({ total: 0, activeAi: 0, humanTakeover: 0, interviewReady: 0, screenedOut: 0, unreadTotal: 0 });
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messagesByConv, setMessagesByConv] = useState<Record<number, HrMessage[]>>({});
  const [linkedInterviewByConv, setLinkedInterviewByConv] = useState<Record<number, InterviewItem | null>>({});
  const activeMessages = (activeConvId && messagesByConv[activeConvId]) || [];
  const [draftsByConv, setDraftsByConv] = useState<Record<number, string>>({});
  const manualReply = (activeConvId && draftsByConv[activeConvId]) || '';
  const [composerMode, setComposerMode] = useState<'draft' | 'hr_ingest'>('draft');
  const [hrPasteText, setHrPasteText] = useState('');
  const [ingestingHr, setIngestingHr] = useState(false);
  const [newConvOpen, setNewConvOpen] = useState(false);
  const [newConvForm, setNewConvForm] = useState({ platform: 'boss' as 'boss' | 'liepin', company: '', jobTitle: '', hrName: '', initialHrMessage: '' });
  const [savingDraft, setSavingDraft] = useState(false);
  const [showRulesBox, setShowRulesBox] = useState(false);
  const [screeningRules, setScreeningRules] = useState<ScreeningRules>({ minMonthlySalaryK: 25, redLines: [], preferredInterviewSlots: [] });
  const [redLinesInput, setRedLinesInput] = useState('');
  const [slotsInput, setSlotsInput] = useState('');
  const [interviews, setInterviews] = useState<InterviewItem[]>([]);
  const [interviewStats, setInterviewStats] = useState<InterviewStats>({ total: 0, pendingConfirm: 0, confirmed: 0, completed: 0, conflictCount: 0 });
  const [interviewPrefill, setInterviewPrefill] = useState<InterviewPrefill | null>(null);
  const [reminders, setReminders] = useState<RemindersResponse>({ items: [], stats: { total: 0, upcomingInterviews: 0, staleConversations: 0, appliedNoReply: 0 } });

  // 屏蔽名单
  const [blocklist, setBlocklist] = useState<BlocklistData>({ companies: [], reviewIndustries: [] });
  const [newBlockName, setNewBlockName] = useState('');
  const [newBlockReason, setNewBlockReason] = useState('前雇主');
  const [industriesInput, setIndustriesInput] = useState('');

  // AI 评估弹窗
  const [evalTarget, setEvalTarget] = useState<JobItem | null>(null);
  const [evalResult, setEvalResult] = useState<EvalResult | null>(null);
  const [evalJd, setEvalJd] = useState('');
  const [evalBusy, setEvalBusy] = useState(false);
  const [resumeLive, setResumeLive] = useState<ResumeLiveState>({ status: 'idle', hasFrame: false, finished: false });
  const [showLiveViewport, setShowLiveViewport] = useState(true);

  const loadResumeLiveState = useCallback(async () => {
    try {
      const data = await requestJson<ResumeLiveState>('/api/jobs/resume-sync/live-state');
      setResumeLive(data);
    } catch {
      // 忽略单次拉取错误
    }
  }, []);

  const loadOverview = useCallback(async () => {
    setError('');
    const params = new URLSearchParams();
    if (platform) params.set('platform', platform);
    if (status) params.set('status', status);
    if (city) params.set('city', city);
    if (q.trim()) params.set('q', q.trim());
    if (onlyHidden) params.set('onlyHidden', '1');
    if (minScore > 0) params.set('minScore', String(minScore));
    if (hasJd) params.set('hasJd', hasJd);
    if (hideGates) params.set('hideGates', '1');
    if (onlyToday) params.set('onlyToday', '1');
    params.set('sort', sort);
    try {
      const data = await requestJson<OverviewResponse>(`/api/jobs/overview?${params.toString()}`);
      setOverview(data);
      setRunner(data.runner);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [platform, status, city, q, onlyHidden, minScore, hasJd, hideGates, onlyToday, sort]);

  const loadBlocklist = useCallback(async () => {
    try {
      const data = await requestJson<BlocklistData>('/api/jobs/blocklist');
      setBlocklist(data);
      setIndustriesInput((data.reviewIndustries || []).join(', '));
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取屏蔽名单失败');
    }
  }, [toast]);

  const loadApplyData = useCallback(async () => {
    try {
      const [qData, sData] = await Promise.all([
        requestJson<ApplyQueueResponse>('/api/jobs/apply-queue'),
        requestJson<ScheduleConfig>('/api/jobs/schedule'),
      ]);
      setApplyQueue(qData);
      setSchedule({ ...scheduleForm(sData), lastRunDate: sData.lastRunDate });
      setHrSchedule({
        messengerSyncEnabled: sData.messengerSyncEnabled === true,
        messengerSyncIntervalMin: Number(sData.messengerSyncIntervalMin || 30),
        messengerSyncLive: sData.messengerSyncLive === true,
        lastMessengerSyncAt: sData.lastMessengerSyncAt || '',
      });
      setQueueDrafts(prev => {
        const next = { ...prev };
        for (const item of qData.items) {
          if (!next[item.id]) {
            next[item.id] = { greetingText: item.greetingText || '', resumeVariant: item.resumeVariant || 'default' };
          }
        }
        return next;
      });
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取自动投递队列失败');
    }
  }, [toast]);

  const loadChatAndInterviews = useCallback(async () => {
    try {
      const [cData, iData, rData, remData] = await Promise.all([
        requestJson<{ items: HrConversation[]; stats: typeof convStats }>('/api/jobs/conversations'),
        requestJson<{ items: InterviewItem[]; stats: typeof interviewStats }>('/api/jobs/interviews'),
        requestJson<ScreeningRules>('/api/jobs/screening-rules'),
        requestJson<RemindersResponse>('/api/jobs/reminders').catch(() => ({
          items: [],
          stats: { total: 0, upcomingInterviews: 0, staleConversations: 0, appliedNoReply: 0 },
        })),
      ]);
      setConversations(cData.items || []);
      setConvStats(cData.stats);
      setInterviews(iData.items || []);
      setInterviewStats(iData.stats);
      setReminders(remData || { items: [], stats: { total: 0, upcomingInterviews: 0, staleConversations: 0, appliedNoReply: 0 } });
      setScreeningRules(rData);
      setRedLinesInput((rData.redLines || []).join(', '));
      setSlotsInput((rData.preferredInterviewSlots || []).join('\n'));
      if (!activeConvId && cData.items?.length) {
        setActiveConvId(cData.items[0].id);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取沟通与面试数据失败');
    }
  }, [toast, activeConvId]);

  const loadConvMessages = useCallback(async (id: number) => {
    try {
      const data = await requestJson<{ conversation: HrConversation; messages: HrMessage[]; linkedInterview?: InterviewItem | null }>(`/api/jobs/conversations/${id}/messages`);
      setMessagesByConv(prev => ({ ...prev, [id]: data.messages || [] }));
      setLinkedInterviewByConv(prev => ({ ...prev, [id]: data.linkedInterview || null }));
    } catch (e) {
      toast(e instanceof Error ? e.message : '读取聊天记录失败');
    }
  }, [toast]);

  useEffect(() => {
    const t = setTimeout(() => { void loadOverview(); }, 180);
    return () => clearTimeout(t);
  }, [loadOverview]);

  useEffect(() => {
    setSelectedKeys([]);
  }, [platform, status, city, q, onlyHidden, minScore, hasJd, hideGates, onlyToday, sort]);

  useEffect(() => {
    void loadApplyData();
    void loadChatAndInterviews();
  }, [loadApplyData, loadChatAndInterviews]);

  useEffect(() => {
    if (tab === 'blocklist') void loadBlocklist();
    if (tab === 'apply' || tab === 'overview') void loadApplyData();
    if (tab === 'chat' || tab === 'interviews') void loadChatAndInterviews();
    if (tab === 'resume') void loadResumeLiveState();
  }, [tab, loadBlocklist, loadApplyData, loadChatAndInterviews, loadResumeLiveState]);

  const isResumeSyncActive = Boolean(
    (runner.tasks || []).some(t => (t.action === 'resume_sync_dry_run' || t.action === 'resume_sync_live') && (t.running || t.queued))
    || ((runner.action === 'resume_sync_dry_run' || runner.action === 'resume_sync_live') && runner.running)
    || resumeLive.status === 'running'
  );

  useVisibilityInterval(() => {
    void loadResumeLiveState();
  }, tab === 'resume' && isResumeSyncActive ? 700 : null);

  useEffect(() => {
    if (tab === 'chat' && activeConvId) {
      void loadConvMessages(activeConvId);
    }
  }, [tab, activeConvId, loadConvMessages]);

  const isAnyTaskActive = Boolean(runner.anyActive || runner.running || runner.status === 'queued');
  const isCrawlActive = Boolean((runner.tasks || []).some(t => t.action === 'crawl' && (t.running || t.queued)) || (runner.action === 'crawl' && runner.running));

  useVisibilityInterval(() => {
    void (async () => {
      try {
        const qs = selectedTaskId ? `?taskId=${encodeURIComponent(selectedTaskId)}` : '';
        const next = await requestJson<RunnerState>(`/api/jobs/runner${qs}`);
        setRunner(next);
        if (!next.anyActive && !next.running) {
          void loadOverview();
          void loadApplyData();
          void loadChatAndInterviews();
        }
      } catch {
        // 忽略单次轮询失败
      }
    })();
  }, isAnyTaskActive ? 500 : null);

  async function handleSelectTask(taskId: string) {
    setSelectedTaskId(taskId);
    try {
      const next = await requestJson<RunnerState>(`/api/jobs/runner?taskId=${encodeURIComponent(taskId)}`);
      setRunner(next);
    } catch {
      // 忽略单次切换错误
    }
  }

  async function handleRescore() {
    setScoring(true);
    try {
      const res = await requestJson<{ total: number; strong: number; recommended: number }>('/api/jobs/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      toast(`已重算 ${res.total} 条：强烈推荐 ${res.strong} 条，建议投递 ${res.recommended} 条`);
      void loadOverview();
    } catch (e) {
      toast(e instanceof Error ? e.message : '重算匹配分失败');
    } finally {
      setScoring(false);
    }
  }

  async function handleEnqueueJob(job: JobItem) {
    try {
      const res = await requestJson<{ added: number; reactivated: number; skipped: number }>('/api/jobs/apply-queue/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: job.platform, jobId: job.jobId }),
      });
      if (res.added + res.reactivated > 0) toast(`已加入投递队列：${job.title}`);
      else toast('该岗位已在投递队列中');
      if (tab === 'apply') void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '加入队列失败');
    }
  }

  async function handleEnqueueHighScore() {
    try {
      const res = await requestJson<{ added: number; reactivated: number; matched: number }>('/api/jobs/apply-queue/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minScore: schedule.minScore, limit: 30 }),
      });
      toast(`匹配 ≥${schedule.minScore} 分共 ${res.matched} 条：新入队 ${res.added + res.reactivated} 条`);
      void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '一键入队失败');
    }
  }

  async function handleSaveSchedule() {
    setSavingSchedule(true);
    try {
      const res = await requestJson<{ schedule: ScheduleConfig }>('/api/jobs/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scheduleForm(schedule)),
      });
      setSchedule({ ...scheduleForm(res.schedule), lastRunDate: res.schedule.lastRunDate });
      toast('定时采集与自动入队配置已保存');
      void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存配置失败');
    } finally {
      setSavingSchedule(false);
    }
  }

  async function handleSaveQueueItem(id: number) {
    const draft = queueDrafts[id];
    if (!draft) return;
    try {
      await requestJson(`/api/jobs/apply-queue/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      });
      toast('已保存该条队列话术与简历版本');
      void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败');
    }
  }

  async function handleRemoveQueueItem(id: number) {
    try {
      await requestJson(`/api/jobs/apply-queue/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ remove: true }),
      });
      toast('已从投递队列移出');
      void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '移出失败');
    }
  }

  async function handleRunApplyQueue(live: boolean) {
    if (typeof live !== 'boolean') return;
    if (live === true) {
      if (window.confirm(`确认开始真实自动投递吗？\n今日已投 ${applyQueue?.todayApplied ?? 0} / ${schedule.dailyLimit} 条，每条间隔 15–35 秒，遇安全滑块将立即暂停。`) !== true) {
        return;
      }
    }
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/apply-queue/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ live, dailyLimit: schedule.dailyLimit, limit: 20 }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued
        ? '浏览器通道占用中：自动投递已加入排队，空闲后自动启动（不影响采集）'
        : live ? '已启动真实自动投递队列' : '已启动 Dry-run 投递预检（不发送消息）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动投递队列失败');
    }
  }

  async function handleRunMessengerSync(live: boolean) {
    if (typeof live !== 'boolean') return;
    if (live === true && window.confirm('确认启用 LIVE 同步吗？将访问平台并运行 AI 二筛，可能触发自动回复。不会发送本地草稿。') !== true) return;
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/messenger/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: 'all', live }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued
        ? '浏览器通道占用中：HR 消息同步已加入排队，空闲后自动启动（不影响采集）'
        : live ? '已启动 HR 消息 LIVE 同步，不代表平台已发送回复' : '已启动 HR 消息 Dry-run 同步（仅存草稿）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动消息同步失败');
    }
  }

  async function handleSaveScreeningRules() {
    try {
      await requestJson('/api/jobs/screening-rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          minMonthlySalaryK: screeningRules.minMonthlySalaryK,
          redLines: redLinesInput.split(/[,，]/).map(s => s.trim()).filter(Boolean),
          preferredInterviewSlots: slotsInput.split('\n').map(s => s.trim()).filter(Boolean),
          refuseWechat: screeningRules.refuseWechat !== false,
          wechatRefusalTemplate: screeningRules.wechatRefusalTemplate,
          resumeRevisionPolicy: screeningRules.resumeRevisionPolicy || 'evaluate',
          maxAutoFollowupRounds: screeningRules.maxAutoFollowupRounds || 4,
        }),
      });
      toast('二筛规则与沟通铁律已保存');
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存二筛规则失败');
    }
  }

  async function handleSendResumeInChat(conv: HrConversation, live: boolean) {
    if (typeof live !== 'boolean') return;
    if (live === true) {
      const label = chatResumeVariant === 'ai' ? 'AI 增效专项版' : '通用运营总监版';
      if (window.confirm(`确认在 ${conv.platform === 'boss' ? 'BOSS直聘' : '猎聘'} 会话中向「${conv.company || conv.hrName}」真实投递「${label}」附件简历吗？`) !== true) {
        return;
      }
    }
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>(`/api/jobs/conversations/${conv.id}/send-resume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variant: chatResumeVariant, live }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued
        ? '浏览器通道占用中：投递附件简历已加入排队'
        : live ? '已启动平台内投递附件简历' : '已启动附件简历投递 Dry-run 预检（截图留证）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动投递附件简历失败');
    }
  }

  async function handleDeliverReplyInChat(conv: HrConversation, content: string, live: boolean) {
    if (typeof live !== 'boolean' || !content.trim()) return;
    if (live === true) {
      if (window.confirm(`确认向「${conv.company || conv.hrName}」真实回传这条回复吗？\n\n${content}`) !== true) {
        return;
      }
    }
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>(`/api/jobs/conversations/${conv.id}/deliver-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, live }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued
        ? '浏览器通道占用中：回复回传已加入排队'
        : live ? '已启动平台内回复回传' : '已启动平台回传 Dry-run 预检（不真正发出）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动回复回传失败');
    }
  }

  async function handleToggleConvMode(conv: HrConversation, patch: { aiMode?: boolean; status?: string; redLineHit?: string; tags?: string[]; pendingAction?: string; resumeSentAt?: string }) {
    try {
      const res = await requestJson<{ conversation?: HrConversation }>(`/api/jobs/conversations/${conv.id}/mode`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.conversation) {
        setConversations(prev => prev.map(c => c.id === conv.id ? res.conversation! : c));
      }
      toast('已更新会话状态');
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '更新状态失败');
    }
  }

  async function handleResolveRevision(conv: HrConversation, decision: 'approve' | 'reject') {
    try {
      const res = await requestJson<{ conversation: HrConversation; message: HrMessage }>(`/api/jobs/conversations/${conv.id}/resolve-revision`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision }),
      });
      setConversations(prev => prev.map(c => c.id === conv.id ? res.conversation : c));
      setMessagesByConv(prev => ({ ...prev, [conv.id]: [...(prev[conv.id] || []), res.message] }));
      toast(decision === 'approve' ? '已同意修改并生成本地回复草稿（未发出）' : '已标记拒绝并淘汰，并生成本地婉拒草稿');
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '处理改简历审批失败');
    }
  }

  async function handleRunDailyPipeline() {
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/daily-pipeline', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          keyword: crawlKeyword.trim(),
          city: crawlCity.trim(),
          pages: 10,
          autoEnqueue: false,
        }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued
        ? '监控闭环已加入排队，空闲后自动启动'
        : '已启动今日监控闭环（采集 → 重算 → 标高价值，不自动投递）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动今日监控闭环失败');
    }
  }

  async function handleSaveHrSchedule() {
    if (hrSchedule.messengerSyncLive === true && window.confirm('确认允许后台定时 HR 同步使用 LIVE 模式吗？将访问平台并可能自动回复。') !== true) {
      return;
    }
    setSavingHrSchedule(true);
    try {
      const res = await requestJson<{ schedule: ScheduleConfig }>('/api/jobs/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messengerSyncEnabled: hrSchedule.messengerSyncEnabled === true,
          messengerSyncIntervalMin: Math.max(10, Math.min(Number(hrSchedule.messengerSyncIntervalMin) || 30, 360)),
          messengerSyncLive: hrSchedule.messengerSyncLive === true,
        }),
      });
      setHrSchedule({
        messengerSyncEnabled: res.schedule.messengerSyncEnabled === true,
        messengerSyncIntervalMin: Number(res.schedule.messengerSyncIntervalMin || 30),
        messengerSyncLive: res.schedule.messengerSyncLive === true,
        lastMessengerSyncAt: res.schedule.lastMessengerSyncAt || '',
      });
      toast('HR 定时同步策略已保存');
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存 HR 同步策略失败');
    } finally {
      setSavingHrSchedule(false);
    }
  }

  async function handleStartConversationFromJob(job: JobItem) {
    try {
      const res = await requestJson<{ conversation: HrConversation; messages: HrMessage[] }>('/api/jobs/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: job.platform, jobId: job.jobId }),
      });
      setActiveConvId(res.conversation.id);
      setMessagesByConv(prev => ({ ...prev, [res.conversation.id]: res.messages || [] }));
      setConvFilter('all');
      setComposerMode('hr_ingest');
      setFocusOpen(false);
      setTab('chat');
      toast(`已关联会话：${res.conversation.company || res.conversation.jobTitle}`);
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '创建 HR 会话失败');
    }
  }

  async function handleCreateManualConversation() {
    if (!newConvForm.company.trim() && !newConvForm.hrName.trim()) {
      toast('请至少填写公司名或 HR 姓名');
      return;
    }
    try {
      const res = await requestJson<{ conversation: HrConversation; messages: HrMessage[] }>('/api/jobs/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: newConvForm.platform,
          company: newConvForm.company.trim(),
          jobTitle: newConvForm.jobTitle.trim() || '在线沟通岗位',
          hrName: newConvForm.hrName.trim() || 'HR',
          initialHrMessage: newConvForm.initialHrMessage.trim(),
        }),
      });
      setActiveConvId(res.conversation.id);
      setMessagesByConv(prev => ({ ...prev, [res.conversation.id]: res.messages || [] }));
      setNewConvForm({ platform: 'boss', company: '', jobTitle: '', hrName: '', initialHrMessage: '' });
      setNewConvOpen(false);
      setConvFilter('all');
      setComposerMode('hr_ingest');
      toast(res.conversation.status === 'interview_ready' ? '已建档并触发待确认约面' : '已创建 HR 会话并完成初筛');
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '创建会话失败');
    }
  }

  async function handleIngestHrReply(convId: number) {
    const content = hrPasteText.trim();
    if (!content || ingestingHr) return;
    setIngestingHr(true);
    try {
      const res = await requestJson<{
        conversation: HrConversation;
        messages: HrMessage[];
        decision: string;
        redLineHit: string;
        missingDimensions: string[];
      }>(`/api/jobs/conversations/${convId}/ingest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, runAnalysis: true }),
      });
      setConversations(prev => prev.map(c => c.id === convId ? res.conversation : c));
      setMessagesByConv(prev => ({ ...prev, [convId]: res.messages || [] }));
      setHrPasteText('');
      if (res.decision === 'interview_ready') {
        toast('五维达标或收到约面：已生成待确认面试日程与回复草稿');
      } else if (res.decision === 'screened_out') {
        toast(`命中底线（${res.redLineHit}）：已标记淘汰并生成婉拒草稿`);
      } else if (res.decision === 'ask_followup') {
        toast(`已提取信息并生成追问草稿（待核 ${res.missingDimensions.length} 项）`);
      } else {
        toast('已记录 HR 回复');
      }
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '二筛解析失败');
    } finally {
      setIngestingHr(false);
    }
  }

  async function handleSaveDraft(convId: number) {
    const content = manualReply.trim();
    if (!content || savingDraft) return;
    setSavingDraft(true);
    try {
      await requestJson(`/api/jobs/conversations/${convId}/drafts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content }),
      });
      setDraftsByConv(prev => prev[convId] === manualReply ? { ...prev, [convId]: '' } : prev);
      toast('已保存本地草稿，未发送给 HR');
      void loadConvMessages(convId);
      void loadChatAndInterviews();
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存本地草稿失败');
    } finally {
      setSavingDraft(false);
    }
  }

  async function handleSetStatus(job: JobItem, nextStatus: string) {
    const targetKey = `${job.platform}:${job.jobId}`;
    setOverview(prev => {
      if (!prev) return prev;
      const shouldRemove = status !== 'all' && status !== nextStatus;
      const nextJobs = shouldRemove
        ? prev.jobs.filter(item => `${item.platform}:${item.jobId}` !== targetKey)
        : prev.jobs.map(item => `${item.platform}:${item.jobId}` === targetKey ? { ...item, status: nextStatus } : item);
      return { ...prev, jobs: nextJobs };
    });
    setSelectedKeys(prev => prev.filter(k => k !== targetKey));
    try {
      await requestJson('/api/jobs/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: job.platform, jobId: job.jobId, status: nextStatus }),
      });
      toast(`已标记为「${STATUS_LABELS[nextStatus] || nextStatus}」`);
      void loadOverview();
    } catch (e) {
      toast(e instanceof Error ? e.message : '更新状态失败');
      void loadOverview();
    }
  }

  function toggleSelectJob(job: JobItem) {
    const key = `${job.platform}:${job.jobId}`;
    setSelectedKeys(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);
  }

  function parseSelectedItems() {
    return selectedKeys.map(key => {
      const idx = key.indexOf(':');
      return { platform: key.slice(0, idx), jobId: key.slice(idx + 1) };
    });
  }

  async function handleBatchStatus(nextStatus: string) {
    const items = parseSelectedItems();
    if (!items.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await requestJson<{ updated: number }>('/api/jobs/batch-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items, status: nextStatus }),
      });
      setSelectedKeys([]);
      toast(`已批量更新 ${res.updated} 条为「${STATUS_LABELS[nextStatus] || nextStatus}」`);
      void loadOverview();
    } catch (e) {
      toast(e instanceof Error ? e.message : '批量更新失败');
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleBatchEnqueue() {
    const items = parseSelectedItems();
    if (!items.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const res = await requestJson<{ added: number; reactivated: number; skipped: number }>('/api/jobs/apply-queue/enqueue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items }),
      });
      setSelectedKeys([]);
      toast(`批量入队完成：新增 ${res.added + res.reactivated} 条，已在队列 ${res.skipped} 条`);
      void loadApplyData();
    } catch (e) {
      toast(e instanceof Error ? e.message : '批量入队失败');
    } finally {
      setBatchBusy(false);
    }
  }

  async function handleEnrichJob(job: JobItem) {
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'enrich', platform: job.platform, jobId: job.jobId, limit: 1, background: true }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(res.queued ? '补抓 JD 已加入平台排队，空闲后自动启动' : `已启动补抓 JD：${job.title}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '补抓 JD 失败');
    }
  }

  async function handleEnrichStrongMissing() {
    const targetPlat = (platform === 'boss' || platform === 'liepin') ? platform : 'boss';
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'enrich',
          platform: targetPlat,
          limit: 20,
          status: status === 'shortlisted' ? 'shortlisted' : 'new',
          background: true,
        }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      const label = targetPlat === 'boss' ? 'BOSS直聘' : '猎聘';
      toast(res.queued ? `${label} 补抓 JD 已加入排队` : `已启动 ${label} 批量补抓缺 JD（最多 20 条）`);
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动补抓 JD 失败');
    }
  }

  async function handleQuickBlockCompany(job: JobItem) {
    const name = job.company.trim();
    if (!name) return;
    if (window.confirm(`确认将「${name}」加入屏蔽名单并重算全库吗？`) !== true) return;
    try {
      const latest = await requestJson<BlocklistData>('/api/jobs/blocklist');
      await persistBlocklist([...(latest.companies || []), { name, reason: '初筛快速拉黑' }], latest.reviewIndustries || []);
    } catch (e) {
      toast(e instanceof Error ? e.message : '拉黑公司失败');
    }
  }

  function openScheduleInterview(prefill: InterviewPrefill) {
    setInterviewPrefill(prefill);
    setTab('interviews');
  }

  async function handleCopyGreeting(text: string, message = '已复制打招呼话术') {
    try {
      await navigator.clipboard.writeText(text);
      toast(message);
    } catch {
      toast('复制失败，请手动选中复制');
    }
  }

  function handleOverviewNavigate(target: NextActionItem['target'], preset?: NextActionItem['preset']) {
    if (target === 'board') {
      if (preset === 'missing_jd') {
        setStatus('new');
        setMinScore(65);
        setHasJd('0');
        setHideGates(false);
        setOnlyToday(false);
      } else if (preset === 'strong') {
        setStatus('new');
        setMinScore(80);
        setHasJd('');
        setHideGates(false);
        setOnlyToday(false);
      } else if (preset === 'today') {
        setStatus('new');
        setMinScore(0);
        setHasJd('');
        setHideGates(false);
        setOnlyToday(true);
      }
      setTab('board');
      return;
    }
    setTab(target);
  }

  function resetBoardFilters() {
    setQ('');
    setPlatform('');
    setStatus('new');
    setCity('');
    setSort('match');
    setOnlyHidden(false);
    setMinScore(0);
    setHasJd('');
    setHideGates(false);
    setOnlyToday(false);
  }

  async function handleRunAction(
    action: 'login' | 'crawl',
    targetPlatform: 'all' | 'boss' | 'liepin',
  ) {
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          platform: targetPlatform,
          keyword: crawlKeyword.trim(),
          city: crawlCity.trim(),
          pages: 10,
          background: action === 'crawl',
        }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast(
        res.queued
          ? '目标平台通道占用中：已加入自动排队，空闲后立即启动'
          : action === 'crawl'
            ? '已启动双平台全自动采集（可同时操作简历、队列、面试等其他功能）'
            : '已打开扫码登录/安全验证窗口',
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动失败');
    }
  }

  async function handleRebuildResumeOnly() {
    try {
      const res = await requestJson<{ runner: RunnerState; taskId?: string }>('/api/jobs/resume-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variant: syncVariant, format: syncFormat, rebuildOnly: true }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      toast('已启动本地全套简历重新生成（中文单页 PDF + BOSS解析版 Word + 中英文 PDF，不占浏览器）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '本地渲染简历失败');
    }
  }

  async function handleResumeSync(targetPlatform: 'boss' | 'liepin', live: boolean) {
    if (typeof live !== 'boolean') return;
    if (live === true) {
      const label = targetPlatform === 'boss' ? 'BOSS直聘' : '猎聘';
      const variantLabel = syncVariant === 'ai' ? 'AI 增效专项版' : '通用运营总监版';
      const formatLabel = syncFormat === 'boss_docx' ? 'BOSS解析版 Word (.docx)' : syncFormat === 'zh_pdf' ? '中文单页 PDF' : '中英文合订 PDF';
      if (window.confirm(`确认将本地最新「${variantLabel} · ${formatLabel}」真实上传到 ${label} 吗？`) !== true) return;
    }
    try {
      setShowLiveViewport(true);
      const res = await requestJson<{ runner: RunnerState; taskId?: string; queued?: boolean }>('/api/jobs/resume-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: targetPlatform, variant: syncVariant, format: syncFormat, rebuild: syncRebuild === true, live }),
      });
      if (res.taskId) setSelectedTaskId(res.taskId);
      setRunner(res.runner);
      void loadResumeLiveState();
      toast(res.queued
        ? '该平台浏览器正在采集中：简历同步已自动排队，采集结束后立即执行'
        : live ? '已启动真实简历上传，下方直播窗口将实时展示并定格最终画面' : '已启动简历同步 Dry-run 预检，下方直播窗口将定格页面截图');
    } catch (e) {
      toast(e instanceof Error ? e.message : '启动简历同步失败');
    }
  }

  async function handleStopRunner(taskId?: string | null) {
    try {
      const res = await requestJson<{ runner: RunnerState }>('/api/jobs/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(taskId ? { taskId } : {}),
      });
      setRunner(res.runner);
      toast('已发送停止/取消指令（不影响其他并行任务）');
    } catch (e) {
      toast(e instanceof Error ? e.message : '停止失败');
    }
  }

  async function persistBlocklist(companies: { name: string; reason: string }[], reviewIndustries: string[]) {
    const res = await requestJson<{ reeval: { total: number; blocked: number }; blocklist: BlocklistData }>('/api/jobs/blocklist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companies, reviewIndustries }),
    });
    setBlocklist(res.blocklist);
    setIndustriesInput((res.blocklist.reviewIndustries || []).join(', '));
    toast(`已保存并重算全库：共 ${res.reeval.total} 条，屏蔽 ${res.reeval.blocked} 条`);
    void loadOverview();
  }

  async function handleAddBlock() {
    const name = newBlockName.trim();
    if (!name) { toast('请输入公司简称或全称'); return; }
    try {
      await persistBlocklist([...blocklist.companies, { name, reason: newBlockReason.trim() || '前雇主' }], blocklist.reviewIndustries);
      setNewBlockName('');
    } catch (e) {
      toast(e instanceof Error ? e.message : '保存失败');
    }
  }

  async function openEval(job: JobItem) {
    setEvalTarget(job);
    setEvalResult(null);
    setEvalJd(job.description || '');
    setEvalBusy(true);
    try {
      const res = await requestJson<EvalResult>('/api/jobs/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: job.platform, jobId: job.jobId }),
      });
      setEvalResult(res);
    } catch (e) {
      toast(e instanceof Error ? e.message : '分析失败');
    } finally {
      setEvalBusy(false);
    }
  }

  async function handleDeepEval() {
    if (!evalTarget || evalJd.trim().length < 40) {
      toast('请先粘贴完整职位描述（至少 40 字）');
      return;
    }
    setEvalBusy(true);
    try {
      const res = await requestJson<EvalResult>('/api/jobs/evaluate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ platform: evalTarget.platform, jobId: evalTarget.jobId, jdText: evalJd.trim() }),
      });
      setEvalResult(res);
    } catch (e) {
      toast(e instanceof Error ? e.message : '深度评估失败');
    } finally {
      setEvalBusy(false);
    }
  }

  const stats = overview?.stats || { total: 0, newCount: 0, shortlistedCount: 0, appliedCount: 0, ignoredCount: 0, blockedCount: 0, hiddenCount: 0, strongCount: 0, recommendedCount: 0 };
  const jobs = overview?.jobs || [];
  const cities = overview?.cities || [];
  const resumes = overview?.resumes || [];
  const resumeCount = resumes.length;
  const pendingQueueCount = applyQueue?.stats.pending ?? 0;
  const todayApplied = applyQueue?.todayApplied ?? 0;
  const dailyLimit = applyQueue?.dailyLimit ?? schedule.dailyLimit;
  const quotaPct = Math.min(100, Math.round((todayApplied / Math.max(1, dailyLimit)) * 100));
  const filteredQueueItems = (applyQueue?.items || []).filter(it => queueFilter === 'all' || it.status === queueFilter);
  const convNeedle = convSearch.trim().toLowerCase();
  const filteredConversations = conversations.filter(c => {
    if (convFilter !== 'all' && c.status !== convFilter) return false;
    if (convTagFilter !== 'all' && !(c.tags || []).includes(convTagFilter)) return false;
    if (convNeedle) {
      const hay = `${c.company || ''} ${c.jobTitle || ''} ${c.hrName || ''}`.toLowerCase();
      if (!hay.includes(convNeedle)) return false;
    }
    return true;
  });
  const hasActiveBoardFilter = Boolean(q.trim() || platform || city || onlyHidden || minScore > 0 || hasJd || hideGates || onlyToday || status !== 'new');
  const todayNewCount = stats.todayNewCount ?? 0;
  const selectableJobs = jobs.filter(j => !j.blocked);
  const allVisibleSelected = selectableJobs.length > 0 && selectableJobs.every(j => selectedKeys.includes(`${j.platform}:${j.jobId}`));
  const missingJdStrongCount = stats.missingJdStrongCount ?? 0;
  const filteredTotal = stats.filteredTotal ?? jobs.length;
  const activeJob = jobs.find(j => `${j.platform}:${j.jobId}` === activeJobKey) || jobs[0] || null;
  const topJobs = [...jobs].filter(j => !j.blocked).sort((a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1)).slice(0, 5);
  const isDockOpen = dockExpanded || isAnyTaskActive;

  return (
    <div className="pm-page jobs-paper is-paper">
      <div className="jobs-page">
      {/* 编辑感无外框指挥台顶栏 */}
      <header className="jobs-command-header" aria-label="求职工作台顶栏">
        <div className="jobs-command-header__row">
          <div className="jobs-command-header__lead">
            <h1 className="jobs-command-header__title">求职工作台</h1>
            <div className="jobs-topbar__kpis" aria-label="职位概览">
              <button type="button" className="jobs-kpi-chip" onClick={() => { setStatus('all'); setTab('board'); }}>
                <span>总库</span>
                <strong>{stats.total}</strong>
              </button>
              <button type="button" className="jobs-kpi-chip is-accent" onClick={() => { setStatus('new'); setMinScore(80); setTab('board'); }}>
                <span>高分 ≥80</span>
                <strong>{stats.strongCount ?? 0}</strong>
              </button>
              <button type="button" className="jobs-kpi-chip" onClick={() => setTab('apply')}>
                <span>配额</span>
                <strong>{todayApplied}/{dailyLimit}</strong>
              </button>
            </div>
          </div>

          <div className="jobs-topbar__actions">
            <QuickSearchBox
              onSelectJob={query => {
                setQ(query);
                setStatus('all');
                setTab('board');
              }}
              onSelectConversation={id => {
                setActiveConvId(id);
                setConvFilter('all');
                setTab('chat');
              }}
              onSelectInterview={() => setTab('interviews')}
            />
            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setDossierOpen(true)}>
              <UserCheck size={14} strokeWidth={2} aria-hidden="true" />
              我的个人档案
            </button>
            <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" disabled={isCrawlActive} onClick={() => void handleRunAction('crawl', 'all')}>
              <Radar size={14} strokeWidth={2} aria-hidden="true" />
              {isCrawlActive ? '采集中...' : '一键采集'}
            </button>
            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => { void loadOverview(); void loadApplyData(); }}>
              <RefreshCw size={14} strokeWidth={2} aria-hidden="true" />
              刷新
            </button>
          </div>
        </div>

        <div className="jobs-command-header__meta" aria-label="平台与配额状态">
          <div className="jobs-statusbar__group">
            <button type="button" className="jobs-meta-link" onClick={() => void handleRunAction('login', 'boss')}>
              <span className="jobs-dot" />
              <span>BOSS直聘</span>
              <span className="jobs-meta-link__hint">扫码/验证</span>
            </button>
            <button type="button" className="jobs-meta-link" onClick={() => void handleRunAction('login', 'liepin')}>
              <span className="jobs-dot" />
              <span>猎聘</span>
              <span className="jobs-meta-link__hint">扫码/验证</span>
            </button>
            <span className="jobs-meta-link is-static">
              <span className={`jobs-dot ${schedule.enabled ? '' : 'jobs-dot--muted'}`} />
              <span>定时：{schedule.enabled ? `每日 ${schedule.time}` : '未开启'}</span>
            </span>
          </div>
          <div className="jobs-quota-mini">
            <div className="jobs-quota-mini__bar" aria-label="今日配额进度">
              <div className="jobs-quota-mini__fill" style={{ width: `${quotaPct}%` }} />
            </div>
            <span className="jobs-quota-mini__text">{resumeCount ? `已就绪 ${resumeCount} 份简历` : '未检测到简历'}</span>
          </div>
        </div>
      </header>

      {reminders.stats.total > 0 && (
        <div className="jobs-reminder-bar" role="region" aria-label="跟进提醒">
          <span className="jobs-reminder-bar__label">跟进提醒</span>
          <div className="jobs-preset-bar__chips">
            {reminders.stats.upcomingInterviews > 0 && (
              <button type="button" className="jobs-preset-chip is-active" onClick={() => setTab('interviews')}>
                24h 内面试 {reminders.stats.upcomingInterviews} 场
              </button>
            )}
            {reminders.stats.staleConversations > 0 && (
              <button type="button" className="jobs-preset-chip" onClick={() => { setConvFilter('all'); setTab('chat'); }}>
                沟通停滞 {reminders.stats.staleConversations} 条
              </button>
            )}
            {reminders.stats.appliedNoReply > 0 && (
              <button type="button" className="jobs-preset-chip" onClick={() => { setStatus('applied'); setTab('board'); }}>
                已投无回复 {reminders.stats.appliedNoReply} 条
              </button>
            )}
          </div>
        </div>
      )}

      {/* Linear 风格底边指示线导航栏 */}
      <nav className="jobs-nav-rail" role="tablist" aria-label="求职工作台视图">
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'overview'} onClick={() => setTab('overview')}>
          <LayoutDashboard size={15} strokeWidth={2} aria-hidden="true" />
          自动化总览
        </button>
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'board'} onClick={() => setTab('board')}>
          <BriefcaseBusiness size={15} strokeWidth={2} aria-hidden="true" />
          候选职位
          <span className="jobs-nav-tab__badge">{stats.newCount}</span>
        </button>
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'apply'} onClick={() => setTab('apply')}>
          <ListChecks size={15} strokeWidth={2} aria-hidden="true" />
          投递队列
          <span className="jobs-nav-tab__badge">{pendingQueueCount}</span>
        </button>
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'chat'} onClick={() => setTab('chat')}>
          <MessageSquareText size={15} strokeWidth={2} aria-hidden="true" />
          AI 沟通与二筛
          <span className="jobs-nav-tab__badge">{convStats.total}</span>
        </button>
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'interviews'} onClick={() => setTab('interviews')}>
          <CalendarDays size={15} strokeWidth={2} aria-hidden="true" />
          面试日程
          {interviewStats.pendingConfirm > 0 && <span className="jobs-nav-tab__badge is-warn">{interviewStats.pendingConfirm}</span>}
        </button>
        <span className="jobs-tabs__divider" aria-hidden="true" />
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'resume'} onClick={() => setTab('resume')}>
          <FileText size={15} strokeWidth={2} aria-hidden="true" />
          简历中心
        </button>
        <button type="button" role="tab" className="jobs-nav-tab" aria-selected={tab === 'blocklist'} onClick={() => setTab('blocklist')}>
          <ShieldBan size={15} strokeWidth={2} aria-hidden="true" />
          屏蔽名单
        </button>
      </nav>

      {tab === 'overview' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <PipelineGuideCard
            totalJobs={stats.total}
            todayNewCount={todayNewCount}
            strongCount={stats.strongCount ?? 0}
            shortlistedCount={stats.shortlistedCount}
            appliedCount={stats.appliedCount}
            missingJdStrongCount={missingJdStrongCount}
            pendingQueueCount={pendingQueueCount}
            todayApplied={todayApplied}
            dailyLimit={dailyLimit}
            convTotal={convStats.total}
            convInterviewReady={convStats.interviewReady}
            pendingInterviews={interviewStats.pendingConfirm}
            confirmedInterviews={interviewStats.confirmed}
            upcomingInterviews24h={reminders.stats.upcomingInterviews}
            resumeCount={resumeCount}
            lastCrawlAt={overview?.monitorStatus?.lastCrawlAt}
            refuseWechat={screeningRules.refuseWechat !== false}
            resumeRevisionPolicy={screeningRules.resumeRevisionPolicy || 'evaluate'}
            scheduleEnabled={schedule.enabled}
            scheduleTime={schedule.time}
            isCrawlActive={isCrawlActive}
            onRunDailyPipeline={() => void handleRunDailyPipeline()}
            onRunCrawl={() => void handleRunAction('crawl', 'all')}
            onOpenFocusTriage={() => { setTab('board'); setFocusOpen(true); }}
            onEnrichStrongMissing={() => void handleEnrichStrongMissing()}
            onEnqueueHighScore={() => void handleEnqueueHighScore()}
            onGoTab={target => setTab(target)}
          />

          {topJobs.length > 0 && (
            <div className="jobs-box jobs-top-picks" aria-label="最值得优先看的 Top 5 高分岗位">
              <div className="jobs-top-picks__head">
                <div>
                  <h2>最值得优先看的 5 个高分机会</h2>
                  <p>按简历画像实时排序，点击任一行直接打开决策备忘录查看完整 JD。</p>
                </div>
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => { setMinScore(80); setTab('board'); }}>
                  查看全部高分
                  <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
              <div className="jobs-top-picks__list">
                {topJobs.map(j => {
                  const key = `${j.platform}:${j.jobId}`;
                  return (
                    <div key={key} className="jobs-top-pick-row">
                      <button
                        type="button"
                        className="jobs-top-pick-row__main"
                        onClick={() => {
                          setActiveJobKey(key);
                          setBoardView('split');
                          setTab('board');
                        }}
                      >
                        <ScoreRing score={j.matchScore} size={40} strokeWidth={3.5} />
                        <CompanyBadge company={j.company} size={34} />
                        <div className="jobs-top-pick-row__info">
                          <strong>{j.title}</strong>
                          <span>{[j.company || '(公司未公开)', j.city, j.platform === 'boss' ? 'BOSS直聘' : '猎聘'].filter(Boolean).join(' · ')}</span>
                        </div>
                        <span className="jobs-card__salary">{j.salary || '面议'}</span>
                      </button>
                      <div className="jobs-top-pick-row__actions">
                        {j.status !== 'applied' && (
                          <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" onClick={() => void handleEnqueueJob(j)}>
                            入队
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <OverviewFunnelCard
            funnel={overview?.funnel}
            nextActions={overview?.nextActions}
            onNavigate={handleOverviewNavigate}
          />

          {/* 紧凑双平台采集参数配置卡 */}
          <div className="jobs-box">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <div>
                <h2>采集参数配置（BOSS直聘 + 猎聘）</h2>
                <p>默认自动翻页采集、补齐缺失 JD 并按本地简历五维打分，运行进度见底部活动栏。</p>
              </div>
              <div className="jobs-form-row" style={{ gap: '6px' }}>
                {CITY_PRESETS.map(p => (
                  <button key={p.label} type="button" className="jobs-btn jobs-btn--sm" onClick={() => setCrawlCity(p.value)}>
                    {p.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="jobs-form-row jobs-form-row--end">
              <label className="jobs-inline-field" style={{ flex: '1 1 220px' }}>
                <span>关键词</span>
                <input className="jobs-input" value={crawlKeyword} onChange={e => setCrawlKeyword(e.target.value)} placeholder="多个用逗号分隔，如 业务运营总监,增长负责人" />
              </label>
              <label className="jobs-inline-field" style={{ flex: '1 1 200px' }}>
                <span>城市</span>
                <input className="jobs-input" value={crawlCity} onChange={e => setCrawlCity(e.target.value)} placeholder="如 上海,深圳,杭州 或 全国" />
              </label>
              <button type="button" className="jobs-btn jobs-btn--primary" disabled={isCrawlActive} onClick={() => void handleRunAction('crawl', 'all')}>
                {isCrawlActive ? '采集中...' : '一键全自动采集（BOSS + 猎聘）'}
              </button>
              <button type="button" className="jobs-btn" disabled={isCrawlActive} onClick={() => void handleRunDailyPipeline()}>
                运行今日监控闭环
              </button>
            </div>
          </div>
        </section>
      )}

      {tab === 'board' && (
        <section>
          <div className="jobs-toolbar">
            <input
              type="search"
              className="jobs-input"
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="搜职位 / 公司 / 行业 / 标签"
            />
            <select className="jobs-select" aria-label="平台筛选" value={platform} onChange={e => setPlatform(e.target.value)}>
              <option value="">全部平台</option>
              <option value="boss">BOSS直聘</option>
              <option value="liepin">猎聘</option>
            </select>
            <select className="jobs-select" aria-label="状态筛选" value={status} onChange={e => setStatus(e.target.value)}>
              <option value="all">全部未屏蔽</option>
              <option value="new">待看</option>
              <option value="shortlisted">有意向</option>
              <option value="applied">已投递</option>
              <option value="ignored">已忽略</option>
              <option value="blocked">已屏蔽</option>
            </select>
            <select className="jobs-select" aria-label="城市筛选" value={city} onChange={e => setCity(e.target.value)}>
              <option value="">全部城市</option>
              {cities.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <select className="jobs-select" aria-label="排序方式" value={sort} onChange={e => setSort(e.target.value as 'match' | 'recent')}>
              <option value="match">按简历匹配度</option>
              <option value="recent">按最新出现</option>
            </select>
            <button type="button" className="jobs-btn" disabled={scoring} onClick={() => void handleRescore()}>
              {scoring ? '计算中...' : '重算匹配分'}
            </button>
            <button type="button" className="jobs-btn" onClick={() => setProfileOpen(true)}>
              匹配画像
            </button>
          </div>

          <div className="jobs-preset-bar" aria-label="快捷筛选预设">
            <div className="jobs-preset-bar__chips">
              <button
                type="button"
                className={`jobs-preset-chip ${onlyToday ? 'is-active' : ''}`}
                aria-pressed={onlyToday}
                onClick={() => setOnlyToday(v => !v)}
              >
                {todayNewCount > 0 ? `今日新增 (${todayNewCount})` : '今日新增'}
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${minScore === 80 ? 'is-active' : ''}`}
                aria-pressed={minScore === 80}
                onClick={() => setMinScore(v => v === 80 ? 0 : 80)}
              >
                强烈推荐 ≥80
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${minScore === 65 ? 'is-active' : ''}`}
                aria-pressed={minScore === 65}
                onClick={() => setMinScore(v => v === 65 ? 0 : 65)}
              >
                建议投递 ≥65
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${hasJd === '1' ? 'is-active' : ''}`}
                aria-pressed={hasJd === '1'}
                onClick={() => setHasJd(v => v === '1' ? '' : '1')}
              >
                仅看已有完整JD
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${hasJd === '0' ? 'is-active' : ''}`}
                aria-pressed={hasJd === '0'}
                onClick={() => setHasJd(v => v === '0' ? '' : '0')}
              >
                缺JD待补抓
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${hideGates ? 'is-active' : ''}`}
                aria-pressed={hideGates}
                onClick={() => setHideGates(v => !v)}
              >
                排除门禁预警
              </button>
              <button
                type="button"
                className={`jobs-preset-chip ${onlyHidden ? 'is-active' : ''}`}
                aria-pressed={onlyHidden}
                onClick={() => setOnlyHidden(v => !v)}
              >
                只看隐藏公司
              </button>
              {hasActiveBoardFilter && (
                <button type="button" className="jobs-preset-chip" onClick={resetBoardFilters}>
                  重置筛选
                </button>
              )}
            </div>
            <div className="jobs-preset-bar__meta">
              <div className="jobs-view-toggle" role="group" aria-label="视图切换">
                <button
                  type="button"
                  className={`jobs-preset-chip ${boardView === 'split' ? 'is-active' : ''}`}
                  aria-pressed={boardView === 'split'}
                  onClick={() => setBoardView('split')}
                >
                  列表 + 详情
                </button>
                <button
                  type="button"
                  className={`jobs-preset-chip ${boardView === 'kanban' ? 'is-active' : ''}`}
                  aria-pressed={boardView === 'kanban'}
                  onClick={() => setBoardView('kanban')}
                >
                  流程看板
                </button>
              </div>
              <span className="jobs-preset-count">{jobs.length} / {filteredTotal} 条</span>
              <button
                type="button"
                className="jobs-btn jobs-btn--sm jobs-btn--primary"
                disabled={jobs.length === 0}
                onClick={() => setFocusOpen(true)}
              >
                专注速审
              </button>
              <button
                type="button"
                className="jobs-btn jobs-btn--sm"
                onClick={() => void handleEnrichStrongMissing()}
              >
                {missingJdStrongCount > 0 ? `补抓高分缺 JD（${missingJdStrongCount}）` : '补抓缺 JD'}
              </button>
            </div>
          </div>

          {selectedKeys.length > 0 && (
            <div className="jobs-batch-bar" role="region" aria-label="批量操作栏">
              <div className="jobs-batch-bar__left">
                <strong>已选 {selectedKeys.length} 条</strong>
                <button
                  type="button"
                  className="jobs-btn jobs-btn--sm"
                  onClick={() => setSelectedKeys(allVisibleSelected ? [] : selectableJobs.map(j => `${j.platform}:${j.jobId}`))}
                >
                  {allVisibleSelected ? '取消全选' : `全选本页 (${selectableJobs.length})`}
                </button>
              </div>
              <div className="jobs-batch-bar__actions">
                <button type="button" className="jobs-btn jobs-btn--sm" disabled={batchBusy} onClick={() => void handleBatchStatus('shortlisted')}>
                  批量标有意向
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" disabled={batchBusy} onClick={() => void handleBatchEnqueue()}>
                  批量加入投递队列
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--danger" disabled={batchBusy} onClick={() => void handleBatchStatus('ignored')}>
                  批量忽略
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm" disabled={batchBusy} onClick={() => setSelectedKeys([])}>
                  清空选择
                </button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="jobs-empty" style={{ marginTop: 'var(--space-4)' }}><div className="jobs-empty__title">正在加载职位库...</div></div>
          ) : error ? (
            <div className="jobs-empty jobs-empty--error" style={{ marginTop: 'var(--space-4)' }}>
              <div className="jobs-empty__title">加载失败：{error}</div>
              <button type="button" className="jobs-btn" onClick={() => void loadOverview()}>重试</button>
            </div>
          ) : jobs.length === 0 ? (
            <div className="jobs-empty" style={{ marginTop: 'var(--space-4)' }}>
              <div className="jobs-empty__title">当前筛选下还没有职位</div>
              <div>切到「自动化总览」运行一键采集，或重置上方筛选条件。</div>
              <button type="button" className="jobs-btn jobs-btn--primary" onClick={() => setTab('overview')}>去一键采集第一批职位</button>
            </div>
          ) : boardView === 'kanban' ? (
            <JobKanbanBoard
              jobs={jobs}
              activeStatusFilter={status}
              onShowAllStatuses={() => setStatus('all')}
              onSelectJob={job => {
                setActiveJobKey(`${job.platform}:${job.jobId}`);
                setBoardView('split');
              }}
              onMoveStatus={(job, nextStatus) => void handleSetStatus(job as JobItem, nextStatus)}
              onEnqueue={job => void handleEnqueueJob(job as JobItem)}
            />
          ) : (
            <div className="jobs-master-detail" style={{ marginTop: 'var(--space-3)' }}>
              <div className="jobs-list jobs-list--compact">
                {jobs.map(j => {
                  const key = `${j.platform}:${j.jobId}`;
                  const isSelected = selectedKeys.includes(key);
                  const isActive = activeJob && `${activeJob.platform}:${activeJob.jobId}` === key;
                  const hasFullJd = Boolean(j.description && j.description.trim().length >= 40);
                  const loc = [j.city, j.district].filter(Boolean).join('·');
                  const meta = [j.company || '(公司未公开)', loc, j.experience, j.degree].filter(Boolean).join(' ｜ ');
                  return (
                    <article
                      key={`${j.platform}-${j.jobId}`}
                      className={`jobs-card jobs-card--compact ${j.blocked ? 'jobs-card--blocked' : ''} ${isSelected ? 'is-selected' : ''} ${isActive ? 'is-active' : ''}`}
                      onClick={() => setActiveJobKey(key)}
                    >
                      <div className="jobs-card__top jobs-card__top--ring">
                        <div className="jobs-card__title-wrap">
                          {!j.blocked && (
                            <input
                              type="checkbox"
                              className="jobs-card__check"
                              checked={isSelected}
                              aria-label={`选择 ${j.title}`}
                              onClick={e => e.stopPropagation()}
                              onChange={() => toggleSelectJob(j)}
                            />
                          )}
                          <CompanyBadge company={j.company} size={34} />
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <h3 className="jobs-card__title">{j.title}</h3>
                            <div className="jobs-card__meta">{meta}</div>
                          </div>
                        </div>
                        <div className="jobs-card__right-score">
                          <div className="jobs-card__salary">{j.salary || '面议'}</div>
                          <ScoreRing score={j.matchScore} size={40} strokeWidth={3.5} />
                        </div>
                      </div>
                      <div className="jobs-card__chips">
                        <span className="jobs-chip jobs-chip--info">{j.platform === 'boss' ? 'BOSS' : '猎聘'}</span>
                        {j.blocked && <span className="jobs-chip jobs-chip--danger">{j.blockReason || '已屏蔽'}</span>}
                        {j.riskFlags.includes('hidden_company_same_industry')
                          ? <span className="jobs-chip jobs-chip--warn">隐藏·同业核实</span>
                          : j.riskFlags.includes('hidden_company') && <span className="jobs-chip jobs-chip--warn">公司未公开</span>}
                        {j.status === 'shortlisted' && <span className="jobs-chip jobs-chip--ok">有意向</span>}
                        {j.status === 'applied' && <span className="jobs-chip jobs-chip--ok">已投递</span>}
                        {hasFullJd ? <span className="jobs-chip">有完整 JD</span> : <span className="jobs-chip jobs-chip--warn">缺 JD</span>}
                      </div>
                      <MatchDimensionsBar dimensions={j.matchSummary?.dimensions} />
                      <div className="jobs-card__foot" onClick={e => e.stopPropagation()}>
                        <span className="jobs-card__time">{STATUS_LABELS[j.status] || j.status}</span>
                        <div className="jobs-card__actions">
                          {!j.blocked && j.status !== 'applied' && (
                            <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" onClick={() => void handleEnqueueJob(j)}>
                              加入投递队列
                            </button>
                          )}
                          {!j.blocked && !hasFullJd && (
                            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleEnrichJob(j)}>
                              补抓 JD
                            </button>
                          )}
                          {!j.blocked && j.status !== 'shortlisted' && (
                            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleSetStatus(j, 'shortlisted')}>
                              标有意向
                            </button>
                          )}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>

              <JobDetailPane
                job={activeJob}
                onEnqueue={job => void handleEnqueueJob(job as JobItem)}
                onEnrich={job => void handleEnrichJob(job as JobItem)}
                onStartConversation={job => void handleStartConversationFromJob(job as JobItem)}
                onScheduleInterview={job => openScheduleInterview({ platform: job.platform, jobId: job.jobId, company: job.company, jobTitle: job.title })}
                onOpenEval={job => void openEval(job as JobItem)}
                onSetStatus={(job, nextStatus) => void handleSetStatus(job as JobItem, nextStatus)}
                onQuickBlock={job => void handleQuickBlockCompany(job as JobItem)}
              />
            </div>
          )}
        </section>
      )}

      {tab === 'chat' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div className="jobs-box">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <div>
                <h2>AI 自动沟通与二筛监控</h2>
                <p>同步双平台 HR 回复，自动提取地点/作息/薪资/福利，命中底线自动淘汰，条件达标自动生成待确认约面。</p>
              </div>
              <div className="jobs-form-row">
                <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" onClick={() => void handleRunMessengerSync(false)}>
                  立即同步消息 (Dry-run)
                </button>
                <button type="button" className="jobs-btn jobs-btn--danger jobs-btn--sm" onClick={() => void handleRunMessengerSync(true)}>
                  LIVE 同步（可能自动回复）
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setNewConvOpen(v => !v)}>
                  {newConvOpen ? '收起新建会话' : '新建会话'}
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setShowRulesBox(v => !v)}>
                  {showRulesBox ? '收起二筛规则' : '二筛规则配置'}
                </button>
              </div>
            </div>

            <div className="jobs-rules-summary-strip" aria-label="当前沟通铁律与监控状态">
              <button type="button" className={`jobs-chip ${screeningRules.refuseWechat !== false ? 'jobs-chip--ok' : ''}`} onClick={() => setShowRulesBox(v => !v)}>
                <ShieldCheck size={13} strokeWidth={2} aria-hidden="true" />
                拒加微信：{screeningRules.refuseWechat !== false ? '已开启' : '未开启'}
              </button>
              <button type="button" className="jobs-chip jobs-chip--info" onClick={() => setShowRulesBox(v => !v)}>
                <FileCheck2 size={13} strokeWidth={2} aria-hidden="true" />
                改简历：{screeningRules.resumeRevisionPolicy === 'refuse_all' ? '一律拒绝' : '合理待审 · 无理直拒'}
              </button>
              <button type="button" className="jobs-chip" onClick={() => setShowRulesBox(v => !v)}>
                <Coins size={13} strokeWidth={2} aria-hidden="true" />
                薪资底线：≥{screeningRules.minMonthlySalaryK || 0}K
              </button>
              <button type="button" className={`jobs-chip ${hrSchedule.messengerSyncEnabled ? 'jobs-chip--ok' : ''}`} onClick={() => setShowRulesBox(v => !v)}>
                <Radio size={13} strokeWidth={2} aria-hidden="true" />
                后台监控：{hrSchedule.messengerSyncEnabled ? `每 ${hrSchedule.messengerSyncIntervalMin} 分钟` : '未开启'}
              </button>
            </div>

            {newConvOpen && (
              <div style={{ paddingTop: 'var(--space-3)', borderTop: '1px solid var(--line-soft)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                <div className="jobs-form-row">
                  <select
                    className="jobs-select"
                    aria-label="新建会话平台"
                    value={newConvForm.platform}
                    onChange={e => setNewConvForm(f => ({ ...f, platform: e.target.value as 'boss' | 'liepin' }))}
                  >
                    <option value="boss">BOSS直聘</option>
                    <option value="liepin">猎聘</option>
                  </select>
                  <input
                    className="jobs-input"
                    value={newConvForm.company}
                    onChange={e => setNewConvForm(f => ({ ...f, company: e.target.value }))}
                    placeholder="公司名称"
                  />
                  <input
                    className="jobs-input"
                    value={newConvForm.jobTitle}
                    onChange={e => setNewConvForm(f => ({ ...f, jobTitle: e.target.value }))}
                    placeholder="岗位名称"
                  />
                  <input
                    className="jobs-input"
                    value={newConvForm.hrName}
                    onChange={e => setNewConvForm(f => ({ ...f, hrName: e.target.value }))}
                    placeholder="HR 称呼"
                  />
                </div>
                <textarea
                  className="jobs-queue-textarea"
                  rows={2}
                  value={newConvForm.initialHrMessage}
                  onChange={e => setNewConvForm(f => ({ ...f, initialHrMessage: e.target.value }))}
                  placeholder="可选：直接粘贴 HR 发来的首条消息，创建时立即运行 AI 二筛提取"
                />
                <div className="jobs-form-row">
                  <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" onClick={() => void handleCreateManualConversation()}>
                    创建会话并初筛
                  </button>
                  <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setNewConvOpen(false)}>取消</button>
                </div>
              </div>
            )}

            {showRulesBox && (
              <div style={{ paddingTop: 'var(--space-3)', borderTop: '1px solid var(--line-soft)', display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                <div className="jobs-form-row" style={{ alignItems: 'center' }}>
                  <label style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                    月薪底线 (K)
                    <input
                      type="number"
                      className="jobs-input"
                      style={{ width: '84px', marginLeft: '6px' }}
                      value={screeningRules.minMonthlySalaryK}
                      onChange={e => setScreeningRules(r => ({ ...r, minMonthlySalaryK: Number(e.target.value) || 0 }))}
                    />
                  </label>
                  <input
                    className="jobs-input"
                    value={redLinesInput}
                    onChange={e => setRedLinesInput(e.target.value)}
                    placeholder="硬性淘汰底线关键词（逗号分隔，如 单休, 大小周, 996）"
                  />
                </div>
                <textarea
                  className="jobs-queue-textarea"
                  rows={2}
                  value={slotsInput}
                  onChange={e => setSlotsInput(e.target.value)}
                  placeholder="我的可约面试时段偏好（每行一个时段）"
                />
                <div className="jobs-form-row" style={{ alignItems: 'center' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-xs)', color: 'var(--ink)' }}>
                    <input
                      type="checkbox"
                      checked={screeningRules.refuseWechat !== false}
                      onChange={e => setScreeningRules(r => ({ ...r, refuseWechat: e.target.checked }))}
                    />
                    对方要加微信时直接拒绝（坚持应用内聊）
                  </label>
                  <select
                    className="jobs-select"
                    aria-label="改简历策略"
                    value={screeningRules.resumeRevisionPolicy || 'evaluate'}
                    onChange={e => setScreeningRules(r => ({ ...r, resumeRevisionPolicy: e.target.value as 'evaluate' | 'refuse_all' }))}
                  >
                    <option value="evaluate">改简历：合理待审 / 无理直接拒</option>
                    <option value="refuse_all">改简历：一律拒绝</option>
                  </select>
                </div>
                <input
                  className="jobs-input"
                  value={screeningRules.wechatRefusalTemplate || ''}
                  onChange={e => setScreeningRules(r => ({ ...r, wechatRefusalTemplate: e.target.value }))}
                  placeholder="拒绝加微信标准话术..."
                />
                <div className="jobs-form-row">
                  <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" onClick={() => void handleSaveScreeningRules()}>
                    保存二筛规则
                  </button>
                </div>
                <div style={{ paddingTop: 'var(--space-3)', borderTop: '1px solid var(--line-soft)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  <div className="jobs-form-row" style={{ alignItems: 'center' }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-xs)', color: 'var(--ink)' }}>
                      <input
                        type="checkbox"
                        checked={hrSchedule.messengerSyncEnabled}
                        onChange={e => setHrSchedule(s => ({ ...s, messengerSyncEnabled: e.target.checked }))}
                      />
                      开启后台定时同步 HR 消息
                    </label>
                    <label style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                      间隔（分钟）
                      <input
                        type="number"
                        min={10}
                        max={360}
                        className="jobs-input"
                        style={{ width: '76px', marginLeft: '6px' }}
                        value={hrSchedule.messengerSyncIntervalMin}
                        onChange={e => setHrSchedule(s => ({ ...s, messengerSyncIntervalMin: Number(e.target.value) || 30 }))}
                      />
                    </label>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-xs)', color: 'var(--soft)' }}>
                      <input
                        type="checkbox"
                        checked={hrSchedule.messengerSyncLive}
                        onChange={e => setHrSchedule(s => ({ ...s, messengerSyncLive: e.target.checked }))}
                      />
                      允许定时 LIVE 自动回复（默认仅生成草稿）
                    </label>
                    <button type="button" className="jobs-btn jobs-btn--sm" disabled={savingHrSchedule} onClick={() => void handleSaveHrSchedule()}>
                      {savingHrSchedule ? '保存中...' : '保存同步策略'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {(() => {
            const activeConv = conversations.find(c => c.id === activeConvId) || null;
            return (
              <div className={`jobs-chat-layout ${activeConv ? 'jobs-chat-layout--three' : ''}`}>
                <div className="jobs-chat-sidebar">
                  <div className="jobs-chat-head">
                    <strong style={{ fontSize: 'var(--fs-sm)' }}>HR 会话（{filteredConversations.length} / {conversations.length}）</strong>
                    <span style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>待约面 {convStats.interviewReady}</span>
                  </div>
                  <div className="jobs-chat-filters" aria-label="会话状态筛选">
                    {([
                      { key: 'all', label: '全部' },
                      { key: 'active_ai', label: 'AI沟通' },
                      { key: 'interview_ready', label: '待约面' },
                      { key: 'human_takeover', label: '人工' },
                      { key: 'screened_out', label: '已淘汰' },
                    ] as const).map(item => (
                      <button
                        key={item.key}
                        type="button"
                        className={`jobs-preset-chip ${convFilter === item.key ? 'is-active' : ''}`}
                        aria-pressed={convFilter === item.key}
                        onClick={() => setConvFilter(item.key)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="jobs-chat-search">
                    <input
                      type="search"
                      className="jobs-input"
                      style={{ width: '100%' }}
                      aria-label="筛选会话"
                      value={convSearch}
                      onChange={e => setConvSearch(e.target.value)}
                      placeholder="搜公司 / 岗位 / HR 称呼"
                    />
                  </div>
                  <div className="jobs-chat-tag-filters" aria-label="会话标签筛选">
                    {['all', '高价值跟进', '待发简历', '要求改简历-合理待审', '要求加微信-已拒', '已打招呼待回复'].map(tag => (
                      <button
                        key={tag}
                        type="button"
                        className={`jobs-preset-chip ${convTagFilter === tag ? 'is-active' : ''}`}
                        aria-pressed={convTagFilter === tag}
                        onClick={() => setConvTagFilter(tag)}
                      >
                        {tag === 'all' ? '全部标签' : tag}
                      </button>
                    ))}
                  </div>
                  <div className="jobs-chat-list">
                  {filteredConversations.length === 0 ? (
                    <div className="jobs-empty" style={{ padding: 'var(--space-5)' }}>
                      <div className="jobs-empty__title">{conversations.length === 0 ? '暂无 HR 会话' : '当前状态暂无会话'}</div>
                      <div>{conversations.length === 0 ? '从左侧同步或新建会话即可开始多轮二筛。' : '切换上方状态胶囊查看其他会话。'}</div>
                    </div>
                  ) : (
                    filteredConversations.map(c => (
                      <button
                        key={c.id}
                        type="button"
                        className={`jobs-chat-item ${activeConvId === c.id ? 'is-active' : ''}`}
                        onClick={() => setActiveConvId(c.id)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <CompanyBadge company={c.company || c.hrName} size={28} />
                            <strong style={{ fontSize: 'var(--fs-sm)' }}>{c.company || c.hrName || `会话 #${c.id}`}</strong>
                          </span>
                          <span className={`jobs-chip ${c.status === 'interview_ready' ? 'jobs-chip--ok' : c.status === 'screened_out' ? 'jobs-chip--danger' : 'jobs-chip--info'}`}>
                            {CONV_STATUS_LABELS[c.status] || c.status}
                          </span>
                        </div>
                        <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--soft)' }}>
                          {c.jobTitle} · {c.hrName || 'HR'} ({c.platform === 'boss' ? 'BOSS' : '猎聘'})
                        </div>
                        <div className="jobs-card__chips">
                          {(c.tags || []).slice(0, 4).map(t => (
                            <span
                              key={t}
                              className={`jobs-chip ${/高价值|双休|已邀约|已发简历/.test(t) ? 'jobs-chip--ok' : /已拒|淘汰/.test(t) ? 'jobs-chip--danger' : /待发|待审|待人工/.test(t) ? 'jobs-chip--warn' : 'jobs-chip--info'}`}
                            >
                              {t}
                            </span>
                          ))}
                          {c.extractedInfo?.salary && <span className="jobs-chip">{c.extractedInfo.salary}</span>}
                          {c.extractedInfo?.schedule && <span className="jobs-chip">{c.extractedInfo.schedule}</span>}
                          {c.extractedInfo?.location && <span className="jobs-chip">{c.extractedInfo.location}</span>}
                        </div>
                      </button>
                    ))
                  )}
                  </div>
                </div>

                {!activeConv ? (
                  <div className="jobs-chat-main jobs-chat-empty-guide" aria-label="AI 沟通能力速览">
                    <h3 style={{ margin: 0, fontSize: 'var(--fs-lg)', color: 'var(--ink)' }}>AI 沟通收件箱已就绪</h3>
                    <p style={{ margin: 0, fontSize: 'var(--fs-sm)', color: 'var(--muted)' }}>
                      自动监控双平台回复、提取核心待遇并严格执行个人底线；所有对外操作默认仅生成本地草稿或 Dry-run 预检。
                    </p>
                    <div className="jobs-chat-cap-grid">
                      <div className="jobs-chat-cap-card">
                        <span className="jobs-chat-cap-icon"><ShieldCheck size={16} strokeWidth={2} aria-hidden="true" /></span>
                        <strong>拒绝加微信</strong>
                        <span>识别微信号/VX 请求后自动回复留在站内聊，并打标「要求加微信-已拒」。</span>
                      </div>
                      <div className="jobs-chat-cap-card">
                        <span className="jobs-chat-cap-icon"><FileCheck2 size={16} strokeWidth={2} aria-hidden="true" /></span>
                        <strong>改简历合理性评估</strong>
                        <span>虚构/造假要求直接拒绝并淘汰；合理补充细节自动转人工审批并生成草稿。</span>
                      </div>
                      <div className="jobs-chat-cap-card">
                        <span className="jobs-chat-cap-icon"><FileText size={16} strokeWidth={2} aria-hidden="true" /></span>
                        <strong>站内投递附件简历</strong>
                        <span>识别对方索要简历后打标「待发简历」，支持预检定位按钮与二次确认投递。</span>
                      </div>
                      <div className="jobs-chat-cap-card">
                        <span className="jobs-chat-cap-icon"><Sparkles size={16} strokeWidth={2} aria-hidden="true" /></span>
                        <strong>五维核查与约面</strong>
                        <span>追问地点/作息/薪资/福利/职责，达标或收到邀请后自动生成待确认约面日程。</span>
                      </div>
                    </div>
                    <div className="jobs-form-row" style={{ marginTop: 'var(--space-2)' }}>
                      <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" onClick={() => void handleRunMessengerSync(false)}>
                        先同步一次消息 (Dry-run)
                      </button>
                      <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setNewConvOpen(true)}>
                        新建会话测试二筛
                      </button>
                      <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setTab('board')}>
                        去候选职位挑岗位
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="jobs-chat-main">
                      <div className="jobs-chat-head">
                        <div>
                          <div style={{ fontWeight: 'var(--fw-semibold)' }}>{activeConv.company} · {activeConv.jobTitle}</div>
                          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                            {activeConv.hrName} {activeConv.hrTitle ? `(${activeConv.hrTitle})` : ''} · {CONV_STATUS_LABELS[activeConv.status] || activeConv.status}
                            {(activeConv.followupRound || 0) > 0 ? ` · 第 ${activeConv.followupRound} 轮` : ''}
                          </div>
                          {((activeConv.tags || []).length > 0 || activeConv.pendingAction) && (
                            <div className="jobs-card__chips" style={{ marginTop: '6px' }}>
                              {(activeConv.tags || []).map(t => (
                                <span
                                  key={t}
                                  className={`jobs-chip ${/高价值|双休|已邀约|已发简历/.test(t) ? 'jobs-chip--ok' : /已拒|淘汰/.test(t) ? 'jobs-chip--danger' : /待发|待审|待人工/.test(t) ? 'jobs-chip--warn' : 'jobs-chip--info'}`}
                                >
                                  {t}
                                </span>
                              ))}
                              {activeConv.pendingAction === 'need_send_resume' && <span className="jobs-chip jobs-chip--warn">待投递附件简历</span>}
                              {activeConv.pendingAction === 'review_resume_revision' && <span className="jobs-chip jobs-chip--warn">改简历要求待你审阅</span>}
                            </div>
                          )}
                        </div>
                      </div>

                      {linkedInterviewByConv[activeConv.id] && (() => {
                        const iv = linkedInterviewByConv[activeConv.id]!;
                        return (
                          <div className="jobs-linked-iv-bar" role="region" aria-label="关联面试日程">
                            <span>
                              已关联约面 · {iv.round || (iv.format === 'onsite' ? '线下面聊' : '在线沟通')} · {iv.scheduledStartAt ? iv.scheduledStartAt.replace('T', ' ') : '待定时间'} · {iv.status === 'confirmed' ? '已确认' : iv.status === 'completed' ? '已完成' : '待确认'}
                            </span>
                            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setTab('interviews')}>
                              查看/确认日程
                            </button>
                          </div>
                        );
                      })()}

                      {activeConv.pendingAction === 'review_resume_revision' && (
                        <div className="jobs-chat-action-banner is-warn" role="region" aria-label="改简历要求审批">
                          <span>对方提出了修改简历要求，请评估是否合理（均仅生成本地草稿，不会自动发出）：</span>
                          <div className="jobs-form-row" style={{ gap: '6px' }}>
                            <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" onClick={() => void handleResolveRevision(activeConv, 'approve')}>
                              合理 · 同意修改并生成草稿
                            </button>
                            <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--danger" onClick={() => void handleResolveRevision(activeConv, 'reject')}>
                              不合理 · 拒绝并淘汰
                            </button>
                          </div>
                        </div>
                      )}

                      {activeConv.pendingAction === 'need_send_resume' && (
                        <div className="jobs-chat-action-banner is-ok" role="region" aria-label="待投递附件简历提醒">
                          <span>对方正在等待附件简历：</span>
                          <div className="jobs-form-row" style={{ gap: '6px' }}>
                            <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleSendResumeInChat(activeConv, false)}>
                              立即预检附件简历
                            </button>
                            <button
                              type="button"
                              className="jobs-btn jobs-btn--sm"
                              onClick={() => {
                                const nextTags = Array.from(new Set([...(activeConv.tags || []).filter(t => t !== '待发简历'), '已发简历']));
                                void handleToggleConvMode(activeConv, { pendingAction: '', resumeSentAt: new Date().toISOString(), tags: nextTags });
                              }}
                            >
                              标记已人工发简历
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="jobs-chat-stream">
                        {activeMessages.length === 0 ? (
                          <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)', textAlign: 'center' }}>暂无消息记录。可切换到「粘贴 HR 回复」运行即时 AI 二筛。</div>
                        ) : activeMessages.map(m => (
                          <div key={m.id} className={`jobs-bubble jobs-bubble--${m.sender} ${m.isDraft ? 'jobs-bubble--draft' : ''}`}>
                            <div className="jobs-bubble__meta">
                              <span>{m.sender === 'hr' ? 'HR' : (
                                (m.sender === 'ai' ? 'AI' : '人工') + (m.isDraft ? '草稿（未发送）' : '记录（发送状态未核实）')
                              )}</span>
                              <span>{(m.sentAt || '').slice(11, 16)}</span>
                            </div>
                            <div>{m.content}</div>
                            {m.isDraft && (
                              <div className="jobs-form-row" style={{ marginTop: '8px' }}>
                                <button
                                  type="button"
                                  className="jobs-btn jobs-btn--primary jobs-btn--sm"
                                  onClick={() => {
                                    setComposerMode('draft');
                                    setDraftsByConv(prev => ({ ...prev, [activeConv.id]: m.content }));
                                  }}
                                >
                                  载入草稿
                                </button>
                                <button
                                  type="button"
                                  className="jobs-btn jobs-btn--sm"
                                  onClick={() => void handleCopyGreeting(m.content)}
                                >
                                  复制话术
                                </button>
                                <button
                                  type="button"
                                  className="jobs-btn jobs-btn--sm"
                                  onClick={() => void handleDeliverReplyInChat(activeConv, m.content, false)}
                                >
                                  平台回传预检
                                </button>
                                <button
                                  type="button"
                                  className="jobs-btn jobs-btn--sm jobs-btn--danger"
                                  onClick={() => void handleDeliverReplyInChat(activeConv, m.content, true)}
                                >
                                  人工确认回传
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>

                      <div className="jobs-chat-composer-tabs">
                        <button
                          type="button"
                          className={`jobs-preset-chip ${composerMode === 'draft' ? 'is-active' : ''}`}
                          aria-pressed={composerMode === 'draft'}
                          onClick={() => setComposerMode('draft')}
                        >
                          本地回复草稿
                        </button>
                        <button
                          type="button"
                          className={`jobs-preset-chip ${composerMode === 'hr_ingest' ? 'is-active' : ''}`}
                          aria-pressed={composerMode === 'hr_ingest'}
                          onClick={() => setComposerMode('hr_ingest')}
                        >
                          粘贴 HR 回复即时二筛
                        </button>
                      </div>
                      {composerMode === 'hr_ingest' ? (
                        <>
                          <p className="jobs-draft-note">粘贴 HR 的最新回复，自动提取地点/作息/薪资/福利/核心职责并判定底线，只在本机生成追问或约面草稿。</p>
                          <div className="jobs-chat-inputbar">
                            <input
                              className="jobs-input"
                              style={{ flex: 1 }}
                              value={hrPasteText}
                              onChange={e => setHrPasteText(e.target.value)}
                              placeholder="粘贴 HR 回复内容，如：我们在天河，双休，40-60k，五险一金…"
                            />
                            <button
                              type="button"
                              className="jobs-btn jobs-btn--primary jobs-btn--sm"
                              disabled={!hrPasteText.trim() || ingestingHr}
                              onClick={() => void handleIngestHrReply(activeConv.id)}
                            >
                              {ingestingHr ? '二筛解析中…' : '记录并 AI 二筛'}
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          <p className="jobs-draft-note">保存后转为人工接管。草稿仅保存在本机，不会发送给 HR。</p>
                          <div className="jobs-chat-inputbar">
                            <input
                              className="jobs-input"
                              style={{ flex: 1 }}
                              value={manualReply}
                              onChange={e => {
                                const value = e.target.value;
                                setDraftsByConv(prev => ({ ...prev, [activeConv.id]: value }));
                              }}
                              placeholder="撰写本地草稿…"
                            />
                            <button
                              type="button"
                              className="jobs-btn jobs-btn--primary jobs-btn--sm"
                              disabled={!manualReply.trim() || savingDraft}
                              onClick={() => void handleSaveDraft(activeConv.id)}
                            >
                              {savingDraft ? '保存中…' : '保存本地草稿'}
                            </button>
                          </div>
                        </>
                      )}
                    </div>

                    <aside className="jobs-chat-inspector" aria-label="会话核查与快捷操作">
                      <ScreeningChecklist extractedInfo={activeConv.extractedInfo} redLineHit={activeConv.redLineHit} />
                      <div className="jobs-chat-inspector__group">
                        <div className="jobs-detail-pane__label">站内附件简历</div>
                        <select
                          className="jobs-select"
                          aria-label="投递简历版本"
                          value={chatResumeVariant}
                          onChange={e => setChatResumeVariant(e.target.value as 'default' | 'ai')}
                        >
                          <option value="default">通用版简历</option>
                          <option value="ai">AI专项版简历</option>
                        </select>
                        <button
                          type="button"
                          className="jobs-btn jobs-btn--sm"
                          onClick={() => void handleSendResumeInChat(activeConv, false)}
                        >
                          预检投递简历
                        </button>
                        <button
                          type="button"
                          className="jobs-btn jobs-btn--sm jobs-btn--danger"
                          onClick={() => void handleSendResumeInChat(activeConv, true)}
                        >
                          投递附件简历
                        </button>
                      </div>
                      <div className="jobs-chat-inspector__group">
                        <div className="jobs-detail-pane__label">跟进与流转</div>
                        <button
                          type="button"
                          className="jobs-btn jobs-btn--sm jobs-btn--primary"
                          onClick={() => openScheduleInterview({
                            conversationId: activeConv.id,
                            platform: activeConv.platform === 'liepin' ? 'liepin' : 'boss',
                            jobId: activeConv.jobId,
                            company: activeConv.company,
                            jobTitle: activeConv.jobTitle,
                          })}
                        >
                          安排约面
                        </button>
                        <button
                          type="button"
                          className="jobs-btn jobs-btn--sm"
                          onClick={() => {
                            const curTags = activeConv.tags || [];
                            const isHigh = curTags.includes('高价值跟进');
                            const nextTags = isHigh ? curTags.filter(t => t !== '高价值跟进') : [...curTags, '高价值跟进'];
                            void handleToggleConvMode(activeConv, { tags: nextTags });
                          }}
                        >
                          {(activeConv.tags || []).includes('高价值跟进') ? '取消高价值' : '标高价值跟进'}
                        </button>
                        <button
                          type="button"
                          className="jobs-btn jobs-btn--sm"
                          onClick={() => void handleToggleConvMode(activeConv, { aiMode: activeConv.aiMode === false })}
                        >
                          {activeConv.aiMode !== false ? '切换人工接管' : '恢复 AI 托管'}
                        </button>
                        {activeConv.status !== 'screened_out' && (
                          <button
                            type="button"
                            className="jobs-btn jobs-btn--sm jobs-btn--danger"
                            onClick={() => void handleToggleConvMode(activeConv, { status: 'screened_out', aiMode: false, redLineHit: '人工标记淘汰' })}
                          >
                            标记淘汰
                          </button>
                        )}
                      </div>
                    </aside>
                  </>
                )}
              </div>
            );
          })()}
        </section>
      )}

      {tab === 'interviews' && (
        <InterviewSchedulerTab
          interviews={interviews}
          stats={interviewStats}
          prefill={interviewPrefill}
          onClearPrefill={() => setInterviewPrefill(null)}
          onRefresh={() => void loadChatAndInterviews()}
          onCopyText={(text, msg) => void handleCopyGreeting(text, msg)}
          onToast={toast}
        />
      )}

      {tab === 'resume' && (
        <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
          <div className="jobs-box">
            <h2>简历中心与平台同步</h2>
            <p>以本地 Markdown 简历（<code>data/resume_content*.md</code>）为唯一事实源：同步 BOSS 在线简历建议选 <strong>BOSS解析版 Word (.docx)</strong>（纯中文单栏，显式区分工作内容与工作业绩）；发给 HR 预览附件建议选 <strong>中文单页 PDF</strong>（去掉英文第 2 页，不干扰解析）。</p>
            <div className="jobs-form-row" style={{ alignItems: 'center' }}>
              <select className="jobs-select" aria-label="简历版本" value={syncVariant} onChange={e => setSyncVariant(e.target.value as 'default' | 'ai')}>
                <option value="default">通用运营总监版</option>
                <option value="ai">AI 增效专项版</option>
              </select>
              <select className="jobs-select" aria-label="上传文件格式" value={syncFormat} onChange={e => setSyncFormat(e.target.value as 'boss_docx' | 'zh_pdf' | 'bilingual_pdf')}>
                <option value="boss_docx">BOSS/猎聘解析版 Word（.docx · 推荐同步在线简历）</option>
                <option value="zh_pdf">纯中文单页 PDF（推荐附件简历，不含英文页）</option>
                <option value="bilingual_pdf">中英文合订 PDF（出海/外企备用）</option>
              </select>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-sm)', color: 'var(--soft)' }}>
                <input type="checkbox" checked={syncRebuild} onChange={e => setSyncRebuild(e.target.checked)} />
                同步前重新生成最新文件
              </label>
              <button type="button" className="jobs-btn jobs-btn--primary" onClick={() => void handleRebuildResumeOnly()}>
                一键生成全套简历（Word + 中文PDF）
              </button>
            </div>
          </div>

          <div className="jobs-two-col jobs-two-col--stretch">
            <div className="jobs-platform-sync-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <div className="jobs-platform-badge">B</div>
                <div>
                  <div style={{ fontWeight: 'var(--fw-semibold)', color: 'var(--ink)' }}>BOSS直聘 · 附件简历</div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)', marginTop: '2px' }}>同步最新渲染文件到 BOSS 附件简历（采集时会自动排队，互不干扰）</div>
                </div>
              </div>
              <div className="jobs-form-row">
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleResumeSync('boss', false)}>Dry-run 预检</button>
                <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--danger" onClick={() => void handleResumeSync('boss', true)}>确认上传</button>
              </div>
            </div>

            <div className="jobs-platform-sync-card">
              <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-3)' }}>
                <div className="jobs-platform-badge">猎</div>
                <div>
                  <div style={{ fontWeight: 'var(--fw-semibold)', color: 'var(--ink)' }}>猎聘 · 附件简历</div>
                  <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)', marginTop: '2px' }}>同步最新渲染文件到猎聘附件简历（采集时会自动排队，互不干扰）</div>
                </div>
              </div>
              <div className="jobs-form-row">
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleResumeSync('liepin', false)}>Dry-run 预检</button>
                <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--danger" onClick={() => void handleResumeSync('liepin', true)}>确认上传</button>
              </div>
            </div>
          </div>

          <div className="jobs-box jobs-live-card">
            <div className="jobs-live-head">
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0 }}>简历上传直播视窗</h2>
                {resumeLive.status === 'running' ? (
                  <span className="jobs-term-live-badge">
                    <span className="jobs-term-live-dot" />
                    LIVE 直播中
                  </span>
                ) : resumeLive.status === 'synced' ? (
                  <span className="jobs-chip jobs-chip--ok">✓ 已上传成功 · 画面已定格</span>
                ) : resumeLive.status === 'dry_run_ok' ? (
                  <span className="jobs-chip jobs-chip--info">✓ Dry-run 预检完成 · 画面已定格</span>
                ) : resumeLive.status === 'error' || resumeLive.status === 'need_login' || resumeLive.status === 'challenge' ? (
                  <span className="jobs-chip jobs-chip--danger">⚠ 未完成 · 画面已定格供排查</span>
                ) : (
                  <span className="jobs-chip">待机</span>
                )}
              </div>
              <div className="jobs-form-row" style={{ gap: '6px' }}>
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void loadResumeLiveState()}>
                  刷新画面
                </button>
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setShowLiveViewport(v => !v)}>
                  {showLiveViewport ? '收起直播窗' : '展开直播窗'}
                </button>
              </div>
            </div>

            {showLiveViewport && (
              <>
                <div className="jobs-live-overlay-bar">
                  <span>
                    {resumeLive.step || '点击上方「Dry-run 预检」或「确认上传」后，这里会实时直播上传过程并在最终状态定格，方便你一眼确认是否上传成功。'}
                  </span>
                  {resumeLive.updatedAt && (
                    <span style={{ color: 'var(--muted)' }}>
                      {resumeLive.platformLabel || ''} · 更新于 {resumeLive.updatedAt.slice(11, 19)}
                    </span>
                  )}
                </div>

                <div className="jobs-live-screen">
                  {resumeLive.hasFrame ? (
                    <img
                      src={`/api/jobs/resume-sync/live-frame?v=${resumeLive.frameSeq || 0}_${resumeLive.frameMtime || 0}`}
                      alt="简历上传实时画面"
                    />
                  ) : (
                    <div style={{ color: 'var(--muted)', fontSize: 'var(--fs-sm)', padding: 'var(--space-5)', textAlign: 'center' }}>
                      暂无直播画面。点击上方「Dry-run 预检」或「确认上传」后将自动开启实时视窗，上传完成后会停留在最终结果页供你核对。
                    </div>
                  )}
                </div>

                {resumeLive.status !== 'idle' && (
                  <div className="jobs-live-verdict">
                    <div className="jobs-live-verdict__item">
                      <div className="jobs-live-verdict__label">本地待传 PDF</div>
                      <div className="jobs-live-verdict__val">
                        {resumeLive.localPdf ? `${resumeLive.localPdf.name} (${resumeLive.localPdf.sizeKb} KB)` : '—'}
                      </div>
                    </div>
                    <div className="jobs-live-verdict__item">
                      <div className="jobs-live-verdict__label">上传前平台附件</div>
                      <div className="jobs-live-verdict__val">
                        {resumeLive.remoteBefore?.existingPdfs?.length ? resumeLive.remoteBefore.existingPdfs.join('、') : '未检测到 / 无'}
                      </div>
                    </div>
                    <div className="jobs-live-verdict__item">
                      <div className="jobs-live-verdict__label">{resumeLive.live === true ? '上传后平台附件（核对结果）' : '检测到的上传入口'}</div>
                      <div className="jobs-live-verdict__val">
                        {resumeLive.live === true
                          ? (resumeLive.remoteAfter?.existingPdfs?.length ? resumeLive.remoteAfter.existingPdfs.join('、') : (resumeLive.note || '等待核对'))
                          : (resumeLive.remoteBefore?.uploadBtnTexts?.length ? resumeLive.remoteBefore.uploadBtnTexts.join(' / ') : (resumeLive.note || '—'))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="jobs-box">
            <h2>本地已就绪简历文件（{resumes.length} 份 · Word + PDF）</h2>
            {resumes.length === 0 ? (
              <div className="jobs-empty"><div className="jobs-empty__title">暂未检测到渲染好的 PDF</div></div>
            ) : (
              <div className="jobs-block-list">
                {resumes.map(r => (
                  <div key={r.name} className="jobs-block-row">
                    <div>
                      <div style={{ fontWeight: 'var(--fw-medium)', color: 'var(--ink)' }}>{r.name}</div>
                      <div style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                        {r.sizeKb} KB · 更新于 {r.updatedAt.slice(0, 16).replace('T', ' ')}
                      </div>
                    </div>
                    <span className="jobs-chip jobs-chip--ok">可同步</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'apply' && (
        <section>
          <div className="jobs-two-col">
            <div className="jobs-box">
              <h2>今日自动投递配额与执行</h2>
              <p>
                今日已真实投递 <strong>{applyQueue?.todayApplied ?? 0}</strong> / {applyQueue?.dailyLimit ?? schedule.dailyLimit} 条
                （待投 {applyQueue?.stats.pending ?? 0} · 完成 {applyQueue?.stats.applied ?? 0} · 失败 {applyQueue?.stats.failed ?? 0}）
              </p>
              <div className="jobs-quota-bar" aria-label="今日配额进度">
                <div
                  className="jobs-quota-bar__fill"
                  style={{
                    width: `${Math.min(100, Math.round(((applyQueue?.todayApplied ?? 0) / Math.max(1, applyQueue?.dailyLimit ?? schedule.dailyLimit)) * 100))}%`,
                  }}
                />
              </div>
              <div className="jobs-form-row">
                <button type="button" className="jobs-btn" onClick={() => void handleEnqueueHighScore()}>
                  一键将高分岗位入队（≥{schedule.minScore}分）
                </button>
                <button type="button" className="jobs-btn jobs-btn--primary" onClick={() => void handleRunApplyQueue(false)}>
                  Dry-run 预检
                </button>
                <button type="button" className="jobs-btn jobs-btn--danger" onClick={() => void handleRunApplyQueue(true)}>
                  开始真实自动投递
                </button>
              </div>
            </div>

            <div className="jobs-box">
              <h2>每日定时自动采集与自动入队</h2>
              <div className="jobs-form-row" style={{ alignItems: 'center' }}>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-sm)', color: 'var(--ink)' }}>
                  <input type="checkbox" checked={schedule.enabled} onChange={e => setSchedule(s => ({ ...s, enabled: e.target.checked }))} />
                  开启每日定时采集
                </label>
                <input
                  type="time"
                  className="jobs-input"
                  style={{ flex: '0 0 120px' }}
                  value={schedule.time}
                  onChange={e => setSchedule(s => ({ ...s, time: e.target.value }))}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: 'var(--fs-sm)', color: 'var(--soft)' }}>
                  <input type="checkbox" checked={schedule.autoEnqueue} onChange={e => setSchedule(s => ({ ...s, autoEnqueue: e.target.checked }))} />
                  采完自动将高分岗位入队
                </label>
              </div>
          <div className="jobs-form-row jobs-form-row--end">
            <label className="jobs-inline-field" style={{ flex: '1 1 200px' }}>
              <span>定时关键词</span>
              <input className="jobs-input" value={schedule.keyword} onChange={e => setSchedule(s => ({ ...s, keyword: e.target.value }))} placeholder="多个用逗号分隔" />
            </label>
            <label className="jobs-inline-field" style={{ flex: '1 1 180px' }}>
              <span>定时城市</span>
              <input className="jobs-input" value={schedule.city} onChange={e => setSchedule(s => ({ ...s, city: e.target.value }))} placeholder="多个用逗号分隔" />
            </label>
          </div>
              <div className="jobs-form-row" style={{ alignItems: 'center' }}>
                <label style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                  入队分数阈值
                  <input
                    type="number"
                    min={0}
                    max={100}
                    className="jobs-input"
                    style={{ width: '76px', marginLeft: '6px' }}
                    value={schedule.minScore}
                    onChange={e => setSchedule(s => ({ ...s, minScore: Number(e.target.value) || 0 }))}
                  />
                </label>
                <label style={{ fontSize: 'var(--fs-xs)', color: 'var(--muted)' }}>
                  每日投递上限
                  <input
                    type="number"
                    min={1}
                    max={100}
                    className="jobs-input"
                    style={{ width: '76px', marginLeft: '6px' }}
                    value={schedule.dailyLimit}
                    onChange={e => setSchedule(s => ({ ...s, dailyLimit: Number(e.target.value) || 20 }))}
                  />
                </label>
                <button type="button" className="jobs-btn jobs-btn--primary" disabled={savingSchedule} onClick={() => void handleSaveSchedule()}>
                  {savingSchedule ? '保存中...' : '保存调度配置'}
                </button>
              </div>
            </div>
          </div>

          <div className="jobs-box" style={{ marginTop: 'var(--space-4)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
              <h2>投递队列（{filteredQueueItems.length} / {applyQueue?.items.length ?? 0} 条）</h2>
              <div className="jobs-form-row" style={{ gap: '6px' }}>
                {(['all', 'pending', 'applied', 'failed'] as const).map(f => (
                  <button
                    key={f}
                    type="button"
                    className={`jobs-btn jobs-btn--sm ${queueFilter === f ? 'jobs-btn--primary' : ''}`}
                    onClick={() => setQueueFilter(f)}
                  >
                    {f === 'all' ? '全部' : APPLY_STATUS_LABELS[f]}
                  </button>
                ))}
                <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void loadApplyData()}>刷新</button>
              </div>
            </div>
            {filteredQueueItems.length === 0 ? (
              <div className="jobs-empty">
                <div className="jobs-empty__title">当前筛选下投递队列为空</div>
                <div>点上方「一键将高分岗位入队」，或在「候选职位」里点卡片上的「加入投递队列」。</div>
              </div>
            ) : (
              <div className="jobs-list">
                {filteredQueueItems.map(item => {
                  const draft = queueDrafts[item.id] || { greetingText: item.greetingText || '', resumeVariant: item.resumeVariant || 'default' };
                  return (
                    <article key={item.id} className="jobs-card">
                      <div className="jobs-card__top">
                        <h3 className="jobs-card__title">{item.title || item.jobId}</h3>
                        <div className="jobs-card__salary">{item.salary || ''}</div>
                      </div>
                      <div className="jobs-card__meta">
                        {[item.company, item.city, item.platform === 'boss' ? 'BOSS直聘' : '猎聘'].filter(Boolean).join(' ｜ ')}
                      </div>
                      <div className="jobs-card__chips">
                        <span className={`jobs-chip ${item.status === 'applied' ? 'jobs-chip--ok' : item.status === 'failed' ? 'jobs-chip--danger' : 'jobs-chip--info'}`}>
                          {APPLY_STATUS_LABELS[item.status] || item.status}{item.dryRun && item.status === 'applied' ? '（Dry-run 预检）' : ''}
                        </span>
                        {typeof item.matchScore === 'number' && item.matchScore >= 0 && (
                          <span className="jobs-chip jobs-chip--ok">匹配 {item.matchScore} 分</span>
                        )}
                      </div>
                      {item.errorMsg && (
                        <div className="jobs-card__meta" style={{ color: item.status === 'failed' ? 'var(--danger-text)' : 'var(--soft)' }}>
                          执行说明：{item.errorMsg}
                        </div>
                      )}
                      <textarea
                        className="jobs-queue-textarea"
                        rows={3}
                        value={draft.greetingText}
                        onChange={e => setQueueDrafts(prev => ({ ...prev, [item.id]: { ...draft, greetingText: e.target.value } }))}
                        placeholder="打招呼话术..."
                      />
                      <div className="jobs-card__foot">
                        <select
                          className="jobs-select"
                          aria-label="选用简历版本"
                          value={draft.resumeVariant}
                          onChange={e => setQueueDrafts(prev => ({ ...prev, [item.id]: { ...draft, resumeVariant: e.target.value as 'default' | 'ai' } }))}
                        >
                          <option value="default">通用运营总监版</option>
                          <option value="ai">AI 增效专项版</option>
                        </select>
                        <div className="jobs-card__actions">
                          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void handleSaveQueueItem(item.id)}>保存修改</button>
                          {item.url && <a className="jobs-btn jobs-btn--sm" href={item.url} target="_blank" rel="noopener noreferrer">原职位页</a>}
                          <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--danger" onClick={() => void handleRemoveQueueItem(item.id)}>移出队列</button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'blocklist' && (
        <section className="jobs-two-col">
          <div className="jobs-box">
            <h2>屏蔽公司名单（仅存本机，不入 Git）</h2>
            <p>按全称或简称包含匹配（忽略空格和有限公司后缀）。保存后立即重新判定职位库内全部历史岗位。</p>
            <div className="jobs-form-row">
              <input className="jobs-input" value={newBlockName} onChange={e => setNewBlockName(e.target.value)} placeholder="公司简称或全称（如：示例公司A、某科技公司）" />
              <input className="jobs-input" value={newBlockReason} onChange={e => setNewBlockReason(e.target.value)} placeholder="原因（现雇主/前雇主/外包）" />
              <button type="button" className="jobs-btn jobs-btn--primary" onClick={() => void handleAddBlock()}>添加并重算</button>
            </div>
            <div className="jobs-block-list">
              {blocklist.companies.length === 0 ? (
                <div className="jobs-empty"><div className="jobs-empty__title">屏蔽名单为空</div></div>
              ) : blocklist.companies.map((c, idx) => (
                <div key={`${c.name}-${idx}`} className="jobs-block-row">
                  <div>
                    <span className="jobs-block-row__name">{c.name}</span>
                    <span className="jobs-block-row__reason">{c.reason}</span>
                  </div>
                  <button
                    type="button"
                    className="jobs-btn jobs-btn--sm jobs-btn--danger"
                    onClick={() => void persistBlocklist(blocklist.companies.filter((_, i) => i !== idx), blocklist.reviewIndustries)}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div className="jobs-box">
            <h2>隐藏公司高风险行业词</h2>
            <p>猎头发布“某国内大型科技公司”这类匿名岗位时，如果行业命中以下关键词，会在卡片上标出橙色预警，提醒先核实是不是现雇主。</p>
            <div className="jobs-form-row">
              <input className="jobs-input" value={industriesInput} onChange={e => setIndustriesInput(e.target.value)} placeholder="逗号分隔，如：互联网,消费科技,SaaS" />
              <button
                type="button"
                className="jobs-btn"
                onClick={() => void persistBlocklist(blocklist.companies, industriesInput.split(/[,，]/).map(s => s.trim()).filter(Boolean))}
              >
                保存行业预警词
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 全局唯一引擎活动栏：空闲折叠成紧凑条，有任务运行自动展开 */}
      <section className={`jobs-activity-dock ${isDockOpen ? 'is-open' : ''}`} aria-label="引擎活动栏">
        <div className="jobs-activity-dock__bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
            <Terminal size={15} strokeWidth={2} aria-hidden="true" style={{ color: 'var(--muted)', flexShrink: 0 }} />
            <span className={`jobs-dot ${runner.running ? '' : 'jobs-dot--muted'}`} />
            <span className="jobs-activity-dock__text">
              {runner.running
                ? `正在运行：${runner.action || '任务'}（${runner.progress?.stage || '执行中'}）`
                : runner.status === 'queued'
                  ? `排队中：${runner.action || '任务'}`
                  : runner.endedAt
                    ? `最近任务已结束：${runner.action || '任务'}（exit=${runner.exitCode}）`
                    : '引擎空闲：采集 / 补抓 JD / 投递预检 / 消息同步日志统一在此展示'}
            </span>
          </div>
          <button
            type="button"
            className="jobs-btn jobs-btn--sm"
            onClick={() => setDockExpanded(v => !v)}
          >
            {isDockOpen ? <ChevronDown size={14} strokeWidth={2} aria-hidden="true" /> : <ChevronUp size={14} strokeWidth={2} aria-hidden="true" />}
            {isDockOpen ? '收起实时终端' : '展开实时终端'}
          </button>
        </div>
        {isDockOpen && (
          <DualChannelTerminal
            runner={runner}
            emptyHint="还没有运行记录。点击采集、补抓 JD、预检队列或同步消息后将在此实时显示日志。"
            onStop={id => void handleStopRunner(id)}
            onSelectTask={id => void handleSelectTask(id)}
          />
        )}
      </section>

      {focusOpen && (
        <FocusTriageDrawer
          jobs={jobs}
          onClose={() => setFocusOpen(false)}
          onSetStatus={(job, nextStatus) => handleSetStatus(job as JobItem, nextStatus)}
          onEnqueue={job => handleEnqueueJob(job as JobItem)}
          onEnrich={job => handleEnrichJob(job as JobItem)}
          onQuickBlock={job => handleQuickBlockCompany(job as JobItem)}
          onCopyGreeting={text => void handleCopyGreeting(text)}
        />
      )}

      {profileOpen && (
        <CandidateProfileModal
          onClose={() => setProfileOpen(false)}
          onSaved={summary => {
            toast(summary);
            void loadOverview();
          }}
        />
      )}

      {dossierOpen && (
        <PersonalDossierModal
          onClose={() => setDossierOpen(false)}
          onSaved={msg => {
            toast(msg);
            void loadChatAndInterviews();
          }}
        />
      )}

      {evalTarget && (
        <div className="jobs-modal-mask" onClick={e => { if (e.target === e.currentTarget) setEvalTarget(null); }}>
          <div className="jobs-modal" role="dialog" aria-modal="true" aria-label="AI 匹配与打招呼建议">
            <div className="jobs-modal__head">
              <h2>AI 匹配与话术 · {evalTarget.title}</h2>
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setEvalTarget(null)}>关闭</button>
            </div>
            <div className="jobs-modal__body">
              <div className="jobs-eval-card">
                {evalBusy && !evalResult ? (
                  <div>正在分析职位匹配与话术...</div>
                ) : evalResult ? (
                  <>
                    <h3>建议投递版本：<span style={{ color: 'var(--warning)' }}>{evalResult.recommendedResume}</span></h3>
                    <div style={{ color: 'var(--soft)', marginBottom: 'var(--space-2)' }}>
                      {evalResult.highlights.map((h, i) => <div key={i}>· {h}</div>)}
                    </div>
                    <h3>定制打招呼话术</h3>
                    <pre>{evalResult.greeting}</pre>
                  </>
                ) : (
                  <div>暂无结果</div>
                )}
              </div>

              <div className="jobs-eval-card">
                <h3>粘贴完整 JD 做深度五维打分（可选）</h3>
                <textarea
                  className="jobs-textarea"
                  value={evalJd}
                  onChange={e => setEvalJd(e.target.value)}
                  placeholder="从原网页把完整职位描述复制到这里，点击下方按钮调用本地 AI 网关做五维匹配评估..."
                />
                <div style={{ display: 'flex', gap: 'var(--space-2)', marginTop: 'var(--space-2)', flexWrap: 'wrap' }}>
                  <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" disabled={evalBusy} onClick={() => void handleDeepEval()}>
                    {evalBusy ? '评估中...' : '运行 AI 深度评估'}
                  </button>
                  <button
                    type="button"
                    className="jobs-btn jobs-btn--sm"
                    disabled={!evalResult?.greeting}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(evalResult?.greeting || '');
                        toast('已复制打招呼话术');
                      } catch {
                        toast('复制失败，请手动选中复制');
                      }
                    }}
                  >
                    复制打招呼话术
                  </button>
                </div>
              </div>

              {(evalResult?.aiReport || evalResult?.aiNote) && (
                <div className="jobs-eval-card">
                  <h3>AI 深度评估说明</h3>
                  <pre>{evalResult.aiReport || evalResult.aiNote}</pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
