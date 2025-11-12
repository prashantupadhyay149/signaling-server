// server.js
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { 
    origin: "*",
    methods: ["GET", "POST"]
  },
});

const rooms = {}; // { roomId: [socketId, ...] }

io.on("connection", (socket) => {
  console.log("🟢 Connected:", socket.id);

  socket.on("join-room", (roomId) => {
    // Validate roomId
    if (!roomId || typeof roomId !== 'string') {
      socket.emit("error", { message: "Invalid room ID" });
      return;
    }

    // Leave any previous rooms
    if (socket.roomId) {
      socket.leave(socket.roomId);
      removeUserFromRoom(socket.roomId, socket.id);
    }

    socket.join(roomId);
    socket.roomId = roomId;

    // Ensure room array exists
    if (!rooms[roomId]) rooms[roomId] = [];
    
    // Check if user already in room (prevent duplicates)
    if (!rooms[roomId].includes(socket.id)) {
      rooms[roomId].push(socket.id);
    }

    console.log(`📦 ${socket.id} joined room ${roomId} (Users: ${rooms[roomId].length})`);

    // Send list of existing users to the new one
    const otherUsers = rooms[roomId].filter((id) => id !== socket.id);
    socket.emit("all-users", otherUsers);

    // Notify others in the room about the new user
    socket.to(roomId).emit("user-joined", socket.id);
  });

  socket.on("offer", (data) => {
    console.log("➡️ Offer from", socket.id, "to", data.target);
    
    // Validate target exists
    if (!isUserInRoom(data.target, socket.roomId)) {
      socket.emit("error", { message: "Target user not found" });
      return;
    }
    
    io.to(data.target).emit("offer", {
      ...data,
      sender: socket.id // Include sender ID for reference
    });
  });

  socket.on("answer", (data) => {
    console.log("⬅️ Answer from", socket.id, "to", data.target);
    
    if (!isUserInRoom(data.target, socket.roomId)) {
      socket.emit("error", { message: "Target user not found" });
      return;
    }
    
    io.to(data.target).emit("answer", {
      ...data,
      sender: socket.id
    });
  });

  socket.on("candidate", (data) => {
    console.log("📨 ICE candidate from", socket.id, "to", data.target);
    
    if (!isUserInRoom(data.target, socket.roomId)) {
      socket.emit("error", { message: "Target user not found" });
      return;
    }
    
    io.to(data.target).emit("candidate", data);
  });

  // New: Handle screen sharing status (optional)
  socket.on("screen-share-started", (data) => {
    console.log("🖥️ Screen sharing started by", socket.id);
    socket.to(socket.roomId).emit("user-screen-sharing", {
      userId: socket.id,
      isSharing: true
    });
  });

  socket.on("screen-share-stopped", (data) => {
    console.log("🖥️ Screen sharing stopped by", socket.id);
    socket.to(socket.roomId).emit("user-screen-sharing", {
      userId: socket.id,
      isSharing: false
    });
  });

  socket.on("disconnect", (reason) => {
    console.log("🔴 Disconnected:", socket.id, "Reason:", reason);
    
    if (socket.roomId) {
      removeUserFromRoom(socket.roomId, socket.id);
      socket.to(socket.roomId).emit("user-left", socket.id);
    }
  });

  socket.on("error", (error) => {
    console.error("❌ Socket error:", socket.id, error);
  });
});

// Helper functions
function removeUserFromRoom(roomId, userId) {
  if (rooms[roomId]) {
    rooms[roomId] = rooms[roomId].filter((id) => id !== userId);
    console.log(`🚪 ${userId} left room ${roomId} (Remaining: ${rooms[roomId].length})`);

    // Clean empty rooms
    if (rooms[roomId].length === 0) {
      delete rooms[roomId];
      console.log(`🧹 Room ${roomId} deleted (empty)`);
    }
  }
}

function isUserInRoom(userId, roomId) {
  return rooms[roomId] && rooms[roomId].includes(userId);
}

// Health check endpoint
app.get("/health", (req, res) => {
  res.json({ 
    status: "OK", 
    rooms: Object.keys(rooms).length,
    totalUsers: Object.values(rooms).flat().length
  });
});

// Get room info endpoint
app.get("/rooms/:roomId", (req, res) => {
  const roomId = req.params.roomId;
  const roomUsers = rooms[roomId] || [];
  res.json({
    roomId,
    userCount: roomUsers.length,
    users: roomUsers
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🚀 Signaling server running on port ${PORT}`);
  console.log(`🏥 Health check available at http://localhost:${PORT}/health`);
});