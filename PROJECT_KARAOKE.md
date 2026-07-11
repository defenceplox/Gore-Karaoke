# 🎤 Gore Karaoke — Project File

## Summary
A self-hosted karaoke system that runs on your local network. TV display (Electron fullscreen window), phone remote (PWA), and real-time queue with WebRTC phone mics. Now packaged as a cross-platform Electron app.

## Architecture
- **Electron shell** (`electron/main.js`) — spawns Express server, opens fullscreen display window
- **Server** (Express + Socket.io + PeerJS) — API, real-time queue, WebRTC signaling
- **Display client** (React 19 + Vite) — fullscreen TV view with YouTube/CDG playback, lyrics overlay, stage visualizer
- **Mobile client** (React 19 + Vite + PWA) — search, queue, phone mic, history, CDG upload

## Key Features
- Dual HTTP (3000) + HTTPS (3443) — phone mic works with one-tap through browser warning
- Session PIN + QR code joining
- YouTube search with yt-dlp fallback for embed-blocked videos
- CDG+MP3 support with canvas rendering
- LRC / UltraStar lyrics with syllable-level highlighting
- WebRTC phone-as-mic with reverb + compressor audio mixer
- Drag-to-reorder queue with vote-to-bump

## Cross-Platform Builds
| Command | Output |
|---------|--------|
| `pnpm electron:build:win` | Windows .exe (x64 + ARM64) |
| `pnpm electron:build:mac` | macOS .dmg (x64 + ARM64) |
| `pnpm electron:build:linux` | Linux AppImage (x64 + ARM64) |
| `pnpm electron:build:all` | All platforms |

## File Structure
```
Gore-Karaoke/
├── electron/              # Electron main process
│   ├── main.js           # App lifecycle, server spawner, window
│   └── preload.js        # Context bridge for renderer
├── electron-builder.yml   # Electron builder config
├── server/src/           # Express + Socket.io + PeerJS
│   ├── index.js          # Dual HTTP/HTTPS server, health endpoint
│   ├── routes/           # songs, queue, sessions, upload
│   ├── socket/           # Socket.io event handlers
│   └── lib/              # certGen, cleanup, lyrics, youtube, ytdlp
├── client/
│   ├── display/          # TV React app (fullscreen)
│   └── mobile/           # Phone PWA (search, queue, mic, upload)
├── scripts/run.sh        # Native Linux launcher
└── .env                  # Environment config
```

## API Endpoints
| Endpoint | Method | Description |
|----------|--------|-------------|
| `/health` | GET | Health check (used by Electron + Docker) |
| `/api/sessions` | POST | Create session, returns PIN |
| `/api/sessions/:pin` | GET | Look up session by PIN |
| `/api/songs/search?q=` | GET | Search YouTube + local CDG songs |
| `/api/songs/lyrics` | GET | Fetch LRC lyrics from LRCLIB |
| `/api/songs/ytproxy` | GET | Proxy yt-dlp audio stream |
| `/api/queue` | GET/POST | Get/add to queue |
| `/api/queue/reorder` | PATCH | Drag-to-reorder |
| `/api/queue/:id/vote` | POST | Vote + bump |
| `/api/queue/history` | GET | Session history |
| `/api/upload` | POST | Upload CDG+MP3 files |

## Key Ports
- HTTP: 3000 (queue/search/history)
- HTTPS: 3443 (phone mic)
- Dev Display: 3001 (Vite)
- Dev Mobile: 3002 (Vite)

## Dev Commands
```bash
pnpm dev              # Run all in dev mode (concurrently)
pnpm build            # Build React clients
pnpm start            # Start server in production
pnpm electron:dev     # Build + run in Electron
```

## Notes
- Port 3000 is preferred for phones (no cert warning)
- Port 3443 adds one-tap browser warning for mic support
- Self-signed certs auto-generate via node-forge
- yt-dlp required for YouTube fallback playback
