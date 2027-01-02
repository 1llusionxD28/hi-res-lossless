# Aster

Fast **NetEase-first lossless FLAC (`ncm.squid.wtf`)** and **ARCOD 24-bit/192 kHz Hi-Res FLAC** audio, download, and synced lyrics extension for **Revera / Orpheon** (`myspoti` API v1). Qobuz is **temporarily disabled by default** (can be re-enabled anytime in settings).

- **Extension ID:** `com.ullujan.multisource`
- **Version:** `4.3.6` (`versionCode: 40314`)
- **Author:** Ullujan `@1llusionxD`

## Features

- **Highest sample rate wins, NetEase checked first** (`sourcePriority: "netease,arcod,qobuz"`): checks NetEase and ARCOD in parallel and always picks the highest verified sample rate within a quality tier (`192 > 176.4 > 96 > 88.2 > 48 > 44.1 kHz`, then `24-bit > 16-bit`); exact ties go to **NetEase**.
- **Enhanced NetEase Lossless FLAC (`ncm.squid.wtf/api`):** routes search (`/cloudsearch`), streams (`/song/url?br=999000`, ~180 ms lookup), and lyrics (`/lyric`) through `ncm.squid.wtf/api` first for genuine **16-bit & 24-bit FLAC** (even on Reliance Jio India where `music.163.com` is blackholed!), with `https://` CDN upgrade, 2 KB FLAC `STREAMINFO` header check, 24-bit alternate edition retries, `-460`/rate-limit auto-bypass, and `music.163.com` / Meting fallback.
- **Zero-config ARCOD Hi-Res FLAC (`arcod.xyz`):** uses `limit=20` search (matching ARCOD's Zod cap), 4-wide parallel ISRC/niche fallback, up to 3 parallel alternate Hi-Res editions, a `2 KB` FLAC `STREAMINFO` header check, automatic `q=27 → q=6` CD FLAC fallback, and automatic bypass on `429`/`503`/`401`/`403`.
- **Qobuz temporarily disabled by default:** keeps all direct-account (`accountToken` on `www.qobuz.com`) and `qbz-mirror.fly.dev` logic parked behind `qobuzEnabled` (default `false`) so it can be flipped back on anytime.
- **Strict original-track accuracy before Hi-Res:** rejects wrong-artist covers, tribute/karaoke/stealth-live (`Live at...`) albums, `Re-Mixer` spam, Composer-only credit matches, instrumental/string-quartet/lofi/slowed/sped-up/bass-boosted/8D spam, and unintended re-recordings before ranking Hi-Res tiers.
- **Broad niche & accented-track search:** ES5-safe Latin accent & symbol folding, preserves internal commas (*Tyler, The Creator*), and allows album-fallback / exact-album tolerance for niche masters.
- **24-bit Hi-Res lossless first** (`Hi-Res (27)` default), automatically falling back to **16-bit FLAC**, then **320 kbps MP3** if needed.
- **Sub-4.6 s interactive / 6 s ahead budget + 90 s resolved-stream cache:** completes cleanly under Revera's 5 s hook timeout.
- **Anti-deadlock single-source bypass:** if one source fails to connect, bypasses it briefly *only while another source is reachable*.
- **Fast, non-blocking lyrics:** NetEase (`ncm.squid.wtf/api/lyric` → `music.163.com`) and optional Qobuz lyrics with a `2.5 s` budget.

## Files

- `manifest.json` — Orpheon/Revera extension manifest
- `main.js` — strict ES5 extension script
- `aster-logo.png` — extension icon (`256×256` PNG)

## Settings

| Setting | Default | Notes |
|---|---|---|
| Source order | `netease,arcod,qobuz` | Check order and exact tie-breaker (same tier, sample rate, and bit depth) |
| Prefer 24-bit Hi-Res first | `true` | Always picks the highest verified tier and sample rate (up to 192 kHz) across all sources |
| Use NetEase (Lossless FLAC) | `true` | Zero-config NetEase 24-bit/16-bit FLAC via `ncm.squid.wtf/api` + Meting fallback |
| Use ARCOD (Hi-Res FLAC) | `true` | Zero-config 24-bit/192 kHz & 16-bit FLAC via `arcod.xyz` |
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
