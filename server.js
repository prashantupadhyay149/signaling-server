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

// Enhanced room management
const rooms = new Map(); // roomId -> { users: Set(socketId), created: Date, host: socketId }
const userRooms = new Map(); // socketId -> roomId

// Utility functions
const isValidRoomId = (roomId) => {
    return roomId && typeof roomId === 'string' && roomId.length > 0 && roomId.length <= 50;
};

const isUserInRoom = (socketId, roomId) => {
    const room = rooms.get(roomId);
    return room && room.users.has(socketId);
};

const removeUserFromRoom = (socketId, roomId) => {
    const room = rooms.get(roomId);
    if (room) {
        room.users.delete(socketId);
        console.log(`🚪 ${socketId} left room ${roomId} (Remaining: ${room.users.size})`);

        // Clean empty rooms after 30 seconds
        if (room.users.size === 0) {
            console.log(`🧹 Room ${roomId} marked for cleanup`);
            setTimeout(() => {
                const currentRoom = rooms.get(roomId);
                if (currentRoom && currentRoom.users.size === 0) {
                    rooms.delete(roomId);
                    console.log(`🗑️ Room ${roomId} deleted (empty)`);
                }
            }, 30000); // 30 seconds delay
        }

        // Remove host if host left
        if (room.host === socketId && room.users.size > 0) {
            // Assign new host - first user in the set
            const newHost = Array.from(room.users)[0];
            room.host = newHost;
            console.log(`👑 New host assigned: ${newHost} for room ${roomId}`);

            // Notify all users about new host
            io.to(roomId).emit("host-changed", { newHost });
        }
    }
};

const createRoom = (roomId, socketId) => {
    const room = {
        users: new Set([socketId]),
        created: new Date(),
        host: socketId,
        settings: {
            maxUsers: 10,
            allowScreenShare: true,
            requirePermissionToJoin: false
        }
    };
    rooms.set(roomId, room);
    userRooms.set(socketId, roomId);
    return room;
};

const joinRoom = (socketId, roomId) => {
    let room = rooms.get(roomId);
    if (!room) {
        room = createRoom(roomId, socketId);
    } else {
        // Check if room is full
        if (room.users.size >= room.settings.maxUsers) {
            throw new Error(`Room ${roomId} is full (${room.users.size}/${room.settings.maxUsers})`);
        }

        // Check if user is already in room
        if (room.users.has(socketId)) {
            throw new Error(`User ${socketId} is already in room ${roomId}`);
        }

        room.users.add(socketId);
        userRooms.set(socketId, roomId);
    }
    return room;
};

