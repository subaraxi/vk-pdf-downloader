# VK PDF Downloader (v2.0.0)

Manifest V3 Chrome/Brave extension that crawls VK discussion topics (`board.getTopics` / `board.getComments` via `apiPrefetchCache`), mirrors the topic tree into folders, and downloads PDF/CBZ/CBR/EPUB/DJVU/ZIP/RAR archives.

## Features
- Multi-format support (`pdf`, `cbz`, `cbr`, `epub`, `djvu`, `zip`, `rar`)
- Incremental diff scans (`NEW` badge on newly added files)
- Just-in-Time URL refresh for expired VK links
- Series volume gap detection & cross-topic duplicate radar
- Dead-link mirror harvesting + `Failed downloads.md` report
- Optional `_info.md` topic metadata export & `aria2c` queue export

## Install (Unpacked)
1. Open `brave://extensions` (or `chrome://extensions`).
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this folder.
