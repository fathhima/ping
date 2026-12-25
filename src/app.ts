import express from "express";
import type { ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import { ObjectId } from "mongodb";
import type { Db } from "mongodb";
import { sessionMiddleware } from "./middleware/session.js";
import { MessageRepository } from "./repositories/message.repository.js";
import type { HistoryCursor } from "./repositories/message.repository.js";

function parseCursor(value: unknown): HistoryCursor {
  if (typeof value !== "string" || value.length > 300 || !/^[A-Za-z0-9_-]+$/.test(value))
    throw new Error("Invalid cursor");
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || !("createdAt" in parsed) || !("id" in parsed))
      throw new Error();
    const { createdAt, id } = parsed;
    if (typeof createdAt !== "string" || typeof id !== "string" || !/^[0-9a-f]{24}$/i.test(id))
      throw new Error();
    const date = new Date(createdAt);
    if (Number.isNaN(date.getTime()) || date.toISOString() !== createdAt) throw new Error();
    return { createdAt: date, id: new ObjectId(id) };
  } catch {
    throw new Error("Invalid cursor");
  }
}

export function createApp(db: Db, secret: string, production: boolean) {
  const app = express();
  const repository = new MessageRepository(db);
  app.use(helmet());
  app.use(express.json({ limit: "16kb" }));
  app.get("/healthz", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.get("/readyz", async (_req, res) => {
    try {
      await db.command({ ping: 1 });
      res.json({ status: "ready" });
    } catch {
      res.status(503).json({ status: "unavailable" });
    }
  });
  app.use(cookieParser(secret));
  app.use(sessionMiddleware(production));
  app.use(express.static("public"));
  app.get("/api/messages", async (req, res) => {
    const rawLimit = req.query.limit;
    if (
      rawLimit !== undefined &&
      (typeof rawLimit !== "string" || !/^[1-9][0-9]*$/.test(rawLimit) || Number(rawLimit) > 100)
    ) {
      res.status(400).json({ error: "limit must be an integer from 1 to 100" });
      return;
    }
    let before: HistoryCursor | undefined;
    if (req.query.before !== undefined) {
      try {
        before = parseCursor(req.query.before);
      } catch {
        res.status(400).json({ error: "Invalid cursor" });
        return;
      }
    }
    const result = await repository.listHistory(
      res.locals.conversationId as string,
      rawLimit === undefined ? 20 : Number(rawLimit),
      before,
    );
    res.json(result);
  });
  const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
    void _next;
    if (
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      (error.status === 400 || error.status === 413)
    ) {
      res
        .status(error.status)
        .json({ error: error.status === 413 ? "Request too large" : "Invalid request" });
      return;
    }
    console.error("Request failed");
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);
  return app;
}
