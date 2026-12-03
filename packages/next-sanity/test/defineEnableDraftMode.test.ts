import {perspectiveCookieName, variantCookieName} from '@sanity/preview-url-secret/constants'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {partitionedCookieName} from '#live/constants'

const cookieSet = vi.fn()
const cookieHas = vi.fn()
const cookieGet = vi.fn()
const cookieDelete = vi.fn()
const draftModeEnable = vi.fn()
const redirectMock = vi.fn((url: string) => {
  throw new Error(`REDIRECT:${url}`)
})
const validatePreviewUrl = vi.fn()
const refreshMock = vi.fn()

let isDraftMode = false
let perspectiveCookieValue: string | null = null
let variantCookieValue: string | null = null
let hasPartitionedFlag = false
let bypassCookieValue = 'bypass-secret'

vi.mock(import('next/headers'), async (importOriginal) => {
  const originalModule = await importOriginal()
  return {
    ...originalModule,
    cookies: vi.fn(
      async () =>
        // oxlint-disable-next-line no-unsafe-type-assertion
        ({
          has: cookieHas,
          get: cookieGet,
          set: cookieSet,
          delete: cookieDelete,
        }) as unknown as Awaited<ReturnType<(typeof originalModule)['cookies']>>,
    ),
    draftMode: vi.fn(async () => ({
      get isEnabled() {
        return isDraftMode
      },
      enable: draftModeEnable.mockImplementation(() => {
        isDraftMode = true
      }),
      disable: vi.fn(() => {
        isDraftMode = false
      }),
    })),
  }
})

vi.mock(import('next/navigation'), async (importOriginal) => {
  const originalModule = await importOriginal()
  return {
    ...originalModule,
    redirect: redirectMock,
  }
})

vi.mock(import('@sanity/preview-url-secret'), async (importOriginal) => {
  const originalModule = await importOriginal()
  return {
    ...originalModule,
    validatePreviewUrl,
  }
})

vi.mock(import('next/cache'), async (importOriginal) => {
  const originalModule = await importOriginal()
  return {
    ...originalModule,
    refresh: refreshMock,
  }
})

cookieHas.mockImplementation((key: string) => {
  if (key === perspectiveCookieName) {
    return perspectiveCookieValue !== null
  }
  if (key === variantCookieName) {
    return variantCookieValue !== null
  }
  if (key === partitionedCookieName) {
    return hasPartitionedFlag
  }
  return false
})

cookieGet.mockImplementation((key: string) => {
  if (key === '__prerender_bypass') {
    return {value: bypassCookieValue}
  }
  if (key === perspectiveCookieName) {
    return perspectiveCookieValue === null ? undefined : {value: perspectiveCookieValue}
  }
  if (key === variantCookieName) {
    return variantCookieValue === null ? undefined : {value: variantCookieValue}
  }
  if (key === partitionedCookieName) {
    return hasPartitionedFlag ? {value: '1'} : undefined
  }
  return undefined
})

