import type { Message } from "../repositories/message.repository.js";

export type SendMessage = { clientMessageId: string; text: string };
export type RetryMessage = { messageId: string };
export type ReplyStart = { messageId: string; replyTo: string; attemptId: string };
export type ReplyDelta = ReplyStart & { sequence: number; text: string };
export type ReplySnapshot = ReplyStart & { sequence: number; text: string };
export type ReplyDone = { message: Message; attemptId: string };
export type ReplyError = {
  messageId: string;
  replyTo: string;
  attemptId: string;
  code: string;
  retryable: boolean;
};
export type Acknowledgement =
  { ok: true; messageId: string; status: string } | { ok: false; code: string; message: string };

export interface ClientToServerEvents {
  "message:send": (payload: SendMessage, acknowledge: (result: Acknowledgement) => void) => void;
  "message:retry": (payload: RetryMessage, acknowledge: (result: Acknowledgement) => void) => void;
  "reply:sync": (acknowledge: (snapshot: ReplySnapshot | null) => void) => void;
}

export interface ServerToClientEvents {
  "message:created": (message: Message) => void;
  "reply:start": (reply: ReplyStart) => void;
  "reply:delta": (delta: ReplyDelta) => void;
  "reply:snapshot": (snapshot: ReplySnapshot) => void;
  "reply:done": (reply: ReplyDone) => void;
  "reply:error": (error: ReplyError) => void;
}
