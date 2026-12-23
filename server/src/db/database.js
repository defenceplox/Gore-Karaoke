import { DatabaseSync } from 'node:sqlite';
import path from 'path';
import fs from 'fs';
import { DB_PATH } from '../config.js';

let db;

export function getDb() {
  if (!db) throw new Error('Database not initialised — call initDb() first');
  return db;
}

export function initDb() {
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id          TEXT PRIMARY KEY,
      pin         TEXT NOT NULL UNIQUE,
      created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
      last_active INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS queue_items (
      id           TEXT PRIMARY KEY,
      session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      song_id      TEXT NOT NULL,
      song_title   TEXT NOT NULL,
      artist_name  TEXT NOT NULL,
      source       TEXT NOT NULL CHECK(source IN ('youtube','cdg')),
      youtube_id   TEXT,
      mp3_url      TEXT,
      cdg_url      TEXT,
      lyrics_data  TEXT,
      singer_name  TEXT NOT NULL DEFAULT 'Anonymous',
      position     INTEGER NOT NULL DEFAULT 0,
      added_at     INTEGER NOT NULL DEFAULT (unixepoch()),
      status       TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','playing','done','skipped'))
    );

    CREATE INDEX IF NOT EXISTS idx_queue_session
      ON queue_items(session_id, position);

    CREATE TABLE IF NOT EXISTS votes (
      id          TEXT PRIMARY KEY,
      queue_item_id TEXT NOT NULL REFERENCES queue_items(id) ON DELETE CASCADE,
      voter_id    TEXT NOT NULL,
      created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE(queue_item_id, voter_id)
    );
  `);

  console.log('📦 Database initialised (node:sqlite):', DB_PATH);
  return db;
}

export function closeDb() {
  if (!db) return;
  try { db.close(); } catch { /* ignore */ }
  db = null;
}

/** Run fn inside a SQLite transaction (node:sqlite has no .transaction helper). */
export function transaction(fn) {
  const d = getDb();
  d.exec('BEGIN');
  try {
    const result = fn(d);
    d.exec('COMMIT');
    return result;
  } catch (err) {
    try { d.exec('ROLLBACK'); } catch { /* ignore rollback error */ }
    throw err;
  }
}
