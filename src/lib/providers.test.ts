import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseCustomBaseUrl, resolveProvider } from "@/lib/providers";

describe("resolveProvider", () => {
  it("recognizes ollama and custom, defaults to openrouter", () => {
    assert.equal(resolveProvider("ollama"), "ollama");
    assert.equal(resolveProvider("custom"), "custom");
    assert.equal(resolveProvider("openrouter"), "openrouter");
    assert.equal(resolveProvider(undefined), "openrouter");
    assert.equal(resolveProvider("nope"), "openrouter");
  });
});

describe("parseCustomBaseUrl", () => {
  it("rejects empty and non-http schemes", () => {
    assert.throws(() => parseCustomBaseUrl(""), /required/);
    assert.throws(() => parseCustomBaseUrl("   "), /required/);
    assert.throws(() => parseCustomBaseUrl("ftp://example.com/v1"), /http or https/);
    assert.throws(() => parseCustomBaseUrl("javascript:alert(1)"), /invalid|http or https/);
  });

  it("strips trailing slashes and a pasted chat/completions path", () => {
    assert.equal(
      parseCustomBaseUrl("https://api.openai.com/v1/"),
      "https://api.openai.com/v1",
    );
    assert.equal(
      parseCustomBaseUrl("http://localhost:1234/v1/chat/completions"),
      "http://localhost:1234/v1",
    );
    assert.equal(
      parseCustomBaseUrl("http://127.0.0.1:8080/chat/completions/"),
      "http://127.0.0.1:8080",
    );
  });

  it("adds http:// when the scheme is missing", () => {
    assert.equal(parseCustomBaseUrl("localhost:1234/v1"), "http://localhost:1234/v1");
  });

  it("keeps host, port, and non-default path", () => {
    assert.equal(
      parseCustomBaseUrl("https://api.groq.com/openai/v1"),
      "https://api.groq.com/openai/v1",
    );
  });
});
