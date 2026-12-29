import {stegaClean} from '@sanity/client/stega'
import type {ImageLoader} from 'next/image'

import {intrinsicDimensionsOf, isQuarterTurn} from './resolveImageDimensions'

/**
 * @alpha
 */
export const imageLoader: ImageLoader = ({src, width, quality}) => {
  const url = new URL(stegaClean(src))
  url.searchParams.set('auto', 'format')
  if (!url.searchParams.has('fit')) {
    const cropsToBox = url.searchParams.has('h') && !isWholeImageOnItsSide(url)
    url.searchParams.set('fit', cropsToBox ? 'min' : 'max')
  }
  if (url.searchParams.has('h') && url.searchParams.has('w')) {
    const originalHeight = parseInt(url.searchParams.get('h')!, 10)
    const originalWidth = parseInt(url.searchParams.get('w')!, 10)
    const height = Math.round((originalHeight / originalWidth) * width)
    // The CDN scales the image before it applies `or`, so a quarter turn has to
    // ask for the unrotated box. `min` and `crop` also cut the result to the
    // box, after the rotation, and keep it as it is.
    const swapAxes = isQuarterTurn(url) && !['min', 'crop'].includes(url.searchParams.get('fit')!)
    url.searchParams.set('h', (swapAxes ? width : height).toString())
    url.searchParams.set('w', (swapAxes ? height : width).toString())
  } else {
    url.searchParams.set('w', width.toString())
  }
  if (quality) {
    url.searchParams.set('q', quality.toString())
  }
  return url.href
}

/**
 * Whether `or` turns the image on its side and the `w`x`h` box has the aspect
 * ratio of the turned image, give or take a rounded pixel. Nothing needs to be
 * cropped then, while `fit=min` would: it covers the box before the rotation.
 */
function isWholeImageOnItsSide(url: URL): boolean {
  const intrinsic = isQuarterTurn(url) ? intrinsicDimensionsOf(url) : undefined
  if (!intrinsic) return false
  const width = Number(url.searchParams.get('w'))
  const height = Number(url.searchParams.get('h'))
  return (
    Math.abs(width * intrinsic.height - height * intrinsic.width) <=
    Math.max(width, height, intrinsic.width, intrinsic.height)
  )
}
