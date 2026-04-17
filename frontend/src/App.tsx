import { useState, useEffect, useRef, useCallback } from "react";
import { NakamaClient, GameState, LeaderboardEntry } from "./NakamaClient";

// ─── Config ────────────────────────────────────────────────────────────────────
const NAKAMA_HOST = import.meta.env.VITE_NAKAMA_HOST || "localhost";
const NAKAMA_PORT = import.meta.env.VITE_NAKAMA_PORT || "7350";
const NAKAMA_KEY  = import.meta.env.VITE_NAKAMA_SERVER_KEY || "defaultkey";
const USE_SSL     = import.meta.env.VITE_NAKAMA_USE_SSL === "true";

const client = new NakamaClient(NAKAMA_HOST, NAKAMA_PORT, NAKAMA_KEY, USE_SSL);

type Screen = "login" | "matchmaking" | "game";
type Mode = "classic" | "timed";

interface PlayerStats {
  wins: number; losses: number; draws: number;
  score: number; winStreak: number; bestWinStreak: number; totalGames: number;
}

export default function App() {
  const [screen, setScreen] = useState<Screen>("login");
  const [username, setUsername] = useState(() => localStorage.getItem("lila_username") || "");
  const [mode, setMode] = useState<Mode>("classic");
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myStats, setMyStats] = useState<PlayerStats>({ wins:0,losses:0,draws:0,score:0,winStreak:0,bestWinStreak:0,totalGames:0 });
  const [tab, setTab] = useState<"game"|"lb"|"stats">("game");
  const [timerPct, setTimerPct] = useState(100);
  const [timerSecs, setTimerSecs] = useState(30);
  const [gameOverData, setGameOverData] = useState<{ show:boolean; won:boolean; draw:boolean; score:number; reason?:string } | null>(null);
  const [hasRequestedRematch, setHasRequestedRematch] = useState(false);
  const [rematchMessage, setRematchMessage] = useState<string | null>(null);
  const [rematchRequestedBy, setRematchRequestedBy] = useState<string | null>(null);

  const userId = useRef<string>("");
  const timerRef = useRef<number>(0);
  const matchIdRef = useRef<string | null>(null);
  const matchmakingPollRef = useRef<number | null>(null);

  const stopMatchmakingPolling = useCallback(() => {
    if (matchmakingPollRef.current !== null) {
      clearInterval(matchmakingPollRef.current);
      matchmakingPollRef.current = null;
    }
  }, []);

  const switchToMatch = useCallback((nextMatchId: string) => {
    if (matchIdRef.current && matchIdRef.current !== nextMatchId) {
      client.leaveMatch(matchIdRef.current);
    }
    matchIdRef.current = nextMatchId;
    setMatchId(nextMatchId);
    client.joinMatch(nextMatchId);
  }, []);

  const hasAutoStarted = useRef(false);

  const loadMyStats = useCallback(async () => {
    try {
      const result = await client.rpc<{ stats: PlayerStats }>("get_player_stats", {});
      if (result?.stats) {
        setMyStats(result.stats);
      }
    } catch {
      // ignore transient errors; stats refresh is best-effort
    }
  }, []);

  // ── Auth + connect ─────────────────────────────────────────────────────────
  const startMatchmaking = useCallback(async () => {
    if (!username.trim()) return;
    const generateDeviceId = () => {
      try {
        if (crypto && crypto.randomUUID) return crypto.randomUUID();
      } catch (e) {}
      return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    };
    const deviceId = localStorage.getItem("lila_device_id") || generateDeviceId();
    localStorage.setItem("lila_device_id", deviceId);
    localStorage.setItem("lila_username", username);
    setGameOverData(null);
    setHasRequestedRematch(false);
    setRematchMessage(null);
    setRematchRequestedBy(null);

    try {
      await client.authenticateDevice(deviceId, true, username);
      userId.current = client.getCurrentUserId();

      await client.connectSocket((_opCode, data) => {
        if (data.type === "game_start" && data.gameState) {
          stopMatchmakingPolling();
          setGameState(data.gameState);
          setGameOverData(null);
          setHasRequestedRematch(false);
          setRematchMessage(null);
          setRematchRequestedBy(null);
          setScreen("game");
          setTab("game");
        } else if (data.type === "move_made" && data.gameState) {
          setGameState({ ...data.gameState });
        } else if (data.type === "game_over" && data.gameState) {
          setGameState({ ...data.gameState });
          clearInterval(timerRef.current);
          setHasRequestedRematch(false);
          setRematchMessage(null);
          setRematchRequestedBy(null);
          resolveGameOver(data.gameState, data.reason);
        } else if (data.type === "waiting_for_rematch") {
          setRematchMessage(data.message || "Waiting for rematch...");
          setRematchRequestedBy(data.requestedBy || null);
          setHasRequestedRematch(data.requestedBy === userId.current);
        } else if (data.type === "waiting") {
          // stay on matchmaking screen
        }
      }, () => {
        stopMatchmakingPolling();
        console.log("Socket disconnected");
      });

      await loadMyStats();
      setScreen("matchmaking");

      const { matchId: mid } = await client.rpc<{ matchId: string }>("find_match", { mode });
      switchToMatch(mid);

      stopMatchmakingPolling();
      matchmakingPollRef.current = window.setInterval(async () => {
        try {
          const { matchId: refreshedMatchId } = await client.rpc<{ matchId: string }>("find_match", { mode });
          if (refreshedMatchId && refreshedMatchId !== matchIdRef.current) {
            switchToMatch(refreshedMatchId);
          }
        } catch {
          // ignore
        }
      }, 1500);
    } catch (e) {
      stopMatchmakingPolling();
      console.error("Matchmaking failed:", e);
    }
  }, [username, mode, loadMyStats, switchToMatch, stopMatchmakingPolling]);

  // ── Move ───────────────────────────────────────────────────────────────────
  const handleMove = useCallback((position: number) => {
    if (!matchId || !gameState || gameState.status !== "active") return;
    if (gameState.currentTurn !== userId.current) return;
    client.sendMove(matchId, position);
  }, [matchId, gameState]);

  const handlePlayAgain = useCallback(() => {
    if (!matchId || !gameState || gameState.status !== "finished" || hasRequestedRematch) return;
    setHasRequestedRematch(true);
    setRematchRequestedBy(userId.current);
    setRematchMessage("Waiting for opponent to accept rematch...");
    client.requestRematch(matchId);
  }, [matchId, gameState, hasRequestedRematch]);

  // ── Game over ──────────────────────────────────────────────────────────────
  function resolveGameOver(gs: GameState, reason?: string) {
    const won = gs.winner === userId.current;
    const draw = gs.winner === "draw";
    let score = 0;
    if (won) score = 200;
    else if (draw) score = 50;
    setGameOverData({ show: true, won, draw, score, reason });
    void loadMyStats();
  }

  // ── Timer ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    clearInterval(timerRef.current);
    if (!gameState?.timedMode || gameState.status !== "active" || !gameState.timerExpiry) return;
    timerRef.current = window.setInterval(() => {
      const rem = Math.max(0, (gameState.timerExpiry! - Date.now()) / 1000);
      setTimerPct((rem / 30) * 100);
      setTimerSecs(Math.ceil(rem));
    }, 100);
    return () => clearInterval(timerRef.current);
  }, [gameState?.timerExpiry, gameState?.status]);

  // ── Leaderboard ────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!hasAutoStarted.current && username.trim()) {
      hasAutoStarted.current = true;
      startMatchmaking();
    }
  }, [username, startMatchmaking]);

  useEffect(() => {
    if (tab !== "lb" || !client) return;
    client.rpc<{ leaderboard: LeaderboardEntry[] }>("get_leaderboard", { limit: 20 })
      .then(r => setLeaderboard(r.leaderboard))
      .catch(() => {});
  }, [tab]);

  useEffect(() => {
    if (screen !== "game" || tab !== "stats") return;
    void loadMyStats();
  }, [screen, tab, loadMyStats]);

  useEffect(() => {
    return () => {
      stopMatchmakingPolling();
      clearInterval(timerRef.current);
    };
  }, [stopMatchmakingPolling]);

  // Render Helpers
  const renderCellContent = (val: string | null) => {
    if (!val) return "";
    return val.toUpperCase();
  };

  // Render
  if (screen === "login") {
    return (
      <div className="glass-panel" style={{ width: "100%", maxWidth: "400px" }}>
        <h1 style={{ color: "var(--accent-color)" }}>Lila TicTacToe</h1>
        <p style={{ color: "var(--text-muted)", marginBottom: "2rem" }}>Who are you?</p>
        <input
          type="text"
          placeholder="Nickname"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && startMatchmaking()}
          style={{ marginBottom: "1rem" }}
        />
        <div className="radio-group">
          <label className="radio-label">
            <input type="radio" checked={mode === "classic"} onChange={() => setMode("classic")} />
            Classic
          </label>
          <label className="radio-label">
            <input type="radio" checked={mode === "timed"} onChange={() => setMode("timed")} />
            Timed Mode
          </label>
        </div>
        <button className="primary" onClick={startMatchmaking} style={{ width: "100%", marginTop: "1rem" }} disabled={!username.trim()}>
          Find Match
        </button>
      </div>
    );
  }

  if (screen === "matchmaking") {
    return (
      <div className="glass-panel" style={{ width: "100%", maxWidth: "400px" }}>
        <h2 className="pulsing" style={{ color: "var(--accent-color)" }}>Finding a random player...</h2>
        <p style={{ color: "var(--text-muted)" }}>Mode: {mode === "timed" ? "Timed (30s)" : "Classic"}</p>
        <button onClick={() => {
          stopMatchmakingPolling();
          if (matchIdRef.current) {
            client.leaveMatch(matchIdRef.current);
            matchIdRef.current = null;
            setMatchId(null);
          }
          setScreen("login");
        }} style={{ marginTop: "2rem", width: "100%" }}>Cancel</button>
      </div>
    );
  }

  if (screen === "game" && gameState) {
    const isX = userId.current === gameState.playerX;
    const myName = isX ? gameState.playerXUsername : gameState.playerOUsername;
    const oppName = isX ? gameState.playerOUsername : gameState.playerXUsername;
    const myTurn = gameState.currentTurn === userId.current;
    const opponentRequestedRematch = Boolean(rematchRequestedBy && rematchRequestedBy !== userId.current);

    return (
      <div style={{ width: "100%", maxWidth: "600px" }}>
        <div className="tabs">
          <button className={`tab ${tab === "game" ? "active" : ""}`} onClick={() => setTab("game")}>Match</button>
          <button className={`tab ${tab === "lb" ? "active" : ""}`} onClick={() => setTab("lb")}>Leaderboard</button>
          <button className={`tab ${tab === "stats" ? "active" : ""}`} onClick={() => setTab("stats")}>My Stats</button>
        </div>

        {tab === "game" && (
          <div className="glass-panel">
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "1rem" }}>
              <div style={{ textAlign: "left" }}>
                <div style={{ fontWeight: "bold", color: "var(--accent-color)" }}>{myName} (you)</div>
                <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>Playing as {isX ? "X" : "O"}</div>
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: "bold", color: "var(--o-color)" }}>{oppName} (opp)</div>
                <div style={{ fontSize: "0.85rem", color: "var(--text-muted)" }}>Playing as {!isX ? "X" : "O"}</div>
              </div>
            </div>

            <div style={{ marginBottom: "2rem", height: "24px", display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
              {gameState.status === "active" ? (
                <>
                   <span className={myTurn ? "pulsing" : ""} style={{ color: myTurn ? "var(--success-color)" : "var(--text-muted)", fontWeight: "bold" }}>
                     {myTurn ? "Your Turn" : "Opponent's Turn"}
                   </span>
                </>
              ) : (
                <span style={{ color: "var(--text-muted)", fontWeight: "bold" }}>Match Finished</span>
              )}
            </div>

            {gameState.timedMode && gameState.status === "active" && (
              <div style={{ marginBottom: "2rem" }}>
                <div style={{
                  width: "100%",
                  height: "8px",
                  background: "var(--grid-line)",
                  borderRadius: "4px",
                  overflow: "hidden"
                }}>
                  <div style={{
                    width: `${timerPct}%`,
                    height: "100%",
                    background: timerPct > 50 ? "var(--success-color)" : timerPct > 20 ? "#d29922" : "var(--danger-color)",
                    transition: "width 0.1s linear"
                  }} />
                </div>
                <div style={{ fontSize: "0.85rem", marginTop: "4px", color: "var(--text-muted)" }}>{timerSecs}s remaining</div>
              </div>
            )}

            <div className="board-grid">
              {Array(9).fill(0).map((_, i) => {
                const val = gameState.board[i];
                const cls = val ? (val.toLowerCase() === "x" ? "x" : "o") : "";
                const isWinningCell = gameState.winLine?.includes(i);
                return (
                  <button
                    key={i}
                    className={`cell ${cls}`}
                    onClick={() => handleMove(i)}
                    disabled={val !== null || !myTurn || gameState.status !== "active"}
                    style={{
                      background: isWinningCell ? "rgba(88, 166, 255, 0.2)" : undefined
                    }}
                  >
                    {renderCellContent(val)}
                  </button>
                );
              })}
            </div>

            {gameOverData?.show && (
              <div style={{
                marginTop: "2rem",
                padding: "1.5rem",
                background: gameOverData.won ? "rgba(46, 160, 67, 0.15)" : gameOverData.draw ? "rgba(139, 148, 158, 0.15)" : "rgba(248, 81, 73, 0.15)",
                border: `1px solid ${gameOverData.won ? "var(--success-color)" : gameOverData.draw ? "var(--text-muted)" : "var(--danger-color)"}`,
                borderRadius: "8px"
              }}>
                <h2 style={{
                  color: gameOverData.won ? "var(--success-color)" : gameOverData.draw ? "var(--text-main)" : "var(--danger-color)",
                  margin: "0 0 0.5rem 0"
                }}>
                  {gameOverData.won ? `🎉 You Won! +${gameOverData.score}` : gameOverData.draw ? `Draw +${gameOverData.score}` : "You Lost"}
                </h2>
                {gameOverData.reason && <p style={{ color: "var(--text-muted)", margin: "0 0 1rem 0" }}>{gameOverData.reason}</p>}
                {rematchMessage && <p style={{ color: "var(--text-muted)", margin: "0 0 1rem 0" }}>{rematchMessage}</p>}
                <button className="primary" onClick={handlePlayAgain} style={{ width: "100%" }} disabled={hasRequestedRematch}>
                  {hasRequestedRematch ? "Waiting for Opponent..." : opponentRequestedRematch ? "Accept Rematch" : "Play Again"}
                </button>
              </div>
            )}
          </div>
        )}

        {tab === "lb" && (
          <div className="glass-panel" style={{ padding: "1rem" }}>
            <h2 style={{ textAlign: "left", marginBottom: "1rem" }}>Global Leaderboard</h2>
            <table>
              <thead>
                <tr>
                  <th>Rank</th>
                  <th>Player</th>
                  <th style={{ textAlign: "right" }}>Score</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((entry, idx) => (
                  <tr key={idx} className={entry.userId === userId.current ? "highlight" : ""}>
                    <td>{entry.rank || idx + 1}</td>
                    <td>{entry.username || "Unknown"}</td>
                    <td style={{ textAlign: "right", fontWeight: "bold", color: "var(--accent-color)" }}>{entry.score}</td>
                  </tr>
                ))}
                {leaderboard.length === 0 && (
                  <tr><td colSpan={3} style={{ textAlign: "center", padding: "2rem", color: "var(--text-muted)" }}>No rankings yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {tab === "stats" && (
          <div className="glass-panel" style={{ textAlign: "left" }}>
            <h2 style={{ marginBottom: "1.5rem" }}>Your Stats</h2>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "1rem" }}>
              <div style={{ padding: "1rem", background: "var(--bg-color)", borderRadius: "8px" }}>
                <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>Total Score</div>
                <div style={{ fontSize: "1.5rem", fontWeight: "bold", color: "var(--accent-color)" }}>{myStats.score}</div>
              </div>
              <div style={{ padding: "1rem", background: "var(--bg-color)", borderRadius: "8px" }}>
                <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>Win Rate</div>
                <div style={{ fontSize: "1.5rem", fontWeight: "bold", color: "var(--success-color)" }}>
                  {myStats.totalGames > 0 ? Math.round((myStats.wins / myStats.totalGames) * 100) : 0}%
                </div>
              </div>
              <div style={{ padding: "1rem", background: "var(--bg-color)", borderRadius: "8px" }}>
                <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>W / D / L</div>
                <div style={{ fontSize: "1.25rem", fontWeight: "bold" }}>
                  <span style={{ color: "var(--success-color)" }}>{myStats.wins}</span> / <span style={{ color: "var(--text-muted)" }}>{myStats.draws}</span> / <span style={{ color: "var(--danger-color)" }}>{myStats.losses}</span>
                </div>
              </div>
              <div style={{ padding: "1rem", background: "var(--bg-color)", borderRadius: "8px" }}>
                <div style={{ color: "var(--text-muted)", fontSize: "0.85rem" }}>Best Streak</div>
                <div style={{ fontSize: "1.25rem", fontWeight: "bold", color: "#d29922" }}>{myStats.bestWinStreak} ⚡</div>
              </div>
            </div>
            <button onClick={() => {
              localStorage.removeItem("lila_username");
              localStorage.removeItem("lila_device_id");
              window.location.reload();
            }} style={{ width: "100%", marginTop: "2rem" }}>Log Out / Change User</button>
          </div>
        )}
      </div>
    );
  }

  return <div style={{ color: "var(--text-muted)", display: "flex", justifyContent: "center", alignItems: "center", height: "100vh" }}>Loading...</div>;
}
