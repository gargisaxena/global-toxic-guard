import { LABELS, type Prediction } from "@/lib/types";
import { ScoreBar } from "./ScoreBar";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

interface Props {
  prediction: Prediction;
  text: string;
  index: number;
}

const labelDisplay: Record<typeof LABELS[number], string> = {
  toxic: "Toxic",
  severe_toxic: "Severe",
  obscene: "Obscene",
  threat: "Threat",
  insult: "Insult",
  identity_hate: "Identity Hate",
};

export function ResultCard({ prediction, text, index }: Props) {
  const maxScore = Math.max(...LABELS.map((l) => prediction.scores[l] ?? 0));
  const verdict =
    maxScore < 0.2 ? { label: "Safe", cls: "bg-severity-safe/15 text-severity-safe border-severity-safe/30" }
    : maxScore < 0.5 ? { label: "Mild", cls: "bg-severity-low/15 text-severity-low border-severity-low/30" }
    : maxScore < 0.75 ? { label: "Moderate", cls: "bg-severity-mid/15 text-severity-mid border-severity-mid/30" }
    : maxScore < 0.9 ? { label: "High", cls: "bg-severity-high/15 text-severity-high border-severity-high/30" }
    : { label: "Critical", cls: "bg-severity-critical/15 text-severity-critical border-severity-critical/30" };

  return (
    <div className="glass rounded-lg p-5 shadow-card animate-fade-up" style={{ animationDelay: `${index * 50}ms` }}>
      <div className="flex items-start justify-between gap-3 mb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <Badge variant="outline" className={cn("uppercase tracking-wide font-semibold", verdict.cls)}>
            {verdict.label}
          </Badge>
          <Badge variant="outline" className="font-mono text-xs uppercase">
            {prediction.language || "?"}
          </Badge>
          <span className="text-xs text-muted-foreground font-mono">#{index + 1}</span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          max {(maxScore * 100).toFixed(1)}%
        </span>
      </div>

      <p className="text-sm text-foreground/90 mb-4 leading-relaxed break-words">{text}</p>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 mb-3">
        {LABELS.map((l) => (
          <ScoreBar key={l} label={labelDisplay[l]} value={prediction.scores[l] ?? 0} />
        ))}
      </div>

      {prediction.explanation && (
        <p className="text-xs text-muted-foreground italic border-l-2 border-primary/40 pl-3 mt-2">
          {prediction.explanation}
        </p>
      )}
    </div>
  );
}
