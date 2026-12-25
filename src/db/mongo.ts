import { MongoClient } from "mongodb";
import type { Db } from "mongodb";

export async function connectMongo(uri: string, name: string) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
  try {
    await client.connect();
    const db: Db = client.db(name);
    const messages = db.collection("messages");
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
    await client.close();
    throw error;
  }
}
