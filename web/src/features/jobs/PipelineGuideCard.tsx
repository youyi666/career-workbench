import {
  CalendarCheck2,
  ListChecks,
  MessageSquareText,
  Radar,
  ShieldCheck,
  Sparkles,
  Zap,
} from 'lucide-react';
import { QuotaRing } from './ScoreRing';

export type PipelineStepId = 1 | 2 | 3 | 4 | 5;

export type PipelineGuideProps = {
  totalJobs: number;
  todayNewCount: number;
  strongCount: number;
  shortlistedCount: number;
  appliedCount: number;
  missingJdStrongCount: number;
  pendingQueueCount: number;
  todayApplied: number;
  dailyLimit: number;
  convTotal: number;
  convInterviewReady: number;
  pendingInterviews: number;
  confirmedInterviews: number;
  upcomingInterviews24h: number;
  resumeCount: number;
  lastCrawlAt?: string;
  refuseWechat: boolean;
  resumeRevisionPolicy: 'evaluate' | 'refuse_all';
  scheduleEnabled: boolean;
  scheduleTime: string;
  isCrawlActive: boolean;
  onRunDailyPipeline: () => void;
  onRunCrawl: () => void;
  onOpenFocusTriage: () => void;
  onEnrichStrongMissing: () => void;
  onEnqueueHighScore: () => void;
  onGoTab: (tab: 'board' | 'apply' | 'chat' | 'interviews') => void;
};

