import { useCallback, useEffect, useState } from 'react';

type ProfileWeights = {
  functionalFit: number;
  industryFit: number;
  managementScopeFit: number;
  businessScaleFit: number;
  differentiatedEdge: number;
};

type CandidateProfilePayload = {
  source?: string;
  isCustom?: boolean;
  yearsExperience: number;
  englishLevel: 'basic' | 'working' | 'fluent';
  weights: ProfileWeights;
  targetRoles: string[];
  coreFunctions: string[];
  platforms: string[];
  primaryIndustries: string[];
  adjacentIndustries: string[];
  aiEdgeSignals: string[];
  expectedMonthlySalaryK: { min: number; ideal: number };
};

const WEIGHT_META: { key: keyof ProfileWeights; label: string }[] = [
  { key: 'functionalFit', label: '职能匹配' },
  { key: 'industryFit', label: '行业/品类' },
  { key: 'managementScopeFit', label: '管理幅度' },
  { key: 'businessScaleFit', label: '业务量级/薪酬' },
  { key: 'differentiatedEdge', label: 'AI/数智加分' },
];

function joinList(items?: string[]) {
  return Array.isArray(items) ? items.join(', ') : '';
}

function splitList(text: string) {
  return Array.from(new Set(text.split(/[,，、;；\n]+/).map(s => s.trim()).filter(Boolean)));
}

