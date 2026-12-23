import {
  getSessionByPin,
  getQueue,
  markPlaying,
  skipCurrent,
  getNowPlaying,
} from '../db/queries.js';
import {
  addSongToQueue,
  removeQueueItem,
  reorderQueueItems,
  voteQueueItem,
} from '../lib/queueService.js';
import { clearRateLimit } from '../lib/rateLimit.js';

// ── Wrap a socket handler in try/catch ─────────────────────────────────────
// Prevents one bad handler from crashing the whole socket connection.
function safe(handlerFn) {
  return function (...args) {
    try {
      handlerFn.apply(this, args);
    } catch (err) {
      console.error(`Socket handler error:`, err);
      // Last arg might be the ack callback
      const ack = args[args.length - 1];
      if (typeof ack === 'function') ack({ error: 'Internal server error' });
    }
  };
}

function sendResult(io, socket, result, ack) {
  if (!result.ok) {
    const body = { error: result.error };
    if (result.duplicate) body.duplicate = true;
    ack?.(body);
    return null;
  }
  io.to(socket.data.sessionId).emit('queue:update', { queue: result.queue });
  ack?.({ ok: true, queue: result.queue });
  return result.queue;
}

export function registerSocketHandlers(io) {
  io.on('connection', (socket) => {
    console.log(`🔌 Socket connected: ${socket.id}`);

    // ── Join a session room by PIN ──────────────────────────────────────────
    socket.on('session:join', safe(({ pin }, ack) => {
      if (typeof pin !== 'string' || !/^\d{4}$/.test(pin)) {
        ack?.({ error: 'Session not found' });
        return;
      }
      const session = getSessionByPin(pin);
      if (!session) {
        ack?.({ error: 'Session not found' });
        return;
      }
      socket.join(session.id);
      socket.data.sessionId = session.id;

      const queue      = getQueue(session.id);
      const nowPlaying = getNowPlaying(session.id);
      ack?.({ ok: true, sessionId: session.id, queue, nowPlaying });
      console.log(`📺 Socket ${socket.id} joined session ${session.id} (PIN: ${pin})`);
    }));

    // ── Queue operations (shared validation + rate limits) ──────────────────
    socket.on('queue:add', safe(({ songData, singerName }, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const result = addSongToQueue({
        sessionId,
        actorKey: `socket:${socket.id}`,
        songData,
        singerName,
      });
      sendResult(io, socket, result, ack);
    }));

    socket.on('queue:remove', safe(({ itemId }, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const result = removeQueueItem({ sessionId, itemId });
      sendResult(io, socket, result, ack);
    }));

    socket.on('queue:reorder', safe(({ orderedIds }, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const result = reorderQueueItems({
        sessionId,
        actorKey: `socket:${socket.id}`,
        orderedIds,
      });
      sendResult(io, socket, result, ack);
    }));

    socket.on('queue:vote', safe(({ itemId, voterId }, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const result = voteQueueItem({
        sessionId,
        actorKey: `socket:${socket.id}`,
        itemId,
        voterId,
      });
      sendResult(io, socket, result, ack);
    }));

    // ── Playback control (display client) ──────────────────────────────────
    socket.on('playback:next', safe((_, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const nowPlaying = markPlaying(sessionId);
      const queue      = getQueue(sessionId);
      io.to(sessionId).emit('playback:started', { nowPlaying, queue });
      ack?.({ ok: true, nowPlaying });
    }));

    socket.on('playback:skip', safe((_, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const nowPlaying = skipCurrent(sessionId);
      const queue      = getQueue(sessionId);
      io.to(sessionId).emit('playback:started', { nowPlaying, queue });
      ack?.({ ok: true, nowPlaying });
    }));

    // Broadcast current playback time to phone clients (for lyrics follow-along)
    socket.on('playback:tick', ({ currentTime, duration } = {}) => {
      const { sessionId } = socket.data;
      if (!sessionId) return;
      if (!Number.isFinite(currentTime) || !Number.isFinite(duration)) return;
      // Broadcast to everyone else in the session (not back to display)
      socket.to(sessionId).emit('playback:tick', { currentTime, duration });
    });

    // Nudge lyrics timing from any client in the session
    socket.on('lyrics:offset', ({ delta } = {}) => {
      const { sessionId } = socket.data;
      if (!sessionId || typeof delta !== 'number' || !Number.isFinite(delta)) return;
      const clamped = Math.max(-5000, Math.min(5000, delta));
      socket.to(sessionId).emit('lyrics:offset', { delta: clamped });
    });

    socket.on('playback:ended', safe((_, ack) => {
      const { sessionId } = socket.data;
      if (!sessionId) { ack?.({ error: 'Not in a session' }); return; }
      const nowPlaying = markPlaying(sessionId);
      const queue      = getQueue(sessionId);
      io.to(sessionId).emit('playback:started', { nowPlaying, queue });
      ack?.({ ok: true, nowPlaying });
    }));

    // ── Mic state ───────────────────────────────────────────────────────────
    socket.on('mic:connected', ({ peerId, singerName } = {}) => {
      const { sessionId } = socket.data;
      if (!sessionId || typeof peerId !== 'string') return;
      socket.to(sessionId).emit('mic:connected', { peerId, singerName, socketId: socket.id });
    });

    socket.on('mic:disconnected', ({ peerId } = {}) => {
      const { sessionId } = socket.data;
      if (!sessionId) return;
      socket.to(sessionId).emit('mic:disconnected', { peerId, socketId: socket.id });
    });

    // ── Disconnect ──────────────────────────────────────────────────────────
    socket.on('disconnect', () => {
      console.log(`🔌 Socket disconnected: ${socket.id}`);
      clearRateLimit(`socket:${socket.id}`);
      const { sessionId } = socket.data || {};
      if (sessionId) {
        socket.to(sessionId).emit('mic:disconnected', { socketId: socket.id });
      }
    });
  });
}
