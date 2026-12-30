[🇬🇧 English](#english) | [🇩🇪 Deutsch](#deutsch)

---

## English

### 🚨 v2.4.6

> **Update recommended for all users.** This version closes a security vulnerability in
> `body-parser` that affects every installation, and stops endless Jellyfin library scans.
>
> **Jellyfin scans:** Since v2.4.0, Questorr started a full Jellyfin
> library scan before every poll (every 2 minutes by default). Jellyfin cancels a
> running scan when a new one is requested, so on larger libraries scans never
> finished and could keep the CPU at 100 %.
>
> **Questorr no longer starts library scans.** Jellyfin has to pick up new files
> itself: enable real-time monitoring for your libraries, schedule a scan, or let
> Sonarr/Radarr notify Jellyfin. If you relied on Questorr's scans, notifications
> will otherwise arrive later or not at all.

> **Security: check your old logs.** When a request to Seerr failed, older versions
> could write the Seerr API key into the log files and the container log. If anybody
> else can read them, or you have shared logs (e.g. in an issue), create a new API key
> in Seerr and enter it in Questorr. Existing log files are not changed or deleted.

> **The avatar of your bot is replaced once.** Every bot receives the new Questorr
> logo at the first start, even if you have set your own avatar. The old image is saved
> as `config/avatar-backup-….png` (or `.gif`) before. To use it again, upload it in the
> [Discord Developer Portal](https://discord.com/developers/applications) under
> *Bot → Icon*. Questorr does not touch it after that.

#### ✨ New
- Season and episode notifications from the Jellyfin poller now show the poster and backdrop of the show, a description and a *View on Seerr* button.
- New Questorr logo with separate versions for the dark and light theme, a matching icon and a new bot avatar (see above).
- The DM about a new season of a subscribed series now looks like the other availability messages, with poster and title. It also has buttons, e.g. to watch the season. They follow the button settings of the DM for available titles.
- Newer Seerr versions can store several Discord IDs per user. Questorr uses the `requestedBy_settings_discordIds` field if it contains exactly one ID. With several IDs, map the user in the dashboard (step 5). The order is: the single Discord ID from Seerr (`requestedBy_settings_discordId`, as before), then the mapping in Questorr, then the new field.

#### 🐛 Fixes
- "Now available" messages could link to the wrong title and land in the wrong channel. If Jellyfin did not have the title yet, a similar title from the same year was accepted. Questorr now matches by TMDB id. Without one, the IMDb/TVDB id or the exact title, year and type must match, and there may be only one such item.
- If Jellyfin scans a title later than Seerr reports it, Questorr now keeps looking for 6 hours instead of about 90 seconds. It then adds the *Watch Now* button or moves the message to the right channel.
- `/subscribe series` almost never sent a DM, because the series was not found in Jellyfin. Existing subscriptions are kept and first brought up to date without a DM. After that, new seasons are reported as soon as they have an episode. Known seasons are saved to avoid repeated DMs.
- A damaged `subscription-store.json` was overwritten by the next change. Questorr now saves a copy as `subscription-store.json.corrupt` first. It is not restored automatically.
- Stopping and starting the bot during the first poll could leave a second poll timer running that could not be stopped. Polls and manual checks no longer overlap.
- Stopping the bot now also stops the health alerts and the daily and weekly posts.
- If Jellyfin was unreachable during the very first start, existing content could be announced as new afterwards. Questorr now waits until Jellyfin responds.
- Items found shortly before a restart or a Jellyfin outage could be lost. They are now saved, and Questorr continues with them afterwards.
- The separate channels for episodes and seasons were neither saved by the dashboard nor used by the poller (#15). They apply to seasons and episodes found in Jellyfin; "Now available" messages for Seerr requests still go to the library or series channel.
- The *Episodes*/*Seasons* checkboxes in the library list had no effect on save. They now stay in sync with the notification type checkboxes and no longer add a bogus `"on"` library.
- Saved library channels could appear empty after a page reload and be overwritten by the next change.
- Single Jellyfin items could not be loaded with an API key. Movies and series that were still waiting for metadata were therefore dropped without a notification, and seasons/episodes had no artwork.
- Season and episode notifications were sent before Jellyfin had identified the files. They now wait for metadata (up to about 30 minutes), like movies and series.
- Episodes that Jellyfin only lists as *missing*, and seasons without any available episode, are no longer announced.
- The requester's avatar was missing on requests made directly in Seerr. The avatar of the mapped Discord user is now used.
- A second request for the same series was ignored for 48 hours after the first "Now available" message, including the DM. Every request is now handled separately, with its own message and DM. A movie is still announced only once per channel, but every requester gets a DM.
- Two requests for the same title within 30 seconds were treated as one.
- If a message could not be sent to the channel, the requester did not get a DM either. Both are now independent. Questorr remembers delivered "Now available" messages, usually for 48 hours. If Seerr sends the same webhook again during this time, only the missing part is tried again.
- Movies and series that Seerr knows but nobody requested (e.g. added in Radarr/Sonarr) were never announced. Better versions of old movies are still not announced as new.
- Seasons and episodes were looked up in Seerr with the wrong id. This caused "Error checking media status" warnings and delays, and could suppress messages.
- Log messages with an additional error text were hard to read or incomplete.
- The title suggestions while typing could stay empty and log "Unknown interaction" (10062) or "already been acknowledged" (40060) when TMDB was slow. Questorr now aims to answer within about 2 seconds, if necessary without details such as the number of seasons, and avoids duplicate answers. Fast typing also causes far fewer TMDB requests.
- The DM about several new seasons used the singular ("Season 15, 16 … is"). Corrected in all languages.
- Exported configurations always contained the version 2.4.4. They now contain the real one.

#### 🗑️ Removed
- The `JELLYFIN_AUTO_REFRESH` setting, together with the automatic library scans. An existing value is ignored and deleted from `config.json`. *Poll now* no longer starts a scan either. It only looks at what Jellyfin already knows.
- The image files `logo-transparent.png` and `logo-text.png`. If you use one of them as an icon in another dashboard, switch to `/assets/icon.png`.
- The outdated Unraid template `questorr.xml`, which still pointed to the image of the former project.

#### 🔒 Security
- Updated `body-parser` to 1.20.9. This fixes GHSA-27r3-jxmh-p828, a vulnerability that allowed a single crafted request to the Questorr port to crash the bot, without a login or webhook secret.
- API keys, tokens, passwords and `Authorization` headers are now masked in log messages much more thoroughly, including URLs, error details and stack traces (see above). Not every secret can be recognized, so please check logs before you share them.
- The local folders `config`, `questorr-data` and `demo-data` and an old `lib/config.json` are no longer copied into Docker images you build yourself. Before, credentials could end up in such an image. The official images are built from the public repository and do not contain local settings.

#### ⚡ Improvements
- A poll without changes usually needs one API call instead of up to five. Older pages are only read when something changed, and at least once an hour.
- The library list is cached for 15 minutes, and waiting items are loaded together. Seasons without an available episode are only checked every 30 minutes, or as soon as a new episode of the series is found, for up to 7 days.
- Titles are looked up in a small index that is loaded once and then only updated with changes, instead of one search per title. This also speeds up `/collection`, `/cast`, `/discover` and similar commands.
- On errors such as HTTP 503/429, the poller waits longer after each attempt and respects `Retry-After`.
- Clearer log messages when the poller starts, stops or fails. The debug log shows API calls, items found and duration of every poll.
- The shortest poll interval is now 30 seconds.
- The Docker image now contains its real version and Git commit as labels.
- Genres and person searches from TMDB are cached, and identical requests to TMDB and Seerr at the same time are sent only once.

#### ℹ️ Known limitations
- Messages that Discord does not accept are not stored for later. Webhooks that arrive while the bot is stopped are lost as well, because Seerr normally does not send them again.
- The 6-hour search for titles that Jellyfin scans later ends when Questorr is restarted.
- DMs that were already sent are not updated later. If Jellyfin did not have the title yet, the DM stays without the *Watch Now* button. Only the channel message is corrected.
- If TMDB takes longer than 2 seconds, the title suggestions can stay empty until you type another character. With a slow connection to Discord, "Unknown interaction" can still occur.
- Slash command descriptions and a few dashboard labels (e.g. the *Episodes*/*Seasons* rows in the library list) are only available in English.
- `npm audit` still reports 10 production dependencies with open security advisories (1 critical, 5 high, 4 moderate, as of December 31, 2026). In our review we found no practical way to exploit them in normal use of Questorr, but this was not a professional security audit. The updates are planned for the next version.
- The image still uses Node.js 20, which has not received security updates since the end of April 2026. An update is planned for the next version.
- With `LOG_LEVEL=debug`, the log contains the full Seerr webhooks, including user names and possibly email addresses. Do not share these logs without checking them.

#### ↩️ Going back to v2.4.5
- v2.4.5 starts the library scans again and contains the `body-parser` vulnerability, so only use it temporarily. Stop the container, restore the backup of your configuration folder, set `"JELLYFIN_AUTO_REFRESH": "false"` in `config.json`, use the image `jellyforge/questorr:2.4.5` and start it again.

#### 📚 Docs
- All 6 READMEs: explanations below every setup GIF, including how root folder and library mapping work together, and a note that Questorr only reads from Jellyfin.
- The app source moved to `src/`, the changelog and the GIFs to `docs/`. Docker users do not have to change anything.

All 649 tests pass (v2.4.5: 402).

---

### 🛠️ v2.4.5

#### 🐛 Fixes
- `/report` double-posted to the admin channel for every report (movie and series) — Seerr's `ISSUE_CREATED` webhook could arrive before `/report`'s own bookkeeping call had finished, so both code paths decided "not yet recorded" and both posted. Added a brief retry before the webhook path concludes the issue is unrelated to `/report`.
- `/report series`' season option rejected `0` ("Specials") at the Discord command level (`setMinValue(1)`), so it never reached the backend fix from the previous release. Changed to `setMinValue(0)`.
- Fixed a doubled error message on a failed bot start ("Failed to register Discord commands: Failed to register Discord commands: ...") — the error was being wrapped with the same prefix twice.
- `/status` could throw and abort the reply for any long, not-yet-requested title — its button's `customId` embedded the raw title, which Discord caps at 100 characters. That title segment was never actually used downstream, so it's dropped.
- `/watchlist filter:mine` showed the server-wide request count instead of the user's own, and could miss a user's own older requests on a busy multi-user server — both fixed by using Seerr's own `requestedBy` filter server-side instead of filtering an unfiltered page client-side.
- `formatDate()`/`formatTime()`'s "auto" mode only special-cased German (and Swedish for time) — French/Spanish/Brazilian Portuguese users got US date format and 12h AM/PM instead of their own conventions. Now maps all 6 supported languages explicitly.
- 5 field names in Seerr issue-event embeds ("Issue Type", "Reported by", "Media Type", "Comment by", "Resolved by") were raw English literals that never went through the translation system — now localized across all 6 languages.
- Media-event Discord notifications (channel + DM) showed their title/description in whatever language Seerr itself is configured for instead of Questorr's own `BOT_LANGUAGE` — TMDB's own `BOT_LANGUAGE`-fetched title and overview are now preferred over Seerr's raw webhook text.
- `getTmdbLanguage()` never mapped `BOT_LANGUAGE=pt_br` to a TMDB locale, silently falling back to English for every Brazilian Portuguese install.
- TV show requests made through For You, `/random`, `/recommend`, `/similar`, `/upcoming` or Daily Pick silently failed — the "all seasons" shortcut sent Seerr an empty season list, which it accepted without creating anything. Now resolves to the show's real season numbers first, same as `/search`.
- `ROLE_ALLOWLIST`/`ROLE_BLOCKLIST` was silently bypassed by every button interaction (request buttons, the whole `/help` wizard, pagination) — the permission check only ran for slash commands and select menus. Buttons are now gated the same way, except admin-only approve/decline/issue buttons.
- A show with multiple seasons becoming available close together only triggered one "now available" notification — season-availability dedup is now keyed per season, not just per title.
- The dashboard's Library Insights movie count under-reported when a movie library contains files Jellyfin didn't tag with its internal "Movie" type — now uses the same `/Items/Counts` endpoint Jellyfin's own admin dashboard uses.
- `tagSelect.js` could misclassify a tv show as a movie when a show with more than 24 seasons had zero seasons selected so far (multi-menu picker) — `mediaType` is now carried explicitly instead of guessed from the season selection.
- Approval-DM dedup fell back to a bare TMDB id when Seerr's webhook omitted `request_id`, risking a second genuine approval for the same title being wrongly suppressed. The fallback now uses a short 30-minute TTL instead of the default 48h.
- The bot could spin up two Discord clients if two start triggers landed within the ~1-5s Discord login window (e.g. two dashboard tabs, or `AUTO_START_BOT` racing a manual click).
- The Jellyfin poller had no re-entrancy guard between the periodic tick and a manual "fast" trigger.
- `SEERR_URL` now gets the same trailing-slash normalization on save as it already got on every actual API call.
- No global handling of an expired dashboard session — an expired Bearer token now shows a localized "session expired" message and returns to login instead of failing silently.

#### 📚 Docs
- All 6 READMEs: replaced the static screenshot sections with GIFs — both the dashboard setup walkthrough and, new, actual bot usage (the full search → request → admin approval → available flow, the `/help` wizard, Random Movie/Series, daily recommendations).
- Documented that the admin channel should be restricted to trusted admins/moderators when not using Seerr's auto-approve — the Approve/Decline buttons have no permission check of their own and call Seerr with Questorr's own API key.
- Corrected a factual error in the notification table ("Request pending approval" was documented as DM-only; it actually posts to the admin channel with Approve/Decline buttons).
- Removed unreferenced assets and docs (old screenshot set, `SCREENSHOTS.md`, internal planning notes) ahead of the project's public listing.

All 402 tests pass (18 new).

---

### 🌍 v2.4.4

#### 🌍 Full French, Spanish, Brazilian Portuguese & Swedish support
- Dashboard and bot now fully support 4 new languages, on top of English and German.
- Every backend API response is now localized (was previously hardcoded English).
- Fixed remaining hardcoded English texts in the dashboard (weekday dropdowns, notification-title placeholders, per-event buttons table, user-mapping "Remove" button) across all 6 languages.
- Added `README.fr.md`, `README.es.md`, `README.pt_br.md`, `README.sv.md`, with a shared language switcher across all READMEs.

#### 🔒 Security
- `/api/config/import` now runs through the same validation (incl. the SSRF blocklist) as `/api/save-config`, and guards against a `__proto__`/`constructor`/`prototype` key in an imported config file.
- `trust proxy` now defaults to trusting exactly 1 hop instead of the full `X-Forwarded-For` chain, closing a spoofing gap for IP-based login lockout.

#### 🐛 Fixes
- Requester's Discord avatar now shows correctly in admin-channel Seerr request embeds.
- Seerr status-poller no longer misses fast approve/decline transitions that race past the "pending" status.
- Stopping the bot now actually tears down all background timers/pollers (Jellyfin poller, Seerr status poller, cleanup advisor, subscription poller, weekly digest) instead of leaving them running after the Discord client was destroyed — the same fix applies to the graceful shutdown on SIGTERM/SIGINT.
- Questorr's logo is now automatically set as the bot's Discord avatar on first start.
- Fixed hardcoded English/German hover-text (tooltips) and screen-reader labels on several buttons (Round-Trip Test, Insights Refresh, mobile Save, theme toggle, both role-filter dropdowns) that ignored the selected dashboard language.
- Fixed the Jellyfin "Poll Now" scan's live progress text ("X / ? · Y new") being hardcoded German regardless of the selected dashboard language.
- Fixed Daily Recommendation, `/random` and new-content notifications showing a wrong Seerr link, poster and overview when the picked Jellyfin item represents a whole collection (e.g. "Toy Story Collection") rather than a single movie/show — the stored TMDB id either collided with an unrelated movie/tv id or didn't resolve at all. Collection ids are now detected and linked to Seerr's `/collection/{id}` page, with a name-based TMDB search as a last-resort fallback when the id itself is unusable.
- Fixed Daily Random Pick / Daily Recommendation sending an unwanted Discord notification on every "Save Settings" click when using the legacy interval-based schedule (no HH:MM time set), instead of only on the manual test button or at the scheduled time.
- Fixed TV show requests silently failing when made through For You, `/random`, `/recommend`, `/similar`, `/upcoming` or Daily Pick — the "all seasons" shortcut sent Seerr an empty season list, which it accepted without actually creating the request (no error, no webhook, nothing in Seerr). Now resolves to the show's real season numbers first, same as `/search`.
- Fixed `ROLE_ALLOWLIST`/`ROLE_BLOCKLIST` being silently bypassed by every button interaction (request buttons, the whole `/help` wizard, pagination) — the permission check only ran for slash commands and select menus. Buttons are now gated the same way, except admin-only approve/decline/issue buttons (which only ever appear in the admin-restricted channel).
- Fixed a show with multiple seasons becoming available close together only triggering one "now available" notification — season-availability dedup was keyed by title alone, so a second season within the 48h window was wrongly treated as a duplicate of the first.
- Fixed the dashboard's Library Insights movie count under-reporting when a movie library contains files Jellyfin didn't tag with its internal "Movie" type — now uses the same `/Items/Counts` endpoint Jellyfin's own admin dashboard uses instead of a type-filtered query.
- Fixed media-event Discord notifications (channel + DM) showing their title/description in whatever language Seerr itself is configured for instead of Questorr's own `BOT_LANGUAGE` — Seerr's webhook `subject`/`message` are now only a fallback; TMDB's own `BOT_LANGUAGE`-fetched title and overview are preferred.
- Fixed `getTmdbLanguage()` never mapping `BOT_LANGUAGE=pt_br` to a TMDB locale, silently falling back to English for every Brazilian Portuguese install.

#### 🧹 Cleanup
- Removed dead code: several unused API-client functions, an abandoned query/param validation approach, unused constants, stray duplicate module exports, and a duplicated pair of URL-builder functions (consolidated into `utils/url.js`).
- Removed the unused `ws` npm dependency; added `@discordjs/rest` as an explicit dependency (previously only resolved transitively).
- Removed 10 orphaned locale keys (dashboard + bot strings) left over from earlier UI changes.

All tests passing.

---

### 🛠️ v2.4.3

#### 🔌 Automated Discord bot invite
- Dashboard Step 1 now builds the OAuth2 invite URL itself from the entered Client ID (`Send Messages | Embed Links | Pin Messages`) — no more manual OAuth2 URL Generator step.
- A second button deep-links straight to the app's Bot tab for the still-manual "enable Server Members Intent" step (Discord's API has no way to automate this).
- Missing-intent startup failures now surface a dedicated, translated error with a working deep-link to the exact settings page, instead of a generic failure or silent hang.
- Setup instructions trimmed from 7 steps to 5 to match.

#### 🐛 Fixes
- `BOT_LANGUAGE` is now seeded from the language chosen on the register screen on first run, instead of always defaulting regardless of the selected UI language.

#### 🧹 Cleanup
- Removed dead config and code accumulated across past releases: `PRIVATE_MESSAGE_MODE`, `WEBHOOK_DEBOUNCE_MS`, the unused `EMBED_SHOW_*`/`EMBED_COLOR_*` schema entries (including a 93-line dead UI block wired to non-existent DOM elements), the unused `lodash.debounce` dependency, and 161 unreferenced locale keys.
- A one-time startup migration now strips these orphaned keys from existing `config/config.json` files, extended to also cover the embed show/colour keys.
- Removed the broken `npm run create-translation` script reference (the script never existed in the repo).

#### 🔒 Security
- Resolved 10 dependency vulnerabilities (axios, body-parser, follow-redirects, form-data, joi, discord.js/undici, ws) via `npm audit fix` plus an `overrides` pin for `qs`. 0 known vulnerabilities.
- Corrected `package.json`'s `license` field from `ISC` to the actual `AGPL-3.0-only`.

#### 📚 Docs
- README hero row now shows the bot in action (`/search` result + a "now available" notification) instead of only dashboard screenshots.
- Docker Tags table and Security section no longer reference a stale version number.

All 360 tests green.

---

### 🎨 v2.4.2

#### 🆕 Dashboard redesign + dark/light theme
- **Dark/light toggle** in the navbar, persisted per browser and applied
  before paint (no flash). Dark keeps the retro neon/pixel identity; light is
  a new **Paper-Terminal** palette (parchment background, dark ink, deepened
  teal accent, pixel fonts kept).
- **Toggle switches** for boolean settings (multi-select lists stay native
  checkboxes), a **loading spinner** on the Save button, and a **pulse** on
  connected service status dots.
- **Motion layer** (GSAP, vendored locally so it works offline): login and
  dashboard entrance, About scroll reveals, and randomized falling Tetris
  pieces in the background. `prefers-reduced-motion` is honored.
- **Stats count-up** animation on the statistics summary numbers.

#### 🐛 Issue reporting (`/report`)
- New **`/report movie`** / **`/report series`** command opens a Seerr issue
  (video / audio / subtitle). Series requires season, episode and a
  description; both require a description. Title suggestions come **only from
  your Jellyfin library**, so you can't report content that isn't there.
- The issue is attributed to the **real reporter** in Seerr (not "Admin"), and
  the reporter gets a **summary DM** of what they filed.
- Issue communication stays **private**: it goes to the **admin channel** only
  (never library/public channels), and follow-ups (comment / resolved /
  reopened) are **DM'd to the reporter**.
- Admins can **comment on and resolve issues straight from Discord** (buttons +
  modal) — no Seerr web UI needed.
- Toggle the command on/off in **Step 7 → Misc** (`SHOW_REPORT_COMMAND`).

#### 🛡️ Admin audit log
- New **Audit** tab in the dashboard log viewer records who did what: request
  **approve/decline** (Discord user), **config changes** (changed key names
  only — never secret values), **bot start/stop**, and **dashboard logins**
  (success + failure with IP). Bounded and persisted.

#### 🔔 Notifications & ops
- **Proactive health alerts** — optional watchdog posts to an admin channel when
  **Seerr** or **Jellyfin** goes down or recovers.
- **Container health check** — the Docker image now ships a built-in `HEALTHCHECK`
  on `/api/health` (Portainer / Docker / Uptime Kuma).
- **All command replies are private** (ephemeral) — only visible to the user who
  ran them; the redundant "Ephemeral Message Mode" toggle was removed.
- **Auto-approve keeps the requester** — requests are attributed to the mapped
  Seerr user (`x-api-user`) even when auto-approving, so the "available" DM
  reaches the right person (that user then needs auto-approve permission in Seerr).

#### 🔌 Jellyfin 12 compatibility
- Jellyfin 12.0 removed the legacy `X-MediaBrowser-Token` / `X-Emby-Token` auth
  headers by default, which broke every Jellyfin call — library sync, cleanup
  advisor, daily pick, notifications, and the dashboard's health/status
  indicators. Questorr now authenticates with the standard
  `Authorization: MediaBrowser Token="..."` header everywhere, which works on
  both Jellyfin 12 and older 10.x/11.x servers — no configuration change needed.

#### 🩹 Polish
- Dashboard mobile/layout fixes across setup steps 4/5/7/8 (overflowing number
  fields, collapsible notifications panel, button rows, wide tables).
- Auto-approve request attribution no longer sends a conflicting body `userId`
  alongside the `x-api-user` header, which Seerr rejected with "You do not have
  permission to modify the request user".

---

### 🛠️ v2.4.1

#### 🆕 New

- **Central image on/off switch** — `EMBED_SHOW_IMAGES` toggles backdrops **and** posters on *all* Discord messages at once, plus a hardened Jellyfin backdrop fallback so daily picks keep their artwork.
- **Filterable, paginated log viewer** in the dashboard — filter by level, source tag and free text, with a running "showing X of Y" count and a *Load more* button instead of the old fixed last-1000 dump.
- **Clearer "Added to the Library" header** for new-in-Jellyfin notifications — localized per bot language and overridable via `NOTIF_TITLE_JELLYFIN_NEW`.
- **Notifications now wait** until poster/backdrop *and* description are ready (up to ~30 min, then a basic post), so new items no longer arrive bare.

#### 🐛 Fixes

- **DMs were completely broken** — Questorr tried to send to the unrendered `{{requestedBy_settings_discordId}}` placeholder. Now rejected, with the `USER_MAPPINGS` fallback restored, so request/approve/decline/available DMs arrive again.
- **Custom notification title** is now applied to the DM author line too, not only the channel embed.
- **Duplicate channel posts** for Seerr-tracked titles eliminated — the Jellyfin poller no longer double-announces what the Seerr webhook also reports. Externally added titles (not in Seerr) are still announced via a persistent metadata-wait queue that survives restarts.
- **Channel notification titles resolve live** instead of being frozen at startup — they now follow the configured bot language (e.g. German "Verfügbar" instead of English "Now Available!").

---

### 🎉 What's New in v2.4.0

#### 🆕 Weekly Library Digest
An opt-in weekly post listing what was added to your Jellyfin library in the last 7 days — new **movies**, new **series**, and **new episodes** of existing series (aggregated per series, e.g. "Breaking Bad — 8 new episodes"). Channel, day and time are configurable; nothing is posted on a quiet week. Includes a **"Send test digest now"** button with diagnostic output (how many items were found and why).

#### 🔔 `/subscribe`
Subscribe to a series and get a DM when a new season appears on Jellyfin. `/subscribe remove` unsubscribes (with autocomplete of your own subscriptions), `/subscribe list` shows your subscriptions, and `/subscribe weekly` opts into a **personalised weekly recommendation DM** based on your watch history. Also available as a button in the `/help` wizard.

#### 🚦 Per-User Request Quota
An optional rolling 7-day limit on how many requests each user can make through Questorr. Bypass roles and individual unlimited users are configurable; `0` disables it.

#### 🎛️ Dashboard Improvements
- **Role filter + Discord avatars** for member pickers (quota unlimited-users, user mapping) — pick a role to narrow a long member list
- **Channel / member dropdowns** instead of raw ID fields
- UI **language now persists per browser** — no more reverting to the default on reload/login
- **Cache-busted assets** so dashboard updates are never served stale, even behind a reverse proxy
- **Cron timing changes apply live on save** — no bot restart needed for digest/weekly/cleanup schedules

### 🎉 What's New in v2.3.0

#### New Commands

**💡 `/recommend <title>`**
Get TMDB-powered recommendations based on a movie or TV show. Select a title via autocomplete, and Questorr returns up to 5 similar titles with poster, rating, overview and availability status. Watch Now buttons link directly to Jellyfin for available items.

**🧭 `/discover <type> [genre] [year] [rating]`**
Discover media by genre, year and minimum rating. Results are randomized so every call surfaces different titles. Includes availability status and Jellyfin Watch Now links.

**📦 `/collection <title>`**
View all movies in a franchise or collection (e.g. "Harry Potter", "Marvel Avengers"). Shows each entry with release year, rating and Jellyfin availability — making it easy to spot which parts of a franchise are missing.

**🎭 `/cast <name>`**
Browse an actor's full filmography with pagination (10 items per page). Each entry shows the character name, year, rating and whether it's available in Jellyfin. Navigate through the full list with Previous/Next buttons.

**🔗 `/similar <title>`**
Find similar titles based on genre and keywords — uses a different TMDB algorithm than `/recommend` for broader discovery. Shows up to 5 results with rating, overview and availability status.

#### New Features

**✅ Availability status**
All embed lists (`/search`, `/discover`, `/recommend`, `/upcoming`, `/similar`) now show Seerr status icons next to each title: ✅ available, ⏳ requested, 📥 partially available. At a glance you can see what's already in your library.

**🎬 Content ratings**
Search embeds now display FSK/MPAA age ratings (e.g. "FSK 12", "PG-13"). The rating country is configurable via `CONTENT_RATING_COUNTRY` in the dashboard.

**📡 Streaming providers**
Shows where a title is currently available for streaming (Netflix, Disney+, Amazon Prime, etc.) via the TMDB Watch Providers API. The provider country is configurable via `PROVIDER_COUNTRY`.

**▶️ Trailer buttons**
YouTube trailer links are automatically added as buttons to `/search` and `/request` embeds when a trailer is available on TMDB.

**💚 Health-check bar**
The dashboard now shows a real-time service status bar displaying the connection state of Seerr, Jellyfin and Discord at a glance.

**📊 Statistics dashboard**
Command usage statistics with per-user breakdown and top commands. Accessible from the dashboard to see how your community uses the bot.

**🧩 Embeddable widget**
An HTML widget for Homarr, Homepage or Organizr showing bot status, uptime, command stats and start/stop controls. Configurable via the dashboard with an optional anonymization toggle (`WIDGET_ANONYMIZE_STATS`).

**🌟 Daily recommendation & random pick**
Two scheduled posting modes: a daily recommendation from your existing Jellyfin library, and a daily random pick from TMDB. Both post to a configurable Discord channel at a configurable interval.

**👤 Requester info in admin notifications**
`MEDIA_PENDING` embeds in the admin channel now show who requested the media — username and avatar are displayed in the embed footer.

**⚠️ Unsaved changes warning**
The browser now warns before navigating away from the dashboard when there are unsaved configuration changes.

#### Fixes

- `/recommend` autocomplete parsing fixed — TMDB 404 errors caused by wrong offset in the `id|mediaType` format
- Watch Now button now appears for partially available TV series (Seerr status 4 in addition to 5)
- `/cast` rewritten with full pagination (PAGE_SIZE=10) instead of showing only the first 15 items
- 8 silent `catch(_){}` blocks replaced with proper `logger.debug` error logging across all bot commands

#### Privacy

- `/watchlist` now hides other users' real names — displayed as "A User"
- Widget stats anonymization toggle (`WIDGET_ANONYMIZE_STATS`) replaces usernames with "User 1", "User 2" etc.
- Removed TMDB from system status display (not self-hosted, always reachable)

#### Security

| Fix | Details |
|-----|---------|
| Directory permissions | Config directories created with `0o755` instead of `0o777` |
| Audit logging | Webhook secret and widget API key access endpoints are now logged |
| Dependency updates | All npm dependencies updated to resolve CVEs (axios, express, undici, jws, etc.) — 0 vulnerabilities |
| JSDoc documentation | Security documentation added for user mapping endpoint |

---

## Deutsch

### 🚨 v2.4.6

> **Update für alle Nutzer empfohlen.** Diese Version schließt eine Sicherheitslücke in
> `body-parser`, die jede Installation betrifft, und beendet endlose
> Jellyfin-Bibliotheksscans.
>
> **Jellyfin-Scans:** Seit v2.4.0 startete Questorr vor jeder
> Abfrage einen kompletten Jellyfin-Bibliotheksscan (standardmäßig alle 2 Minuten).
> Jellyfin bricht einen laufenden Scan ab, sobald ein neuer angefordert wird. Bei
> größeren Bibliotheken wurden Scans deshalb nie fertig und konnten die CPU
> dauerhaft zu 100 % auslasten.
>
> **Questorr startet keine Bibliotheksscans mehr.** Neue Dateien muss Jellyfin selbst
> erfassen: über die Echtzeitüberwachung der Bibliotheken, einen geplanten Scan oder
> eine Benachrichtigung durch Sonarr/Radarr. Wer sich auf die Scans von Questorr
> verlassen hat, bekommt Meldungen sonst später oder gar nicht.

> **Sicherheit: Bitte alte Logs prüfen.** Schlug eine Anfrage an Seerr fehl, konnten
> ältere Versionen den Seerr-API-Key in die Logdateien und das Container-Log schreiben.
> Können andere diese Logs lesen oder hast du Logs weitergegeben (z. B. in einem Issue),
> erzeuge in Seerr einen neuen API-Key und trage ihn in Questorr ein. Vorhandene
> Logdateien werden weder geändert noch gelöscht.

> **Der Avatar deines Bots wird einmalig ersetzt.** Jeder Bot erhält beim ersten Start
> das neue Questorr-Logo, auch wenn du einen eigenen Avatar gesetzt hast. Das alte Bild
> wird vorher als `config/avatar-backup-….png` (oder `.gif`) gesichert. Um es wieder zu
> verwenden, lade es im [Discord Developer Portal](https://discord.com/developers/applications)
> unter *Bot → Icon* hoch. Questorr ändert es danach nicht mehr.

#### ✨ Neu
- Staffel- und Episoden-Meldungen des Jellyfin-Pollers zeigen jetzt Poster und Hintergrundbild der Serie, eine Beschreibung und einen *In Seerr ansehen*-Button.
- Neues Questorr-Logo mit eigener Version für den dunklen und den hellen Modus, dazu ein passendes Icon und ein neuer Bot-Avatar (siehe oben).
- Die DM über eine neue Staffel einer abonnierten Serie sieht jetzt aus wie die anderen Verfügbarkeitsmeldungen, mit Poster und Titel. Außerdem hat sie Buttons, z. B. zum Ansehen der Staffel. Es gelten die Button-Einstellungen der DM für verfügbare Titel.
- Neuere Seerr-Versionen können mehrere Discord-IDs pro Benutzer speichern. Questorr verwendet das Feld `requestedBy_settings_discordIds`, wenn es genau eine ID enthält. Bei mehreren IDs ordne den Benutzer im Dashboard zu (Schritt 5). Die Reihenfolge ist: zuerst die einzelne Discord-ID aus Seerr (`requestedBy_settings_discordId`, wie bisher), dann die Zuordnung in Questorr, dann das neue Feld.

#### 🐛 Fixes
- „Jetzt verfügbar“-Meldungen konnten auf den falschen Titel verlinken und im falschen Channel landen. Kannte Jellyfin den Titel noch nicht, wurde ein ähnlicher Titel aus demselben Jahr akzeptiert. Questorr ordnet jetzt nach TMDB-ID zu. Fehlt sie, müssen die IMDb-/TVDB-ID oder Titel, Jahr und Medientyp exakt passen, und es darf nur einen solchen Eintrag geben.
- Erfasst Jellyfin einen Titel später, als Seerr ihn meldet, sucht Questorr jetzt 6 Stunden statt rund 90 Sekunden weiter. Danach ergänzt es den Button *Jetzt ansehen* oder verschiebt die Nachricht in den richtigen Channel.
- `/subscribe series` verschickte fast nie eine DM, weil die Serie in Jellyfin nicht gefunden wurde. Bestehende Abos bleiben erhalten und werden zuerst ohne DM auf den aktuellen Stand gebracht. Danach werden neue Staffeln gemeldet, sobald sie eine Folge haben. Bekannte Staffeln werden gespeichert, um wiederholte DMs zu vermeiden.
- Eine beschädigte `subscription-store.json` wurde bei der nächsten Änderung überschrieben. Questorr speichert jetzt vorher eine Kopie als `subscription-store.json.corrupt`. Sie wird nicht automatisch wiederhergestellt.
- Stoppen und Starten des Bots während der ersten Abfrage konnte einen zweiten Timer hinterlassen, der sich nicht mehr stoppen ließ. Abfragen und manuelle Prüfungen überschneiden sich nicht mehr.
- Beim Stoppen des Bots enden jetzt auch die Health-Alarme sowie die täglichen und wöchentlichen Posts.
- War Jellyfin beim allerersten Start nicht erreichbar, konnten vorhandene Inhalte danach als neu gemeldet werden. Questorr wartet jetzt, bis Jellyfin antwortet.
- Inhalte, die kurz vor einem Neustart oder einem Jellyfin-Ausfall gefunden wurden, konnten verloren gehen. Sie werden jetzt gespeichert, und Questorr macht danach mit ihnen weiter.
- Die eigenen Channels für Episoden und Staffeln wurden weder vom Dashboard gespeichert noch vom Poller verwendet (#15). Sie gelten für Staffeln und Episoden, die in Jellyfin gefunden werden. „Jetzt verfügbar“-Meldungen zu Seerr-Anfragen gehen weiterhin in den Bibliotheks- oder Serien-Channel.
- Die Checkboxen *Episodes*/*Seasons* in der Bibliotheksliste hatten beim Speichern keine Wirkung. Sie sind jetzt mit den Benachrichtigungstypen synchron und legen keine falsche Bibliothek `"on"` mehr an.
- Gespeicherte Bibliotheks-Channels konnten nach dem Neuladen leer erscheinen und bei der nächsten Änderung überschrieben werden.
- Einzelne Jellyfin-Einträge ließen sich mit einem API-Key nicht laden. Filme und Serien, die noch auf Metadaten warteten, wurden deshalb ohne Meldung verworfen, und Staffeln/Episoden hatten keine Bilder.
- Staffel- und Episoden-Meldungen kamen, bevor Jellyfin die Dateien erkannt hatte. Sie warten jetzt wie Filme und Serien auf Metadaten (bis zu etwa 30 Minuten).
- Episoden, die Jellyfin nur als *fehlend* führt, und Staffeln ohne verfügbare Episode werden nicht mehr gemeldet.
- Bei direkt in Seerr gestellten Anfragen fehlte das Bild des Anfragers. Jetzt wird der Avatar des zugeordneten Discord-Nutzers verwendet.
- Eine zweite Anfrage für dieselbe Serie wurde nach der ersten „Jetzt verfügbar“-Meldung 48 Stunden lang ignoriert, einschließlich der DM. Jede Anfrage wird jetzt getrennt behandelt, mit eigener Meldung und DM. Ein Film wird weiterhin nur einmal pro Channel gemeldet, aber alle Anfragenden erhalten eine DM.
- Zwei Anfragen für denselben Titel innerhalb von 30 Sekunden wurden als eine behandelt.
- Konnte eine Nachricht nicht in den Channel gesendet werden, fiel auch die DM weg. Beides ist jetzt unabhängig. Questorr merkt sich zugestellte „Jetzt verfügbar“-Meldungen in der Regel 48 Stunden lang. Sendet Seerr denselben Webhook in dieser Zeit erneut, wird nur der fehlende Teil noch einmal versucht.
- Filme und Serien, die Seerr kennt, aber niemand angefragt hat (z. B. in Radarr/Sonarr hinzugefügt), wurden nie gemeldet. Bessere Versionen alter Filme werden weiterhin nicht als neu gemeldet.
- Staffeln und Episoden wurden in Seerr mit der falschen ID abgefragt. Das verursachte „Error checking media status“-Warnungen und Verzögerungen und konnte Meldungen unterdrücken.
- Logmeldungen mit zusätzlichem Fehlertext waren schwer lesbar oder unvollständig.
- Die Titelvorschläge beim Tippen konnten leer bleiben und „Unknown interaction“ (10062) oder „already been acknowledged“ (40060) ins Log schreiben, wenn TMDB langsam war. Questorr versucht jetzt, innerhalb von etwa 2 Sekunden zu antworten, notfalls ohne Details wie die Staffelzahl, und vermeidet doppelte Antworten. Schnelles Tippen löst außerdem deutlich weniger TMDB-Anfragen aus.
- Die DM über mehrere neue Staffeln stand in der Einzahl („Staffel 15, 16 … ist“). In allen Sprachen korrigiert.
- Exportierte Konfigurationen enthielten immer die Version 2.4.4. Jetzt steht dort die echte.

#### 🗑️ Entfernt
- Die Einstellung `JELLYFIN_AUTO_REFRESH` samt den automatischen Bibliotheksscans. Ein vorhandener Wert wird ignoriert und aus der `config.json` gelöscht. Auch *Jetzt prüfen* startet keinen Scan mehr, sondern fragt nur ab, was Jellyfin bereits kennt.
- Die Bilddateien `logo-transparent.png` und `logo-text.png`. Wer eine davon als Icon in einem anderen Dashboard nutzt, stellt auf `/assets/icon.png` um.
- Die veraltete Unraid-Vorlage `questorr.xml`, die noch auf das Image des früheren Projekts zeigte.

#### 🔒 Sicherheit
- `body-parser` auf 1.20.9 aktualisiert. Das behebt GHSA-27r3-jxmh-p828, eine Schwachstelle, durch die eine einzelne präparierte Anfrage an den Questorr-Port den Bot ohne Login oder Webhook-Secret abstürzen lassen konnte.
- API-Keys, Tokens, Passwörter und `Authorization`-Header werden jetzt in Logmeldungen deutlich gründlicher maskiert, auch in URLs, Fehlerdetails und Stacktraces (siehe oben). Nicht jedes Geheimnis wird erkannt. Prüfe Logs deshalb, bevor du sie weitergibst.
- Die lokalen Ordner `config`, `questorr-data` und `demo-data` und eine alte `lib/config.json` werden nicht mehr in selbst gebaute Docker-Images kopiert. Vorher konnten so Zugangsdaten in einem solchen Image landen. Die offiziellen Images werden aus dem öffentlichen Repository gebaut und enthalten keine lokalen Einstellungen.

#### ⚡ Verbesserungen
- Eine Abfrage ohne Änderungen braucht meist nur noch einen API-Aufruf statt bis zu fünf. Ältere Seiten werden nur gelesen, wenn sich etwas geändert hat, mindestens aber einmal pro Stunde.
- Die Bibliotheksliste wird 15 Minuten zwischengespeichert, und wartende Inhalte werden gemeinsam geladen. Staffeln ohne verfügbare Episode werden nur alle 30 Minuten geprüft oder sobald eine neue Episode der Serie gefunden wird, höchstens 7 Tage lang.
- Titel werden in einem kleinen Index gesucht, der einmal geladen und danach nur mit Änderungen aktualisiert wird, statt einer Suche pro Titel. Das beschleunigt auch `/collection`, `/cast`, `/discover` und ähnliche Befehle.
- Bei Fehlern wie HTTP 503/429 wartet der Poller nach jedem Versuch länger und beachtet `Retry-After`.
- Klarere Logmeldungen bei Start, Stopp und Fehlern des Pollers. Im Debug-Log stehen API-Aufrufe, gefundene Inhalte und Dauer jeder Abfrage.
- Das kürzeste Abfrageintervall beträgt jetzt 30 Sekunden.
- Das Docker-Image enthält jetzt seine echte Version und den Git-Commit als Labels.
- Genres und Personensuchen von TMDB werden zwischengespeichert, und gleichzeitige identische Anfragen an TMDB und Seerr werden nur einmal gesendet.

#### ℹ️ Bekannte Einschränkungen
- Nachrichten, die Discord nicht annimmt, werden nicht für später gespeichert. Auch Webhooks, die bei gestopptem Bot eintreffen, gehen verloren, weil Seerr sie normalerweise nicht erneut sendet.
- Die 6-stündige Suche nach Titeln, die Jellyfin später erfasst, endet bei einem Neustart von Questorr.
- Bereits versendete DMs werden nicht nachträglich aktualisiert. Kannte Jellyfin den Titel noch nicht, bleibt die DM ohne den Button *Jetzt ansehen*. Nur die Nachricht im Channel wird korrigiert.
- Braucht TMDB länger als 2 Sekunden, können die Titelvorschläge leer bleiben, bis man ein weiteres Zeichen tippt. Bei langsamer Verbindung zu Discord kann „Unknown interaction“ weiterhin auftreten.
- Die Beschreibungen der Slash-Commands und einzelne Dashboard-Texte (z. B. die Zeilen *Episodes*/*Seasons* in der Bibliotheksliste) gibt es nur auf Englisch.
- `npm audit` meldet noch 10 produktive Abhängigkeiten mit offenen Sicherheitsmeldungen (1 kritisch, 5 hoch, 4 mittel, Stand 31. Dezember 2026). Bei unserer Prüfung haben wir keinen praktikablen Weg gefunden, sie bei normaler Nutzung von Questorr auszunutzen. Das war aber kein professionelles Sicherheitsaudit. Die Updates sind für die nächste Version vorgesehen.
- Das Image verwendet noch Node.js 20, das seit Ende April 2026 keine Sicherheitsupdates mehr erhält. Ein Update ist für die nächste Version vorgesehen.
- Mit `LOG_LEVEL=debug` enthält das Log die vollständigen Seerr-Webhooks, einschließlich Benutzernamen und möglicherweise E-Mail-Adressen. Gib solche Logs nicht ungeprüft weiter.

#### ↩️ Zurück zu v2.4.5
- v2.4.5 startet wieder die Bibliotheksscans und enthält die Schwachstelle in `body-parser`, nutze sie also nur vorübergehend. Stoppe den Container, spiele die Sicherung deines Konfigurationsordners zurück, setze in der `config.json` `"JELLYFIN_AUTO_REFRESH": "false"`, verwende das Image `jellyforge/questorr:2.4.5` und starte ihn wieder.

#### 📚 Doku
- Alle 6 READMEs: Erklärungen unter jedem Setup-GIF, unter anderem zum Zusammenspiel von Root-Folder- und Bibliotheks-Zuordnung, sowie der Hinweis, dass Questorr nur aus Jellyfin liest.
- Der Quellcode liegt jetzt in `src/`, Changelog und GIFs in `docs/`. Docker-Nutzer müssen nichts ändern.

Alle 649 Tests grün (v2.4.5: 402).

---

### 🛠️ v2.4.5

#### 🐛 Fixes
- `/report` postete bei jedem Report (Film und Serie) doppelt in den Admin-Kanal — Seerrs `ISSUE_CREATED`-Webhook konnte ankommen, bevor `/report`s eigene Registrierung abgeschlossen war, wodurch beide Codepfade "noch nicht erfasst" annahmen und beide posteten. Kurzer Retry ergänzt, bevor der Webhook-Pfad selbst postet.
- Die Staffel-Option bei `/report series` lehnte `0` ("Specials") bereits auf Discord-Command-Ebene ab (`setMinValue(1)`), wodurch der Backend-Fix aus dem letzten Release nie griff. Jetzt auf `setMinValue(0)` korrigiert.
- Doppelten Fehlertext beim fehlgeschlagenen Bot-Start behoben ("Failed to register Discord commands: Failed to register Discord commands: ...") — der Fehler wurde zweimal mit demselben Präfix umwickelt.
- `/status` konnte bei langen, noch nicht angefragten Titeln abstürzen und die Antwort abbrechen — der Button-customId enthielt den rohen Titel, den Discord auf 100 Zeichen begrenzt. Dieses Titel-Segment wurde nie tatsächlich genutzt und wird jetzt weggelassen.
- `/watchlist filter:mine` zeigte die serverweite Anfragenzahl statt der eigenen und konnte eigene ältere Anfragen auf stark frequentierten Mehrbenutzer-Servern übersehen — beides behoben durch serverseitiges Filtern über Seerrs eigenen `requestedBy`-Parameter statt clientseitigem Filtern einer ungefilterten Seite.
- `formatDate()`/`formatTime()`s "auto"-Modus kannte nur Deutsch (und Schwedisch bei der Zeit) als Sonderfall — Französisch/Spanisch/Brasilianisches Portugiesisch bekamen US-Datumsformat und 12h-AM/PM statt der eigenen Konventionen. Jetzt alle 6 unterstützten Sprachen explizit abgebildet.
- 5 Feldnamen in Seerr-Issue-Event-Embeds ("Issue Type", "Reported by", "Media Type", "Comment by", "Resolved by") waren rohe englische Strings ohne Übersetzung — jetzt in allen 6 Sprachen lokalisiert.
- Media-Event-Benachrichtigungen (Kanal + DM) zeigten Titel/Beschreibung in der Sprache, die in Seerr selbst eingestellt ist, statt in Questorrs eigenem `BOT_LANGUAGE` — TMDBs eigener, über `BOT_LANGUAGE` abgerufener Titel und Beschreibungstext wird jetzt bevorzugt.
- `getTmdbLanguage()` hat `BOT_LANGUAGE=pt_br` nie auf eine TMDB-Sprache abgebildet und fiel dadurch bei jeder brasilianisch-portugiesischen Installation still auf Englisch zurück.
- Serien-Anfragen über For You, `/random`, `/recommend`, `/similar`, `/upcoming` oder Daily Pick schlugen stillschweigend fehl — die "alle Staffeln"-Abkürzung schickte Seerr eine leere Staffelliste, die akzeptiert wurde, ohne etwas zu erzeugen. Staffeln werden jetzt vorher wie bei `/search` in echte Staffelnummern aufgelöst.
- `ROLE_ALLOWLIST`/`ROLE_BLOCKLIST` wurde bei jeder Button-Interaktion stillschweigend umgangen (Request-Buttons, der komplette `/help`-Wizard, Pagination) — die Berechtigungsprüfung lief bisher nur bei Slash-Commands und Auswahlmenüs. Buttons werden jetzt genauso geprüft, mit Ausnahme der Admin-Buttons für Genehmigen/Ablehnen/Issues.
- Bei einer Serie mit mehreren, kurz hintereinander verfügbar werdenden Staffeln kam nur eine "jetzt verfügbar"-Benachrichtigung — die Staffel-Verfügbarkeits-Dedup ist jetzt pro Staffel statt nur pro Titel geschlüsselt.
- Die Filmanzahl unter Library Insights im Dashboard war zu niedrig, wenn eine Film-Bibliothek Dateien enthält, die Jellyfin intern nicht als "Movie"-Typ getaggt hat — nutzt jetzt denselben `/Items/Counts`-Endpunkt wie Jellyfins eigenes Admin-Dashboard.
- `tagSelect.js` konnte eine Serie fälschlich als Film klassifizieren, wenn bei einer Serie mit mehr als 24 Staffeln noch keine Staffel ausgewählt war (Multi-Menü-Picker) — `mediaType` wird jetzt explizit übergeben statt aus der Staffelauswahl geraten.
- Die Genehmigungs-DM-Dedup fiel auf eine bloße TMDB-ID zurück, wenn Seerrs Webhook `request_id` wegließ — das riskierte, eine zweite echte Genehmigung desselben Titels fälschlich zu unterdrücken. Der Fallback nutzt jetzt eine kurze 30-Minuten-TTL statt der Standard-48h.
- Der Bot konnte zwei Discord-Clients starten, wenn zwei Start-Trigger innerhalb des ~1-5s-Discord-Login-Fensters lagen (z. B. zwei Dashboard-Tabs oder `AUTO_START_BOT` gleichzeitig mit einem manuellen Klick).
- Der Jellyfin-Poller hatte keinen Re-Entrancy-Schutz zwischen dem periodischen Tick und einem manuellen "Fast"-Trigger.
- `SEERR_URL` bekommt beim Speichern jetzt dieselbe Trailing-Slash-Normalisierung, die bereits bei jedem echten API-Call galt.
- Keine globale Behandlung einer abgelaufenen Dashboard-Sitzung — ein abgelaufener Bearer-Token zeigt jetzt eine lokalisierte "Sitzung abgelaufen"-Meldung und kehrt zum Login zurück, statt still zu scheitern.

#### 📚 Dokumentation
- Alle 6 READMEs: statische Screenshot-Abschnitte durch GIFs ersetzt — sowohl den Dashboard-Setup-Walkthrough als auch, neu, die tatsächliche Bot-Nutzung (kompletter Suchen → Anfragen → Admin-Genehmigung → Verfügbar-Flow, der `/help`-Wizard, Random Movie/Series, tägliche Empfehlungen).
- Dokumentiert, dass der Admin-Kanal auf vertrauenswürdige Admins/Moderatoren beschränkt sein sollte, wenn Seerrs Auto-Genehmigung nicht genutzt wird — die Genehmigen-/Ablehnen-Buttons haben keine eigene Berechtigungsprüfung und rufen Seerr mit Questorrs eigenem API-Key auf.
- Faktischen Fehler in der Benachrichtigungstabelle korrigiert ("Anfrage ausstehend" war als reine DM dokumentiert; tatsächlich postet es mit Genehmigen-/Ablehnen-Buttons in den Admin-Kanal).
- Unreferenzierte Assets und Dokumente entfernt (alter Screenshot-Satz, `SCREENSHOTS.md`, interne Planungsnotizen) im Vorfeld der öffentlichen Listung des Projekts.

Alle 402 Tests grün (18 neu).

---

### 🌍 v2.4.4

#### 🌍 Vollständige Unterstützung für Französisch, Spanisch, brasilianisches Portugiesisch & Schwedisch
- Dashboard und Bot unterstützen jetzt zusätzlich zu Englisch und Deutsch vier weitere Sprachen vollständig.
- Jede Backend-API-Antwort ist jetzt lokalisiert (vorher hartcodiertes Englisch).
- Verbleibende hartcodierte englische Texte im Dashboard behoben (Wochentag-Dropdowns, Platzhalter bei Benachrichtigungs-Titeln, Buttons-je-Benachrichtigung-Tabelle, "Remove"-Button bei Benutzerzuordnungen) — für alle 6 Sprachen.
- `README.fr.md`, `README.es.md`, `README.pt_br.md`, `README.sv.md` hinzugefügt, mit einheitlichem Sprachumschalter über alle READMEs.

#### 🔒 Sicherheit
- `/api/config/import` läuft jetzt durch dieselbe Validierung (inkl. SSRF-Blocklist) wie `/api/save-config` und schützt vor einem `__proto__`/`constructor`/`prototype`-Schlüssel in einer importierten Config-Datei.
- `trust proxy` vertraut standardmäßig nur noch genau einem Hop statt der kompletten `X-Forwarded-For`-Kette — schließt eine Spoofing-Lücke beim IP-basierten Login-Lockout.

#### 🐛 Fixes
- Das Profilbild des Anfragers wird jetzt korrekt in Admin-Kanal-Seerr-Anfrage-Embeds angezeigt.
- Der Seerr-Status-Poller verpasst keine schnellen Genehmigungen/Ablehnungen mehr, die den "pending"-Status überspringen.
- Das Stoppen des Bots räumt jetzt tatsächlich alle Hintergrund-Timer/Poller ab (Jellyfin-Poller, Seerr-Status-Poller, Cleanup-Advisor, Subscription-Poller, Weekly-Digest), statt sie nach dem Zerstören des Discord-Clients weiterlaufen zu lassen — derselbe Fix gilt auch beim Graceful Shutdown via SIGTERM/SIGINT.
- Das Questorr-Logo wird jetzt automatisch als Bot-Avatar beim ersten Start gesetzt.
- Hartcodierte englische/deutsche Hover-Texte (Tooltips) und Screenreader-Labels bei mehreren Buttons behoben (Round-Trip Test, Insights Aktualisieren, mobiler Speichern-Button, Theme-Umschalter, beide Rollen-Filter-Dropdowns) — diese ignorierten bisher die gewählte Dashboard-Sprache.
- Den Live-Fortschrittstext des Jellyfin-"Poll Now"-Scans ("X / ? · Y neu") behoben — war hartcodiert Deutsch, unabhängig von der gewählten Dashboard-Sprache.
- Falsche Seerr-Links, Poster und Beschreibungen bei Daily Recommendation, `/random` und Neuzugang-Benachrichtigungen behoben, wenn das ausgewählte Jellyfin-Item eine ganze Filmreihe/Kollektion darstellt (z. B. "Toy Story Filmreihe") statt eines einzelnen Films/einer Serie — die gespeicherte TMDB-ID kollidierte entweder mit einer unabhängigen Film-/Serien-ID oder löste sich gar nicht auf. Kollektions-IDs werden jetzt erkannt und korrekt auf Seerrs `/collection/{id}`-Seite verlinkt, mit einer namensbasierten TMDB-Suche als letzter Rückfalloption, wenn die ID selbst unbrauchbar ist.
- Behoben, dass Daily Random Pick / Daily Recommendation bei jedem Klick auf "Save Settings" eine ungewollte Discord-Benachrichtigung gesendet haben, wenn der Legacy-Intervall-Zeitplan (keine HH:MM-Uhrzeit gesetzt) verwendet wurde — statt nur über den manuellen Test-Button oder zur eingestellten Uhrzeit.
- Behoben, dass Serien-Anfragen über For You, `/random`, `/recommend`, `/similar`, `/upcoming` oder Daily Pick stillschweigend fehlschlugen — die "alle Staffeln"-Abkürzung schickte Seerr eine leere Staffelliste, die zwar akzeptiert wurde, aber keine echte Anfrage erzeugte (kein Fehler, kein Webhook, nichts in Seerr sichtbar). Staffeln werden jetzt vorher wie bei `/search` in echte Staffelnummern aufgelöst.
- Behoben, dass `ROLE_ALLOWLIST`/`ROLE_BLOCKLIST` bei jeder Button-Interaktion stillschweigend umgangen wurde (Request-Buttons, der komplette `/help`-Wizard, Pagination) — die Berechtigungsprüfung lief bisher nur bei Slash-Commands und Auswahlmenüs. Buttons werden jetzt genauso geprüft, mit Ausnahme der Admin-Buttons für Genehmigen/Ablehnen/Issues (die ohnehin nur im admin-geschützten Kanal erscheinen).
- Behoben, dass bei einer Serie mit mehreren, kurz hintereinander verfügbar werdenden Staffeln nur eine "jetzt verfügbar"-Benachrichtigung kam — die Staffel-Verfügbarkeits-Dedup wurde nur nach Titel geschlüsselt, wodurch eine zweite Staffel innerhalb des 48h-Fensters fälschlich als Duplikat der ersten behandelt wurde.
- Behoben, dass die Filmanzahl unter Library Insights im Dashboard zu niedrig angezeigt wurde, wenn eine Film-Bibliothek Dateien enthält, die Jellyfin intern nicht als "Movie"-Typ getaggt hat — nutzt jetzt denselben `/Items/Counts`-Endpunkt, den auch Jellyfins eigenes Admin-Dashboard verwendet, statt einer typgefilterten Abfrage.
- Behoben, dass Titel/Beschreibung bei Media-Event-Benachrichtigungen (Kanal + DM) in der Sprache erschienen, die in Seerr selbst eingestellt ist, statt in Questorrs eigenem `BOT_LANGUAGE` — Seerrs Webhook-`subject`/`message` dienen jetzt nur noch als Rückfalloption; bevorzugt wird TMDBs eigener, über `BOT_LANGUAGE` abgerufener Titel und Beschreibungstext.
- Behoben, dass `getTmdbLanguage()` `BOT_LANGUAGE=pt_br` nie auf eine TMDB-Sprache abgebildet hat und dadurch bei jeder brasilianisch-portugiesischen Installation still auf Englisch zurückfiel.

#### 🧹 Aufräumarbeiten
- Toter Code entfernt: mehrere unbenutzte API-Client-Funktionen, ein verworfener Query/Param-Validierungsansatz, unbenutzte Konstanten, verwaiste doppelte Modul-Exporte und ein dupliziertes Paar URL-Builder-Funktionen (in `utils/url.js` konsolidiert).
- Unbenutzte npm-Abhängigkeit `ws` entfernt; `@discordjs/rest` als explizite Abhängigkeit ergänzt (vorher nur zufällig transitiv aufgelöst).
- 10 verwaiste Locale-Keys entfernt (Dashboard + Bot-Strings), Überbleibsel früherer UI-Änderungen.

Alle Tests grün.

---

### 🛠️ v2.4.3

#### 🔌 Automatisierte Discord-Bot-Einladung
- Dashboard Schritt 1 baut die OAuth2-Einladungs-URL jetzt selbst aus der eingegebenen Client-ID (`Nachrichten senden | Links einbetten | Nachrichten anheften`) — kein manueller Schritt über den OAuth2 URL Generator mehr nötig.
- Ein zweiter Button verlinkt direkt zum Bot-Tab der App für den weiterhin manuellen Schritt "Server Members Intent aktivieren" (Discords API bietet dafür keine Automatisierung).
- Fehlende Intents beim Start zeigen jetzt einen eigenen, übersetzten Fehler mit funktionierendem Deep-Link zur passenden Einstellungsseite, statt eines generischen Fehlers oder eines stillen Hängers.
- Setup-Anleitung von 7 auf 5 Schritte gekürzt.

#### 🐛 Fehlerbehebungen
- `BOT_LANGUAGE` wird beim ersten Start jetzt aus der auf dem Registrierungsbildschirm gewählten Sprache übernommen, statt immer unabhängig von der gewählten UI-Sprache auf den Standard zurückzufallen.

#### 🧹 Aufräumarbeiten
- Toter Code und tote Konfiguration aus früheren Releases entfernt: `PRIVATE_MESSAGE_MODE`, `WEBHOOK_DEBOUNCE_MS`, die ungenutzten `EMBED_SHOW_*`/`EMBED_COLOR_*`-Schema-Einträge (inklusive eines 93 Zeilen langen toten UI-Blocks für nicht existierende DOM-Elemente), die ungenutzte `lodash.debounce`-Abhängigkeit sowie 161 unreferenzierte Locale-Keys.
- Eine einmalige Start-Migration entfernt diese verwaisten Keys jetzt auch aus bestehenden `config/config.json`-Dateien — erweitert um die Embed-Anzeige-/Farb-Keys.
- Den Verweis auf das kaputte `npm run create-translation`-Skript entfernt (das Skript existierte nie im Repo).

#### 🔒 Sicherheit
- 10 Abhängigkeits-Schwachstellen behoben (axios, body-parser, follow-redirects, form-data, joi, discord.js/undici, ws) via `npm audit fix` plus einem `overrides`-Pin für `qs`. 0 bekannte Schwachstellen.
- Das `license`-Feld in `package.json` von `ISC` auf das tatsächliche `AGPL-3.0-only` korrigiert.

#### 📚 Dokumentation
- Die README-Hero-Zeile zeigt jetzt den Bot in Aktion (`/search`-Ergebnis + eine "jetzt verfügbar"-Benachrichtigung) statt nur Dashboard-Screenshots.
- Docker-Tags-Tabelle und Sicherheits-Abschnitt referenzieren keine veraltete Versionsnummer mehr.

Alle 360 Tests grün.

---

### 🎨 v2.4.2

#### 🆕 Dashboard-Redesign + Dark/Light-Theme
- **Dark/Light-Umschalter** in der Navbar, pro Browser gemerkt und vor dem
  Paint angewendet (kein Flackern). Dark behält die Retro-Neon/Pixel-Identität;
  Light ist ein neues **Paper-Terminal** (Pergament-BG, dunkle Tinte,
  abgedunkelter Teal-Akzent, Pixel-Fonts bleiben).
- **Toggle-Switches** für Boolean-Einstellungen (Mehrfach-Auswahl-Listen
  bleiben native Checkboxen), **Lade-Spinner** am Speichern-Button und ein
  **Puls** auf verbundenen Service-Status-Punkten.
- **Animations-Layer** (GSAP, lokal gebündelt → offline lauffähig): Login-
  und Dashboard-Entrance, About-Scroll-Reveals und zufällig fallende
  Tetris-Blöcke im Hintergrund. `prefers-reduced-motion` wird respektiert.
- **Count-Up** auf den Statistik-Zahlen.

#### 🐛 Problem-Meldungen (`/report`)
- Neuer Befehl **`/report movie`** / **`/report series`** öffnet ein Seerr-Issue
  (Video / Ton / Untertitel). Serie verlangt Staffel, Folge und Beschreibung;
  beide verlangen eine Beschreibung. Titel-Vorschläge kommen **nur aus deiner
  Jellyfin-Bibliothek** — keine Meldungen auf nicht vorhandene Inhalte.
- Das Issue wird in Seerr dem **echten Melder** zugeordnet (nicht „Admin"), und
  der Melder bekommt eine **Zusammenfassungs-DM** seiner Meldung.
- Die Issue-Kommunikation bleibt **privat**: nur in den **Admin-Channel** (nie
  Library-/Public-Channels), Folgenachrichten (Kommentar / gelöst / wieder
  geöffnet) gehen als **DM an den Melder**.
- Admins können Issues **direkt aus Discord kommentieren und lösen** (Buttons +
  Modal) — ohne Seerr-WebUI.
- An-/Abschaltbar in **Schritt 7 → Verschiedenes** (`SHOW_REPORT_COMMAND`).

#### 🛡️ Admin-Audit-Log
- Neuer **Audit**-Tab im Dashboard-Log-Viewer protokolliert, wer was getan hat:
  Request **Approve/Decline** (Discord-User), **Config-Änderungen** (nur
  geänderte Key-Namen — keine Secret-Werte), **Bot Start/Stop** und
  **Dashboard-Logins** (Erfolg + Fehlversuch mit IP). Begrenzt und persistiert.

#### 🔔 Benachrichtigungen & Betrieb
- **Proaktive Health-Alerts** — optionaler Watchdog postet in einen Admin-Channel,
  wenn **Seerr** oder **Jellyfin** ausfällt oder wiederkommt.
- **Container-Healthcheck** — das Docker-Image bringt jetzt einen eingebauten
  `HEALTHCHECK` auf `/api/health` mit (Portainer / Docker / Uptime Kuma).
- **Alle Command-Antworten sind privat** (ephemeral) — nur für den ausführenden
  Nutzer sichtbar; der überflüssige „Ephemeral Message Mode"-Schalter wurde entfernt.
- **Auto-Approve behält den Melder** — Anfragen werden dem gemappten Seerr-User
  (`x-api-user`) zugeordnet, auch bei Auto-Approve, sodass die „Verfügbar"-DM den
  richtigen erreicht (dieser User braucht dann Auto-Approve-Recht in Seerr).

#### 🔌 Jellyfin-12-Kompatibilität
- Jellyfin 12.0 hat standardmäßig die alten `X-MediaBrowser-Token` /
  `X-Emby-Token`-Auth-Header entfernt, was jeden Jellyfin-Aufruf brach —
  Bibliotheks-Abgleich, Cleanup-Advisor, Tagesempfehlung, Benachrichtigungen
  und die Health-/Status-Anzeigen im Dashboard. Questorr authentifiziert sich
  jetzt überall mit dem Standard-Header `Authorization: MediaBrowser
  Token="..."`, der sowohl mit Jellyfin 12 als auch mit älteren 10.x/11.x-
  Servern funktioniert — keine Konfigurationsänderung nötig.

#### 🩹 Politur
- Mobile/Layout-Fixes im Dashboard über die Setup-Schritte 4/5/7/8
  (überlaufende Zahlenfelder, einklappbares Benachrichtigungs-Panel,
  Button-Reihen, breite Tabellen).
- Auto-Approve-Zuordnung sendet nicht mehr gleichzeitig ein widersprüchliches
  `userId` im Body neben dem `x-api-user`-Header, was Seerr mit „You do not
  have permission to modify the request user" ablehnte.

---

### 🛠️ v2.4.1

#### 🆕 Neu

- **Zentraler Bild-Schalter** — `EMBED_SHOW_IMAGES` aktiviert/deaktiviert Backdrops **und** Poster auf *allen* Discord-Nachrichten auf einen Schlag, plus gehärteter Jellyfin-Backdrop-Fallback, damit Tagesempfehlungen ihr Artwork behalten.
- **Filterbarer, paginierter Log-Viewer** im Dashboard — Filter nach Level, Quelle-Tag und Freitext, mit laufender „Zeige X von Y"-Anzeige und *Mehr laden*-Button statt des alten festen Last-1000-Dumps.
- **Klarerer „Neu in der Mediathek"-Header** für Neu-in-Jellyfin-Benachrichtigungen — pro Bot-Sprache lokalisiert und über `NOTIF_TITLE_JELLYFIN_NEW` überschreibbar.
- **Benachrichtigungen warten** jetzt, bis Poster/Backdrop *und* Beschreibung bereit sind (bis ~30 Min, dann ein Basis-Post), damit neue Titel nicht mehr nackt ankommen.

#### 🐛 Fixes

- **DMs waren komplett kaputt** — Questorr versuchte an den nicht gerenderten Platzhalter `{{requestedBy_settings_discordId}}` zu senden. Wird nun abgewiesen, der `USER_MAPPINGS`-Fallback wurde wiederhergestellt, sodass DMs für Anfrage/Genehmigung/Ablehnung/Verfügbarkeit wieder ankommen.
- **Eigener Benachrichtigungs-Titel** wird jetzt auch in der DM-Author-Zeile angewendet, nicht nur im Channel-Embed.
- **Doppelte Channel-Posts** für Seerr-getrackte Titel beseitigt — der Jellyfin-Poller kündigt nicht mehr doppelt an, was auch der Seerr-Webhook meldet. Extern hinzugefügte Titel (nicht in Seerr) werden weiterhin angekündigt, über eine persistente Metadaten-Warteschlange, die Neustarts übersteht.
- **Channel-Titel werden live aufgelöst** statt beim Start eingefroren — sie folgen jetzt der konfigurierten Bot-Sprache (z.B. deutsch „Verfügbar" statt englisch „Now Available!").

---

### 🎉 Neues in v2.4.0

#### 🆕 Wöchentlicher Library-Digest
Ein optionaler Wochenpost mit allem, was in den letzten 7 Tagen zur Jellyfin-Library hinzugefügt wurde — neue **Filme**, neue **Serien** und **neue Folgen** bestehender Serien (pro Serie aggregiert, z.B. „Breaking Bad — 8 neue Folgen"). Channel, Tag und Uhrzeit sind konfigurierbar; in einer ruhigen Woche wird nichts gepostet. Inklusive **„Test-Digest jetzt senden"**-Button mit Diagnose-Ausgabe (wie viele Items gefunden wurden und warum).

#### 🔔 `/subscribe`
Eine Serie abonnieren und eine DM erhalten, sobald auf Jellyfin eine neue Staffel erscheint. `/subscribe remove` beendet das Abo (mit Autocomplete der eigenen Abos), `/subscribe list` zeigt deine Abos, und `/subscribe weekly` aktiviert eine **personalisierte Wochenempfehlung per DM** basierend auf deinem Sehverlauf. Auch als Button im `/help`-Wizard verfügbar.

#### 🚦 Anfragelimit pro Benutzer
Ein optionales rollierendes 7-Tage-Limit, wie viele Anfragen jeder Benutzer über Questorr stellen kann. Bypass-Rollen und einzelne unbegrenzte Benutzer sind konfigurierbar; `0` deaktiviert es.

#### 🎛️ Dashboard-Verbesserungen
- **Rollen-Filter + Discord-Avatare** für Benutzer-Auswahl (Quota-Unbegrenzt, Benutzer-Zuordnung) — Rolle wählen, um eine lange Liste einzugrenzen
- **Channel-/Benutzer-Dropdowns** statt roher ID-Felder
- UI-**Sprache bleibt jetzt pro Browser erhalten** — kein Zurückspringen auf den Standard beim Neuladen/Login
- **Cache-Busting** für Dashboard-Assets — keine veralteten Auslieferungen mehr, auch hinter einem Reverse Proxy
- **Cron-Zeitänderungen greifen sofort beim Speichern** — kein Bot-Neustart für Digest-/Weekly-/Cleanup-Zeitpläne nötig

### 🎉 Neues in v2.3.0

#### Neue Befehle

**💡 `/recommend <Titel>`**
TMDB-basierte Empfehlungen auf Basis eines Films oder einer Serie. Titel über Autocomplete auswählen, und Questorr liefert bis zu 5 ähnliche Titel mit Poster, Bewertung, Beschreibung und Verfügbarkeitsstatus. Jetzt-Ansehen-Buttons verlinken direkt zu Jellyfin für verfügbare Inhalte.

**🧭 `/discover <Typ> [Genre] [Jahr] [Bewertung]`**
Medien nach Genre, Jahr und Mindestbewertung entdecken. Ergebnisse werden zufällig sortiert, sodass jeder Aufruf andere Titel zeigt. Inklusive Verfügbarkeitsstatus und Jellyfin-Jetzt-Ansehen-Links.

**📦 `/collection <Titel>`**
Alle Filme einer Filmreihe oder Kollektion anzeigen (z.B. „Harry Potter", „Marvel Avengers"). Zeigt jeden Eintrag mit Erscheinungsjahr, Bewertung und Jellyfin-Verfügbarkeit — so lässt sich leicht erkennen, welche Teile einer Reihe fehlen.

**🎭 `/cast <Name>`**
Vollständige Filmografie eines Schauspielers mit Pagination durchsuchen (10 Einträge pro Seite). Jeder Eintrag zeigt den Rollennamen, Jahr, Bewertung und ob der Titel in Jellyfin verfügbar ist. Mit Zurück/Weiter-Buttons durch die gesamte Liste navigieren.

**🔗 `/similar <Titel>`**
Ähnliche Titel basierend auf Genre und Keywords finden — nutzt einen anderen TMDB-Algorithmus als `/recommend` für breitere Entdeckung. Zeigt bis zu 5 Ergebnisse mit Bewertung, Beschreibung und Verfügbarkeitsstatus.

#### Neue Funktionen

**✅ Verfügbarkeitsstatus**
Alle Embed-Listen (`/search`, `/discover`, `/recommend`, `/upcoming`, `/similar`) zeigen jetzt Seerr-Status-Icons neben jedem Titel: ✅ verfügbar, ⏳ angefragt, 📥 teilweise verfügbar. Auf einen Blick sehen, was bereits in der Bibliothek ist.

**🎬 Altersfreigabe**
Such-Embeds zeigen jetzt FSK/MPAA-Altersfreigaben an (z.B. „FSK 12", „PG-13"). Das Land für die Bewertung ist über `CONTENT_RATING_COUNTRY` im Dashboard konfigurierbar.

**📡 Streaming-Anbieter**
Zeigt wo ein Titel aktuell zum Streaming verfügbar ist (Netflix, Disney+, Amazon Prime, etc.) über die TMDB Watch Providers API. Das Anbieterland ist über `PROVIDER_COUNTRY` konfigurierbar.

**▶️ Trailer-Buttons**
YouTube-Trailer-Links werden automatisch als Buttons zu `/search` und `/request` Embeds hinzugefügt, wenn ein Trailer auf TMDB verfügbar ist.

**💚 Health-Check-Leiste**
Das Dashboard zeigt jetzt eine Echtzeit-Statusleiste mit dem Verbindungsstatus von Seerr, Jellyfin und Discord auf einen Blick.

**📊 Statistik-Dashboard**
Befehlsnutzungsstatistiken mit Aufschlüsselung pro Nutzer und Top-Befehlen. Über das Dashboard einsehbar, um zu sehen wie die Community den Bot nutzt.

**🧩 Einbettbares Widget**
Ein HTML-Widget für Homarr, Homepage oder Organizr mit Bot-Status, Uptime, Befehlsstatistiken und Start/Stop-Steuerung. Konfigurierbar über das Dashboard mit optionalem Anonymisierungs-Toggle (`WIDGET_ANONYMIZE_STATS`).

**🌟 Tägliche Empfehlung & Zufallsauswahl**
Zwei geplante Posting-Modi: eine tägliche Empfehlung aus der bestehenden Jellyfin-Bibliothek und eine tägliche Zufallsauswahl von TMDB. Beide posten in einen konfigurierbaren Discord-Kanal in konfigurierbarem Intervall.

**👤 Anfragersteller in Admin-Benachrichtigungen**
`MEDIA_PENDING`-Embeds im Admin-Kanal zeigen jetzt wer das Medium angefragt hat — Benutzername und Avatar werden im Embed-Footer angezeigt.

**⚠️ Warnung bei ungespeicherten Änderungen**
Der Browser warnt jetzt vor dem Verlassen des Dashboards, wenn es ungespeicherte Konfigurationsänderungen gibt.

#### Fehlerbehebungen

- `/recommend` Autocomplete-Parsing behoben — TMDB-404-Fehler durch falschen Offset im `id|mediaType`-Format
- Jetzt-Ansehen-Button erscheint jetzt auch bei teilweise verfügbaren Serien (Seerr-Status 4 zusätzlich zu 5)
- `/cast` mit vollständiger Pagination umgeschrieben (PAGE_SIZE=10) statt nur die ersten 15 Einträge anzuzeigen
- 8 stille `catch(_){}`-Blöcke durch ordentliches `logger.debug`-Error-Logging in allen Bot-Befehlen ersetzt

#### Datenschutz

- `/watchlist` verbirgt jetzt die echten Namen anderer Nutzer — angezeigt als „A User"
- Widget-Statistik-Anonymisierung (`WIDGET_ANONYMIZE_STATS`) ersetzt Benutzernamen durch „User 1", „User 2" etc.
- TMDB aus der System-Statusanzeige entfernt (nicht selbst gehostet, immer erreichbar)

#### Sicherheit

| Fix | Details |
|-----|---------|
| Verzeichnisberechtigungen | Konfigurationsverzeichnisse werden mit `0o755` statt `0o777` erstellt |
| Audit-Logging | Webhook-Secret- und Widget-API-Key-Zugriffs-Endpunkte werden jetzt protokolliert |
| Abhängigkeits-Updates | Alle npm-Abhängigkeiten aktualisiert um CVEs zu beheben (axios, express, undici, jws, etc.) — 0 Schwachstellen |
| JSDoc-Dokumentation | Sicherheitsdokumentation für den User-Mapping-Endpunkt hinzugefügt |

---

[💬 Discord](https://discord.gg/rXANrXJqVf) | [🐛 Report a Bug / Fehler melden](https://github.com/Jellyforge-Dev/Questorr/issues) | [<img src="https://storage.ko-fi.com/cdn/cup-border.png" height="14" alt="Ko-fi"> Ko-fi](https://ko-fi.com/jellyforgedev)

---

## [2.2.0] - 2026-04-07

See [v2.2.0 Release Notes](https://github.com/Jellyforge-Dev/Questorr/releases/tag/v2.2.0)

## [2.1.1] - 2026-04-03

See [v2.1.1 Release Notes](https://github.com/Jellyforge-Dev/Questorr/releases/tag/v2.1.1)
