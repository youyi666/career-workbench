export type MatchDimensions = {
  functionalFit?: number;
  industryFit?: number;
  managementScopeFit?: number;
  businessScaleFit?: number;
  differentiatedEdge?: number;
};

const DIM_LABELS: { key: keyof MatchDimensions; label: string }[] = [
  { key: 'functionalFit', label: '职能' },
  { key: 'industryFit', label: '行业' },
  { key: 'managementScopeFit', label: '管理' },
  { key: 'businessScaleFit', label: '量级' },
  { key: 'differentiatedEdge', label: 'AI加分' },
];

export function MatchDimensionsBar({ dimensions }: { dimensions?: MatchDimensions | null }) {
  if (!dimensions) return null;
  const items = DIM_LABELS.filter(({ key }) => typeof dimensions[key] === 'number');
  if (items.length === 0) return null;

  return (
    <div className="jobs-dim-grid" aria-label="五维匹配评分">
      {items.map(({ key, label }) => {
        const raw = Number(dimensions[key] ?? 0);
        const value = Math.max(0, Math.min(5, raw));
        const pct = Math.round((value / 5) * 100);
        const tone = value >= 4 ? 'is-high' : value >= 3 ? 'is-mid' : 'is-low';
        return (
          <div key={key} className="jobs-dim-item">
            <div className="jobs-dim-head">
              <span className="jobs-dim-label">{label}</span>
              <span className="jobs-dim-val">{value.toFixed(1)}</span>
            </div>
            <div className="jobs-dim-track" aria-hidden="true">
              <div className={`jobs-dim-fill ${tone}`} style={{ width: `${pct}%` }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
