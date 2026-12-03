import type {SanityClient} from '@sanity/client'
import {validatePreviewUrl} from '@sanity/preview-url-secret'
import {perspectiveCookieName, variantCookieName} from '@sanity/preview-url-secret/constants'
import {cookies, draftMode} from 'next/headers'
import {redirect} from 'next/navigation'

import {partitionedCookieName} from '#live/constants'

import {
  maxProbeAttempts,
  probeSearchParam,
  renderCookieAccessInterstitial,
} from './cookie-access-fallback'

const cleanupSearchParam = 'sanity-preview-cleanup'

function hasDuplicateCookie(cookieHeader: string | null, name: string): boolean {
  if (!cookieHeader) {
    return false
  }
  const prefix = `${name}=`
  let count = 0
  for (const pair of cookieHeader.split(';')) {
    if (pair.trimStart().startsWith(prefix)) {
      count += 1
      if (count > 1) {
        return true
      }
    }
  }
  return false
}

/**
 * @public
 */
export interface DefineEnableDraftModeOptions {
  client: SanityClient
  /**
   * Force secure cookies in development mode.
   * Enable this when using Next.js --experimental-https flag.
   * This option has no effect in production (cookies are always secure).
   * @defaultValue false
   */
  secureDevMode?: boolean
}

/**
 * @public
 */
export interface EnableDraftMode {
  GET: (request: Request) => Promise<Response>
}

/**
 * Sets up an API route for enabling draft mode, can be paired with the `previewUrl.previewMode.enable` in `sanity/presentation`.
 * Can also be used with `sanity-plugin-iframe-pane`.
 *
 * When the preview loads in a cross-site iframe (Presentation Tool), draft-mode
 * cookies are set with the CHIPS `Partitioned` attribute so Safari 18.4+ stores
 * them despite third-party cookie blocking. Top-level / same-site requests keep
 * unpartitioned cookies so `draftMode().disable()` continues to work.
 *
 * Some browsers reject even `Partitioned` cookies in cross-site iframes, for
 * example Firefox with Enhanced Tracking Protection configured to block all
 * third-party cookies ("Cookie has been rejected as third-party"). Because a
 * silent redirect would then land on a preview that can never enter draft
 * mode, cross-site iframe requests are redirected back to this route once with
 * a probe search param to verify the cookies were stored. If they were not,
 * the route responds with an interstitial that requests unpartitioned cookie
 * access through the Storage Access API and retries, or explains how to
 * unblock the preview when the browser refuses. Requests that carry the
 * `Sec-Fetch-Storage-Access: inactive` header are asked to retry with the
 * already-granted permission activated (Storage Access Headers).
 *
 * @see https://github.com/sanity-io/sanity/issues/12806
 * @see https://github.com/sanity-io/next-sanity/issues/3919
 *
 * @example
 * ```ts
 * // src/app/api/draft-mode/enable/route.ts
 *
 * import { defineEnableDraftMode } from "next-sanity/draft-mode";
 * import { client } from "@/sanity/lib/client";
 *
 * export const { GET } = defineEnableDraftMode({
 *   client: client.withConfig({ token: process.env.SANITY_API_READ_TOKEN }),
 * });
 * ```
 *
 * @public
 */
