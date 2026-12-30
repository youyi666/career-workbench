import { useCallback, useEffect, useState } from 'react';

type DossierData = {
  resumeSummary: {
    headline: string;
    highlights: string[];
    positioning: string;
    education: string[];
    experiences: { company: string; title: string; period: string }[];
    recentAchievements: { date: string; title: string }[];
    currentEmployers: string[];
    blockedCompaniesCount: number;
    syncedAt?: string;
  };
  preferences: {
    targetCities: string[];
    acceptRelocation: boolean | null;
    acceptBusinessTravel: boolean | null;
    currentStatus: string;
    noticePeriod: string;
    salaryExpectation: { minK: number; idealK: number; note: string };
    workScheduleRule: string;
    preferredRoles: string[];
  };
  communicationPolicy: {
    refuseWechat: boolean;
    wechatRefusalTemplate: string;
    resumeRevisionPolicy: 'evaluate' | 'refuse_all';
    greetingAskBasics: boolean;
    maxAutoFollowupRounds: number;
    autoSendResumeOnAsk: boolean;
  };
  missingFields: { key: string; label: string; question: string }[];
  customNotes: string;
};

function splitList(text: string) {
  return Array.from(new Set(text.split(/[,，、;；\n]+/).map(s => s.trim()).filter(Boolean)));
}

