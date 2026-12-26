import { MongoClient } from "mongodb";
import type { Db } from "mongodb";

export async function connectMongo(uri: string, name: string) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  let stage = "connection";
  try {
    await client.connect();
    const db: Db = client.db(name);
    const messages = db.collection("messages");
    stage = "index setup";
    await messages.createIndex({ conversationId: 1, createdAt: -1, _id: -1 });
    await messages.createIndex(
      { conversationId: 1, clientMessageId: 1 },
      { unique: true, partialFilterExpression: { clientMessageId: { $type: "string" } } },
    );
    await messages.createIndex(
      { conversationId: 1, replyTo: 1 },
      { unique: true, partialFilterExpression: { replyTo: { $type: "objectId" } } },
    );
    return { db, close: () => client.close() };
  } catch (error) {
    const knownTypes = new Set([
      "MongoServerSelectionError",
      "MongoServerError",
      "MongoNetworkError",
      "MongoParseError",
      "MongoInvalidArgumentError",
      "MongoCompatibilityError",
    ]);
    const type = error instanceof Error && knownTypes.has(error.name) ? error.name : "UnknownError";
    const code =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      typeof error.code === "number" &&
      Number.isSafeInteger(error.code)
        ? ` (code ${error.code})`
        : "";
    console.error(`MongoDB ${stage} failed: ${type}${code}.`);
    await client.close();
    throw error;
  }
}
