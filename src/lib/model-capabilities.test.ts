import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  attachmentSupported,
  capabilitiesFromOllamaShow,
  capabilitiesFromOpenRouterModel,
  DEFAULT_CAPABILITIES,
  unsupportedReason,
} from "@/lib/model-capabilities";

describe("capabilitiesFromOpenRouterModel", () => {
  it("detects image and audio from input_modalities (Inkling-shaped)", () => {
    const caps = capabilitiesFromOpenRouterModel({
      id: "thinkingmachines/inkling",
      architecture: { input_modalities: ["text", "image", "audio"] },
      supported_parameters: ["tools"],
      context_length: 1_048_576,
    });
    assert.equal(caps.vision, true);
    assert.equal(caps.audio, true);
    assert.equal(caps.tools, true);
    assert.equal(caps.contextTokens, 1_048_576);
  });

  it("defaults audio/vision off when modalities are missing", () => {
    const caps = capabilitiesFromOpenRouterModel({
      id: "some/text-only",
      architecture: { input_modalities: ["text"] },
    });
    assert.equal(caps.vision, false);
    assert.equal(caps.audio, false);
  });
});

describe("capabilitiesFromOllamaShow", () => {
  it("sets audio only when Ollama reports the capability", () => {
    assert.equal(capabilitiesFromOllamaShow({ capabilities: ["completion"] }).audio, false);
    assert.equal(
      capabilitiesFromOllamaShow({ capabilities: ["completion", "audio"] }).audio,
      true,
    );
  });
});

describe("attachmentSupported", () => {
  it("gates image and audio on capabilities", () => {
    assert.equal(attachmentSupported("image", DEFAULT_CAPABILITIES), false);
    assert.equal(attachmentSupported("audio", DEFAULT_CAPABILITIES), false);
    assert.equal(attachmentSupported("pdf", DEFAULT_CAPABILITIES), true);
    assert.equal(attachmentSupported("code", DEFAULT_CAPABILITIES), true);

    const inkling = { ...DEFAULT_CAPABILITIES, vision: true, audio: true };
    assert.equal(attachmentSupported("image", inkling), true);
    assert.equal(attachmentSupported("audio", inkling), true);
  });

  it("explains unsupported audio clearly", () => {
    assert.match(
      unsupportedReason("audio", "openai/gpt-4o"),
      /Audio isn't supported by openai\/gpt-4o/,
    );
  });
});
