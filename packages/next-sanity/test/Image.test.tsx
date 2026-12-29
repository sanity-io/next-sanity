/**
 * Comprehensive coverage of how `next-sanity/image` drives `next/image`.
 *
 * `<Image>` is a thin wrapper: it resolves the display dimensions (from props,
 * URL params or the intrinsic dimensions Sanity encodes into asset filenames),
 * encodes them as `w`/`h` params on the Sanity CDN URL, then delegates
 * rendering to `next/image` with `imageLoader` as the `loader`. That means the
 * rendered `<img>` markup is produced by `next/image` itself, so these tests
 * pin down the full contract:
 * which of the many `next/image` options work through the wrapper, what URLs
 * the loader generates for each `srcset` candidate, and which dev-mode
 * validations still fire.
 *
 * The scenarios mirror the areas covered by the `next/image` test suites in
 * the vercel/next.js repo (test/unit/next-image-new.test.ts and
 * test/integration/image-component/*) and its image-component demo app.
 */
import type {StegaBranded} from '@sanity/client/stega'
import {createImageUrlBuilder, type CropMode, type FitMode} from '@sanity/image-url'
import {vercelStegaCombine} from '@vercel/stega'
import {
  Image,
  imageLoader,
  isImageWithAsset,
  type ImageProps,
  type ImageSource,
  type InferImageValue,
  type InferStrictImageValue,
  type SanityImageLike,
} from 'next-sanity/image'
import NextImage, {getImageProps, type ImageProps as NextImageProps} from 'next/image'
import type {ComponentProps} from 'react'
import {afterEach, describe, expect, expectTypeOf, test, vi} from 'vitest'

import {dataset, projectId} from './helpers'
import {
  parseSrcSet,
  parseStyle,
  renderImage,
  renderImageError,
  sanityImageUrl,
  searchParamsOf,
} from './helpers.image'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/**
 * The `next/image` defaults from `imageConfigDefault`, which apply when no
 * `next.config.ts` image options are set:
 * - `deviceSizes`: [640, 750, 828, 1080, 1200, 1920, 2048, 3840]
 * - `imageSizes`: [32, 48, 64, 96, 128, 256, 384]
 * - `qualities`: [75]
 */
const deviceSizes = [640, 750, 828, 1080, 1200, 1920, 2048, 3840]
const allSizes = [32, 48, 64, 96, 128, 256, 384, ...deviceSizes]

describe('basic rendering', () => {
  test('renders a plain <img> element with next/image defaults', async () => {
    const src = sanityImageUrl('basic-2000x1000.jpg')
    const {img, links} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(img).toEqual({
      'alt': '',
      // Images are lazy-loaded unless `loading`, `priority` or `preload` says otherwise
      'loading': 'lazy',
      'width': '800',
      'height': '400',
      'decoding': 'async',
      'data-nimg': '1',
      // Hides the alt text while the image loads
      'style': 'color:transparent',
      // No `sizes` prop means a x-descriptor srcset: the nearest configured
      // sizes that cover 1x and 2x pixel densities for an 800px wide image
      'srcset': `${src}?h=414&w=828&auto=format&fit=min 1x, ${src}?h=960&w=1920&auto=format&fit=min 2x`,
      // The `src` attribute is the largest candidate, used by browsers without srcset support
      'src': `${src}?h=960&w=1920&auto=format&fit=min`,
    })
    expect(links).toEqual([])
  })

  test('renders the alt text', async () => {
    const {img} = await renderImage(
      <Image src={sanityImageUrl('alt-100x100.png')} width={50} height={50} alt="A description" />,
    )

    expect(img.alt).toBe('A description')
  })

  test('passes arbitrary <img> attributes through next/image', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('passthrough-100x100.png')}
        width={50}
        height={50}
        alt=""
        id="hero"
        title="Hello"
        className="rounded"
        data-testid="sanity-image"
        crossOrigin="anonymous"
        referrerPolicy="no-referrer"
        draggable={false}
      />,
    )

    expect(img.id).toBe('hero')
    expect(img.title).toBe('Hello')
    expect(img.class).toBe('rounded')
    expect(img['data-testid']).toBe('sanity-image')
    expect(img.crossorigin).toBe('anonymous')
    expect(img.referrerpolicy).toBe('no-referrer')
    expect(img.draggable).toBe('false')
  })

  test('merges a custom style with the next/image style', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('styled-100x100.png')}
        width={50}
        height={50}
        alt=""
        style={{borderRadius: '50%', objectFit: 'cover'}}
      />,
    )

    expect(parseStyle(img.style)).toEqual({
      'color': 'transparent',
      'border-radius': '50%',
      'object-fit': 'cover',
    })
  })

  test('accepts width and height as strings', async () => {
    const src = sanityImageUrl('stringly-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} width="800" height="400" alt="" />)

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
    expect(searchParamsOf(img.src)).toEqual({
      h: '960',
      w: '1920',
      auto: 'format',
      fit: 'min',
    })
  })

  test('renders no warnings for a correctly configured image', async () => {
    const warn = vi.spyOn(console, 'warn')
    await renderImage(
      <Image
        src={sanityImageUrl('warning-free-2000x1000.jpg')}
        width={800}
        height={400}
        quality={75}
        alt="All good"
      />,
    )

    expect(warn).not.toHaveBeenCalled()
  })
})

describe('src URL construction', () => {
  test('encodes the width and height props as w/h params so every srcset candidate keeps the aspect ratio', async () => {
    const src = sanityImageUrl('aspect-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} width={800} height={200} alt="" />)

    // 800x200 is a 4:1 aspect ratio: each candidate scales h to w / 4
    expect(parseSrcSet(img.srcset)).toEqual([
      expect.objectContaining({
        descriptor: '1x',
        params: expect.objectContaining({w: '828', h: '207'}),
      }),
      expect.objectContaining({
        descriptor: '2x',
        params: expect.objectContaining({w: '1920', h: '480'}),
      }),
    ])
  })

  test('preserves crop and hotspot params produced by @sanity/image-url', async () => {
    // urlFor(image).width(800).height(400).url() with a hotspot/crop encodes
    // `rect`, `fp-x` and `fp-y` into the URL
    const src = sanityImageUrl('hotspot-2000x1000.jpg', '?rect=40,20,1000,500&fp-x=0.75&fp-y=0.25')
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params).toMatchObject({
        // Note: appending w/h params re-serializes the query string, so the
        // commas in `rect` become percent-encoded (the CDN decodes them back)
        'rect': '40,20,1000,500',
        'fp-x': '0.75',
        'fp-y': '0.25',
      })
    }
    expect(img.src).toContain('rect=40%2C20%2C1000%2C500')
  })

  test('width and height props override w/h params already present on the src URL', async () => {
    const src = sanityImageUrl('override-2000x1000.jpg', '?w=500&h=250')
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(searchParamsOf(img.src)).toEqual({
      w: '1920',
      h: '960',
      auto: 'format',
      fit: 'min',
    })
  })

  test('keeps other params from the src URL in every candidate', async () => {
    const src = sanityImageUrl('params-2000x1000.jpg', '?blur=50&sat=-100')
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params).toMatchObject({blur: '50', sat: '-100'})
    }
  })

  test('respects a fit param already present on the src URL', async () => {
    const src = sanityImageUrl('fitted-2000x1000.jpg', '?fit=crop')
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.fit).toBe('crop')
    }
  })

  test('strips stega-encoded metadata from the src', async () => {
    // Content Source Maps embed invisible characters into strings. The
    // default stega filter skips URLs (which is why `skip: false` is forced
    // here), but custom `stega.filter` setups can encode them, which would
    // corrupt the CDN request
    const src = sanityImageUrl('stega-2000x1000.jpg')
    const encoded = vercelStegaCombine(src, {origin: 'sanity.io', href: '/studio'}, false)
    expect(encoded).not.toBe(src)

    const {img} = await renderImage(<Image src={encoded} width={800} height={400} alt="" />)

    expect(img.src).toBe(`${src}?h=960&w=1920&auto=format&fit=min`)
  })

  test('passes data: URLs through untouched, rendered unoptimized by next/image', async () => {
    const src = 'data:image/png;base64,SGVsbG8='
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(img.src).toBe(src)
    expect(img.srcset).toBeUndefined()
    // data: URLs also disable lazy loading
    expect(img.loading).toBeUndefined()
  })

  test('passes blob: URLs through untouched, rendered unoptimized by next/image', async () => {
    const src = 'blob:https://example.com/9115d58c-bcda-ff47-86e5-083e9a2bcdbf'
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(img.src).toBe(src)
    expect(img.srcset).toBeUndefined()
  })

  test('throws a TypeError for a relative src, unlike next/image which supports them', async () => {
    const error = await renderImageError(
      <Image src="/images/local.jpg" width={800} height={400} alt="" />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      message: 'The `src` prop must be a valid URL to an image on the Sanity Image CDN.',
      cause: expect.any(TypeError),
    })
  })

  test('throws a TypeError when a custom loader is passed', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('loader-2000x1000.jpg')}
        width={800}
        height={400}
        alt=""
        // @ts-expect-error -- the loader prop is intentionally not supported
        loader={imageLoader}
      />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      message:
        'The `loader` prop is not supported on `Image` components. Use `next/image` directly to use a custom loader.',
    })
  })

  test('accepts non-Sanity URLs without validation (the CDN params just have no effect elsewhere)', async () => {
    const {img} = await renderImage(
      <Image src="https://example.com/image.jpg" width={800} height={400} alt="" />,
    )

    expect(img.src).toBe('https://example.com/image.jpg?h=960&w=1920&auto=format&fit=min')
  })
})