export function PersonalDossierModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState('');
  const [data, setData] = useState<DossierData | null>(null);

  const [citiesText, setCitiesText] = useState('');
  const [rolesText, setRolesText] = useState('');
  const [currentStatus, setCurrentStatus] = useState('在职看机会');
  const [noticePeriod, setNoticePeriod] = useState('');
  const [acceptRelocation, setAcceptRelocation] = useState<'unknown' | 'yes' | 'no'>('unknown');
  const [acceptTravel, setAcceptTravel] = useState<'unknown' | 'yes' | 'no'>('unknown');
  const [minK, setMinK] = useState(25);
  const [idealK, setIdealK] = useState(40);
  const [salaryNote, setSalaryNote] = useState('');
  const [scheduleRule, setScheduleRule] = useState('');
  const [refuseWechat, setRefuseWechat] = useState(true);
  const [wechatTpl, setWechatTpl] = useState('');
  const [revisionPolicy, setRevisionPolicy] = useState<'evaluate' | 'refuse_all'>('evaluate');
  const [greetingAskBasics, setGreetingAskBasics] = useState(true);
  const [maxRounds, setMaxRounds] = useState(4);
  const [customNotes, setCustomNotes] = useState('');

  const applyDossier = useCallback((d: DossierData) => {
    setData(d);
    setCitiesText((d.preferences.targetCities || []).join(', '));
    setRolesText((d.preferences.preferredRoles || []).join(', '));
    setCurrentStatus(d.preferences.currentStatus || '在职看机会');
    setNoticePeriod(d.preferences.noticePeriod || '');
    setAcceptRelocation(d.preferences.acceptRelocation === true ? 'yes' : d.preferences.acceptRelocation === false ? 'no' : 'unknown');
    setAcceptTravel(d.preferences.acceptBusinessTravel === true ? 'yes' : d.preferences.acceptBusinessTravel === false ? 'no' : 'unknown');
    setMinK(Number(d.preferences.salaryExpectation?.minK ?? 25));
    setIdealK(Number(d.preferences.salaryExpectation?.idealK ?? 40));
    setSalaryNote(d.preferences.salaryExpectation?.note || '');
    setScheduleRule(d.preferences.workScheduleRule || '');
    setRefuseWechat(d.communicationPolicy.refuseWechat !== false);
    setWechatTpl(d.communicationPolicy.wechatRefusalTemplate || '');
    setRevisionPolicy(d.communicationPolicy.resumeRevisionPolicy === 'refuse_all' ? 'refuse_all' : 'evaluate');
    setGreetingAskBasics(d.communicationPolicy.greetingAskBasics !== false);
    setMaxRounds(Number(d.communicationPolicy.maxAutoFollowupRounds || 4));
    setCustomNotes(d.customNotes || '');
  }, []);

  const load = useCallback(async (sync = false) => {
    if (sync) setSyncing(true);
    else setLoading(true);
    setError('');
    try {
      const res = await fetch(`/api/jobs/dossier${sync ? '?sync=1' : ''}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((json as { error?: string }).error || `读取失败（${res.status}）`);
      applyDossier(json as DossierData);
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取个人档案失败');
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }, [applyDossier]);

  useEffect(() => {
    void load(false);
  }, [load]);

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/jobs/dossier', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferences: {
            targetCities: splitList(citiesText),
            preferredRoles: splitList(rolesText),
            currentStatus: currentStatus.trim(),
            noticePeriod: noticePeriod.trim(),
            acceptRelocation: acceptRelocation === 'yes' ? true : acceptRelocation === 'no' ? false : null,
            acceptBusinessTravel: acceptTravel === 'yes' ? true : acceptTravel === 'no' ? false : null,
            salaryExpectation: { minK, idealK: Math.max(minK, idealK), note: salaryNote.trim() },
            workScheduleRule: scheduleRule.trim(),
          },
          communicationPolicy: {
            refuseWechat,
            wechatRefusalTemplate: wechatTpl.trim(),
            resumeRevisionPolicy: revisionPolicy,
            greetingAskBasics,
            maxAutoFollowupRounds: maxRounds,
          },
          customNotes: customNotes.trim(),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((json as { error?: string }).error || `保存失败（${res.status}）`);
      onSaved('个人求职档案与沟通铁律已保存（已同步至二筛规则）');
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存个人档案失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="jobs-modal-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="jobs-modal jobs-prep-modal" role="dialog" aria-modal="true" aria-label="我的个人求职档案">
        <div className="jobs-modal__head">
          <div>
            <h2>我的个人求职档案</h2>
            <p className="jobs-head__sub" style={{ marginTop: '2px' }}>自动同步本地简历与成就日志（不读取联系方式），指导打招呼与多轮二筛。</p>
          </div>
          <div className="jobs-form-row">
            <button type="button" className="jobs-btn jobs-btn--sm" disabled={syncing} onClick={() => void load(true)}>
              {syncing ? '同步中...' : '从简历重新同步'}
            </button>
            <button type="button" className="jobs-btn jobs-btn--sm" onClick={onClose}>关闭</button>
          </div>
        </div>

        <div className="jobs-modal__body">
          {loading ? (
            <div className="jobs-empty"><div className="jobs-empty__title">正在加载个人档案...</div></div>
          ) : error ? (
            <div className="jobs-empty jobs-empty--error">
              <div className="jobs-empty__title">加载失败：{error}</div>
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void load(false)}>重试</button>
            </div>
          ) : data ? (
            <>
              {data.missingFields.length > 0 && (
                <div className="jobs-iv-conflict-banner">
                  尚有 {data.missingFields.length} 项偏好待你补充确认：{data.missingFields.map(f => f.label).join('、')}。补全后打招呼与二筛判断更贴合本人真实情况。
                </div>
              )}

              <div className="jobs-eval-card">
                <h3>简历自动提取摘要</h3>
                <div className="jobs-card__meta" style={{ marginBottom: 'var(--space-2)' }}>{data.resumeSummary.headline}</div>
                <div className="jobs-card__chips" style={{ marginBottom: 'var(--space-2)' }}>
                  <span className="jobs-chip jobs-chip--info">已屏蔽公司 {data.resumeSummary.blockedCompaniesCount} 家</span>
                  {data.resumeSummary.currentEmployers.length > 0 && (
                    <span className="jobs-chip jobs-chip--danger">现雇主屏蔽：{data.resumeSummary.currentEmployers.join(' / ')}</span>
                  )}
                </div>
                <div className="jobs-dossier-highlights">
                  {data.resumeSummary.highlights.map((h, i) => <div key={i}>· {h}</div>)}
                </div>
              </div>

              <div className="jobs-eval-card">
                <h3>求职偏好（本地私有保存，不入 Git）</h3>
                <div className="jobs-profile-grid">
                  <label className="jobs-profile-field">
                    <span>目标城市（逗号分隔）</span>
                    <input className="jobs-input" aria-label="档案目标城市" value={citiesText} onChange={e => setCitiesText(e.target.value)} />
                  </label>
                  <label className="jobs-profile-field">
                    <span>当前求职状态</span>
                    <input className="jobs-input" value={currentStatus} onChange={e => setCurrentStatus(e.target.value)} placeholder="在职看机会 / 已离职" />
                  </label>
                  <label className="jobs-profile-field">
                    <span>最快到岗时间</span>
                    <input className="jobs-input" aria-label="最快到岗时间" value={noticePeriod} onChange={e => setNoticePeriod(e.target.value)} placeholder="如：一个月内 / 两周内" />
                  </label>
                  <label className="jobs-profile-field">
                    <span>接受异地/搬迁</span>
                    <select className="jobs-select" aria-label="接受异地" value={acceptRelocation} onChange={e => setAcceptRelocation(e.target.value as 'unknown' | 'yes' | 'no')}>
                      <option value="unknown">待确认</option>
                      <option value="no">不接受（仅限目标城市圈）</option>
                      <option value="yes">可接受</option>
                    </select>
                  </label>
                  <label className="jobs-profile-field">
                    <span>接受出差频率</span>
                    <select className="jobs-select" aria-label="接受出差" value={acceptTravel} onChange={e => setAcceptTravel(e.target.value as 'unknown' | 'yes' | 'no')}>
                      <option value="unknown">待确认</option>
                      <option value="yes">可接受正常出差</option>
                      <option value="no">不接受高频出差</option>
                    </select>
                  </label>
                  <label className="jobs-profile-field">
                    <span>期望月薪底线 / 理想值 (K)</span>
                    <div className="jobs-form-row">
                      <input type="number" className="jobs-input" value={minK} onChange={e => setMinK(Number(e.target.value) || 0)} />
                      <input type="number" className="jobs-input" value={idealK} onChange={e => setIdealK(Number(e.target.value) || 0)} />
                    </div>
                  </label>
                </div>
                <div className="jobs-profile-fields-col" style={{ marginTop: 'var(--space-2)' }}>
                  <label className="jobs-profile-field">
                    <span>目标岗位（逗号分隔）</span>
                    <input className="jobs-input" value={rolesText} onChange={e => setRolesText(e.target.value)} />
                  </label>
                  <label className="jobs-profile-field">
                    <span>薪资结构说明（如底薪+绩效/年终）</span>
                    <input className="jobs-input" value={salaryNote} onChange={e => setSalaryNote(e.target.value)} placeholder="如：期望税前 30K×14 以上，总包 45W+" />
                  </label>
                  <label className="jobs-profile-field">
                    <span>作息与底线说明</span>
                    <input className="jobs-input" value={scheduleRule} onChange={e => setScheduleRule(e.target.value)} />
                  </label>
                </div>
              </div>

              <div className="jobs-eval-card">
                <h3>沟通铁律与自动化策略</h3>
                <div className="jobs-profile-fields-col">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: 'var(--fs-sm)', color: 'var(--ink)' }}>
                    <input type="checkbox" checked={refuseWechat} onChange={e => setRefuseWechat(e.target.checked)} />
                    对方要求加微信时一律拒绝，坚持在招聘应用内沟通
                  </label>
                  <label className="jobs-profile-field">
                    <span>拒绝加微信标准话术</span>
                    <input className="jobs-input" value={wechatTpl} onChange={e => setWechatTpl(e.target.value)} />
                  </label>
                  <div className="jobs-profile-grid">
                    <label className="jobs-profile-field">
                      <span>对方要求修改简历时的策略</span>
                      <select className="jobs-select" value={revisionPolicy} onChange={e => setRevisionPolicy(e.target.value as 'evaluate' | 'refuse_all')}>
                        <option value="evaluate">评估合理性（合理转人工审阅，无理/不实直接拒绝）</option>
                        <option value="refuse_all">一律拒绝外部改简历要求</option>
                      </select>
                    </label>
                    <label className="jobs-profile-field">
                      <span>自动多轮追问上限（轮）</span>
                      <input type="number" min={1} max={8} className="jobs-input" value={maxRounds} onChange={e => setMaxRounds(Number(e.target.value) || 4)} />
                    </label>
                  </div>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontSize: 'var(--fs-sm)', color: 'var(--ink)' }}>
                    <input type="checkbox" checked={greetingAskBasics} onChange={e => setGreetingAskBasics(e.target.checked)} />
                    打招呼时顺带礼貌询问地点 / 作息 / 薪资结构基础信息
                  </label>
                  <label className="jobs-profile-field">
                    <span>补充给助手的个人背景备注</span>
                    <textarea className="jobs-queue-textarea" rows={2} value={customNotes} onChange={e => setCustomNotes(e.target.value)} placeholder="如：不考虑纯铺货/代运营公司，更看重品牌方一号位授权..." />
                  </label>
                </div>
              </div>

              <div className="jobs-form-row" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="jobs-btn" onClick={onClose}>取消</button>
                <button type="button" className="jobs-btn jobs-btn--primary" disabled={saving} onClick={() => void handleSave()}>
                  {saving ? '保存中...' : '保存个人档案'}
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
