import { GoogleGenAI } from "@google/genai";
import type { ChatTurn, LlmClient, TokenUsage } from "./llm-client.js";

export class GeminiClient implements LlmClient {
  private readonly client: GoogleGenAI;
  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly maxOutputTokens: number,
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  async *streamReply(
    turns: ChatTurn[],
    signal?: AbortSignal,
    onUsage?: (usage: TokenUsage) => void,
  ): AsyncIterable<string> {
    const stream = await this.client.models.generateContentStream({
      model: this.model,
      contents: turns.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: turn.content }],
      })),
      config: { maxOutputTokens: this.maxOutputTokens, abortSignal: signal },
    });
    for await (const chunk of stream) {
      if (chunk.usageMetadata) {
        onUsage?.({
          inputTokens: chunk.usageMetadata.promptTokenCount,
          outputTokens: chunk.usageMetadata.candidatesTokenCount,
          totalTokens: chunk.usageMetadata.totalTokenCount,
        });
      }
      if (
        chunk.promptFeedback?.blockReason ||
        chunk.candidates?.some(
          (candidate) =>
            candidate.finishReason === "SAFETY" ||
            candidate.finishReason === "RECITATION" ||
            candidate.finishReason === "BLOCKLIST" ||
            candidate.finishReason === "PROHIBITED_CONTENT",
        )
      )
        throw new LlmError("blocked");
      if (chunk.text) yield chunk.text;
    }
  }
}
export class LlmError extends Error {
  constructor(public readonly code: "blocked" | "empty") {
    super(code);
  }
}
