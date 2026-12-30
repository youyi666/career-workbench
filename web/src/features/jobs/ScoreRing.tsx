/** 轻量纯 SVG 评分圆环与公司首字印章（全部走 CSS 令牌，无硬编码色值） */
export function ScoreRing({
  score,
  size = 44,
  strokeWidth = 3.5,
  showCaption = false,
}: {
  score?: number;
  size?: number;
  strokeWidth?: number;
  showCaption?: boolean;
}) {
  const valid = typeof score === 'number' && Number.isFinite(score) && score >= 0;
  const clamped = valid ? Math.max(0, Math.min(100, Math.round(score))) : 0;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = valid ? circumference * (1 - clamped / 100) : circumference;
  const tone = !valid ? 'muted' : clamped >= 80 ? 'high' : clamped >= 65 ? 'mid' : 'low';
  const caption = !valid ? '待打分' : clamped >= 80 ? '强烈推荐' : clamped >= 65 ? '建议投递' : '需斟酌';

  return (
    <div className={`jobs-score-ring-wrap is-${tone}`}>
      <div className="jobs-score-ring" style={{ width: size, height: size }} aria-label={valid ? `匹配分 ${clamped}` : '尚未打分'}>
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
          <circle
            className="jobs-score-ring__track"
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            strokeWidth={strokeWidth}
          />
          {valid && (
            <circle
              className="jobs-score-ring__arc"
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          )}
        </svg>
        <span className="jobs-score-ring__num" style={{ fontSize: size >= 52 ? '16px' : size >= 42 ? '13px' : '11px' }}>
          {valid ? clamped : '—'}
        </span>
      </div>
      {showCaption && <span className="jobs-score-ring__cap">{caption}</span>}
    </div>
  );
}

export function QuotaRing({
  current,
  limit,
  size = 64,
  strokeWidth = 5,
}: {
  current: number;
  limit: number;
  size?: number;
  strokeWidth?: number;
}) {
  const safeLimit = Math.max(1, Number(limit) || 20);
  const safeCurrent = Math.max(0, Number(current) || 0);
  const ratio = Math.max(0, Math.min(1, safeCurrent / safeLimit));
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - ratio);

  return (
    <div className="jobs-quota-ring" style={{ width: size, height: size }} aria-label={`今日配额 ${safeCurrent}/${safeLimit}`}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} aria-hidden="true">
        <circle
          className="jobs-score-ring__track"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
        />
        <circle
          className="jobs-quota-ring__arc"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <div className="jobs-quota-ring__center">
        <strong>{safeCurrent}</strong>
        <span>/{safeLimit}</span>
      </div>
    </div>
  );
}

function companyInitial(name: string) {
  const cleaned = String(name || '')
    .trim()
    .replace(/^(某|深圳|广州|佛山|上海|北京|杭州|东莞|广东|江苏|浙江|四川)+/, '')
    .replace(/^[\s(（【「]+/, '');
  return cleaned.slice(0, 1) || '招';
}

function companyTone(name: string) {
  const str = String(name || '');
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return ['a', 'b', 'c', 'd'][hash % 4];
}

export function CompanyBadge({ company, size = 34 }: { company?: string; size?: number }) {
  const text = companyInitial(company || '');
  const tone = companyTone(company || '');
  return (
    <span
      className={`jobs-company-badge is-tone-${tone}`}
      style={{ width: size, height: size, fontSize: size >= 42 ? '16px' : size >= 32 ? '13px' : '11px' }}
      aria-hidden="true"
    >
      {text}
    </span>
  );
}
