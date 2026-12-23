import express from 'express';
import { getSessionByPin, getNowPlaying, getHistory } from '../db/queries.js';
import {
  getSessionQueue,
  addSongToQueue,
  removeQueueItem,
  reorderQueueItems,
  voteQueueItem,
} from '../lib/queueService.js';
import { clientKey } from '../lib/security.js';

const router = express.Router();

// Helper: emit a queue update to everyone in the session via Socket.io if available.
// io is attached to the Express app as app.set('io', io) in index.js.
function broadcastQueueUpdate(req, sessionId, queue) {
  const io = req.app.get('io');
  if (io) io.to(sessionId).emit('queue:update', { queue });
}

function sendResult(req, res, result) {
  if (!result.ok) {
    const body = { error: result.error };
    if (result.duplicate) body.duplicate = true;
    return res.status(result.status || 400).json(body);
  }
  broadcastQueueUpdate(req, req.session.id, result.queue);
  res.json({ ok: true, queue: result.queue });
}

// Middleware: resolve session from PIN header or query param
router.use((req, res, next) => {
  const pin = req.headers['x-session-pin'] || (typeof req.query.pin === 'string' ? req.query.pin : null);
  if (!pin) return res.status(400).json({ error: 'Missing session PIN' });
  const session = getSessionByPin(String(pin));
  if (!session) return res.status(404).json({ error: 'Session not found' });
  req.session = session;
  next();
});

// GET /api/queue
router.get('/', (req, res) => {
  const queue      = getSessionQueue(req.session.id);
  const nowPlaying = getNowPlaying(req.session.id);
  res.json({ ok: true, queue, nowPlaying });
});

// POST /api/queue
router.post('/', (req, res) => {
  const { songData, singerName } = req.body || {};
  if (!songData) return res.status(400).json({ error: 'Missing songData' });
  const result = addSongToQueue({
    sessionId: req.session.id,
    actorKey: clientKey(req),
    songData,
    singerName,
  });
  sendResult(req, res, result);
});

// DELETE /api/queue/:itemId
router.delete('/:itemId', (req, res) => {
  const result = removeQueueItem({ sessionId: req.session.id, itemId: req.params.itemId });
  sendResult(req, res, result);
});

// PATCH /api/queue/reorder
router.patch('/reorder', (req, res) => {
  const { orderedIds } = req.body || {};
  const result = reorderQueueItems({
    sessionId: req.session.id,
    actorKey: clientKey(req),
    orderedIds,
  });
  sendResult(req, res, result);
});

// POST /api/queue/:itemId/vote
router.post('/:itemId/vote', (req, res) => {
  const { voterId } = req.body || {};
  const result = voteQueueItem({
    sessionId: req.session.id,
    actorKey: clientKey(req),
    itemId: req.params.itemId,
    voterId,
  });
  sendResult(req, res, result);
});

// GET /api/queue/history — songs that have finished or been skipped this session
router.get('/history', (req, res) => {
  const history = getHistory(req.session.id);
  res.json({ ok: true, history });
});

export default router;
