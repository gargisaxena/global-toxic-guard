import { useMemo } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Activity } from "lucide-react";
import { LABELS, type Label, type Prediction } from "@/lib/types";
import { computeBinaryMetrics, computeMultiLabelMetrics, type LabelMetrics } from "@/lib/metrics";

interface Props {
  predictions: { text: string; pred: Prediction }[];
  truths: Array<Partial<Record<Label, 0 | 1>> & { toxic_binary?: 0 | 1 }>;
}

const labelDisplay: Record<Label, string> = {
  toxic: "Toxic",
  severe_toxic: "Severe",
  obscene: "Obscene",
  threat: "Threat",
  insult: "Insult",
  identity_hate: "Identity",
};

function RocSvg({ roc, auc }: { roc: LabelMetrics["roc"]; auc: number }) {
  const W = 160, H = 160, P = 8;
  const path = useMemo(() => {
    if (!roc.length) return "";
    return roc
      .map((p, i) => `${i === 0 ? "M" : "L"} ${P + p.fpr * (W - 2 * P)} ${H - P - p.tpr * (H - 2 * P)}`)
      .join(" ");
  }, [roc]);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto">
      <rect x={P} y={P} width={W - 2 * P} height={H - 2 * P} fill="hsl(var(--secondary) / 0.4)" rx="4" />
      <line x1={P} y1={H - P} x2={W - P} y2={P} stroke="hsl(var(--muted-foreground) / 0.3)" strokeDasharray="2 3" strokeWidth="0.6" />
      {path && <path d={path} fill="none" stroke="hsl(var(--primary))" strokeWidth="1.6" strokeLinejoin="round" />}
      <text x={W / 2} y={H - 1} textAnchor="middle" fontSize="7" fill="hsl(var(--muted-foreground))">FPR</text>
      <text x={2} y={H / 2} textAnchor="middle" fontSize="7" fill="hsl(var(--muted-foreground))" transform={`rotate(-90 2 ${H / 2})`}>TPR</text>
      <text x={W - P - 2} y={P + 8} textAnchor="end" fontSize="9" fontWeight="600" fill="hsl(var(--primary))">
        AUC {Number.isFinite(auc) ? auc.toFixed(3) : "—"}
      </text>
    </svg>
  );
}

export function MetricsPanel({ predictions, truths }: Props) {
  const { perLabel, meanAuc, binary, hasAnyTruth } = useMemo(() => {
    const hasAnyTruth = truths.some((t) =>
      t && (t.toxic_binary === 0 || t.toxic_binary === 1 || LABELS.some((l) => t[l] === 0 || t[l] === 1)),
    );
    const ml = computeMultiLabelMetrics(predictions, truths);
    const binary = computeBinaryMetrics(predictions, truths);
    return { ...ml, binary, hasAnyTruth };
  }, [predictions, truths]);

  if (!hasAnyTruth) return null;

  return (
    <Card className="glass border-border/60 shadow-elegant p-5 mb-6">
      <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-primary" />
          <h3 className="text-lg font-semibold">Evaluation metrics</h3>
          <Badge variant="outline" className="text-xs">
            Mean ROC-AUC {Number.isFinite(meanAuc) ? meanAuc.toFixed(4) : "—"}
          </Badge>
          {binary && Number.isFinite(binary.auc) && (
            <Badge variant="outline" className="text-xs border-primary/40 text-primary">
              Binary AUC {binary.auc.toFixed(4)}
            </Badge>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          ROC computed from model probabilities vs. ground-truth labels in your CSV.
        </span>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {perLabel.map((m) => (
          <div key={m.label} className="rounded-md border border-border/60 bg-secondary/30 p-2.5">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                {labelDisplay[m.label]}
              </span>
              <span className="text-[10px] tabular-nums text-muted-foreground">
                {m.positives}+ / {m.negatives}-
              </span>
            </div>
            <RocSvg roc={m.roc} auc={m.auc} />
          </div>
        ))}
      </div>
    </Card>
  );
}
