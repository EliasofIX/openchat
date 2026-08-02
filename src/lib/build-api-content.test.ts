import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  audioFormatFromAttachment,
  buildApiContent,
} from "@/lib/build-api-content";
import type { MessageAttachment } from "@/lib/types";

describe("buildApiContent", () => {
  it("returns plain text when there are no media attachments", () => {
    const content = buildApiContent("Hello", [
      {
        id: "1",
        kind: "code",
        name: "a.ts",
        mimeType: "text/typescript",
        textContent: "const x = 1;",
      },
    ]);
    assert.equal(typeof content, "string");
    assert.match(String(content), /Attached file: a\.ts/);
  });

  it("emits image_url parts for images", () => {
    const content = buildApiContent("Describe", [
      {
        id: "1",
        kind: "image",
        name: "cat.jpg",
        mimeType: "image/jpeg",
        dataUrl: "data:image/jpeg;base64,abc",
      },
    ]);
    assert.ok(Array.isArray(content));
    assert.deepEqual(content, [
      { type: "text", text: "Describe" },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,abc" } },
    ]);
  });

  it("emits input_audio with raw base64 and format (not a data URL)", () => {
    const content = buildApiContent("Transcribe this", [
      {
        id: "1",
        kind: "audio",
        name: "clip.wav",
        mimeType: "audio/wav",
        dataUrl: "data:audio/wav;base64,UklGRiQA",
      },
    ]);
    assert.ok(Array.isArray(content));
    assert.deepEqual(content, [
      { type: "text", text: "Transcribe this" },
      {
        type: "input_audio",
        input_audio: { data: "UklGRiQA", format: "wav" },
      },
    ]);
  });

  it("maps mpeg mime and mp3 extension to mp3 format", () => {
    const att: MessageAttachment = {
      id: "1",
      kind: "audio",
      name: "voice.mp3",
      mimeType: "audio/mpeg",
      dataUrl: "data:audio/mpeg;base64,AAA",
    };
    assert.equal(audioFormatFromAttachment(att), "mp3");

    const content = buildApiContent("", [att]);
    assert.ok(Array.isArray(content));
    assert.equal(content[0]?.type, "input_audio");
    if (content[0]?.type === "input_audio") {
      assert.equal(content[0].input_audio.format, "mp3");
      assert.equal(content[0].input_audio.data, "AAA");
    }
  });

  it("combines text, image, and audio in one request", () => {
    const content = buildApiContent("Look and listen", [
      {
        id: "1",
        kind: "image",
        name: "a.png",
        mimeType: "image/png",
        dataUrl: "data:image/png;base64,img",
      },
      {
        id: "2",
        kind: "audio",
        name: "b.m4a",
        mimeType: "audio/mp4",
        dataUrl: "data:audio/mp4;base64,aud",
      },
    ]);
    assert.ok(Array.isArray(content));
    assert.equal(content.length, 3);
    assert.equal(content[0]?.type, "text");
    assert.equal(content[1]?.type, "image_url");
    assert.equal(content[2]?.type, "input_audio");
    if (content[2]?.type === "input_audio") {
      assert.equal(content[2].input_audio.format, "m4a");
    }
  });
});
