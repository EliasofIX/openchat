import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateContextBreakdown } from "@/lib/estimate-context";
import type { Message } from "@/lib/types";

describe("estimateContextBreakdown", () => {
  it("does not count assistant reasoning (UI-only)", () => {
    const withReasoning: Message[] = [
      {
        id: "a1",
        role: "assistant",
        content: "Hello",
        reasoning: "x".repeat(4000),
        createdAt: 1,
      },
    ];
    const withoutReasoning: Message[] = [
      {
        id: "a1",
        role: "assistant",
        content: "Hello",
        createdAt: 1,
      },
    ];

    const a = estimateContextBreakdown({ messages: withReasoning });
    const b = estimateContextBreakdown({ messages: withoutReasoning });
    assert.equal(a.messages, b.messages);
    assert.equal(a.total, b.total);
  });

  it("counts memoryContext separately from system", () => {
    const systemPrompt = "You are helpful.";
    const memoryContext = "The following are things you should remember:\n\n- Likes tea";

    const breakdown = estimateContextBreakdown({
      systemPrompt,
      memoryContext,
      messages: [],
    });

    assert.ok(breakdown.system > 0);
    assert.ok(breakdown.memory > 0);
    assert.equal(breakdown.postHistory, 0);
    assert.equal(breakdown.total, breakdown.system + breakdown.memory);
  });

  it("counts postHistoryInstructions", () => {
    const breakdown = estimateContextBreakdown({
      systemPrompt: "Hi",
      postHistoryInstructions: "Stay in character.",
      messages: [],
    });
    assert.ok(breakdown.postHistory > 0);
    assert.equal(
      breakdown.total,
      breakdown.system + breakdown.postHistory,
    );
  });

  it("ignores empty memoryContext", () => {
    const breakdown = estimateContextBreakdown({
      systemPrompt: "Hi",
      memoryContext: "   ",
      messages: [],
    });
    assert.equal(breakdown.memory, 0);
  });

  it("estimates audio tokens from duration when available", () => {
    const messages: Message[] = [
      {
        id: "u1",
        role: "user",
        content: "Listen",
        attachments: [
          {
            id: "a1",
            kind: "audio",
            name: "clip.wav",
            mimeType: "audio/wav",
            dataUrl: "data:audio/wav;base64,UklGRiQA",
            durationMs: 10_000,
          },
        ],
        createdAt: 1,
      },
    ];
    const breakdown = estimateContextBreakdown({ messages });
    // 10s * 32 tok/s = 320
    assert.equal(breakdown.audio, 320);
    assert.ok(breakdown.total >= breakdown.audio + breakdown.messages);
  });
});
