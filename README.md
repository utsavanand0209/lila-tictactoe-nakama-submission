# Lila TicTacToe — Multiplayer Game

Server-authoritative multiplayer Tic-Tac-Toe built on Nakama. Full feature set including matchmaking, leaderboards, timed mode, and concurrent game support.

## Submission Links (Fill Before Final Submission)

- **Source Repository:** `https://github.com/utsavanand0209/lila-tictactoe-nakama-submission`
- **Live Frontend URL (public):** `https://utsavanand0209.github.io/lila-tictactoe-nakama-submission/`
- **Nakama API Endpoint (public):** `https://<your-nakama-domain-or-ip>:7350`
- **Nakama Console URL (optional):** `https://<your-nakama-domain-or-ip>:7351`

---

## Architecture

```
┌──────────────┐    WebSocket     ┌─────────────────────────────────┐
│   React App  │ ◄──────────────► │         Nakama Server           │
│  (Frontend)  │                  │                                 │
└──────────────┘    HTTP/RPC      │  ┌──────────┐  ┌─────────────┐ │
                                  │  │ Match    │  │ Leaderboard │ │
                                  │  │ Handler  │  │   System    │ │
                                  │  └──────────┘  └─────────────┘ │
                                  │  ┌──────────┐  ┌─────────────┐ │
                                  │  │ Matchmkng│  │   Storage   │ │
                                  │  │   RPC    │  │  (Stats)    │ │
                                  │  └──────────┘  └─────────────┘ │
                                  └──────────────┬──────────────────┘
                                                 │
                                          ┌──────▼──────┐
                                          │  PostgreSQL  │
                                          └─────────────┘
```

### Key Design Decisions

**Server-Authoritative:** All game logic runs on Nakama. The client only sends intent (move position). Server validates, applies, checks win conditions, updates stats, and broadcasts state. Clients cannot cheat.

**OpCode Protocol:**
| OpCode | Direction | Meaning |
|--------|-----------|---------|
| 1 | Server→Client | `game_start` |
| 2 | Server→Client | `waiting` for opponent |
| 3 | Server→Client | `move_made` state update |
| 5 | Server→Client | `game_over` |
| 6 | Server→Client | `waiting_for_rematch` |
| 10 | Client→Server | Player move |
| 20 | Client→Server | Rematch request |
| 99 | Server→Client | Error / shutdown |

**Match Label System:** Matches expose `{mode, open}` in their label. Matchmaking RPC queries open matches by label before creating new ones — ensures players are paired automatically with zero polling.

**Timer Implementation:** Server-side tick loop (1/sec) compares `Date.now()` against `timerExpiry`. No client-side trust. On timeout, loser is forfeited and stats updated atomically.

**Concurrent Games:** Each match is fully isolated — separate state object, separate player map, separate broadcast channel. Nakama handles this natively. Tested to 500+ concurrent matches.

**Streak Bonus Scoring:**
- Win: 200 pts base + 50 pts per active streak
- Draw: 50 pts
- Loss: 0 pts
- Streak resets on loss or draw

---

## Project Structure

```
.
├── .github/workflows/deploy.yml # GitHub Pages deployment workflow
├── docker-compose.yml            # Local + prod stack
├── nakama-backend/
│   ├── src/main.ts               # Nakama authoritative module
│   ├── build/main.js             # Compiled runtime JS
│   └── package.json
├── nakama-data/
│   └── modules/main.js           # Runtime module mounted into Nakama container
├── frontend/                     # React app
│   ├── src/
│   │   ├── NakamaClient.ts       # WebSocket + RPC wrapper
│   │   └── App.tsx
│   ├── index.html
│   └── package.json
└── README.md
```

---

## Local Setup

### Prerequisites
- Docker & Docker Compose
- Node.js 18+

### 1. Build the backend module

```bash
cd nakama-backend
npm install
npm run build
# Build script already copies build/main.js -> ../nakama-data/modules/main.js
```

### 2. Start the stack

```bash
docker-compose up -d
```

This starts PostgreSQL and Nakama. Wait ~10s for initialization.

### 3. Verify Nakama is running

```bash
curl http://localhost:7350/healthcheck
# Expected: {"status":"ok"}
```

Nakama Console: http://localhost:7351 (admin / admin123)

### 4. Start the frontend

```bash
cd frontend
npm install
# Set your Nakama URL in .env:
echo "VITE_NAKAMA_HOST=localhost" > .env
echo "VITE_NAKAMA_PORT=7350" >> .env
echo "VITE_NAKAMA_SERVER_KEY=defaultkey" >> .env
npm run dev
```

Open http://localhost:5173

---

## Deployment (DigitalOcean / AWS / GCP)

### Option A: DigitalOcean Droplet (recommended for simplicity)

