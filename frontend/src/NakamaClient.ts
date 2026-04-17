import { Client, Session, Socket } from "@heroiclabs/nakama-js";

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
  requestedBy?: string;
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
  private client: Client;
  private session: Session | null = null;
  private socket: Socket | null = null;
  private onMessageCallback: ((opCode: number, data: MatchMessage) => void) | null = null;
  private onDisconnectCallback: (() => void) | null = null;

  constructor(host: string, port: string, serverKey: string, useSSL = false) {
    this.client = new Client(serverKey, host, port, useSSL);
  }

  async authenticateDevice(deviceId: string, create: boolean, username: string): Promise<string> {
    try {
      this.session = await this.client.authenticateDevice(deviceId, create, username);
      
      if (this.session) {
        try {
          await this.client.updateAccount(this.session, { username: username });
        } catch (updateErr) {
          console.warn("Failed to update username (might be taken or unchanged):", updateErr);
        }
      }

      return this.session.token;
    } catch (error) {
      console.error("Authentication failed:", error);
      throw error;
    }
  }

  getCurrentUserId(): string {
    return this.session?.user_id || "";
  }

  async rpc<T = unknown>(id: string, payload: object): Promise<T> {
    if (!this.session) {
      throw new Error("Cannot execute RPC: Not authenticated");
    }
    
    // Nakama-js client handles stringifying internal object payloads.
    const response = await this.client.rpc(this.session, id, payload as any);
    
    if (response.payload) {
      try {
        if (typeof response.payload === 'string') {
          return JSON.parse(response.payload) as T;
        }
        return response.payload as unknown as T;
      } catch (e) {
        return response.payload as unknown as T;
      }
    }
    return {} as T;
  }

  async connectSocket(onMessage: (opCode: number, data: MatchMessage) => void, onDisconnect: () => void): Promise<void> {
    if (!this.session) {
      throw new Error("Cannot connect socket: Not authenticated");
    }
    
    this.onMessageCallback = onMessage;
    this.onDisconnectCallback = onDisconnect;
    
    this.socket = this.client.createSocket(this.client.useSSL, false);
    
    this.socket.onmatchdata = (matchData) => {
      if (this.onMessageCallback && matchData.data) {
        try {
          let decodedStr = "";
          if (matchData.data instanceof Uint8Array) {
             decodedStr = new TextDecoder().decode(matchData.data);
          } else if (typeof matchData.data === 'string') {
             try {
                decodedStr = atob(matchData.data);
             } catch(e) {
                decodedStr = matchData.data;
             }
          }
          
          if (decodedStr) {
             const decoded = JSON.parse(decodedStr);
             this.onMessageCallback(matchData.op_code, decoded);
          }
        } catch (e) {
          console.error("Failed to parse match data:", e, matchData.data);
        }
      }
    };
    
    this.socket.ondisconnect = () => {
      if (this.onDisconnectCallback) this.onDisconnectCallback();
    };

    await this.socket.connect(this.session, true);
  }

  async joinMatch(matchId: string): Promise<void> {
    if (!this.socket) return;
    try {
      await this.socket.joinMatch(matchId);
    } catch (e) {
      console.error("Failed to join match:", e);
    }
  }

  async sendMove(matchId: string, position: number): Promise<void> {
    if (!this.socket) return;
    try {
      const dataStr = JSON.stringify({ position });
      const data = new TextEncoder().encode(dataStr);
      await this.socket.sendMatchState(matchId, 10, data);
    } catch (e) {
      console.error("Failed to send move:", e);
    }
  }

  async requestRematch(matchId: string): Promise<void> {
    if (!this.socket) return;
    try {
      const data = new TextEncoder().encode(JSON.stringify({ rematch: true }));
      await this.socket.sendMatchState(matchId, 20, data);
    } catch (e) {
      console.error("Failed to request rematch:", e);
    }
  }

  async leaveMatch(matchId: string): Promise<void> {
    if (!this.socket) return;
    try {
      await this.socket.leaveMatch(matchId);
    } catch (e) {
      console.error("Failed to leave match:", e);
    }
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.disconnect(false);
      this.socket = null;
    }
    this.session = null;
  }
}
