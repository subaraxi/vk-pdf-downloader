# Privacy Policy: PDF Downloader for VK Topics

_Last updated: 4 December 2026_

PDF Downloader for VK Topics ("the extension") is a browser extension that finds document
files (PDF, EPUB, DJVU, CBZ, CBR, ZIP, RAR) attached to VK discussion topics and
downloads the ones you choose. This policy explains what data the extension
handles and what it does with it.

## Summary

- The extension **does not collect, sell, share or transmit any personal data** to
  the developer or to any third party.
- There are **no analytics, no tracking, no ads and no remote servers** run by the developer.
- Everything the extension stores stays **on your device**, and you can delete it at
  any time.

## What the extension accesses

| Data | Why | Where it goes |
|---|---|---|
| The address and title of the active tab, **only when it is a vk.com / vk.ru page** | To know which VK topic to scan when you press **Scan this page** | Nowhere. Used in memory only. |
| The content of VK topic pages you ask it to scan (topic title, post text, file attachments) | To list the files attached to the topic and find links to related topics | Stored locally in your browser (`chrome.storage.local`) |
| The files you choose to download | To save them to your computer | Saved to your Downloads folder through the browser's download manager |

When the extension loads a VK page or file, it sends the request **directly from
your browser to VK**, the same way the page would load if you opened it yourself.
Your browser includes your existing VK session cookies, so you see the same
content you are allowed to see. The extension never reads, stores or sends
those cookies, your password or any other login details.

## What the extension stores on your device

- The list of topics you scanned and the files found in them (names, sizes, dates, VK file links)
- Your download history (which files were downloaded or failed) so it can skip duplicates
- Small UI preferences (which folders are expanded, checkbox settings)

This data never leaves your device. It is removed when you:

- press **Clear all data** in the extension's side panel, or
- remove a topic from the list (its data is deleted), or
- uninstall the extension.

Files you downloaded stay on your computer until you delete them yourself.

## Third parties

The extension talks only to VK (`vk.com`, `vk.ru` and VK's file servers) and only
to load pages and files you asked for. If a file has failed and you click a
"mirror" link (for example to Yandex Disk or Google Drive), that site opens in a
normal browser tab and its own privacy policy applies.

## Children

The extension is not directed at children under 13 and collects no data from anyone.

## Limited Use

The use of information received by this extension complies with the
[Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq),
including the Limited Use requirements.

## Changes

If this policy changes, the new version will be published at this same address
with a new "Last updated" date.

## Contact

Questions about this policy: email **redopenguino@gmail.com**, or open an issue at
<https://github.com/subaraxi/vk-pdf-downloader/issues>.

_PDF Downloader for VK Topics is an independent project. It is not affiliated with, endorsed
by or sponsored by VK._