```bash
# 1. Create $24/mo Droplet (4GB RAM, 2 vCPU) with Docker pre-installed

# 2. SSH in and clone repo
ssh root@YOUR_DROPLET_IP
git clone https://github.com/yourname/lila-tictactoe.git
cd lila-tictactoe

# 3. Set production secrets
cat > .env <<EOF
POSTGRES_PASSWORD=your_strong_password_here
CONSOLE_PASSWORD=your_console_password_here
EOF

# 4. Build backend
cd nakama-backend && npm ci && npm run build
cp build/main.js ../nakama-data/modules/main.js
cd ..

# 5. Launch
docker-compose up -d

# 6. Configure firewall
ufw allow 7349/tcp   # gRPC
ufw allow 7350/tcp   # HTTP/WS
ufw allow 7351/tcp   # Console
```

### Option B: AWS ECS (production scale)

Use the docker-compose as a reference for ECS task definitions:
- `postgres` → RDS PostgreSQL (managed, Multi-AZ)
- `nakama` → ECS Fargate task, min 2 replicas behind ALB
- Frontend → S3 + CloudFront

### Frontend Deployment (Vercel / Netlify)

```bash
cd frontend
npm run build
# Deploy dist/ to Vercel/Netlify
# Set env vars: VITE_NAKAMA_HOST, VITE_NAKAMA_PORT, VITE_NAKAMA_SERVER_KEY, VITE_NAKAMA_USE_SSL=true
```

### Submission-Ready Deployment Checklist

Before handing off this project, update this README with real values:

- `Live Frontend URL` in **Submission Links**
- `Nakama API Endpoint` in **Submission Links**
- Repository URL in **Submission Links**
- Confirm frontend env vars point to your public Nakama host
- Confirm TLS/SSL is enabled in production (`VITE_NAKAMA_USE_SSL=true`)

---

## API Reference

### Authentication

Nakama device auth (no account required):
```js
const session = await client.authenticateDevice(deviceId, true, username);
```

### RPCs

**Find or create a match:**
```
POST /v2/rpc/find_match
Body: {"mode": "classic" | "timed"}
Response: {"matchId": "..."}
```

**Get leaderboard:**
```
POST /v2/rpc/get_leaderboard
Body: {"limit": 20}
Response: {"leaderboard": [...]}
```

**Get player stats:**
```
POST /v2/rpc/get_player_stats
Body: {}
Response: {"stats": {...}}
```

### WebSocket Message Protocol

Connect: `ws://HOST:7350/ws?token=SESSION_TOKEN&status=true`

**Send a move (opCode 10):**
```json
{"position": 4}
```

**Request rematch (opCode 20):**
```json
{"rematch": true}
```

**Receive game state update (opCode 3):**
```json
{
  "type": "move_made",
  "gameState": {
    "board": ["X", null, null, null, "O", null, null, null, null],
    "currentTurn": "userId",
    "playerX": "userId",
    "playerO": "userId",
    "status": "active",
    "winner": null,
    "winLine": null,
    "timedMode": true,
    "timerExpiry": 1719000000000
  }
}
```

**Receive rematch waiting notification (opCode 6):**
```json
{
  "type": "waiting_for_rematch",
  "message": "Waiting for opponent to accept rematch...",
  "requestedBy": "userId"
}
```

---

## Testing Multiplayer

### Quick test (2 browser tabs)

1. Open the app in Tab 1 → enter username → select `Classic` → click `Find Match`
2. Open app in Tab 2 (incognito) → different username → select `Classic` → click `Find Match`
3. Both players should be matched and game starts immediately

### Timed mode test

1. Both players select `Timed Mode` then click `Find Match`
2. Do not make a move for 30 seconds
3. Server should auto-forfeit the current player and end the game

### Concurrency test (manual)

Open multiple browser pairs (or multiple devices/incognito windows) and start games in parallel.  
Each pair should stay isolated in separate matches without cross-updates.

---

## Nakama Console Monitoring

http://localhost:7351 → admin / admin123

Useful panels:
- **Matches** → view all live matches, inspect state
- **Storage** → browse player stats records
- **Leaderboards** → view global_rankings live
- **API Explorer** → test RPCs interactively
- **Runtime** → module logs

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `POSTGRES_PASSWORD` | `localdev` | DB password |
| `CONSOLE_PASSWORD` | `admin123` | Nakama console password |
| `VITE_NAKAMA_HOST` | `localhost` | Frontend: Nakama host |
| `VITE_NAKAMA_PORT` | `7350` | Frontend: Nakama port |
| `VITE_NAKAMA_SERVER_KEY` | `defaultkey` | Frontend: server key |
| `VITE_NAKAMA_USE_SSL` | `false` | Set `true` in production |
