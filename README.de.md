<div align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="./assets/logo-light.png">
    <img src="./assets/logo-dark.png" alt="Questorr Logo" width="300"/>
  </picture>

  # Questorr

  **Ein selbst gehosteter Discord-Bot, der Jellyfin und Seerr verbindet — mit smarten Benachrichtigungen, automatischem Channel-Routing und einem vollständigen Web-Dashboard.**

  [![Version](https://img.shields.io/badge/version-2.4.6-brightgreen)](https://github.com/Jellyforge-Dev/Questorr/releases)
  [![Docker](https://img.shields.io/badge/Docker-jellyforge%2Fquestorr-blue?logo=docker)](https://hub.docker.com/r/jellyforge/questorr)
  [![License](https://img.shields.io/badge/License-AGPL--3.0-blue)](LICENSE)
  [![Discord](https://img.shields.io/badge/Discord-Beitreten-5865F2?logo=discord&logoColor=white)](https://discord.gg/rXANrXJqVf)

  [🇬🇧 English](README.md) &nbsp;|&nbsp; [🇩🇪 Deutsch](README.de.md) &nbsp;|&nbsp; [🇫🇷 Français](README.fr.md) &nbsp;|&nbsp; [🇪🇸 Español](README.es.md) &nbsp;|&nbsp; [🇧🇷 Português (Brasil)](README.pt_br.md) &nbsp;|&nbsp; [🇸🇪 Svenska](README.sv.md)

  [💬 Discord Community](https://discord.gg/rXANrXJqVf) &nbsp;|&nbsp; [<img src="https://storage.ko-fi.com/cdn/cup-border.png" height="14" alt="Ko-fi"> Kauf mir einen Kaffee](https://ko-fi.com/jellyforgedev) &nbsp;|&nbsp; [🐛 Fehler melden](https://github.com/Jellyforge-Dev/Questorr/issues)

</div>

---

> **📸 Demo-Hinweis:** Alle GIFs in dieser README stammen von einem Testserver ohne echte Nutzerdaten. Die Live-Version kann leicht abweichen und zeigt je nach Konfiguration mehr Inhalte.

<div align="center">
  <img src="docs/GIFs/Request_Process-BotSetup.gif" alt="Suchen, Anfragen, Admin-Genehmigung und Verfügbarkeits-Benachrichtigung in Aktion" width="100%"/>
</div>

---

## ✨ Funktionen

| Funktion | Beschreibung |
|---|---|
| 🔍 `/search` | Filme und Serien suchen, direkt aus dem Embed anfordern |
| 📤 `/request` | Sofortige Medienanfragen mit optionaler Tag-, Server- und Qualitätsauswahl |
| 🔥 `/trending` | Die meistgesehenen Filme und Serien der Woche durchsuchen |
| 🔎 `/status` | Seerr-Anfragestatus eines Titels abfragen — mit Poster, Zusammenfassung, Genre, Laufzeit, Bewertung und Altersfreigabe. Zeigt einen Request-Button wenn noch nicht angefragt |
| 🎲 `/random` | Zufälligen Film oder Serie aus der Jellyfin-Bibliothek anzeigen — mit Poster, Zusammenfassung, Genre, Laufzeit und Bewertung. Nur für den Ausführenden sichtbar |
| 🐛 `/report` | Ein Problem (Video / Ton / Untertitel) zu einem Jellyfin-Titel melden (`/report movie` · `/report series`). Öffnet ein Seerr-Issue; Admins kommentieren & lösen direkt aus Discord, der Melder erhält DMs |
| 💡 `/recommend` | Empfehlungen basierend auf einem Film oder einer Serie via TMDB |
| 🧭 `/discover` | Medien nach Genre, Jahr und Mindestbewertung entdecken |
| 📦 `/collection` | Alle Filme einer Filmreihe/Kollektion mit Verfügbarkeit anzeigen |
| 🎭 `/cast` | Filmografie eines Schauspielers mit Pagination durchsuchen |
| 🔗 `/similar` | Ähnliche Titel basierend auf Genre und Keywords finden |
| 📥 `/queue` | Status **deiner eigenen** Anfragen verfolgen — gruppiert nach Phase (wartet, lädt, verfügbar, abgelehnt, fehlgeschlagen) |
| 🔔 `/subscribe` | Eine Serie abonnieren und eine DM bei neuer Staffel erhalten, plus optionale **personalisierte Wochenempfehlung per DM** |
| ✨ `/foryou` | Personalisierte Empfehlungen basierend auf deinem Jellyfin-Sehverlauf |
| 🔖 `/watchlist` | Aktuelle Medienanfragen aus Seerr ansehen |
| 🕘 `/history` | Kürzlich zu Jellyfin hinzugefügte Filme und Serien ansehen |
| 📅 `/upcoming` | Kommende Filmveröffentlichungen und neue Serien von TMDB durchstöbern |
| ❓ `/help` | Alle Befehle mit Schnellaktions-Buttons anzeigen |
| 🆕 Wöchentlicher Digest | Optionaler Wochenpost mit neuen Filmen, Serien **und Folgen** aus deiner Jellyfin-Library |
| 🚦 Anfragelimit pro Benutzer | Optionales rollierendes 7-Tage-Limit pro Benutzer, mit Bypass-Rollen und unbegrenzten Benutzern |
| 🔔 Smarte Benachrichtigungen | Reichhaltige Discord-Embeds für alle Seerr-Events (ausstehend, genehmigt, verfügbar, abgelehnt, fehlgeschlagen, Probleme) |
| 📺 Channel-Routing | Benachrichtigungen werden automatisch basierend auf dem Radarr/Sonarr Root-Folder in den richtigen Kanal geleitet |
| 🔕 Private Events | Neue Anfragen gehen in den Admin-Kanal und als DM an den Anfrager, abgelehnte nur als DM — nie in einen Bibliotheks-Kanal |
| ✉️ Private Direktnachrichten | Nutzer erhalten eine DM wenn ihr angeforderter Inhalt genehmigt, abgelehnt oder verfügbar wird |
| 🔘 Button-Toggles | Auswählen welche Buttons (In Seerr ansehen, Jetzt ansehen, Letterboxd, IMDb) in Benachrichtigungs-Embeds erscheinen |
| 👤 Nutzerzuordnung | Discord-Accounts mit Seerr-Konten verknüpfen, damit Anfragen dem richtigen Nutzer zugeordnet werden |
| 🔐 Rollenberechtigungen | Steuern wer Bot-Befehle nutzen darf über Discord Rollen Allowlist / Blocklist |
| 🌟 Tagesempfehlung | Täglich einen Vorschlag aus der bestehenden Jellyfin-Bibliothek posten |
| 🎲 Tägliche Zufallsauswahl | Täglich einen zufälligen Vorschlag von TMDB posten |
| 🎨 Benutzerdefinierte Embed-Farben | Farben für Suchergebnis- und Erfolgs-Embeds individuell anpassen |
| ⚙️ Web-Dashboard | Vollständige Konfiguration unter `http://dein-server:8282` — Tetris-Style-Oberfläche |
| 🎨 Dark- / Light-Theme | Retro-dunkel als Standard plus ein Paper-Terminal-Light-Theme; der Umschalter wird pro Browser gemerkt |
| 🛡️ Audit-Log | Dashboard-**Audit**-Tab: wer hat genehmigt/abgelehnt, Config geändert, Bot gestartet/gestoppt oder sich eingeloggt |
| 🚨 Health-Alerts | Optional: postet in einen Admin-Channel, wenn Seerr oder Jellyfin **ausfällt** oder **wiederkommt** |
| ❤️ Container-Healthcheck | Eingebauter Docker-`HEALTHCHECK` auf `/api/health` — Portainer / Docker / Uptime Kuma sehen den Container als healthy |
| 📱 Mobil-freundlich | Responsives Dashboard, funktioniert auf Smartphones und Tablets |
| ✅ Verfügbarkeitsstatus | Alle Embed-Listen zeigen Seerr-Status: ✅ verfügbar, ⏳ angefragt, 📥 teilweise |
| 🎬 Altersfreigabe | FSK/MPAA-Bewertungen in Such-Embeds, konfigurierbar nach Land |
| 📡 Streaming-Anbieter | Zeigt wo ein Titel zum Streaming verfügbar ist (Netflix, Disney+, etc.) |
| ▶️ Trailer-Buttons | YouTube-Trailer-Links in /search und /request Embeds |
| 💚 Health-Check-Leiste | Echtzeit-Servicestatus im Dashboard |
| 📊 Statistik-Dashboard | Befehlsnutzungsstatistiken mit Aufschlüsselung pro Nutzer |
| 🧩 Einbettbares Widget | HTML-Widget für Homarr/Homepage/Organizr mit Bot-Status und Steuerung |
| 🌍 Mehrsprachig | Dashboard und Bot vollständig übersetzt: Englisch, Deutsch, Französisch, Spanisch, brasilianisches Portugiesisch und Schwedisch |

> 📖 **Neu hier?** Die [**vollständige Bedienungs- & Konfigurationsanleitung**](docs/USAGE.de.md)
> erklärt **jeden** Befehl, jedes Feature und jede Einstellung in einfacher Sprache
> — inklusive der Seerr-Webhook-Ampel und der häufigen Docker-URL-Falle.

---

## 📋 Voraussetzungen

- Ein laufender **[Jellyfin](https://jellyfin.org/)**-Server
- Eine laufende **[Seerr](https://github.com/seerr-team/seerr)**-Instanz (verbunden mit [Radarr](https://github.com/Radarr/Radarr)/[Sonarr](https://github.com/Sonarr/Sonarr))
- Ein **Discord**-Konto mit Admin-Zugang zu einem Server
- **Docker** (empfohlen) oder Node.js 20+
- API-Schlüssel: [TMDB](https://www.themoviedb.org/settings/api) (erforderlich) · [OMDb](http://www.omdbapi.com/apikey.aspx) (optional)

---

## 🚀 Schnellstart

### Docker Compose (empfohlen)

**Standard-Setup** — direkter Zugriff über IP und Port:

```yaml
services:
  questorr:
    image: jellyforge/questorr:latest
    container_name: questorr
    restart: unless-stopped
    environment:
      - WEBHOOK_PORT=8282
      - NODE_ENV=production
    ports:
      - "8282:8282"
    volumes:
      - ./questorr-data:/usr/src/app/config
```

Dann `http://deine-server-ip:8282` öffnen und dem Setup-Assistenten folgen.

**Mit einem Reverse Proxy** ([Nginx Proxy Manager](https://github.com/NginxProxyManager/nginx-proxy-manager), [Traefik](https://github.com/traefik/traefik), [Caddy](https://github.com/caddyserver/caddy)) — `ports` entfernen und stattdessen das gemeinsame Netzwerk hinzufügen:

```yaml
services:
  questorr:
    image: jellyforge/questorr:latest
    container_name: questorr
    restart: unless-stopped
    environment:
      - WEBHOOK_PORT=8282
      - NODE_ENV=production
    volumes:
      - ./questorr-data:/usr/src/app/config
    networks:
      - proxy             # Muss mit dem Netzwerknamen des Reverse Proxys übereinstimmen

networks:
  proxy:                  # Muss mit dem Netzwerknamen des Reverse Proxys übereinstimmen
    external: true
```

Reverse-Proxy-Weiterleitungseinstellungen: Schema: `http` · Host / Forward-Hostname: `questorr` · Port: `8282`

### Docker-Tags

| Tag | Beschreibung |
|---|---|
| `latest` | Neueste stabile Version |
| `dev` | Entwicklungs-Build (kann instabil sein) |
| z.B. `2.4.6` | Bestimmte fixierte Version — alle Tags siehe [Releases](https://github.com/Jellyforge-Dev/Questorr/releases) |

### Manuell (Entwicklung)

```bash
git clone https://github.com/Jellyforge-Dev/Questorr.git
cd Questorr
npm install
node app.js
```

---

## ⚙️ Einrichtung

### 1. Discord-Bot erstellen

1. Zum [Discord Developer Portal](https://discord.com/developers/applications) → Neue Anwendung
2. **Bot** → Reset Token für einen Token, dann `Server Members Intent` aktivieren (erforderlich für Nutzerzuordnung)
3. **OAuth2** → **Client ID** kopieren
4. Beides ins Questorr-Dashboard (Schritt 1) eintragen und auf **"Bot zum Server einladen"** klicken — das Dashboard baut den Einladungslink automatisch mit genau den nötigen Berechtigungen (`Nachrichten senden`, `Links einbetten`, `Nachrichten anpinnen`), kein manueller OAuth2-URL-Generator-Schritt mehr nötig

### 2. Über das Web-Dashboard konfigurieren

`http://deine-server-ip:8282` öffnen, ein Konto erstellen und alle Schritte abschließen:

| Schritt | Was zu konfigurieren ist |
|---|---|
| 1. Discord | Bot-Token, Client-ID, Server, Standard-Benachrichtigungskanal |
| 2. Seerr | Seerr-URL, API-Schlüssel, Webhook-URL, Channel-Routing, Root-Folder-Zuordnung |
| 3. Mediendatenbanken | TMDB API-Schlüssel (erforderlich), OMDb API-Schlüssel (optional) |
| 4. Jellyfin | Server-URL, API-Schlüssel, Server-ID, Benachrichtigungskanal |
| 5. Nutzerzuordnung | Discord-Nutzer mit Seerr-Konten verknüpfen |
| 6. Rollenberechtigungen | Allowlist / Blocklist für Bot-Befehle |
| 7. Verschiedenes | Auto-Start, DMs, tägliche Picks, Embed-Farben, `/request`-Optionen, Discord-Befehle, Benachrichtigungs-Buttons |

### 3. Seerr-Webhook konfigurieren

In **Seerr → Einstellungen → Benachrichtigungen → Webhook** folgendes eintragen:

| Feld | Wert |
|---|---|
| Webhook-URL | Die URL aus Questorr unter **Schritt 2 → Seerr Webhook-URL** |
| Autorisierungsüberschrift | Das Secret aus Questorr unter **Schritt 2 → Secret kopieren** einfügen |

> Das Secret wird über den `Authorization`-Header übertragen — es erscheint nie in der URL oder in Server-Logs.

**Empfohlen: alle Benachrichtigungstypen in Seerr aktivieren**, damit Questorr den gesamten Anfrage-Lebenszyklus an Discord weiterleiten kann:

| Seerr-Event | Was Questorr macht |
|---|---|
| Anfrage ausstehend | Postet in den **Admin-Kanal** (mit Genehmigen-/Ablehnen-Buttons) · sendet DM an Anfrager |
| Anfrage genehmigt / automatisch genehmigt | Postet in Standard-Kanal · sendet DM an Anfrager |
| Medium verfügbar | Postet in den passenden Root-Folder-Kanal · sendet DM an Anfrager |
| Anfrage abgelehnt | Sendet DM nur an den Anfrager |
| Download fehlgeschlagen | Postet in Admin-Kanal |
| Problem gemeldet (Issue) | Postet in den **Admin-Kanal** (mit Kommentieren-/Lösen-Buttons) |
| Problem kommentiert / gelöst / wieder geöffnet | Sendet eine **DM an den Melder** (für `/report`-Folgenachrichten) |

> **Damit `/report` funktioniert**, in **Seerr → Einstellungen → Allgemein** die
> Issues aktivieren (*Problem-Meldungen aktivieren*) und oben die **Issue**-
> Webhook-Events anhaken. Da Questorr als der **gemappte Seerr-User** (Schritt 5)
> handelt, braucht dieser User je Aktion die passende Seerr-Berechtigung —
> **Anfragen** zum Requesten, **Auto-Genehmigen** für sofortige Freigabe,
> **Probleme melden** für `/report`.

> ⚠️ **Mache deinen Admin-Kanal privat.** Die Genehmigen-/Ablehnen-Buttons bei
> einer ausstehenden Anfrage haben **keine eigene Berechtigungsprüfung** —
> ein Klick ruft Seerr mit Questorrs eigenem API-Key auf, der berechtigt ist,
> *jede* Anfrage zu genehmigen oder abzulehnen. Wer diesen Kanal sehen kann,
> kann effektiv dieselbe Macht wie dein Seerr-API-Key ausüben. Falls du
> Seerrs Auto-Genehmigung nicht nutzt, beschränke die Discord-Berechtigungen
> des Admin-Kanals so, dass nur vertrauenswürdige Admins/Moderatoren ihn
> sehen können — sonst kann jedes Mitglied, das zufällig Zugriff auf diesen
> Kanal hat, seine eigenen (oder fremde) Anfragen genehmigen.

### 4. Channel-Routing

Unter **Schritt 2 → Root-Folder → Channel-Zuordnung** auf **Root-Folders laden** klicken, dann jedem Radarr/Sonarr Root-Folder einen Discord-Kanal zuweisen. Questorr leitet `MEDIA_AVAILABLE`-Benachrichtigungen automatisch in den richtigen Kanal — z.B. Anime-Anfragen nach `#anime`, Filme nach `#filme`.

### 5. Benachrichtigungs-Buttons

Unter **Schritt 7 → Benachrichtigungs-Buttons** können einzelne Buttons in Discord-Benachrichtigungs-Embeds aktiviert oder deaktiviert werden:

| Button | Beschreibung |
|---|---|
| In Seerr ansehen | Link zur Medienseite in Seerr |
| ▶ Jetzt ansehen! | Direktlink zum Jellyfin-Player (nur für verfügbare Inhalte) |
| Letterboxd | Link zur Letterboxd-Seite (nur Filme) |
| IMDb | Link zur IMDb-Seite |

Mit dem **Buttons testen**-Button kann eine Vorschau-Benachrichtigung an den Admin-Kanal gesendet werden, die die aktuell aktiven Buttons zeigt.

---

## 🌐 Umgebungsvariablen

| Variable | Beschreibung | Standard |
|---|---|---|
| `WEBHOOK_PORT` | Web-Server-Port | `8282` |
| `LOG_LEVEL` | `error` / `warn` / `info` / `verbose` / `debug` | `info` |
| `TRUST_PROXY` | Anzahl der Reverse Proxys vor Questorr. Ohne Reverse Proxy auf `false` setzen | `1` |

Alle anderen Einstellungen werden über das Web-Dashboard verwaltet und in `config/config.json` gespeichert.

---

## 🔒 Sicherheit

Questorr enthält folgende Sicherheitshärtung:

| Funktion | Details |
|---|---|
| Nicht-Root-Container | Prozess läuft als `app`-Nutzer via `entrypoint.sh` + `su-exec` |
| Content Security Policy | Strikte CSP-Header via `helmet` — Inline-Skripte blockiert, `frame-ancestors: none` |
| Authorization-Header | Webhook-Secret wird über den `Authorization`-Header übertragen, nie in der URL |
| Brute-Force-Schutz | Login-Sperren bleiben auch nach Container-Neustarts erhalten (auf Disk geschrieben) |
| Rate-Limiting | API-, Konfigurations- und Webhook-Endpunkte sind rate-limitiert |
| Konfigurierbarer Trust-Proxy | `TRUST_PROXY=false` deaktiviert Proxy-Trust für direkte Deployments |
| Verzeichnisberechtigungen | Konfigurationsverzeichnisse werden mit `0o755` statt `0o777` erstellt |
| Audit-Logging | Zugriffe auf Webhook-Secret und Widget-API-Key werden protokolliert |
| Abhängigkeits-Updates | Sicherheitsmeldungen zu npm-Abhängigkeiten werden geprüft und mit Updates behoben |

---

## 🔮 Roadmap

Genehmigte Feature-Requests werden auf dem öffentlichen Project-Board verfolgt:

➡️ **[Questorr Roadmap →](https://github.com/orgs/Jellyforge-Dev/projects/1)**

Du hast eine Idee? [Stelle einen Feature-Request](https://github.com/Jellyforge-Dev/Questorr/issues/new?template=feature_request.yml) — nach Prüfung und Genehmigung wandert er auf das Board.

---

## 🎬 In Aktion

> GIFs sind von einem Testserver ohne echte Nutzerdaten aufgenommen.

### Den Bot nutzen

<details>
<summary><b>Der komplette Anfrage-Flow — Suchen, Anfragen, Admin-Genehmigung, "jetzt verfügbar"</b></summary>

![Anfrage-Flow](docs/GIFs/Request_Process-BotSetup.gif)

> `/search` findet einen Titel über TMDB; ein Klick auf **Request** schickt
> ihn an Seerr. Ist Seerrs **Auto-Approve Requests** deaktiviert, landet die
> Anfrage im Admin-Channel zum Genehmigen/Ablehnen (siehe Schritt 7 unten)
> — sonst wird sofort angefragt, und Discord postet erneut, sobald es
> verfügbar ist.

</details>

<details>
<summary><b>Der /help-Wizard — Quick-Action-Buttons für jede Funktion</b></summary>

![For You](docs/GIFs/ForYou-BotSetup.gif)

> `/help` öffnet einen Wizard mit Ein-Klick-Buttons für jede Funktion
> unten — kein Auswendiglernen von Befehlen nötig. **For You** baut
> TMDB-Empfehlungen aus deiner echten Jellyfin-Sehhistorie.

</details>

<details>
<summary><b>Zufälliger Film / Zufällige Serie</b></summary>

![Random Movie / Series](docs/GIFs/Random_Movie_Series-BotSetup.gif)

> `/random` wählt einen Titel direkt aus deiner **Jellyfin-Bibliothek**
> (nicht TMDB) — praktisch für "was schaue ich heute Abend" statt zum
> Entdecken neuer, anzufragender Inhalte.

</details>

<details>
<summary><b>Daily Random Pick & Daily Recommendation</b></summary>

![Empfehlungen](docs/GIFs/Miscellaneous_Recommendation-BotSetup.gif)

> Daily Random Pick und Daily Recommendation posten automatisch nach
> einem Zeitplan, den du in Schritt 7 einstellst. Daily Random Pick schlägt
> einen Titel von TMDB vor, Daily Recommendation einen aus deiner
> bestehenden Jellyfin-Bibliothek.

</details>

---

### Dashboard-Einrichtung

<details>
<summary><b>Schritt 1 – Discord-Einstellungen</b></summary>

![Discord-Einrichtung](docs/GIFs/Discord-BotSetup.gif)

> Questorr lädt sein eigenes Logo einmalig als Bot-Avatar hoch: beim ersten Start
> und nach einem neuen Logo-Design (seit v2.4.6). Ein vorheriger Avatar wird im
> Ordner `config` gesichert. Setzt du danach in Discord einen anderen, bleibt er.

</details>

<details>
<summary><b>Schritt 2 – Seerr-Konfiguration</b></summary>

![Seerr-Einrichtung](docs/GIFs/Seerr-BotSetup.gif)

> **Root Folder → Channel Mapping** routet "jetzt verfügbar"-Benachrichtigungen
> danach, in welchem Radarr/Sonarr-Root-Folder ein Download gelandet ist
> (z. B. dein Anime-Root-Folder → `#anime`). Das braucht Seerr im Zusammenspiel
> mit Radarr/Sonarr und ist die *erste* Routing-Stufe, die Questorr probiert —
> siehe Schritt 4 unten, was passiert, wenn das nicht greift (oder gar nicht
> eingerichtet ist).

</details>

<details>
<summary><b>Schritt 3 – Mediendatenbanken (TMDB / OMDb)</b></summary>

![Mediendatenbanken-Einrichtung](docs/GIFs/Media_Databases-BotSetup.gif)

> Einen kostenlosen **TMDB-API-Key** bekommst du unter
> [themoviedb.org/settings/api](https://www.themoviedb.org/settings/api)
> (erforderlich für Suche und Poster), einen optionalen **OMDb-API-Key**
> unter [omdbapi.com/apikey.aspx](https://www.omdbapi.com/apikey.aspx) für
> ausführlichere Bewertungsdaten.

</details>

<details>
<summary><b>Schritt 4 – Jellyfin-Verbindung</b></summary>

![Jellyfin-Einrichtung](docs/GIFs/Jellyfin-BotSetup.gif)

> **Jellyfin Library → Channel Mapping** erfüllt zwei Aufgaben. Erstens ist
> es die *zweite* Routing-Stufe für Seerr-ausgelöste Benachrichtigungen,
> genutzt wenn das Root-Folder-Mapping oben (Schritt 2) nicht greift.
> Zweitens — und unabhängig davon — betreibt es Questorrs eigenen
> Jellyfin-Bibliotheks-Watcher, der neue Inhalte direkt in Jellyfin erkennt
> (egal wie sie dort hingekommen sind) und in den zur Bibliothek passenden
> Kanal postet. **Du kannst nur diesen Schritt konfigurieren und Seerr/
> Radarr/Sonarr komplett auslassen**, wenn du nur willst, dass Discord neue
> Bibliotheksinhalte ankündigt, ganz ohne Anfrage-/Genehmigungs-Workflow.

> ⚠️ **Questorr liest nur aus Jellyfin und startet keine Bibliotheksscans** (seit
> v2.4.6). Neue Dateien muss Jellyfin selbst erfassen: über die
> Echtzeitüberwachung der Bibliotheken, einen geplanten Scan oder eine
> Benachrichtigung durch Sonarr/Radarr (*Settings → Connect*).

</details>

<details>
<summary><b>Schritt 5 – Nutzerzuordnung</b></summary>

![Nutzerzuordnung-Einrichtung](docs/GIFs/User_Mapping-BotSetup.gif)

> Die Zuordnung eines Discord-Nutzers zu seinem Seerr-Account sorgt dafür,
> dass dessen Anfragen in Seerr unter dem echten Namen (statt "Admin")
> erscheinen, treibt die Eigene-Anfragen-Ansicht von `/watchlist
> filter:mine` an und lässt **For You** personalisierte Empfehlungen aus
> der Jellyfin-Sehhistorie dieses Nutzers ziehen.

</details>

<details>
<summary><b>Schritt 6 – Rollenberechtigungen & Anfrage-Kontingent</b></summary>

![Rollenberechtigungen-Einrichtung](docs/GIFs/Role_Permissions-BotSetup.gif)

> Beschränke per Allowlist/Blocklist von Discord-Rollen, wer den Bot
> überhaupt nutzen darf, und begrenze optional, wie viele Anfragen jeder
> Nutzer in einem gleitenden 7-Tage-Fenster stellen darf — praktisch, wenn
> du deinen Server mit vielen Leuten teilst.

</details>

<details>
<summary><b>Schritt 7 – Verschiedenes (Widget, Abos, Daily Pick)</b></summary>

![Verschiedenes-Einrichtung](docs/GIFs/Miscellaneous_Widget-BotSetup.gif)

> ⚠️ **Seerr Auto-Approve Requests** (hier umschaltbar) entscheidet, ob
> eine Anfrage sofort genehmigt wird oder im Admin-Channel landet, den du
> in Schritt 2 zugewiesen hast, damit ein Mensch sie genehmigt/ablehnt.
> Bei deaktivierter Auto-Genehmigung **stelle sicher, dass die
> Discord-Berechtigungen dieses Admin-Channels auf vertrauenswürdige
> Admins/Moderatoren beschränkt sind** — die Genehmigen-/Ablehnen-Buttons
> haben dieselbe Macht wie dein Seerr-API-Key, ohne eigene
> Berechtigungsprüfung.

</details>

---

## 🐳 Aktualisierung

```bash
docker pull jellyforge/questorr:latest
docker compose up -d
```

> **Update von v2.4.5 oder älter?** Questorr startet keine Jellyfin-Bibliotheksscans
> mehr, und der Avatar deines Bots wird einmalig ersetzt. Nutzt du eigene Channels
> für Episoden oder Staffeln, wähle sie in Schritt 4 neu aus und speichere. Details
> stehen im [Changelog](docs/CHANGELOG.md).

---

## 📄 Lizenz

Dieses Projekt ist unter der [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) lizenziert. Du kannst diese Software unter den Bedingungen der AGPL-3.0 frei verwenden, modifizieren und verteilen. Wenn du eine modifizierte Version als Webdienst betreibst, musst du den Quellcode zugänglich machen.

---

<div align="center">

Gepflegt von [Jellyforge-Dev](https://github.com/Jellyforge-Dev) &nbsp;|&nbsp; [💬 Discord](https://discord.gg/rXANrXJqVf) &nbsp;|&nbsp; [<img src="https://storage.ko-fi.com/cdn/cup-border.png" height="14" alt="Ko-fi"> Kauf mir einen Kaffee](https://ko-fi.com/jellyforgedev)

</div>
