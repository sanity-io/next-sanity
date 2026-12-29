import {stegaClean} from '@sanity/client/stega'
import type {ImageLoader} from 'next/image'

import {cropsAfterRotation, isQuarterTurn, resolveQuarterTurnBox} from './resolveImageDimensions'

/**
 * @alpha
 */
export const imageLoader: ImageLoader = ({src, width, quality}) => {
  const url = new URL(stegaClean(src))
  url.searchParams.set('auto', 'format')
  if (!url.searchParams.has('fit')) {
    // `Image` has already done this, but the loader can also be used on its own.
    resolveQuarterTurnBox(url)
  }
  if (!url.searchParams.has('fit')) {
    url.searchParams.set('fit', url.searchParams.has('h') ? 'min' : 'max')
  }
  if (url.searchParams.has('h') && url.searchParams.has('w')) {
    // `w` and `h` are the box before the rotation, so after a quarter turn it
    // is `h` that ends up as the width on the page.
    const swapAxes = isQuarterTurn(url) && !cropsAfterRotation(url)
    const [widthParam, heightParam] = swapAxes ? ['h', 'w'] : ['w', 'h']
    const originalHeight = parseInt(url.searchParams.get(heightParam)!, 10)
    const originalWidth = parseInt(url.searchParams.get(widthParam)!, 10)
    const height = Math.round((originalHeight / originalWidth) * width)
    url.searchParams.set(heightParam, height.toString())
    url.searchParams.set(widthParam, width.toString())
  } else {
    url.searchParams.set('w', width.toString())
  }
  if (quality) {
    url.searchParams.set('q', quality.toString())
  }
  return url.href
}
