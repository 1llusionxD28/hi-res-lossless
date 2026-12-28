# Hi-res Lossless

Fast **NetEase-first** and **Qobuz fallback** audio, download, and synced lyrics extension for **Revera / Orpheon** (`myspoti` API v1).

- **Extension ID:** `com.ullujan.multisource`
- **Version:** `4.2.9` (`versionCode: 40214`)
- **Author:** Ullujan `@1llusionxD`

## Features

- **NetEase primary, Qobuz fallback** (`sourcePriority: "netease,qobuz"`), customizable in settings.
- **24-bit Hi-Res lossless first** (`Hi-Res (27)` default), automatically falling back to **16-bit FLAC**, then **320 kbps MP3** if needed.
- **True Hi-Res candidate ranking:** detects NetEase `hr` / `hires` / `jymaster` / `sky` and 24-bit FLACs stored under `sq` (`br >= 1.25 Mbps`), plus Qobuz `hires_streamable` / `maximum_bit_depth`, even under Android OkHttp UTF-8 decoding.
- **Parallel search & smart resolve:** uses `myspoti.http.all` for concurrent search and stream resolution, skips the lower-tier source when both hosts are healthy and one offers 24-bit, and sends `Range: bytes=0-2047` on Meting probes so redirects never download full FLAC files.
- **Parallel alternate retries:** retries alternate Qobuz Hi-Res releases on `SampleRestrictedByRightHolders` / `FormatRestrictedByFormatAvailability`, and alternate NetEase lossless editions before dropping to MP3.
- **Gentle per-host degradation (no timeout lockouts):** after 2 consecutive timeouts / `5xx` errors, gently caps timeouts (`2.5 s` search / `3.2 s` resolve) and keeps both sources in parallel for 30 s without locking out any host; HTTP `429` cools down only the offending host.
- **Version & duration matching:** strips soundtrack/featured/remaster clutter in queries, penalizes unintended Live/Remix/8-bit/Lofi mismatches, and allows a lower-priority 5–8 s tolerance for exact studio matches.
- **Synced lyrics:** NetEase and Qobuz lyrics with a `6 s` budget.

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