describe('srcset and sizes', () => {
  test('no sizes prop: 1x/2x candidates snap to the next configured size', async () => {
    const src = sanityImageUrl('densities-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} width={640} height={320} alt="" />)

    // 640 is a configured size; 2x (1280) snaps up to 1920
    expect(
      parseSrcSet(img.srcset).map(({descriptor, params}) => `${params.w} ${descriptor}`),
    ).toEqual(['640 1x', '1920 2x'])
    // No sizes attribute is rendered for x-descriptor srcsets
    expect(img.sizes).toBeUndefined()
  })

  test('widths at the top of the configured range collapse into a single candidate', async () => {
    const src = sanityImageUrl('huge-8000x4000.jpg')
    const {img} = await renderImage(<Image src={src} width={3840} height={1920} alt="" />)

    expect(
      parseSrcSet(img.srcset).map(({descriptor, params}) => `${params.w} ${descriptor}`),
    ).toEqual(['3840 1x'])
  })

  test('sizes="100vw": every deviceSize becomes a w-descriptor candidate', async () => {
    const src = sanityImageUrl('fullwidth-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} sizes="100vw" alt="" />,
    )

    expect(img.sizes).toBe('100vw')
    expect(parseSrcSet(img.srcset).map(({descriptor}) => descriptor)).toEqual(
      deviceSizes.map((w) => `${w}w`),
    )
    // Every candidate keeps the 2:1 aspect ratio from the width/height props
    expect(parseSrcSet(img.srcset).map(({params}) => `${params.w}x${params.h}`)).toEqual(
      deviceSizes.map((w) => `${w}x${w / 2}`),
    )
  })

  test('sizes with vw units: candidates below the smallest viewport fraction are dropped', async () => {
    const src = sanityImageUrl('responsive-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} sizes="(max-width: 768px) 100vw, 50vw" alt="" />,
    )

    // Smallest fraction is 50vw: candidates start at 50% of the smallest
    // deviceSize (640 * 0.5 = 320), so 384 is the first configured size
    expect(parseSrcSet(img.srcset).map(({params}) => Number(params.w))).toEqual(
      allSizes.filter((size) => size >= 320),
    )
  })

  test('sizes without vw units: all configured sizes become candidates', async () => {
    const src = sanityImageUrl('fixed-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} sizes="800px" alt="" />,
    )

    expect(img.sizes).toBe('800px')
    expect(parseSrcSet(img.srcset).map(({params}) => Number(params.w))).toEqual(allSizes)
  })

  test('the src attribute always matches the largest srcset candidate', async () => {
    const src = sanityImageUrl('largest-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} sizes="100vw" alt="" />,
    )

    const candidates = parseSrcSet(img.srcset)
    expect(img.src).toBe(candidates.at(-1)?.url)
  })
})

const assetRef = (name: string, dims = '2000x1000') => `image-${name}-${dims}-jpg`

describe('sanity image objects', () => {
  const projectProps = {projectId, dataset}

  test('builds the URL from an asset reference and infers the intrinsic dimensions', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('plainref'), _type: 'reference'}}}
        {...projectProps}
        alt=""
      />,
    )

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
    expect(img.src).toBe(
      `https://cdn.sanity.io/images/${projectId}/${dataset}/plainref-2000x1000.jpg?w=3840&h=1920&auto=format&fit=min`,
    )
  })

  test('accepts the null members sanity typegen generates', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('nullish'), _type: 'reference'}, crop: null, hotspot: null}}
        {...projectProps}
        width={800}
        alt=""
      />,
    )

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
  })

  test('fills omitted crop insets with zero', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('partialcrop', '2000x3000')},
          crop: {left: 0.1},
        }}
        {...projectProps}
        width={800}
        height={400}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).rect).toBe('200,1050,1800,900')
  })

  test('applies the Studio crop as a rect param and adjusts the intrinsic dimensions', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('cropped', '2000x3000')},
          crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
        }}
        {...projectProps}
        alt=""
      />,
    )

    // The crop insets 10% on every side of the 2000x3000 original
    expect(img.width).toBe('1600')
    expect(img.height).toBe('2400')
    expect(searchParamsOf(img.src).rect).toBe('200,300,1600,2400')
  })

  test('positions the crop around the hotspot when the requested aspect ratio differs', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('hotspotted', '2000x3000')},
          crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
          hotspot: {x: 0.75, y: 0.25, width: 0.2, height: 0.2},
        }}
        {...projectProps}
        width={800}
        height={400}
        alt=""
      />,
    )

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
    // The 2:1 region is pulled towards the hotspot (y=0.25) instead of the
    // center of the cropped region
    expect(searchParamsOf(img.src).rect).toBe('200,350,1600,800')
    // Every srcset candidate keeps the same crop region while scaling w/h
    expect(
      parseSrcSet(img.srcset).map(
        ({descriptor, params}) => `${params.rect} ${params.w}x${params.h} ${descriptor}`,
      ),
    ).toEqual(['200,350,1600,800 828x414 1x', '200,350,1600,800 1920x960 2x'])
  })

  test('defaults the hotspot size when the query only selects x and y', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('pointspot')}, hotspot: {x: 0.75, y: 0.25}}}
        {...projectProps}
        width={500}
        height={500}
        alt=""
      />,
    )

    // `@sanity/image-url` fills in the missing width/height. The crop is
    // positioned on the hotspot center, so `{x, y}` matches a hotspot of any
    // size at that point, and the rect is never `NaN`.
    expect(img.src).not.toContain('NaN')
    expect(searchParamsOf(img.src).rect).toBe('1000,0,1000,1000')
  })

  test('positions the crop on x when the hotspot projection omits y', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('xspot')}, hotspot: {x: 0.1}}}
        {...projectProps}
        width={500}
        height={500}
        alt=""
      />,
    )

    // x=0.1 pulls the square to the left edge. Omitting the hotspot would
    // center it at rect=500,0,1000,1000.
    expect(img.src).not.toContain('NaN')
    expect(searchParamsOf(img.src).rect).toBe('0,0,1000,1000')
  })

  test('centers the crop when no hotspot is set', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('centered')}}}
        {...projectProps}
        width={500}
        height={500}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).rect).toBe('500,0,1000,1000')
  })

  test('reads the project details from a dereferenced asset URL', async () => {
    const {img} = await renderImage(
      <Image src={{asset: {url: sanityImageUrl('deref-2000x1000.jpg')}}} alt="" />,
    )

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
    expect(img.src).toBe(
      `https://cdn.sanity.io/images/${projectId}/${dataset}/deref-2000x1000.jpg?w=3840&h=1920&auto=format&fit=min`,
    )
  })

  test('preserves custom CDN domains from dereferenced asset URLs', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {
            url: `https://cdn.example.com/images/${projectId}/${dataset}/custom-2000x1000.jpg`,
          },
        }}
        width={800}
        alt=""
      />,
    )

    expect(img.src).toMatch(/^https:\/\/cdn\.example\.com\//)
  })

  test('preserves custom CDN domains when matching projectId and dataset props are bound', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {
            url: `https://cdn.example.com/images/${projectId}/${dataset}/custombound-2000x1000.jpg`,
          },
        }}
        {...projectProps}
        width={800}
        alt=""
      />,
    )

    expect(img.src).toMatch(
      new RegExp(`^https://cdn\\.example\\.com/images/${projectId}/${dataset}/custombound-`),
    )
  })

  test('explicit projectId and dataset props win over the asset URL', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {url: sanityImageUrl('elsewhere-2000x1000.jpg')}}}
        projectId="otherproject"
        dataset="blog"
        width={800}
        alt=""
      />,
    )

    expect(img.src).toMatch(/^https:\/\/cdn\.sanity\.io\/images\/otherproject\/blog\//)
  })

  test('throws when the project details cannot be resolved', async () => {
    const error = await renderImageError(
      <Image src={{asset: {_ref: assetRef('detailless')}}} alt="" />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      message: expect.stringContaining(
        'Unable to resolve the Sanity project id and dataset for the image',
      ),
    })
  })

  test('throws when the asset has no _ref, _id or url', async () => {
    const error = await renderImageError(<Image src={{asset: {}}} {...projectProps} alt="" />)

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      message: expect.stringContaining(
        'The `src` object must include an `asset` with a `_ref`, `_id`, or `url`.',
      ),
    })
  })

  test('throws the same error when asset is null', async () => {
    const error = await renderImageError(
      <Image src={{asset: null, crop: null, hotspot: null}} {...projectProps} alt="" />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({
      message: expect.stringContaining(
        'The `src` object must include an `asset` with a `_ref`, `_id`, or `url`.',
      ),
    })
  })

  test('ignores a document _id and builds from the asset reference', async () => {
    const {img} = await renderImage(
      <Image
        src={{_id: 'drafts.not-an-image-asset', asset: {_ref: assetRef('docid')}}}
        {...projectProps}
        width={800}
        alt=""
      />,
    )

    expect(img.src).toContain('/docid-2000x1000.jpg')
  })

  test('accepts an asset reference and an asset document', async () => {
    const assetUrl = `https://cdn.example.com/images/${projectId}/${dataset}/assetdoc-2000x1000.jpg`
    const {img: fromRef} = await renderImage(
      <Image src={{_ref: assetRef('refdoc')}} {...projectProps} width={800} alt="" />,
    )
    const {img: fromAsset} = await renderImage(
      <Image src={{_id: assetRef('assetdoc'), url: assetUrl}} width={800} alt="" />,
    )

    expect(fromRef.src).toContain('/refdoc-2000x1000.jpg')
    expect(fromAsset.src).toMatch(
      new RegExp(`^https://cdn\\.example\\.com/images/${projectId}/${dataset}/assetdoc-`),
    )
  })

  test('isImageWithAsset rejects images that have no asset yet', () => {
    expect(isImageWithAsset({asset: {_ref: assetRef('guard')}, alt: 'Cover'})).toBe(true)
    expect(isImageWithAsset({asset: null, alt: 'Cover'})).toBe(false)
    expect(isImageWithAsset(null)).toBe(false)
  })

  test('accepts a bare asset id string', async () => {
    const {img} = await renderImage(
      <Image src={assetRef('bareid')} {...projectProps} width={800} alt="" />,
    )

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
    expect(img.src).toBe(
      `https://cdn.sanity.io/images/${projectId}/${dataset}/bareid-2000x1000.jpg?w=1920&h=960&auto=format&fit=min`,
    )
  })

  test('strips stega-encoded metadata from asset references', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: vercelStegaCombine(assetRef('stegaref'), {origin: 'sanity.io'}, false)},
        }}
        {...projectProps}
        width={800}
        alt=""
      />,
    )

    expect(img.src).toBe(
      `https://cdn.sanity.io/images/${projectId}/${dataset}/stegaref-2000x1000.jpg?w=1920&h=960&auto=format&fit=min`,
    )
  })

  test('fill skips dimension resolution but keeps the crop', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('fillcrop', '2000x3000')},
          crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    expect(img.width).toBeUndefined()
    expect(img.height).toBeUndefined()
    expect(searchParamsOf(img.src)).toEqual({
      rect: '200,300,1600,2400',
      auto: 'format',
      fit: 'max',
      w: '3840',
    })
  })

  test('a width prop derives the height from the cropped aspect ratio', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('cropaspect')},
          crop: {top: 0, bottom: 0, left: 0.25, right: 0.25},
        }}
        {...projectProps}
        width={300}
        alt=""
      />,
    )

    // The crop turns the 2000x1000 original into a square region
    expect(img.width).toBe('300')
    expect(img.height).toBe('300')
    expect(searchParamsOf(img.src).rect).toBe('500,0,1000,1000')
  })

  test('placeholder="blur" uses the lqip from the image object', async () => {
    const lqip = 'data:image/jpeg;base64,TFFJUA=='
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('lqip'), metadata: {lqip}}}}
        {...projectProps}
        width={800}
        placeholder="blur"
        alt=""
      />,
    )

    expect(parseStyle(img.style)['background-image']).toContain(lqip)
  })

  test('placeholder="blur" uses the lqip from an asset document', async () => {
    const lqip = 'data:image/jpeg;base64,QVNTRVQ='
    const assetDocument = {
      _id: 'image-assetdoclqip-2000x1000-jpg',
      url: `https://cdn.example.com/images/${projectId}/${dataset}/assetdoclqip-2000x1000.jpg`,
      metadata: {lqip},
    }
    const {img} = await renderImage(
      <Image src={assetDocument} width={800} placeholder="blur" alt="" />,
    )

    expect(parseStyle(img.style)['background-image']).toContain(lqip)
  })

  test('an explicit blurDataURL wins over the lqip', async () => {
    const lqip = 'data:image/jpeg;base64,TFFJUA=='
    const blurDataURL = 'data:image/jpeg;base64,QkxVUg=='
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('lqipoverride'), metadata: {lqip}}}}
        {...projectProps}
        width={800}
        placeholder="blur"
        blurDataURL={blurDataURL}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['background-image']).toContain(blurDataURL)
    expect(parseStyle(img.style)['background-image']).not.toContain(lqip)
  })

  test('the lqip is unused without a placeholder prop', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {
            _ref: assetRef('lqipunused'),
            metadata: {lqip: 'data:image/jpeg;base64,TFFJUA=='},
          },
        }}
        {...projectProps}
        width={800}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['background-image']).toBeUndefined()
  })
})