// Socket connection handling
io.on("connection", (socket) => {
    console.log("🟢 Connected:", socket.id);

    // Send connection acknowledgement
    socket.emit("connected", {
        socketId: socket.id,
        message: "Connected to signaling server"
    });

    socket.on("join-room", (roomId) => {
        try {
            // Validate roomId
            if (!isValidRoomId(roomId)) {
                socket.emit("error", {
                    code: "INVALID_ROOM_ID",
                    message: "Invalid room ID format"
                });
                return;
            }

            // Leave any previous rooms
            if (userRooms.has(socket.id)) {
                const previousRoomId = userRooms.get(socket.id);
                socket.leave(previousRoomId);
                removeUserFromRoom(socket.id, previousRoomId);
                socket.to(previousRoomId).emit("user-left", socket.id);
            }

            // Join new room
            const room = joinRoom(socket.id, roomId);
            socket.join(roomId);

            console.log(`📦 ${socket.id} joined room ${roomId} (Users: ${room.users.size})`);

            // Send room info to the user
            socket.emit("room-joined", {
                roomId,
                users: Array.from(room.users).filter(id => id !== socket.id),
                host: room.host,
                roomSettings: room.settings
            });

            // Notify others in the room about the new user
            socket.to(roomId).emit("user-joined", {
                userId: socket.id,
                roomSize: room.users.size
            });

            // Broadcast updated user count to all in room
            io.to(roomId).emit("room-update", {
                userCount: room.users.size,
                users: Array.from(room.users)
            });

        } catch (error) {
            console.error(`❌ Error joining room ${roomId}:`, error.message);
            socket.emit("error", {
                code: "JOIN_FAILED",
                message: error.message
            });
        }
    });

    socket.on("leave-room", (data) => {
        const roomId = userRooms.get(socket.id);
        if (roomId) {
            console.log(`👋 ${socket.id} explicitly left room ${roomId}`);

            socket.leave(roomId);
            removeUserFromRoom(socket.id, roomId);
            userRooms.delete(socket.id);

            socket.to(roomId).emit("user-left", socket.id);

            // Broadcast updated user count
            const room = rooms.get(roomId);
            if (room) {
                io.to(roomId).emit("room-update", {
                    userCount: room.users.size,
                    users: Array.from(room.users)
                });
            }
        }
    });

    // WebRTC signaling events
    socket.on("offer", (data) => {
        const { target, sdp, type } = data;
        console.log("➡️ Offer from", socket.id, "to", target);

        if (!isUserInRoom(target, userRooms.get(socket.id))) {
            socket.emit("error", {
                code: "USER_NOT_FOUND",
                message: "Target user not found in room"
            });
            return;
        }

        io.to(target).emit("offer", {
            sdp,
            type,
            sender: socket.id
        });
    });

    socket.on("answer", (data) => {
        const { target, sdp, type } = data;
        console.log("⬅️ Answer from", socket.id, "to", target);

        if (!isUserInRoom(target, userRooms.get(socket.id))) {
            socket.emit("error", {
                code: "USER_NOT_FOUND",
                message: "Target user not found in room"
            });
            return;
        }

        io.to(target).emit("answer", {
            sdp,
            type,
            sender: socket.id
        });
    });

    socket.on("candidate", (data) => {
        const { target, candidate } = data;
        console.log("📨 ICE candidate from", socket.id, "to", target);

        if (!isUserInRoom(target, userRooms.get(socket.id))) {
            socket.emit("error", {
                code: "USER_NOT_FOUND",
                message: "Target user not found in room"
            });
            return;
        }

        io.to(target).emit("candidate", {
            candidate,
            sender: socket.id
        });
    });

    // Screen sharing events
    socket.on("screen-share-started", (data) => {
        const roomId = userRooms.get(socket.id);
        if (roomId) {
            console.log("🖥️ Screen sharing started by", socket.id);
            socket.to(roomId).emit("user-screen-sharing", {
                userId: socket.id,
                isSharing: true
            });
        }
    });

    socket.on("screen-share-stopped", (data) => {
        const roomId = userRooms.get(socket.id);
        if (roomId) {
            console.log("🖥️ Screen sharing stopped by", socket.id);
            socket.to(roomId).emit("user-screen-sharing", {
                userId: socket.id,
                isSharing: false
            });
        }
    });

    // Room management events
    socket.on("kick-user", (data) => {
        const { target } = data;
        const roomId = userRooms.get(socket.id);
        const room = rooms.get(roomId);

        if (room && room.host === socket.id && room.users.has(target)) {
            console.log(`👢 ${socket.id} kicked ${target} from room ${roomId}`);

            // Notify the target user
            io.to(target).emit("kicked", { reason: "You were kicked by the host" });

            // Remove user from room
            io.sockets.sockets.get(target)?.leave(roomId);
            removeUserFromRoom(target, roomId);
            userRooms.delete(target);

            // Notify others
            socket.to(roomId).emit("user-left", target);

            // Broadcast updated user count
            io.to(roomId).emit("room-update", {
                userCount: room.users.size,
                users: Array.from(room.users)
            });
        } else {
            socket.emit("error", {
                code: "KICK_FAILED",
                message: "Only host can kick users or user not found"
            });
        }
    });

    // Chat messaging
    socket.on("send-message", (data) => {
        const { message } = data;
        const roomId = userRooms.get(socket.id);

        if (roomId) {
            console.log(`💬 ${socket.id} sent message in ${roomId}: ${message}`);

            io.to(roomId).emit("new-message", {
                sender: socket.id,
                message: message,
                timestamp: new Date().toISOString()
            });
        }
    });

    // Ping-pong for connection health
    socket.on("ping", () => {
        socket.emit("pong", { timestamp: Date.now() });
    });

    socket.on("disconnect", (reason) => {
        console.log("🔴 Disconnected:", socket.id, "Reason:", reason);

        const roomId = userRooms.get(socket.id);
        if (roomId) {
            removeUserFromRoom(socket.id, roomId);
            userRooms.delete(socket.id);

            socket.to(roomId).emit("user-left", socket.id);

            // Broadcast updated user count
            const room = rooms.get(roomId);
            if (room) {
                io.to(roomId).emit("room-update", {
                    userCount: room.users.size,
                    users: Array.from(room.users)
                });
            }
        }
    });

    socket.on("error", (error) => {
        console.error("❌ Socket error:", socket.id, error);
    });
});