beforeEach(() => {
  isDraftMode = false
  perspectiveCookieValue = null
  variantCookieValue = null
  hasPartitionedFlag = false
  bypassCookieValue = 'bypass-secret'
  cookieSet.mockClear()
  cookieHas.mockClear()
  cookieGet.mockClear()
  cookieDelete.mockClear()
  draftModeEnable.mockClear()
  redirectMock.mockClear()
  validatePreviewUrl.mockReset()
  refreshMock.mockClear()
  validatePreviewUrl.mockResolvedValue({
    isValid: true,
    redirectTo: '/preview',
    studioPreviewPerspective: 'drafts',
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

function createRequest(headers?: Record<string, string>, searchParams?: Record<string, string>) {
  const url = new URL('https://example.com/api/draft-mode/enable?sanity-preview-secret=secret')
  for (const [key, value] of Object.entries(searchParams ?? {})) {
    url.searchParams.set(key, value)
  }
  return new Request(url, {headers})
}

const probeRedirect =
  'REDIRECT:/api/draft-mode/enable?sanity-preview-secret=secret&sanity-preview-probe=1'

describe('defineEnableDraftMode', () => {
  test('sets Partitioned cookies and flag cookie for cross-site iframe in production', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'iframe',
          'sec-fetch-site': 'cross-site',
        }),
      ),
    ).rejects.toThrow(probeRedirect)

    expect(draftModeEnable).toHaveBeenCalledOnce()
    expect(cookieSet).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      value: 'bypass-secret',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(cookieSet).toHaveBeenCalledWith({
      name: perspectiveCookieName,
      value: 'drafts',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(cookieSet).toHaveBeenCalledWith({
      name: partitionedCookieName,
      value: '1',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    const bypassSets = cookieSet.mock.calls.filter((call) => call[0]?.name === '__prerender_bypass')
    const perspectiveSets = cookieSet.mock.calls.filter(
      (call) => call[0]?.name === perspectiveCookieName,
    )
    expect(bypassSets).toHaveLength(1)
    expect(perspectiveSets).toHaveLength(1)
    expect(bypassSets[0]?.[0]?.partitioned).toBe(true)
    expect(perspectiveSets[0]?.[0]?.partitioned).toBe(true)
  })

  test('does not partition cookies for top-level document requests', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'document',
          'sec-fetch-site': 'none',
        }),
      ),
    ).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      value: 'bypass-secret',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieSet).toHaveBeenCalledWith({
      name: perspectiveCookieName,
      value: 'drafts',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(false)
  })

  test('does not partition cookies when Sec-Fetch headers are missing', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(GET(createRequest())).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({
        name: '__prerender_bypass',
        partitioned: false,
      }),
    )
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(false)
  })

  test('uses SameSite=Lax without Partitioned in insecure development', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'iframe',
          'sec-fetch-site': 'cross-site',
        }),
      ),
    ).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      value: 'bypass-secret',
      httpOnly: true,
      path: '/',
      secure: false,
      sameSite: 'lax',
      partitioned: false,
    })
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(false)
  })

  test('secureDevMode enables secure partitioned cookies in development', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
      secureDevMode: true,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'iframe',
          'sec-fetch-site': 'cross-site',
        }),
      ),
    ).rejects.toThrow(probeRedirect)

    expect(cookieSet).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      value: 'bypass-secret',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(cookieSet).toHaveBeenCalledWith({
      name: partitionedCookieName,
      value: '1',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
  })

  test('returns 401 when the preview secret is invalid', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    validatePreviewUrl.mockResolvedValue({isValid: false})
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    const response = await GET(createRequest())
    expect(response.status).toBe(401)
    expect(await response.text()).toBe('Invalid secret')
    expect(cookieSet).not.toHaveBeenCalled()
  })

  test('sets the variant cookie when the studio provides a variant', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    validatePreviewUrl.mockResolvedValue({
      isValid: true,
      redirectTo: '/preview',
      studioPreviewPerspective: 'drafts',
      studioPreviewVariant: 'Ab12cd34',
    })
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'iframe',
          'sec-fetch-site': 'cross-site',
        }),
      ),
    ).rejects.toThrow(probeRedirect)

    expect(cookieSet).toHaveBeenCalledWith({
      name: variantCookieName,
      value: 'Ab12cd34',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(cookieDelete).not.toHaveBeenCalled()
  })

  test('deletes the variant cookie when the studio provides no variant', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    variantCookieValue = 'stale-variant'
    const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
    const {GET} = defineEnableDraftMode({
      // oxlint-disable-next-line no-unsafe-type-assertion
      client: {} as never,
    })

    await expect(
      GET(
        createRequest({
          'sec-fetch-dest': 'iframe',
          'sec-fetch-site': 'cross-site',
        }),
      ),
    ).rejects.toThrow(probeRedirect)

    expect(cookieSet.mock.calls.some((call) => call[0]?.name === variantCookieName)).toBe(false)
    expect(cookieDelete).toHaveBeenCalledWith({
      name: variantCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
  })
})

async function importGET() {
  const {defineEnableDraftMode} = await import('../src/draft-mode/define-enable-draft-mode')
  return defineEnableDraftMode({
    // oxlint-disable-next-line no-unsafe-type-assertion
    client: {} as never,
  }).GET
}

