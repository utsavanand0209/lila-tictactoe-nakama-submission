import { useState, useEffect, useRef, useCallback } from "react";
import { NakamaClient, GameState, LeaderboardEntry } from "./NakamaClient";

// ─── Config ────────────────────────────────────────────────────────────────────
const NAKAMA_HOST = import.meta.env.VITE_NAKAMA_HOST || "localhost";
const NAKAMA_PORT = import.meta.env.VITE_NAKAMA_PORT || "7351";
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
  const [username, setUsername] = useState("");
  const [mode, setMode] = useState<Mode>("classic");
  const [gameState, setGameState] = useState<GameState | null>(null);
  const [matchId, setMatchId] = useState<string | null>(null);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myStats, setMyStats] = useState<PlayerStats>({ wins:0,losses:0,draws:0,score:0,winStreak:0,bestWinStreak:0,totalGames:0 });
  const [tab, setTab] = useState<"game"|"lb"|"stats">("game");
  const [timerPct, setTimerPct] = useState(100);
  const [timerSecs, setTimerSecs] = useState(30);
  const [gameOverData, setGameOverData] = useState<{ show:boolean; won:boolean; draw:boolean; score:number; reason?:string } | null>(null);

  const userId = useRef<string>("");
  const timerRef = useRef<number>(0);

  // ── Auth + connect ─────────────────────────────────────────────────────────
  const startMatchmaking = useCallback(async () => {
    if (!username.trim()) return;
    const deviceId = localStorage.getItem("lila_device_id") || crypto.randomUUID();
    localStorage.setItem("lila_device_id", deviceId);

    try {
      const token = await client.authenticateDevice(deviceId, true, username);
      userId.current = client.getCurrentUserId();

      await client.connectSocket((opCode, data) => {
        // Handle server messages
        if (data.type === "game_start" && data.gameState) {
          setGameState(data.gameState);
          setScreen("game");
          setTab("game");
        } else if (data.type === "move_made" && data.gameState) {
          setGameState({ ...data.gameState });
        } else if (data.type === "game_over" && data.gameState) {
          setGameState({ ...data.gameState });
          clearInterval(timerRef.current);
          resolveGameOver(data.gameState, data.reason);
        } else if (data.type === "waiting") {
          // stay on matchmaking screen
        }
      }, () => {
        // disconnect handler
        console.log("Socket disconnected");
      });

      setScreen("matchmaking");

      const { matchId: mid } = await client.rpc<{ matchId: string }>("find_match", { mode });
      setMatchId(mid);
      client.joinMatch(mid);
    } catch (e) {
      console.error("Matchmaking failed:", e);
    }
  }, [username, mode]);

  // ── Move ───────────────────────────────────────────────────────────────────
  const handleMove = useCallback((position: number) => {
    if (!matchId || !gameState || gameState.status !== "active") return;
    if (gameState.currentTurn !== userId.current) return;
    client.sendMove(matchId, position);
  }, [matchId, gameState]);

  // ── Game over ──────────────────────────────────────────────────────────────
  function resolveGameOver(gs: GameState, reason?: string) {
    const won = gs.winner === userId.current;
    const draw = gs.winner === "draw";
    let score = 0;
    if (won) score = 200;
    else if (draw) score = 50;
    setGameOverData({ show: true, won, draw, score, reason });
    setMyStats(prev => ({
      ...prev,
      wins: prev.wins + (won ? 1 : 0),
      losses: prev.losses + (!won && !draw ? 1 : 0),
      draws: prev.draws + (draw ? 1 : 0),
      score: prev.score + score,
      winStreak: won ? prev.winStreak + 1 : 0,
      bestWinStreak: won ? Math.max(prev.bestWinStreak, prev.winStreak + 1) : prev.bestWinStreak,
      totalGames: prev.totalGames + 1,
    }));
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
    if (tab !== "lb" || !client) return;
    client.rpc<{ leaderboard: LeaderboardEntry[] }>("get_leaderboard", { limit: 20 })
      .then(r => setLeaderboard(r.leaderboard))
      .catch(() => {});
  }, [tab]);

  // Render is handled by the widget above in production demo
  // In real app, this component renders the full game UI
  return null;
}