// Enhanced API endpoints
app.use(express.json());

// Health check endpoint
app.get("/health", (req, res) => {
    const totalUsers = Array.from(rooms.values()).reduce((sum, room) => sum + room.users.size, 0);

    res.json({
        status: "OK",
        timestamp: new Date().toISOString(),
        rooms: rooms.size,
        totalUsers: totalUsers,
        uptime: process.uptime()
    });
});

// Get all rooms (for monitoring)
app.get("/rooms", (req, res) => {
    const roomList = Array.from(rooms.entries()).map(([roomId, room]) => ({
        roomId,
        userCount: room.users.size,
        host: room.host,
        created: room.created,
        users: Array.from(room.users)
    }));

    res.json({
        totalRooms: rooms.size,
        rooms: roomList
    });
});

// Get specific room info
app.get("/rooms/:roomId", (req, res) => {
    const roomId = req.params.roomId;
    const room = rooms.get(roomId);

    if (!room) {
        return res.status(404).json({
            error: "Room not found",
            roomId
        });
    }

    res.json({
        roomId,
        userCount: room.users.size,
        host: room.host,
        created: room.created,
        settings: room.settings,
        users: Array.from(room.users)
    });
});

// Create room via HTTP (for external room creation)
app.post("/rooms", (req, res) => {
    const { roomId, hostId } = req.body;

    if (!isValidRoomId(roomId)) {
        return res.status(400).json({
            error: "Invalid room ID format"
        });
    }

    if (rooms.has(roomId)) {
        return res.status(409).json({
            error: "Room already exists"
        });
    }

    // Create room with provided host ID or generate one
    const actualHostId = hostId || `http-${Date.now()}`;
    const room = createRoom(roomId, actualHostId);

    res.status(201).json({
        roomId,
        host: room.host,
        created: room.created,
        message: "Room created successfully"
    });
});

// Delete room via HTTP
app.delete("/rooms/:roomId", (req, res) => {
    const roomId = req.params.roomId;
    const room = rooms.get(roomId);

    if (!room) {
        return res.status(404).json({
            error: "Room not found"
        });
    }

    // Notify all users in the room
    io.to(roomId).emit("room-closed", { reason: "Room was deleted by admin" });

    // Remove all users from the room
    room.users.forEach(userId => {
        userRooms.delete(userId);
        io.sockets.sockets.get(userId)?.leave(roomId);
    });

    // Delete the room
    rooms.delete(roomId);

    res.json({
        message: "Room deleted successfully",
        roomId
    });
});

// Server status
app.get("/", (req, res) => {
    res.json({
        name: "WebRTC Signaling Server",
        version: "2.0.0",
        status: "running",
        endpoints: [
            "GET  /health - Server health check",
            "GET  /rooms - List all rooms",
            "GET  /rooms/:id - Get room info",
            "POST /rooms - Create new room",
            "DELETE /rooms/:id - Delete room"
        ]
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`🚀 Enhanced signaling server running on port ${PORT}`);
    console.log(`🏥 Health check: http://localhost:${PORT}/health`);
    console.log(`📊 Room monitor: http://localhost:${PORT}/rooms`);
});

// Graceful shutdown
process.on('SIGTERM', () => {
    console.log('🔄 SIGTERM received, shutting down gracefully');

    // Notify all connected clients
    io.emit("server-shutdown", { message: "Server is restarting, please reconnect" });

    setTimeout(() => {
        server.close(() => {
            console.log('✅ Server closed');
            process.exit(0);
        });
    }, 5000);
});