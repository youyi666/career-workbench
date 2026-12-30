import { useEffect, useState } from 'react';
import { InterviewPrepModal } from './InterviewPrepModal';

export type InterviewItem = {
  id: number;
  conversationId: number | null;
  platform: string;
  jobId: string;
  company: string;
  jobTitle: string;
  format: 'online' | 'onsite';
  round?: string;
  interviewer?: string;
  meetingPlatform?: string;
  proposedTimes: string[];
  confirmedTime: string;
  scheduledStartAt?: string;
  durationMin?: number;
  locationOrLink: string;
  status: 'pending_confirm' | 'confirmed' | 'completed' | 'cancelled';
  notes: string;
  conflictIds?: number[];
  createdAt: string;
};

export type InterviewStats = {
  total: number;
  pendingConfirm: number;
  confirmed: number;
  completed: number;
  conflictCount?: number;
};

export type InterviewPrefill = {
  conversationId?: number | null;
  platform?: 'boss' | 'liepin';
  jobId?: string;
  company?: string;
  jobTitle?: string;
};

const STATUS_LABELS: Record<string, string> = {
  pending_confirm: '待我确认',
  confirmed: '已确认',
  completed: '已完成',
  cancelled: '已取消',
};

const ROUND_OPTIONS = ['HR沟通', '一面在线初聊', '二面业务深聊', '终面/面聊', '复试加面'];
const ONLINE_PLATFORMS = ['腾讯会议', '飞书会议', '钉钉会议', '电话沟通', 'BOSS视频'];

type InterviewDraft = {
  format: 'online' | 'onsite';
  round: string;
  interviewer: string;
  meetingPlatform: string;
  confirmedTime: string;
  scheduledStartAt: string;
  durationMin: number;
  locationOrLink: string;
  notes: string;
};

function formatDisplayTime(iv: InterviewDraft | InterviewItem): string {
  if (iv.scheduledStartAt) return iv.scheduledStartAt.replace('T', ' ');
  return iv.confirmedTime || '待确认时间';
}

function buildConfirmReply(company: string, jobTitle: string, draft: InterviewDraft): string {
  const modeLabel = draft.format === 'onsite' ? '线下面聊' : `线上沟通（${draft.meetingPlatform || '视频会议'}）`;
  const where = draft.locationOrLink ? `，${draft.format === 'onsite' ? '地点' : '会议信息'}：${draft.locationOrLink}` : '';
  return `您好，关于「${company} · ${jobTitle}」的${draft.round || '面试'}安排，我确认可以参加：时间 ${formatDisplayTime(draft)}（预计 ${draft.durationMin || 45} 分钟），形式为${modeLabel}${where}。届时准时上线/到场，谢谢！`;
}

function buildRescheduleReply(company: string, jobTitle: string, draft: InterviewDraft): string {
  return `您好，非常期待与「${company}」进一步沟通「${jobTitle}」岗位。由于原定时间（${formatDisplayTime(draft)}）略有冲突，方便改到工作日晚上 19:00-21:00 或本周末上午/下午吗？如您有其他方便时段也可以发我，我优先配合，感谢协调！`;
}

