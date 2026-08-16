// ─────────────────────────────────────────────────────────────────────────────
//  Chat API — server-side gateway between the browser and the AI provider.
//
//  Supports OpenRouter (cloud), Ollama (local), and a custom OpenAI-compatible
//  URL. The client consumes a text or NDJSON stream and doesn't care which
//  provider produced it.
// ─────────────────────────────────────────────────────────────────────────────

import {
  createAiClient,
  UpstreamHttpError,
  type ChatCompletionChunk,
  type ChatCompletionDelta,
  type ChatMessage,
  type ToolCall,
} from "@/lib/ai-client";
import {
  createToolCallAccumulator,
  MEMORY_TOOL_DEFINITION,
  toWireToolCall,
  type CompletedToolCall,
} from "@/lib/memory-tools";
import { WEB_SEARCH_TOOL_DEFINITION } from "@/lib/web-search";
import type { ChatToolName } from "@/lib/types";
import type { ChatToolDefinition } from "@/lib/ai-client";
import {
  buildOpenRouterReasoning,
  hermesReasoningSystemDirective,
  openRouterZdrProvider,
  shouldStreamReasoning,
} from "@/lib/openrouter";
import {
  DEFAULT_OLLAMA_BASE_URL,
  normalizeOllamaBaseUrl,
  parseCustomBaseUrl,
  resolveProvider,
} from "@/lib/providers";
import {
  createPlainReasoningSplitter,
  createThinkingTagSplitter,
  extractReasoningText,
  reconcileReasoningAndContent,
} from "@/lib/reasoning";
import {
  applyPromptCache,
  parseCacheUsage,
  shouldEnablePromptCache,
} from "@/lib/prompt-cache";
import type { ModelProvider, PromptCachingSettings, ReasoningSettings } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const DEFAULT_MODEL = process.env.DEFAULT_MODEL ?? "x-ai/grok-4.3";
const DEFAULT_OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "";
const DEFAULT_CUSTOM_MODEL = process.env.CUSTOM_MODEL ?? "";
const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";
const SITE_NAME = process.env.NEXT_PUBLIC_SITE_NAME ?? "Open AI Chat UI";

type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

type ApiChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | ContentPart[] | null;
  reasoning?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
};

type ChatRequest = {
  messages: ApiChatMessage[];
  provider?: ModelProvider;
  model?: string;
  systemPrompt?: string;
  /** Dynamic memory list — injected as a user message, not in system. */
  memoryContext?: string;
  /** Character-card post-history instructions — appended after chat messages. */
  postHistoryInstructions?: string;
  apiKey?: string;
  ollamaBaseUrl?: string;
  customBaseUrl?: string;
  customApiKey?: string;
  reasoning?: ReasoningSettings;
  /** @deprecated Prefer `enabledTools`. Kept for older clients. */
  memoryEnabled?: boolean;
  /** Tools the client will execute — server only attaches these definitions. */
  enabledTools?: ChatToolName[];
  promptCaching?: PromptCachingSettings;
  sessionId?: string;
  promptCachingMode?: import("@/lib/prompt-cache").PromptCachingMode;
  zdrOnly?: boolean;
};

const TOOL_DEFINITIONS: Record<ChatToolName, ChatToolDefinition> = {
  save_memory: MEMORY_TOOL_DEFINITION,
  web_search: WEB_SEARCH_TOOL_DEFINITION,
};

function resolveEnabledTools(body: ChatRequest): ChatToolDefinition[] {
  if (Array.isArray(body.enabledTools)) {
    const seen = new Set<ChatToolName>();
    const tools: ChatToolDefinition[] = [];
    for (const name of body.enabledTools) {
      if (name !== "save_memory" && name !== "web_search") continue;
      if (seen.has(name)) continue;
      seen.add(name);
      tools.push(TOOL_DEFINITIONS[name]);
    }
    return tools;
  }
  // Legacy: memoryEnabled alone meant "attach save_memory".
  if (body.memoryEnabled) return [MEMORY_TOOL_DEFINITION];
  return [];
}

type StreamPart = "content" | "reasoning";

const textEncoder = new TextEncoder();

function encodePart(part: StreamPart, text: string): Uint8Array {
  return textEncoder.encode(`${JSON.stringify({ p: part, t: text })}\n`);
}

