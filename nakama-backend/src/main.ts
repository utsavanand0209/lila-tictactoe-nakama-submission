// Lila TicTacToe - Nakama Server-Authoritative Backend
// Full implementation: matchmaking, game logic, leaderboard, timers, concurrent games

const MODULE_VERSION = "1.0.0";

// ─── Types ────────────────────────────────────────────────────────────────────

interface GameState {
  board: (string | null)[];    // 9 cells, null | "X" | "O"
  currentTurn: string;         // userId
  playerX: string;             // userId
  playerO: string;             // userId
  playerXUsername: string;
  playerOUsername: string;
  status: "waiting" | "active" | "finished";
  winner: string | null;       // userId or "draw"
  winLine: number[] | null;    // winning cell indices
  moveCount: number;
  startTime: number;
  lastMoveTime: number;
  timedMode: boolean;
  turnTimeLimit: number;       // seconds
  timerExpiry: number | null;  // unix ms
}

interface MatchLabel {
  mode: "classic" | "timed";
  open: boolean;
}

interface MoveMessage {
  position: number;  // 0-8
}

interface LeaderboardRecord {
  userId: string;
  username: string;
  wins: number;
  losses: number;
  draws: number;
  score: number;
  winStreak: number;
  bestWinStreak: number;
  totalGames: number;
  totalTimePlayed: number;
}

interface TicTacToeMatchState {
  players: Record<string, Presence>;
  usernames: Record<string, string>;
  gameState: GameState | null;
  mode: "classic" | "timed";
  ready: string[];
  rematchRequests: Record<string, boolean>;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
  [0, 3, 6], [1, 4, 7], [2, 5, 8], // cols
  [0, 4, 8], [2, 4, 6],             // diagonals
];

const LEADERBOARD_ID = "global_rankings";
const SCORE_WIN = 200;
const SCORE_DRAW = 50;
const SCORE_LOSS = 0;
const TIMER_CLASSIC = 0;     // no timer
const TIMER_TIMED = 30;      // 30s per move
const STORAGE_COLLECTION = "player_stats";
const STORAGE_KEY = "stats";

// ─── Utility ─────────────────────────────────────────────────────────────────

function checkWinner(board: (string | null)[]): { winner: string | null; line: number[] | null } {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a]!, line };
    }
  }
  if (board.every(cell => cell !== null)) {
    return { winner: "draw", line: null };
  }
  return { winner: null, line: null };
}

function emptyBoard(): (string | null)[] {
  return Array(9).fill(null);
}

function createInitialState(playerX: string, playerO: string, pXName: string, pOName: string, timed: boolean): GameState {
  const now = Date.now();
  return {
    board: emptyBoard(),
    currentTurn: playerX,
    playerX,
    playerO,
    playerXUsername: pXName,
    playerOUsername: pOName,
    status: "active",
    winner: null,
    winLine: null,
    moveCount: 0,
    startTime: now,
    lastMoveTime: now,
    timedMode: timed,
    turnTimeLimit: timed ? TIMER_TIMED : TIMER_CLASSIC,
    timerExpiry: timed ? now + TIMER_TIMED * 1000 : null,
  };
}

// ─── Player Stats Storage ─────────────────────────────────────────────────────

function getPlayerStats(nk: Nakama, userId: string): LeaderboardRecord {
  try {
    const results = nk.storageRead([{ collection: STORAGE_COLLECTION, key: STORAGE_KEY, userId }]);
    if (results.length > 0) {
      return results[0].value as LeaderboardRecord;
    }
  } catch {}
  return {
    userId,
    username: "",
    wins: 0,
    losses: 0,
    draws: 0,
    score: 0,
    winStreak: 0,
    bestWinStreak: 0,
    totalGames: 0,
    totalTimePlayed: 0,
  };
}

function savePlayerStats(nk: Nakama, userId: string, stats: LeaderboardRecord): void {
  nk.storageWrite([{
    collection: STORAGE_COLLECTION,
    key: STORAGE_KEY,
    userId,
    value: stats,
    permissionRead: 2,
    permissionWrite: 1,
  }]);
}