describe('queryParams', () => {
  test('merges Sanity CDN params into the src and every candidate', async () => {
    const src = sanityImageUrl('queryparams-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} queryParams={{blur: 50, sat: -100}} alt="" />,
    )

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params).toMatchObject({blur: '50', sat: '-100'})
    }
  })

  test('works with image objects, surviving the hotspot-aware rebuild', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: 'image-qpobject-2000x1000-jpg'}, hotspot: {x: 0.75, y: 0.25}}}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{blur: 50}}
        alt=""
      />,
    )

    // No `fit` was requested, so the loader still supplies `fit=min` and the
    // hotspot rect is the one `@sanity/image-url` emits without a fit mode.
    expect(searchParamsOf(img.src)).toMatchObject({
      blur: '50',
      fit: 'min',
      rect: '1000,0,1000,1000',
    })
    expect((img.src ?? '').match(/[?&]fit=/g)).toHaveLength(1)
    expect((img.src ?? '').match(/[?&]blur=/g)).toHaveLength(1)
  })

  test('a q param is preserved when no quality prop is set', async () => {
    const src = sanityImageUrl('queryparams-q-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} queryParams={{q: 80}} alt="" />,
    )

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.q).toBe('80')
    }
  })

  test('sizing params are overridden by the resolved dimensions', async () => {
    const src = sanityImageUrl('queryparams-w-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} queryParams={{w: 99}} alt="" />,
    )

    expect(img.width).toBe('800')
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.w).not.toBe('99')
    }
  })

  test('sizing params never feed dimension inference', async () => {
    const src = sanityImageUrl('queryparams-wh-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} queryParams={{w: 10, h: 10}} alt="" />)

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
  })

  test('a rect param cannot replace the hotspot-aware crop', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: 'image-qprect-2000x1000-jpg'}, hotspot: {x: 0.75, y: 0.25}}}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{rect: '0,0,10,10', blur: 50}}
        alt=""
      />,
    )

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params).toMatchObject({blur: '50', rect: '1000,0,1000,1000'})
    }
  })

  test.each(['clip', 'crop', 'fill', 'fillmax', 'max', 'scale', 'min'] as const)(
    'forwards queryParams.fit=%s to the image URL builder',
    async (fit) => {
      const source = {
        asset: {_ref: assetRef(`fit${fit}`)},
        hotspot: {x: 0.75, y: 0.25},
      }
      // `blur` is listed first on purpose. The builder emits `fit` with the
      // sizing params, and params it does not consume are appended afterwards.
      // Appending `fit` instead would keep this object order and put `blur` first.
      const {img} = await renderImage(
        <Image
          src={source}
          projectId={projectId}
          dataset={dataset}
          width={500}
          height={500}
          queryParams={{blur: 50, fit}}
          alt=""
        />,
      )

      const built = builderUrl(source, {width: 500, height: 500, fit})
      for (const candidate of parseSrcSet(img.srcset)) {
        expect(candidate.params.fit).toBe(fit)
        expect(candidate.params.blur).toBe('50')
        expect(candidate.params.rect).toBe(built.searchParams.get('rect') ?? undefined)
        expect(candidate.url.match(/[?&]fit=/g)).toHaveLength(1)
        expect(candidate.url.match(/[?&]blur=/g)).toHaveLength(1)
        expect(candidate.url.indexOf('fit=')).toBeLessThan(candidate.url.indexOf('blur='))
      }
    },
  )

  test('forwards fit for a bare asset id', async () => {
    const source = assetRef('fitid')
    const {img} = await renderImage(
      <Image
        src={source}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{fit: 'scale'}}
        alt=""
      />,
    )

    const built = builderUrl(source, {width: 500, height: 500, fit: 'scale'})
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.fit).toBe('scale')
      expect(candidate.params.rect).toBe(built.searchParams.get('rect') ?? undefined)
      expect(candidate.url.match(/[?&]fit=/g)).toHaveLength(1)
    }
  })

  test('a studio crop is resolved with the requested fit', async () => {
    const source = {
      asset: {_ref: assetRef('fitcrop', '2000x3000')},
      crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
      hotspot: {x: 0.75, y: 0.25, width: 0.2, height: 0.2},
    }
    const {img} = await renderImage(
      <Image
        src={source}
        projectId={projectId}
        dataset={dataset}
        width={800}
        height={400}
        queryParams={{fit: 'max', blur: 5}}
        alt=""
      />,
    )

    const built = builderUrl(source, {width: 800, height: 400, fit: 'max'})
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.fit).toBe('max')
      expect(candidate.params.blur).toBe('5')
      expect(candidate.params.rect).toBe(built.searchParams.get('rect') ?? undefined)
      expect(candidate.url.match(/[?&]fit=/g)).toHaveLength(1)
      expect(candidate.url.indexOf('fit=')).toBeLessThan(candidate.url.indexOf('blur='))
    }
  })

  test('forwards a crop mode to the builder instead of appending it after the rect', async () => {
    const source = {
      asset: {_ref: assetRef('cropmode', '2000x3000')},
      crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
      hotspot: {x: 0.2, y: 0.8, width: 0.2, height: 0.2},
    }
    const {img} = await renderImage(
      <Image
        src={source}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{crop: 'entropy', blur: 10}}
        alt=""
      />,
    )

    const built = builderUrl(source, {width: 500, height: 500, crop: 'entropy'})
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.crop).toBe('entropy')
      expect(candidate.params.blur).toBe('10')
      expect(candidate.params.rect).toBe(built.searchParams.get('rect') ?? undefined)
      expect(candidate.url.match(/[?&]crop=/g)).toHaveLength(1)
    }
  })

  test('forwards a focal point to the builder', async () => {
    const source = {
      asset: {_ref: assetRef('focal')},
      hotspot: {x: 0.75, y: 0.25},
    }
    const {img} = await renderImage(
      <Image
        src={source}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{'fp-x': 0, 'fp-y': 1, 'blur': 5, 'fit': 'crop'}}
        alt=""
      />,
    )

    const built = builderUrl(source, {
      width: 500,
      height: 500,
      fit: 'crop',
      focalPoint: {x: 0, y: 1},
    })
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params['fp-x']).toBe('0')
      expect(candidate.params['fp-y']).toBe('1')
      expect(candidate.params.fit).toBe('crop')
      expect(candidate.params.blur).toBe('5')
      expect(candidate.params.rect).toBe(built.searchParams.get('rect') ?? undefined)
      expect(candidate.url.match(/[?&]fp-x=/g)).toHaveLength(1)
      expect(candidate.url.match(/[?&]fp-y=/g)).toHaveLength(1)
      expect(candidate.url.match(/[?&]fit=/g)).toHaveLength(1)
    }
  })

  test('a focal point needs both axes before it replaces the hotspot rect', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('focalone')}, hotspot: {x: 0.75, y: 0.25}}}
        projectId={projectId}
        dataset={dataset}
        width={500}
        height={500}
        queryParams={{'fp-x': 0.2, 'blur': 5}}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src)).toMatchObject({
      'fp-x': '0.2',
      'blur': '5',
      'rect': '1000,0,1000,1000',
      'fit': 'min',
    })
    expect((img.src ?? '').match(/[?&]fp-x=/g)).toHaveLength(1)
  })

  test('queryParams.fit on a CDN URL is kept once and does not invent a rect', async () => {
    const src = sanityImageUrl('queryfit-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} queryParams={{fit: 'clip', blur: 20}} alt="" />,
    )

    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.fit).toBe('clip')
      expect(candidate.params.blur).toBe('20')
      expect(candidate.params.rect).toBeUndefined()
      expect(candidate.url.match(/[?&]fit=/g)).toHaveLength(1)
      expect(candidate.url.match(/[?&]blur=/g)).toHaveLength(1)
    }
  })

  test('fill keeps an explicit fit instead of the loader default', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('fillfit', '2000x3000')},
          crop: {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1},
        }}
        projectId={projectId}
        dataset={dataset}
        fill
        queryParams={{fit: 'clip'}}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src)).toMatchObject({
      rect: '200,300,1600,2400',
      auto: 'format',
      fit: 'clip',
    })
    expect((img.src ?? '').match(/[?&]fit=/g)).toHaveLength(1)
  })

  test('an invalid fit mode fails', async () => {
    const error = await renderImageError(
      <Image
        src={{asset: {_ref: assetRef('badfit')}}}
        projectId={projectId}
        dataset={dataset}
        width={100}
        queryParams={{fit: 'stretch'}}
        alt=""
      />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({message: expect.stringContaining('stretch')})
  })

  test('an invalid crop mode fails', async () => {
    const error = await renderImageError(
      <Image
        src={{asset: {_ref: assetRef('badcrop')}}}
        projectId={projectId}
        dataset={dataset}
        width={100}
        queryParams={{crop: 'middle'}}
        alt=""
      />,
    )

    expect(error).toBeInstanceOf(TypeError)
    expect(error).toMatchObject({message: expect.stringContaining('middle')})
  })

  test('or=90 crops object sources to the box as it is before the rotation', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: 'image-qpquarterturn-2000x1000-jpg'}, hotspot: {x: 0.75, y: 0.5}}}
        projectId={projectId}
        dataset={dataset}
        width={800}
        height={200}
        queryParams={{or: 90}}
        alt=""
      />,
    )

    expect(img.width).toBe('800')
    expect(img.height).toBe('200')
    const {rect, w, h, fit} = searchParamsOf(img.src)
    expect({rect, fit}).toEqual({rect: '1375,0,250,1000', fit: 'max'})
    expect(Number(h) / Number(w)).toBeCloseTo(4)
  })
})