describe('cookie access fallback (Firefox ETP)', () => {
  const iframeHeaders = {
    'sec-fetch-dest': 'iframe',
    'sec-fetch-site': 'cross-site',
  }

  test('skips the probe when the request already carries the bypass cookie', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    const GET = await importGET()

    await expect(GET(createRequest(iframeHeaders))).rejects.toThrow('REDIRECT:/preview')
    expect(draftModeEnable).not.toHaveBeenCalled()
  })

  test('redirects the probe request onwards when the cookie stuck', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    const GET = await importGET()

    await expect(GET(createRequest(iframeHeaders, {'sanity-preview-probe': '1'}))).rejects.toThrow(
      'REDIRECT:/preview',
    )
  })

  test('serves the Storage Access API interstitial when the probe comes back cookieless', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    const response = await GET(createRequest(iframeHeaders, {'sanity-preview-probe': '1'}))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const html = await response.text()
    expect(html).toContain('requestStorageAccess')
    expect(html).toContain('var attempt = 1')
    expect(html).toContain('sanity-preview-probe')
    // The interstitial response retries the Set-Cookie attempt as well
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
  })

  test('stops auto-retrying once the attempt limit is reached', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    const response = await GET(createRequest(iframeHeaders, {'sanity-preview-probe': '2'}))
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('var attempt = 2')
    expect(html).toContain('var maxAutoAttempts = 2')
  })

  test('asks probed requests with an inactive storage-access permission to retry', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    validatePreviewUrl.mockResolvedValue({
      isValid: true,
      redirectTo: '/preview',
      studioOrigin: 'https://my.sanity.studio',
      studioPreviewPerspective: 'drafts',
    })
    const GET = await importGET()

    const response = await GET(
      createRequest(
        {...iframeHeaders, 'sec-fetch-storage-access': 'inactive'},
        {'sanity-preview-probe': '1'},
      ),
    )
    expect(response.status).toBe(401)
    expect(response.headers.get('activate-storage-access')).toBe(
      'retry; allowed-origin="https://my.sanity.studio"',
    )
    expect(response.headers.get('vary')).toBe('Sec-Fetch-Storage-Access')
    // No cookies are set on the retry response
    expect(cookieSet).not.toHaveBeenCalled()
  })

  test('leaves the first attempt to CHIPS even when a storage-access permission exists', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    await expect(
      GET(createRequest({...iframeHeaders, 'sec-fetch-storage-access': 'inactive'})),
    ).rejects.toThrow(probeRedirect)

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
  })

  test('leaves the first attempt to CHIPS even when storage access is active by default', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    await expect(
      GET(createRequest({...iframeHeaders, 'sec-fetch-storage-access': 'active'})),
    ).rejects.toThrow(probeRedirect)

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: perspectiveCookieName, partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: partitionedCookieName, partitioned: true}),
    )
  })

  test('keeps cookies partitioned on the probe when CHIPS succeeded with active storage access', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    hasPartitionedFlag = true
    const GET = await importGET()

    await expect(
      GET(
        createRequest(
          {...iframeHeaders, 'sec-fetch-storage-access': 'active'},
          {'sanity-preview-probe': '1'},
        ),
      ),
    ).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: partitionedCookieName, partitioned: true}),
    )
    expect(cookieDelete.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(
      false,
    )
  })

  test('sets unpartitioned cookies, clears the flag cookie, and re-probes when storage access is active', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    // The active request writes the unpartitioned jar for the first time, so
    // those cookies get a probe hop of their own instead of the interstitial.
    await expect(
      GET(
        createRequest(
          {...iframeHeaders, 'sec-fetch-storage-access': 'active'},
          {'sanity-preview-probe': '1'},
        ),
      ),
    ).rejects.toThrow(
      'REDIRECT:/api/draft-mode/enable?sanity-preview-secret=secret&sanity-preview-probe=2',
    )

    expect(cookieSet).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      value: 'bypass-secret',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(false)
    expect(cookieDelete).toHaveBeenCalledWith({
      name: partitionedCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
  })

  test('keeps cookies unpartitioned once the active storage-access re-probe succeeds', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    hasPartitionedFlag = false
    const GET = await importGET()

    await expect(
      GET(
        createRequest(
          {...iframeHeaders, 'sec-fetch-storage-access': 'active'},
          {'sanity-preview-probe': '2'},
        ),
      ),
    ).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: false}),
    )
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === partitionedCookieName)).toBe(false)
    expect(cookieDelete).toHaveBeenCalledWith({
      name: partitionedCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
  })

  test('expires unpartitioned cookies and redirects for a partitioned rewrite when both jars send a bypass cookie', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    hasPartitionedFlag = false
    const GET = await importGET()

    await expect(
      GET(
        createRequest(
          {
            ...iframeHeaders,
            'sec-fetch-storage-access': 'active',
            'cookie': '__prerender_bypass=stale; __prerender_bypass=bypass-secret',
          },
          {'sanity-preview-probe': '1'},
        ),
      ),
    ).rejects.toThrow(
      'REDIRECT:/api/draft-mode/enable?sanity-preview-secret=secret&sanity-preview-cleanup=1',
    )

    expect(draftModeEnable).not.toHaveBeenCalled()
    expect(cookieDelete).toHaveBeenCalledWith({
      name: '__prerender_bypass',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieDelete).toHaveBeenCalledWith({
      name: perspectiveCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieDelete).toHaveBeenCalledWith({
      name: variantCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(cookieSet).toHaveBeenCalledWith({
      name: partitionedCookieName,
      value: '1',
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(cookieSet.mock.calls.some((call) => call[0]?.name === '__prerender_bypass')).toBe(false)
  })

  test('expires unpartitioned cookies when only perspective or variant cookies are duplicated', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    hasPartitionedFlag = true
    const GET = await importGET()

    await expect(
      GET(
        createRequest({
          ...iframeHeaders,
          'sec-fetch-storage-access': 'active',
          'cookie': `${perspectiveCookieName}=drafts; ${perspectiveCookieName}=published`,
        }),
      ),
    ).rejects.toThrow(
      'REDIRECT:/api/draft-mode/enable?sanity-preview-secret=secret&sanity-preview-cleanup=1',
    )

    expect(cookieDelete).toHaveBeenCalledWith(
      expect.objectContaining({name: perspectiveCookieName, partitioned: false}),
    )
    expect(cookieDelete).toHaveBeenCalledWith(
      expect.objectContaining({name: variantCookieName, partitioned: false}),
    )
  })

  test('rewrites partitioned cookies on the cleanup retry even if the remaining partitioned bypass cookie is stale', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = false
    hasPartitionedFlag = true
    const GET = await importGET()

    await expect(
      GET(
        createRequest(
          {
            'sec-fetch-dest': 'iframe',
            'sec-fetch-site': 'same-origin',
            'sec-fetch-storage-access': 'active',
            'cookie': '__prerender_bypass=stale; sanity-preview-partitioned=1',
          },
          {'sanity-preview-cleanup': '1'},
        ),
      ),
    ).rejects.toThrow(
      'REDIRECT:/api/draft-mode/enable?sanity-preview-secret=secret&sanity-preview-cleanup=1&sanity-preview-probe=1',
    )

    expect(draftModeEnable).toHaveBeenCalledOnce()
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: perspectiveCookieName, partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: partitionedCookieName, partitioned: true}),
    )
  })

  test('does not loop if conflicting cookies are still present on the cleanup retry', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    isDraftMode = true
    hasPartitionedFlag = false
    const GET = await importGET()

    await expect(
      GET(
        createRequest(
          {
            ...iframeHeaders,
            'sec-fetch-storage-access': 'active',
            'cookie': '__prerender_bypass=stale; __prerender_bypass=bypass-secret',
          },
          {'sanity-preview-cleanup': '1'},
        ),
      ),
    ).rejects.toThrow('REDIRECT:/preview')

    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: partitionedCookieName, partitioned: true}),
    )
  })

  test('stops re-probing active requests at the attempt cap', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    const response = await GET(
      createRequest(
        {...iframeHeaders, 'sec-fetch-storage-access': 'active'},
        {'sanity-preview-probe': '3'},
      ),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('var attempt = 3')
  })

  test('treats interstitial retries as the cross-site iframe flow via the probe param', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const GET = await importGET()

    // Retries are navigations initiated by the interstitial document itself,
    // so Sec-Fetch-Site is same-origin even though the iframe is cross-site.
    const response = await GET(
      createRequest(
        {'sec-fetch-dest': 'iframe', 'sec-fetch-site': 'same-origin'},
        {'sanity-preview-probe': '2'},
      ),
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('var attempt = 2')
    // The retry keeps re-attempting the partitioned CHIPS regime
    expect(cookieSet).toHaveBeenCalledWith(
      expect.objectContaining({name: '__prerender_bypass', partitioned: true}),
    )
  })
})

