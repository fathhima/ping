import { randomUUID } from "node:crypto";
import { ObjectId } from "mongodb";
import type { LlmClient, ChatTurn, TokenUsage } from "../llm/llm-client.js";
import { LlmError } from "../llm/gemini-client.js";
import type { Message, MessageRepository } from "../repositories/message.repository.js";
import type { ReplySnapshot } from "../realtime/events.js";

export class ChatError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
type Notify = (conversationId: string, event: string, payload: unknown) => void;
type Accepted = (user: Message, assistant?: Message) => void;
export class ChatService {
  private readonly active = new Set<string>();
  private readonly snapshots = new Map<string, ReplySnapshot>();
  private notify: Notify = () => {};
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
  setNotifier(notify: Notify) {
    this.notify = notify;
  }
  snapshot(conversationId: string) {
    return this.snapshots.get(conversationId) ?? null;
  }

  async send(
    conversationId: string,
    clientMessageId: string,
    text: string,
    accepted?: Accepted,
  ): Promise<{ user: Message; assistant: Message }> {
    if (this.active.has(conversationId)) {
      const user = await this.repository.findUser(conversationId, clientMessageId);
      if (user && user.content !== text)
        throw new ChatError("id_conflict", 409, "Message ID already used with different text.");
      if (user) {
        const assistant = await this.repository.findAssistant(conversationId, user._id);
        if (assistant) {
          accepted?.(user, assistant);
          return { user, assistant };
        }
      }
      throw new ChatError("conversation_busy", 409, "A response is already in progress.");
    }
    this.active.add(conversationId);
    try {
      let user = await this.repository.findUser(conversationId, clientMessageId);
      if (user && user.content !== text)
        throw new ChatError("id_conflict", 409, "Message ID already used with different text.");
      if (user) {
        const existing = await this.repository.findAssistant(conversationId, user._id);
        if (existing) {
          accepted?.(user, existing);
          return { user, assistant: existing };
        }
      } else {
        try {
          user = await this.repository.insertUser(conversationId, clientMessageId, text);
          this.notify(conversationId, "message:created", user);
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
          if (existing) {
            accepted?.(user, existing);
            return { user, assistant: existing };
          }
        }
      }

      const attemptId = randomUUID();
      const assistant = await this.repository.createAssistant(conversationId, user._id, attemptId);
      accepted?.(user, assistant);
      return { user, assistant: await this.generate(conversationId, user, assistant, attemptId) };
    } finally {
      this.active.delete(conversationId);
    }
  }

  async retry(conversationId: string, messageId: string, accepted?: Accepted) {
    if (!/^[0-9a-f]{24}$/i.test(messageId))
      throw new ChatError("invalid_request", 400, "Invalid message ID.");
    if (this.active.has(conversationId))
      throw new ChatError("conversation_busy", 409, "A response is already in progress.");
    this.active.add(conversationId);
    try {
      const attemptId = randomUUID();
      const assistant = await this.repository.claimRetry(
        conversationId,
        new ObjectId(messageId),
        attemptId,
      );
      if (!assistant || !assistant.replyTo)
        throw new ChatError("not_retryable", 409, "This response cannot be retried.");
      const user = await this.repository.findMessage(conversationId, assistant.replyTo);
      if (!user || user.role !== "user") {
        await this.repository.updateAssistant(conversationId, assistant._id, "", "failed");
        throw new ChatError("not_retryable", 409, "The original message is unavailable.");
      }
      accepted?.(user, assistant);
      return { user, assistant: await this.generate(conversationId, user, assistant, attemptId) };
    } finally {
      this.active.delete(conversationId);
    }
  }

  private async generate(
    conversationId: string,
    user: Message,
    assistant: Message,
    attemptId: string,
  ): Promise<Message> {
    const event = {
      messageId: assistant._id.toHexString(),
      replyTo: user._id.toHexString(),
      attemptId,
    };
    const snapshot: ReplySnapshot = { ...event, sequence: 0, text: "" };
    this.snapshots.set(conversationId, snapshot);
    this.notify(conversationId, "reply:start", event);
    let content = "",
      lastSave = Date.now();
    let usage: TokenUsage | undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs);
    try {
      const history = await this.repository.getContext(
        conversationId,
        user,
        this.options.maxContextMessages,
      );
      const selected: ChatTurn[] = [];
      let budget = 0;
      for (const message of history.reverse()) {
        const cost = Buffer.byteLength(message.content, "utf8") + 16;
        if (budget + cost > this.options.maxInputTokens) {
          if (!selected.length)
            throw new ChatError("input_too_large", 400, "Message exceeds the input token budget.");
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
          snapshot.sequence++;
          snapshot.text = content;
          this.notify(conversationId, "reply:delta", {
            ...event,
            sequence: snapshot.sequence,
            text: next.value,
          });
          if (Date.now() - lastSave >= 1000) {
            await this.repository.updateAssistant(
              conversationId,
              assistant._id,
              content,
              "generating",
              { attemptId },
            );
            lastSave = Date.now();
          }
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
        { model: this.options.model, provider: "gemini", usage, attemptId },
      );
      if (!saved) throw new Error("Assistant message missing");
      this.notify(conversationId, "reply:done", { message: saved, attemptId });
      return saved;
    } catch (error) {
      await this.repository.updateAssistant(
        conversationId,
        assistant._id,
        content,
        content ? "partial" : "failed",
        { model: this.options.model, provider: "gemini", usage, attemptId },
      );
      let mapped: ChatError;
      if (error instanceof ChatError) mapped = error;
      else if (controller.signal.aborted)
        mapped = new ChatError("timeout", 504, "The assistant timed out. Please try again later.");
      else if (error instanceof LlmError && error.code === "blocked")
        mapped = new ChatError("blocked", 422, "The assistant could not answer that message.");
      else if (
        typeof error === "object" &&
        error !== null &&
        "status" in error &&
        Number(error.status) === 429
      )
        mapped = new ChatError(
          "quota",
          429,
          "The assistant has reached its usage limit. Please try again later.",
        );
      else
        mapped = new ChatError(
          "provider_error",
          502,
          "The assistant could not respond. Please try again later.",
        );
      this.notify(conversationId, "reply:error", {
        ...event,
        code: mapped.code,
        retryable: !["blocked", "input_too_large"].includes(mapped.code),
      });
      throw mapped;
    } finally {
      clearTimeout(timer);
      this.snapshots.delete(conversationId);
    }
  }
}
