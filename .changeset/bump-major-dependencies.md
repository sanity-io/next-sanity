---
'next-sanity': minor
---

fix(deps): update `@sanity/client` to v8, `@portabletext/react` to v8 and `groq` to v7

- Node.js 22.21 or later is now required, the minimum version `groq` v7 supports.
- `@sanity/client` `^8.18.0` (was `^7.28.0`). See the [v8 release notes](https://github.com/sanity-io/client/releases/tag/v8.0.0) for removed exports and config options. The peer range still accepts v7. In Node.js code outside the `react-server` condition, such as the Pages Router, the client no longer goes through `globalThis.fetch`, so wrappers installed on the global don't see its requests. Server Components keep using the global `fetch`, and Next.js caching and tags work as before.
- `@portabletext/react` `^8.0.3` (was `^7.0.1`). Lists that start deeper than level 1, or skip levels, now nest as deeply as their `level` says. This changes the rendered HTML for that content, see the [v8 release notes](https://github.com/portabletext/react-portabletext/releases/tag/v8.0.0).
- `groq` `^7.1.0` (was `^6.28.2`).
