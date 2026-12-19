// Dependency-free inline SVG charts (sparkline, line chart, bar chart).
// Tooltips use native <title> elements so they work without JS and are read by screen readers.
import type { SeriesPoint } from "@/lib/api";
import { fmtCompact, fmtValue } from "@/lib/bi";
import { fmtDateTime } from "@/lib/format";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function domain(values: number[], extra: number[] = []): [number, number] {
  const all = [...values, ...extra].filter(finite);
  if (all.length === 0) return [0, 1];
  let min = Math.min(...all);
  let max = Math.max(...all);
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  return [min, max];
}

export function Sparkline({ points, label, className = "h-10 w-full" }: { points: SeriesPoint[]; label: string; className?: string }) {
  const pts = points.filter((p) => finite(p.value));
  if (pts.length < 2) return null;
  const W = 120;
  const H = 32;
  const [min, max] = domain(pts.map((p) => p.value));
  const x = (i: number) => (i / (pts.length - 1)) * W;
  const y = (v: number) => H - 2 - ((v - min) / (max - min)) * (H - 4);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${d} L${W},${H} L0,${H} Z`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className={className} role="img" aria-label={label}>
      <title>{label}</title>
      <path d={area} fill="var(--brand)" opacity={0.12} />
      <path d={d} fill="none" stroke="var(--brand)" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

export function LineChart({
  points,
  unit,
  threshold,
  tz,
  label,
}: {
  points: SeriesPoint[];
  unit: string | null | undefined;
  threshold?: number | null;
  tz?: string;
  label: string;
}) {
  const pts = points.filter((p) => finite(p.value));
  const W = 720;
  const H = 260;
  const M = { top: 16, right: 16, bottom: 36, left: 72 };
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const [min, max] = domain(
    pts.map((p) => p.value),
    finite(threshold) ? [threshold] : [],
  );
  const times = pts.map((p) => new Date(p.captured_at).getTime());
  const t0 = Math.min(...times);
  const t1 = Math.max(...times);
  const x = (t: number) => M.left + (t1 === t0 ? iw / 2 : ((t - t0) / (t1 - t0)) * iw);
  const y = (v: number) => M.top + ih - ((v - min) / (max - min)) * ih;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * (max - min));
  const xTicks = pts.length > 1 ? [t0, t0 + (t1 - t0) / 2, t1] : pts.length ? [t0] : [];
  const fmtDay = (t: number) => {
    try {
      return new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: tz });
    } catch {
      return new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    }
  };
  const d = pts.map((p, i) => `${i ? "L" : "M"}${x(times[i]).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
      <title>{label}</title>
      {ticks.map((v, i) => (
        <g key={i}>
          <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} stroke="var(--line)" strokeOpacity={0.6} strokeDasharray={i === 0 ? undefined : "2 4"} />
          <text x={M.left - 8} y={y(v)} textAnchor="end" dominantBaseline="middle" className="fill-current text-subtle" fontSize={11}>
            {fmtCompact(v, unit)}
          </text>
        </g>
      ))}
      {xTicks.map((t, i) => (
        <text
          key={i}
          x={x(t)}
          y={H - M.bottom + 18}
          textAnchor={xTicks.length > 1 ? (i === 0 ? "start" : i === xTicks.length - 1 ? "end" : "middle") : "middle"}
          className="fill-current text-subtle"
          fontSize={11}
        >
          {fmtDay(t)}
        </text>
      ))}
      <text x={M.left} y={H - 4} className="fill-current text-subtle" fontSize={10}>
        Data da coleta
      </text>
      {finite(threshold) && (
        <g>
          <line x1={M.left} x2={W - M.right} y1={y(threshold)} y2={y(threshold)} stroke="#f59e0b" strokeWidth={1.25} strokeDasharray="6 4" />
          <text x={W - M.right} y={y(threshold) - 6} textAnchor="end" fill="#f59e0b" fontSize={11}>
            Limite do alerta: {fmtValue(threshold, unit)}
          </text>
        </g>
      )}
      {pts.length > 1 && <path d={d} fill="none" stroke="var(--brand)" strokeWidth={2} strokeLinejoin="round" />}
      {pts.map((p, i) => (
        <circle key={i} cx={x(times[i])} cy={y(p.value)} r={pts.length > 120 ? 1.75 : 3} fill={p.alert ? "#f59e0b" : "var(--brand)"}>
          <title>{`${fmtValue(p.value, unit)} · ${fmtDateTime(p.captured_at, tz)}${p.alert ? " · em alerta" : ""}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function BarChart({
  bars,
  format,
  label,
}: {
  bars: { key: string; label: string; value: number; tooltip: string }[];
  format: (v: number) => string;
  label: string;
}) {
  const W = 720;
  const H = 220;
  const M = { top: 12, right: 8, bottom: 30, left: 64 };
  const iw = W - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const max = Math.max(0, ...bars.map((b) => (finite(b.value) ? b.value : 0))) || 1;
  const slot = bars.length ? iw / bars.length : iw;
  const bw = Math.max(2, Math.min(36, slot * 0.7));
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const labelEvery = Math.max(1, Math.ceil(bars.length / 10));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
      <title>{label}</title>
      {ticks.map((v, i) => {
        const yy = M.top + ih - (v / max) * ih;
        return (
          <g key={i}>
            <line x1={M.left} x2={W - M.right} y1={yy} y2={yy} stroke="var(--line)" strokeOpacity={0.6} strokeDasharray={i === 0 ? undefined : "2 4"} />
            <text x={M.left - 8} y={yy} textAnchor="end" dominantBaseline="middle" className="fill-current text-subtle" fontSize={11}>
              {format(v)}
            </text>
          </g>
        );
      })}
      {bars.map((b, i) => {
        const v = finite(b.value) ? b.value : 0;
        const h = (v / max) * ih;
        const cx = M.left + slot * i + slot / 2;
        return (
          <g key={b.key}>
            <rect x={cx - bw / 2} y={M.top + ih - h} width={bw} height={Math.max(h, v > 0 ? 1 : 0)} rx={2} fill="var(--brand)" opacity={0.85}>
              <title>{b.tooltip}</title>
            </rect>
            {i % labelEvery === 0 && (
              <text x={cx} y={H - M.bottom + 16} textAnchor="middle" className="fill-current text-subtle" fontSize={10}>
                {b.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