function builderUrl(
  source: ImageSource,
  options: {
    width: number
    height: number
    fit?: FitMode
    crop?: CropMode
    focalPoint?: {x: number; y: number}
  },
): URL {
  let builder = createImageUrlBuilder({projectId, dataset})
    .image(source)
    .width(options.width)
    .height(options.height)
  if (options.fit) builder = builder.fit(options.fit)
  if (options.crop) builder = builder.crop(options.crop)
  if (options.focalPoint) builder = builder.focalPoint(options.focalPoint.x, options.focalPoint.y)
  return new URL(builder.url())
}

describe('intrinsic dimensions', () => {
  test('a bare CDN URL renders with the dimensions encoded in the asset filename', async () => {
    const src = sanityImageUrl('bare-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
    // The inferred dimensions are encoded as CDN params too, so every srcset
    // candidate keeps the aspect ratio
    expect(
      parseSrcSet(img.srcset).map(
        ({descriptor, params}) => `${params.w}x${params.h} ${descriptor}`,
      ),
    ).toEqual(['2048x1024 1x', '3840x1920 2x'])
  })

  test('height is derived from the aspect ratio when only width is set', async () => {
    const src = sanityImageUrl('derive-h-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} width={800} alt="" />)

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
  })

  test('width is derived from the aspect ratio when only height is set', async () => {
    const src = sanityImageUrl('derive-w-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} height={250} alt="" />)

    expect(img.width).toBe('500')
    expect(img.height).toBe('250')
  })

  test('derived dimensions are clamped to 1px for extreme aspect ratios', async () => {
    const wide = await renderImage(
      <Image src={sanityImageUrl('clamp-h-2000x5.jpg')} width={100} alt="" />,
    )
    expect(wide.img.width).toBe('100')
    expect(wide.img.height).toBe('1')

    const tall = await renderImage(
      <Image src={sanityImageUrl('clamp-w-5x2000.jpg')} height={100} alt="" />,
    )
    expect(tall.img.width).toBe('1')
    expect(tall.img.height).toBe('100')
  })

  test('a vanity filename after the asset filename does not hide its dimensions', async () => {
    const src = sanityImageUrl('vanity-2000x1000.jpg/my-photo-800x800.jpg')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
    expect(img.src).toMatch(/\/vanity-2000x1000\.jpg\/my-photo-800x800\.jpg\?/)
  })

  test('w/h params from an @sanity/image-url builder are used as the display dimensions', async () => {
    // urlFor(image).width(500).height(250).url()
    const src = sanityImageUrl('built-2000x1000.jpg', '?w=500&h=250')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('500')
    expect(img.height).toBe('250')
    expect(
      parseSrcSet(img.srcset).map(
        ({descriptor, params}) => `${params.w}x${params.h} ${descriptor}`,
      ),
    ).toEqual(['640x320 1x', '1080x540 2x'])
  })

  test('a single w param derives the height from the filename aspect ratio', async () => {
    // urlFor(image).width(500).url()
    const src = sanityImageUrl('built-w-2000x1000.jpg', '?w=500')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('500')
    expect(img.height).toBe('250')
  })

  test('the rect crop param takes precedence over the filename dimensions', async () => {
    // urlFor(image).url() with a crop set in the Studio: the CDN serves the
    // rect region, so the crop dimensions are the intrinsic dimensions
    const src = sanityImageUrl('rect-2000x1000.jpg', '?rect=40,20,1000,500')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('1000')
    expect(img.height).toBe('500')
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.rect).toBe('40,20,1000,500')
    }
  })

  test('a width prop combined with a rect param derives the height from the crop aspect ratio', async () => {
    const src = sanityImageUrl('rect-derive-3000x3000.jpg', '?rect=0,0,1000,500')
    const {img} = await renderImage(<Image src={src} width={800} alt="" />)

    expect(img.width).toBe('800')
    expect(img.height).toBe('400')
  })

  test('explicit width and height props win over URL params and intrinsic dimensions', async () => {
    const src = sanityImageUrl('explicit-2000x1000.jpg', '?w=500&h=250&rect=0,0,1000,500')
    const {img} = await renderImage(<Image src={src} width={100} height={100} alt="" />)

    expect(img.width).toBe('100')
    expect(img.height).toBe('100')
  })

  test.for(['90', '270'])('or=%s swaps the intrinsic dimensions', async (or) => {
    const src = sanityImageUrl(`quarter-turn-${or}-1000x2000.jpg`, `?or=${or}`)
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('2000')
    expect(img.height).toBe('1000')
    // The CDN sizes the image before rotating it, so the requested box is the
    // unrotated one
    expect(
      parseSrcSet(img.srcset).map(
        ({descriptor, params}) => `${params.w}x${params.h} ${params.fit} ${descriptor}`,
      ),
    ).toEqual(['1024x2048 max 1x', '1920x3840 max 2x'])
  })

  test.for(['0', '180'])('or=%s keeps the intrinsic dimensions', async (or) => {
    const src = sanityImageUrl(`half-turn-${or}-1000x2000.jpg`, `?or=${or}`)
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('1000')
    expect(img.height).toBe('2000')
    expect(searchParamsOf(img.src)).toMatchObject({fit: 'min', w: '2048', h: '4096'})
  })

  test('a single dimension derives the other one from the rotated aspect ratio', async () => {
    const src = sanityImageUrl('quarter-turn-derive-1000x2000.jpg', '?or=90')
    const {img: fromWidth} = await renderImage(<Image src={src} width={800} alt="" />)
    const {img: fromHeight} = await renderImage(<Image src={src} height={400} alt="" />)

    expect([fromWidth.width, fromWidth.height]).toEqual(['800', '400'])
    expect([fromHeight.width, fromHeight.height]).toEqual(['800', '400'])
  })

  test('or=90 swaps the dimensions of the rect crop region', async () => {
    const src = sanityImageUrl('quarter-turn-rect-3000x3000.jpg', '?rect=0,0,500,1000&or=90')
    const {img} = await renderImage(<Image src={src} alt="" />)

    expect(img.width).toBe('1000')
    expect(img.height).toBe('500')
  })

  test('inference is skipped for fill images', async () => {
    const src = sanityImageUrl('fill-skip-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} fill alt="" />)

    expect(img.width).toBeUndefined()
    expect(img.height).toBeUndefined()
    expect(searchParamsOf(img.src)).toEqual({auto: 'format', fit: 'max', w: '3840'})
  })
})

describe('fill', () => {
  test('renders absolute positioning styles instead of width/height attributes', async () => {
    const src = sanityImageUrl('fill-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} fill alt="" />)

    expect(img.width).toBeUndefined()
    expect(img.height).toBeUndefined()
    expect(img['data-nimg']).toBe('fill')
    expect(parseStyle(img.style)).toEqual({
      position: 'absolute',
      height: '100%',
      width: '100%',
      left: '0',
      top: '0',
      right: '0',
      bottom: '0',
      color: 'transparent',
    })
  })

  test('defaults sizes to 100vw and uses deviceSizes as candidates', async () => {
    const src = sanityImageUrl('fill-sizes-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} fill alt="" />)

    expect(img.sizes).toBe('100vw')
    expect(parseSrcSet(img.srcset).map(({params}) => Number(params.w))).toEqual(deviceSizes)
    // Without width/height props there are no w/h params on the src URL,
    // so the loader falls back to fit=max and no h param
    expect(searchParamsOf(img.src)).toEqual({auto: 'format', fit: 'max', w: '3840'})
  })

  test('a sizes prop narrows the candidates like in non-fill mode', async () => {
    const src = sanityImageUrl('fill-narrow-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} fill sizes="25vw" alt="" />)

    expect(img.sizes).toBe('25vw')
    expect(parseSrcSet(img.srcset).map(({params}) => Number(params.w))).toEqual(
      // 25% of the smallest deviceSize (640 * 0.25 = 160)
      allSizes.filter((size) => size >= 160),
    )
  })

  test('merges object-fit styling into the fill styles', async () => {
    const src = sanityImageUrl('fill-cover-2000x1000.jpg')
    const {img} = await renderImage(
      <Image src={src} fill style={{objectFit: 'cover', objectPosition: 'top left'}} alt="" />,
    )

    expect(parseStyle(img.style)).toMatchObject({
      'position': 'absolute',
      'object-fit': 'cover',
      'object-position': 'top left',
    })
  })

  test.for(['max', 'scale'])(
    'keeps the ratio of the w and h on the URL with or=90 and fit=%s',
    async (fit) => {
      const src = sanityImageUrl(`fill-turn-${fit}-780x1170.jpg`, `?w=780&h=1170&fit=${fit}&or=90`)
      const {img} = await renderImage(<Image src={src} fill alt="" />)
      const {img: unoptimized} = await renderImage(<Image src={src} fill unoptimized alt="" />)

      // The box is cut out before the rotation, so its height is the served width
      expect(searchParamsOf(img.src)).toEqual({
        auto: 'format',
        fit,
        or: '90',
        w: '2560',
        h: '3840',
      })
      expect(parseSrcSet(img.srcset).map(({params}) => Number(params.h))).toEqual(deviceSizes)
      expect(unoptimized.src).toBe(src)
    },
  )
})

describe('fill hotspot object-position', () => {
  const projectProps = {projectId, dataset}
  const hotspot = {x: 0.75, y: 0.25, width: 0.2, height: 0.2}
  const crop = {top: 0.1, bottom: 0.1, left: 0.1, right: 0.1}

  test('defaults object-position to the hotspot when fill is set', async () => {
    const {img} = await renderImage(
      <Image src={{asset: {_ref: assetRef('fillspot')}, hotspot}} {...projectProps} fill alt="" />,
    )

    expect(img.width).toBeUndefined()
    expect(img.height).toBeUndefined()
    expect(parseStyle(img.style)['object-position']).toBe('75% 25%')
  })

  test('measures the hotspot against the cropped image the CDN serves', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillspotcrop', '2000x3000')}, crop, hotspot}}
        {...projectProps}
        fill
        alt=""
      />,
    )

    // Crop insets 10% on every side. The hotspot (0.75, 0.25) lands at
    // (0.75-0.1)/0.8 = 81.25% and (0.25-0.1)/0.8 = 18.75% of that region.
    expect(searchParamsOf(img.src).rect).toBe('200,300,1600,2400')
    expect(parseStyle(img.style)['object-position']).toBe('81.25% 18.75%')
  })

  test('fills omitted hotspot and crop coordinates the way @sanity/image-url does', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('fillpartial')},
          crop: {top: 0.25},
          hotspot: {x: 0.1},
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    // y defaults to 0.5 and the missing crop insets to 0.
    // x: 0.1/1 = 10%. y: (0.5-0.25)/(1-0.25) = 33.333%.
    expect(parseStyle(img.style)['object-position']).toBe('10% 33.333%')
  })

  test('keeps a hotspot of 0 at the start of the axis', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillzero')}, hotspot: {x: 0, y: 0}}}
        {...projectProps}
        fill
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('0% 0%')
  })

  test('pins a hotspot outside the crop to the nearest edge', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('filloutside')},
          crop: {left: 0.8},
          hotspot: {x: 0.2, y: 0.5},
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    // (0.2-0.8)/(1-0.8) = -300%, which would slide the image out of the box.
    // The nearest edge of the cropped image is the left.
    expect(parseStyle(img.style)['object-position']).toBe('0% 50%')
  })

  test('pins a hotspot past the far edge of the crop', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('filloutsidefar')},
          crop: {right: 0.8},
          hotspot: {x: 0.9, y: 0.5},
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    // (0.9-0)/(1-0.8) = 450%, pinned to the right edge.
    expect(parseStyle(img.style)['object-position']).toBe('100% 50%')
  })

  test('mirrors the hotspot when the CDN flips the image horizontally', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillfliph')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'h'}}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).flip).toBe('h')
    expect(parseStyle(img.style)['object-position']).toBe('25% 25%')
  })

  test('mirrors the vertical axis for flip=v', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillflipv')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'v'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('75% 75%')
  })

  test('mirrors both axes for flip=hv', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillfliphv')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'hv'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('25% 75%')
  })

  test('mirrors the crop-relative position, not the original hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillflipcrop', '2000x3000')}, crop, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'h'}}
        alt=""
      />,
    )

    // Crop-relative position is 81.25% 18.75%. Horizontal flip mirrors x.
    expect(parseStyle(img.style)['object-position']).toBe('18.75% 18.75%')
  })

  test('an explicit object-position wins over a flip', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillflipoverride')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'h'}}
        style={{objectPosition: 'top left'}}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).flip).toBe('h')
    expect(parseStyle(img.style)['object-position']).toBe('top left')
  })

  test('an unrecognized flip value does not move the hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillflipunknown')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'horizontal'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('75% 25%')
  })

  test('rotates the hotspot clockwise when the CDN rotates the image', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillor90')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: 90}}
        alt=""
      />,
    )

    // (0.75, 0.25) rotated 90° clockwise is (0.75, 0.75).
    expect(searchParamsOf(img.src).or).toBe('90')
    expect(parseStyle(img.style)['object-position']).toBe('75% 75%')
  })

  test('rotates 180 and 270 degrees', async () => {
    const half = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillor180')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: 180}}
        alt=""
      />,
    )
    const three = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillor270')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: '270'}}
        alt=""
      />,
    )

    expect(parseStyle(half.img.style)['object-position']).toBe('25% 75%')
    expect(parseStyle(three.img.style)['object-position']).toBe('25% 25%')
  })

  test('rotates the flipped point, matching the CDN order', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillorflip')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{flip: 'h', or: 90}}
        alt=""
      />,
    )

    // Flip first: (0.25, 0.25). Then 90° clockwise: (0.75, 0.25).
    expect(parseStyle(img.style)['object-position']).toBe('75% 25%')
  })

  test('rotates the crop-relative hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillorcrop', '2000x3000')}, crop, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: 90}}
        alt=""
      />,
    )

    // Crop-relative (81.25%, 18.75%) rotated 90° clockwise.
    expect(parseStyle(img.style)['object-position']).toBe('81.25% 81.25%')
  })

  test('an unrecognized orientation does not rotate the hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillorunknown')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: 45}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('75% 25%')
  })

  test('an explicit object-position wins over a rotation', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('filloroverride')}, hotspot}}
        {...projectProps}
        fill
        queryParams={{or: 90}}
        style={{objectPosition: 'top left'}}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).or).toBe('90')
    expect(parseStyle(img.style)['object-position']).toBe('top left')
  })

  test('uses the hotspot fraction when the crop consumes that axis', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('filldegenerate')},
          crop: {left: 1},
          hotspot: {x: 0.75, y: 0.25},
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('75% 25%')
  })

  test('leaves object-position unset when the image has no hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{
          asset: {_ref: assetRef('fillnocrop', '2000x3000')},
          crop,
          hotspot: null,
        }}
        {...projectProps}
        fill
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBeUndefined()
  })

  test('leaves object-position unset when width and height crop on the CDN', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('sizedspot', '2000x3000')}, hotspot}}
        {...projectProps}
        width={800}
        height={400}
        alt=""
      />,
    )

    // The 2:1 frame is cropped toward the hotspot by the CDN. The element
    // matches that frame, so the browser does not need an object-position.
    expect(searchParamsOf(img.src).rect).toBe('0,250,2000,1000')
    expect(parseStyle(img.style)['object-position']).toBeUndefined()
  })

  test('keeps caller styles and adds the hotspot position', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillstyle')}, hotspot}}
        {...projectProps}
        fill
        style={{objectFit: 'cover', borderRadius: '4px'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)).toMatchObject({
      'object-fit': 'cover',
      'object-position': '75% 25%',
      'border-radius': '4px',
    })
  })

  test('style.objectPosition overrides the hotspot', async () => {
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillstylepos')}, hotspot}}
        {...projectProps}
        fill
        style={{objectFit: 'cover', objectPosition: 'top left'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('top left')
    expect(parseStyle(img.style)['object-fit']).toBe('cover')
  })

  test('the objectPosition prop overrides the hotspot', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillproppos')}, hotspot}}
        {...projectProps}
        fill
        objectPosition="bottom right"
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('bottom right')
  })

  test('style.objectPosition wins when the prop is also set', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillbothpos')}, hotspot}}
        {...projectProps}
        fill
        objectPosition="bottom right"
        style={{objectPosition: 'top left'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['object-position']).toBe('top left')
  })

  test('positions the blur placeholder on the same hotspot', async () => {
    const blurDataURL = 'data:image/jpeg;base64,SGVsbG8='
    const {img} = await renderImage(
      <Image
        src={{asset: {_ref: assetRef('fillblur')}, hotspot}}
        {...projectProps}
        fill
        placeholder="blur"
        blurDataURL={blurDataURL}
        alt=""
      />,
    )

    expect(parseStyle(img.style)).toMatchObject({
      'object-position': '75% 25%',
      'background-position': '75% 25%',
    })
  })
})