function encodeUsage(cached: number, written: number, prompt: number): Uint8Array {
  return textEncoder.encode(
    `${JSON.stringify({ p: "usage", prompt, cached, written })}\n`,
  );
}

function encodeToolCalls(calls: CompletedToolCall[]): Uint8Array[] {
  return calls.map((call) =>
    textEncoder.encode(`${JSON.stringify(toWireToolCall(call))}\n`),
  );
}

function toUpstreamMessage(message: ApiChatMessage): ChatMessage {
  const base: ChatMessage = {
    role: message.role,
    content: message.content ?? null,
  };
  if (message.tool_calls?.length) base.tool_calls = message.tool_calls;
  if (message.tool_call_id) base.tool_call_id = message.tool_call_id;
  return base;
}

function assembleUpstreamMessages(
  systemPrompt: string | undefined,
  memoryContext: string | undefined,
  messages: ApiChatMessage[],
  postHistoryInstructions?: string,
): ChatMessage[] {
  const upstream: ChatMessage[] = [];
  if (systemPrompt) upstream.push({ role: "system", content: systemPrompt });
  if (memoryContext) upstream.push({ role: "user", content: memoryContext });
  upstream.push(...messages.map(toUpstreamMessage));
  const phi = postHistoryInstructions?.trim();
  if (phi) upstream.push({ role: "system", content: phi });
  return upstream;
}

function extractDeltaReasoning(delta: ChatCompletionDelta | undefined | null): string {
  if (!delta) return "";
  if (delta.thinking) return delta.thinking;
  return extractReasoningText(delta);
}

function hasDedicatedReasoning(delta: ChatCompletionDelta | undefined | null): boolean {
  if (!delta) return false;
  if (delta.thinking) return true;
  if (delta.reasoning || delta.reasoning_content) return true;
  return Boolean(delta.reasoning_details?.length);
}

function withReasoningSystemPrompt(
  messages: ChatMessage[],
  model: string,
  reasoning?: ReasoningSettings,
): ChatMessage[] {
  if (!reasoning?.enabled) return messages;

  const directive = hermesReasoningSystemDirective(model);
  if (!directive) return messages;

  const systemIdx = messages.findIndex((m) => m.role === "system");
  if (systemIdx >= 0) {
    const existing = messages[systemIdx];
    const content =
      typeof existing.content === "string" ? existing.content.trim() : "";
    return messages.map((m, i) =>
      i === systemIdx
        ? {
            ...m,
            content: content ? `${content}\n\n${directive}` : directive,
          }
        : m,
    );
  }

  return [{ role: "system", content: directive }, ...messages];
}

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

function resolveModel(provider: ModelProvider, model?: string): string {
  const trimmed = model?.trim() ?? "";
  if (trimmed) return trimmed;
  if (provider === "ollama") return DEFAULT_OLLAMA_MODEL;
  if (provider === "custom") return DEFAULT_CUSTOM_MODEL;
  return DEFAULT_MODEL;
}

function upstreamErrorResponse(err: unknown, providerLabel: string): Response {
  if (err instanceof UpstreamHttpError) {
    const status =
      err.status >= 400 && err.status < 600 ? err.status : 502;
    return new Response(`${providerLabel}: ${err.message}`, { status });
  }
  const message = err instanceof Error ? err.message : "Unknown upstream error.";
  return new Response(`${providerLabel}: ${message}`, { status: 502 });
}

