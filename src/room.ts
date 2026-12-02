import { DurableObject } from "cloudflare:workers";
import { DEFAULT_DARES } from "./dares";
import {
  QuantumPoolRefillingError,
  quantumUniform,
} from "./quantum";
import {
  TelegramApiError,
  answerCallbackQuery,
  editMessageText,
  escapeHtml,
  getUserDisplayName,
  kickChatMember,
  muteChatMember,
  sendMessage,
} from "./telegram";
import type {
  Env,
  InlineKeyboardMarkup,
  PunishmentMode,
  QuantumSource,
  TelegramChat,
  TelegramUpdate,
  TelegramUser,
} from "./types";

interface LobbyPlayer {
  id: number;
  name: string;
  joinedAt?: number;
}

const REJOIN_COOLDOWN_MS = 60_000;

/**
 * Adaptive countdown tick spacing to stay well under Telegram's 20 edits/min
 * group rate limit even for 120s countdowns.
 */
function nextTickDelayMs(remainingMs: number): number {
  if (remainingMs > 30_000) return 10_000;
  if (remainingMs > 10_000) return 5_000;
  return Math.min(3_000, Math.max(500, remainingMs));
}

interface RoomState {
  mode: PunishmentMode;
  min_players: number;
  countdown_seconds: number;
  active: number;
  chat_id: number | null;
  chat_type: string;
  game_message_id: number | null;
  players: string;
  fire_at: number | null;
  games_played: number;
  total_pulls: number;
}

interface PlayerStatRow {
  user_id: number;
  display_name: string;
  pulls: number;
  survivals: number;
  deaths: number;
}

interface CustomDareRow {
  id: number;
  text: string;
  added_by: string;
}

const EMPTY_LOBBY_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [[{ text: "🔫 Join", callback_data: "join" }]],
};

const LOBBY_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [
    [
      { text: "🔫 Join", callback_data: "join" },
      { text: "🚪 Leave", callback_data: "leave" },
    ],
  ],
};

function lobbyKeyboard(playerCount: number): InlineKeyboardMarkup {
  return playerCount > 0 ? LOBBY_KEYBOARD : EMPTY_LOBBY_KEYBOARD;
}

const PLAY_AGAIN_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [[{ text: "🔄 Play Again", callback_data: "newgame" }]],
};

const NEW_GAME_KEYBOARD: InlineKeyboardMarkup = {
  inline_keyboard: [[{ text: "🔫 New Game", callback_data: "newgame" }]],
};

function formatSourceTag(source: QuantumSource | null): string {
  if (!source) return "<i>deterministic</i>";
  const shortJob = source.job_id.slice(0, 8);
  return `<code>${escapeHtml(source.backend)}</code> · <code>${escapeHtml(shortJob)}</code>`;
}

function mentionById(id: number, name: string): string {
  return `<a href="tg://user?id=${id}">${escapeHtml(name)}</a>`;
}

function parseCommand(text: string): { cmd: string; args: string } | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return null;
  const match = trimmed.match(/^\/([a-zA-Z0-9_]+)(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/);
  if (!match) return null;
  return {
    cmd: match[1].toLowerCase(),
    args: (match[2] ?? "").trim(),
  };
}

