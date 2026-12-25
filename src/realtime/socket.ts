import type { Server as HttpServer } from "node:http";
import cookieParser from "cookie-parser";
import { Server } from "socket.io";
import { z } from "zod";
import { ChatError, type ChatService } from "../services/chat.service.js";
import type { Acknowledgement, ClientToServerEvents, ServerToClientEvents } from "./events.js";

interface SocketData {
  conversationId: string;
}
export function attachSockets(
  server: HttpServer,
  chat: ChatService,
  secret: string,
  origin: string,
  maxMessageLength: number,
) {
  const io = new Server<
    ClientToServerEvents,
    ServerToClientEvents,
    Record<string, never>,
    SocketData
  >(server, {
    maxHttpBufferSize: 16 * 1024,
    allowRequest: (req, done) => done(null, req.headers.origin === origin),
  });
  io.use((socket, next) => {
    const parts = (socket.handshake.headers.cookie ?? "").split(";").map((part) => part.trim());
    const matches = parts.filter((part) => part.startsWith("chat_session="));
    if (matches.length !== 1) return next(new Error("Unauthorized"));
    try {
      const raw = decodeURIComponent(matches[0].slice("chat_session=".length));
      const id: unknown = cookieParser.signedCookie(raw, secret);
      if (
        typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)
      )
        return next(new Error("Unauthorized"));
      socket.data.conversationId = id;
      return next();
    } catch {
      return next(new Error("Unauthorized"));
    }
  });
  chat.setNotifier((conversationId, event, payload) => {
    const room = io.to(conversationId);
    switch (event) {
      case "message:created":
        room.emit(
          "message:created",
          payload as Parameters<ServerToClientEvents["message:created"]>[0],
        );
        break;
      case "reply:start":
        room.emit("reply:start", payload as Parameters<ServerToClientEvents["reply:start"]>[0]);
        break;
      case "reply:delta":
        room.emit("reply:delta", payload as Parameters<ServerToClientEvents["reply:delta"]>[0]);
        break;
      case "reply:done":
        room.emit("reply:done", payload as Parameters<ServerToClientEvents["reply:done"]>[0]);
        break;
      case "reply:error":
        room.emit("reply:error", payload as Parameters<ServerToClientEvents["reply:error"]>[0]);
        break;
    }
  });
  const sendSchema = z
    .object({
      clientMessageId: z.string().uuid(),
      text: z.string().trim().min(1).max(maxMessageLength),
    })
    .strict();
  const retrySchema = z.object({ messageId: z.string().regex(/^[0-9a-f]{24}$/i) }).strict();
  io.on("connection", (socket) => {
    const id = socket.data.conversationId;
    void socket.join(id);
    const snapshot = chat.snapshot(id);
    if (snapshot) socket.emit("reply:snapshot", { ...snapshot });
    socket.on("reply:sync", (ack) => {
      if (typeof ack === "function") ack(chat.snapshot(id));
    });
    socket.on("message:send", (payload, ack) => {
      if (typeof ack !== "function") return;
      const parsed = sendSchema.safeParse(payload);
      if (!parsed.success) {
        ack({ ok: false, code: "invalid_request", message: "Invalid message." });
        return;
      }
      let acknowledged = false;
      const accept = (user: { _id: { toHexString(): string } }, assistant?: { status: string }) => {
        if (!acknowledged) {
          acknowledged = true;
          ack({
            ok: true,
            messageId: user._id.toHexString(),
            status: assistant?.status ?? "accepted",
          });
        }
      };
      void chat
        .send(id, parsed.data.clientMessageId, parsed.data.text, accept)
        .catch((error: unknown) => {
          if (!acknowledged) {
            const e =
              error instanceof ChatError
                ? error
                : new ChatError("server_error", 500, "Unable to process the message.");
            const result: Acknowledgement = { ok: false, code: e.code, message: e.message };
            ack(result);
          }
        });
    });
    socket.on("message:retry", (payload, ack) => {
      if (typeof ack !== "function") return;
      const parsed = retrySchema.safeParse(payload);
      if (!parsed.success) {
        ack({ ok: false, code: "invalid_request", message: "Invalid message ID." });
        return;
      }
      let acknowledged = false;
      void chat
        .retry(id, parsed.data.messageId, (_user, assistant) => {
          if (!acknowledged && assistant) {
            acknowledged = true;
            ack({ ok: true, messageId: assistant._id.toHexString(), status: assistant.status });
          }
        })
        .catch((error: unknown) => {
          if (!acknowledged) {
            const e =
              error instanceof ChatError
                ? error
                : new ChatError("server_error", 500, "Unable to retry the message.");
            ack({ ok: false, code: e.code, message: e.message });
          }
        });
    });
  });
  return io;
}
