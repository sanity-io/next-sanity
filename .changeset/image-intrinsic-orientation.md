---
'next-sanity': patch
---

fix(image): swap the inferred `width` and `height` when the Sanity CDN `or` parameter turns the image by 90 or 270 degrees, and request the matching unrotated box so the image is not cropped
