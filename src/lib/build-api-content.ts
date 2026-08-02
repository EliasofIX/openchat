import type { MessageAttachment } from "./types";

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "input_audio"; input_audio: { data: string; format: string } };

const AUDIO_MIME_TO_FORMAT: Record<string, string> = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/mp4": "m4a",
  "audio/m4a": "m4a",
  "audio/x-m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/aac": "aac",
  "audio/webm": "webm",
  "audio/aiff": "aiff",
  "audio/x-aiff": "aiff",
};

const AUDIO_EXT_TO_FORMAT: Record<string, string> = {
  wav: "wav",
  mp3: "mp3",
  mpeg: "mp3",
  mpga: "mp3",
  m4a: "m4a",
  mp4: "m4a",
  ogg: "ogg",
  oga: "ogg",
  flac: "flac",
  aac: "aac",
  webm: "webm",
  aiff: "aiff",
  aif: "aiff",
};

export function audioFormatFromAttachment(att: MessageAttachment): string {
  const mime = (att.mimeType || "").toLowerCase();
  if (AUDIO_MIME_TO_FORMAT[mime]) return AUDIO_MIME_TO_FORMAT[mime];

  const ext = att.name.includes(".")
    ? (att.name.split(".").pop() ?? "").toLowerCase()
    : "";
  if (ext && AUDIO_EXT_TO_FORMAT[ext]) return AUDIO_EXT_TO_FORMAT[ext];

  if (mime.startsWith("audio/")) {
    const subtype = mime.slice("audio/".length).split(";")[0]?.trim();
    if (subtype) return subtype.replace(/^x-/, "");
  }
  return "wav";
}

function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export function buildApiContent(
  text: string,
  attachments: MessageAttachment[] = [],
): string | ContentPart[] {
  const textBlocks: string[] = [];
  const trimmed = text.trim();
  if (trimmed) textBlocks.push(trimmed);

  const mediaParts: ContentPart[] = [];

  for (const att of attachments) {
    if (att.kind === "image" && att.dataUrl) {
      mediaParts.push({ type: "image_url", image_url: { url: att.dataUrl } });
    } else if (att.kind === "audio" && att.dataUrl) {
      mediaParts.push({
        type: "input_audio",
        input_audio: {
          data: dataUrlToBase64(att.dataUrl),
          format: audioFormatFromAttachment(att),
        },
      });
    } else if (att.kind === "code" && att.textContent) {
      const ext = att.name.includes(".") ? att.name.split(".").pop() ?? "" : "";
      textBlocks.push(
        `[Attached file: ${att.name}]\n\`\`\`${ext}\n${att.textContent}\n\`\`\``,
      );
    } else if (att.kind === "pdf" && att.textContent) {
      textBlocks.push(`[Attached PDF: ${att.name}]\n\n${att.textContent}`);
    }
  }

  const combined = textBlocks.join("\n\n");
  const parts: ContentPart[] = [];

  if (combined) parts.push({ type: "text", text: combined });
  parts.push(...mediaParts);

  if (parts.length === 0) return "";
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts;
}
