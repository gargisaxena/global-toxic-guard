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
    if (comments.length > 50) {
      return new Response(JSON.stringify({ error: "max 50 comments per request" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const LOVABLE_API_KEY = Deno.env.get("LOVABLE_API_KEY");
    if (!LOVABLE_API_KEY) throw new Error("LOVABLE_API_KEY not configured");

    // Number comments so the model returns aligned predictions
    const numbered = comments
      .map((c: string, i: number) => `[${i + 1}] ${String(c).slice(0, 2000)}`)
      .join("\n\n");

    const tool = {
      type: "function",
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

    const aiResp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${LOVABLE_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "google/gemini-2.5-flash",
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: `Classify these ${comments.length} comments:\n\n${numbered}` },
        ],
        tools: [tool],
        tool_choice: { type: "function", function: { name: "submit_predictions" } },
      }),
    });

    if (!aiResp.ok) {
      if (aiResp.status === 429) {
        return new Response(JSON.stringify({ error: "Rate limit exceeded. Please retry shortly." }), {
          status: 429,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (aiResp.status === 402) {
        return new Response(JSON.stringify({ error: "AI credits exhausted. Add funds in Settings → Workspace → Usage." }), {
          status: 402,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      const txt = await aiResp.text();
      console.error("AI gateway error", aiResp.status, txt);
      return new Response(JSON.stringify({ error: "AI gateway error" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const data = await aiResp.json();
    const args = data.choices?.[0]?.message?.tool_calls?.[0]?.function?.arguments;
    if (!args) throw new Error("No tool call returned by model");
    const parsed = JSON.parse(args);

    return new Response(JSON.stringify({ predictions: parsed.predictions, labels: LABELS }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("classify error:", e);
    const msg = e instanceof Error ? e.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
