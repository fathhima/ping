// Load /socket.io/socket.io.js before this module and establish the session with HTTP first.
export function createChatSocket() {
  return window.io({ autoConnect: false, transports: ["websocket"], ackTimeout: 10000, retries: 3 });
}
