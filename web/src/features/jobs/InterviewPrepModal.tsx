import { useCallback, useEffect, useState } from 'react';
import { MatchDimensionsBar, type MatchDimensions } from './MatchDimensionsBar';

type PrepBrief = {
  interview: {
    id: number;
    company: string;
    jobTitle: string;
    round?: string;
    format: 'online' | 'onsite';
    interviewer?: string;
    scheduledStartAt?: string;
    confirmedTime?: string;
    locationOrLink?: string;
  };
  job: {
    title: string;
    company: string;
    salary: string;
    city: string;
    district: string;
    experience: string;
    degree: string;
    industry: string;
    scale: string;
    url: string;
    matchScore: number;
    matchSummary?: {
      tierLabel?: string;
      recommendedResume?: string;
      reasons?: string[];
      gates?: string[];
      dimensions?: MatchDimensions;
    } | null;
    description: string;
  } | null;
  extractedInfo: Record<string, string>;
  redLineHit: string;
  unverifiedDimensions: { key: string; label: string; question: string }[];
  questionsToAsk: { category: string; question: string }[];
  starPrompts: { title: string; focus: string; prompt: string }[];
};

export function InterviewPrepModal({
  interviewId,
  onClose,
  onCopyText,
}: {
  interviewId: number;
  onClose: () => void;
  onCopyText: (text: string, message?: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [brief, setBrief] = useState<PrepBrief | null>(null);
  const [checked, setChecked] = useState<Record<number, boolean>>({});

  const loadBrief = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/jobs/interviews/${interviewId}/prep-brief`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || `加载失败（${res.status}）`);
      setBrief(data as PrepBrief);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载作战简报失败');
    } finally {
      setLoading(false);
    }
  }, [interviewId]);

  useEffect(() => {
    void loadBrief();
  }, [loadBrief]);

  function copyQuestions() {
    if (!brief) return;
    const pending = brief.questionsToAsk.filter((_, idx) => !checked[idx]);
    const list = pending.length ? pending : brief.questionsToAsk;
    const text = list.map((q, i) => `${i + 1}. [${q.category}] ${q.question}`).join('\n');
    onCopyText(text, `已复制 ${list.length} 条反问问题`);
  }

  return (
    <div className="jobs-modal-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="jobs-modal jobs-prep-modal" role="dialog" aria-modal="true" aria-label="面试作战简报">
        <div className="jobs-modal__head">
          <div>
            <h2>面试作战简报{brief ? ` · ${brief.interview.company}` : ''}</h2>
            {brief && (
              <p className="jobs-head__sub" style={{ marginTop: '2px' }}>
                {brief.interview.jobTitle} · {brief.interview.round || '面试'} · {brief.interview.scheduledStartAt ? brief.interview.scheduledStartAt.replace('T', ' ') : (brief.interview.confirmedTime || '待排期')}
              </p>
            )}
          </div>
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={onClose}>关闭</button>
        </div>

        <div className="jobs-modal__body">
          {loading ? (
            <div className="jobs-empty"><div className="jobs-empty__title">正在聚合岗位、沟通记录与 STAR 提示...</div></div>
          ) : error ? (
            <div className="jobs-empty jobs-empty--error">
              <div className="jobs-empty__title">加载失败：{error}</div>
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void loadBrief()}>重试</button>
            </div>
          ) : brief ? (
            <>
              {brief.job && (
                <div className="jobs-eval-card">
                  <div className="jobs-focus-section-head">
                    <h3>岗位匹配概况</h3>
                    <div className="jobs-card__chips">
                      {brief.job.matchScore >= 0 && (
                        <span className="jobs-chip jobs-chip--ok">匹配 {brief.job.matchScore} 分</span>
                      )}
                      {brief.job.salary && <span className="jobs-chip jobs-chip--warn">{brief.job.salary}</span>}
                      {brief.job.url && (
                        <a className="jobs-btn jobs-btn--sm" href={brief.job.url} target="_blank" rel="noopener noreferrer">原职位页</a>
                      )}
                    </div>
                  </div>
                  <MatchDimensionsBar dimensions={brief.job.matchSummary?.dimensions} />
                  {brief.job.matchSummary?.reasons && brief.job.matchSummary.reasons.length > 0 && (
                    <div className="jobs-card__meta" style={{ marginTop: 'var(--space-2)' }}>
                      命中依据：{brief.job.matchSummary.reasons.join(' ｜ ')}
                    </div>
                  )}
                  {(brief.job.matchSummary?.gates || []).length > 0 && (
                    <div className="jobs-card__chips" style={{ marginTop: 'var(--space-2)' }}>
                      {(brief.job.matchSummary?.gates || []).map(g => (
                        <span key={g} className="jobs-chip jobs-chip--warn">注意门禁：{g}</span>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="jobs-eval-card">
                <div className="jobs-focus-section-head">
                  <h3>反问面试官清单（可勾选标记已问）</h3>
                  <button type="button" className="jobs-btn jobs-btn--sm" onClick={copyQuestions}>
                    复制反问清单
                  </button>
                </div>
                <div className="jobs-prep-list">
                  {brief.questionsToAsk.map((item, idx) => (
                    <label key={idx} className={`jobs-prep-check ${checked[idx] ? 'is-checked' : ''}`}>
                      <input
                        type="checkbox"
                        checked={Boolean(checked[idx])}
                        onChange={() => setChecked(prev => ({ ...prev, [idx]: !prev[idx] }))}
                      />
                      <div>
                        <span className="jobs-chip">{item.category}</span>
                        <div className="jobs-prep-check__text">{item.question}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="jobs-eval-card">
                <h3>推荐 STAR 案例准备卡片</h3>
                <div className="jobs-prep-stars">
                  {brief.starPrompts.map((star, idx) => (
                    <div key={idx} className="jobs-prep-star">
                      <div className="jobs-prep-star__title">{star.title}</div>
                      <div className="jobs-prep-star__focus">{star.focus}</div>
                      <div className="jobs-prep-star__prompt">{star.prompt}</div>
                    </div>
                  ))}
                </div>
              </div>

              {brief.job?.description && (
                <div className="jobs-eval-card">
                  <h3>关联岗位 JD 原文</h3>
                  <pre className="jobs-focus-jd">{brief.job.description}</pre>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
