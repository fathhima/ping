export type ChatTurn = { role: "user" | "assistant"; content: string };
export type TokenUsage = { inputTokens?: number; outputTokens?: number; totalTokens?: number };

export interface LlmClient {
  streamReply(
    turns: ChatTurn[],
    signal?: AbortSignal,
    onUsage?: (usage: TokenUsage) => void,
  ): AsyncIterable<string>;
}
