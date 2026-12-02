# BotFather Branding & Setup Guide — `@QuletteBot`

Copy-paste reference for configuring `@QuletteBot` (Quantum Russian Roulette powered by real IBM Quantum QPUs via `quflip.codebam.ca`) in `@BotFather`.

> **Note:** Name, About (Short Description), and Description can also be applied directly via the Telegram Bot API (`setMyName`, `setMyShortDescription`, `setMyDescription`). Visual assets and group/privacy toggles are configured in `@BotFather`.

---

## 1. Name (≤ 64 characters)

```text
Qulette — Quantum Roulette
```

---

## 2. About / Short Description (≤ 120 characters)

Shown on the bot's profile page and in link previews (`t.me/QuletteBot`).

```text
Quantum Russian Roulette powered by real IBM Quantum QPUs via quflip.codebam.ca. Pull the trigger & collapse the wave!
```

---

## 3. Description (≤ 512 characters)

Shown in the **"What can this bot do?"** card before a user presses **Start**.

```text
⚛️ Quantum Russian Roulette for Telegram chats & groups!

Every trigger pull collapses real quantum random bits harvested from IBM Quantum QPUs via quflip.codebam.ca — no pseudo-RNG, just true quantum superposition.

• Play solo or in groups with inline trigger buttons
• Choose 2–12 chambers and 3 punishment modes: dare, mute, or kick
• Add custom dares & track survival stats per chat
• Every pull cites the live IBM Quantum backend & job ID

Tap Start or add @QuletteBot to a group to load the cylinder!
```

---

## 4. Commands (`/setcommands`)

Send `/setcommands` to `@BotFather`, select `@QuletteBot`, and paste:

```text
newgame - Load a fresh quantum revolver
pull - Pull the trigger and collapse the wave
mode - Show or set punishment mode (dare, mute, kick)
chambers - Set chamber count for the next game (2-12)
dares - View the chat's dare list
adddare - Add a custom dare for this chat
stats - View chat survival and victim stats
help - Show game rules and commands
```

---

## 5. Quick BotFather & Group Setup Checklist

- [ ] **Profile Picture (`/setuserpic`)** — Upload a square avatar (512×512+ PNG/JPG) for `@QuletteBot`.
- [ ] **Description Picture (`/mybots` → `@QuletteBot` → Edit Bot → Edit Description Picture)** — Upload a 640×360 banner image displayed above the "What can this bot do?" text.
- [ ] **Allow Groups (`/setjoingroups` → `Enable`)** — Lets users add `@QuletteBot` to group chats and supergroups.
- [ ] **Group Privacy (`/setprivacy` → keep `Enabled`)** — `@QuletteBot` only listens to `/commands` and inline button callbacks, so it does not need to read regular group messages.
- [ ] **Group Admin Rights (optional, for `mute` / `kick` modes)** — In any group that wants to use `/mode mute` or `/mode kick`, promote `@QuletteBot` to Admin with **Ban users / Restrict members** permission. Standard `/mode dare` works without admin rights.