function updateStats(nk: Nakama, userId: string, username: string, result: "win" | "loss" | "draw", durationMs: number): void {
  const stats = getPlayerStats(nk, userId);
  stats.userId = userId;
  stats.username = username;
  stats.totalGames += 1;
  stats.totalTimePlayed += Math.floor(durationMs / 1000);

  let scoreGain = 0;
  if (result === "win") {
    stats.wins += 1;
    stats.winStreak += 1;
    stats.bestWinStreak = Math.max(stats.bestWinStreak, stats.winStreak);
    scoreGain = SCORE_WIN + (stats.winStreak > 1 ? (stats.winStreak - 1) * 50 : 0); // streak bonus
  } else if (result === "draw") {
    stats.draws += 1;
    stats.winStreak = 0;
    scoreGain = SCORE_DRAW;
  } else {
    stats.losses += 1;
    stats.winStreak = 0;
    scoreGain = SCORE_LOSS;
  }

  stats.score += scoreGain;
  savePlayerStats(nk, userId, stats);

  // Update Nakama leaderboard
  nk.leaderboardRecordWrite(LEADERBOARD_ID, userId, username, stats.score, 0, { wins: stats.wins, losses: stats.losses, draws: stats.draws, streak: stats.winStreak });
}

// ─── RPC: Get Leaderboard ────────────────────────────────────────────────────

function rpcGetLeaderboard(ctx: Context, logger: Logger, nk: Nakama, payload: string): string {
  try {
    const params = JSON.parse(payload || "{}");
    const limit = params.limit || 20;
    const records = nk.leaderboardRecordsList(LEADERBOARD_ID, [], limit, null, 0);
    const result = records.records.map(r => {
      const metadata = (r.metadata || {}) as Record<string, number>;
      return {
        rank: r.rank,
        userId: r.ownerId,
        username: r.username,
        score: r.score,
        wins: metadata.wins || 0,
        losses: metadata.losses || 0,
        draws: metadata.draws || 0,
        winStreak: metadata.streak || 0,
      };
    });
    return JSON.stringify({ leaderboard: result });
  } catch (e) {
    const err = String(e);
    if (err.includes("leaderboard not found")) {
      return JSON.stringify({ leaderboard: [] });
    }
    logger.error("rpcGetLeaderboard error: %v", e);
    throw e;
  }
}

// ─── RPC: Get Player Stats ───────────────────────────────────────────────────

function rpcGetPlayerStats(ctx: Context, logger: Logger, nk: Nakama, payload: string): string {
  const userId = ctx.userId;
  if (!userId) throw Error("unauthenticated");
  const stats = getPlayerStats(nk, userId);
  return JSON.stringify({ stats });
}

// ─── RPC: Find or Create Match ───────────────────────────────────────────────

function rpcFindMatch(ctx: Context, logger: Logger, nk: Nakama, payload: string): string {
  const userId = ctx.userId;
  if (!userId) throw Error("unauthenticated");

  const params = JSON.parse(payload || "{}");
  const mode: "classic" | "timed" = params.mode === "timed" ? "timed" : "classic";

  const findOpenMatches = () => {
    const matches = nk.matchList(50, true, null, 0, 1, "");
    const openMatchIds: string[] = [];

    for (const match of matches) {
      try {
        const label = JSON.parse(match.label || "{}") as MatchLabel;
        if (label.mode === mode && label.open === true) {
          openMatchIds.push(match.matchId);
        }
      } catch {
        // Skip malformed labels.
      }
    }

    return openMatchIds.sort();
  };

  const available = findOpenMatches();
  if (available.length > 0) {
    return JSON.stringify({ matchId: available[0] });
  }

  // Create a new open match, then reconcile again to avoid duplicate races.
  const createdMatchId = nk.matchCreate("tictactoe", { mode });
  const postCreate = findOpenMatches();
  return JSON.stringify({ matchId: postCreate[0] || createdMatchId });
}

// ─── Match Handler ───────────────────────────────────────────────────────────

