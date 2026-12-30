import { useEffect, useMemo, useState } from 'react';
import { MatchDimensionsBar, type MatchDimensions } from './MatchDimensionsBar';

export type FocusJobItem = {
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
    score: number;
    tier: string;
    tierLabel: string;
    recommendedResume: string;
    hasJd: boolean;
    reasons: string[];
    gates: string[];
    dimensions?: MatchDimensions;
  } | null;
};

type FocusEvalPreview = {
  recommendedResume: string;
  highlights: string[];
  greeting: string;
};

const STATUS_LABELS: Record<string, string> = {
  new: '待看',
  shortlisted: '有意向',
  applied: '已投递',
  ignored: '已忽略',
  blocked: '已屏蔽',
};

type FocusTriageDrawerProps = {
  jobs: FocusJobItem[];
  onClose: () => void;
  onSetStatus: (job: FocusJobItem, status: string) => Promise<void>;
  onEnqueue: (job: FocusJobItem) => Promise<void>;
  onEnrich: (job: FocusJobItem) => Promise<void>;
  onQuickBlock: (job: FocusJobItem) => Promise<void>;
  onCopyGreeting: (text: string) => void;
};

export function FocusTriageDrawer({
  jobs,
  onClose,
  onSetStatus,
  onEnqueue,
  onEnrich,
  onQuickBlock,
  onCopyGreeting,
}: FocusTriageDrawerProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [previewCache, setPreviewCache] = useState<Record<string, FocusEvalPreview>>({});
  const [previewLoading, setPreviewLoading] = useState(false);

  const clampedIndex = jobs.length === 0 ? 0 : Math.min(activeIndex, jobs.length - 1);
  const activeJob = jobs[clampedIndex] || null;
  const activeKey = activeJob ? `${activeJob.platform}:${activeJob.jobId}` : '';

  useEffect(() => {
    if (activeIndex !== clampedIndex) setActiveIndex(clampedIndex);
  }, [activeIndex, clampedIndex]);

  useEffect(() => {
    if (!activeJob || previewCache[activeKey]) return;
    let cancelled = false;
    setPreviewLoading(true);
    fetch('/api/jobs/evaluate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: activeJob.platform, jobId: activeJob.jobId }),
    })
      .then(async res => {
        if (!res.ok) return null;
        return (await res.json()) as FocusEvalPreview;
      })
      .then(data => {
        if (!cancelled && data?.greeting) {
          setPreviewCache(prev => ({ ...prev, [activeKey]: data }));
        }
      })
      .catch(() => { /* 忽略单条预览失败 */ })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeJob, activeKey, previewCache]);

  const advanceNext = () => {
    setActiveIndex(prev => Math.min(prev + 1, Math.max(0, jobs.length - 1)));
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      )) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const k = e.key.toLowerCase();
      if (k === 'escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (!activeJob) return;

      if (k === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex(prev => Math.min(prev + 1, jobs.length - 1));
      } else if (k === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex(prev => Math.max(prev - 1, 0));
      } else if (k === 's' && !activeJob.blocked && activeJob.status !== 'shortlisted') {
        e.preventDefault();
        void onSetStatus(activeJob, 'shortlisted');
        advanceNext();
      } else if (k === 'q' && !activeJob.blocked && activeJob.status !== 'applied') {
        e.preventDefault();
        void onEnqueue(activeJob);
        advanceNext();
      } else if (k === 'x' && !activeJob.blocked && activeJob.status !== 'ignored') {
        e.preventDefault();
        void onSetStatus(activeJob, 'ignored');
        advanceNext();
      } else if (k === 'e' && !activeJob.blocked && (!activeJob.description || activeJob.description.trim().length < 40)) {
        e.preventDefault();
        void onEnrich(activeJob);
      } else if (k === 'b' && !activeJob.blocked && activeJob.company.trim() && !activeJob.riskFlags.includes('hidden_company')) {
        e.preventDefault();
        void onQuickBlock(activeJob);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const activePreview = activeKey ? previewCache[activeKey] : null;
  const hasFullJd = Boolean(activeJob?.description && activeJob.description.trim().length >= 40);
  const canQuickBlock = Boolean(activeJob && !activeJob.blocked && activeJob.company.trim() && !activeJob.riskFlags.includes('hidden_company'));

  const summaryCounts = useMemo(() => {
    let withJd = 0;
    let strong = 0;
    for (const j of jobs) {
      if (j.description && j.description.trim().length >= 40) withJd += 1;
      if ((j.matchScore ?? 0) >= 80) strong += 1;
    }
    return { withJd, strong };
  }, [jobs]);

  return (
    <div className="jobs-modal-mask jobs-focus-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="jobs-focus-shell" role="dialog" aria-modal="true" aria-label="极速筛岗专注模式">
        <header className="jobs-focus-head">
          <div className="jobs-focus-head__left">
            <h2 className="jobs-focus-head__title">极速筛岗专注模式</h2>
            <span className="jobs-chip jobs-chip--info">
              {jobs.length > 0 ? `第 ${clampedIndex + 1} / ${jobs.length} 条` : '0 条'}
            </span>
            <span className="jobs-chip">高分 {summaryCounts.strong} · 完整JD {summaryCounts.withJd}</span>
          </div>
          <div className="jobs-focus-head__right">
            <span className="jobs-focus-hints">J/K 切换 · S 有意向 · Q 入队 · X 忽略 · E 补抓 · B 拉黑 · Esc 退出</span>
            <button type="button" className="jobs-btn jobs-btn--sm" onClick={onClose}>退出专注模式</button>
          </div>
        </header>

        {!activeJob ? (
          <div className="jobs-empty" style={{ margin: 'var(--space-5)' }}>
            <div className="jobs-empty__title">当前筛选列表已全部处理完</div>
            <div>可以关闭专注模式切换筛选条件，或前往「投递队列」处理已入队岗位。</div>
            <button type="button" className="jobs-btn jobs-btn--primary" onClick={onClose}>返回列表</button>
          </div>
        ) : (
          <div className="jobs-focus-body">
            <aside className="jobs-focus-rail" aria-label="待审职位列表">
              {jobs.map((j, idx) => {
                const isAct = idx === clampedIndex;
                const jdOk = Boolean(j.description && j.description.trim().length >= 40);
                return (
                  <button
                    key={`${j.platform}:${j.jobId}`}
                    type="button"
                    className={`jobs-focus-item ${isAct ? 'is-active' : ''}`}
                    onClick={() => setActiveIndex(idx)}
                  >
                    <div className="jobs-focus-item__top">
                      <span className={`jobs-chip ${Number(j.matchScore) >= 80 ? 'jobs-chip--ok' : Number(j.matchScore) >= 65 ? 'jobs-chip--info' : ''}`}>
                        {typeof j.matchScore === 'number' && j.matchScore >= 0 ? `${j.matchScore}分` : '未评'}
                      </span>
                      <span className="jobs-focus-item__sal">{j.salary || '面议'}</span>
                    </div>
                    <div className="jobs-focus-item__title">{j.title}</div>
                    <div className="jobs-focus-item__meta">
                      <span>{j.company || '(未公开)'} · {j.city || '未知'}</span>
                      <span>{jdOk ? '有JD' : '缺JD'} · {STATUS_LABELS[j.status] || j.status}</span>
                    </div>
                  </button>
                );
              })}
            </aside>

            <section className="jobs-focus-detail">
              <div className="jobs-focus-detail__scroll">
                <div className="jobs-card__top">
                  <h3 className="jobs-focus-detail__title">{activeJob.title}</h3>
                  <div className="jobs-card__salary">{activeJob.salary || '薪资面议'}</div>
                </div>

                <div className="jobs-card__meta">
                  {[
                    activeJob.company || '(公司未公开)',
                    [activeJob.city, activeJob.district].filter(Boolean).join(' · '),
                    activeJob.experience,
                    activeJob.degree,
                    activeJob.industry,
                    activeJob.scale,
                  ].filter(Boolean).join(' ｜ ')}
                </div>

                <div className="jobs-card__chips">
                  <span className="jobs-chip jobs-chip--info">{activeJob.platform === 'boss' ? 'BOSS直聘' : '猎聘'}</span>
                  <span className="jobs-chip">{activeJob.recruiterType === 'headhunter' ? '猎头' : '企业直招'}{activeJob.recruiterName ? ` · ${activeJob.recruiterName}` : ''}</span>
                  <span className="jobs-chip">状态：{STATUS_LABELS[activeJob.status] || activeJob.status}</span>
                  {activeJob.matchSummary?.recommendedResume && (
                    <span className="jobs-chip jobs-chip--ok">推荐简历：{activeJob.matchSummary.recommendedResume}</span>
                  )}
                  {(activeJob.matchSummary?.gates || []).map(g => (
                    <span key={g} className="jobs-chip jobs-chip--warn">{g}</span>
                  ))}
                  {activeJob.riskFlags.includes('hidden_company_same_industry') && (
                    <span className="jobs-chip jobs-chip--warn">隐藏公司 · 同行业需核实</span>
                  )}
                  {(activeJob.tags || []).slice(0, 8).map(t => (
                    <span key={t} className="jobs-chip">{t}</span>
                  ))}
                </div>

                <MatchDimensionsBar dimensions={activeJob.matchSummary?.dimensions} />

                {activeJob.matchSummary?.reasons && activeJob.matchSummary.reasons.length > 0 && (
                  <div className="jobs-card__meta">匹配依据：{activeJob.matchSummary.reasons.join(' ｜ ')}</div>
                )}

                <div className="jobs-eval-card">
                  <div className="jobs-focus-section-head">
                    <h3>完整任职要求（JD）</h3>
                    {!activeJob.blocked && !hasFullJd && (
                      <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void onEnrich(activeJob)}>
                        立即补抓 JD (E)
                      </button>
                    )}
                  </div>
                  {activeJob.description?.trim() ? (
                    <pre className="jobs-focus-jd">{activeJob.description}</pre>
                  ) : (
                    <div className="jobs-card__meta">暂未抓取完整 JD。可按 E 键后台补抓，或点击下方「打开原职位页」核对。</div>
                  )}
                </div>

                <div className="jobs-eval-card">
                  <div className="jobs-focus-section-head">
                    <h3>推荐开场话术预览</h3>
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm"
                      disabled={!activePreview?.greeting}
                      onClick={() => activePreview?.greeting && onCopyGreeting(activePreview.greeting)}
                    >
                      复制话术
                    </button>
                  </div>
                  {previewLoading && !activePreview ? (
                    <div className="jobs-card__meta">正在生成针对性话术...</div>
                  ) : activePreview?.greeting ? (
                    <>
                      <pre>{activePreview.greeting}</pre>
                      {activePreview.highlights?.length > 0 && (
                        <div className="jobs-card__meta" style={{ marginTop: 'var(--space-2)' }}>
                          核心切入点：{activePreview.highlights.join('；')}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="jobs-card__meta">暂未生成话术预览。</div>
                  )}
                </div>
              </div>

              <footer className="jobs-focus-actions">
                <div className="jobs-form-row">
                  <button type="button" className="jobs-btn jobs-btn--sm" disabled={clampedIndex <= 0} onClick={() => setActiveIndex(i => Math.max(0, i - 1))}>
                    上一条 (K)
                  </button>
                  <button type="button" className="jobs-btn jobs-btn--sm" disabled={clampedIndex >= jobs.length - 1} onClick={() => setActiveIndex(i => Math.min(jobs.length - 1, i + 1))}>
                    下一条 (J)
                  </button>
                </div>
                <div className="jobs-form-row">
                  {!activeJob.blocked && activeJob.status !== 'shortlisted' && (
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm"
                      onClick={() => { void onSetStatus(activeJob, 'shortlisted'); advanceNext(); }}
                    >
                      标有意向 (S)
                    </button>
                  )}
                  {!activeJob.blocked && activeJob.status !== 'applied' && (
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm jobs-btn--primary"
                      onClick={() => { void onEnqueue(activeJob); advanceNext(); }}
                    >
                      加入投递队列 (Q)
                    </button>
                  )}
                  {!activeJob.blocked && activeJob.status !== 'ignored' && (
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm"
                      onClick={() => { void onSetStatus(activeJob, 'ignored'); advanceNext(); }}
                    >
                      忽略 (X)
                    </button>
                  )}
                  {canQuickBlock && (
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm jobs-btn--danger"
                      onClick={() => void onQuickBlock(activeJob)}
                    >
                      拉黑公司 (B)
                    </button>
                  )}
                  {activeJob.url && (
                    <a className="jobs-btn jobs-btn--sm" href={activeJob.url} target="_blank" rel="noopener noreferrer">
                      打开原职位页
                    </a>
                  )}
                </div>
              </footer>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
