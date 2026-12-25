# Ping

A real-time chatbot built with Express, Socket.IO, MongoDB and the Gemini API. Conversations are associated with a signed browser cookie and saved in MongoDB.

## Run locally

1. Install a supported Node.js version and start MongoDB.
2. Run `npm ci`.
3. Copy `.env.example` to `.env`. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `GEMINI_API_KEY` and a random `SESSION_SECRET` of at least 32 characters. Select a model available to your Gemini project.
4. Set `CLIENT_ORIGIN` to the exact origin you will open in your browser, for example `http://localhost:3000`.
5. Run `npm run dev` and open that origin.

Keep `.env` private. The Gemini API key is only used by the server. Google applies its own usage limits and data-use terms.

## Commands

- `npm run dev` starts the development server.
- `npm run build` compiles TypeScript.
- `npm start` runs the compiled server after building.
- `npm run lint` checks server source.
- `npm run format:check` checks formatting for the configured project files.

## How it works

Express serves the interface and history endpoint. Socket.IO authenticates the signed session cookie and streams responses to that session's browser tabs. The shared chat service calls Gemini and saves messages in MongoDB. The interface restores history and requests an active response snapshot after reconnecting.

The HTTP endpoint accepts `POST /api/chat` with JSON fields `clientMessageId` (UUID) and `text`. `GET /api/messages` retrieves history for the current session. `GET /healthz` reports process health and `GET /readyz` checks MongoDB.

## Current limitations

- The application is intended for one server instance. Conversation locks and active snapshots are in memory. Starting another instance against the same database can interfere with interrupted-response recovery.
- The browser cookie identifies the conversation. Clearing it or changing browsers creates a separate conversation.
- A crash can lose streamed text since the last database checkpoint.
- Per-IP, per-session and global usage limits, a retention policy, production deployment and production proxy configuration are not yet implemented. Complete these before public deployment.
- The free Gemini tier has usage and data-use conditions. Users should avoid entering confidential or personal information.