const matchInit: nkruntime.MatchInitFunction = function(ctx, logger, nk, params): nkruntime.MatchState {
  const mode = params?.mode || "classic";
  const label: MatchLabel = { mode, open: true };
  return {
    state: {
      players: {},         // userId -> presence
      usernames: {},       // userId -> username
      gameState: null as GameState | null,
      mode,
      ready: [],           // userIds who joined
      rematchRequests: {},
    } as TicTacToeMatchState,
    tickRate: 1,           // 1 tick/sec for timer checks
    label: JSON.stringify(label),
  };
};

const matchJoinAttempt: nkruntime.MatchJoinAttemptFunction = function(ctx, logger, nk, dispatcher, tick, state, presence, metadata): nkruntime.MatchJoinAttemptResult {
  const playerCount = Object.keys(state.players).length;
  if (playerCount >= 2) {
    return { state, accept: false, rejectMessage: "Match is full" };
  }
  if (state.gameState && state.gameState.status === "finished") {
    return { state, accept: false, rejectMessage: "Match already finished" };
  }
  return { state, accept: true };
};

const matchJoin: nkruntime.MatchJoinFunction = function(ctx, logger, nk, dispatcher, tick, state, presences): nkruntime.MatchState {
  const matchState = state as TicTacToeMatchState;

  for (const p of presences) {
    matchState.players[p.userId] = p;
    matchState.usernames[p.userId] = p.username;
    matchState.ready.push(p.userId);
    logger.info("Player joined: %s (%s)", p.username, p.userId);
  }

  const playerIds = Object.keys(matchState.players);
  if (playerIds.length === 2 && !matchState.gameState) {
    // Randomly assign X/O
    const shuffled = playerIds.sort(() => Math.random() - 0.5);
    const [pX, pO] = shuffled;
    const timed = matchState.mode === "timed";
    matchState.gameState = createInitialState(pX, pO, matchState.usernames[pX], matchState.usernames[pO], timed);
    matchState.rematchRequests = {};

    // Update label to closed
    const label: MatchLabel = { mode: matchState.mode, open: false };
    dispatcher.matchLabelUpdate(JSON.stringify(label));

    // Broadcast game start
    dispatcher.broadcastMessage(1, JSON.stringify({
      type: "game_start",
      gameState: matchState.gameState,
    }), null, null, true);

    logger.info("Game started: %s (X) vs %s (O)", matchState.usernames[pX], matchState.usernames[pO]);
  } else {
    // Notify waiting player
    for (const p of presences) {
      dispatcher.broadcastMessage(2, JSON.stringify({
        type: "waiting",
        message: "Waiting for opponent...",
      }), [p], null, true);
    }
  }

  return { state };
};

const matchLeave: nkruntime.MatchLeaveFunction = function(ctx, logger, nk, dispatcher, tick, state, presences): nkruntime.MatchState {
  const matchState = state as TicTacToeMatchState;

  for (const p of presences) {
    delete matchState.players[p.userId];
    delete matchState.rematchRequests[p.userId];
    logger.info("Player left: %s", p.username);
  }

  if (matchState.gameState && matchState.gameState.status === "active") {
    // Forfeit: remaining player wins
    const remaining = Object.keys(matchState.players);
    if (remaining.length === 1) {
      const winnerId = remaining[0];
      matchState.gameState.status = "finished";
      matchState.gameState.winner = winnerId;
      matchState.rematchRequests = {};

      const loserId = presences[0].userId;
      const duration = Date.now() - matchState.gameState.startTime;

      // Update stats
      updateStats(nk, winnerId, matchState.usernames[winnerId], "win", duration);
      updateStats(nk, loserId, matchState.usernames[loserId], "loss", duration);

      dispatcher.broadcastMessage(5, JSON.stringify({
        type: "game_over",
        gameState: matchState.gameState,
        reason: "opponent_disconnected",
      }), null, null, true);
    }
  }

  return { state };
};

