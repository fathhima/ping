import { createServer } from "node:http";
import { env } from "./config/env.js";
import { connectMongo } from "./db/mongo.js";
import { createApp } from "./app.js";
import { MessageRepository } from "./repositories/message.repository.js";
import { GeminiClient } from "./llm/gemini-client.js";
import { ChatService } from "./services/chat.service.js";

async function main() {
  const mongo = await connectMongo(env.MONGODB_URI, env.MONGODB_DB_NAME);
  const chat = new ChatService(
    new MessageRepository(mongo.db),
    new GeminiClient(env.GEMINI_API_KEY, env.GEMINI_MODEL, env.MAX_OUTPUT_TOKENS),
    {
      maxContextMessages: env.MAX_CONTEXT_MESSAGES,
      maxInputTokens: env.MAX_INPUT_TOKENS,
      timeoutMs: env.AI_TIMEOUT_MS,
      model: env.GEMINI_MODEL,
    },
  );
  const server = createServer(
    createApp(
      mongo.db,
      env.SESSION_SECRET,
      env.NODE_ENV === "production",
      chat,
      env.MAX_MESSAGE_LENGTH,
    ),
  );
  server.listen(env.PORT, () => console.log(`Server listening on port ${env.PORT}`));
  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    server.close(() => {
      void mongo
        .close()
        .then(() => {
          process.exitCode = 0;
        })
        .catch(() => {
          process.exitCode = 1;
        });
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
main().catch(() => {
  console.error("Unable to start server. Check configuration and MongoDB connectivity.");
  process.exitCode = 1;
});
