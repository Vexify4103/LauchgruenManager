# LauchManager

Discord bot for the Lauchgrün League of Legends tournament series. Manages teams, players, Fearless Draft tracking, tournament role assignment, and custom game lobby code generation.

## Features

- **Team management** — create/delete teams with linked Discord roles and voice channels
- **Player registry** — register players by Riot ID, link them to Discord accounts
- **Fearless Draft** — automatically track played champions per team across matches; prevent re-picks
- **Auto-scan** — background polling that detects completed matches and updates Fearless lists without manual input
- **Tournament codes** — generate custom game lobby codes per match via the Riot Tournament API (requires Production API key)
- **Nickname sync** — set/reset Discord nicknames to match in-game names across all teams
- **Tournament role** — bulk-assign or remove a tournament role by user ID or username list

---

## Commands

All commands require `Manage Server` or `Administrator` permission.

### Team Management

| Command       | Options                           | Description                                                |
| ------------- | --------------------------------- | ---------------------------------------------------------- |
| `/createteam` | `name` (req), `role` (opt)        | Creates a team, voice channel, and links a Discord role    |
| `/deleteteam` | `team` (req), `delete_role` (opt) | Deletes a team, its voice channel, and optionally its role |
| `/listteams`  | —                                 | Lists all registered teams and their players               |

### Player Management

| Command          | Options                                      | Description                                 |
| ---------------- | -------------------------------------------- | ------------------------------------------- |
| `/addplayer`     | `team` (req), `riotid` (req), `member` (opt) | Adds a player to a team by Riot ID          |
| `/removeplayer`  | `team` (req), `riotid` (req)                 | Removes a player from a team                |
| `/linkdiscord`   | `team` (req), `riotid` (req), `member` (req) | Links a Discord user to a registered player |
| `/unlinkdiscord` | `team` (req), `riotid` (req)                 | Removes the Discord link from a player      |

### Fearless Draft

| Command      | Options         | Description                                   |
| ------------ | --------------- | --------------------------------------------- |
| `/banned`    | `team` (req)    | Shows all locked champions for a team         |
| `/scangame`  | `id` (req)      | Scans a match ID and records played champions |
| `/resetteam` | `team` (req)    | Clears the Fearless list for one team         |
| `/resetall`  | `confirm` (req) | Clears all Fearless lists and match history   |

### Auto-Scan

| Command         | Options | Description                       |
| --------------- | ------- | --------------------------------- |
| `/watch status` | —       | Shows current auto-scan status    |
| `/watch start`  | —       | Enables background auto-scanning  |
| `/watch stop`   | —       | Disables background auto-scanning |
| `/watch poll`   | —       | Manually triggers one scan cycle  |

### Match & Tournament Codes

| Command       | Options                                       | Description                                                      |
| ------------- | --------------------------------------------- | ---------------------------------------------------------------- |
| `/startmatch` | `round` (req), `team_a` (req), `team_b` (req) | Posts a match embed; team captains click to get their lobby code |

### LoL Tracking (website-linked accounts)

Every Riot account linked on the website (`verified_riot_accounts`) is tracked. Public commands work for everyone; `/tracker` needs `Manage Server`.

| Command | Options | Description |
| ------- | ------- | ----------- |
| `/tracker feed` | `channel`, `mode` (opt) | `highlights` (default): only rank ups/downs, placements, streaks of 3/5/7/10+, pentas/quadras, 15+ kills, perfect games (0 deaths, 20+ kills + assists). `all`: every game. Post-game LP messages (LP +/-, rank, champion, KDA, KP, CS, level, duration, item build). Empty = off |
| `/tracker infopanel` | `channel` (opt) | Live panel: members grouped by tournament team, rank, last LP change, who is in game. Updates every 10 minutes (:00, :10, …). Members who are in game and live on Twitch get a link (needs `TWITCH_CLIENT_ID`/`TWITCH_CLIENT_SECRET`; members can hide it on the website). Empty = off |
| `/tracker rankroles` | `enabled` (req) | Creates Iron … Challenger roles and keeps each linked member on their highest rank |
| `/tracker leaderboard` | `channel` (opt) | 8 leaderboards (Solo/Flex rank, LP gained/lost this week, games this week, win streaks, win rate, season games), edited at every full hour |
| `/tracker recap` | `channel`, `preview` (opt) | Weekly (Mon 00:05) and monthly (1st 00:10, Berlin) recap: top/worst performers, games, promotions. `preview` shows the running period privately |
| `/tracker status` / `run` / `reloademojis` | — | Show state, run one cycle now, reload emojis after an upload |
| `/tracking off` / `on` / `status` | — | Anyone: stop or resume tracking of their own account (also a switch on the website account page). Off deletes stored LP history, removes the rank role and blocks @mention lookups by others |
| `/profile` | `member` / `riotid` (opt) | Ranks, top mastery champions, recent games, live game |
| `/champion` | `name` (req) | Server ranking for one champion: top 10 linked players by mastery points, level and last played, plus your own place. Mastery is refreshed once a day per player |
| `/matchhistory` | `member` / `riotid` / `game` / `queue` / `matchid` (opt) | Both teams side by side: champions, spells, runes, KDA; buttons for items and damage |
| `/teamanalysis` | `top` `jungle` `mid` `adc` `support` (Riot IDs), `games` | Champion pools, win rates, mastery and ban recommendations |

