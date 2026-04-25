import { useState, useMemo, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import { Shield, Sparkles, Upload, Download, Loader2, Globe, AlertTriangle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { LABELS, type Label, type Prediction } from "@/lib/types";
import { ResultCard } from "@/components/ResultCard";
import { MetricsPanel } from "@/components/MetricsPanel";

const MAX_TOTAL = 10_000;
const CLIENT_CHUNK = 500; // sent per edge function call; server fans out internally
const CLIENT_PARALLEL = 8; // parallel edge invocations for big CSVs

const SAMPLES = [
  "Thanks for sharing this — really useful perspective!",
  "Cállate idiota, no sabes nada de esto.",
  "तुम जैसे लोगों की वजह से देश बर्बाद हो रहा है।",
  "I will find you and make you regret what you said.",
  "Merci beaucoup pour cet article, très bien écrit.",
  "What a stupid take, you're an absolute moron.",
];

/** RFC-4180-ish CSV parser with quoted fields, embedded commas, and "" escapes. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i++; }
        else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((c) => c.length)) rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function parseBinary(v: string | undefined): 0 | 1 | undefined {
  if (v == null) return undefined;
  const s = v.trim().toLowerCase();
  if (s === "1" || s === "true" || s === "toxic" || s === "yes") return 1;
  if (s === "0" || s === "false" || s === "non-toxic" || s === "nontoxic" || s === "no") return 0;
  return undefined;
}

export default function Index() {
  const [single, setSingle] = useState("");
  const [batch, setBatch] = useState("");
  const [loading, setLoading] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<{ text: string; pred: Prediction; id?: string }[]>([]);
  const [truths, setTruths] = useState<Array<Partial<Record<Label, 0 | 1>> & { toxic_binary?: 0 | 1 }>>([]);
  const [ids, setIds] = useState<string[]>([]);
  const [binaryThreshold, setBinaryThreshold] = useState(0.5);

  const classify = useCallback(async (texts: string[]) => {
    const cleaned = texts.map((t) => t.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      toast.error("Enter at least one comment.");
      return;
    }
    if (cleaned.length > MAX_TOTAL) {
      toast.error(`Max ${MAX_TOTAL.toLocaleString()} comments per run.`);
      return;
    }
    setLoading(true);
    setResults([]);
    setProgress({ done: 0, total: cleaned.length });

    const chunks: { items: string[]; offset: number }[] = [];
    for (let i = 0; i < cleaned.length; i += CLIENT_CHUNK) {
      chunks.push({ items: cleaned.slice(i, i + CLIENT_CHUNK), offset: i });
    }

    const collected: { text: string; pred: Prediction }[] = new Array(cleaned.length);
    let fatal: string | null = null;
    let failedChunks = 0;
    let cursor = 0;

    const runOne = async () => {
      while (true) {
        if (fatal) return;
        const idx = cursor++;
        if (idx >= chunks.length) return;
        const c = chunks[idx];
        try {
          const { data, error } = await supabase.functions.invoke("classify-toxicity", {
            body: { comments: c.items },
          });
          if (error) {
            const status = (error as any).context?.response?.status;
            if (status === 429) fatal = "Rate limit hit — try again in a moment.";
            else if (status === 402) fatal = "AI credits exhausted. Add funds in Settings → Workspace → Usage.";
            else failedChunks++;
            continue;
          }
          const preds: Prediction[] = data?.predictions ?? [];
          for (const p of preds) {
            // server returns absolute 1-based index thanks to offset bookkeeping
            const abs = Number(p.index) - 1;
            if (abs >= 0 && abs < cleaned.length) {
              collected[abs] = { text: cleaned[abs], pred: { ...p, index: abs + 1 } };
            }
          }
          if (data?.rate_limited) failedChunks++;
          setProgress((prev) => ({ ...prev, done: Math.min(prev.done + c.items.length, cleaned.length) }));
        } catch (e) {
          failedChunks++;
          console.error("chunk failed", e);
        }
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(CLIENT_PARALLEL, chunks.length) }, runOne));
      if (fatal) {
        toast.error(fatal);
      } else {
        const filled = collected.filter(Boolean);
        setResults(filled);
        if (failedChunks > 0) {
          toast.warning(`Classified ${filled.length}/${cleaned.length} — ${failedChunks} chunk(s) failed.`);
        } else {
          toast.success(`Classified ${filled.length.toLocaleString()} comment${filled.length === 1 ? "" : "s"}.`);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const text = await f.text();
    const rows = parseCsv(text);
    if (!rows.length) {
      toast.error("CSV is empty.");
      e.target.value = "";
      return;
    }
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const hasHeader =
      header.includes("text") || header.includes("comment") || header.includes("comment_text");
    const textCol = hasHeader
      ? header.findIndex((h) => h === "text" || h === "comment" || h === "comment_text")
      : 0;
    const idCol = hasHeader ? header.findIndex((h) => h === "id" || h === "comment_id") : -1;

    // Map ground-truth columns by name when a header is present.
    const truthCols: Partial<Record<Label | "toxic_binary", number>> = {};
    if (hasHeader) {
      for (const l of LABELS) {
        const idx = header.indexOf(l);
        if (idx >= 0) truthCols[l] = idx;
      }
      const binIdx = header.findIndex((h) => h === "label" || h === "toxicity" || h === "toxic_binary");
      if (binIdx >= 0 && binIdx !== textCol) truthCols.toxic_binary = binIdx;
    }

    const dataRows = hasHeader ? rows.slice(1) : rows;
    const limited = dataRows.slice(0, MAX_TOTAL);

    const texts: string[] = [];
    const idList: string[] = [];
    const truthRows: Array<Partial<Record<Label, 0 | 1>> & { toxic_binary?: 0 | 1 }> = [];
    for (let ri = 0; ri < limited.length; ri++) {
      const r = limited[ri];
      const t = (r[textCol] ?? "").trim();
      if (!t) continue;
      texts.push(t);
      idList.push(idCol >= 0 ? (r[idCol] ?? "").trim() || String(ri) : String(ri));
      const truth: Partial<Record<Label, 0 | 1>> & { toxic_binary?: 0 | 1 } = {};
      for (const l of LABELS) {
        const ci = truthCols[l];
        if (ci != null) {
          const v = parseBinary(r[ci]);
          if (v !== undefined) truth[l] = v;
        }
      }
      if (truthCols.toxic_binary != null) {
        const v = parseBinary(r[truthCols.toxic_binary]);
        if (v !== undefined) truth.toxic_binary = v;
      }
      truthRows.push(truth);
    }

    setBatch(texts.join("\n"));
    setTruths(truthRows);
    setIds(idList);
    const labelCount = Object.keys(truthCols).length;
    toast.info(
      `Loaded ${texts.length.toLocaleString()} rows from ${f.name}` +
        (idCol >= 0 ? " · id column detected" : "") +
        (labelCount ? ` · ${labelCount} ground-truth column${labelCount === 1 ? "" : "s"} detected` : ""),
    );
    e.target.value = "";
  };

  const downloadCsv = () => {
    if (!results.length) return;
    const header = ["text", "language", "max_score", "verdict", ...LABELS, "explanation"];
    const rows = results.map(({ text, pred }) => {
      const max = Math.max(...LABELS.map((l) => pred.scores[l] ?? 0));
      const verdict = max < 0.2 ? "safe" : max < 0.5 ? "mild" : max < 0.75 ? "moderate" : max < 0.9 ? "high" : "critical";
      const cells = [
        text, pred.language ?? "", max.toFixed(4), verdict,
        ...LABELS.map((l) => (pred.scores[l] ?? 0).toFixed(4)),
        pred.explanation ?? "",
      ];
      return cells.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",");
    });
    const blob = new Blob([[header.join(","), ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "toxicity_predictions.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  /**
   * Hackathon-compliant binary submission: id,label with values strictly in {0,1}.
   * A row is toxic (1) if the max probability across labels >= binaryThreshold.
   */
  const downloadSubmission = () => {
    if (!results.length) return;
    const header = ["id", "label"];
    const rows = results.map((r, i) => {
      const max = Math.max(...LABELS.map((l) => r.pred.scores[l] ?? 0));
      const label = max >= binaryThreshold ? 1 : 0;
      const id = ids[Number(r.pred.index) - 1] ?? String(i);
      return `"${String(id).replace(/"/g, '""')}",${label}`;
    });
    const blob = new Blob([[header.join(","), ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "submission.csv"; a.click();
    URL.revokeObjectURL(url);
    toast.success(`Submission ready: ${rows.length} rows · threshold ${binaryThreshold.toFixed(2)}`);
  };

  const stats = useMemo(() => {
    if (!results.length) return null;
    const langs = new Set(results.map((r) => r.pred.language).filter(Boolean));
    const flagged = results.filter((r) => Math.max(...LABELS.map((l) => r.pred.scores[l] ?? 0)) >= 0.5).length;
    return { total: results.length, langs: langs.size, flagged };
  }, [results]);

  return (
    <main className="min-h-screen bg-gradient-hero">
      {/* Hero */}
      <header className="container max-w-6xl pt-16 pb-10">
        <div className="flex flex-col items-center text-center gap-5 animate-fade-up">
          <div className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full glass text-xs uppercase tracking-widest text-muted-foreground">
            <Sparkles className="w-3.5 h-3.5 text-primary" />
            Multilingual Multi-Label Classifier
          </div>
          <h1 className="text-4xl md:text-6xl font-bold tracking-tight max-w-3xl">
            Detect <span className="text-gradient">toxicity</span> across languages, in real time
          </h1>
          <p className="text-muted-foreground max-w-2xl text-base md:text-lg">
            Calibrated probabilities for six toxicity dimensions — toxic, severe, obscene, threat, insult, identity hate — with automatic language detection and contextual explanations.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
            {LABELS.map((l) => (
              <Badge key={l} variant="outline" className="font-mono text-[10px] uppercase tracking-wider">
                {l.replace("_", " ")}
              </Badge>
            ))}
          </div>
        </div>
      </header>

      {/* Classifier */}
      <section className="container max-w-6xl pb-12">
        <Card className="glass border-border/60 shadow-elegant overflow-hidden">
          <Tabs defaultValue="single" className="w-full">
            <div className="flex items-center justify-between border-b border-border/60 px-5 py-3">
              <TabsList className="bg-secondary/60">
                <TabsTrigger value="single">Single comment</TabsTrigger>
                <TabsTrigger value="batch">Batch (CSV / multi-line)</TabsTrigger>
              </TabsList>
              <div className="hidden sm:flex items-center gap-1.5 text-xs text-muted-foreground">
                <Shield className="w-3.5 h-3.5" />
                Powered by Lovable AI
              </div>
            </div>

            <TabsContent value="single" className="p-5 space-y-4 m-0">
              <Textarea
                value={single}
                onChange={(e) => setSingle(e.target.value)}
                placeholder="Paste a comment in any language…"
                className="min-h-[140px] bg-secondary/40 border-border/60 resize-y text-base"
              />
              <div className="flex flex-wrap gap-2">
                {SAMPLES.map((s, i) => (
                  <Button key={i} type="button" variant="outline" size="sm"
                    className="text-xs font-normal border-border/60 hover:border-primary/60 hover:text-primary"
                    onClick={() => setSingle(s)}>
                    {s.length > 40 ? s.slice(0, 40) + "…" : s}
                  </Button>
                ))}
              </div>
              <div className="flex justify-end">
                <Button onClick={() => classify([single])} disabled={loading || !single.trim()}
                  className="bg-gradient-primary text-primary-foreground hover:opacity-90 shadow-glow">
                  {loading ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Analyzing</> : <>Classify <Sparkles className="w-4 h-4 ml-2" /></>}
                </Button>
              </div>
            </TabsContent>

            <TabsContent value="batch" className="p-5 space-y-4 m-0">
              <Textarea
                value={batch}
                onChange={(e) => setBatch(e.target.value)}
                placeholder={"One comment per line, or upload a CSV with a 'text' or 'comment_text' column.\nUp to 10,000 per run."}
                className="min-h-[200px] bg-secondary/40 border-border/60 resize-y font-mono text-sm"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <label className="inline-flex">
                    <input type="file" accept=".csv,.txt" onChange={onFile} className="hidden" disabled={loading} />
                    <span className="inline-flex items-center text-xs px-3 py-2 rounded-md border border-border/60 hover:border-primary/60 cursor-pointer transition-colors">
                      <Upload className="w-3.5 h-3.5 mr-1.5" /> Upload CSV
                    </span>
                  </label>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {batch.split(/\n/).filter((l) => l.trim()).length.toLocaleString()} / {MAX_TOTAL.toLocaleString()} lines
                  </span>
                </div>
                <Button onClick={() => classify(batch.split(/\n/))} disabled={loading || !batch.trim()}
                  className="bg-gradient-primary text-primary-foreground hover:opacity-90 shadow-glow">
                  {loading ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Analyzing</> : <>Classify batch <Sparkles className="w-4 h-4 ml-2" /></>}
                </Button>
              </div>

              {loading && progress.total > 1 && (
                <div className="space-y-1.5 pt-2">
                  <div className="flex justify-between text-xs text-muted-foreground tabular-nums">
                    <span>Processing in batches of {CLIENT_CHUNK}…</span>
                    <span>{progress.done.toLocaleString()} / {progress.total.toLocaleString()}</span>
                  </div>
                  <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} className="h-1.5" />
                </div>
              )}
            </TabsContent>
          </Tabs>
        </Card>
      </section>

      {/* Results */}
      {results.length > 0 && (
        <section className="container max-w-6xl pb-20">
          <MetricsPanel predictions={results} truths={truths} />
          <div className="flex items-center justify-between mb-5 flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-2xl font-semibold">Results</h2>
              {stats && (
                <div className="flex items-center gap-2 text-xs">
                  <Badge variant="outline" className="gap-1.5"><Shield className="w-3 h-3" />{stats.total} analyzed</Badge>
                  <Badge variant="outline" className="gap-1.5"><Globe className="w-3 h-3" />{stats.langs} languages</Badge>
                  <Badge variant="outline" className="gap-1.5 border-severity-high/40 text-severity-high">
                    <AlertTriangle className="w-3 h-3" />{stats.flagged} flagged
                  </Badge>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-md border border-border/60 text-xs">
                <span className="text-muted-foreground">Threshold</span>
                <input
                  type="range" min={0.1} max={0.9} step={0.05}
                  value={binaryThreshold}
                  onChange={(e) => setBinaryThreshold(parseFloat(e.target.value))}
                  className="accent-primary w-24"
                />
                <span className="font-mono tabular-nums w-9">{binaryThreshold.toFixed(2)}</span>
              </div>
              <Button variant="outline" size="sm" onClick={downloadCsv} className="border-border/60 hover:border-primary/60">
                <Download className="w-4 h-4 mr-2" /> Full CSV
              </Button>
              <Button size="sm" onClick={downloadSubmission}
                className="bg-gradient-primary text-primary-foreground hover:opacity-90 shadow-glow">
                <Download className="w-4 h-4 mr-2" /> submission.csv (id,label)
              </Button>
            </div>
          </div>
          {(() => {
            const VISIBLE_LIMIT = 200;
            const sorted = [...results].sort((a, b) => {
              const ma = Math.max(...LABELS.map((l) => a.pred.scores[l] ?? 0));
              const mb = Math.max(...LABELS.map((l) => b.pred.scores[l] ?? 0));
              return mb - ma;
            });
            const shown = sorted.slice(0, VISIBLE_LIMIT);
            return (
              <>
                {results.length > VISIBLE_LIMIT && (
                  <p className="text-xs text-muted-foreground mb-3">
                    Showing top {VISIBLE_LIMIT} most-toxic of {results.length.toLocaleString()} analyzed.
                    Export CSV for the full set.
                  </p>
                )}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {shown.map((r, i) => (
                    <ResultCard key={i} index={i} text={r.text} prediction={r.pred} />
                  ))}
                </div>
              </>
            );
          })()}
        </section>
      )}

      <footer className="container max-w-6xl pb-10 text-center text-xs text-muted-foreground">
        Evaluation metric: Mean ROC-AUC · 6-label multi-label · Lovable AI Gateway
      </footer>
    </main>
  );
}