export function InterviewSchedulerTab({
  interviews,
  stats,
  prefill,
  onClearPrefill,
  onRefresh,
  onCopyText,
  onToast,
}: {
  interviews: InterviewItem[];
  stats: InterviewStats;
  prefill: InterviewPrefill | null;
  onClearPrefill: () => void;
  onRefresh: () => void;
  onCopyText: (text: string, message?: string) => void;
  onToast: (message: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'pending_confirm' | 'confirmed' | 'completed'>('all');
  const [showCreate, setShowCreate] = useState(Boolean(prefill));
  const [creating, setCreating] = useState(false);
  const [newForm, setNewForm] = useState({
    conversationId: null as number | null,
    platform: 'boss' as 'boss' | 'liepin',
    jobId: '',
    company: '',
    jobTitle: '',
    format: 'online' as 'online' | 'onsite',
    round: '一面在线初聊',
    interviewer: '',
    meetingPlatform: '腾讯会议',
    scheduledStartAt: '',
    durationMin: 45,
    locationOrLink: '',
    notes: '',
  });
  const [drafts, setDrafts] = useState<Record<number, InterviewDraft>>({});
  const [prepInterviewId, setPrepInterviewId] = useState<number | null>(null);

  useEffect(() => {
    if (!prefill) return;
    setNewForm(prev => ({
      ...prev,
      conversationId: prefill.conversationId ?? null,
      platform: prefill.platform === 'liepin' ? 'liepin' : 'boss',
      jobId: prefill.jobId || '',
      company: prefill.company || '',
      jobTitle: prefill.jobTitle || '',
    }));
    setShowCreate(true);
    onClearPrefill();
  }, [prefill, onClearPrefill]);

  useEffect(() => {
    setDrafts(prev => {
      const next = { ...prev };
      for (const iv of interviews) {
        if (!next[iv.id]) {
          next[iv.id] = {
            format: iv.format === 'onsite' ? 'onsite' : 'online',
            round: iv.round || '一面在线初聊',
            interviewer: iv.interviewer || '',
            meetingPlatform: iv.meetingPlatform || (iv.format === 'onsite' ? '线下面聊' : '腾讯会议'),
            confirmedTime: iv.confirmedTime || iv.proposedTimes[0] || '',
            scheduledStartAt: iv.scheduledStartAt || '',
            durationMin: Number(iv.durationMin || 45),
            locationOrLink: iv.locationOrLink || '',
            notes: iv.notes || '',
          };
        }
      }
      return next;
    });
  }, [interviews]);

  async function handleCreate() {
    if (!newForm.company.trim() && !newForm.jobTitle.trim()) {
      onToast('请至少填写公司名称或岗位名称');
      return;
    }
    setCreating(true);
    try {
      const res = await fetch('/api/jobs/interviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...newForm,
          company: newForm.company.trim(),
          jobTitle: newForm.jobTitle.trim(),
          interviewer: newForm.interviewer.trim(),
          locationOrLink: newForm.locationOrLink.trim(),
          notes: newForm.notes.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || '创建失败');
      onToast('已新建面试日程');
      setShowCreate(false);
      setNewForm({
        conversationId: null,
        platform: 'boss',
        jobId: '',
        company: '',
        jobTitle: '',
        format: 'online',
        round: '一面在线初聊',
        interviewer: '',
        meetingPlatform: '腾讯会议',
        scheduledStartAt: '',
        durationMin: 45,
        locationOrLink: '',
        notes: '',
      });
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : '创建面试日程失败');
    } finally {
      setCreating(false);
    }
  }

  async function handlePatch(id: number, patch: Partial<InterviewDraft> & { status?: string }) {
    try {
      const res = await fetch(`/api/jobs/interviews/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || '更新失败');
      onToast('面试日程已更新');
      onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : '更新面试日程失败');
    }
  }

  const visibleItems = interviews.filter(iv => filter === 'all' || iv.status === filter);
  const conflictCount = stats.conflictCount ?? 0;

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
      <div className="jobs-box">
        <div className="jobs-iv-head">
          <div>
            <h2>面试日程中心（在线沟通 / 线下面聊）</h2>
            <p>
              待我确认 {stats.pendingConfirm} 场 · 已确认 {stats.confirmed} 场 · 已完成 {stats.completed} 场
              {conflictCount > 0 ? ` · 时间冲突 ${conflictCount} 场` : ''}
            </p>
          </div>
          <div className="jobs-form-row">
            <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" onClick={() => setShowCreate(v => !v)}>
              {showCreate ? '收起新建表单' : '新建约面 / 面聊'}
            </button>
            <button type="button" className="jobs-btn jobs-btn--sm" onClick={onRefresh}>刷新日程</button>
          </div>
        </div>

        <div className="jobs-preset-bar__chips">
          {([
            { key: 'all', label: `全部 (${stats.total})` },
            { key: 'pending_confirm', label: `待我确认 (${stats.pendingConfirm})` },
            { key: 'confirmed', label: `已确认 (${stats.confirmed})` },
            { key: 'completed', label: `已完成 (${stats.completed})` },
          ] as const).map(item => (
            <button
              key={item.key}
              type="button"
              className={`jobs-preset-chip ${filter === item.key ? 'is-active' : ''}`}
              aria-pressed={filter === item.key}
              onClick={() => setFilter(item.key)}
            >
              {item.label}
            </button>
          ))}
        </div>

        {conflictCount > 0 && (
          <div className="jobs-iv-conflict-banner" role="alert">
            检测到 {conflictCount} 场面试存在时间重叠或间隔不足 30 分钟，建议错峰改期并点击「复制改期话术」沟通 HR。
          </div>
        )}

        {showCreate && (
          <div className="jobs-iv-create">
            <div className="jobs-form-row">
              <select
                className="jobs-select"
                aria-label="面试平台"
                value={newForm.platform}
                onChange={e => setNewForm(f => ({ ...f, platform: e.target.value as 'boss' | 'liepin' }))}
              >
                <option value="boss">BOSS直聘</option>
                <option value="liepin">猎聘</option>
              </select>
              <input
                className="jobs-input"
                aria-label="面试公司"
                value={newForm.company}
                onChange={e => setNewForm(f => ({ ...f, company: e.target.value }))}
                placeholder="公司名称"
              />
              <input
                className="jobs-input"
                aria-label="面试岗位"
                value={newForm.jobTitle}
                onChange={e => setNewForm(f => ({ ...f, jobTitle: e.target.value }))}
                placeholder="岗位名称"
              />
            </div>
            <div className="jobs-form-row">
              <select
                className="jobs-select"
                aria-label="面试形式"
                value={newForm.format}
                onChange={e => {
                  const fmt = e.target.value as 'online' | 'onsite';
                  setNewForm(f => ({ ...f, format: fmt, meetingPlatform: fmt === 'onsite' ? '线下面聊' : '腾讯会议' }));
                }}
              >
                <option value="online">线上视频/电话沟通</option>
                <option value="onsite">线下面聊</option>
              </select>
              <select
                className="jobs-select"
                aria-label="面试轮次"
                value={newForm.round}
                onChange={e => setNewForm(f => ({ ...f, round: e.target.value }))}
              >
                {ROUND_OPTIONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <input
                className="jobs-input"
                value={newForm.interviewer}
                onChange={e => setNewForm(f => ({ ...f, interviewer: e.target.value }))}
                placeholder="面试官（如 业务VP / HRD）"
              />
              {newForm.format === 'online' && (
                <select
                  className="jobs-select"
                  aria-label="会议平台"
                  value={newForm.meetingPlatform}
                  onChange={e => setNewForm(f => ({ ...f, meetingPlatform: e.target.value }))}
                >
                  {ONLINE_PLATFORMS.map(p => <option key={p} value={p}>{p}</option>)}
                </select>
              )}
            </div>
            <div className="jobs-form-row">
              <input
                type="datetime-local"
                className="jobs-input"
                aria-label="开始时间"
                value={newForm.scheduledStartAt}
                onChange={e => setNewForm(f => ({ ...f, scheduledStartAt: e.target.value }))}
              />
              <select
                className="jobs-select"
                aria-label="预计时长"
                value={String(newForm.durationMin)}
                onChange={e => setNewForm(f => ({ ...f, durationMin: Number(e.target.value) || 45 }))}
              >
                <option value="30">30 分钟</option>
                <option value="45">45 分钟</option>
                <option value="60">60 分钟</option>
                <option value="90">90 分钟</option>
              </select>
              <input
                className="jobs-input"
                value={newForm.locationOrLink}
                onChange={e => setNewForm(f => ({ ...f, locationOrLink: e.target.value }))}
                placeholder={newForm.format === 'onsite' ? '线下面聊地址与联系人' : '腾讯会议/飞书会议链接或会议号'}
              />
            </div>
            <textarea
              className="jobs-queue-textarea"
              rows={2}
              value={newForm.notes}
              onChange={e => setNewForm(f => ({ ...f, notes: e.target.value }))}
              placeholder="准备要点或备注..."
            />
            <div className="jobs-form-row">
              <button type="button" className="jobs-btn jobs-btn--primary jobs-btn--sm" disabled={creating} onClick={() => void handleCreate()}>
                {creating ? '创建中...' : '创建面试日程'}
              </button>
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => setShowCreate(false)}>取消</button>
            </div>
          </div>
        )}
      </div>

      {visibleItems.length === 0 ? (
        <div className="jobs-empty">
          <div className="jobs-empty__title">{interviews.length === 0 ? '暂无面试安排' : '当前状态暂无面试记录'}</div>
          <div>点击上方「新建约面 / 面聊」，或从「AI 沟通与二筛」完成五维二筛后自动生成待确认日程。</div>
        </div>
      ) : (
        <div className="jobs-two-col">
          {visibleItems.map(iv => {
            const draft = drafts[iv.id] || {
              format: iv.format === 'onsite' ? 'onsite' : 'online',
              round: iv.round || '一面在线初聊',
              interviewer: iv.interviewer || '',
              meetingPlatform: iv.meetingPlatform || (iv.format === 'onsite' ? '线下面聊' : '腾讯会议'),
              confirmedTime: iv.confirmedTime || '',
              scheduledStartAt: iv.scheduledStartAt || '',
              durationMin: Number(iv.durationMin || 45),
              locationOrLink: iv.locationOrLink || '',
              notes: iv.notes || '',
            };
            const hasConflict = Boolean(iv.conflictIds && iv.conflictIds.length > 0);
            const setField = <K extends keyof InterviewDraft>(key: K, val: InterviewDraft[K]) => {
              setDrafts(prev => ({ ...prev, [iv.id]: { ...draft, [key]: val } }));
            };

            const roundOptions = ROUND_OPTIONS.includes(draft.round) ? ROUND_OPTIONS : [draft.round, ...ROUND_OPTIONS];
            return (
              <article key={iv.id} className={`jobs-card ${iv.status === 'pending_confirm' ? 'jobs-interview-card--pending' : ''} ${hasConflict ? 'jobs-interview-card--conflict' : ''}`}>
                <div className="jobs-card__top">
                  <h3 className="jobs-card__title">{iv.company} · {iv.jobTitle}</h3>
                  <div className="jobs-card__chips">
                    {hasConflict && <span className="jobs-chip jobs-chip--danger">时间冲突</span>}
                    <span className={`jobs-chip ${iv.status === 'pending_confirm' ? 'jobs-chip--warn' : iv.status === 'confirmed' ? 'jobs-chip--ok' : ''}`}>
                      {STATUS_LABELS[iv.status] || iv.status}
                    </span>
                  </div>
                </div>
                <div className="jobs-card__meta">
                  {iv.platform === 'boss' ? 'BOSS直聘' : '猎聘'} ｜ {draft.round} ｜ {draft.format === 'onsite' ? '线下面聊' : `线上沟通${draft.meetingPlatform ? `（${draft.meetingPlatform}）` : ''}`}
                  {draft.interviewer ? ` ｜ 面试官：${draft.interviewer}` : ''}
                </div>

                {iv.proposedTimes.length > 0 && (
                  <div className="jobs-card__chips">
                    {iv.proposedTimes.map(slot => (
                      <button
                        key={slot}
                        type="button"
                        className="jobs-btn jobs-btn--sm"
                        onClick={() => setField('confirmedTime', slot)}
                      >
                        选：{slot}
                      </button>
                    ))}
                  </div>
                )}

                <div className="jobs-iv-grid-3">
                  <select
                    className="jobs-select"
                    aria-label="切换面试形式"
                    value={draft.format}
                    onChange={e => setField('format', e.target.value as 'online' | 'onsite')}
                  >
                    <option value="online">线上沟通</option>
                    <option value="onsite">线下面聊</option>
                  </select>
                  <select
                    className="jobs-select"
                    aria-label="切换面试轮次"
                    value={draft.round}
                    onChange={e => setField('round', e.target.value)}
                  >
                    {roundOptions.map(r => <option key={r} value={r}>{r}</option>)}
                  </select>
                  <input
                    className="jobs-input"
                    value={draft.interviewer}
                    onChange={e => setField('interviewer', e.target.value)}
                    placeholder="面试官"
                  />
                </div>

                <div className="jobs-iv-grid-2">
                  <input
                    type="datetime-local"
                    className="jobs-input"
                    aria-label="标准面试开始时间"
                    value={draft.scheduledStartAt}
                    onChange={e => setField('scheduledStartAt', e.target.value)}
                  />
                  <select
                    className="jobs-select"
                    aria-label="面试时长"
                    value={String(draft.durationMin)}
                    onChange={e => setField('durationMin', Number(e.target.value) || 45)}
                  >
                    <option value="30">30 分钟</option>
                    <option value="45">45 分钟</option>
                    <option value="60">60 分钟</option>
                    <option value="90">90 分钟</option>
                  </select>
                </div>

                <div className="jobs-iv-grid-2">
                  <input
                    className="jobs-input"
                    value={draft.confirmedTime}
                    onChange={e => setField('confirmedTime', e.target.value)}
                    placeholder="口头约定时间（如 周三 15:00）"
                  />
                  <input
                    className="jobs-input"
                    value={draft.locationOrLink}
                    onChange={e => setField('locationOrLink', e.target.value)}
                    placeholder={draft.format === 'onsite' ? '线下面聊地址' : '腾讯会议/飞书会议链接'}
                  />
                </div>

                <textarea
                  className="jobs-queue-textarea"
                  rows={2}
                  value={draft.notes}
                  onChange={e => setField('notes', e.target.value)}
                  placeholder="面试备注 / 准备要点..."
                />

                <div className="jobs-card__foot">
                  <div className="jobs-card__actions">
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm jobs-btn--primary"
                      onClick={() => setPrepInterviewId(iv.id)}
                    >
                      作战简报
                    </button>
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm"
                      onClick={() => onCopyText(buildConfirmReply(iv.company, iv.jobTitle, draft), '已复制约面确认话术（未自动发给 HR）')}
                    >
                      复制确认话术
                    </button>
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--sm"
                      onClick={() => onCopyText(buildRescheduleReply(iv.company, iv.jobTitle, draft), '已复制改期沟通话术（未自动发给 HR）')}
                    >
                      复制改期话术
                    </button>
                    {iv.scheduledStartAt && (
                      <a className="jobs-btn jobs-btn--sm" href={`/api/jobs/interviews/${iv.id}/ics`} download={`interview-${iv.id}.ics`}>
                        导出 .ics 日历
                      </a>
                    )}
                  </div>
                  <div className="jobs-card__actions">
                    <button
                      type="button"
                      className="jobs-btn jobs-btn--primary jobs-btn--sm"
                      onClick={() => void handlePatch(iv.id, { ...draft, status: 'confirmed' })}
                    >
                      确认面试时间
                    </button>
                    {iv.status !== 'completed' && (
                      <button
                        type="button"
                        className="jobs-btn jobs-btn--sm"
                        onClick={() => void handlePatch(iv.id, { ...draft, status: 'completed' })}
                      >
                        标已完成
                      </button>
                    )}
                    {iv.status !== 'cancelled' && (
                      <button
                        type="button"
                        className="jobs-btn jobs-btn--sm jobs-btn--danger"
                        onClick={() => void handlePatch(iv.id, { status: 'cancelled' })}
                      >
                        取消
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {prepInterviewId !== null && (
        <InterviewPrepModal
          interviewId={prepInterviewId}
          onClose={() => setPrepInterviewId(null)}
          onCopyText={onCopyText}
        />
      )}
    </section>
  );
}
