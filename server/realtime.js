const { WebSocketServer, WebSocket } = require("ws");
const jwt = require("jsonwebtoken");
const User = require("./models/User");

const userSockets = new Map();
let wssInstance = null;
let heartbeatTimer = null;

function addSocketForUser(userId, ws) {
  const key = userId.toString();
  let set = userSockets.get(key);
  if (!set) {
    set = new Set();
    userSockets.set(key, set);
  }
  set.add(ws);
}

function removeSocketForUser(userId, ws) {
  if (!userId) return;
  const key = userId.toString();
  const set = userSockets.get(key);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) {
    userSockets.delete(key);
  }
}

function safeSend(ws, payload) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(typeof payload === "string" ? payload : JSON.stringify(payload));
  } catch (err) {
    console.warn("WebSocket send warning:", err.message);
  }
}

function emitToUser(userId, type, data = {}) {
  const key = (userId?._id || userId)?.toString();
  if (!key) return 0;

  const set = userSockets.get(key);
  if (!set || set.size === 0) return 0;

  const serialized = JSON.stringify({
    type,
    data,
    timestamp: Date.now(),
  });

  let delivered = 0;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) {
      safeSend(ws, serialized);
      delivered++;
    }
  }
  return delivered;
}

function isUserOnline(userId) {
  const key = (userId?._id || userId)?.toString();
  if (!key) return false;
  const set = userSockets.get(key);
  if (!set) return false;
  for (const ws of set) {
    if (ws.readyState === WebSocket.OPEN) return true;
  }
  return false;
}

function ensureWss() {
  if (wssInstance) return wssInstance;

  wssInstance = new WebSocketServer({ noServer: true });

  wssInstance.on("connection", (ws) => {
    ws.isAlive = true;
    ws.userId = null;

    const authTimeout = setTimeout(() => {
      if (!ws.userId && ws.readyState === WebSocket.OPEN) {
        safeSend(ws, { type: "auth:error", message: "Authentication timeout" });
        ws.close(4001, "Authentication timeout");
      }
    }, 10000);

    ws.on("pong", () => {
      ws.isAlive = true;
    });

    ws.on("message", async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (!msg || typeof msg !== "object") return;

      if (msg.type === "ping") {
        safeSend(ws, { type: "pong", timestamp: Date.now() });
        return;
      }

      if (msg.type === "auth") {
        const token = typeof msg.token === "string" ? msg.token.trim() : "";
        if (!token || !process.env.JWT_SECRET) {
          safeSend(ws, { type: "auth:error", message: "Not authorized, token missing" });
          ws.close(4001, "Unauthorized");
          return;
        }

        try {
          const decoded = jwt.verify(token, process.env.JWT_SECRET);
          const user = await User.findById(decoded.id).select("-password");
          if (!user) {
            safeSend(ws, { type: "auth:error", message: "User no longer exists" });
            ws.close(4001, "Unauthorized");
            return;
          }

          clearTimeout(authTimeout);
          if (ws.userId && ws.userId !== user._id.toString()) {
            removeSocketForUser(ws.userId, ws);
          }
          ws.userId = user._id.toString();
          addSocketForUser(ws.userId, ws);
          safeSend(ws, { type: "auth:ok", userId: ws.userId });
        } catch {
          safeSend(ws, { type: "auth:error", message: "Not authorized, invalid token" });
          ws.close(4001, "Unauthorized");
        }
        return;
      }

      if (!ws.userId) return;

      if (
        (msg.type === "typing:start" || msg.type === "typing:stop") &&
        msg.receiverId
      ) {
        const receiverId = msg.receiverId.toString();
        if (receiverId && receiverId !== ws.userId) {
          emitToUser(receiverId, msg.type, { senderId: ws.userId });
        }
      }
    });

    ws.on("close", () => {
      clearTimeout(authTimeout);
      removeSocketForUser(ws.userId, ws);
      ws.userId = null;
    });

    ws.on("error", () => {
      clearTimeout(authTimeout);
      removeSocketForUser(ws.userId, ws);
      ws.userId = null;
    });
  });

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      if (!wssInstance) return;
      wssInstance.clients.forEach((ws) => {
        if (!ws.isAlive) {
          removeSocketForUser(ws.userId, ws);
          return ws.terminate();
        }
        ws.isAlive = false;
        try {
          ws.ping();
        } catch (_) {}
      });
    }, 25000);
    if (typeof heartbeatTimer.unref === "function") {
      heartbeatTimer.unref();
    }
  }

  return wssInstance;
}

function attachRealtimeServer(httpServer) {
  if (!httpServer) return;
  const wss = ensureWss();

  httpServer.on("upgrade", (req, socket, head) => {
    const urlPath = (req.url || "").split("?")[0];
    if (urlPath !== "/ws") {
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });
}

module.exports = {
  attachRealtimeServer,
  emitToUser,
  isUserOnline,
};
