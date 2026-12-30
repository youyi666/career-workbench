export type FunnelData = {
  total: number;
  strong: number;
  shortlisted: number;
  queued: number;
  applied: number;
  conversations: number;
  interviewReady: number;
  confirmedInterviews: number;
  pendingInterviews?: number;
  upcomingInterviews24h?: number;
};

export type NextActionItem = {
  id: string;
  tone: 'warn' | 'ok' | 'info';
  title: string;
  detail: string;
  count: number;
  actionLabel: string;
  target: 'board' | 'apply' | 'chat' | 'interviews' | 'resume';
  preset?: 'missing_jd' | 'strong' | 'today';
};

export function OverviewFunnelCard({
  funnel,
  nextActions,
  onNavigate,
}: {
  funnel?: FunnelData | null;
  nextActions?: NextActionItem[] | null;
  onNavigate: (target: NextActionItem['target'], preset?: NextActionItem['preset']) => void;
}) {
  if (!funnel) return null;

  const steps: { label: string; value: number; target: NextActionItem['target']; preset?: NextActionItem['preset'] }[] = [
    { label: '在库总岗位', value: funnel.total, target: 'board' },
    { label: '高分推荐 ≥80', value: funnel.strong, target: 'board', preset: 'strong' },
    { label: '已标有意向', value: funnel.shortlisted, target: 'board' },
    { label: '待投队列', value: funnel.queued, target: 'apply' },
    { label: '已投递', value: funnel.applied, target: 'board' },
    { label: 'HR 沟通', value: funnel.conversations, target: 'chat' },
    { label: '待约面', value: funnel.interviewReady, target: 'chat' },
    { label: '已确认面试', value: funnel.confirmedInterviews, target: 'interviews' },
  ];

  const actions = nextActions || [];

  return (
    <div className="jobs-box">
      <div className="jobs-iv-head">
        <div>
          <h2>求职全链路漏斗与今日待办</h2>
          <p>点击任意阶段或待办直接进入对应工作流（筛选 → 沟通二筛 → 在线/面聊日程）。</p>
        </div>
      </div>

      <div className="jobs-funnel-grid" aria-label="全链路转化漏斗">
        {steps.map(step => (
          <button
            key={step.label}
            type="button"
            className={`jobs-funnel-step ${step.value > 0 ? 'has-value' : ''}`}
            onClick={() => onNavigate(step.target, step.preset)}
          >
            <span className="jobs-funnel-step__val">{step.value}</span>
            <span className="jobs-funnel-step__label">{step.label}</span>
          </button>
        ))}
      </div>

      {actions.length > 0 && (
        <div className="jobs-todo-grid" aria-label="今日建议待办">
          {actions.map(item => (
            <div key={item.id} className={`jobs-todo-card is-${item.tone}`}>
              <div>
                <div className="jobs-todo-card__title">{item.title}</div>
                <div className="jobs-todo-card__detail">{item.detail}</div>
              </div>
              <button
                type="button"
                className={`jobs-btn jobs-btn--sm ${item.tone === 'warn' ? 'jobs-btn--primary' : ''}`}
                onClick={() => onNavigate(item.target, item.preset)}
              >
                {item.actionLabel}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