export function CandidateProfileModal({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (summary: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [isCustom, setIsCustom] = useState(false);

  const [yearsExperience, setYearsExperience] = useState(15);
  const [englishLevel, setEnglishLevel] = useState<'basic' | 'working' | 'fluent'>('basic');
  const [minSalaryK, setMinSalaryK] = useState(25);
  const [idealSalaryK, setIdealSalaryK] = useState(40);
  const [weights, setWeights] = useState<ProfileWeights>({
    functionalFit: 30,
    industryFit: 20,
    managementScopeFit: 15,
    businessScaleFit: 15,
    differentiatedEdge: 20,
  });
  const [targetRolesText, setTargetRolesText] = useState('');
  const [primaryIndustriesText, setPrimaryIndustriesText] = useState('');
  const [adjacentIndustriesText, setAdjacentIndustriesText] = useState('');
  const [aiSignalsText, setAiSignalsText] = useState('');

  const loadProfile = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/jobs/profile');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || `读取失败（${res.status}）`);
      const p = data as CandidateProfilePayload;
      setIsCustom(Boolean(p.isCustom));
      setYearsExperience(Number(p.yearsExperience ?? 15));
      setEnglishLevel(p.englishLevel || 'basic');
      setMinSalaryK(Number(p.expectedMonthlySalaryK?.min ?? 25));
      setIdealSalaryK(Number(p.expectedMonthlySalaryK?.ideal ?? 40));
      const w = p.weights || { functionalFit: 0.3, industryFit: 0.2, managementScopeFit: 0.15, businessScaleFit: 0.15, differentiatedEdge: 0.2 };
      const toPct = (v: number) => Math.round((v <= 1 ? v * 100 : v));
      setWeights({
        functionalFit: toPct(w.functionalFit),
        industryFit: toPct(w.industryFit),
        managementScopeFit: toPct(w.managementScopeFit),
        businessScaleFit: toPct(w.businessScaleFit),
        differentiatedEdge: toPct(w.differentiatedEdge),
      });
      setTargetRolesText(joinList(p.targetRoles));
      setPrimaryIndustriesText(joinList(p.primaryIndustries));
      setAdjacentIndustriesText(joinList(p.adjacentIndustries));
      setAiSignalsText(joinList(p.aiEdgeSignals));
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取匹配画像失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const weightSum = WEIGHT_META.reduce((acc, { key }) => acc + (Number(weights[key]) || 0), 0);

  async function handleSave() {
    setSaving(true);
    setError('');
    try {
      const res = await fetch('/api/jobs/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          yearsExperience,
          englishLevel,
          expectedMonthlySalaryK: { min: minSalaryK, ideal: Math.max(minSalaryK, idealSalaryK) },
          weights,
          targetRoles: splitList(targetRolesText),
          primaryIndustries: splitList(primaryIndustriesText),
          adjacentIndustries: splitList(adjacentIndustriesText),
          aiEdgeSignals: splitList(aiSignalsText),
          rescore: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error((data as { error?: string }).error || `保存失败（${res.status}）`);
      const rescore = (data as { rescore?: { total?: number; strong?: number; recommended?: number } }).rescore;
      const summary = rescore
        ? `画像已保存并重算 ${rescore.total ?? 0} 条：强烈推荐 ${rescore.strong ?? 0} 条，建议投递 ${rescore.recommended ?? 0} 条`
        : '匹配画像已保存';
      onSaved(summary);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存匹配画像失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="jobs-modal-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="jobs-modal" role="dialog" aria-modal="true" aria-label="匹配画像规则配置">
        <div className="jobs-modal__head">
          <div>
            <h2>匹配画像规则配置</h2>
            <p className="jobs-head__sub" style={{ marginTop: '2px' }}>
              {isCustom ? '当前使用本机自定义画像（candidate_profile.json）' : '当前使用默认简历模板画像，保存后将生成本机专属配置'}
            </p>
          </div>
          <button type="button" className="jobs-btn jobs-btn--sm" onClick={onClose}>关闭</button>
        </div>

        <div className="jobs-modal__body">
          {loading ? (
            <div className="jobs-empty"><div className="jobs-empty__title">正在读取当前匹配画像...</div></div>
          ) : error ? (
            <div className="jobs-empty jobs-empty--error">
              <div className="jobs-empty__title">读取失败：{error}</div>
              <button type="button" className="jobs-btn jobs-btn--sm" onClick={() => void loadProfile()}>重试</button>
            </div>
          ) : (
            <>
              <div className="jobs-eval-card">
                <h3>期望薪酬与基础门禁</h3>
                <div className="jobs-profile-grid">
                  <label className="jobs-profile-field">
                    <span>期望月薪底线 (K)</span>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      className="jobs-input"
                      aria-label="期望月薪底线"
                      value={minSalaryK}
                      onChange={e => setMinSalaryK(Number(e.target.value) || 0)}
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>理想月薪 (K)</span>
                    <input
                      type="number"
                      min={0}
                      max={500}
                      className="jobs-input"
                      aria-label="理想月薪"
                      value={idealSalaryK}
                      onChange={e => setIdealSalaryK(Number(e.target.value) || 0)}
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>工作年限</span>
                    <input
                      type="number"
                      min={0}
                      max={50}
                      className="jobs-input"
                      aria-label="工作年限"
                      value={yearsExperience}
                      onChange={e => setYearsExperience(Number(e.target.value) || 0)}
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>英语水平</span>
                    <select
                      className="jobs-select"
                      aria-label="英语水平"
                      value={englishLevel}
                      onChange={e => setEnglishLevel(e.target.value as 'basic' | 'working' | 'fluent')}
                    >
                      <option value="basic">基础阅读（预警英语口语岗）</option>
                      <option value="working">工作可用（预警流利/全英岗）</option>
                      <option value="fluent">流利（不预警英语门禁）</option>
                    </select>
                  </label>
                </div>
              </div>

              <div className="jobs-eval-card">
                <div className="jobs-focus-section-head">
                  <h3>五维打分权重（保存时自动归一化为 100%）</h3>
                  <span className="jobs-chip jobs-chip--info">合计 {weightSum}</span>
                </div>
                <div className="jobs-profile-weights">
                  {WEIGHT_META.map(({ key, label }) => {
                    const val = Number(weights[key]) || 0;
                    const pct = weightSum > 0 ? Math.round((val / weightSum) * 100) : 20;
                    return (
                      <label key={key} className="jobs-weight-row">
                        <span className="jobs-weight-row__label">{label}</span>
                        <input
                          type="range"
                          min={0}
                          max={60}
                          step={1}
                          aria-label={`${label}权重`}
                          value={val}
                          onChange={e => setWeights(prev => ({ ...prev, [key]: Number(e.target.value) }))}
                        />
                        <span className="jobs-weight-row__val">{pct}%</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="jobs-eval-card">
                <h3>关键匹配词库（逗号分隔）</h3>
                <div className="jobs-profile-fields-col">
                  <label className="jobs-profile-field">
                    <span>目标岗位</span>
                    <input
                      className="jobs-input"
                      aria-label="目标岗位关键词"
                      value={targetRolesText}
                      onChange={e => setTargetRolesText(e.target.value)}
                      placeholder="业务运营总监, 增长负责人, 商业化负责人"
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>主攻行业（命中高分）</span>
                    <input
                      className="jobs-input"
                      aria-label="主攻行业关键词"
                      value={primaryIndustriesText}
                      onChange={e => setPrimaryIndustriesText(e.target.value)}
                      placeholder="互联网, 消费科技, SaaS, 消费品牌"
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>相邻行业</span>
                    <input
                      className="jobs-input"
                      aria-label="相邻行业关键词"
                      value={adjacentIndustriesText}
                      onChange={e => setAdjacentIndustriesText(e.target.value)}
                      placeholder="企业服务, 零售, 软件, 人工智能"
                    />
                  </label>
                  <label className="jobs-profile-field">
                    <span>AI / 数智差异化加分词</span>
                    <input
                      className="jobs-input"
                      aria-label="AI加分关键词"
                      value={aiSignalsText}
                      onChange={e => setAiSignalsText(e.target.value)}
                      placeholder="ai, 自动化, 数字化, 工作台, agent"
                    />
                  </label>
                </div>
              </div>

              <div className="jobs-form-row" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="jobs-btn" onClick={onClose}>取消</button>
                <button type="button" className="jobs-btn jobs-btn--primary" disabled={saving} onClick={() => void handleSave()}>
                  {saving ? '保存并重算中...' : '保存并重算全库'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
