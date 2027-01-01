# Aster

Fast **NetEase-first** and **Qobuz fallback** audio, download, and synced lyrics extension for **Revera / Orpheon** (`myspoti` API v1).

- **Extension ID:** `com.ullujan.multisource`
- **Version:** `4.3.0` (`versionCode: 40307`)
- **Author:** Ullujan `@1llusionxD`

## Features

- **NetEase primary, Qobuz fallback** (`sourcePriority: "netease,qobuz"`), customizable in settings.
- **Fast, region-safe Qobuz catalog routing:** queries `www.qobuz.com/api.json/0.2` first (`X-App-Id` + `app_id`, ~0.30–0.50 s), preserves unstreamable-region rows strictly as `qbz-mirror` fallback candidates (fixes geo-filtered Indian IPs), validates `tracks.items` / `albums.items` JSON, automatically falls back to `qbz-mirror.fly.dev` when direct catalog returns empty or error JSON, bypasses a failing direct catalog for 60 s, and only miss-caches (for `8 s`) after a confirmed valid `qbz-mirror` search.
- **Strict original-track accuracy before Hi-Res:** rejects wrong-artist covers, tribute/karaoke/stealth-live (`Live at...`) albums, `Re-Mixer` spam, Composer-only credit matches, instrumental/string-quartet/lofi/slowed/sped-up/bass-boosted/8D spam, and unintended re-recordings (e.g., *Taylor's Version* vs original) before ranking Hi-Res tiers.
- **Broad niche & accented-track search:** ES5-safe Latin accent & symbol folding (`Beyoncé`/`Beyonce`, `Röyksopp`/`Royksopp`, `A$AP`, `&`/`and`, `Pt.`/`Part`), preserves internal commas (*Tyler, The Creator*), runs 4-wide parallel Qobuz alternate queries (now on interactive taps too when `www.qobuz.com` is healthy), lowers album-fallback gating, and allows an 8–15 s exact-album tolerance for niche masters.
- **Smart alternate-ISRC Hi-Res master matching:** unlocks genuine 24-bit Hi-Res remasters that carry different ISRCs from 16-bit CD releases (e.g., Chase Atlantic *Consume*, *Swim*, *Into It*) while keeping strict title, artist, album, and duration verification.
- **24-bit Hi-Res lossless first** (`Hi-Res (27)` default), automatically falling back to **16-bit FLAC**, then **320 kbps MP3** if needed.
- **Sub-4.6 s interactive / 6 s ahead budget + 90 s resolved-stream cache:** completes cleanly under Revera's 5 s hook timeout, gives solo Qobuz `/file-url` up to 4.2 s, stops `ahead` prefetches from queue-blocking tapped searches, and caches clean/Hi-Res resolutions for instant duplicate-call and replay starts.
- **Anti-deadlock single-source bypass:** if one source fails to connect (e.g. IPv6-blackholed `music.163.com` on Reliance Jio India), bypasses it briefly for both audio and lyrics *only while the other source is reachable* — never locks out both sources.
- **Parallel search & alternate retries:** searches Qobuz (`limit=25`) and NetEase (`limit=20`) concurrently via `myspoti.http.all`, sends `Range: bytes=0-2047` on Meting probes, retries up to 3 Qobuz Hi-Res alternates in parallel on restrictions (including in Round 3), and retries NetEase lossless alternates before dropping to MP3.
- **Fast, non-blocking lyrics:** NetEase and Qobuz lyrics with a `2.5 s` budget, instant reuse of cached tracks, and skips Qobuz lyrics when `qbz-mirror` is degraded so audio playback is never stalled.

## Files

- `manifest.json` — Orpheon/Revera extension manifest
- `main.js` — strict ES5 extension script
- `aster-logo.png` — extension icon (`256×256` PNG)

## Settings

| Setting | Default | Notes |
|---|---|---|
| Source order | `netease,qobuz` | Primary order and tie-breaker within the same quality tier |
| Prefer 24-bit Hi-Res first | `true` | Picks 24-bit Hi-Res from whichever source has it |
| Use NetEase | `true` | Zero-config NetEase via public Meting instances |
| Use Qobuz | `true` | Zero-config Qobuz via `qbz-mirror`, or direct with your own account token |
| Streaming quality | `Hi-Res (27)` | Per-network (`Hi-Res (27)`, `24-bit (7)`, `CD (6)`, `MP3 (5)`) |
| Download quality | `Hi-Res (27)` | Quality preference for downloads |
| Qobuz account token (optional) | `""` | Direct Qobuz API mode when provided |

## Install & Auto-Updates in Revera / Orpheon

To install and receive future updates directly in the app:

- **Store repository URL (`index.json`):** open **Settings → Extensions → Store**, add this URL, and install/update **Aster**:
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
