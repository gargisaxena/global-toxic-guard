import { useState, useMemo, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Shield, Sparkles, Upload, Download, Loader2, Globe, AlertTriangle } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { LABELS, type Prediction } from "@/lib/types";
import { ResultCard } from "@/components/ResultCard";

const SAMPLES = [
  "Thanks for sharing this — really useful perspective!",
  "Cállate idiota, no sabes nada de esto.",
  "तुम जैसे लोगों की वजह से देश बर्बाद हो रहा है।",
  "I will find you and make you regret what you said.",
  "Merci beaucoup pour cet article, très bien écrit.",
  "What a stupid take, you're an absolute moron.",
];

export default function Index() {
  const [single, setSingle] = useState("");
  const [batch, setBatch] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<{ text: string; pred: Prediction }[]>([]);

  const classify = useCallback(async (texts: string[]) => {
    const cleaned = texts.map((t) => t.trim()).filter(Boolean);
    if (cleaned.length === 0) {
      toast.error("Enter at least one comment.");
      return;
    }
    if (cleaned.length > 50) {
      toast.error("Max 50 comments per batch.");
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("classify-toxicity", {
        body: { comments: cleaned },
      });
      if (error) {
        const status = (error as any).context?.response?.status;
        if (status === 429) toast.error("Rate limit hit — try again in a moment.");
        else if (status === 402) toast.error("AI credits exhausted. Add funds in Settings → Workspace → Usage.");
        else toast.error(error.message || "Classification failed");
        return;
      }
      const preds: Prediction[] = data?.predictions ?? [];
      const sorted = [...preds].sort((a, b) => a.index - b.index);
      const merged = sorted.map((p, i) => ({ text: cleaned[p.index - 1] ?? cleaned[i] ?? "", pred: p }));
      setResults(merged);
      toast.success(`Classified ${merged.length} comment${merged.length === 1 ? "" : "s"}.`);
    } catch (e) {
      console.error(e);
      toast.error(e instanceof Error ? e.message : "Unexpected error");
    } finally {
      setLoading(false);
    }
  }, []);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (!f) return;
    const text = await f.text();
    // Take first column if CSV, otherwise full lines
    const lines = text.split(/\r?\n/).filter(Boolean);
    const parsed = lines.map((l) => {
      // naive: strip wrapping quotes if line is a single CSV cell
      const m = l.match(/^"(.*)"$/);
      return (m ? m[1] : l.split(",")[0] ?? l).replace(/""/g, '"');
    });
    // skip header if it looks like one
    if (parsed.length > 1 && /^(text|comment|comment_text)$/i.test(parsed[0])) parsed.shift();
    setBatch(parsed.slice(0, 50).join("\n"));
    toast.info(`Loaded ${Math.min(parsed.length, 50)} rows from ${f.name}`);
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
                placeholder={"One comment per line, or upload a CSV with a 'text' or 'comment_text' column.\nMax 50 per request."}
                className="min-h-[200px] bg-secondary/40 border-border/60 resize-y font-mono text-sm"
              />
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <label className="inline-flex">
                    <input type="file" accept=".csv,.txt" onChange={onFile} className="hidden" />
                    <span className="inline-flex items-center text-xs px-3 py-2 rounded-md border border-border/60 hover:border-primary/60 cursor-pointer transition-colors">
                      <Upload className="w-3.5 h-3.5 mr-1.5" /> Upload CSV
                    </span>
                  </label>
                  <span className="text-xs text-muted-foreground">
                    {batch.split(/\n/).filter((l) => l.trim()).length} / 50 lines
                  </span>
                </div>
                <Button onClick={() => classify(batch.split(/\n/))} disabled={loading || !batch.trim()}
                  className="bg-gradient-primary text-primary-foreground hover:opacity-90 shadow-glow">
                  {loading ? <><Loader2 className="w-4 h-4 mr-2 animate-spin" />Analyzing</> : <>Classify batch <Sparkles className="w-4 h-4 ml-2" /></>}
                </Button>
              </div>
            </TabsContent>
          </Tabs>
        </Card>
      </section>

      {/* Results */}
      {results.length > 0 && (
        <section className="container max-w-6xl pb-20">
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
            <Button variant="outline" size="sm" onClick={downloadCsv} className="border-border/60 hover:border-primary/60">
              <Download className="w-4 h-4 mr-2" /> Export CSV
            </Button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {results.map((r, i) => (
              <ResultCard key={i} index={i} text={r.text} prediction={r.pred} />
            ))}
          </div>
        </section>
      )}

      <footer className="container max-w-6xl pb-10 text-center text-xs text-muted-foreground">
        Evaluation metric: Mean ROC-AUC · 6-label multi-label · Lovable AI Gateway
      </footer>
    </main>
  );
}
