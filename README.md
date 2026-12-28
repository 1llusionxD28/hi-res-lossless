# Hi-res Lossless

Fast **NetEase-first** and **Qobuz fallback** audio, download, and synced lyrics extension for **Revera / Orpheon** (`myspoti` API v1).

- **Extension ID:** `com.ullujan.multisource`
- **Version:** `4.3.1` (`versionCode: 40301`)
- **Author:** Ullujan `@1llusionxD`

## Features

- **NetEase primary, Qobuz fallback** (`sourcePriority: "netease,qobuz"`), customizable in settings.
- **Strict original-track accuracy before Hi-Res:** rejects wrong-artist covers, tribute/karaoke/stealth-live (`Live at...`) albums, `Re-Mixer` spam, Composer-only credit matches, instrumental/string-quartet/lofi/slowed/sped-up/bass-boosted/8D spam, and unintended re-recordings (e.g., *Taylor's Version* vs original) before ranking Hi-Res tiers.
- **Broad niche & accented-track search:** ES5-safe Latin accent & symbol folding (`Beyoncé`/`Beyonce`, `Röyksopp`/`Royksopp`, `A$AP`, `&`/`and`, `Pt.`/`Part`), preserves internal commas (*Tyler, The Creator*), runs 4-wide parallel Qobuz alternate queries (including `title + album`, ASCII-folded, clean title, and cold-timeout retry of the primary query), lowers album-fallback gating, and allows an 8–15 s exact-album tolerance for niche masters.
- **Smart alternate-ISRC Hi-Res master matching:** unlocks genuine 24-bit Hi-Res remasters that carry different ISRCs from 16-bit CD releases (e.g., Chase Atlantic *Consume*, *Swim*, *Into It*) while keeping strict title, artist, album, and duration verification.
- **24-bit Hi-Res lossless first** (`Hi-Res (27)` default), automatically falling back to **16-bit FLAC**, then **320 kbps MP3** if needed.
- **Sub-4.6 s interactive budget + 90 s resolved-stream cache:** completes cleanly under Revera's 5 s hook timeout (2.2 s dual Round 2 cap) to prevent "no song found" glitches and `set aside: network` bans; caches clean/Hi-Res resolutions for instant duplicate-call and replay starts.
- **Anti-deadlock single-source bypass:** if one source fails to connect (e.g. IPv6-blackholed `music.163.com` on Reliance Jio India), bypasses it briefly for both audio and lyrics *only while the other source is reachable* — never locks out both sources.
- **Parallel search & alternate retries:** searches Qobuz (`limit=25`) and NetEase (`limit=20`) concurrently via `myspoti.http.all`, sends `Range: bytes=0-2047` on Meting probes, retries up to 3 Qobuz Hi-Res alternates in parallel on restrictions (including in Round 3), and retries NetEase lossless alternates before dropping to MP3.
- **Fast, non-blocking lyrics:** NetEase and Qobuz lyrics with a `3 s` budget and instant reuse of cached tracks.

## Files

- `manifest.json` — Orpheon/Revera extension manifest
- `main.js` — strict ES5 extension script
- `icon.png` — extension icon

## Settings

| Setting | Default | Notes |
|---|---|---|
| Source order | `netease,qobuz` | Primary order and tie-breaker within the same quality tier |
| Prefer 24-bit Hi-Res first | `true` | Picks 24-bit Hi-Res from whichever source has it |
| Use NetEase | `true` | Zero-config NetEase via public Meting instances |
| Use Qobuz | `true` | Zero-config Qobuz via `qbz-api`, or direct with your own account token |
| Streaming quality | `Hi-Res (27)` | Per-network (`Hi-Res (27)`, `24-bit (7)`, `CD (6)`, `MP3 (5)`) |
| Download quality | `Hi-Res (27)` | Quality preference for downloads |
| Qobuz account token (optional) | `""` | Direct Qobuz API mode when provided |

## Install & Auto-Updates in Revera / Orpheon

To install and receive future updates directly in the app:

- **Store repository URL (`index.json`):** open **Settings → Extensions → Store**, add this URL, and install/update **Hi-res Lossless**:
  ```
  https://raw.githubusercontent.com/1llusionxD28/hi-res-lossless/main/index.json
  ```
- **GitHub repository URL:** you can also paste `https://github.com/1llusionxD28/hi-res-lossless` directly in **Settings → Extensions** (tagged with `myspoti-extension`, with `extension.zip` attached to GitHub Releases).

## Packaging

Build a deterministic `extension.zip` (same layout as `myspoti-ext pack`):

```bash
python3 scripts/pack.py extension.zip
```

Pushing a `vX.Y.Z` tag matching `manifest.json`'s `version` automatically builds `extension.zip` and attaches it to a GitHub Release via `.github/workflows/release.yml`.
