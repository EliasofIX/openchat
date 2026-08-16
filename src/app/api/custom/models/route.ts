import { parseCustomBaseUrl } from "@/lib/providers";

export const runtime = "nodejs";

type CustomModelsRequest = {
  baseUrl?: string;
  apiKey?: string;
};

type OpenAiModelsResponse = {
  data?: Array<{ id?: string; name?: string }>;
  models?: Array<{ id?: string; name?: string }>;
};

function modelName(entry: { id?: string; name?: string } | undefined): string | null {
  const value = entry?.id?.trim() || entry?.name?.trim() || "";
  return value || null;
}

export async function POST(req: Request) {
  let body: CustomModelsRequest;
  try {
    body = (await req.json()) as CustomModelsRequest;
  } catch {
    return new Response("Invalid JSON body.", { status: 400 });
  }

  let baseUrl: string;
  try {
    baseUrl = parseCustomBaseUrl(body.baseUrl?.trim() || process.env.CUSTOM_BASE_URL || "");
  } catch (err) {
    const message = err instanceof Error ? err.message : "Invalid custom provider URL.";
    return new Response(message, { status: 400 });
  }

  const apiKey = body.apiKey?.trim() || process.env.CUSTOM_API_KEY || "";
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let upstream: Response;
  try {
    upstream = await fetch(`${baseUrl}/models`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Connection failed.";
    return new Response(
      `Could not reach custom provider at ${baseUrl}. ${message}`,
      { status: 502 },
    );
  }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => "");
    return new Response(
      detail || `Custom provider returned ${upstream.status}.`,
      { status: upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502 },
    );
  }

  let data: OpenAiModelsResponse;
  try {
    data = (await upstream.json()) as OpenAiModelsResponse;
  } catch {
    return new Response("Invalid response from custom provider.", { status: 502 });
  }

  const entries = data.data ?? data.models ?? [];
  const names = new Set<string>();
  const models: { name: string }[] = [];
  for (const entry of entries) {
    const name = modelName(entry);
    if (!name || names.has(name)) continue;
    names.add(name);
    models.push({ name });
  }
  models.sort((a, b) => a.name.localeCompare(b.name));

  return Response.json({ models, baseUrl });
}
