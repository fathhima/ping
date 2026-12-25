import { ObjectId } from "mongodb";
import type { Collection, Db } from "mongodb";
import type { TokenUsage } from "../llm/llm-client.js";

export type MessageStatus = "generating" | "complete" | "partial" | "failed";
export interface Message {
  _id: ObjectId;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  createdAt: Date;
  updatedAt: Date;
  clientMessageId?: string;
  replyTo?: ObjectId;
  model?: string;
  provider?: string;
  usage?: TokenUsage;
  attemptId?: string;
}

export interface HistoryCursor {
  createdAt: Date;
  id: ObjectId;
}

export class MessageRepository {
  private readonly messages: Collection<Message>;
  constructor(db: Db) {
    this.messages = db.collection<Message>("messages");
  }

  async insertUser(conversationId: string, clientMessageId: string, content: string) {
    const now = new Date();
    const message: Message = {
      _id: new ObjectId(),
      conversationId,
      role: "user",
      content,
      status: "complete",
      clientMessageId,
      createdAt: now,
      updatedAt: now,
    };
    await this.messages.insertOne(message);
    return message;
  }
  findUser(conversationId: string, clientMessageId: string) {
    return this.messages.findOne({ conversationId, role: "user", clientMessageId });
  }
  async createAssistant(conversationId: string, replyTo: ObjectId, attemptId?: string) {
    const now = new Date();
    const message: Message = {
      _id: new ObjectId(),
      conversationId,
      role: "assistant",
      content: "",
      status: "generating",
      replyTo,
      attemptId,
      createdAt: now,
      updatedAt: now,
    };
    await this.messages.insertOne(message);
    return message;
  }
  updateAssistant(
    conversationId: string,
    id: ObjectId,
    content: string,
    status: MessageStatus,
    metadata: { model?: string; provider?: string; usage?: TokenUsage; attemptId?: string } = {},
  ) {
    return this.messages.findOneAndUpdate(
      { _id: id, conversationId, role: "assistant" },
      { $set: { content, status, updatedAt: new Date(), ...metadata } },
      { returnDocument: "after" },
    );
  }
  findMessage(conversationId: string, id: ObjectId) {
    return this.messages.findOne({ conversationId, _id: id });
  }
  claimRetry(conversationId: string, id: ObjectId, attemptId: string) {
    return this.messages.findOneAndUpdate(
      { conversationId, _id: id, role: "assistant", status: { $in: ["failed", "partial"] } },
      {
        $set: { status: "generating", content: "", attemptId, updatedAt: new Date() },
        $unset: { usage: "" },
      },
      { returnDocument: "after" },
    );
  }
  async recoverInterrupted() {
    await this.messages.updateMany(
      { role: "assistant", status: "generating", content: "" },
      { $set: { status: "failed", updatedAt: new Date() } },
    );
    await this.messages.updateMany(
      { role: "assistant", status: "generating", content: { $ne: "" } },
      { $set: { status: "partial", updatedAt: new Date() } },
    );
  }
  findAssistant(conversationId: string, replyTo: ObjectId) {
    return this.messages.findOne({ conversationId, role: "assistant", replyTo });
  }
  async getContext(conversationId: string, current: Message, limit: number) {
    const previous =
      limit > 1
        ? await this.messages
            .find({
              conversationId,
              status: "complete",
              $or: [
                { createdAt: { $lt: current.createdAt } },
                { createdAt: current.createdAt, _id: { $lt: current._id } },
              ],
            })
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit - 1)
            .toArray()
        : [];
    // MongoDB treats limit(0) as unlimited.
    return [...(limit > 1 ? previous.reverse() : []), current];
  }
  async listHistory(conversationId: string, limit: number, before?: HistoryCursor) {
    const filter = before
      ? {
          conversationId,
          $or: [
            { createdAt: { $lt: before.createdAt } },
            { createdAt: before.createdAt, _id: { $lt: before.id } },
          ],
        }
      : { conversationId };
    const results = await this.messages
      .find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit + 1)
      .toArray();
    const hasMore = results.length > limit;
    const page = results.slice(0, limit);
    const oldest = page.at(-1);
    return {
      messages: page.reverse(),
      nextCursor:
        hasMore && oldest
          ? Buffer.from(
              JSON.stringify({
                createdAt: oldest.createdAt.toISOString(),
                id: oldest._id.toHexString(),
              }),
            ).toString("base64url")
          : null,
    };
  }
}
