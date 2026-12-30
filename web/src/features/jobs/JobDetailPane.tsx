import {
  Ban,
  CalendarPlus,
  ExternalLink,
  MessageSquarePlus,
  Sparkles,
} from 'lucide-react';
import type { MatchDimensions } from './MatchDimensionsBar';
import { CompanyBadge, ScoreRing } from './ScoreRing';

export type DetailJobItem = {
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
  matchScore?: number;
  matchSummary?: {
    tierLabel?: string;
    recommendedResume?: string;
    reasons?: string[];
    gates?: string[];
    dimensions?: MatchDimensions;
  } | null;
};

const STATUS_LABELS: Record<string, string> = {
  new: '待看',
  shortlisted: '有意向',
  applied: '已投递',
  ignored: '已忽略',
  blocked: '已屏蔽',
};

export function JobDetailPane({
  job,
  onEnqueue,
  onEnrich,
  onStartConversation,
  onScheduleInterview,
  onOpenEval,
  onSetStatus,
  onQuickBlock,
}: {
  job: DetailJobItem | null;
  onEnqueue: (job: DetailJobItem) => void;
  onEnrich: (job: DetailJobItem) => void;
  onStartConversation: (job: DetailJobItem) => void;
  onScheduleInterview: (job: DetailJobItem) => void;
  onOpenEval: (job: DetailJobItem) => void;
  onSetStatus: (job: DetailJobItem, nextStatus: string) => void;
  onQuickBlock: (job: DetailJobItem) => void;
}) {
  if (!job) {
    return (
      <aside className="jobs-detail-pane" aria-label="岗位详情工作区">
        <div className="jobs-empty" style={{ margin: 'auto', border: 0, boxShadow: 'none' }}>
          <div className="jobs-empty__title">选择左侧岗位查看决策备忘录</div>
          <div>这里集中展示匹配圆环、完整 JD、核心依据与沟通约面入口。</div>
        </div>
      </aside>
    );
  }

  const hasFullJd = Boolean(job.description && job.description.trim().length >= 40);
  const canQuickBlock = Boolean(!job.blocked && job.company.trim() && !job.riskFlags.includes('hidden_company'));
  const loc = [job.city, job.district].filter(Boolean).join(' · ');
  const metaParts = [job.company || '(公司未公开)', loc, job.experience, job.degree, job.industry, job.scale].filter(Boolean);

  return (
    <aside className="jobs-detail-pane" aria-label="岗位详情工作区">
      <div className="jobs-detail-memo-head">
        <div className="jobs-detail-memo-head__main">
          <CompanyBadge company={job.company} size={44} />
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="jobs-detail-pane__title-row">
              <h3>{job.title}</h3>
            </div>
            <div className="jobs-detail-memo-salary-row">
              <span className="jobs-card__salary">{job.salary || '薪资面议'}</span>
              <span className="jobs-chip jobs-chip--info">{job.platform === 'boss' ? 'BOSS直聘' : '猎聘'}</span>
              <span className="jobs-chip">{STATUS_LABELS[job.status] || job.status}</span>
            </div>
          </div>
        </div>
        <ScoreRing score={job.matchScore} size={58} strokeWidth={4.5} showCaption />
      </div>

      <div className="jobs-card__meta">{metaParts.join(' ｜ ')}</div>

      <div className="jobs-card__chips">
        {job.matchSummary?.recommendedResume && (
          <span className="jobs-chip">推荐：{job.matchSummary.recommendedResume}</span>
        )}
        <span className="jobs-chip">{job.recruiterType === 'headhunter' ? '猎头' : '企业直招'}{job.recruiterName ? ` · ${job.recruiterName}` : ''}</span>
        {job.blocked && <span className="jobs-chip jobs-chip--danger">{job.blockReason || '已屏蔽'}</span>}
        {job.riskFlags.includes('hidden_company_same_industry')
          ? <span className="jobs-chip jobs-chip--warn">隐藏公司 · 同行业需核实</span>
          : job.riskFlags.includes('hidden_company') && <span className="jobs-chip jobs-chip--warn">公司名未公开</span>}
        {(job.matchSummary?.gates || []).map(g => (
          <span key={g} className="jobs-chip jobs-chip--warn">{g}</span>
        ))}
      </div>

      <div className="jobs-detail-pane__actions">
        <div className="jobs-form-row" style={{ gap: '6px' }}>
          {!job.blocked && job.status !== 'applied' && (
            <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" onClick={() => onEnqueue(job)}>
              入队打招呼
            </button>
          )}
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onOpenEval(job)}>
            <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
            AI 匹配与话术
          </button>
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onStartConversation(job)}>
            <MessageSquarePlus size={14} strokeWidth={2} aria-hidden="true" />
            发起沟通记录
          </button>
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onScheduleInterview(job)}>
            <CalendarPlus size={14} strokeWidth={2} aria-hidden="true" />
            安排约面
          </button>
          {job.url && (
            <a className="jobs-btn jobs-btn--sm" href={job.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink size={14} strokeWidth={2} aria-hidden="true" />
              打开原职位页
            </a>
          )}
        </div>
        <div className="jobs-detail-pane__subactions">
          {!job.blocked && !hasFullJd && (
            <button type="button" className="jobs-text-action" onClick={() => onEnrich(job)}>
              补抓完整 JD
            </button>
          )}
          {!job.blocked && job.status !== 'shortlisted' && (
            <button type="button" className="jobs-text-action" onClick={() => onSetStatus(job, 'shortlisted')}>
              标有意向
            </button>
          )}
          {!job.blocked && job.status !== 'applied' && (
            <button type="button" className="jobs-text-action" onClick={() => onSetStatus(job, 'applied')}>
              标已投递
            </button>
          )}
          {!job.blocked && job.status !== 'ignored' && (
            <button type="button" className="jobs-text-action" onClick={() => onSetStatus(job, 'ignored')}>
              忽略
            </button>
          )}
          {!job.blocked && job.status !== 'new' && (
            <button type="button" className="jobs-text-action" onClick={() => onSetStatus(job, 'new')}>
              恢复待看
            </button>
          )}
          {canQuickBlock && (
            <button type="button" className="jobs-text-action is-danger" onClick={() => onQuickBlock(job)}>
              <Ban size={13} strokeWidth={2} aria-hidden="true" />
              拉黑该公司
            </button>
          )}
        </div>
      </div>

      {job.matchSummary?.reasons && job.matchSummary.reasons.length > 0 && (
        <div className="jobs-reason-callout">
          <div className="jobs-reason-callout__title">
            <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
            核心匹配依据
          </div>
          <div className="jobs-reason-callout__body">
            {job.matchSummary.reasons.join(' ｜ ')}
          </div>
        </div>
      )}

      {job.matchSummary?.dimensions && (
        <div className="jobs-detail-pane__section" aria-label="岗位详情五维拆解">
          <div className="jobs-detail-pane__label">匹配拆解（满分 5.0）</div>
          <div className="jobs-detail-dims">
            {([
              ['职能匹配', job.matchSummary.dimensions.functionalFit],
              ['行业契合', job.matchSummary.dimensions.industryFit],
              ['管理幅度', job.matchSummary.dimensions.managementScopeFit],
              ['业务量级', job.matchSummary.dimensions.businessScaleFit],
              ['AI 加分项', job.matchSummary.dimensions.differentiatedEdge],
            ] as const).map(([label, raw]) => {
              const val = Math.max(0, Math.min(5, Number(raw) || 0));
              const pct = Math.round((val / 5) * 100);
              const tone = val >= 4 ? 'is-high' : val >= 3 ? 'is-mid' : 'is-low';
              return (
                <div key={label} className="jobs-detail-dim-row">
                  <span>{label}</span>
                  <div className="jobs-dim-track" aria-hidden="true">
                    <div className={`jobs-dim-fill ${tone}`} style={{ width: `${pct}%` }} />
                  </div>
                  <strong>{val.toFixed(1)} / 5.0</strong>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {job.tags && job.tags.length > 0 && (
        <div className="jobs-detail-pane__section">
          <div className="jobs-detail-pane__label">岗位标签</div>
          <div className="jobs-card__chips">
            {job.tags.map(t => <span key={t} className="jobs-chip">{t}</span>)}
          </div>
        </div>
      )}

      <div className="jobs-detail-pane__section">
        <div className="jobs-detail-pane__label">完整任职要求（JD）</div>
        {hasFullJd ? (
          <pre className="jobs-detail-pane__jd">{job.description}</pre>
        ) : (
          <div className="jobs-detail-pane__empty-jd">
            <span>{job.description ? job.description : '暂未抓取完整岗位描述，补抓后五维打分和打招呼话术会更准确。'}</span>
            {!job.blocked && (
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onEnrich(job)}>
                补抓完整 JD
              </button>
            )}
          </div>
        )}
      </div>

      <div className="jobs-card__time">
        最近出现：{(job.lastSeenAt || '').slice(0, 16).replace('T', ' ') || '未知'}
      </div>
    </aside>
  );
}