describe('quality', () => {
  test('adds the q param to the src and every srcset candidate', async () => {
    const src = sanityImageUrl('quality-2000x1000.jpg')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} quality={90} alt="" />,
    )

    expect(searchParamsOf(img.src).q).toBe('90')
    for (const candidate of parseSrcSet(img.srcset)) {
      expect(candidate.params.q).toBe('90')
    }
    // Since Next.js 16, `images.qualities` defaults to [75]: any other value
    // logs a dev-mode warning asking to add it to the config
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining(
        `Image with src "${src}?h=400&w=800" is using quality "90" which is not configured in images.qualities [75]`,
      ),
    )
  })

  test('quality 75 matches the default images.qualities config and does not warn', async () => {
    const warn = vi.spyOn(console, 'warn')
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('quality-default-2000x1000.jpg')}
        width={800}
        height={400}
        quality={75}
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).q).toBe('75')
    expect(warn).not.toHaveBeenCalled()
  })

  test('accepts quality as a string', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('quality-string-2000x1000.jpg')}
        width={800}
        height={400}
        quality="50"
        alt=""
      />,
    )

    expect(searchParamsOf(img.src).q).toBe('50')
    warn.mockRestore()
  })

  test('no quality prop leaves the q param off, deferring to the CDN default', async () => {
    const {img} = await renderImage(
      <Image src={sanityImageUrl('quality-none-2000x1000.jpg')} width={800} height={400} alt="" />,
    )

    expect(searchParamsOf(img.src).q).toBeUndefined()
  })
})

