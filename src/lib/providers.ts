import type { ModelProvider, UserSettings } from "./types";

export const PROVIDER_LABELS: Record<ModelProvider, string> = {
  openrouter: "OpenRouter",
  ollama: "Ollama",
  custom: "Custom URL",
};

export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";

const CHAT_COMPLETIONS_SUFFIX = /\/chat\/completions$/i;

export function resolveProvider(value?: string): ModelProvider {
  if (value === "ollama") return "ollama";
  if (value === "custom") return "custom";
  return "openrouter";
}

export function normalizeOllamaBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "") || DEFAULT_OLLAMA_BASE_URL;
}

/**
 * Normalize an OpenAI-compatible root URL: http(s) only, strip trailing
 * slashes, and drop a pasted `/chat/completions` suffix. Bare hosts get `http://`.
 */
export function parseCustomBaseUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) {
    throw new Error(
      "Custom provider URL is required. Add one in Model providers settings.",
    );
  }

  let withProtocol: string;
  if (/^https?:\/\//i.test(trimmed)) {
    withProtocol = trimmed;
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    throw new Error("Custom provider URL must be http or https.");
  } else {
    withProtocol = `http://${trimmed}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error("Custom provider URL is invalid.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Custom provider URL must be http or https.");
  }
  if (!parsed.hostname) {
    throw new Error("Custom provider URL is invalid.");
  }

  let path = parsed.pathname.replace(/\/+$/, "");
  if (CHAT_COMPLETIONS_SUFFIX.test(path)) {
    path = path.replace(CHAT_COMPLETIONS_SUFFIX, "").replace(/\/+$/, "");
  }

  const origin = `${parsed.protocol}//${parsed.host}`;
  return path && path !== "/" ? `${origin}${path}` : origin;
}

export function getActiveModel(settings: UserSettings): string {
  if (settings.provider === "ollama") return settings.ollamaModel.trim();
  if (settings.provider === "custom") return settings.customModel.trim();
  return settings.model.trim();
}

export function getTitleModel(settings: UserSettings): string {
  return settings.titleGeneration.model.trim();
}

/** Model used for title generation — falls back to the active chat model. */
export function resolveTitleModel(settings: UserSettings): string {
  const configured = getTitleModel(settings);
  if (configured) return configured;
  return getActiveModel(settings);
}

export function getOpenRouterApiKey(settings: UserSettings): string {
  return settings.openRouterApiKey.trim();
}

export function getOllamaBaseUrl(settings: UserSettings): string {
  return normalizeOllamaBaseUrl(settings.ollamaBaseUrl);
}

export function getCustomApiKey(settings: UserSettings): string {
  return settings.customApiKey.trim();
}

export type OllamaModel = {
  name: string;
  size?: number;
  modifiedAt?: string;
};

export async function fetchOllamaModels(baseUrl: string): Promise<OllamaModel[]> {
  const res = await fetch(
    `/api/ollama/models?baseUrl=${encodeURIComponent(normalizeOllamaBaseUrl(baseUrl))}`,
  );
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(detail || `Failed to load models (${res.status})`);
  }
  const data = (await res.json()) as { models: OllamaModel[] };
  return data.models;
}

export async function fetchCustomModels(
  baseUrl: string,
  apiKey?: string,
): Promise<{ name: string }[]> {
  const res = await fetch("/api/custom/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      baseUrl: baseUrl.trim(),
      apiKey: apiKey?.trim() || undefined,
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(detail || `Failed to load models (${res.status})`);
  }
  const data = (await res.json()) as { models: { name: string }[] };
  return data.models;
}
