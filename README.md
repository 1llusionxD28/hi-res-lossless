# Aster

Fast **ARCOD Hi-Res FLAC** and **NetEase fallback** audio, download, and synced lyrics extension for **Revera / Orpheon** (`myspoti` API v1). Qobuz is **temporarily disabled by default** (can be re-enabled anytime in settings).

- **Extension ID:** `com.ullujan.multisource`
- **Version:** `4.3.0` (`versionCode: 40309`)
- **Author:** Ullujan `@1llusionxD`

## Features

- **ARCOD Hi-Res primary, NetEase fallback** (`sourcePriority: "arcod,netease,qobuz"`), customizable in settings; automatically migrates older saved `"netease,qobuz"` configs.
- **Zero-config ARCOD Hi-Res FLAC (`arcod.xyz`):** uses `limit=20` search (matching ARCOD's Zod cap), 4-wide parallel ISRC/niche fallback, up to 3 parallel alternate Hi-Res editions, a `2 KB` FLAC `STREAMINFO` header check (`Range: bytes=0-2047`) for genuine bit depth/sample rate reporting, automatic `q=27 → q=6` CD FLAC fallback, and automatic bypass on `429`/`503`/`401`/`403`.
- **Qobuz temporarily disabled by default:** keeps all direct-account (`accountToken` on `www.qobuz.com`) and `qbz-mirror.fly.dev` logic parked behind `qobuzEnabled` (default `false`) so it can be flipped back on anytime.
- **Strict original-track accuracy before Hi-Res:** rejects wrong-artist covers, tribute/karaoke/stealth-live (`Live at...`) albums, `Re-Mixer` spam, Composer-only credit matches, instrumental/string-quartet/lofi/slowed/sped-up/bass-boosted/8D spam, and unintended re-recordings (e.g., *Taylor's Version* vs original) before ranking Hi-Res tiers.
- **Broad niche & accented-track search:** ES5-safe Latin accent & symbol folding (`Beyoncé`/`Beyonce`, `Röyksopp`/`Royksopp`, `A$AP`, `&`/`and`, `Pt.`/`Part`), preserves internal commas (*Tyler, The Creator*), and allows album-fallback / exact-album tolerance for niche masters.
- **Smart alternate-ISRC Hi-Res master matching:** unlocks genuine 24-bit Hi-Res remasters that carry different ISRCs from 16-bit CD releases (e.g., Chase Atlantic *Consume*, *Swim*, *Into It*) while keeping strict title, artist, album, and duration verification.
- **24-bit Hi-Res lossless first** (`Hi-Res (27)` default), automatically falling back to **16-bit FLAC**, then **320 kbps MP3** if needed.
- **Sub-4.6 s interactive / 6 s ahead budget + 90 s resolved-stream cache:** completes cleanly under Revera's 5 s hook timeout and caches clean/Hi-Res resolutions for instant duplicate-call and replay starts.
- **Anti-deadlock single-source bypass:** if one source fails to connect, bypasses it briefly *only while another source is reachable*.
- **Fast, non-blocking lyrics:** NetEase (and optional Qobuz) lyrics with a `2.5 s` budget and instant reuse of cached tracks.

## Files

- `manifest.json` — Orpheon/Revera extension manifest
- `main.js` — strict ES5 extension script
- `aster-logo.png` — extension icon (`256×256` PNG)

## Settings

| Setting | Default | Notes |
|---|---|---|
| Source order | `arcod,netease,qobuz` | Primary order and tie-breaker within the same quality tier |
| Prefer 24-bit Hi-Res first | `true` | Picks 24-bit Hi-Res from whichever source has it |
| Use ARCOD (Hi-Res FLAC) | `true` | Zero-config 24-bit/192 kHz & 16-bit FLAC via `arcod.xyz` |
| Use NetEase | `true` | Zero-config NetEase fallback & synced lyrics via public Meting instances |
| Use Qobuz (temporarily disabled) | `false` | Parked by default; re-enable anytime with your own token or when `qbz-mirror` recovers |
| Streaming quality | `Hi-Res (27)` | Per-network (`Hi-Res (27)`, `24-bit (7)`, `CD (6)`, `MP3 (5)`) |
| Download quality | `Hi-Res (27)` | Quality preference for downloads |
| Qobuz account token (optional) | `""` | Direct Qobuz API mode when `Use Qobuz` is enabled |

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
