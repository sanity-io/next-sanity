type Dimension = number | `${number}`

interface ResolvedDimensions {
  width: Dimension | undefined
  height: Dimension | undefined
}

/**
 * Sanity encodes the original dimensions of every image asset into its
 * filename, e.g. `…/Tb9Ew8CXIwaY6R1kjMvI0uRR-2000x3000.jpg`. The CDN also
 * accepts a vanity filename after it (`…-2000x3000.jpg/my-photo.jpg`), so the
 * match may be followed by one more path segment, which is ignored.
 */
const FILENAME_DIMENSIONS = /-(\d+)x(\d+)\.\w+(?:\/[^/]+)?$/

function parsePositiveInt(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const parsed = parseInt(value, 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

/**
 * Whether the CDN turns the image on its side: `or=90` and `or=270` swap the
 * width and height of what it serves.
 */
export function isQuarterTurn(srcUrl: URL): boolean {
  const orientation = srcUrl.searchParams.get('or')
  return orientation === '90' || orientation === '270'
}

/**
 * The intrinsic dimensions of the image a Sanity CDN URL points at: the
 * `rect` crop region when present (what the CDN will actually serve),
 * otherwise the original dimensions encoded in the asset filename. Swapped
 * when `or` turns the image on its side.
 */
function intrinsicDimensionsOf(srcUrl: URL): {width: number; height: number} | undefined {
  const source = sourceDimensionsOf(srcUrl)
  if (source && isQuarterTurn(srcUrl)) return {width: source.height, height: source.width}
  return source
}

function sourceDimensionsOf(srcUrl: URL): {width: number; height: number} | undefined {
  const rect = srcUrl.searchParams.get('rect')?.split(',')
  if (rect?.length === 4) {
    const width = parsePositiveInt(rect[2])
    const height = parsePositiveInt(rect[3])
    if (width && height) return {width, height}
  }
  const filename = FILENAME_DIMENSIONS.exec(srcUrl.pathname)
  if (filename) {
    const width = parsePositiveInt(filename[1])
    const height = parsePositiveInt(filename[2])
    if (width && height) return {width, height}
  }
  return undefined
}

/**
 * Whether `fit` makes the CDN cut the image to the `w`x`h` box after it has
 * applied `or`, on top of sizing it before.
 */
export function cropsAfterRotation(srcUrl: URL): boolean {
  const fit = srcUrl.searchParams.get('fit')
  return fit === 'min' || fit === 'crop'
}

/**
 * Replaces the display box in `w` and `h` with the box to request from the CDN
 * when `or` turns the image on its side. The CDN sizes the image before it
 * turns it, so the box is swapped, unless `fit` also cuts to it afterwards.
 *
 * Without a `fit` the CDN cuts off part of a turned image, so one is always
 * set: `max` when the box shows the whole image, `min` when it has to be cropped.
 */
export function resolveQuarterTurnBox(srcUrl: URL): void {
  const {searchParams} = srcUrl
  const width = searchParams.get('w')
  const height = searchParams.get('h')
  if (!width || !height || !isQuarterTurn(srcUrl)) return
  if (!searchParams.has('fit')) {
    searchParams.set('fit', showsWholeImage(srcUrl) ? 'max' : 'min')
  }
  if (cropsAfterRotation(srcUrl)) return
  searchParams.set('w', height)
  searchParams.set('h', width)
}

/**
 * Whether the `w`x`h` box has the aspect ratio of the image as it is served,
 * give or take a rounded pixel, so that nothing needs to be cropped.
 */
function showsWholeImage(url: URL): boolean {
  const intrinsic = intrinsicDimensionsOf(url)
  if (!intrinsic) return false
  const width = Number(url.searchParams.get('w'))
  const height = Number(url.searchParams.get('h'))
  return (
    Math.abs(width * intrinsic.height - height * intrinsic.width) <=
    Math.max(width, height, intrinsic.width, intrinsic.height)
  )
}

/**
 * Resolves the display dimensions for an image, in order of precedence:
 *
 * 1. The `width` and `height` props.
 * 2. The `w` and `h` params on the src URL (e.g. from an `@sanity/image-url`
 *    builder).
 * 3. Derived from the image's intrinsic aspect ratio, when only one dimension
 *    is known.
 * 4. The intrinsic dimensions: the `rect` crop region when present, otherwise
 *    the original dimensions Sanity encodes in the asset filename. Swapped
 *    when the `or` param is `90` or `270`.
 *
 * `fill` images have no display dimensions, so resolution is skipped.
 */
export function resolveImageDimensions(
  srcUrl: URL,
  propWidth: Dimension | undefined,
  propHeight: Dimension | undefined,
  fill: boolean | undefined,
): ResolvedDimensions {
  if (fill) {
    return {width: propWidth, height: propHeight}
  }
  const width = propWidth ?? parsePositiveInt(srcUrl.searchParams.get('w'))
  const height = propHeight ?? parsePositiveInt(srcUrl.searchParams.get('h'))
  if (width !== undefined && height !== undefined) {
    return {width, height}
  }
  const intrinsic = intrinsicDimensionsOf(srcUrl)
  if (!intrinsic) {
    return {width, height}
  }
  if (width !== undefined) {
    return {width, height: scale(width, intrinsic.width, intrinsic.height)}
  }
  if (height !== undefined) {
    return {width: scale(height, intrinsic.height, intrinsic.width), height}
  }
  return intrinsic
}

/**
 * Scales `known` from the `from` axis onto the `to` axis, clamped to 1px so
 * extreme aspect ratios never collapse the derived dimension to zero.
 */
function scale(known: Dimension, from: number, to: number): number {
  return Math.max(1, Math.round((Number(known) / from) * to))
}
