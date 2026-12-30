const SCREENING_DIMS = [
  { key: 'location', label: '办公地点' },
  { key: 'schedule', label: '工作作息' },
  { key: 'salary', label: '薪资结构' },
  { key: 'benefits', label: '福利待遇' },
  { key: 'responsibilities', label: '核心职责' },
] as const;

export function ScreeningChecklist({
  extractedInfo,
  redLineHit,
}: {
  extractedInfo?: Record<string, string>;
  redLineHit?: string;
}) {
  const info = extractedInfo || {};
  const verifiedCount = SCREENING_DIMS.filter(d => Boolean(info[d.key]?.trim())).length;

  return (
    <div className="jobs-checklist" aria-label="二筛五维核查进度">
      <div className="jobs-checklist__head">
        <span className="jobs-checklist__title">二筛必问进度</span>
        <span className={`jobs-chip ${redLineHit ? 'jobs-chip--danger' : verifiedCount === 5 ? 'jobs-chip--ok' : 'jobs-chip--info'}`}>
          {redLineHit ? `已命中底线：${redLineHit}` : `已核实 ${verifiedCount} / 5`}
        </span>
      </div>
      <div className="jobs-checklist__grid">
        {SCREENING_DIMS.map(dim => {
          const val = info[dim.key]?.trim() || '';
          return (
            <div key={dim.key} className={`jobs-checklist__item ${val ? 'is-done' : ''}`}>
              <span className="jobs-checklist__label">{val ? '已核' : '待问'} · {dim.label}</span>
              <span className="jobs-checklist__val" title={val || '尚未从 HR 回复中提取'}>{val || '待确认'}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
