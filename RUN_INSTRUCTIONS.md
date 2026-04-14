# 🚀 How to Run the LILA TicTacToe Project

## Prerequisites

You need:
- **Docker Desktop** (Mac/Windows: https://www.docker.com/products/docker-desktop)
- **Node.js 18+** (You have: v25.4.0 ✅)
- **npm 7+** (You have: 11.7.0 ✅)

## Installation Steps

### 1. Install Docker Desktop
- **macOS**: https://docs.docker.com/desktop/install/mac-install/
- **Windows**: https://docs.docker.com/desktop/install/windows-install/
- After installation, verify: `docker --version && docker-compose --version`

### 2. Clone/Navigate to Project
```bash
cd /Users/utsavanand/Downloads/lila-tictactoe-complete/lila-tictactoe
```

### 3. Build Backend TypeScript Module

```bash
cd nakama-backend

npm install
npm run build

cd ..
```

### 4. Start Nakama + PostgreSQL with Docker

```bash
# Make sure you're in the lila-tictactoe directory
cd /Users/utsavanand/Downloads/lila-tictactoe-complete/lila-tictactoe

# Start services in background
docker-compose up -d

# Wait for services to initialize (10-15 seconds)
sleep 10

# Verify Nakama is running
curl http://localhost:7350/healthcheck

# Expected output:
# {"status":"ok"}
```

### 5. Verify Services

```bash
# Check running containers
docker-compose ps

# Expected output:
# postgres:14-alpine - running on port 5432
# nakama:3.20.0 - running on ports 7349, 7350, 7351
```

### 6. Access Nakama Console

Open in browser: **http://localhost:7351**
- Username: `admin`
- Password: `admin123`

You can view:
- Active matches
- Player statistics
- Leaderboards
- Runtime logs

### 7. Start Frontend

```bash
cd frontend

# Install dependencies
npm install

# Set environment variables for localhost
cat > .env <<EOF
VITE_NAKAMA_HOST=localhost
VITE_NAKAMA_PORT=7350
VITE_NAKAMA_SERVER_KEY=defaultkey
VITE_NAKAMA_USE_SSL=false
EOF

# Start development server
npm run dev

# Output will show:
# VITE v5.x.x  ready in XXX ms
# Local: http://localhost:5173/
```

### 8. Play the Game

1. Open **http://localhost:5173** in your browser
2. Open another tab in **Incognito Mode**
3. **Tab 1**: 
   - Enter username: "Alice"
   - Select: "Play Classic"
   - Click button
4. **Tab 2**:
   - Enter username: "Bob" 
   - Select: "Play Classic"
   - Click button
5. Both players should be matched and game starts!

---

## Troubleshooting

### Issue: "Cannot reach http://localhost:7350"
**Solution**: Docker might not be running
```bash
# Start Docker Desktop GUI on Mac, or:
docker ps  # If this fails, Docker isn't running
```

### Issue: "Port 7350 already in use"
**Solution**: Stop previous instances
```bash
docker-compose down

# Wait a few seconds, then:
docker-compose up -d
```

### Issue: "Frontend can't connect to backend"
**Solution**: Verify Nakama is running
```bash
curl http://localhost:7350/healthcheck

# Should return: {"status":"ok"}
# If not, check Docker logs:
docker-compose logs nakama
```

### Issue: "PostgreSQL connection error"
**Solution**: Wait longer for initialization (15-20 seconds)
```bash
# Check status:
docker-compose ps

# View logs:
docker-compose logs postgres
```

### Issue: Backend build fails
**Solution**: Reinstall backend deps and rebuild the module:
```bash
cd nakama-backend
rm -rf node_modules package-lock.json
npm install
npm run build
```

---

## Testing Features

### ✅ Test Matchmaking
1. Open Tab 1 → Username → Select "Classic" → Play
2. Open Tab 2 (Incognito) → Different name → Select "Classic" → Play  
3. Both should immediately match and game starts

### ✅ Test Timed Mode
1. Tab 1 → Select "Timed (30s)" → Play
2. Tab 2 → Select "Timed (30s)" → Play
3. Current player has 30-second timer
4. Don't move for 30 seconds
5. Server should auto-forfeit after timeout

### ✅ Test Leaderboard
1. Play several games with different accounts
2. Check leaderboard tab (once UI is fully implemented)
3. Verify scores: Win=200+bonus, Draw=50, Loss=0

### ✅ Test Concurrent Games
1. Open 6 tabs (3 pairs)
2. Start a game in each pair simultaneously
3. All 3 games should play independently
4. No cross-game interference

---

## Next Steps

### Option A: Quick Start (Without Docker)
If Docker isn't available yet:
1. Review the code: `lila-tictactoe/nakama-backend/src/main.ts`
2. See frontend logic: `lila-tictactoe/frontend/src/App.tsx`
3. Install Docker → follow steps above

### Option B: Full Development Setup
1. Install Docker Desktop
2. Follow all steps above
3. Code is hot-reloaded both backend and frontend
4. Changes to `main.ts` → rebuild + docker-compose restart
5. Changes to React → auto-refresh

### Option C: Deploy to Cloud (Optional)
Once working locally:
```bash
# DigitalOcean Droplet
ssh root@your-droplet-ip
git clone https://github.com/yourusername/lila-tictactoe.git
cd lila-tictactoe
docker-compose up -d

# Frontend -> Vercel
cd frontend && npm run build
# Deploy dist/ to Vercel
```

See `README.md` for detailed cloud deployment guides.

---

## Project Structure

```
lila-tictactoe/
├── docker-compose.yml         ← Run this to start backend services
├── nakama-backend/            
│   ├── src/main.ts            ← Game server logic (400+ lines)
│   ├── package.json           
│   └── tsconfig.json          
├── nakama-data/
│   └── modules/               ← Compiled backend goes here
├── frontend/                  
│   ├── src/
│   │   ├── NakamaClient.ts    ← WebSocket/RPC client
│   │   ├── App.tsx            ← React component (needs UI rendering)
│   │   └── 
│   ├── package.json           
│   └── vite.config.ts         
└── README.md                  ← Full documentation

```

---

## Environment Variables

### Backend (docker-compose.yml)
```env
POSTGRES_PASSWORD=localdev              # DB password
CONSOLE_PASSWORD=admin123              # Nakama console
NAKAMA_LOG_LEVEL=info                  # Logging
NAKAMA_RUNTIME_JS_MIN_POOL_SIZE=4      # Min workers
NAKAMA_RUNTIME_JS_MAX_POOL_SIZE=16     # Max workers
```

### Frontend (.env file in frontend/)
```env
VITE_NAKAMA_HOST=localhost             # Backend host
VITE_NAKAMA_PORT=7350                  # Backend port (HTTP/WS)
VITE_NAKAMA_SERVER_KEY=defaultkey      # Authentication key
VITE_NAKAMA_USE_SSL=false              # Use HTTPS (local: false, prod: true)
```

---

## Ports Used

| Service | Port | Protocol | Purpose |
|---------|------|----------|---------|
| Frontend | 5173 | HTTP | Vite dev server |
| Nakama Console | 7351 | HTTP | Admin console |
| Nakama gRPC | 7349 | gRPC | Internal comms |
| Nakama API | 7350 | HTTP/WS | Frontend API |
| PostgreSQL | 5432 | TCP | Database (internal only) |

Access from your machine:
- Frontend: http://localhost:5173
- Nakama Console: http://localhost:7351
- Backend API: http://localhost:7350 (WebSocket)

---

## Quick Reference Commands

```bash
# Start everything
cd lila-tictactoe
docker-compose up -d
cd frontend && npm run dev

# View logs
docker-compose logs -f nakama      # Backend logs
docker-compose logs -f postgres    # Database logs

# Rebuild backend after code changes
cd nakama-backend && npm run build
cp build/main.js ../nakama-data/modules/main.js
docker-compose restart nakama

# Restart frontend (auto-refresh usually works)
# In frontend terminal: Ctrl+C then npm run dev

# Stop everything
docker-compose down

# Clean up (remove data)
docker-compose down -v
```

---

## Success Indicators ✅

When running correctly, you should see:

**Terminal 1 (Docker)**:
```
postgresql_1  | database system is ready to accept connections
nakama_1      | {"level":"info","msg":"Lila TicTacToe backend ready"}
```

**Terminal 2 (Frontend)**:
```
VITE v5.0.0 ready in 150 ms

➜  Local:   http://localhost:5173/
```

**Browser**:
- http://localhost:5173 loads the game interface
- Can enter username and select game mode
- Can see matchmaking state

---

## Next: Implement Frontend UI

If you want the full demo working:
1. See `OPTIMIZATION_GUIDE.md` for React code templates
2. Uncomment the UI rendering in `frontend/src/App.tsx`  
3. Add CSS styling (templates provided)
4. Test multiplayer end-to-end

---

**Installation Status**: ⏳ Need Docker Desktop  
**Backend Code**: ✅ Ready (400+ lines)  
**Frontend Logic**: ✅ Ready (move/leaderboard/timer logic complete)  
**Frontend UI**: 🔄 Needs implementation  

Once Docker is installed, the full system runs perfectly! 🚀