export function PipelineGuideCard(props: PipelineGuideProps) {
  const currentStep: PipelineStepId =
    props.upcomingInterviews24h > 0 || props.pendingInterviews > 0
      ? 5
      : props.convInterviewReady > 0 || props.convTotal > 0
        ? 4
        : props.pendingQueueCount > 0
          ? 3
          : props.strongCount > 0 && props.shortlistedCount === 0
            ? 2
            : 1;

  const headline =
    props.upcomingInterviews24h > 0
      ? `24 小时内有 ${props.upcomingInterviews24h} 场面试，建议优先核对作战简报`
      : props.pendingInterviews > 0
        ? `${props.pendingInterviews} 场约面待你确认时间段`
        : props.convInterviewReady > 0
          ? `${props.convInterviewReady} 位 HR 已通过二筛，可安排约面`
          : props.pendingQueueCount > 0
            ? `投递队列有 ${props.pendingQueueCount} 条待预检，随时可启动`
            : props.strongCount > 0
              ? `当前有 ${props.strongCount} 个高分机会待初筛`
              : '今日监控尚未运行，先采集最新岗位';

  const summary =
    props.missingJdStrongCount > 0
      ? `在库 ${props.totalJobs} 个去重岗位，其中 ${props.missingJdStrongCount} 条高分岗位缺完整 JD，补抓后五维打分和话术更精准。`
      : `在库 ${props.totalJobs} 个去重岗位，已按个人画像完成打分；所有对外沟通默认 Dry-run 预检，绝不误发。`;

  const lastCrawlText = props.lastCrawlAt
    ? `上次 ${props.lastCrawlAt.slice(5, 16).replace('T', ' ')}`
    : '今日未执行闭环';

  const ribbonTotal = Math.max(1, props.totalJobs);
  const ribbonStrong = Math.min(100, Math.round((props.strongCount / ribbonTotal) * 100));
  const ribbonShort = Math.min(100, Math.round((props.shortlistedCount / ribbonTotal) * 100));
  const ribbonApplied = Math.min(100, Math.round((props.appliedCount / ribbonTotal) * 100));

  const primaryAction =
    currentStep === 5
      ? { label: '查看面试日程', onClick: () => props.onGoTab('interviews'), icon: CalendarCheck2 }
      : currentStep === 4
        ? { label: '进入沟通收件箱', onClick: () => props.onGoTab('chat'), icon: MessageSquareText }
        : currentStep === 3
          ? { label: `预检投递队列 (${props.pendingQueueCount})`, onClick: () => props.onGoTab('apply'), icon: ListChecks }
          : currentStep === 2
            ? { label: `专注速审 (${props.strongCount})`, onClick: props.onOpenFocusTriage, icon: Zap }
            : { label: props.isCrawlActive ? '正在采集...' : '运行今日监控闭环', onClick: props.onRunDailyPipeline, icon: Radar };
  const PrimaryIcon = primaryAction.icon;

  const steps: {
    id: PipelineStepId;
    title: string;
    metric: string;
    sub: string;
    icon: typeof Radar;
    actionLabel: string;
    disabled?: boolean;
    onAction: () => void;
  }[] = [
    {
      id: 1,
      title: '监控找岗',
      metric: `${props.totalJobs}`,
      sub: props.todayNewCount > 0 ? `今日新增 ${props.todayNewCount}` : lastCrawlText,
      icon: Radar,
      actionLabel: props.isCrawlActive ? '采集中...' : '运行今日闭环',
      disabled: props.isCrawlActive,
      onAction: props.onRunDailyPipeline,
    },
    {
      id: 2,
      title: '初筛补 JD',
      metric: `${props.strongCount}`,
      sub: props.missingJdStrongCount > 0 ? `${props.missingJdStrongCount} 条高分缺 JD` : 'JD 已齐全',
      icon: Sparkles,
      actionLabel: props.missingJdStrongCount > 0 ? '补抓缺 JD' : '专注速审',
      onAction: props.missingJdStrongCount > 0 ? props.onEnrichStrongMissing : props.onOpenFocusTriage,
    },
    {
      id: 3,
      title: '打招呼入队',
      metric: `${props.pendingQueueCount}`,
      sub: `今日配额 ${props.todayApplied}/${props.dailyLimit}`,
      icon: ListChecks,
      actionLabel: props.pendingQueueCount > 0 ? '管理队列' : '高分入队',
      onAction: props.pendingQueueCount > 0 ? () => props.onGoTab('apply') : props.onEnqueueHighScore,
    },
    {
      id: 4,
      title: 'AI 二筛沟通',
      metric: `${props.convTotal}`,
      sub: props.convInterviewReady > 0 ? `${props.convInterviewReady} 个待约面` : '自动追问与打标',
      icon: MessageSquareText,
      actionLabel: '进入收件箱',
      onAction: () => props.onGoTab('chat'),
    },
    {
      id: 5,
      title: '面试排期',
      metric: `${props.confirmedInterviews}`,
      sub: props.pendingInterviews > 0 ? `${props.pendingInterviews} 场待确认` : '含 .ics 与简报',
      icon: CalendarCheck2,
      actionLabel: '管理日程',
      onAction: () => props.onGoTab('interviews'),
    },
  ];

  return (
    <div className="jobs-briefing" role="region" aria-label="五步求职自动化流水线">
      <div className="jobs-briefing__hero">
        <div className="jobs-briefing__lead">
          <div className="jobs-briefing__kicker">
            <span className="jobs-briefing__pulse" aria-hidden="true" />
            <span>当前优先建议：第 {currentStep} 步 · {steps[currentStep - 1].title}</span>
          </div>
          <h2 className="jobs-briefing__headline">{headline}</h2>
          <p className="jobs-briefing__summary">{summary}</p>

          <div className="jobs-ribbon" aria-label="库内质量构成">
            <div className="jobs-ribbon__bar">
              <i className="is-strong" style={{ width: `${Math.max(4, ribbonStrong)}%` }} />
              <i className="is-short" style={{ width: `${ribbonShort}%` }} />
              <i className="is-applied" style={{ width: `${ribbonApplied}%` }} />
            </div>
            <div className="jobs-ribbon__legend">
              <span><b className="is-strong" />强烈推荐 ≥80（{props.strongCount}）</span>
              <span><b className="is-short" />已标有意向（{props.shortlistedCount}）</span>
              <span><b className="is-applied" />已投递（{props.appliedCount}）</span>
            </div>
          </div>

          <div className="jobs-briefing__ctas">
            <button
              type="button"
              className="jobs-btn jobs-btn--primary"
              disabled={currentStep === 1 && props.isCrawlActive}
              onClick={primaryAction.onClick}
            >
              <PrimaryIcon size={15} strokeWidth={2} aria-hidden="true" />
              {primaryAction.label}
            </button>
            {currentStep !== 1 && (
              <button
                type="button"
                className="jobs-btn"
                disabled={props.isCrawlActive}
                onClick={props.onRunDailyPipeline}
              >
                <Radar size={15} strokeWidth={1.85} aria-hidden="true" />
                运行今日闭环
              </button>
            )}
            <button
              type="button"
              className="jobs-btn"
              disabled={props.isCrawlActive}
              onClick={props.onRunCrawl}
            >
              一键采集
            </button>
          </div>
        </div>

        <div className="jobs-briefing__side">
          <div className="jobs-briefing__quota-box">
            <QuotaRing current={props.todayApplied} limit={props.dailyLimit} size={74} strokeWidth={6} />
            <div className="jobs-briefing__quota-meta">
              <strong>今日自动投递配额</strong>
              <span>防风控节奏 15–35 秒/条，遇滑块立即停止</span>
            </div>
          </div>
          <div className="jobs-briefing__rules">
            <div className="jobs-briefing__rule-row">
              <ShieldCheck size={14} strokeWidth={2} aria-hidden="true" />
              <span>沟通铁律</span>
              <strong>{props.refuseWechat ? '拒加微信' : '未限'} · {props.resumeRevisionPolicy === 'refuse_all' ? '拒改简历' : '改简历评估'}</strong>
            </div>
            <div className="jobs-briefing__rule-row">
              <Radar size={14} strokeWidth={2} aria-hidden="true" />
              <span>定时监控</span>
              <strong>{props.scheduleEnabled ? `每日 ${props.scheduleTime}` : '未开启'}</strong>
            </div>
            <div className="jobs-briefing__rule-row">
              <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
              <span>投递版简历</span>
              <strong>{props.resumeCount > 0 ? `已就绪 ${props.resumeCount} 份` : '未检测到'}</strong>
            </div>
          </div>
        </div>
      </div>

      <div className="jobs-pipeline-grid">
        {steps.map(step => {
          const isCurrent = step.id === currentStep;
          const Icon = step.icon;
          return (
            <div
              key={step.id}
              className={`jobs-pipeline-step ${isCurrent ? 'is-current' : ''}`}
            >
              <div className="jobs-pipeline-step__top">
                <span className="jobs-pipeline-step__icon">
                  <Icon size={14} strokeWidth={2} aria-hidden="true" />
                </span>
                <span className="jobs-pipeline-step__title">{step.id}. {step.title}</span>
              </div>
              <div className="jobs-pipeline-step__metric">{step.metric}</div>
              <div className="jobs-pipeline-step__sub">{step.sub}</div>
              <button
                type="button"
                className={`jobs-btn jobs-btn--sm ${isCurrent ? 'jobs-btn--primary' : ''}`}
                disabled={step.disabled}
                onClick={step.onAction}
              >
                {step.actionLabel}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
