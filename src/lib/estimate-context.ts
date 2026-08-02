// ─────────────────────────────────────────────────────────────────────────────
// estimate-context — approximate token usage for the chat context window meter.
// Mirrors the upstream wire shape: stable system + optional memoryContext user
// message + conversation messages + draft. Assistant reasoning is UI-only and
// is not counted. Uses a chars/4 heuristic; images/audio get fixed allowances
// (or duration-based for audio when known).
// ─────────────────────────────────────────────────────────────────────────────

import { buildApiContent, type ContentPart } from "@/lib/build-api-content";
import type { Message, MessageAttachment } from "@/lib/types";

const CHARS_PER_TOKEN = 4;
const MESSAGE_OVERHEAD_TOKENS = 4;
const IMAGE_TOKEN_ALLOWANCE = 768;
/** Fallback when duration is unknown — ~1 minute at ~32 tok/s. */
const AUDIO_TOKEN_ALLOWANCE = 2048;
/** Common multimodal billing heuristic (~32 tokens per second of audio). */
const AUDIO_TOKENS_PER_SECOND = 32;

export function formatTokenCount(n: number): string {
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return m >= 10 ? `${Math.round(m)}M` : `${m.toFixed(1).replace(/\.0$/, "")}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return k >= 100 ? `${Math.round(k)}k` : `${k.toFixed(1).replace(/\.0$/, "")}k`;
  }
  return String(n);
}

function textTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

function audioTokensForAttachment(att: MessageAttachment): number {
  if (att.durationMs != null && att.durationMs > 0) {
    return Math.max(
      AUDIO_TOKENS_PER_SECOND,
      Math.ceil((att.durationMs / 1000) * AUDIO_TOKENS_PER_SECOND),
    );
  }
  return AUDIO_TOKEN_ALLOWANCE;
}

function countContentParts(
  content: string | ContentPart[],
  attachments: MessageAttachment[] = [],
): {
  text: number;
  images: number;
  audio: number;
} {
  if (typeof content === "string") {
    return { text: textTokens(content), images: 0, audio: 0 };
  }

  let text = 0;
  let images = 0;
  let audioParts = 0;
  for (const part of content) {
    if (part.type === "text") {
      text += textTokens(part.text);
    } else if (part.type === "image_url") {
      images += 1;
    } else if (part.type === "input_audio") {
      audioParts += 1;
    }
  }

  // Prefer duration-based estimates from attachments when available.
  let audio = 0;
  if (audioParts > 0) {
    const audioAtts = attachments.filter((a) => a.kind === "audio" && a.dataUrl);
    if (audioAtts.length === audioParts) {
      audio = audioAtts.reduce((sum, att) => sum + audioTokensForAttachment(att), 0);
    } else {
      audio = audioParts * AUDIO_TOKEN_ALLOWANCE;
    }
  }

  return { text, images, audio };
}

function messageToApiContent(m: Message): string | ContentPart[] {
  if (m.role === "user" && m.attachments?.length) {
    return buildApiContent(m.content, m.attachments);
  }
  return m.content;
}

function countMessage(m: Message): { text: number; images: number; audio: number } {
  const content = countContentParts(messageToApiContent(m), m.attachments);
  // Reasoning is UI-only — never sent upstream (see toApiMessage / toUpstreamMessage).
  return {
    text: content.text + MESSAGE_OVERHEAD_TOKENS,
    images: content.images,
    audio: content.audio,
  };
}

function countPromptText(text: string | undefined): number {
  const trimmed = text?.trim();
  if (!trimmed) return 0;
  return textTokens(trimmed) + MESSAGE_OVERHEAD_TOKENS;
}

function countDraft(
  draftText?: string,
  draftAttachments?: MessageAttachment[],
): { text: number; images: number; audio: number } {
  const trimmed = draftText?.trim() ?? "";
  const hasAttachments = (draftAttachments?.length ?? 0) > 0;
  if (!trimmed && !hasAttachments) {
    return { text: 0, images: 0, audio: 0 };
  }

  const content = countContentParts(
    buildApiContent(trimmed, draftAttachments ?? []),
    draftAttachments ?? [],
  );
  return {
    text: content.text + MESSAGE_OVERHEAD_TOKENS,
    images: content.images,
    audio: content.audio,
  };
}

export type ContextTokenBreakdown = {
  system: number;
  /** Injected memory user message (not part of the system role). */
  memory: number;
  /** Character-card post-history instructions (trailing system message). */
  postHistory: number;
  messages: number;
  draft: number;
  images: number;
  audio: number;
  total: number;
};

export function estimateContextBreakdown(input: {
  systemPrompt?: string;
  memoryContext?: string;
  postHistoryInstructions?: string;
  messages: Message[];
  draftText?: string;
  draftAttachments?: MessageAttachment[];
}): ContextTokenBreakdown {
  const system = countPromptText(input.systemPrompt);
  const memory = countPromptText(input.memoryContext);
  const postHistory = countPromptText(input.postHistoryInstructions);

  let messagesText = 0;
  let images = 0;
  let audio = 0;
  for (const m of input.messages) {
    const counted = countMessage(m);
    messagesText += counted.text;
    images += counted.images;
    audio += counted.audio;
  }

  const draft = countDraft(input.draftText, input.draftAttachments);
  images += draft.images;
  audio += draft.audio;

  const imageTokens = images * IMAGE_TOKEN_ALLOWANCE;

  const total =
    system +
    memory +
    postHistory +
    messagesText +
    draft.text +
    imageTokens +
    audio;

  return {
    system,
    memory,
    postHistory,
    messages: messagesText,
    draft: draft.text,
    images: imageTokens,
    audio,
    total,
  };
}

export function estimateContextTokens(input: {
  systemPrompt?: string;
  memoryContext?: string;
  postHistoryInstructions?: string;
  messages: Message[];
  draftText?: string;
  draftAttachments?: MessageAttachment[];
}): number {
  return estimateContextBreakdown(input).total;
}
