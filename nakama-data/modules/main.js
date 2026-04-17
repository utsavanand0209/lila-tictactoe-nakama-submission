"use strict";
// Lila TicTacToe - Nakama Server-Authoritative Backend
// Full implementation: matchmaking, game logic, leaderboard, timers, concurrent games
var MODULE_VERSION = "1.0.0";
// ─── Constants ────────────────────────────────────────────────────────────────
var WIN_LINES = [
    [0, 1, 2], [3, 4, 5], [6, 7, 8], // rows
    [0, 3, 6], [1, 4, 7], [2, 5, 8], // cols
    [0, 4, 8], [2, 4, 6], // diagonals
];
var LEADERBOARD_ID = "global_rankings";
var SCORE_WIN = 200;
var SCORE_DRAW = 50;
var SCORE_LOSS = 0;
var TIMER_CLASSIC = 0; // no timer
var TIMER_TIMED = 30; // 30s per move
var STORAGE_COLLECTION = "player_stats";
var STORAGE_KEY = "stats";
// ─── Utility ─────────────────────────────────────────────────────────────────
function checkWinner(board) {
    for (var _i = 0, WIN_LINES_1 = WIN_LINES; _i < WIN_LINES_1.length; _i++) {
        var line = WIN_LINES_1[_i];
        var a = line[0], b = line[1], c = line[2];
        if (board[a] && board[a] === board[b] && board[a] === board[c]) {
            return { winner: board[a], line: line };
        }
    }
    if (board.every(function (cell) { return cell !== null; })) {
        return { winner: "draw", line: null };
    }
    return { winner: null, line: null };
}
function emptyBoard() {
    return Array(9).fill(null);
}
function createInitialState(playerX, playerO, pXName, pOName, timed) {
    var now = Date.now();
    return {
        board: emptyBoard(),
        currentTurn: playerX,
        playerX: playerX,
        playerO: playerO,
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
function getPlayerStats(nk, userId) {
    try {
        var results = nk.storageRead([{ collection: STORAGE_COLLECTION, key: STORAGE_KEY, userId: userId }]);
        if (results.length > 0) {
            return results[0].value;
        }
    }
    catch (_a) { }
    return {
        userId: userId,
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
function savePlayerStats(nk, userId, stats) {
    nk.storageWrite([{
            collection: STORAGE_COLLECTION,
            key: STORAGE_KEY,
            userId: userId,
            value: stats,
            permissionRead: 2,
            permissionWrite: 1,
        }]);
}
function updateStats(nk, userId, username, result, durationMs) {
    var stats = getPlayerStats(nk, userId);
    stats.userId = userId;
    stats.username = username;
    stats.totalGames += 1;
    stats.totalTimePlayed += Math.floor(durationMs / 1000);
    var scoreGain = 0;
    if (result === "win") {
        stats.wins += 1;
        stats.winStreak += 1;
        stats.bestWinStreak = Math.max(stats.bestWinStreak, stats.winStreak);
        scoreGain = SCORE_WIN + (stats.winStreak > 1 ? (stats.winStreak - 1) * 50 : 0); // streak bonus
    }
    else if (result === "draw") {
        stats.draws += 1;
        stats.winStreak = 0;
        scoreGain = SCORE_DRAW;
    }
    else {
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
function rpcGetLeaderboard(ctx, logger, nk, payload) {
    try {
        var params = JSON.parse(payload || "{}");
        var limit = params.limit || 20;
        var records = nk.leaderboardRecordsList(LEADERBOARD_ID, [], limit, null, 0);
        var result = records.records.map(function (r) {
            var metadata = (r.metadata || {});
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
    }
    catch (e) {
        var err = String(e);
        if (err.includes("leaderboard not found")) {
            return JSON.stringify({ leaderboard: [] });
        }
        logger.error("rpcGetLeaderboard error: %v", e);
        throw e;
    }
}
// ─── RPC: Get Player Stats ───────────────────────────────────────────────────
function rpcGetPlayerStats(ctx, logger, nk, payload) {
    var userId = ctx.userId;
    if (!userId)
        throw Error("unauthenticated");
    var stats = getPlayerStats(nk, userId);
    return JSON.stringify({ stats: stats });
}
// ─── RPC: Find or Create Match ───────────────────────────────────────────────
function rpcFindMatch(ctx, logger, nk, payload) {
    var userId = ctx.userId;
    if (!userId)
        throw Error("unauthenticated");
    var params = JSON.parse(payload || "{}");
    var mode = params.mode === "timed" ? "timed" : "classic";
    var findOpenMatches = function () {
        var matches = nk.matchList(50, true, null, 0, 1, "");
        var openMatchIds = [];
        for (var _i = 0, matches_1 = matches; _i < matches_1.length; _i++) {
            var match = matches_1[_i];
            try {
                var label = JSON.parse(match.label || "{}");
                if (label.mode === mode && label.open === true) {
                    openMatchIds.push(match.matchId);
                }
            }
            catch (_a) {
                // Skip malformed labels.
            }
        }
        return openMatchIds.sort();
    };
    var available = findOpenMatches();
    if (available.length > 0) {
        return JSON.stringify({ matchId: available[0] });
    }
    // Create a new open match, then reconcile again to avoid duplicate races.
    var createdMatchId = nk.matchCreate("tictactoe", { mode: mode });
    var postCreate = findOpenMatches();
    return JSON.stringify({ matchId: postCreate[0] || createdMatchId });
}
// ─── Match Handler ───────────────────────────────────────────────────────────
var matchInit = function (ctx, logger, nk, params) {
    var mode = (params === null || params === void 0 ? void 0 : params.mode) || "classic";
    var label = { mode: mode, open: true };
    return {
        state: {
            players: {}, // userId -> presence
            usernames: {}, // userId -> username
            gameState: null,
            mode: mode,
            ready: [], // userIds who joined
            rematchRequests: {},
        },
        tickRate: 1, // 1 tick/sec for timer checks
        label: JSON.stringify(label),
    };
};
var matchJoinAttempt = function (ctx, logger, nk, dispatcher, tick, state, presence, metadata) {
    var playerCount = Object.keys(state.players).length;
    if (playerCount >= 2) {
        return { state: state, accept: false, rejectMessage: "Match is full" };
    }
    if (state.gameState && state.gameState.status === "finished") {
        return { state: state, accept: false, rejectMessage: "Match already finished" };
    }
    return { state: state, accept: true };
};
var matchJoin = function (ctx, logger, nk, dispatcher, tick, state, presences) {
    var matchState = state;
    for (var _i = 0, presences_1 = presences; _i < presences_1.length; _i++) {
        var p = presences_1[_i];
        matchState.players[p.userId] = p;
        matchState.usernames[p.userId] = p.username;
        matchState.ready.push(p.userId);
        logger.info("Player joined: %s (%s)", p.username, p.userId);
    }
    var playerIds = Object.keys(matchState.players);
    if (playerIds.length === 2 && !matchState.gameState) {
        // Randomly assign X/O
        var shuffled = playerIds.sort(function () { return Math.random() - 0.5; });
        var pX = shuffled[0], pO = shuffled[1];
        var timed = matchState.mode === "timed";
        matchState.gameState = createInitialState(pX, pO, matchState.usernames[pX], matchState.usernames[pO], timed);
        matchState.rematchRequests = {};
        // Update label to closed
        var label = { mode: matchState.mode, open: false };
        dispatcher.matchLabelUpdate(JSON.stringify(label));
        // Broadcast game start
        dispatcher.broadcastMessage(1, JSON.stringify({
            type: "game_start",
            gameState: matchState.gameState,
        }), null, null, true);
        logger.info("Game started: %s (X) vs %s (O)", matchState.usernames[pX], matchState.usernames[pO]);
    }
    else {
        // Notify waiting player
        for (var _a = 0, presences_2 = presences; _a < presences_2.length; _a++) {
            var p = presences_2[_a];
            dispatcher.broadcastMessage(2, JSON.stringify({
                type: "waiting",
                message: "Waiting for opponent...",
            }), [p], null, true);
        }
    }
    return { state: state };
};
var matchLeave = function (ctx, logger, nk, dispatcher, tick, state, presences) {
    var matchState = state;
    for (var _i = 0, presences_3 = presences; _i < presences_3.length; _i++) {
        var p = presences_3[_i];
        delete matchState.players[p.userId];
        delete matchState.rematchRequests[p.userId];
        logger.info("Player left: %s", p.username);
    }
    if (matchState.gameState && matchState.gameState.status === "active") {
        // Forfeit: remaining player wins
        var remaining = Object.keys(matchState.players);
        if (remaining.length === 1) {
            var winnerId = remaining[0];
            matchState.gameState.status = "finished";
            matchState.gameState.winner = winnerId;
            matchState.rematchRequests = {};
            var loserId = presences[0].userId;
            var duration = Date.now() - matchState.gameState.startTime;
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
    return { state: state };
};
var matchLoop = function (ctx, logger, nk, dispatcher, tick, state, messages) {
    var matchState = state;
    // No players left → terminate after short grace period
    if (Object.keys(matchState.players).length === 0) {
        return null;
    }
    // ── Process incoming match messages ───────────────────────────────────────
    for (var _i = 0, messages_1 = messages; _i < messages_1.length; _i++) {
        var msg = messages_1[_i];
        if (msg.opCode === 20) {
            var finishedGame = matchState.gameState;
            var senderPresence_1 = matchState.players[msg.sender.userId];
            if (!finishedGame || finishedGame.status !== "finished") {
                if (senderPresence_1) {
                    dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Rematch is only available after game over" }), [senderPresence_1], null, true);
                }
                continue;
            }
            if (!senderPresence_1) {
                continue;
            }
            matchState.rematchRequests[msg.sender.userId] = true;
            var xPresent = Boolean(matchState.players[finishedGame.playerX]);
            var oPresent = Boolean(matchState.players[finishedGame.playerO]);
            if (!xPresent || !oPresent) {
                dispatcher.broadcastMessage(6, JSON.stringify({
                    type: "waiting_for_rematch",
                    message: "Waiting for opponent to reconnect for rematch...",
                    requestedBy: msg.sender.userId,
                }), [senderPresence_1], null, true);
                continue;
            }
            var bothAccepted = Boolean(matchState.rematchRequests[finishedGame.playerX]) && Boolean(matchState.rematchRequests[finishedGame.playerO]);
            if (bothAccepted) {
                var rematch = createInitialState(finishedGame.playerX, finishedGame.playerO, finishedGame.playerXUsername, finishedGame.playerOUsername, finishedGame.timedMode);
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
            }
            else {
                var opponentId = msg.sender.userId === finishedGame.playerX ? finishedGame.playerO : finishedGame.playerX;
                var opponentPresence = matchState.players[opponentId];
                dispatcher.broadcastMessage(6, JSON.stringify({
                    type: "waiting_for_rematch",
                    message: "Waiting for opponent to accept rematch...",
                    requestedBy: msg.sender.userId,
                }), [senderPresence_1], null, true);
                if (opponentPresence) {
                    dispatcher.broadcastMessage(6, JSON.stringify({
                        type: "waiting_for_rematch",
                        message: "".concat(matchState.usernames[msg.sender.userId] || "Opponent", " requested a rematch. Press Play Again to accept."),
                        requestedBy: msg.sender.userId,
                    }), [opponentPresence], null, true);
                }
            }
            continue;
        }
        if (msg.opCode !== 10)
            continue; // only accept move opcode
        var gs_1 = matchState.gameState;
        var senderPresence = matchState.players[msg.sender.userId];
        if (!gs_1 || gs_1.status !== "active") {
            if (senderPresence) {
                dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "No active game" }), [senderPresence], null, true);
            }
            continue;
        }
        if (msg.sender.userId !== gs_1.currentTurn) {
            if (senderPresence) {
                dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Not your turn" }), [senderPresence], null, true);
            }
            continue;
        }
        var move = void 0;
        try {
            move = JSON.parse(nk.binaryToString(msg.data));
        }
        catch (_a) {
            continue;
        }
        var pos = move.position;
        if (pos < 0 || pos > 8 || gs_1.board[pos] !== null) {
            if (senderPresence) {
                dispatcher.broadcastMessage(99, JSON.stringify({ type: "error", message: "Invalid move" }), [senderPresence], null, true);
            }
            continue;
        }
        // Apply move
        var symbol = gs_1.currentTurn === gs_1.playerX ? "X" : "O";
        gs_1.board[pos] = symbol;
        gs_1.moveCount += 1;
        gs_1.lastMoveTime = Date.now();
        var _b = checkWinner(gs_1.board), winner = _b.winner, line = _b.line;
        if (winner) {
            gs_1.status = "finished";
            gs_1.winLine = line;
            matchState.rematchRequests = {};
            var duration = Date.now() - gs_1.startTime;
            if (winner === "draw") {
                gs_1.winner = "draw";
                updateStats(nk, gs_1.playerX, gs_1.playerXUsername, "draw", duration);
                updateStats(nk, gs_1.playerO, gs_1.playerOUsername, "draw", duration);
            }
            else {
                var winnerId = symbol === "X" ? gs_1.playerX : gs_1.playerO;
                var loserId = symbol === "X" ? gs_1.playerO : gs_1.playerX;
                var winnerName = symbol === "X" ? gs_1.playerXUsername : gs_1.playerOUsername;
                var loserName = symbol === "X" ? gs_1.playerOUsername : gs_1.playerXUsername;
                gs_1.winner = winnerId;
                updateStats(nk, winnerId, winnerName, "win", duration);
                updateStats(nk, loserId, loserName, "loss", duration);
            }
            dispatcher.broadcastMessage(5, JSON.stringify({ type: "game_over", gameState: gs_1 }), null, null, true);
        }
        else {
            // Switch turn
            gs_1.currentTurn = gs_1.currentTurn === gs_1.playerX ? gs_1.playerO : gs_1.playerX;
            if (gs_1.timedMode) {
                gs_1.timerExpiry = Date.now() + gs_1.turnTimeLimit * 1000;
            }
            dispatcher.broadcastMessage(3, JSON.stringify({ type: "move_made", gameState: gs_1 }), null, null, true);
        }
    }
    // ── Timer check (runs every tick = 1s) ───────────────────────────────────
    var gs = matchState.gameState;
    if (gs && gs.status === "active" && gs.timedMode && gs.timerExpiry) {
        if (Date.now() >= gs.timerExpiry) {
            // Current player forfeits turn → opponent wins
            var timeoutUserId = gs.currentTurn;
            var winnerUserId = timeoutUserId === gs.playerX ? gs.playerO : gs.playerX;
            var winnerName = winnerUserId === gs.playerX ? gs.playerXUsername : gs.playerOUsername;
            var loserName = timeoutUserId === gs.playerX ? gs.playerXUsername : gs.playerOUsername;
            gs.status = "finished";
            gs.winner = winnerUserId;
            gs.winLine = null;
            matchState.rematchRequests = {};
            var duration = Date.now() - gs.startTime;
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
    return { state: state };
};
var matchTerminate = function (ctx, logger, nk, dispatcher, tick, state, graceSeconds) {
    dispatcher.broadcastMessage(99, JSON.stringify({ type: "server_shutdown" }), null, null, true);
    return { state: state };
};
var matchSignal = function (ctx, logger, nk, dispatcher, tick, state) {
    return { state: state, data: "" };
};
// ─── Init ─────────────────────────────────────────────────────────────────────
function InitModule(ctx, logger, nk, initializer) {
    logger.info("Lila TicTacToe backend v%s initializing", MODULE_VERSION);
    // Create leaderboard (idempotent)
    try {
        nk.leaderboardCreate(LEADERBOARD_ID, false, "desc", "set", "", {});
        logger.info("Leaderboard created: %s", LEADERBOARD_ID);
    }
    catch (e) {
        var err = String(e);
        if (err.includes("already exists")) {
            logger.debug("Leaderboard already exists");
        }
        else {
            logger.warn("Leaderboard creation failed: %v", e);
        }
    }
    // Register RPCs
    initializer.registerRpc("find_match", rpcFindMatch);
    initializer.registerRpc("get_leaderboard", rpcGetLeaderboard);
    initializer.registerRpc("get_player_stats", rpcGetPlayerStats);
    // Register match handler
    initializer.registerMatch("tictactoe", {
        matchInit: matchInit,
        matchJoinAttempt: matchJoinAttempt,
        matchJoin: matchJoin,
        matchLeave: matchLeave,
        matchLoop: matchLoop,
        matchTerminate: matchTerminate,
        matchSignal: matchSignal,
    });
    logger.info("Lila TicTacToe backend ready");
}
