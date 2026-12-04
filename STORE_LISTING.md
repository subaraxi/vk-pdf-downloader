# Chrome Web Store submission cheat sheet

Copy and paste these answers into the Developer Dashboard.
Build the upload zip with `./tools/package.sh`. It creates `dist/vk-pdf-downloader-<version>.zip`.

---

## Store listing tab

**Name:** PDF Downloader for VK Topics
> Uses the "<Product> for <Brand>" form, which the store accepts for third-party tools.

**Summary (max 132 chars, already in manifest):**
Find PDF and e-book files in VK discussion topics, pick the ones you want, and download them into tidy folders.

**Category:** Productivity (or Tools)

**Homepage URL:** https://github.com/subaraxi/vk-pdf-downloader

**Support URL:** https://github.com/subaraxi/vk-pdf-downloader/issues

**Language:** English

**Description:**
```
Save the documents shared in VK discussion topics, without clicking through hundreds of posts.

HOW IT WORKS
1. Open a VK discussion topic (vk.com/topic-…).
2. Click the extension icon to open the side panel and press "Scan this page".
3. Tick the files you want and press "Download selected".

Files are saved in your Downloads folder under VK-Downloads/, in sub-folders that match the topics.

FEATURES
• Finds PDF, EPUB, DJVU, CBZ, CBR, ZIP and RAR attachments
• Follows links to related topics (you choose how deep) and mirrors them as folders
• Re-scan later to see only NEW files
• Skips files you already downloaded, including duplicates posted in other topics
• Spots missing volumes in numbered series
• Pause, resume and retry failed downloads; expired links are refreshed automatically
• Export a catalog (CSV) or an aria2c download list
• Works on Windows, macOS, Linux and ChromeOS: folder and file names are made safe for every system

PRIVACY
• No account, no analytics, no tracking, no ads
• Everything stays on your device; "Clear all data" wipes it in one click
• The extension only talks to VK, and only to load the pages and files you ask for

Please download only files you have the right to download.

PDF Downloader for VK Topics is an independent project and is not affiliated with or endorsed by VK.
```

**Graphics you still need to make:**
- Store icon 128×128: use `icons/icon128.png`
- At least 1 screenshot, **1280×800** (or 640×400): side panel open next to a VK topic, with a scanned tree
- Optional small promo tile 440×280: ready in `store-assets/small-promo-440x280.png`
- Screenshots (1280×800 PNG, no alpha): `store-assets/screenshots/screenshot-1.png` … `screenshot-N.png`, upload in that order. Rebuild them from raw captures with `python3 tools/make_screenshots.py --spec store-assets/shots.json` (copy `shots.example.json`; raw captures go in `store-assets/raw/`, which git ignores)

---

## Privacy practices tab

**Single purpose:**
```
Find document files (PDF, e-books, archives) attached to VK discussion topics and download the ones the user selects into organized folders.
```

**Permission justifications:**

| Permission | Justification to paste |
|---|---|
| `sidePanel` | The whole user interface (topic tree, checkboxes, download controls) is shown in the browser side panel. |
| `downloads` | Saves the files the user selects into sub-folders of the Downloads folder, tracks their progress, retries failures, and removes partial files left by failed downloads. |
| `storage` | Keeps the scanned topic tree and download history on the user's device so scans and download queues survive a browser restart. |
| `unlimitedStorage` | A large topic tree with thousands of files can exceed the default local storage quota. All data stays on the device. |
| Host permissions `vk.com`, `vk.ru` (and subdomains) | Needed to load the VK topic pages the user asks to scan, read the address of the active VK tab, and download the attached files from VK's file servers. No other sites are accessed. |

**Remote code:** No, I am not using remote code.

**Data usage**, tick only:
- ☑ **Website content** (reads text and attachments of VK topic pages the user scans)

Leave everything else unticked (personally identifiable info, health, financial, authentication info, personal communications, location, web history, user activity).

Tick all three certifications:
- ☑ I do not sell or transfer user data to third parties, outside of the approved use cases
- ☑ I do not use or transfer user data for purposes unrelated to my item's single purpose
- ☑ I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** https://github.com/subaraxi/vk-pdf-downloader/blob/main/PRIVACY.md
> Make the repository public **before** you press Submit: reviewers open this link, and a private repo shows them a 404.

---

## Account tab

- Verify a **contact email** (required before publishing).
- Pay the one-time developer registration fee, if not done yet.
