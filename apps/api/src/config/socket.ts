import { Server as HttpServer } from 'http';
import { Server as SocketServer, Socket } from 'socket.io';
import { env } from './env';
import { JwtPayload, verifyAccessToken } from '../shared/middleware/authenticate';

let io: SocketServer;

function extractHandshakeToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim().length > 0) {
    const trimmed = authToken.trim();
    return trimmed.startsWith('Bearer ') ? trimmed.slice(7).trim() : trimmed;
  }

  const header = socket.handshake.headers?.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) {
    const bearer = header.slice(7).trim();
    return bearer.length > 0 ? bearer : null;
  }

  return null;
}

export function initSocket(httpServer: HttpServer): SocketServer {
  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  io = new SocketServer(httpServer, {
    cors: {
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    },
  });

  io.use(async (socket, next) => {
    const token = extractHandshakeToken(socket);
    if (!token) {
      return next(new Error('Authentication required'));
    }

    try {
      const payload = await verifyAccessToken(token);
      if (!payload?.hotelId || !payload?.userId) {
        return next(new Error('Invalid token payload'));
      }
      socket.data.user = payload;
      return next();
    } catch {
      return next(new Error('Invalid or expired token'));
    }
  });

  io.on('connection', async (socket) => {
    const user = socket.data.user as JwtPayload | undefined;
    if (!user?.hotelId) {
      socket.disconnect(true);
      return;
    }

    // Bind socket strictly to the hotel derived from its verified JWT token.
    await socket.join(`hotel:${user.hotelId}`);

    // Ignore any client-attempted room switch or hotelId payload.
    socket.on('join:hotel', () => {
      // Intentionally ignored for multi-tenant isolation.
    });
  });

  return io;
}

export function getIO(): SocketServer {
  if (!io) throw new Error('Socket.IO not initialized. Call initSocket first.');
  return io;
}
