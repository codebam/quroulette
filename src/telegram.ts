import type { Env, InlineKeyboardMarkup, TelegramUser } from "./types";

interface TelegramApiResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error_code?: number;
  description?: string;
  parameters?: {
    retry_after?: number;
  };
}

export class TelegramApiError extends Error {
  errorCode: number;
  description: string;
  retryAfter?: number;

  constructor(errorCode: number, description: string, retryAfter?: number) {
    super(`Telegram API error ${errorCode}: ${description}`);
    this.name = "TelegramApiError";
    this.errorCode = errorCode;
    this.description = description;
    this.retryAfter = retryAfter;
  }
}

async function telegramCall<T = unknown>(
  env: Env,
  method: string,
  payload: Record<string, unknown>,
): Promise<T> {
  const url = `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  const data = (await response.json().catch(() => ({
    ok: false,
    error_code: response.status,
    description: response.statusText,
  }))) as TelegramApiResponse<T>;

  if (!data.ok) {
    throw new TelegramApiError(
      data.error_code ?? response.status,
      data.description ?? "Unknown Telegram API error",
      data.parameters?.retry_after,
    );
  }

  return data.result as T;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatUser(user: TelegramUser): string {
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  const display = name || (user.username ? `@${user.username}` : `User ${user.id}`);
  return `<a href="tg://user?id=${user.id}">${escapeHtml(display)}</a>`;
}

export function getUserDisplayName(user: TelegramUser): string {
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim();
  if (name) return name;
  if (user.username) return `@${user.username}`;
  return `User ${user.id}`;
}

export async function sendMessage(
  env: Env,
  chatId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<number> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  const msg = await telegramCall<{ message_id: number }>(
    env,
    "sendMessage",
    payload,
  );
  return msg.message_id;
}

export async function editMessageText(
  env: Env,
  chatId: number,
  messageId: number,
  text: string,
  replyMarkup?: InlineKeyboardMarkup,
): Promise<void> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  await telegramCall(env, "editMessageText", payload);
}

export async function answerCallbackQuery(
  env: Env,
  callbackQueryId: string,
  text?: string,
): Promise<void> {
  const payload: Record<string, unknown> = {
    callback_query_id: callbackQueryId,
  };
  if (text) {
    payload.text = text;
  }
  await telegramCall(env, "answerCallbackQuery", payload).catch(() => {
    // Ignore expired callback query errors
  });
}

export async function muteChatMember(
  env: Env,
  chatId: number,
  userId: number,
  durationSeconds = 60,
): Promise<void> {
  const untilDate = Math.floor(Date.now() / 1000) + durationSeconds;
  await telegramCall(env, "restrictChatMember", {
    chat_id: chatId,
    user_id: userId,
    until_date: untilDate,
    permissions: {
      can_send_messages: false,
      can_send_audios: false,
      can_send_documents: false,
      can_send_photos: false,
      can_send_videos: false,
      can_send_video_notes: false,
      can_send_voice_notes: false,
      can_send_polls: false,
      can_send_other_messages: false,
      can_add_web_page_previews: false,
    },
  });
}

export async function kickChatMember(
  env: Env,
  chatId: number,
  userId: number,
): Promise<void> {
  await telegramCall(env, "banChatMember", {
    chat_id: chatId,
    user_id: userId,
  });
  await telegramCall(env, "unbanChatMember", {
    chat_id: chatId,
    user_id: userId,
    only_if_banned: true,
  });
}
