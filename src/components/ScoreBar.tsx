import { cn } from "@/lib/utils";

interface ScoreBarProps {
  label: string;
  value: number; // 0..1
}

export function ScoreBar({ label, value }: ScoreBarProps) {
  const pct = Math.max(0, Math.min(1, value)) * 100;
  const colorClass =
    value < 0.2 ? "bg-severity-safe"
    : value < 0.5 ? "bg-severity-low"
    : value < 0.75 ? "bg-severity-mid"
    : value < 0.9 ? "bg-severity-high"
    : "bg-severity-critical";

  return (
    <div className="flex items-center gap-3">
      <span className="text-xs text-muted-foreground w-24 shrink-0">{label}</span>
      <div className="flex-1 h-1.5 bg-secondary rounded-full overflow-hidden">
        <div
          className={cn("h-full rounded-full transition-all duration-500", colorClass)}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className="text-xs font-mono text-foreground/80 w-12 text-right tabular-nums">
        {pct.toFixed(1)}%
      </span>
    </div>
  );
}
