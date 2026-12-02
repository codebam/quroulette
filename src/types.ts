export type PunishmentMode = "dare" | "mute" | "kick";

export interface Env {
  ROULETTE_ROOM: DurableObjectNamespace;
  QUFLIP_API_URL: string;
  QUFLIP_API_KEY: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
}

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
  username?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  date: number;
  text?: string;
}

export interface TelegramCallbackQuery {
  id: string;
  from: TelegramUser;
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface InlineKeyboardButton {
  text: string;
  callback_data: string;
}

export interface InlineKeyboardMarkup {
  inline_keyboard: InlineKeyboardButton[][];
}

export interface QuantumSource {
  backend: string;
  job_id: string;
  bit_index: number;
  harvested_at: string;
}

export interface QuantumFlipSingle {
  result: string;
  bool: boolean;
  bit: 0 | 1;
  source: QuantumSource;
  pool_remaining: number;
  refilling: boolean;
}

export interface QuantumFlipBatchItem {
  result: string;
  bool: boolean;
  bit: 0 | 1;
  source: QuantumSource;
}

export interface QuantumFlipBatch {
  results: QuantumFlipBatchItem[];
  count: number;
  pool_remaining: number;
  refilling: boolean;
}

export interface QuantumUniformResult {
  value: number;
  bitsUsed: number;
  attempts: number;
  source: QuantumSource | null;
}