describe('loading, priority, preload and fetchPriority', () => {
  test('loading="eager" replaces the default lazy loading', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('eager-2000x1000.jpg')}
        width={800}
        height={400}
        loading="eager"
        alt=""
      />,
    )

    expect(img.loading).toBe('eager')
  })

  test('priority drops the loading attribute and emits a preload link', async () => {
    const src = sanityImageUrl('priority-2000x1000.jpg')
    const {img, links} = await renderImage(
      <Image src={src} width={800} height={400} priority alt="" />,
    )

    expect(img.loading).toBeUndefined()
    // Unlike older Next.js versions, priority no longer sets fetchpriority="high"
    expect(img.fetchpriority).toBeUndefined()
    expect(links).toEqual([
      {
        rel: 'preload',
        as: 'image',
        // The link intentionally has no `href`: `imagesrcset` takes precedence
        // in browsers that support it, and a `href` would double-preload
        imagesrcset: img.srcset,
      },
    ])
  })

  test('the preload prop (stable since Next.js 16.3, replacing priority) emits the same link', async () => {
    const src = sanityImageUrl('preload-2000x1000.jpg')
    const {img, links} = await renderImage(
      <Image src={src} width={800} height={400} preload alt="" />,
    )

    expect(img.loading).toBeUndefined()
    expect(links).toEqual([{rel: 'preload', as: 'image', imagesrcset: img.srcset}])
  })

  test('preload links include imagesizes when the sizes prop is set', async () => {
    const {links} = await renderImage(
      <Image
        src={sanityImageUrl('preload-sizes-2000x1000.jpg')}
        width={800}
        height={400}
        sizes="100vw"
        priority
        alt=""
      />,
    )

    expect(links[0]?.imagesizes).toBe('100vw')
  })

  test('fetchPriority renders as the fetchpriority attribute and is forwarded to the preload link', async () => {
    const {img, links} = await renderImage(
      <Image
        src={sanityImageUrl('fetchpriority-2000x1000.jpg')}
        width={800}
        height={400}
        fetchPriority="high"
        priority
        alt=""
      />,
    )

    expect(img.fetchpriority).toBe('high')
    expect(links[0]?.fetchpriority).toBe('high')
  })

  test('throws when priority is combined with loading="lazy"', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('priority-lazy-2000x1000.jpg')}
        width={800}
        height={400}
        priority
        loading="lazy"
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has both "priority" and "loading=\'lazy\'" properties'),
    })
  })

  test('throws when preload is combined with the deprecated priority prop', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('preload-priority-2000x1000.jpg')}
        width={800}
        height={400}
        preload
        priority
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has both "preload" and "priority" properties'),
    })
  })
})