export function defineEnableDraftMode(options: DefineEnableDraftModeOptions): EnableDraftMode {
  const {client} = options
  return {
    GET: async (request: Request) => {
      const {
        isValid,
        redirectTo = '/',
        studioOrigin,
        studioPreviewPerspective,
        studioPreviewVariant,
      } = await validatePreviewUrl(client, request.url)
      if (!isValid) {
        return new Response('Invalid secret', {status: 401})
      }

      const draftModeStore = await draftMode()

      // A valid bypass cookie on the request proves the browser stores and
      // sends the draft-mode cookies in this context.
      const hasBypassCookie = draftModeStore.isEnabled

      const isProduction = process.env.NODE_ENV === 'production'

      // We can't auto-detect HTTPS in dev due to Next.js limitations,
      // so we need an explicit option
      const isSecure = isProduction || (options.secureDevMode ?? false)

      const url = new URL(request.url)
      const probedAttempt = Number.parseInt(url.searchParams.get(probeSearchParam) ?? '', 10)
      const isProbe = Number.isInteger(probedAttempt) && probedAttempt >= 1
      const isCleanupRetry = url.searchParams.has(cleanupSearchParam)

      // `Sec-Fetch-Site` reflects the navigation's initiator, so retries
      // initiated by the interstitial inside the cross-site iframe arrive as
      // `same-origin`. The probe and cleanup params only enter the flow through
      // this route's own cross-site handling, so their presence carries the
      // cross-site signal across those retries.
      const crossSiteIframe =
        isSecure &&
        request.headers.get('sec-fetch-dest') === 'iframe' &&
        (request.headers.get('sec-fetch-site') === 'cross-site' || isProbe || isCleanupRetry)

      // Storage Access Headers: `inactive` means the browser has already
      // granted the `storage-access` permission but did not activate it for
      // this navigation. Once a probe has proven that the partitioned cookies
      // were rejected, ask the browser to retry the request with the
      // permission active so the cookies below are stored in, and read from,
      // the unpartitioned jar. Supporting browsers retry at most once. The
      // first, un-probed attempt is deliberately excluded: CHIPS partitioned
      // cookies are the reliable default for cross-site iframes, and a stale
      // permission grant must not divert cookies into the unpartitioned jar
      // in browsers where the partitioned jar works fine.
      const storageAccess = request.headers.get('sec-fetch-storage-access')
      if (crossSiteIframe && !hasBypassCookie && storageAccess === 'inactive' && isProbe) {
        return new Response(renderCookieAccessInterstitial({attempt: probedAttempt}), {
          status: 401,
          headers: {
            'Activate-Storage-Access': `retry; allowed-origin=${studioOrigin ? `"${studioOrigin}"` : '*'}`,
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'Vary': 'Sec-Fetch-Storage-Access',
          },
        })
      }

      // Duplicate draft-mode cookies mean both the partitioned and unpartitioned
      // jars are being sent (for example a partitioned jar from before 13.5.1
      // alongside a newer unpartitioned jar written by 13.5.1). Next's
      // ResponseCookies map is name-keyed, so a single response cannot both
      // rewrite the partitioned cookies and expire the unpartitioned ones.
      // Because Chrome orders the Cookie header by creation time (preserving it
      // on overwrite) and Next's RequestCookies is last-write-wins, leaving the
      // newer unpartitioned cookies in place would shadow every subsequent write
      // to the partitioned jar (including perspective and variant server
      // actions). Expire the unpartitioned copies on a cleanup hop first and
      // redirect back here so the next hop writes only the partitioned jar.
      const cookieHeader = request.headers.get('cookie')
      const hasConflictingCookies =
        hasDuplicateCookie(cookieHeader, '__prerender_bypass') ||
        hasDuplicateCookie(cookieHeader, perspectiveCookieName) ||
        hasDuplicateCookie(cookieHeader, variantCookieName)
      if (crossSiteIframe && hasConflictingCookies && !isCleanupRetry) {
        const cookieStore = await cookies()
        for (const name of ['__prerender_bypass', perspectiveCookieName, variantCookieName]) {
          cookieStore.delete({
            name,
            httpOnly: true,
            path: '/',
            secure: true,
            sameSite: 'none',
            partitioned: false,
          })
        }
        cookieStore.set({
          name: partitionedCookieName,
          value: '1',
          httpOnly: true,
          path: '/',
          secure: true,
          sameSite: 'none',
          partitioned: true,
        })
        url.searchParams.delete(probeSearchParam)
        url.searchParams.set(cleanupSearchParam, '1')
        return redirect(`${url.pathname}${url.search}`)
      }

      // Let's enable draft mode if it's not already enabled
      if (!draftModeStore.isEnabled) {
        draftModeStore.enable()
      }

      // Override cookie header for draft mode for usage in live-preview
      // https://github.com/vercel/next.js/issues/49927
      const cookieStore = await cookies()

      // Safari blocks unpartitioned third-party cookies. When the enable route is
      // hit from a cross-site iframe (Presentation), opt into CHIPS so the cookies
      // are stored under the studio's partition. Skip partitioning for top-level /
      // same-site requests so draftMode().disable() can still clear them. Skip it
      // as well only when falling back to the unpartitioned jar after a probe
      // proved CHIPS was rejected (or continuing a session already using that jar,
      // where the bypass cookie is present without the partitioned flag): Chrome
      // sends `Sec-Fetch-Storage-Access: active` on every cross-site iframe
      // request whenever third-party cookies are allowed, so checking `active`
      // unconditionally breaks CHIPS and leaves any stale partitioned
      // `__prerender_bypass` cookie in place alongside the new unpartitioned one.
      // Do not also write unpartitioned copies here. Next's ResponseCookies map
      // (and cookies().set) is keyed by name, not partition-key: a second set()
      // last-write-wins and `replace()` rewrites Set-Cookie from that map, so
      // you cannot emit two same-name lines that differ only by Partitioned.
      // Partitioned-last would drop the unpartitioned cookie (Open preview still
      // broken); unpartitioned-last would drop CHIPS and regress Safari.
      // Even a raw dual Set-Cookie would not stay coherent: RequestCookies /
      // parseCookie also last-win on duplicate Cookie names, while
      // perspectiveChangeAction / variantChangeAction only rewrite the jar that
      // matches the partitioned flag. Unupgraded Studios' Open preview must go
      // through `previewMode.enable` instead.
      // https://github.com/sanity-io/sanity/issues/12806
      const useUnpartitionedStorageAccess =
        storageAccess === 'active' &&
        (hasBypassCookie
          ? !cookieStore.has(partitionedCookieName) && !hasConflictingCookies
          : isProbe)
      const partitioned = crossSiteIframe && !useUnpartitionedStorageAccess

      const cookie = cookieStore.get('__prerender_bypass')!
      cookieStore.set({
        name: '__prerender_bypass',
        value: cookie?.value,
        httpOnly: true,
        path: '/',
        secure: isSecure,
        sameSite: isSecure ? 'none' : 'lax',
        partitioned,
      })

      if (studioPreviewPerspective) {
        cookieStore.set({
          name: perspectiveCookieName,
          value: studioPreviewPerspective,
          httpOnly: true,
          path: '/',
          secure: isSecure,
          sameSite: isSecure ? 'none' : 'lax',
          partitioned,
        })
      }

      if (studioPreviewVariant) {
        cookieStore.set({
          name: variantCookieName,
          value: studioPreviewVariant,
          httpOnly: true,
          path: '/',
          secure: isSecure,
          sameSite: isSecure ? 'none' : 'lax',
          partitioned,
        })
      } else {
        // Unlike perspective, the variant is optional on the enable URL. Entering
        // preview without a variant must clear any stale variant cookie from a
        // previous session, passing matching attributes so partitioned cookies
        // are actually removed.
        cookieStore.delete({
          name: variantCookieName,
          httpOnly: true,
          path: '/',
          secure: isSecure,
          sameSite: isSecure ? 'none' : 'lax',
          partitioned,
        })
      }

      // Persist the partitioning decision for later writes (server actions have no
      // Sec-Fetch iframe signal). The flag cookie is itself partitioned, so it is
      // only visible inside the same cross-site iframe context.
      if (partitioned) {
        cookieStore.set({
          name: partitionedCookieName,
          value: '1',
          httpOnly: true,
          path: '/',
          secure: true,
          sameSite: 'none',
          partitioned: true,
        })
      } else if (crossSiteIframe) {
        // Storage access is active, so the cookies above are unpartitioned.
        // Clear a stale flag cookie so server actions stop partitioning writes.
        cookieStore.delete({
          name: partitionedCookieName,
          httpOnly: true,
          path: '/',
          secure: true,
          sameSite: 'none',
          partitioned: true,
        })
      }

      // Browsers with strict tracking protection can reject all of the cookies
      // set above, even with `Partitioned`, and there is no server-side signal
      // for it. Unless this request proves cookies already work, redirect back
      // to this route so the next request reveals whether they stuck. A
      // cookieless probe with storage access active also re-probes: its
      // Set-Cookie above is the first one to target the just-unblocked
      // unpartitioned jar, so it deserves a probe of its own instead of being
      // declared a failure - bounded to avoid redirect loops when even those
      // cookies are rejected.
      if (crossSiteIframe && !hasBypassCookie) {
        const attempt = isProbe ? probedAttempt : 0
        if (attempt === 0 || (storageAccess === 'active' && attempt < maxProbeAttempts)) {
          url.searchParams.set(probeSearchParam, String(attempt + 1))
          redirect(`${url.pathname}${url.search}`)
        }

        // The probe request came back without the cookie: the browser rejected
        // it. Serve the Storage Access API interstitial instead of a preview
        // that can never enter draft mode.
        return new Response(renderCookieAccessInterstitial({attempt}), {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        })
      }

      return redirect(redirectTo)
    },
  }
}