const matchLoop: nkruntime.MatchLoopFunction = function(ctx, logger, nk, dispatcher, tick, state, messages): nkruntime.MatchState | null {
  const matchState = state as TicTacToeMatchState;

  // No players left → terminate after short grace period
  if (Object.keys(matchState.players).length === 0) {
    return null;
  }

  // ── Process incoming match messages ───────────────────────────────────────
  for (const msg of messages) {
    if (msg.opCode === 20) {
      const finishedGame = matchState.gameState;
      const senderPresence = matchState.players[msg.sender.userId];
      if (!finishedGame || finishedGame.status !== "finished") {
        if (senderPresence) {
          dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Rematch is only available after game over" }), [senderPresence], null, true);
        }
        continue;
      }

      if (!senderPresence) {
        continue;
      }

      matchState.rematchRequests[msg.sender.userId] = true;

      const xPresent = Boolean(matchState.players[finishedGame.playerX]);
      const oPresent = Boolean(matchState.players[finishedGame.playerO]);
      if (!xPresent || !oPresent) {
        dispatcher.broadcastMessage(6, JSON.stringify({
          type: "waiting_for_rematch",
          message: "Waiting for opponent to reconnect for rematch...",
          requestedBy: msg.sender.userId,
        }), [senderPresence], null, true);
        continue;
      }

      const bothAccepted = Boolean(matchState.rematchRequests[finishedGame.playerX]) && Boolean(matchState.rematchRequests[finishedGame.playerO]);
      if (bothAccepted) {
        const rematch = createInitialState(
          finishedGame.playerX,
          finishedGame.playerO,
          finishedGame.playerXUsername,
          finishedGame.playerOUsername,
          finishedGame.timedMode,
        );

        // Alternate who starts each round for fairness.
        rematch.currentTurn = finishedGame.currentTurn === finishedGame.playerX ? finishedGame.playerO : finishedGame.playerX;
        if (rematch.timedMode) {
          rematch.timerExpiry = Date.now() + rematch.turnTimeLimit * 1000;
        }

        matchState.gameState = rematch;
        matchState.rematchRequests = {};

        dispatcher.broadcastMessage(1, JSON.stringify({
          type: "game_start",
          gameState: rematch,
        }), null, null, true);
      } else {
        const opponentId = msg.sender.userId === finishedGame.playerX ? finishedGame.playerO : finishedGame.playerX;
        const opponentPresence = matchState.players[opponentId];
        dispatcher.broadcastMessage(6, JSON.stringify({
          type: "waiting_for_rematch",
          message: "Waiting for opponent to accept rematch...",
          requestedBy: msg.sender.userId,
        }), [senderPresence], null, true);
        if (opponentPresence) {
          dispatcher.broadcastMessage(6, JSON.stringify({
            type: "waiting_for_rematch",
            message: `${matchState.usernames[msg.sender.userId] || "Opponent"} requested a rematch. Press Play Again to accept.`,
            requestedBy: msg.sender.userId,
          }), [opponentPresence], null, true);
        }
      }
      continue;
    }

    if (msg.opCode !== 10) continue; // only accept move opcode

    const gs = matchState.gameState;
    const senderPresence = matchState.players[msg.sender.userId];
    if (!gs || gs.status !== "active") {
      if (senderPresence) {
        dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "No active game" }), [senderPresence], null, true);
      }
      continue;
    }

    if (msg.sender.userId !== gs.currentTurn) {
      if (senderPresence) {
        dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Not your turn" }), [senderPresence], null, true);
      }
      continue;
    }

    let move: MoveMessage;
    try {
      move = JSON.parse(nk.binaryToString(msg.data));
    } catch {
      continue;
    }

    const pos = move.position;
    if (pos < 0 || pos > 8 || gs.board[pos] !== null) {
      if (senderPresence) {
        dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Invalid move" }), [senderPresence], null, true);
      }
      continue;
    }

    // Apply move
    const symbol = gs.currentTurn === gs.playerX ? "X" : "O";
    gs.board[pos] = symbol;
    gs.moveCount += 1;
    gs.lastMoveTime = Date.now();

    const { winner, line } = checkWinner(gs.board);
    if (winner) {
      gs.status = "finished";
      gs.winLine = line;
      matchState.rematchRequests = {};

      const duration = Date.now() - gs.startTime;

      if (winner === "draw") {
        gs.winner = "draw";
        updateStats(nk, gs.playerX, gs.playerXUsername, "draw", duration);
        updateStats(nk, gs.playerO, gs.playerOUsername, "draw", duration);
      } else {
        const winnerId = symbol === "X" ? gs.playerX : gs.playerO;
        const loserId = symbol === "X" ? gs.playerO : gs.playerX;
        const winnerName = symbol === "X" ? gs.playerXUsername : gs.playerOUsername;
        const loserName = symbol === "X" ? gs.playerOUsername : gs.playerXUsername;
        gs.winner = winnerId;
        updateStats(nk, winnerId, winnerName, "win", duration);
        updateStats(nk, loserId, loserName, "loss", duration);
      }

      dispatcher.broadcastMessage(5, JSON.stringify({ type: "game_over", gameState: gs }), null, null, true);
    } else {
      // Switch turn
      gs.currentTurn = gs.currentTurn === gs.playerX ? gs.playerO : gs.playerX;
      if (gs.timedMode) {
        gs.timerExpiry = Date.now() + gs.turnTimeLimit * 1000;
      }

      dispatcher.broadcastMessage(3, JSON.stringify({ type: "move_made", gameState: gs }), null, null, true);
    }
  }

  // ── Timer check (runs every tick = 1s) ───────────────────────────────────
  const gs = matchState.gameState;
  if (gs && gs.status === "active" && gs.timedMode && gs.timerExpiry) {
    if (Date.now() >= gs.timerExpiry) {
      // Current player forfeits turn → opponent wins
      const timeoutUserId = gs.currentTurn;
      const winnerUserId = timeoutUserId === gs.playerX ? gs.playerO : gs.playerX;
      const winnerName = winnerUserId === gs.playerX ? gs.playerXUsername : gs.playerOUsername;
      const loserName = timeoutUserId === gs.playerX ? gs.playerXUsername : gs.playerOUsername;

      gs.status = "finished";
      gs.winner = winnerUserId;
      gs.winLine = null;
      matchState.rematchRequests = {};

      const duration = Date.now() - gs.startTime;
      updateStats(nk, winnerUserId, winnerName, "win", duration);
      updateStats(nk, timeoutUserId, loserName, "loss", duration);

      dispatcher.broadcastMessage(5, JSON.stringify({
        type: "game_over",
        gameState: gs,
        reason: "timeout",
        timedOutPlayer: timeoutUserId,
      }), null, null, true);
    }
  }

  return { state };
};