describe('placeholder', () => {
  const blurDataURL = 'data:image/jpeg;base64,SGVsbG8='

  test('placeholder="blur" inlines the blurDataURL in a blurred SVG background', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('blur-2000x1000.jpg')}
        width={800}
        height={400}
        placeholder="blur"
        blurDataURL={blurDataURL}
        alt=""
      />,
    )

    const style = parseStyle(img.style)
    expect(style['background-image']).toContain('data:image/svg+xml')
    expect(style['background-image']).toContain(blurDataURL)
    expect(style).toMatchObject({
      'background-size': 'cover',
      'background-position': '50% 50%',
      'background-repeat': 'no-repeat',
    })
  })

  test('object-fit contain changes the placeholder background-size', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('blur-contain-2000x1000.jpg')}
        width={800}
        height={400}
        placeholder="blur"
        blurDataURL={blurDataURL}
        style={{objectFit: 'contain'}}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['background-size']).toBe('contain')
  })

  test('a data URL placeholder is used as the background image directly', async () => {
    const placeholder = 'data:image/png;base64,SGVsbG8='
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('lqip-2000x1000.jpg')}
        width={800}
        height={400}
        placeholder={placeholder}
        alt=""
      />,
    )

    expect(parseStyle(img.style)['background-image']).toBe(`url("${placeholder}")`)
  })

  test('the default empty placeholder renders no background styles', async () => {
    const {img} = await renderImage(
      <Image src={sanityImageUrl('empty-2000x1000.jpg')} width={800} height={400} alt="" />,
    )

    expect(parseStyle(img.style)['background-image']).toBeUndefined()
  })

  test('throws when placeholder="blur" is used without a blurDataURL', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('blur-missing-2000x1000.jpg')}
        width={800}
        height={400}
        placeholder="blur"
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining(
        `has "placeholder='blur'" property but is missing the "blurDataURL" property`,
      ),
    })
  })

  test('warns when a placeholder is used on a tiny image', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await renderImage(
      <Image
        src={sanityImageUrl('tiny-30x30.jpg')}
        width={30}
        height={30}
        placeholder="blur"
        blurDataURL={blurDataURL}
        alt=""
      />,
    )

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('is smaller than 40x40'))
  })
})

describe('unoptimized', () => {
  test('drops srcset and sizes, but the w/h params are still added to the src', async () => {
    const src = sanityImageUrl('unoptimized-2000x1000.jpg')
    const {img} = await renderImage(<Image src={src} width={800} height={400} unoptimized alt="" />)

    expect(img.srcset).toBeUndefined()
    expect(img.sizes).toBeUndefined()
    // The loader never runs, but the wrapper has already encoded the
    // width/height props onto the URL
    expect(img.src).toBe(`${src}?h=400&w=800`)
    expect(img.loading).toBe('lazy')
  })

  test.for(['90', '270'])('or=%s requests the box as it is before the rotation', async (or) => {
    const src = sanityImageUrl(`unoptimized-turn-${or}-1000x2000.jpg`, `?or=${or}`)
    const {img: inferred} = await renderImage(<Image src={src} unoptimized alt="" />)
    const {img: fromWidth} = await renderImage(<Image src={src} width={800} unoptimized alt="" />)
    const {img: cropped} = await renderImage(
      <Image src={src} width={500} height={500} unoptimized alt="" />,
    )

    expect([inferred.width, inferred.height]).toEqual(['2000', '1000'])
    expect(searchParamsOf(inferred.src)).toEqual({or, w: '1000', h: '2000', fit: 'max'})
    expect([fromWidth.width, fromWidth.height]).toEqual(['800', '400'])
    expect(searchParamsOf(fromWidth.src)).toEqual({or, w: '400', h: '800', fit: 'max'})
    expect(searchParamsOf(cropped.src)).toEqual({or, w: '500', h: '500', fit: 'min'})
  })

  test('or=90 swaps the box for an explicit fit unless it crops after the rotation', async () => {
    const src = sanityImageUrl('unoptimized-turn-fit-1000x2000.jpg', '?or=90')
    const boxFor = async (fit: string) => {
      const {img} = await renderImage(<Image src={src} queryParams={{fit}} unoptimized alt="" />)
      const {w, h} = searchParamsOf(img.src)
      return `${w}x${h}`
    }

    expect(await boxFor('max')).toBe('1000x2000')
    expect(await boxFor('scale')).toBe('1000x2000')
    expect(await boxFor('min')).toBe('2000x1000')
    expect(await boxFor('crop')).toBe('2000x1000')
  })

  test.for(['0', '180'])('or=%s leaves the src as it is', async (or) => {
    const src = sanityImageUrl(`unoptimized-turn-${or}-1000x2000.jpg`, `?or=${or}`)
    const {img} = await renderImage(<Image src={src} unoptimized alt="" />)

    expect(img.src).toBe(`${src}&h=2000&w=1000`)
  })
})

