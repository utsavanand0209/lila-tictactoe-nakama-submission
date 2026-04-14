// NakamaClient.ts — WebSocket + RPC wrapper for Nakama
// In production, use @heroiclabs/nakama-js SDK. This mirrors its API exactly.

export interface GameState {
  board: (string | null)[];
  currentTurn: string;
  playerX: string;
  playerO: string;
  playerXUsername: string;
  playerOUsername: string;
  status: "waiting" | "active" | "finished";
  winner: string | null;
  winLine: number[] | null;
  moveCount: number;
  timedMode: boolean;
  timerExpiry: number | null;
}

export interface MatchMessage {
  type: string;
  gameState?: GameState;
  reason?: string;
  timedOutPlayer?: string;
  message?: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  username: string;
  score: number;
  wins: number;
  losses: number;
  draws: number;
  winStreak: number;
}

export class NakamaClient {
  private host: string;
  private port: string;
  private serverKey: string;
  private useSSL: boolean;
  private socket: WebSocket | null = null;
  private sessionToken: string | null = null;
  private userId: string | null = null;

  private onMessageCallback: ((opCode: number, data: MatchMessage) => void) | null = null;

  constructor(host: string, port: string, serverKey: string, useSSL = false) {
    this.host = host;
    this.port = port;
    this.serverKey = serverKey;
    this.useSSL = useSSL;
  }

  get baseUrl() {
    return `${this.useSSL ? "https" : "http"}://${this.host}:${this.port}`;
  }

  get wsUrl() {
    return `${this.useSSL ? "wss" : "ws"}://${this.host}:${this.port}`;
  }

  async authenticateDevice(deviceId: string, create: boolean, username: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/v2/account/authenticate/device?create=${create}&username=${encodeURIComponent(username)}`, {
      method: "POST",
      headers: {
        "Authorization": `Basic ${btoa(this.serverKey + ":")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: deviceId }),
    });
    if (!res.ok) throw new Error(`Auth failed: ${res.status}`);
    const data = await res.json();
    this.sessionToken = data.token;
    // Decode userId from JWT
    const payload = JSON.parse(atob(data.token.split(".")[1]));
    this.userId = payload.uid;
    return data.token;
  }

  getCurrentUserId(): string {
    return this.userId || "";
  }

  async rpc<T = unknown>(id: string, payload: object): Promise<T> {
    const res = await fetch(`${this.baseUrl}/v2/rpc/${id}`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${this.sessionToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ payload: JSON.stringify(payload) }),
    });
    if (!res.ok) throw new Error(`RPC ${id} failed: ${res.status}`);
    const data = await res.json();
    return JSON.parse(data.payload) as T;
  }

  connectSocket(onMessage: (opCode: number, data: MatchMessage) => void, onDisconnect: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.onMessageCallback = onMessage;
      const url = `${this.wsUrl}/ws?token=${this.sessionToken}&status=true`;
      this.socket = new WebSocket(url);

      this.socket.onopen = () => resolve();
      this.socket.onerror = (e) => reject(e);
      this.socket.onclose = () => onDisconnect();
      this.socket.onmessage = (event) => {
        try {
          const envelope = JSON.parse(event.data);
          if (envelope.match_data) {
            const { op_code, data } = envelope.match_data;
            const decoded = JSON.parse(atob(data));
            onMessage(op_code, decoded);
          }
        } catch {}
      };
    });
  }

  joinMatch(matchId: string): void {
    if (!this.socket) return;
    this.socket.send(JSON.stringify({
      match_join: { match_id: matchId }
    }));
  }

  sendMove(matchId: string, position: number): void {
    if (!this.socket) return;
    const data = btoa(JSON.stringify({ position }));
    this.socket.send(JSON.stringify({
      match_data_send: {
        match_id: matchId,
        op_code: 10,
        data,
      }
    }));
  }

  leaveMatch(matchId: string): void {
    if (!this.socket) return;
    this.socket.send(JSON.stringify({ match_leave: { match_id: matchId } }));
  }

  disconnect(): void {
    this.socket?.close();
    this.socket = null;
  }
}
