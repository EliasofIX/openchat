import { createAiClient } from "@/lib/ai-client";
import { openRouterZdrProvider } from "@/lib/openrouter";
import {
  DEFAULT_OLLAMA_BASE_URL,
  normalizeOllamaBaseUrl,
  parseCustomBaseUrl,
} from "@/lib/providers";
import type { ModelProvider } from "@/lib/types";

const DEFAULT_MODEL = process.env.DEFAULT_MODEL ?? "x-ai/grok-4.3";
const DEFAULT_TITLE_MODEL =
  process.env.DEFAULT_TITLE_MODEL ?? "google/gemini-2.0-flash-001";
const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "";
const DEFAULT_CUSTOM_MODEL = process.env.CUSTOM_MODEL ?? "";
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
const SITE_NAME = process.env.NEXT_PUBLIC_SITE_NAME ?? "Open AI Chat UI";

export type CompletionMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type CompletionOptions = {
  provider: ModelProvider;
  model?: string;
  messages: CompletionMessage[];
  apiKey?: string;
  ollamaBaseUrl?: string;
  customBaseUrl?: string;
  customApiKey?: string;
  /** When true, use DEFAULT_TITLE_MODEL instead of DEFAULT_MODEL for OpenRouter. */
  useTitleDefault?: boolean;
  zdrOnly?: boolean;
};

function createOpenRouterClient(apiKey: string) {
  return createAiClient({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
    headers: {
      "HTTP-Referer": SITE_URL,
      "X-Title": SITE_NAME,
    },
  });
}

function createOllamaClient(baseUrl: string) {
  return createAiClient({
    apiKey: "ollama",
    baseURL: `${normalizeOllamaBaseUrl(baseUrl)}/v1`,
  });
}

function createCustomClient(baseUrl: string, apiKey?: string) {
  return createAiClient({
    apiKey: apiKey?.trim() ?? "",
    baseURL: parseCustomBaseUrl(baseUrl),
  });
}

export async function completeChat(options: CompletionOptions): Promise<string> {
  const {
    provider,
    messages,
    apiKey,
    ollamaBaseUrl,
    customBaseUrl,
    customApiKey,
    useTitleDefault,
    zdrOnly,
  } = options;

  if (provider === "ollama") {
    const baseUrl = normalizeOllamaBaseUrl(
      ollamaBaseUrl?.trim() || process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL,
    );
    const resolvedModel = options.model?.trim() || DEFAULT_OLLAMA_MODEL;
    if (!resolvedModel) {
      throw new Error("No Ollama model selected for title generation.");
    }

    const client = createOllamaClient(baseUrl);
    const response = await client.complete({
      model: resolvedModel,
      messages,
    });
    return response.choices[0]?.message?.content?.trim() ?? "";
  }

  if (provider === "custom") {
    const resolvedModel = options.model?.trim() || DEFAULT_CUSTOM_MODEL;
    if (!resolvedModel) {
      throw new Error("No custom model selected for title generation.");
    }

    const client = createCustomClient(
      customBaseUrl?.trim() || process.env.CUSTOM_BASE_URL || "",
      customApiKey?.trim() || process.env.CUSTOM_API_KEY,
    );
    const response = await client.complete({
      model: resolvedModel,
      messages,
    });
    return response.choices[0]?.message?.content?.trim() ?? "";
  }

  const resolvedKey = apiKey?.trim() || process.env.OPENROUTER_API_KEY;
  if (!resolvedKey) {
    throw new Error(
      "No OpenRouter API key. Add one in Model providers or set OPENROUTER_API_KEY in .env.local.",
    );
  }

  const fallbackModel = useTitleDefault ? DEFAULT_TITLE_MODEL : DEFAULT_MODEL;
  const client = createOpenRouterClient(resolvedKey);
  const response = await client.complete({
    model: options.model?.trim() || fallbackModel,
    messages,
    ...openRouterZdrProvider(zdrOnly),
  });
  return response.choices[0]?.message?.content?.trim() ?? "";
}
