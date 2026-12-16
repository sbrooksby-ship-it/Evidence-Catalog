import { parseNutritionFacts } from "./conventional-food";
import { pipelineActor, PipelineError } from "./review-pipeline";

type Environment = { SUPABASE_URL?: string; NEXT_PUBLIC_SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string };
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const json = (body: object, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function handleGuiltlessLabels(request: Request, env: Environment): Promise<Response> {
  try {
    const actor = await pipelineActor(request, env);
    if (!actor.teams.includes("R&D") && !actor.teams.includes("Admin")) {
      throw new PipelineError("Only R&D and Admin can manage manual Guiltless labels.", 403);
    }
    const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw new PipelineError("Guiltless label storage is not configured.", 503);
    const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
    if (request.method === "GET") {
      const responses = await Promise.all([
        fetch(`${url}/rest/v1/guiltless_snack_varieties?select=variety,sync_error&order=variety&limit=1000`, { headers, signal: AbortSignal.timeout(10_000) }),
        fetch(`${url}/rest/v1/guiltless_nutrition_facts?select=variety&limit=1000`, { headers, signal: AbortSignal.timeout(10_000) }),
        fetch(`${url}/rest/v1/manual_guiltless_labels?select=variety,source_url,facts,raw_label&limit=1000`, { headers, signal: AbortSignal.timeout(10_000) }),
      ]);
      if (responses.some((response) => !response.ok)) throw new PipelineError("Could not load Guiltless labels. Check that the migration has been applied.", 503);
      const [catalog, synced, manual]: unknown[] = await Promise.all(responses.map((response) => response.json()));
      if (![catalog, synced, manual].every(Array.isArray) || !Array.isArray(catalog) || !Array.isArray(synced) || !Array.isArray(manual)
        || !catalog.every((row) => record(row) && typeof row.variety === "string")
        || !synced.every((row) => record(row) && typeof row.variety === "string")
        || !manual.every((row) => record(row) && typeof row.variety === "string")) {
        throw new PipelineError("The Guiltless label service returned invalid records.", 502);
      }
      return json({ varieties: catalog.map((row) => {
        const live = synced.some((entry) => entry.variety === row.variety);
        const fallback = manual.find((entry) => entry.variety === row.variety);
        return { variety: row.variety, status: live ? "synced" : fallback ? "manual" : "missing",
          ...(typeof row.sync_error === "string" && row.sync_error ? { sync_error: row.sync_error } : {}),
          ...(!live && fallback ? { facts: fallback.facts, source_url: fallback.source_url, raw_label: fallback.raw_label } : {}) };
      }) });
    }
    if (request.method !== "POST") throw new PipelineError("Method not allowed.", 405);
    if (Number(request.headers.get("content-length") || 0) > 32_000) throw new PipelineError("Label text is too large.", 413);
    const text = await request.text();
    if (new TextEncoder().encode(text).length > 32_000) throw new PipelineError("Label text is too large.", 413);
    let body: unknown;
    try { body = JSON.parse(text); } catch { throw new PipelineError("Send valid label data.", 400); }
    if (!record(body) || typeof body.variety !== "string" || !body.variety.trim() || body.variety.length > 100
      || typeof body.raw_label !== "string" || !body.raw_label.trim() || body.raw_label.length > 20_000
      || typeof body.source_url !== "string" || body.source_url.length > 2000 || !record(body.facts)) {
      throw new PipelineError("Provide the variety, label text and label facts.", 400);
    }
    if (body.source_url) {
      let source: URL;
      try { source = new URL(body.source_url); } catch { throw new PipelineError("Enter a valid HTTPS label URL.", 400); }
      if (source.protocol !== "https:") throw new PipelineError("The label URL must use HTTPS.", 400);
    }
    const value = body.facts;
    const numericFields = ["calories", "total_fat_g", "total_sugars_g", "added_sugars_g", "dietary_fiber_g", "protein_g"];
    if (numericFields.some((field) => value[field] !== null && value[field] !== undefined
      && (typeof value[field] !== "number" || !Number.isFinite(value[field]) || value[field] < 0))
      || !Array.isArray(value.ingredients) || !value.ingredients.length
      || !value.ingredients.every((item) => typeof item === "string" && item.trim() && item.length <= 200)
      || !record(value.dv) || !Object.values(value.dv).every((item) => typeof item === "number" && Number.isFinite(item) && item >= 0)
      || typeof value.serving_size !== "string" || !value.serving_size.trim() || value.serving_size.length > 120) {
      throw new PipelineError("Enter a serving size, ingredients and valid nonnegative nutrient values.", 400);
    }
    const facts = parseNutritionFacts(value, body.variety);
    if (!facts) throw new PipelineError("Enter at least one Nutrition Facts value.", 400);
    const saved = await fetch(`${url}/rest/v1/rpc/save_manual_guiltless_label`, {
      method: "POST", headers, body: JSON.stringify({ p_variety: body.variety.trim(), p_source_url: body.source_url.trim(),
        p_facts: facts, p_raw_label: body.raw_label.trim(), p_email: actor.email }), signal: AbortSignal.timeout(10_000),
    });
    if (!saved.ok) {
      console.error("Could not save manual Guiltless label.", { status: saved.status, detail: (await saved.text()).slice(0, 1000) });
      throw new PipelineError("The label could not be saved. A live-synced label may now exist; refresh and try again.", 409);
    }
    return json({ ok: true });
  } catch (error) {
    if (error instanceof PipelineError) return json({ error: error.message }, error.status);
    console.error("Guiltless label request failed.", error);
    return json({ error: "The Guiltless label service is unavailable." }, 503);
  }
}
