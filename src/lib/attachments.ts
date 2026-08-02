import type { AttachmentKind, MessageAttachment } from "./types";
import { putBlob } from "./attachment-store";
import { MAX_PDF_TEXT_BYTES } from "./constants";

const CODE_EXTENSIONS = new Set([
  "js", "jsx", "ts", "tsx", "mjs", "cjs",
  "py", "rb", "go", "rs", "java", "kt", "swift",
  "c", "h", "cpp", "hpp", "cs", "php",
  "css", "scss", "less", "html", "htm", "vue", "svelte",
  "json", "yaml", "yml", "toml", "xml", "md", "txt",
  "sql", "sh", "bash", "zsh", "fish",
  "dockerfile", "makefile", "env", "gitignore",
  "r", "lua", "pl", "ex", "exs", "erl", "hs", "zig", "dart",
]);

const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const MAX_CODE_BYTES = 512 * 1024;
/** ~25 MB — keeps chat payloads manageable; longer clips should be compressed. */
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_ATTACHMENTS = 8;

/** Extension fallback when MIME is empty — avoid video containers (mp4/webm). */
const AUDIO_EXTENSIONS = new Set([
  "wav",
  "mp3",
  "mpeg",
  "mpga",
  "m4a",
  "ogg",
  "oga",
  "flac",
  "aac",
  "aiff",
  "aif",
]);

export const ACCEPTED_FILE_TYPES =
  "image/*,audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac,.aiff,.aif,.pdf,text/*,.js,.jsx,.ts,.tsx,.mjs,.cjs,.py,.rb,.go,.rs,.java,.kt,.swift,.c,.h,.cpp,.hpp,.cs,.php,.css,.scss,.less,.html,.htm,.vue,.svelte,.json,.yaml,.yml,.toml,.xml,.md,.txt,.sql,.sh,.bash,.zsh,.dockerfile,.env,.gitignore,.r,.lua,.pl,.ex,.exs,.erl,.hs,.zig,.dart";

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function extension(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  if (dot === -1) return "";
  return base.slice(dot + 1).toLowerCase();
}

function isAudioFile(file: File): boolean {
  if (file.type.startsWith("video/")) return false;
  if (file.type.startsWith("audio/")) return true;
  // Empty / generic MIME — trust audio-only extensions (not .mp4/.webm).
  return AUDIO_EXTENSIONS.has(extension(file.name));
}

export function detectAttachmentKind(file: File): AttachmentKind | null {
  if (file.type.startsWith("image/")) return "image";
  if (isAudioFile(file)) return "audio";
  if (file.type === "application/pdf" || extension(file.name) === "pdf") return "pdf";
  if (file.type.startsWith("text/")) return "code";
  if (CODE_EXTENSIONS.has(extension(file.name))) return "code";
  return null;
}

export function canAddMore(count: number): boolean {
  return count < MAX_ATTACHMENTS;
}

export async function readTextFile(file: File, maxBytes: number): Promise<string> {
  if (file.size > maxBytes) {
    throw new Error(`File is too large (max ${Math.round(maxBytes / 1024)} KB).`);
  }
  return file.text();
}

export async function compressImage(
  file: File,
  {
    maxWidth = 1920,
    maxHeight = 1920,
    quality = 0.82,
    maxBytes = 1_500_000,
  } = {},
): Promise<{ dataUrl: string; mimeType: string }> {
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error("Image is too large (max 20 MB).");
  }

  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxWidth / bitmap.width, maxHeight / bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process image.");

  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  let q = quality;
  let dataUrl = canvas.toDataURL("image/jpeg", q);

  while (dataUrl.length > maxBytes * 1.37 && q > 0.45) {
    q -= 0.08;
    dataUrl = canvas.toDataURL("image/jpeg", q);
  }

  return { dataUrl, mimeType: "image/jpeg" };
}

function capText(text: string, maxBytes: number): string {
  if (text.length <= maxBytes) return text;
  return `${text.slice(0, maxBytes)}\n\n[Truncated — text exceeded storage limit]`;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read audio file."));
    reader.readAsDataURL(file);
  });
}

function probeAudioDurationMs(dataUrl: string, timeoutMs = 2_500): Promise<number> {
  return new Promise((resolve, reject) => {
    const audio = new Audio();
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.onerror = null;
      audio.removeAttribute("src");
      audio.load();
      fn();
    };
    const timer = window.setTimeout(() => {
      finish(() => reject(new Error("Audio metadata timed out.")));
    }, timeoutMs);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      const duration = audio.duration;
      if (Number.isFinite(duration) && duration > 0) {
        finish(() => resolve(Math.round(duration * 1000)));
        return;
      }
      finish(() => reject(new Error("Unknown audio duration.")));
    };
    audio.onerror = () => {
      finish(() => reject(new Error("Could not read audio metadata.")));
    };
    audio.src = dataUrl;
  });
}

export async function readAudioFile(file: File): Promise<{
  dataUrl: string;
  mimeType: string;
  durationMs?: number;
}> {
  if (file.size > MAX_AUDIO_BYTES) {
    throw new Error("Audio is too large (max 25 MB).");
  }

  const dataUrl = await fileToDataUrl(file);
  const mimeType =
    file.type ||
    (extension(file.name) === "mp3" ? "audio/mpeg" : `audio/${extension(file.name) || "wav"}`);

  let durationMs: number | undefined;
  try {
    durationMs = await probeAudioDurationMs(dataUrl);
  } catch {
    /* optional — estimate-context falls back without it */
  }

  return { dataUrl, mimeType, durationMs };
}

export async function extractPdfText(file: File): Promise<string> {
  if (file.size > MAX_PDF_BYTES) {
    throw new Error("PDF is too large (max 10 MB).");
  }

  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const buffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buffer }).promise;
  const pages: string[] = [];

  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (text) pages.push(text);
  }

  const combined = pages.join("\n\n").trim();
  if (!combined) {
    throw new Error("No text found in PDF. Scanned PDFs may not be supported.");
  }
  return capText(combined, MAX_PDF_TEXT_BYTES);
}

export async function fileToAttachment(
  file: File,
  onCompressing?: () => void,
): Promise<MessageAttachment> {
  const kind = detectAttachmentKind(file);
  if (!kind) {
    throw new Error("Unsupported file type.");
  }

  const base = {
    id: makeId(),
    kind,
    name: file.name,
    mimeType: file.type || "application/octet-stream",
  };

  if (kind === "image") {
    onCompressing?.();
    const { dataUrl, mimeType } = await compressImage(file);
    const attachment = { ...base, mimeType, dataUrl };
    await putBlob(attachment.id, { dataUrl });
    return attachment;
  }

  if (kind === "audio") {
    const { dataUrl, mimeType, durationMs } = await readAudioFile(file);
    const attachment = { ...base, mimeType, dataUrl, durationMs };
    await putBlob(attachment.id, { dataUrl });
    return attachment;
  }

  if (kind === "pdf") {
    const textContent = await extractPdfText(file);
    const attachment = { ...base, textContent };
    await putBlob(attachment.id, { textContent });
    return attachment;
  }

  const textContent = await readTextFile(file, MAX_CODE_BYTES);
  const attachment = { ...base, textContent };
  await putBlob(attachment.id, { textContent });
  return attachment;
}

export function filesFromClipboard(
  clipboard: DataTransfer | null,
): File[] {
  if (!clipboard) return [];
  const files: File[] = [];
  for (const item of Array.from(clipboard.items)) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files;
}
