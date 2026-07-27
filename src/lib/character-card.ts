// ─────────────────────────────────────────────────────────────────────────────
// character-card — parse SillyTavern / TavernAI character cards (V1–V3).
//
// PNG cards embed Base64 JSON in tEXt/zTXt chunks (`ccv3` preferred, else
// `chara`). JSON files are accepted as V1 (flat) or V2/V3 (spec + data).
// No npm deps — walk PNG chunks ourselves. Lorebooks / CHARX are ignored.
// ─────────────────────────────────────────────────────────────────────────────

import type { CharacterCardData } from "@/lib/types";

export type NormalizedCharacterCard = {
  spec: "chara_card_v2" | "chara_card_v3";
  specVersion: string;
  data: CharacterCardData;
};

export type ParseCharacterCardResult = {
  card: NormalizedCharacterCard;
  /** Raw PNG bytes as a data URL when the source was an image. */
  avatarDataUrl?: string;
};

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10] as const;

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

function asExtensions(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function emptyData(): CharacterCardData {
  return {
    name: "",
    description: "",
    personality: "",
    scenario: "",
    first_mes: "",
    mes_example: "",
    system_prompt: "",
    post_history_instructions: "",
    alternate_greetings: [],
    creator_notes: "",
    tags: [],
    creator: "",
    character_version: "",
    extensions: {},
  };
}

function readDataFields(raw: Record<string, unknown>): CharacterCardData {
  const data = emptyData();
  data.name = asString(raw.name);
  data.description = asString(raw.description);
  data.personality = asString(raw.personality);
  data.scenario = asString(raw.scenario);
  data.first_mes = asString(raw.first_mes);
  data.mes_example = asString(raw.mes_example);
  data.system_prompt = asString(raw.system_prompt);
  data.post_history_instructions = asString(raw.post_history_instructions);
  data.alternate_greetings = asStringArray(raw.alternate_greetings);
  data.creator_notes = asString(raw.creator_notes);
  data.tags = asStringArray(raw.tags);
  data.creator = asString(raw.creator);
  data.character_version = asString(raw.character_version);
  data.extensions = asExtensions(raw.extensions);
  const nickname = asString(raw.nickname).trim();
  if (nickname) data.nickname = nickname;
  return data;
}

/** Normalize V1 / V2 / V3 JSON into a single internal shape. */
export function normalizeCharacterCardJson(raw: unknown): NormalizedCharacterCard {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Character card JSON must be an object.");
  }
  const obj = raw as Record<string, unknown>;
  const spec = asString(obj.spec);

  if (spec === "chara_card_v3" || spec === "chara_card_v2") {
    const dataObj = obj.data;
    if (!dataObj || typeof dataObj !== "object" || Array.isArray(dataObj)) {
      throw new Error("Character card is missing a data object.");
    }
    return {
      spec,
      specVersion: asString(obj.spec_version) || (spec === "chara_card_v3" ? "3.0" : "2.0"),
      data: readDataFields(dataObj as Record<string, unknown>),
    };
  }

  // V1 flat card (no spec field) — or unknown envelope with V1-ish fields.
  if ("name" in obj || "description" in obj || "first_mes" in obj) {
    return {
      spec: "chara_card_v2",
      specVersion: "2.0",
      data: readDataFields(obj),
    };
  }

  throw new Error("Unrecognized character card format.");
}

function decodeBase64Utf8(base64: string): string {
  const cleaned = base64.replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== "undefined") {
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);
    const stream = new Blob([copy])
      .stream()
      .pipeThrough(new DecompressionStream("deflate"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  // Node test / older runtimes
  const { inflateSync } = await import("node:zlib");
  return new Uint8Array(inflateSync(data));
}

type TextChunk = { keyword: string; text: string };

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIG[i]) return false;
  }
  return true;
}

async function extractPngTextChunks(bytes: Uint8Array): Promise<TextChunk[]> {
  if (!isPng(bytes)) throw new Error("Not a PNG file.");

  const chunks: TextChunk[] = [];
  let offset = 8;

  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!,
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) break;

    if (type === "tEXt" || type === "zTXt") {
      const data = bytes.subarray(dataStart, dataEnd);
      let nullIdx = -1;
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 0) {
          nullIdx = i;
          break;
        }
      }
      if (nullIdx >= 0) {
        const keyword = new TextDecoder("latin1").decode(data.subarray(0, nullIdx));
        if (type === "tEXt") {
          const text = new TextDecoder("latin1").decode(data.subarray(nullIdx + 1));
          chunks.push({ keyword, text });
        } else {
          // zTXt: compression method byte (0 = deflate) then zlib data
          const method = data[nullIdx + 1];
          if (method === 0) {
            const compressed = data.subarray(nullIdx + 2);
            const inflated = await inflateZlib(compressed);
            const text = new TextDecoder("latin1").decode(inflated);
            chunks.push({ keyword, text });
          }
        }
      }
    }

    if (type === "IEND") break;
    offset = dataEnd + 4;
  }

  return chunks;
}

function cardFromTextChunks(chunks: TextChunk[]): NormalizedCharacterCard {
  const byKey = new Map(chunks.map((c) => [c.keyword.toLowerCase(), c.text]));
  const ccv3 = byKey.get("ccv3");
  const chara = byKey.get("chara");
  const payload = ccv3 ?? chara;
  if (!payload) {
    throw new Error("PNG has no character card metadata (missing ccv3/chara chunk).");
  }
  let jsonText: string;
  try {
    jsonText = decodeBase64Utf8(payload);
  } catch {
    throw new Error("Character card metadata is not valid Base64.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error("Character card metadata is not valid JSON.");
  }
  return normalizeCharacterCardJson(parsed);
}

function bytesToPngDataUrl(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

/** Parse a character card from a File (PNG or JSON). */
export async function parseCharacterCardFile(file: File): Promise<ParseCharacterCardResult> {
  const name = file.name.toLowerCase();
  const buffer = new Uint8Array(await file.arrayBuffer());

  if (name.endsWith(".json") || file.type === "application/json" || file.type === "text/json") {
    const text = new TextDecoder("utf-8").decode(buffer);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error("File is not valid JSON.");
    }
    return { card: normalizeCharacterCardJson(parsed) };
  }

  if (
    name.endsWith(".png") ||
    file.type === "image/png" ||
    isPng(buffer)
  ) {
    const chunks = await extractPngTextChunks(buffer);
    return {
      card: cardFromTextChunks(chunks),
      avatarDataUrl: bytesToPngDataUrl(buffer),
    };
  }

  // Try JSON text, then PNG
  try {
    const text = new TextDecoder("utf-8").decode(buffer);
    const parsed = JSON.parse(text);
    return { card: normalizeCharacterCardJson(parsed) };
  } catch {
    /* fall through */
  }

  if (isPng(buffer)) {
    const chunks = await extractPngTextChunks(buffer);
    return {
      card: cardFromTextChunks(chunks),
      avatarDataUrl: bytesToPngDataUrl(buffer),
    };
  }

  throw new Error("Unsupported file. Import a .png character card or .json export.");
}

/** Display name for UI and {{char}} (nickname wins when set). */
export function characterDisplayName(data: CharacterCardData): string {
  const nick = data.nickname?.trim();
  if (nick) return nick;
  return data.name.trim() || "Character";
}