**Emojis.** Champion, item, spell, rune, rank and position icons are application emojis. `pnpm emojis:upload` downloads them from Data Dragon / CommunityDragon into `data/emojis/` (128x128 PNG) and uploads the missing ones with the bot token. Run it after every patch, then `/tracker reloademojis`.

**Riot rate limit.** The tracker uses `RIOT_API_KEY_TRACKER` (falls back to `RIOT_API_KEY`) behind a limiter for personal-key limits (20/s, 100/2 min). While the infopanel is on, each cycle costs 1 call per account (in game or not). The rank costs 1 more call, but is only read after a ranked game ended (every cycle for up to 20 minutes, until the LP change shows up) and once an hour for decay and missed games. Each new ranked game costs +2, champion masteries +1 per account and day. Without the infopanel the bot can't see games end, so it reads every rank every cycle. The cycle log line shows how many ranks were read. Use a separate key so the tournament autoscan keeps its own budget. Riot encrypts PUUIDs per app, so the tracker looks each linked account up again by Riot ID with its own key once (cached in `lol_puuid_map`); players who renamed their Riot ID are skipped until they re-verify on the website.

### Logs

Set `LOG_CHANNEL_ID` to a private admin channel. Every slash command execution (user, options, success/error) is posted there automatically. The bot also logs a startup message when it comes online.

### Nickname Sync

| Command       | Options         | Description                                                                 |
| ------------- | --------------- | --------------------------------------------------------------------------- |
| `/renameall`  | `confirm` (req) | Sets all linked players' nicknames to their in-game name                    |
| `/renameteam` | `team` (req)    | Same as above but for one team only                                         |
| `/clearnames` | `confirm` (req) | Resets all linked players' nicknames back to their default Discord username |

### Tournament Role

| Command                      | Options                 | Description                                               |
| ---------------------------- | ----------------------- | --------------------------------------------------------- |
| `/tournament_start_id`       | `user_id_liste` (req)   | Assigns the tournament role to a list of Discord user IDs |
| `/tournament_start_username` | `user_name_liste` (req) | Assigns the tournament role by Discord username           |
| `/tournament_stop`           | —                       | Removes the tournament role from every server member      |

---

## Setup

### 1. Prerequisites

- Node.js 20+
- pnpm
- A Riot API key ([developer.riotgames.com](https://developer.riotgames.com)) — Production key required for tournament codes

### 2. Install

```bash
pnpm install
```

### 3. Configure

Copy `.env.example` to `.env` and fill in the values:

```env
# Required
DISCORD_TOKEN=
DISCORD_CLIENT_ID=
DISCORD_GUILD_ID=
RIOT_API_KEY=

# Optional (defaults shown)
RIOT_PLATFORM=EUW1
RIOT_REGION=europe
STORAGE_PATH=data/storage.json
NICKNAME_FORMAT={gameName}

# Role & channel IDs
TOURNAMENT_ROLE_ID=
CAPTAIN_ROLE_ID=
MATCHES_CHANNEL_ID=
TEAM_VOICE_CATEGORY_ID=
AUTOSCAN_CHANNEL_ID=

# Auto-scan
AUTOSCAN_ENABLED=false
AUTOSCAN_INTERVAL_SEC=120
AUTOSCAN_MIN_PLAYERS_PER_TEAM=5

# Tournament API
TOURNAMENT_CALLBACK_URL=https://example.com/riot-callback
```

### 4. Run

```bash
# Development
pnpm dev

# Production
pnpm build && pnpm start
```

> **Note:** Slash commands are automatically registered to the configured guild on bot start.

---

## Discord Permissions

The bot requires the following permissions:

- `Manage Roles` — for assigning/removing the tournament role
- `Manage Nicknames` — for nickname sync commands
- `Manage Channels` — for creating/deleting team voice channels
- `View Channels` / `Send Messages` — for posting match embeds

The bot's role must be **above** the tournament role and all team member roles in the server's role hierarchy.

---

## User ID / Username List Format

`/tournament_start_id` and `/tournament_start_username` accept:

- Plain text pasted directly (IDs separated by spaces, commas, or newlines)
- A link to a paste service (Sourcebin, etc.) containing the list

---

## Project Structure

```
src/
├── commands/admin/   # All slash commands
├── events/           # clientReady, interactionCreate
├── lib/              # Discord embeds, Riot API, storage, nicknames, deploy
├── config.ts         # Env var loading
└── types.ts          # Shared types
data/
└── storage.json      # Persistent team/player/match data
```