describe('other next/image props', () => {
  test('overrideSrc replaces the src attribute but keeps the generated srcset', async () => {
    const src = sanityImageUrl('override-src-2000x1000.jpg')
    const overrideSrc = sanityImageUrl('seo-stable.jpg')
    const {img} = await renderImage(
      <Image src={src} width={800} height={400} overrideSrc={overrideSrc} alt="" />,
    )

    expect(img.src).toBe(overrideSrc)
    expect(img.srcset).toContain(`${src}?h=414&w=828`)
  })

  test('decoding can be overridden', async () => {
    const {img} = await renderImage(
      <Image
        src={sanityImageUrl('decoding-2000x1000.jpg')}
        width={800}
        height={400}
        decoding="sync"
        alt=""
      />,
    )

    expect(img.decoding).toBe('sync')
  })

  test('the deprecated onLoadingComplete prop logs a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await renderImage(
      <Image
        src={sanityImageUrl('loading-complete-2000x1000.jpg')}
        width={800}
        height={400}
        onLoadingComplete={vi.fn()}
        alt=""
      />,
    )

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('is using deprecated "onLoadingComplete" property'),
    )
  })
})

describe('next/image dev-mode validation still applies', () => {
  test('throws when dimensions are missing and cannot be inferred from the URL', async () => {
    const error = await renderImageError(
      // No w/h params, no rect and no dimensions in the filename
      <Image src={sanityImageUrl('missing-dims.jpg')} alt="" />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('is missing required "width" property'),
    })
  })

  test('throws when only width is provided and the height cannot be inferred', async () => {
    const error = await renderImageError(
      <Image src={sanityImageUrl('missing-height.jpg')} width={800} alt="" />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('is missing required "height" property'),
    })
  })

  test('throws when fill is combined with width', async () => {
    const error = await renderImageError(
      <Image src={sanityImageUrl('fill-width-2000x1000.jpg')} fill width={800} alt="" />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has both "width" and "fill" properties'),
    })
  })

  test('throws when fill is combined with height', async () => {
    const error = await renderImageError(
      <Image src={sanityImageUrl('fill-height-2000x1000.jpg')} fill height={400} alt="" />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has both "height" and "fill" properties'),
    })
  })

  test('throws when fill styles are overridden with an incompatible position', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('fill-position-2000x1000.jpg')}
        fill
        style={{position: 'static'}}
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has both "fill" and "style.position" properties'),
    })
  })

  test('throws for a width that is not a number', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('nan-width-2000x1000.jpg')}
        width={Number.NaN}
        height={400}
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has invalid "width" property'),
    })
  })

  test('throws for an invalid loading value', async () => {
    const error = await renderImageError(
      <Image
        src={sanityImageUrl('invalid-loading-2000x1000.jpg')}
        width={800}
        height={400}
        // @ts-expect-error -- testing the runtime validation of invalid values
        loading="invalid"
        alt=""
      />,
    )

    expect(error).toMatchObject({
      message: expect.stringContaining('has invalid "loading" property'),
    })
  })

  test('validation is skipped in production mode', async () => {
    vi.stubEnv('NODE_ENV', 'production')

    // fill + width throws in dev, but renders in production
    const {img} = await renderImage(
      <Image src={sanityImageUrl('prod-2000x1000.jpg')} fill width={800} alt="" />,
    )

    expect(img['data-nimg']).toBe('fill')
  })
})

describe('documented quirks', () => {
  test('SVGs are not exempted from optimization, unlike the default next/image loader', async () => {
    // The default next/image loader serves `.svg` files unoptimized (unless
    // `dangerouslyAllowSVG` is set), but custom loaders like ours are always
    // applied. The Sanity CDN ignores most params for SVGs, so this is
    // harmless, but worth documenting.
    const src = sanityImageUrl('vector.svg')
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(img.srcset).toBeDefined()
    expect(searchParamsOf(img.src)).toMatchObject({auto: 'format', w: '1920'})
  })
})

describe('composing imageLoader with getImageProps', () => {
  test('generates the same candidate widths, but without the aspect-ratio preservation of <Image>', () => {
    // imageLoader can be used with getImageProps for art direction or
    // <picture> markup. Note the difference to the <Image> component: the
    // width/height props are NOT encoded as URL params, so candidates get
    // fit=max and no h param (the CDN keeps the original aspect ratio
    // instead of cropping to the requested one)
    const src = sanityImageUrl('composed-2000x1000.jpg')
    const {props} = getImageProps({src, width: 800, height: 400, alt: '', loader: imageLoader})

    expect(props.srcSet).toBe(
      `${src}?auto=format&fit=max&w=828 1x, ${src}?auto=format&fit=max&w=1920 2x`,
    )
    expect(props.src).toBe(`${src}?auto=format&fit=max&w=1920`)
    expect(props.width).toBe(800)
    expect(props.height).toBe(400)
  })

  test('matches the <Image> component output when w/h params are pre-encoded on the URL', async () => {
    const src = sanityImageUrl('parity-2000x1000.jpg')
    const {props} = getImageProps({
      src: `${src}?h=400&w=800`,
      width: 800,
      height: 400,
      alt: '',
      loader: imageLoader,
    })
    const {img} = await renderImage(<Image src={src} width={800} height={400} alt="" />)

    expect(props.srcSet).toBe(img.srcset)
    expect(props.src).toBe(img.src)
  })

  test('the wrapped component rejects props at the type level that plain next/image accepts', () => {
    // A static import (the primary next/image src type besides strings)
    const staticImport = {src: '/static.png', width: 2000, height: 1000}

    const nextElement = <NextImage src={staticImport} alt="" />
    const sanityElement = (
      // @ts-expect-error -- next-sanity/image only accepts Sanity CDN URL strings
      <Image src={staticImport} alt="" />
    )
    expect(nextElement).toBeDefined()
    expect(sanityElement).toBeDefined()
  })
})

describe('type-level contract with next/image', () => {
  type TypegenImage = {
    asset: {
      _ref: string
      _type: 'reference'
      _weak?: boolean
    }
    media?: unknown
    hotspot: {
      x: number
      y: number
      height: number
      width: number
      _type: 'sanity.imageHotspot'
    } | null
    crop: {
      top: number
      bottom: number
      left: number
      right: number
      _type: 'sanity.imageCrop'
    } | null
    _type: 'image'
  }

  test('src accepts URL strings, asset ids and image objects, not static imports', () => {
    expectTypeOf<ImageProps['src']>().toEqualTypeOf<ImageSource>()
  })

  test('src accepts the shape sanity typegen generates for image fields', () => {
    expectTypeOf<TypegenImage>().toExtend<ImageSource>()
    expectTypeOf<SanityImageLike>().toExtend<ImageSource>()
  })

  test('InferImageValue collects image shapes and accepts stega-branded results', () => {
    type Query = {
      title: string
      cover: TypegenImage | null
      gallery: Array<{image: TypegenImage | null}>
    }
    type DraftImage = {
      asset?: {_ref: string; _type: 'reference'} | null
      alt?: string
    }
    type DraftQuery = {cover: DraftImage | null}

    expectTypeOf<InferImageValue<Query>>().toEqualTypeOf<TypegenImage>()
    expectTypeOf<NonNullable<Query['cover']>>().toExtend<InferStrictImageValue<Query>>()
    expectTypeOf<NonNullable<StegaBranded<Query>['cover']>>().toExtend<
      InferStrictImageValue<Query>
    >()
    // `alt` is a string stega may encode, so the inferred value is the clean
    // image and the branded image, not the clean image alone.
    expectTypeOf<InferImageValue<DraftQuery>>().toEqualTypeOf<
      DraftImage | StegaBranded<DraftImage>
    >()
    expectTypeOf<DraftImage>().toExtend<InferImageValue<DraftQuery>>()
    expectTypeOf<StegaBranded<DraftImage>>().toExtend<InferImageValue<DraftQuery>>()
    expectTypeOf<DraftImage & {asset: {_ref: string; _type: 'reference'}}>().toExtend<
      InferStrictImageValue<DraftQuery>
    >()
  })

  test('alt is required, like in next/image', () => {
    expectTypeOf<Pick<ImageProps, 'alt'>>().toEqualTypeOf<{alt: string}>()
  })

  test('the loader prop is banned', () => {
    expectTypeOf<Required<ImageProps>['loader']>().toBeNever()
  })

  test('ref is typed the same way next/image accepts it', () => {
    expectTypeOf<ImageProps['ref']>().toEqualTypeOf<ComponentProps<typeof NextImage>['ref']>()
  })

  test('every other next/image prop is accepted unchanged', () => {
    expectTypeOf<
      Omit<ImageProps, 'src' | 'loader' | 'ref' | 'projectId' | 'dataset' | 'queryParams'>
    >().toEqualTypeOf<Omit<NextImageProps, 'src' | 'loader' | 'ref'>>()
  })
})
