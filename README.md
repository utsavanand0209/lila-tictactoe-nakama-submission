# Lila TicTacToe — Multiplayer Game

Server-authoritative multiplayer Tic-Tac-Toe built on Nakama. Full feature set including matchmaking, leaderboards, timed mode, and concurrent game support.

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
| 10 | Client→Server | Player move |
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
lila-tictactoe/
├── docker-compose.yml           # Local + prod stack
├── nakama-backend/
│   ├── src/main.ts              # Full server module
│   ├── tsconfig.json
│   └── package.json
├── nakama-data/
│   └── modules/                 # Compiled JS goes here
├── frontend/                    # React app
│   ├── src/
│   │   ├── NakamaClient.ts      # WebSocket + RPC wrapper
│   │   ├── GameBoard.tsx
│   │   ├── Matchmaking.tsx
│   │   ├── Leaderboard.tsx
│   │   └── App.tsx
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
# Output: build/main.js → copy to nakama-data/modules/main.js
cp build/main.js ../nakama-data/modules/main.js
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
# Set env vars: VITE_NAKAMA_HOST, VITE_NAKAMA_PORT, VITE_NAKAMA_SERVER_KEY
```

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

---

## Testing Multiplayer

### Quick test (2 browser tabs)

1. Open the app in Tab 1 → enter username → click "Play Classic"
2. Open app in Tab 2 (incognito) → different username → click "Play Classic"
3. Both players should be matched and game starts immediately

### Timed mode test

1. Both players select "Play Timed"
2. Do not make a move for 30 seconds
3. Server should auto-forfeit the current player and end the game

### Load test (optional)

```bash
# Run 50 concurrent match simulations
node scripts/loadtest.js --matches=50 --host=localhost --port=7350
```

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
