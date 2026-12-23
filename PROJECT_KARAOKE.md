# 🎤 Gore Karaoke — Project File

## Summary
A self-hosted karaoke system that runs on the local network. TV display (web/Electron fullscreen), phone remote (PWA), and a real-time queue with WebRTC phone mics. Runs on Node.js 22+ with no native addons/node-gyp.

## Architecture
- **Electron shell** (`electron/main.js`) — spawns the bundled Express server, opens fullscreen display window
- **Server** (Express + Socket.io + PeerJS) — API, real-time queue, WebRTC signaling, HTTP 3000 + HTTPS 3443
- **Storage** — SQLite via Node built-in `node:sqlite` (`server/data/karaoke.db`); uploaded CDG+MP3 files in `server/public/songs/<session>/`
- **Certs** — Node built-in `crypto` X.509 generator (`server/src/lib/certGen.js`), local CA + server cert in `certs/`
- **Display client** (React 19 + Vite) — fullscreen TV view with YouTube/CDG playback, lyrics overlay, stage visualizer
- **Mobile client** (React 19 + Vite + PWA) — search, queue, phone mic, history, CDG upload
- **Docker** — multi-stage `Dockerfile` + `docker-compose.yml` (runtime server + built clients + arch-matched yt-dlp)

## Key Features
- Dual HTTP (3000) + HTTPS (3443) — phone mic works with one-tap through browser warning
- Session PIN + QR code joining; display derives LAN join URL from `/api/server-info`
- YouTube search with yt-dlp fallback for embed-blocked videos (validated video IDs, timeout, concurrency cap, `/health` status)
- CDG+MP3 pair upload (field `files`, validated extension + magic bytes + quotas, randomized stored names, indexed from disk on restart)
- LRC / UltraStar lyrics with syllable-level highlighting
- WebRTC phone-as-mic with reverb + compressor audio mixer
- Drag-to-reorder queue with vote-to-bump; REST and Socket share one validation/rate-limit service

## Cross-Platform Builds
| Command | Output |
|---------|--------|
| `pnpm electron:build:win` | Windows .exe (x64 + ARM64) |
| `pnpm electron:build:mac` | macOS .dmg (x64 + ARM64) |
| `pnpm electron:build:linux` | Linux AppImage (x64 + ARM64) |
| `pnpm electron:build:all` | All platforms |
| `docker compose up -d --build` | Linux amd64/arm64 container |

## File Structure
```
Gore-Karaoke/
├── electron/              # Electron main process
│   ├── main.js           # App lifecycle, server spawner, window
│   └── preload.js        # Context bridge for renderer
├── electron-builder.yml   # Electron builder config
├── server/src/           # Express + Socket.io + PeerJS
│   ├── index.js          # Dual HTTP/HTTPS server, health, server-info
│   ├── config.js         # Env + path resolution
│   ├── routes/           # songs, queue, sessions, upload
│   ├── socket/           # Socket.io event handlers
│   ├── db/               # node:sqlite schema + queries
│   └── lib/              # certGen, security, rateLimit, queueService,
│                         # songIndex, cleanup, lyrics, youtube, ytdlp
├── client/
│   ├── display/          # TV React app (fullscreen)
│   └── mobile/           # Phone PWA (search, queue, mic, upload)
├── scripts/
│   ├── run.sh            # Native Linux/macOS launcher
│   ├── smoke.mjs         # Isolated smoke test (pnpm smoke)
│   ├── lint.mjs          # Syntax check baseline (pnpm lint)
│   └── build-server.mjs  # esbuild server bundle for Electron
├── Dockerfile
├── docker-compose.yml
├── launch.ps1 / launch.bat
└── .env.example
```

## API Endpoints
| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check + component checks (DB, songs, HTTPS, yt-dlp) |
| `/api/server-info` | GET | LAN IPs + HTTP/HTTPS ports |
| `/api/sessions` | POST | Create session, returns PIN |
| `/api/sessions/:pin` | GET | Look up session by PIN |
| `/api/songs/search?q=` | GET | Search YouTube + local CDG songs |
| `/api/songs/local` | GET | List indexed local CDG songs |
| `/api/songs/lyrics` | GET | Fetch LRC lyrics from LRCLIB |
| `/api/songs/ytproxy` | GET | Proxy yt-dlp audio stream |
| `/api/queue` | GET/POST | Get/add to queue |
| `/api/queue/:id` | DELETE | Remove queued item |
| `/api/queue/reorder` | PATCH | Drag-to-reorder |
| `/api/queue/:id/vote` | POST | Vote + bump |
| `/api/queue/history` | GET | Session history |
| `/api/upload` | POST | Upload CDG+MP3 pairs (`files` field) |

## Key Ports
- HTTP: 3000 (queue/search/history)
- HTTPS: 3443 (phone mic)
- Dev Display: 3001 (Vite)
- Dev Mobile: 3002 (Vite)

## Dev Commands
```bash
pnpm dev              # Run all in dev mode (concurrently)
pnpm lint             # Syntax baseline check
pnpm build            # Build React clients
pnpm build:server     # Bundle server for Electron (untracked dist-server/)
pnpm smoke            # Isolated smoke test
pnpm start            # Start server in production
pnpm electron:dev     # Build + run in Electron
```

## Notes
- Node.js 22 LTS (>= 22.9) required; no Python/MSVC/node-gyp/better-sqlite3
- Port 3000 is preferred for phones (no cert warning)
- Port 3443 adds one-tap browser warning for mic support
- Self-signed certs auto-generate via Node `crypto` into `certs/`
- yt-dlp is optional for YouTube fallback playback; `/health` reports status/version
- Local song index is rebuilt from `server/public/songs/` on startup
