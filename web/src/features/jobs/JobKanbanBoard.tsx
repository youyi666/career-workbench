import { useState } from 'react';
import type { DetailJobItem } from './JobDetailPane';
import { CompanyBadge } from './ScoreRing';

type KanbanStatus = 'new' | 'shortlisted' | 'applied' | 'ignored';

const COLUMNS: { key: KanbanStatus; label: string; tone: string }[] = [
  { key: 'new', label: '待看', tone: 'info' },
  { key: 'shortlisted', label: '有意向', tone: 'ok' },
  { key: 'applied', label: '已投递', tone: 'ok' },
  { key: 'ignored', label: '已忽略', tone: 'muted' },
];

export function JobKanbanBoard({
  jobs,
  activeStatusFilter,
  onShowAllStatuses,
  onSelectJob,
  onMoveStatus,
  onEnqueue,
}: {
  jobs: DetailJobItem[];
  activeStatusFilter: string;
  onShowAllStatuses: () => void;
  onSelectJob: (job: DetailJobItem) => void;
  onMoveStatus: (job: DetailJobItem, nextStatus: KanbanStatus) => void;
  onEnqueue: (job: DetailJobItem) => void;
}) {
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<KanbanStatus | null>(null);

  const grouped: Record<KanbanStatus, DetailJobItem[]> = {
    new: [],
    shortlisted: [],
    applied: [],
    ignored: [],
  };
  for (const job of jobs) {
    if (job.blocked) continue;
    const key = (['new', 'shortlisted', 'applied', 'ignored'].includes(job.status) ? job.status : 'new') as KanbanStatus;
    grouped[key].push(job);
  }

  function findJobByKey(key: string) {
    return jobs.find(j => `${j.platform}:${j.jobId}` === key) || null;
  }

  return (
    <div className="jobs-kanban-wrap" aria-label="岗位流程看板">
      {activeStatusFilter !== 'all' && (
        <div className="jobs-kanban-tip">
          <span>当前仅筛选了单一状态，部分列可能为空。</span>
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={onShowAllStatuses}>
            切到全部状态看完整看板
          </button>
        </div>
      )}

      <div className="jobs-kanban-grid">
        {COLUMNS.map(col => {
          const items = grouped[col.key];
          return (
            <section
              key={col.key}
              aria-label={`看板列-${col.label}`}
              className={`jobs-kanban-col ${overCol === col.key ? 'is-drop-target' : ''}`}
              onDragOver={e => {
                e.preventDefault();
                if (overCol !== col.key) setOverCol(col.key);
              }}
              onDragLeave={() => {
                if (overCol === col.key) setOverCol(null);
              }}
              onDrop={e => {
                e.preventDefault();
                const droppedKey = e.dataTransfer.getData('text/plain') || dragKey;
                setOverCol(null);
                setDragKey(null);
                if (!droppedKey) return;
                const job = findJobByKey(droppedKey);
                if (job && job.status !== col.key) onMoveStatus(job, col.key);
              }}
            >
              <header className="jobs-kanban-col__head">
                <span className="jobs-kanban-col__title-wrap">
                  <span className={`jobs-dot ${col.tone === 'ok' ? '' : col.tone === 'info' ? 'jobs-dot--info' : 'jobs-dot--muted'}`} />
                  <span className="jobs-kanban-col__title">{col.label}</span>
                </span>
                <span className={`jobs-chip ${col.tone === 'ok' ? 'jobs-chip--ok' : col.tone === 'info' ? 'jobs-chip--info' : ''}`}>
                  {items.length}
                </span>
              </header>

              <div className="jobs-kanban-col__body">
                {items.length === 0 ? (
                  <div className="jobs-kanban-empty">拖入此处或点击卡片流转</div>
                ) : items.slice(0, 40).map(job => {
                  const key = `${job.platform}:${job.jobId}`;
                  return (
                    <article
                      key={key}
                      draggable
                      className={`jobs-kanban-card ${dragKey === key ? 'is-dragging' : ''}`}
                      onDragStart={e => {
                        setDragKey(key);
                        e.dataTransfer.setData('text/plain', key);
                      }}
                      onDragEnd={() => {
                        setDragKey(null);
                        setOverCol(null);
                      }}
                    >
                      <button
                        type="button"
                        className="jobs-kanban-card__main"
                        onClick={() => onSelectJob(job)}
                      >
                        <div className="jobs-kanban-card__head">
                          <CompanyBadge company={job.company} size={26} />
                          <div className="jobs-kanban-card__title">{job.title}</div>
                        </div>
                        <div className="jobs-kanban-card__meta">
                          <span>{job.company || '(未公开)'}</span>
                          <span className="jobs-kanban-card__salary">{job.salary || '面议'}</span>
                        </div>
                        <div className="jobs-card__chips">
                          {typeof job.matchScore === 'number' && job.matchScore >= 0 && (
                            <span className={`jobs-chip ${job.matchScore >= 80 ? 'jobs-chip--ok' : 'jobs-chip--info'}`}>
                              {job.matchScore}分
                            </span>
                          )}
                          <span className="jobs-chip">{job.platform === 'boss' ? 'BOSS' : '猎聘'}</span>
                          {job.city && <span className="jobs-chip">{job.city}</span>}
                        </div>
                      </button>

                      <div className="jobs-kanban-card__foot">
                        {col.key === 'new' && (
                          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onMoveStatus(job, 'shortlisted')}>
                            移至有意向
                          </button>
                        )}
                        {col.key === 'shortlisted' && (
                          <button type="button" className="jobs-btn jobs-btn--sm jobs-btn--primary" onClick={() => onEnqueue(job)}>
                            入队打招呼
                          </button>
                        )}
                        {col.key !== 'ignored' && col.key !== 'applied' && (
                          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onMoveStatus(job, 'ignored')}>
                            忽略
                          </button>
                        )}
                        {col.key === 'ignored' && (
                          <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => onMoveStatus(job, 'new')}>
                            恢复待看
                          </button>
                        )}
                      </div>
                    </article>
                  );
                })}
                {items.length > 40 && (
                  <div className="jobs-kanban-empty">仅显示前 40 条，可用上方筛选缩小范围</div>
                )}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
