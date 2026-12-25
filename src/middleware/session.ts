import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";

const sessionName = "chat_session";
export function sessionMiddleware(production: boolean): RequestHandler {
  return (req, res, next) => {
    const existing: unknown = req.signedCookies?.[sessionName];
    const sessionId =
      typeof existing === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(existing)
        ? existing
        : randomUUID();
    if (existing !== sessionId) {
      res.cookie(sessionName, sessionId, {
        signed: true,
        httpOnly: true,
        sameSite: "lax",
        secure: production,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
    }
    res.locals.conversationId = sessionId;
    next();
  };
}
