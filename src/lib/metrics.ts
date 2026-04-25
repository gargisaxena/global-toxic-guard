import { LABELS, type Label, type Prediction } from "./types";

export interface RocPoint {
  fpr: number;
  tpr: number;
  threshold: number;
}

export interface LabelMetrics {
  label: Label;
  auc: number;
  roc: RocPoint[];
  positives: number;
  negatives: number;
}

/**
 * Compute ROC curve + AUC for a single binary task using the standard
 * threshold-sweep + trapezoidal-rule approach.
 *
 * scores: model probabilities in [0,1]
 * truths: ground-truth labels in {0,1}
 */
export function rocAuc(scores: number[], truths: number[]): LabelMetrics["roc"] extends infer _ ? { auc: number; roc: RocPoint[]; positives: number; negatives: number } : never {
  if (scores.length !== truths.length) {
    throw new Error("scores and truths length mismatch");
  }
  const pairs = scores
    .map((s, i) => ({ s, y: truths[i] === 1 ? 1 : 0 }))
    .sort((a, b) => b.s - a.s);

  const P = pairs.reduce((n, p) => n + p.y, 0);
  const N = pairs.length - P;

  if (P === 0 || N === 0) {
    return { auc: NaN, roc: [], positives: P, negatives: N };
  }

  const roc: RocPoint[] = [{ fpr: 0, tpr: 0, threshold: Infinity }];
  let tp = 0;
  let fp = 0;
  let auc = 0;
  let prevFpr = 0;
  let prevTpr = 0;
  let i = 0;

  while (i < pairs.length) {
    const t = pairs[i].s;
    // consume tied scores together so the curve is monotone in threshold
    while (i < pairs.length && pairs[i].s === t) {
      if (pairs[i].y === 1) tp++;
      else fp++;
      i++;
    }
    const tpr = tp / P;
    const fpr = fp / N;
    auc += ((fpr - prevFpr) * (tpr + prevTpr)) / 2;
    roc.push({ fpr, tpr, threshold: t });
    prevFpr = fpr;
    prevTpr = tpr;
  }

  return { auc, roc, positives: P, negatives: N };
}

/**
 * Compute per-label ROC + AUC for the multi-label case, given predictions
 * keyed by row and a ground-truth matrix (Label -> 0/1 per row).
 *
 * Rows where the truth value for a label is undefined/null are skipped
 * for that label only.
 */
export function computeMultiLabelMetrics(
  predictions: { pred: Prediction }[],
  truths: Array<Partial<Record<Label, 0 | 1>>>,
): { perLabel: LabelMetrics[]; meanAuc: number } {
  const perLabel: LabelMetrics[] = [];
  for (const label of LABELS) {
    const scores: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < predictions.length; i++) {
      const t = truths[i]?.[label];
      if (t !== 0 && t !== 1) continue;
      scores.push(predictions[i].pred.scores[label] ?? 0);
      ys.push(t);
    }
    const { auc, roc, positives, negatives } = rocAuc(scores, ys);
    perLabel.push({ label, auc, roc, positives, negatives });
  }
  const valid = perLabel.filter((m) => Number.isFinite(m.auc));
  const meanAuc = valid.length ? valid.reduce((s, m) => s + m.auc, 0) / valid.length : NaN;
  return { perLabel, meanAuc };
}

/**
 * Binary collapse: a row is "toxic" (1) if ANY label truth is 1.
 * Score is the max model probability across labels. Useful for the
 * binary-toxicity hackathon variant.
 */
export function computeBinaryMetrics(
  predictions: { pred: Prediction }[],
  truths: Array<Partial<Record<Label, 0 | 1>> | { toxic_binary?: 0 | 1 }>,
): LabelMetrics | null {
  const scores: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i < predictions.length; i++) {
    const row = truths[i] as any;
    let y: 0 | 1 | undefined;
    if (row?.toxic_binary === 0 || row?.toxic_binary === 1) {
      y = row.toxic_binary;
    } else {
      const vals = LABELS.map((l) => row?.[l]).filter((v) => v === 0 || v === 1) as (0 | 1)[];
      if (vals.length === 0) continue;
      y = vals.some((v) => v === 1) ? 1 : 0;
    }
    if (y !== 0 && y !== 1) continue;
    const max = Math.max(...LABELS.map((l) => predictions[i].pred.scores[l] ?? 0));
    scores.push(max);
    ys.push(y);
  }
  if (scores.length === 0) return null;
  const { auc, roc, positives, negatives } = rocAuc(scores, ys);
  return { label: "toxic", auc, roc, positives, negatives };
}
