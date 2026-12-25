import type { LlmClient, ChatTurn, TokenUsage } from "../llm/llm-client.js";
import { LlmError } from "../llm/gemini-client.js";
import type { Message, MessageRepository } from "../repositories/message.repository.js";

export class ChatError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export class ChatService {
  private readonly active = new Set<string>();
  constructor(
    private readonly repository: MessageRepository,
    private readonly llm: LlmClient,
    private readonly options: {
      maxContextMessages: number;
      maxInputTokens: number;
      timeoutMs: number;
      model: string;
    },
  ) {}

  async send(
    conversationId: string,
    clientMessageId: string,
    text: string,
  ): Promise<{ user: Message; assistant: Message }> {
    if (this.active.has(conversationId)) {
      const user = await this.repository.findUser(conversationId, clientMessageId);
      if (user && user.content !== text)
        throw new ChatError("id_conflict", 409, "Message ID already used with different text.");
      if (user) {
        const assistant = await this.repository.findAssistant(conversationId, user._id);
        if (assistant) return { user, assistant };
      }
      throw new ChatError("conversation_busy", 409, "A response is already in progress.");
    }
    this.active.add(conversationId);
    try {
      let user = await this.repository.findUser(conversationId, clientMessageId);
      if (user && user.content !== text)
        throw new ChatError("id_conflict", 409, "Message ID already used with different text.");
      if (user) {
        const assistant = await this.repository.findAssistant(conversationId, user._id);
        if (assistant) return { user, assistant };
      } else {
        try {
          user = await this.repository.insertUser(conversationId, clientMessageId, text);
        } catch (error) {
          if (!(
            typeof error === "object" &&
            error !== null &&
            "code" in error &&
            error.code === 11000
          ))
            throw error;
          user = await this.repository.findUser(conversationId, clientMessageId);
          if (!user || user.content !== text)
            throw new ChatError("id_conflict", 409, "Message ID already used with different text.");
          const existing = await this.repository.findAssistant(conversationId, user._id);
          if (existing) return { user, assistant: existing };
        }
      }
      const assistant = await this.repository.createAssistant(conversationId, user._id);
      let content = "";
      let usage: TokenUsage | undefined;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
      try {
        const history = await this.repository.getContext(
          conversationId,
          user,
          this.options.maxContextMessages,
        );
        // UTF-8 byte length plus per-message overhead is a conservative estimate, not a provider token count.
        const selected: ChatTurn[] = [];
        let budget = 0;
        for (const message of history.reverse()) {
          const cost = Buffer.byteLength(message.content, "utf8") + 16;
          if (budget + cost > this.options.maxInputTokens) {
            if (selected.length === 0)
              throw new ChatError(
                "input_too_large",
                400,
                "Message exceeds the input token budget.",
              );
            break;
          }
          selected.unshift({ role: message.role, content: message.content });
          budget += cost;
        }
        const iterable = this.llm.streamReply(selected, controller.signal, (value) => {
          usage = value;
        });
        const iterator = iterable[Symbol.asyncIterator]();
        const aborted = new Promise<never>((_resolve, reject) => {
          if (controller.signal.aborted) reject(new Error("timeout"));
          else
            controller.signal.addEventListener("abort", () => reject(new Error("timeout")), {
              once: true,
            });
        });
        try {
          while (true) {
            const next = await Promise.race([iterator.next(), aborted]);
            if (next.done) break;
            content += next.value;
          }
        } finally {
          if (controller.signal.aborted) void iterator.return?.().catch(() => {});
        }
        if (!content.trim()) throw new LlmError("empty");
        const saved = await this.repository.updateAssistant(
          conversationId,
          assistant._id,
          content,
          "complete",
          { model: this.options.model, provider: "gemini", usage },
        );
        if (!saved) throw new Error("Assistant message missing");
        return { user, assistant: saved };
      } catch (error) {
        await this.repository.updateAssistant(
          conversationId,
          assistant._id,
          content,
          content ? "partial" : "failed",
          { model: this.options.model, provider: "gemini", usage },
        );
        if (error instanceof ChatError) throw error;
        if (controller.signal.aborted)
          throw new ChatError("timeout", 504, "The assistant timed out. Please try again later.");
        if (error instanceof LlmError && error.code === "blocked")
          throw new ChatError("blocked", 422, "The assistant could not answer that message.");
        const status =
          typeof error === "object" && error !== null && "status" in error
            ? Number(error.status)
            : 0;
        if (status === 429)
          throw new ChatError(
            "quota",
            429,
            "The assistant has reached its usage limit. Please try again later.",
          );
        throw new ChatError(
          "provider_error",
          502,
          "The assistant could not respond. Please try again later.",
        );
      } finally {
        clearTimeout(timer);
      }
    } finally {
      this.active.delete(conversationId);
    }
  }
}