describe('perspectiveChangeAction', () => {
  test('sets Partitioned on the perspective cookie when the flag cookie is present', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    hasPartitionedFlag = true
    const {perspectiveChangeAction} = await import('../src/visual-editing/server-actions')

    await perspectiveChangeAction('published')

    expect(cookieSet).toHaveBeenCalledWith(perspectiveCookieName, 'published', {
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
  })

  test('keeps the perspective cookie unpartitioned when the flag cookie is absent', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    hasPartitionedFlag = false
    const {perspectiveChangeAction} = await import('../src/visual-editing/server-actions')

    await perspectiveChangeAction('published')

    expect(cookieSet).toHaveBeenCalledWith(perspectiveCookieName, 'published', {
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
  })
})

describe('variantChangeAction', () => {
  test('sets Partitioned on the variant cookie when the flag cookie is present', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    hasPartitionedFlag = true
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    await variantChangeAction('Ab12cd34')

    expect(cookieSet).toHaveBeenCalledWith(variantCookieName, 'Ab12cd34', {
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
  })

  test('keeps the variant cookie unpartitioned when the flag cookie is absent', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    hasPartitionedFlag = false
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    await variantChangeAction('Ab12cd34')

    expect(cookieSet).toHaveBeenCalledWith(variantCookieName, 'Ab12cd34', {
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
  })

  test('deletes the variant cookie when the variant is cleared', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    variantCookieValue = 'Ab12cd34'
    hasPartitionedFlag = true
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    await variantChangeAction(undefined)

    expect(cookieSet).not.toHaveBeenCalled()
    expect(cookieDelete).toHaveBeenCalledWith({
      name: variantCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: true,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
  })

  test('is a no-op when the variant is cleared and no cookie exists', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    await variantChangeAction(undefined)

    expect(cookieSet).not.toHaveBeenCalled()
    expect(cookieDelete).not.toHaveBeenCalled()
    expect(refreshMock).not.toHaveBeenCalled()
  })

  test('skips when the variant is unchanged outside production', async () => {
    vi.stubEnv('NODE_ENV', 'development')
    const consoleDebug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    variantCookieValue = 'Ab12cd34'
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    await variantChangeAction('Ab12cd34')

    expect(cookieSet).not.toHaveBeenCalled()
    expect(refreshMock).not.toHaveBeenCalled()
    consoleDebug.mockRestore()
  })

  test('ignores invalid variants', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    variantCookieValue = 'Ab12cd34'
    hasPartitionedFlag = false
    const {variantChangeAction} = await import('../src/visual-editing/server-actions')

    // An invalid variant is sanitized to `undefined`, which clears the stale cookie
    await variantChangeAction('not a valid variant!')

    expect(cookieSet).not.toHaveBeenCalled()
    expect(cookieDelete).toHaveBeenCalledWith({
      name: variantCookieName,
      httpOnly: true,
      path: '/',
      secure: true,
      sameSite: 'none',
      partitioned: false,
    })
    expect(refreshMock).toHaveBeenCalledOnce()
    expect(consoleWarn).toHaveBeenCalled()
    consoleWarn.mockRestore()
  })
})
