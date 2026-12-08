---
'next-sanity': patch
---

fix: keep Presentation draft-mode cookies partitioned when `Sec-Fetch-Storage-Access: active` is sent by default

Chrome sends `Sec-Fetch-Storage-Access: active` on cross-site iframe requests whenever third-party cookies are allowed. `defineEnableDraftMode` previously dropped the `Partitioned` attribute whenever that header was `active`, switching to unpartitioned cookies on the first attempt and leaving any stale partitioned `__prerender_bypass` cookie in place alongside the new unpartitioned one.

`defineEnableDraftMode` now keeps CHIPS `Partitioned` cookies as the default and only switches to the unpartitioned jar after a probe confirms partitioned cookies were rejected (or when continuing a session already using the unpartitioned jar).
