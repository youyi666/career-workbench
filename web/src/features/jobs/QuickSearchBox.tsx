import { useEffect, useRef, useState } from 'react';

type QuickSearchResult = {
  query: string;
  jobs: { platform: string; jobId: string; title: string; company: string; city: string; salary: string; matchScore: number; status: string }[];
  conversations: { id: number; platform: string; company: string; jobTitle: string; hrName: string; status: string }[];
  interviews: { id: number; platform: string; company: string; jobTitle: string; round: string; format: string; scheduledStartAt: string; status: string }[];
};

export function QuickSearchBox({
  onSelectJob,
  onSelectConversation,
  onSelectInterview,
}: {
  onSelectJob: (query: string) => void;
  onSelectConversation: (id: number) => void;
  onSelectInterview: () => void;
}) {
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<QuickSearchResult | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  useEffect(() => {
    const q = text.trim();
    if (!q) {
      setData(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`/api/jobs/quick-search?q=${encodeURIComponent(q)}`);
        if (!res.ok) return;
        const json = (await res.json()) as QuickSearchResult;
        if (!cancelled) {
          setData(json);
          setOpen(true);
        }
      } catch {
        // 忽略单次快速检索异常
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [text]);

  const totalHits = (data?.jobs.length || 0) + (data?.conversations.length || 0) + (data?.interviews.length || 0);

  return (
    <div ref={wrapRef} className="jobs-qsearch">
      <input
        type="search"
        className="jobs-input jobs-qsearch__input"
        aria-label="跨模块快速定位"
        value={text}
        onFocus={() => { if (text.trim() && data) setOpen(true); }}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
        onChange={e => setText(e.target.value)}
        placeholder="跨模块速搜：公司 / 岗位 / HR"
      />
      {open && text.trim() && (
        <div className="jobs-qsearch__panel" role="listbox" aria-label="跨模块搜索结果">
          {loading ? (
            <div className="jobs-qsearch__empty">检索中...</div>
          ) : totalHits === 0 ? (
            <div className="jobs-qsearch__empty">未找到匹配职位、沟通或面试</div>
          ) : (
            <>
              {data!.jobs.length > 0 && (
                <div className="jobs-qsearch__group">
                  <div className="jobs-qsearch__glabel">职位 ({data!.jobs.length})</div>
                  {data!.jobs.map(j => (
                    <button
                      key={`${j.platform}:${j.jobId}`}
                      type="button"
                      className="jobs-qsearch__item"
                      onClick={() => {
                        onSelectJob(j.company || j.title);
                        setOpen(false);
                      }}
                    >
                      <span className="jobs-qsearch__title">{j.title}</span>
                      <span className="jobs-qsearch__meta">{j.company || '(未公开)'} · {j.city || '未知'} {j.matchScore >= 0 ? `· ${j.matchScore}分` : ''}</span>
                    </button>
                  ))}
                </div>
              )}
              {data!.conversations.length > 0 && (
                <div className="jobs-qsearch__group">
                  <div className="jobs-qsearch__glabel">HR 沟通 ({data!.conversations.length})</div>
                  {data!.conversations.map(c => (
                    <button
                      key={c.id}
                      type="button"
                      className="jobs-qsearch__item"
                      onClick={() => {
                        onSelectConversation(c.id);
                        setOpen(false);
                      }}
                    >
                      <span className="jobs-qsearch__title">{c.company || c.hrName} · {c.jobTitle}</span>
                      <span className="jobs-qsearch__meta">{c.hrName || 'HR'} · {c.platform === 'boss' ? 'BOSS' : '猎聘'}</span>
                    </button>
                  ))}
                </div>
              )}
              {data!.interviews.length > 0 && (
                <div className="jobs-qsearch__group">
                  <div className="jobs-qsearch__glabel">面试日程 ({data!.interviews.length})</div>
                  {data!.interviews.map(iv => (
                    <button
                      key={iv.id}
                      type="button"
                      className="jobs-qsearch__item"
                      onClick={() => {
                        onSelectInterview();
                        setOpen(false);
                      }}
                    >
                      <span className="jobs-qsearch__title">{iv.company} · {iv.jobTitle}</span>
                      <span className="jobs-qsearch__meta">{iv.round || '面试'} · {iv.scheduledStartAt ? iv.scheduledStartAt.replace('T', ' ') : '待排期'}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