export class RouletteRoomDO extends DurableObject<Env> {
  private queue: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`
      CREATE TABLE IF NOT EXISTS room_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        mode TEXT NOT NULL DEFAULT 'dare',
        min_players INTEGER NOT NULL DEFAULT 6,
        countdown_seconds INTEGER NOT NULL DEFAULT 15,
        active INTEGER NOT NULL DEFAULT 0,
        chat_id INTEGER,
        chat_type TEXT NOT NULL DEFAULT 'group',
        game_message_id INTEGER,
        players TEXT NOT NULL DEFAULT '[]',
        fire_at INTEGER,
        games_played INTEGER NOT NULL DEFAULT 0,
        total_pulls INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO room_state (id) VALUES (1);

      CREATE TABLE IF NOT EXISTS custom_dares (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        added_by TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS player_stats (
        user_id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL,
        pulls INTEGER NOT NULL DEFAULT 0,
        survivals INTEGER NOT NULL DEFAULT 0,
        deaths INTEGER NOT NULL DEFAULT 0
      );
    `);

    // Migrate existing rooms cleanly without losing stats or custom dares.
    const cols = sql
      .exec(`PRAGMA table_info(room_state)`)
      .toArray() as unknown as { name: string }[];
    const colNames = new Set(cols.map((c) => c.name));
    const migrations: Array<[string, string]> = [
      ["min_players", "INTEGER NOT NULL DEFAULT 6"],
      ["countdown_seconds", "INTEGER NOT NULL DEFAULT 15"],
      ["chat_id", "INTEGER"],
      ["chat_type", "TEXT NOT NULL DEFAULT 'group'"],
      ["game_message_id", "INTEGER"],
      ["players", "TEXT NOT NULL DEFAULT '[]'"],
      ["fire_at", "INTEGER"],
    ];
    for (const [col, def] of migrations) {
      if (!colNames.has(col)) {
        sql.exec(`ALTER TABLE room_state ADD COLUMN ${col} ${def}`);
      }
    }
  }

  private enqueue(fn: () => Promise<void>): Promise<void> {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  private getState(): RoomState {
    const row = this.ctx.storage.sql
      .exec(
        `SELECT mode, min_players, countdown_seconds, active, chat_id, chat_type,
                game_message_id, players, fire_at, games_played, total_pulls
         FROM room_state WHERE id = 1`,
      )
      .one();
    return row as unknown as RoomState;
  }

  private parsePlayers(raw: string | null | undefined): LobbyPlayer[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as LobbyPlayer[]) : [];
    } catch {
      return [];
    }
  }

  private recordPlayerOutcome(player: LobbyPlayer, died: boolean): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO player_stats (user_id, display_name, pulls, survivals, deaths)
       VALUES (?, ?, 1, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         display_name = excluded.display_name,
         pulls = pulls + 1,
         survivals = survivals + excluded.survivals,
         deaths = deaths + excluded.deaths`,
      player.id,
      player.name,
      died ? 0 : 1,
      died ? 1 : 0,
    );
  }

  private getAllDares(): string[] {
    const custom = this.ctx.storage.sql
      .exec(`SELECT text FROM custom_dares ORDER BY id ASC`)
      .toArray() as unknown as { text: string }[];
    return [...DEFAULT_DARES, ...custom.map((r) => r.text)];
  }

  private async pickDare(): Promise<string> {
    const dares = this.getAllDares();
    try {
      const roll = await quantumUniform(dares.length, this.env);
      return dares[roll.value];
    } catch {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return dares[buf[0] % dares.length];
    }
  }

  private renderLobby(
    players: LobbyPlayer[],
    minPlayers: number,
    mode: PunishmentMode,
    fireAt: number | null,
    statusNote?: string,
  ): string {
    const count = players.length;
    const header =
      fireAt !== null
        ? `🔫 <b>Quantum Roulette</b> · ${count} players · <code>${mode}</code>`
        : `🔫 <b>Quantum Roulette</b> · ${count}/${minPlayers} to start · <code>${mode}</code>`;

    const lines: string[] = [header];

    if (count > 0) {
      const counts = new Map<number, { name: string; n: number }>();
      for (const p of players) {
        const cur = counts.get(p.id);
        if (cur) cur.n += 1;
        else counts.set(p.id, { name: p.name, n: 1 });
      }
      const names = [...counts.values()]
        .map(({ name, n }) =>
          n > 1 ? `${escapeHtml(name)} (×${n})` : escapeHtml(name),
        )
        .join(", ");
      lines.push("", `<b>In:</b> ${names}`);
    }

    if (statusNote) {
      lines.push("", statusNote);
    } else if (fireAt !== null) {
      const secs = Math.max(1, Math.ceil((fireAt - Date.now()) / 1000));
      lines.push("", `⏳ Firing in <b>${secs}s</b> — last chance to join`);
    } else {
      const need = Math.max(0, minPlayers - count);
      lines.push("", `Waiting for ${need} more…`);
    }

    return lines.join("\n");
  }

  private async updateOrSendGameMessage(
    chatId: number,
    messageId: number | null,
    text: string,
    keyboard: InlineKeyboardMarkup,
  ): Promise<number> {
    if (messageId) {
      try {
        await editMessageText(this.env, chatId, messageId, text, keyboard);
        return messageId;
      } catch {
        // Ignore "message is not modified" or fall back if deleted
      }
    }
    return sendMessage(this.env, chatId, text, keyboard);
  }

  async alarm(): Promise<void> {
    await this.enqueue(async () => {
      try {
        await this.handleAlarm();
      } catch (err) {
        console.error("Alarm error:", err);
      }
    });
  }

  private async handleAlarm(): Promise<void> {
    const state = this.getState();
    if (!state.active || !state.chat_id || state.fire_at === null) return;

    const players = this.parsePlayers(state.players);
    if (players.length < state.min_players) {
      this.ctx.storage.sql.exec(
        `UPDATE room_state SET fire_at = NULL WHERE id = 1`,
      );
      return;
    }

    const now = Date.now();
    const remainingMs = state.fire_at - now;

    if (remainingMs <= 400) {
      await this.fireRound();
      return;
    }

    let retryAfterMs = 0;
    if (state.game_message_id) {
      const text = this.renderLobby(
        players,
        state.min_players,
        state.mode,
        state.fire_at,
      );
      try {
        await editMessageText(
          this.env,
          state.chat_id,
          state.game_message_id,
          text,
          lobbyKeyboard(players.length),
        );
      } catch (err) {
        if (err instanceof TelegramApiError && err.errorCode === 429) {
          retryAfterMs = ((err.retryAfter ?? 5) + 1) * 1000;
        }
      }
    }

    const afterEditNow = Date.now();
    const leftMs = state.fire_at - afterEditNow;
    if (leftMs <= 400) {
      await this.fireRound();
      return;
    }

    const delayMs = Math.max(retryAfterMs, nextTickDelayMs(leftMs));
    await this.ctx.storage.setAlarm(
      Math.min(state.fire_at, afterEditNow + delayMs),
    );
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const update = (await request.json()) as TelegramUpdate;
    await this.enqueue(async () => {
      try {
        await this.handleUpdate(update);
      } catch (err) {
        console.error("Error handling update:", err);
      }
    });

    return Response.json({ ok: true });
  }

  private async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.callback_query) {
      const cb = update.callback_query;
      const chat = cb.message?.chat;
      const data = cb.data ?? "";

      if (!chat) {
        await answerCallbackQuery(this.env, cb.id);
        return;
      }

      if (data === "join" || data === "pull") {
        await this.handleJoin(
          chat,
          cb.from,
          cb.message?.message_id ?? null,
          cb.id,
        );
      } else if (data === "leave") {
        await this.handleLeave(
          chat,
          cb.from,
          cb.message?.message_id ?? null,
          cb.id,
        );
      } else if (data === "newgame") {
        await answerCallbackQuery(this.env, cb.id);
        await this.handleNewGame(chat);
      } else {
        await answerCallbackQuery(this.env, cb.id);
      }
      return;
    }

    const msg = update.message;
    if (!msg || !msg.text || !msg.from) return;

    const parsed = parseCommand(msg.text);
    if (!parsed) return;

    const { cmd, args } = parsed;
    const chat = msg.chat;
    const user = msg.from;

    switch (cmd) {
      case "start":
      case "help":
        await this.handleHelp(chat);
        break;
      case "newgame":
      case "spin":
        await this.handleNewGame(chat);
        break;
      case "join":
      case "pull":
        await this.handleJoin(chat, user, null, null);
        break;
      case "leave":
        await this.handleLeave(chat, user, null, null);
        break;
      case "mode":
        await this.handleMode(chat, args);
        break;
      case "set_minimum_players":
      case "min":
        await this.handleMinPlayers(chat, args);
        break;
      case "countdown":
        await this.handleCountdown(chat, args);
        break;
      case "dares":
        await this.handleListDares(chat);
        break;
      case "adddare":
        await this.handleAddDare(chat, user, args);
        break;
      case "stats":
        await this.handleStats(chat);
        break;
      default:
        break;
    }
  }

  private async handleHelp(chat: TelegramChat): Promise<void> {
    const state = this.getState();
    const text = [
      `<b>Quantum Roulette</b> (min ${state.min_players} · ${state.countdown_seconds}s countdown · <code>${state.mode}</code>)`,
      "",
      "/newgame — open a lobby",
      "/join · /leave — enter or exit (rejoin after 60s for extra slot)",
      "/set_minimum_players 2-50 — minimum entries to start countdown",
      "/countdown 5-120 — countdown seconds before firing",
      "/mode dare|mute|kick — loser fate",
      "/dares · /adddare &lt;text&gt; — custom dares",
      "/stats — chat scoreboard",
    ].join("\n");

    await sendMessage(this.env, chat.id, text, NEW_GAME_KEYBOARD);
  }

  private async handleNewGame(chat: TelegramChat): Promise<void> {
    const state = this.getState();
    await this.ctx.storage.deleteAlarm();

    const text = this.renderLobby(
      [],
      state.min_players,
      state.mode,
      null,
    );
    const messageId = await sendMessage(
      this.env,
      chat.id,
      text,
      lobbyKeyboard(0),
    );

    this.ctx.storage.sql.exec(
      `UPDATE room_state
       SET active = 1,
           chat_id = ?,
           chat_type = ?,
           game_message_id = ?,
           players = '[]',
           fire_at = NULL
       WHERE id = 1`,
      chat.id,
      chat.type,
      messageId,
    );
  }

  private async handleJoin(
    chat: TelegramChat,
    user: TelegramUser,
    sourceMessageId: number | null,
    callbackQueryId: string | null,
  ): Promise<void> {
    const state = this.getState();
    if (!state.active) {
      if (callbackQueryId) {
        await answerCallbackQuery(this.env, callbackQueryId, "No active lobby.");
      } else {
        await sendMessage(
          this.env,
          chat.id,
          "No active lobby. Start one with /newgame.",
          NEW_GAME_KEYBOARD,
        );
      }
      return;
    }

    const players = this.parsePlayers(state.players);
    const now = Date.now();
    let lastJoinedAt = 0;
    for (const p of players) {
      if (p.id === user.id) {
        lastJoinedAt = Math.max(lastJoinedAt, p.joinedAt ?? 0);
      }
    }
    if (lastJoinedAt > 0) {
      const elapsed = now - lastJoinedAt;
      if (elapsed < REJOIN_COOLDOWN_MS) {
        const waitSec = Math.ceil((REJOIN_COOLDOWN_MS - elapsed) / 1000);
        const notice = `Wait ${waitSec}s to join again.`;
        if (callbackQueryId) {
          await answerCallbackQuery(this.env, callbackQueryId, notice);
        }
        return;
      }
    }

    players.push({ id: user.id, name: getUserDisplayName(user), joinedAt: now });

    let fireAt = state.fire_at;
    if (fireAt === null && players.length >= state.min_players) {
      const countdownMs = state.countdown_seconds * 1000;
      fireAt = now + countdownMs;
      await this.ctx.storage.setAlarm(
        Math.min(fireAt, now + nextTickDelayMs(countdownMs)),
      );
    }

    if (callbackQueryId) {
      await answerCallbackQuery(this.env, callbackQueryId);
    }

    const text = this.renderLobby(
      players,
      state.min_players,
      state.mode,
      fireAt,
    );
    const msgId = await this.updateOrSendGameMessage(
      chat.id,
      state.game_message_id ?? sourceMessageId,
      text,
      lobbyKeyboard(players.length),
    );

    this.ctx.storage.sql.exec(
      `UPDATE room_state
       SET chat_id = ?,
           chat_type = ?,
           game_message_id = ?,
           players = ?,
           fire_at = ?
       WHERE id = 1`,
      chat.id,
      chat.type,
      msgId,
      JSON.stringify(players),
      fireAt,
    );
  }

  private async handleLeave(
    chat: TelegramChat,
    user: TelegramUser,
    sourceMessageId: number | null,
    callbackQueryId: string | null,
  ): Promise<void> {
    const state = this.getState();
    if (!state.active) {
      if (callbackQueryId) {
        await answerCallbackQuery(this.env, callbackQueryId, "No active lobby.");
      }
      return;
    }

    const players = this.parsePlayers(state.players);
    const nextPlayers = players.filter((p) => p.id !== user.id);
    if (nextPlayers.length === players.length) {
      if (callbackQueryId) {
        await answerCallbackQuery(this.env, callbackQueryId, "You're not in this round.");
      }
      return;
    }

    let fireAt = state.fire_at;
    if (fireAt !== null && nextPlayers.length < state.min_players) {
      fireAt = null;
      await this.ctx.storage.deleteAlarm();
    }

    if (callbackQueryId) {
      await answerCallbackQuery(this.env, callbackQueryId);
    }

    const text = this.renderLobby(
      nextPlayers,
      state.min_players,
      state.mode,
      fireAt,
    );
    const msgId = await this.updateOrSendGameMessage(
      chat.id,
      state.game_message_id ?? sourceMessageId,
      text,
      lobbyKeyboard(nextPlayers.length),
    );

    this.ctx.storage.sql.exec(
      `UPDATE room_state
       SET game_message_id = ?,
           players = ?,
           fire_at = ?
       WHERE id = 1`,
      msgId,
      JSON.stringify(nextPlayers),
      fireAt,
    );
  }

  private async fireRound(): Promise<void> {
    const state = this.getState();
    if (!state.active || !state.chat_id) return;

    const players = this.parsePlayers(state.players);
    if (players.length < state.min_players) {
      this.ctx.storage.sql.exec(
        `UPDATE room_state SET fire_at = NULL WHERE id = 1`,
      );
      return;
    }

    let victimIndex = 0;
    let source: QuantumSource | null = null;

    if (players.length > 1) {
      try {
        const roll = await quantumUniform(players.length, this.env);
        victimIndex = roll.value;
        source = roll.source;
      } catch (err) {
        if (err instanceof QuantumPoolRefillingError) {
          const text = this.renderLobby(
            players,
            state.min_players,
            state.mode,
            state.fire_at,
            "⏳ IBM Quantum pool refilling — firing shortly…",
          );
          await this.updateOrSendGameMessage(
            state.chat_id,
            state.game_message_id,
            text,
            lobbyKeyboard(players.length),
          );
          await this.ctx.storage.setAlarm(Date.now() + 5_000);
          return;
        }
        console.error("Quantum roll failed during alarm:", err);
        await this.ctx.storage.setAlarm(Date.now() + 5_000);
        return;
      }
    }

    const victim = players[victimIndex];
    const uniquePlayers = new Map<number, LobbyPlayer>();
    for (const p of players) {
      uniquePlayers.set(p.id, p);
    }
    const survivors = [...uniquePlayers.values()].filter(
      (p) => p.id !== victim.id,
    );

    this.ctx.storage.sql.exec(
      `UPDATE room_state
       SET active = 0,
           game_message_id = NULL,
           players = '[]',
           fire_at = NULL,
           games_played = games_played + 1,
           total_pulls = total_pulls + ?
       WHERE id = 1`,
      players.length,
    );

    for (const p of uniquePlayers.values()) {
      this.recordPlayerOutcome(p, p.id === victim.id);
    }

    const punishmentLine = await this.applyPunishment(
      state.chat_id,
      state.chat_type,
      victim.id,
      state.mode,
    );

    const survivorLine =
      survivors.length > 0
        ? `Survived: ${survivors.map((p) => escapeHtml(p.name)).join(", ")}`
        : "";

    const lines = [
      `💥 <b>BANG</b> — ${mentionById(victim.id, victim.name)} (1/${players.length})`,
      ...(survivorLine ? ["", survivorLine] : []),
      "",
      punishmentLine,
      formatSourceTag(source),
    ];

    await this.updateOrSendGameMessage(
      state.chat_id,
      state.game_message_id,
      lines.join("\n"),
      PLAY_AGAIN_KEYBOARD,
    );
  }

  private async applyPunishment(
    chatId: number,
    chatType: string,
    userId: number,
    mode: PunishmentMode,
  ): Promise<string> {
    if (mode === "dare" || chatType === "private") {
      const dare = await this.pickDare();
      return `<b>Dare:</b> ${escapeHtml(dare)}`;
    }

    if (mode === "mute") {
      try {
        await muteChatMember(this.env, chatId, userId, 60);
        return `🔇 Muted for 60s.`;
      } catch {
        const dare = await this.pickDare();
        return `<b>Dare</b> <i>(couldn't mute)</i>: ${escapeHtml(dare)}`;
      }
    }

    if (mode === "kick") {
      try {
        await kickChatMember(this.env, chatId, userId);
        return `👢 Kicked.`;
      } catch {
        const dare = await this.pickDare();
        return `<b>Dare</b> <i>(couldn't kick)</i>: ${escapeHtml(dare)}`;
      }
    }

    const dare = await this.pickDare();
    return `<b>Dare:</b> ${escapeHtml(dare)}`;
  }

  private async handleMode(chat: TelegramChat, args: string): Promise<void> {
    const state = this.getState();
    const requested = args.toLowerCase();

    if (!requested) {
      await sendMessage(
        this.env,
        chat.id,
        `Mode: <code>${state.mode}</code> (<code>/mode dare|mute|kick</code>)`,
      );
      return;
    }

    if (requested !== "dare" && requested !== "mute" && requested !== "kick") {
      await sendMessage(
        this.env,
        chat.id,
        "Choose <code>dare</code>, <code>mute</code>, or <code>kick</code>.",
      );
      return;
    }

    this.ctx.storage.sql.exec(
      `UPDATE room_state SET mode = ? WHERE id = 1`,
      requested,
    );

    await sendMessage(this.env, chat.id, `Mode set to <code>${requested}</code>.`);
  }

  private async handleMinPlayers(chat: TelegramChat, args: string): Promise<void> {
    const state = this.getState();
    if (!args) {
      await sendMessage(
        this.env,
        chat.id,
        `Min players: <b>${state.min_players}</b> (<code>/set_minimum_players 2-50</code>)`,
      );
      return;
    }

    const n = Number(args);
    if (!Number.isInteger(n) || n < 2 || n > 50) {
      await sendMessage(this.env, chat.id, "Pick a number between 2 and 50.");
      return;
    }

    this.ctx.storage.sql.exec(
      `UPDATE room_state SET min_players = ? WHERE id = 1`,
      n,
    );

    await sendMessage(this.env, chat.id, `Min players set to <b>${n}</b>.`);
  }

  private async handleCountdown(chat: TelegramChat, args: string): Promise<void> {
    const state = this.getState();
    if (!args) {
      await sendMessage(
        this.env,
        chat.id,
        `Countdown: <b>${state.countdown_seconds}s</b> (<code>/countdown 5-120</code>)`,
      );
      return;
    }

    const n = Number(args.replace(/s$/i, ""));
    if (!Number.isInteger(n) || n < 5 || n > 120) {
      await sendMessage(
        this.env,
        chat.id,
        "Pick a countdown between 5 and 120 seconds.",
      );
      return;
    }

    this.ctx.storage.sql.exec(
      `UPDATE room_state SET countdown_seconds = ? WHERE id = 1`,
      n,
    );

    await sendMessage(this.env, chat.id, `Countdown set to <b>${n}s</b>.`);
  }

  private async handleListDares(chat: TelegramChat): Promise<void> {
    const custom = this.ctx.storage.sql
      .exec(`SELECT id, text, added_by FROM custom_dares ORDER BY id ASC`)
      .toArray() as unknown as CustomDareRow[];

    const lines: string[] = [
      `<b>Dares</b> (${DEFAULT_DARES.length} built-in, ${custom.length} custom)`,
    ];

    if (custom.length > 0) {
      lines.push("");
      custom.slice(-15).forEach((d, idx) => {
        lines.push(`${idx + 1}. ${escapeHtml(d.text)}`);
      });
    }

    lines.push("", "Add one with <code>/adddare &lt;text&gt;</code>");
    await sendMessage(this.env, chat.id, lines.join("\n"));
  }

  private async handleAddDare(
    chat: TelegramChat,
    user: TelegramUser,
    args: string,
  ): Promise<void> {
    if (!args) {
      await sendMessage(
        this.env,
        chat.id,
        "Usage: <code>/adddare &lt;text&gt;</code>",
      );
      return;
    }

    if (args.length > 280) {
      await sendMessage(this.env, chat.id, "Keep dares under 280 characters.");
      return;
    }

    const addedBy = getUserDisplayName(user);
    this.ctx.storage.sql.exec(
      `INSERT INTO custom_dares (text, added_by, created_at) VALUES (?, ?, ?)`,
      args,
      addedBy,
      Date.now(),
    );

    await sendMessage(
      this.env,
      chat.id,
      `Added dare: <i>${escapeHtml(args)}</i>`,
    );
  }

  private async handleStats(chat: TelegramChat): Promise<void> {
    const state = this.getState();

    const players = this.ctx.storage.sql
      .exec(
        `SELECT user_id, display_name, pulls, survivals, deaths
         FROM player_stats
         ORDER BY survivals DESC, deaths ASC
         LIMIT 8`,
      )
      .toArray() as unknown as PlayerStatRow[];

    const lines: string[] = [
      `<b>Stats</b> · ${state.games_played} games · ${state.total_pulls} entries`,
    ];

    if (players.length > 0) {
      lines.push("");
      players.forEach((p, idx) => {
        lines.push(
          `${idx + 1}. ${escapeHtml(p.display_name)} — ${p.survivals}✓ ${p.deaths}💥`,
        );
      });
    } else {
      lines.push("No games yet.");
    }

    await sendMessage(this.env, chat.id, lines.join("\n"));
  }
}