const matchTerminate: nkruntime.MatchTerminateFunction = function(ctx, logger, nk, dispatcher, tick, state, graceSeconds): nkruntime.MatchState {
  dispatcher.broadcastMessage(99, JSON.stringify({ type: "server_shutdown" }), null, null, true);
  return { state };
};

const matchSignal: nkruntime.MatchSignalFunction = function(ctx, logger, nk, dispatcher, tick, state): nkruntime.MatchSignalResult {
  return { state, data: "" };
};

// ─── Init ─────────────────────────────────────────────────────────────────────

function InitModule(ctx: Context, logger: Logger, nk: Nakama, initializer: Initializer): void {
  logger.info("Lila TicTacToe backend v%s initializing", MODULE_VERSION);

  // Create leaderboard (idempotent)
  try {
    nk.leaderboardCreate(LEADERBOARD_ID, false, "desc", "set", "", {});
    logger.info("Leaderboard created: %s", LEADERBOARD_ID);
  } catch (e) {
    const err = String(e);
    if (err.includes("already exists")) {
      logger.debug("Leaderboard already exists");
    } else {
      logger.warn("Leaderboard creation failed: %v", e);
    }
  }

  // Register RPCs
  initializer.registerRpc("find_match", rpcFindMatch);
  initializer.registerRpc("get_leaderboard", rpcGetLeaderboard);
  initializer.registerRpc("get_player_stats", rpcGetPlayerStats);

  // Register match handler
  initializer.registerMatch("tictactoe", {
    matchInit,
    matchJoinAttempt,
    matchJoin,
    matchLeave,
    matchLoop,
    matchTerminate,
    matchSignal,
  });

  logger.info("Lila TicTacToe backend ready");
}