export async function POST(req: Request) {
  let body: ChatRequest;
  try {
    body = (await req.json()) as ChatRequest;
  } catch {
    return new Response("Invalid JSON body.", { status: 400 });
  }

  const {
    messages,
    model,
    systemPrompt,
    memoryContext,
    postHistoryInstructions,
    apiKey,
    ollamaBaseUrl,
    customBaseUrl,
    customApiKey,
    reasoning,
    provider: providerInput,
    promptCaching,
    sessionId,
    promptCachingMode,
    zdrOnly,
  } = body;
  const provider = resolveProvider(providerInput);
  const tools = resolveEnabledTools(body);
  const toolsEnabled = tools.length > 0;
  const promptCachingEnabled = shouldEnablePromptCache(provider, promptCaching);

  if (!Array.isArray(messages) || messages.length === 0) {
    return new Response("`messages` must be a non-empty array.", { status: 400 });
  }

  const fullMessages = assembleUpstreamMessages(
    systemPrompt,
    memoryContext,
    messages,
    postHistoryInstructions,
  );

  const resolvedModel = resolveModel(provider, model);

  const upstreamMessages = withReasoningSystemPrompt(
    fullMessages,
    resolvedModel,
    reasoning,
  );

  const streamReasoning = shouldStreamReasoning(reasoning);
  const useNdjson = streamReasoning || toolsEnabled || promptCachingEnabled;
  const showReasoningInStream = Boolean(reasoning?.showInResponse);
  const toolParams = toolsEnabled
    ? { tools, tool_choice: "auto" as const }
    : {};

  const promptCacheParams = applyPromptCache({
    provider,
    model: resolvedModel,
    messages: upstreamMessages,
    settings: promptCaching,
    sessionId,
    tools: toolsEnabled ? tools : undefined,
    cachingMode: promptCachingMode,
  });
  const cachedUpstreamMessages = promptCacheParams?.messages ?? upstreamMessages;
  const upstreamAbort = new AbortController();
  const onClientAbort = () => upstreamAbort.abort();
  if (req.signal.aborted) upstreamAbort.abort();
  else req.signal.addEventListener("abort", onClientAbort, { once: true });

  const streamSignal = { signal: upstreamAbort.signal };
  let upstream: AsyncGenerator<ChatCompletionChunk>;

  if (provider === "ollama") {
    const baseUrl = normalizeOllamaBaseUrl(
      ollamaBaseUrl?.trim() || process.env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE_URL,
    );

    if (!resolvedModel) {
      return new Response(
        "No Ollama model selected. Choose one in Model providers settings.",
        { status: 400 },
      );
    }

    const client = createOllamaClient(baseUrl);

    try {
      // Await the HTTP handshake so 4xx/5xx become a Response, not a mid-stream pipe error.
      upstream = await client.stream(
        {
          model: resolvedModel,
          messages: upstreamMessages,
          ...(reasoning?.enabled ? { think: true } : {}),
          ...toolParams,
        },
        streamSignal,
      );
    } catch (err) {
      return upstreamErrorResponse(err, "Ollama error");
    }
  } else if (provider === "custom") {
    if (!resolvedModel) {
      return new Response(
        "No custom model selected. Choose one in Model providers settings.",
        { status: 400 },
      );
    }

    const rawUrl = customBaseUrl?.trim() || process.env.CUSTOM_BASE_URL || "";
    const resolvedCustomKey =
      customApiKey?.trim() || process.env.CUSTOM_API_KEY || "";

    let client: ReturnType<typeof createCustomClient>;
    try {
      client = createCustomClient(rawUrl, resolvedCustomKey);
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Invalid custom provider URL.";
      return new Response(message, { status: 400 });
    }

    try {
      upstream = await client.stream(
        {
          model: resolvedModel,
          messages: upstreamMessages,
          ...toolParams,
        },
        streamSignal,
      );
    } catch (err) {
      return upstreamErrorResponse(err, "Custom provider error");
    }
  } else {
    const resolvedKey = apiKey?.trim() || process.env.OPENROUTER_API_KEY;

    if (!resolvedKey) {
      return new Response(
        "No OpenRouter API key. Add one in Model providers or set OPENROUTER_API_KEY in .env.local.",
        { status: 500 },
      );
    }

    const client = createOpenRouterClient(resolvedKey);
    const reasoningParam = buildOpenRouterReasoning(reasoning, resolvedModel);

    try {
      upstream = await client.stream(
        {
          model: resolvedModel,
          messages: cachedUpstreamMessages,
          ...(reasoningParam ? { reasoning: reasoningParam } : {}),
          ...toolParams,
          ...(promptCacheParams?.cache_control
            ? { cache_control: promptCacheParams.cache_control }
            : {}),
          ...(promptCacheParams?.session_id
            ? { session_id: promptCacheParams.session_id }
            : {}),
          ...(promptCacheParams?.stream_options
            ? { stream_options: promptCacheParams.stream_options }
            : {}),
          ...openRouterZdrProvider(zdrOnly),
        },
        streamSignal,
      );
    } catch (err) {
      return upstreamErrorResponse(err, "OpenRouter error");
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const tagSplitter = streamReasoning ? createThinkingTagSplitter() : null;
      const plainSplitter = streamReasoning ? createPlainReasoningSplitter() : null;
      const toolCalls = toolsEnabled ? createToolCallAccumulator() : null;
      let sawDedicatedReasoning = false;
      let cacheUsage: ReturnType<typeof parseCacheUsage> = null;
      let streamClosed = false;

      const emitCacheUsage = () => {
        if (!promptCachingEnabled || !cacheUsage || !useNdjson || streamClosed) {
          return;
        }
        try {
          controller.enqueue(
            encodeUsage(
              cacheUsage.cachedTokens,
              cacheUsage.cacheWriteTokens,
              cacheUsage.promptTokens,
            ),
          );
        } catch {
          // Stream may already be closed.
        }
      };

      const closeStream = () => {
        if (streamClosed) return;
        // Emit usage while the stream is still open — emitCacheUsage bails
        // when streamClosed is already true.
        emitCacheUsage();
        streamClosed = true;
        try {
          controller.close();
        } catch {
          // Already closed.
        }
      };

      try {
        for await (const chunk of upstream) {
          if (upstreamAbort.signal.aborted) break;
          if (chunk.usage) {
            cacheUsage = parseCacheUsage(chunk.usage);
          }
          const choice = chunk.choices[0];
          const delta = choice?.delta;
          toolCalls?.push(delta?.tool_calls);

          let reasoningText = extractDeltaReasoning(delta);
          let contentText = delta?.content ?? "";

          if (hasDedicatedReasoning(delta)) sawDedicatedReasoning = true;

          if (tagSplitter && contentText) {
            const split = tagSplitter.push(contentText);
            if (split.reasoning) reasoningText += split.reasoning;
            contentText = split.content;
          }

          if (plainSplitter && contentText && !sawDedicatedReasoning) {
            const split = plainSplitter.push(contentText);
            if (split.reasoning) reasoningText += split.reasoning;
            contentText = split.content;
          }

          if (useNdjson) {
            if (reasoningText && showReasoningInStream) {
              controller.enqueue(encodePart("reasoning", reasoningText));
            }
            if (contentText) controller.enqueue(encodePart("content", contentText));
          } else if (contentText) {
            controller.enqueue(textEncoder.encode(contentText));
          }
        }

        if (tagSplitter) {
          const tail = tagSplitter.flush();
          let tailReasoning = tail.reasoning;
          let tailContent = tail.content;

          if (plainSplitter && tailContent && !sawDedicatedReasoning) {
            const split = plainSplitter.push(tailContent);
            if (split.reasoning) tailReasoning += split.reasoning;
            tailContent = split.content;
          }

          if (plainSplitter && !sawDedicatedReasoning) {
            const plainTail = plainSplitter.flush();
            if (plainTail.reasoning) tailReasoning += plainTail.reasoning;
            if (plainTail.content) tailContent += plainTail.content;
          } else if (!tailReasoning && tailContent) {
            const split = reconcileReasoningAndContent("", tailContent);
            tailReasoning = split.reasoning;
            tailContent = split.content;
          } else if (tailReasoning && !tailContent) {
            const split = reconcileReasoningAndContent(tailReasoning, "");
            tailReasoning = split.reasoning;
            tailContent = split.content;
          }

          if (tailReasoning && showReasoningInStream) {
            controller.enqueue(encodePart("reasoning", tailReasoning));
          }
          if (tailContent) controller.enqueue(encodePart("content", tailContent));
        }

        if (toolCalls) {
          for (const encoded of encodeToolCalls(toolCalls.flush())) {
            controller.enqueue(encoded);
          }
        }

        closeStream();
      } catch (err) {
        if ((err as Error).name === "AbortError" || upstreamAbort.signal.aborted) {
          closeStream();
          return;
        }
        streamClosed = true;
        controller.error(err);
      }
    },
    cancel() {
      upstreamAbort.abort();
      req.signal.removeEventListener("abort", onClientAbort);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": useNdjson
        ? "application/x-ndjson; charset=utf-8"
        : "text/plain; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "X-Accel-Buffering": "no",
    },
  });
}
