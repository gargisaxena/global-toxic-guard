export const LABELS = [
  "toxic",
  "severe_toxic",
  "obscene",
  "threat",
  "insult",
  "identity_hate",
] as const;

export type Label = typeof LABELS[number];

export interface Prediction {
  index: number;
  language: string;
  scores: Record<Label, number>;
  explanation: string;
}

export interface ClassifyResponse {
  predictions: Prediction[];
  labels: readonly Label[];
}
