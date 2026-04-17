type Context = {
  userId?: string;
};

type Logger = {
  info(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
  debug(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
};

type Presence = {
  userId: string;
  username: string;
};

type Dispatcher = {
  broadcastMessage(
    opCode: number,
    data: string,
    presences?: Presence[] | null,
    sender?: Presence | null,
    reliable?: boolean
  ): void;
  matchLabelUpdate(label: string): void;
};

type StorageReadRequest = {
  collection: string;
  key: string;
  userId: string;
};

type StorageWriteRequest = {
  collection: string;
  key: string;
  userId: string;
  value: unknown;
  permissionRead: number;
  permissionWrite: number;
};

type NakamaLeaderboardRecord = {
  rank: number;
  ownerId: string;
  username: string;
  score: number;
  metadata?: Record<string, unknown>;
};

type MatchListRecord = {
  matchId: string;
  label?: string;
};

type Nakama = {
  storageRead(objects: StorageReadRequest[]): Array<{ value: unknown }>;
  storageWrite(objects: StorageWriteRequest[]): void;
  leaderboardRecordWrite(
    id: string,
    ownerId: string,
    username: string,
    score: number,
    subscore: number,
    metadata: Record<string, unknown>
  ): void;
  leaderboardRecordsList(
    id: string,
    owners: string[],
    limit: number,
    cursor: string | null,
    expiry: number
  ): { records: NakamaLeaderboardRecord[] };
  matchList(
    limit: number,
    authoritative: boolean,
    label: string | null,
    minSize: number,
    maxSize: number,
    query: string
  ): MatchListRecord[];
  matchCreate(module: string, params: Record<string, unknown>): string;
  leaderboardCreate(
    id: string,
    authoritative: boolean,
    sortOrder: string,
    operator: string,
    resetSchedule: string,
    metadata: Record<string, unknown>
  ): void;
  binaryToString(data: string): string;
};

type Initializer = {
  registerRpc(name: string, fn: (ctx: Context, logger: Logger, nk: Nakama, payload: string) => string): void;
  registerMatch(
    name: string,
    handlers: {
      matchInit: nkruntime.MatchInitFunction;
      matchJoinAttempt: nkruntime.MatchJoinAttemptFunction;
      matchJoin: nkruntime.MatchJoinFunction;
      matchLeave: nkruntime.MatchLeaveFunction;
      matchLoop: nkruntime.MatchLoopFunction;
      matchTerminate: nkruntime.MatchTerminateFunction;
      matchSignal: nkruntime.MatchSignalFunction;
    }
  ): void;
};

declare namespace nkruntime {
  type MatchState = {
    state: any;
    tickRate?: number;
    label?: string;
  };

  type MatchJoinAttemptResult = {
    state: any;
    accept: boolean;
    rejectMessage?: string;
  };

  type MatchSignalResult = {
    state: any;
    data: string;
  };

  type MatchMessage = {
    opCode: number;
    data: string;
    sender: Presence;
  };

  type MatchInitFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    params: any
  ) => MatchState;

  type MatchJoinAttemptFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any,
    presence: Presence,
    metadata: Record<string, unknown>
  ) => MatchJoinAttemptResult;

  type MatchJoinFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any,
    presences: Presence[]
  ) => MatchState;

  type MatchLeaveFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any,
    presences: Presence[]
  ) => MatchState;

  type MatchLoopFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any,
    messages: MatchMessage[]
  ) => MatchState | null;

  type MatchTerminateFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any,
    graceSeconds: number
  ) => MatchState;

  type MatchSignalFunction = (
    ctx: Context,
    logger: Logger,
    nk: Nakama,
    dispatcher: Dispatcher,
    tick: number,
    state: any
  ) => MatchSignalResult;
}
