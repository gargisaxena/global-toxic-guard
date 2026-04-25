import "https://deno.land/std@0.224.0/dotenv/load.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const LABELS = [
  "toxic",
  "severe_toxic",
  "obscene",
  "threat",
  "insult",
  "identity_hate",
] as const;

const SYSTEM = `You are an expert multilingual content moderation classifier.
Analyze the provided comment for the following 6 toxicity dimensions and return calibrated probabilities (0.0 - 1.0) for each:
- toxic: rude, disrespectful, or otherwise hostile
- severe_toxic: extremely aggressive, hateful, or harmful
- obscene: profanity, vulgar sexual content
- threat: explicit or implicit threat of violence/harm
- insult: personal attack or demeaning language toward an individual
- identity_hate: targets people based on identity (race, religion, nationality, gender, orientation, etc.)

Also detect:
- language: ISO 639-1 code (en, es, fr, de, hi, pt, tr, ar, zh, ja, ru...)
- explanation: 1 short sentence justifying the scores (cite cultural/linguistic context if relevant)

Return calibrated probabilities — for clearly benign comments most labels should be very low (< 0.05).`;

const LABEL_TOOL = {
  type: "function" as const,
  function: {
    name: "submit_predictions",
    description: "Return per-comment multi-label toxicity predictions in input order.",
    parameters: {
      type: "object",
      properties: {
        predictions: {
          type: "array",
          items: {
            type: "object",
            properties: {
              index: { type: "number", description: "1-based input index" },
              language: { type: "string" },
              scores: {
                type: "object",
                properties: Object.fromEntries(
                  LABELS.map((l) => [l, { type: "number", minimum: 0, maximum: 1 }]),
                ),
                required: [...LABELS],
                additionalProperties: false,
              },
              explanation: { type: "string" },
            },
            required: ["index", "language", "scores", "explanation"],
            additionalProperties: false,
          },
        },
      },
      required: ["predictions"],
      additionalProperties: false,
    },
  },
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function classifyChunk(
  chunk: string[],
  offset: number,
  apiKey: string,
): Promise<{ predictions: any[]; error?: string; status?: number }> {
  const numbered = chunk
    .map((c, i) => `[${i + 1}] ${String(c).slice(0, 2000)}`)
    .join("\n\n");

  const body = JSON.stringify({
    model: "google/gemini-2.5-flash",
    messages: [
      { role: "system", content: SYSTEM },
      { role: "user", content: `Classify these ${chunk.length} comments:\n\n${numbered}` },
    ],
    tools: [LABEL_TOOL],
    tool_choice: { type: "function", function: { name: "submit_predictions" } },
  });

  // Retry transient 429s with conservative exponential backoff + jitter.
  let resp: Response | null = null;
  const MAX_ATTEMPTS = 6;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    resp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body,
    });
    if (resp.status !== 429) break;
    if (attempt === MAX_ATTEMPTS - 1) break;
    const backoff = Math.min(30000, 2000 * Math.pow(2, attempt)) + Math.random() * 1000;
    console.warn(`429 from gateway, retry ${attempt + 1}/${MAX_ATTEMPTS - 1} in ${Math.round(backoff)}ms`);
    await sleep(backoff);
  }

  if (!resp || !resp.ok) {
    const txt = resp ? await resp.text().catch(() => "") : "";
    const status = resp?.status ?? 500;
    console.error(`AI gateway ${status}`, txt.slice(0, 300));
    return { predictions: [], error: txt || `status ${status}`, status };
  }

  const raw = await resp.text().catch(() => "");
  if (!raw) {
    console.error("AI gateway returned empty body");
    return { predictions: [], error: "empty response from gateway", status: 502 };
  }
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    console.error("AI gateway returned non-JSON body:", raw.slice(0, 300));
    return { predictions: [], error: "invalid JSON from gateway", status: 502 };
  }
  const args = data.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
  if (!args) return { predictions: [], error: "no tool call", status: 500 };

  try {
    const parsed = JSON.parse(args);
    // Re-key indexes back to absolute position in the original payload
    const preds = (parsed.predictions ?? []).map((p: any) => ({
      ...p,
      index: offset + Number(p.index),
    }));
    return { predictions: preds };
  } catch (e) {
    return { predictions: [], error: "invalid JSON from model", status: 500 };
  }
}

async function runWithConcurrency<T, R>(
  items: T[],
  worker: (item: T, i: number) => Promise<R>,
  concurrency: number,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const i = cursor++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

const MAX_TOTAL = 10_000;
const CHUNK_SIZE = 40;
const CONCURRENCY = 12;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const { comments } = await req.json();
    if (!Array.isArray(comments) || comments.length === 0) {
      return new Response(JSON.stringify({ error: "comments[] required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (comments.length > MAX_TOTAL) {
      return new Response(JSON.stringify({ error: `max ${MAX_TOTAL} comments per request` }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY not configured");

    // Split into chunks of CHUNK_SIZE; each chunk knows its absolute offset.
    const chunks: { items: string[]; offset: number }[] = [];
    for (let i = 0; i < comments.length; i += CHUNK_SIZE) {
      chunks.push({ items: comments.slice(i, i + CHUNK_SIZE), offset: i });
    }

    console.log(`classify: ${comments.length} comments in ${chunks.length} chunks (concurrency=${CONCURRENCY})`);
    const t0 = Date.now();

    const chunkResults = await runWithConcurrency(
      chunks,
      (c) => classifyChunk(c.items, c.offset, LOVABLE_API_KEY),
      CONCURRENCY,
    );

    // Surface payment errors as data (not HTTP 402) so the preview does not blank on invoke errors.
    const rate = chunkResults.find((r) => r.status === 429);
    const pay = chunkResults.find((r) => r.status === 402);
    if (pay) {
      return new Response(JSON.stringify({
        error: "AI credits exhausted. Add funds in Settings → Cloud & AI balance.",
        credits_exhausted: true,
        predictions: [],
        labels: LABELS,
        total: comments.length,
        returned: 0,
        failed_chunks: chunks.length,
      }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const predictions = chunkResults.flatMap((r) => r.predictions);
    const failed = chunkResults.filter((r) => r.error).length;

    console.log(`classify done in ${Date.now() - t0}ms — ${predictions.length}/${comments.length} predicted, ${failed} failed chunk(s)`);

    return new Response(
      JSON.stringify({
        predictions,
        labels: LABELS,
        total: comments.length,
        returned: predictions.length,
        failed_chunks: failed,
        rate_limited: Boolean(rate),
        message: rate ? "Some comments were skipped because the AI service is rate limited. Retry the failed rows later." : undefined,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (e) {
    console.error("classify error:", e);
    const msg = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
