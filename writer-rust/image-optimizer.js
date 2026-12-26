import {LIMITS, autoPastable, dataUrlBytes, formatOf, outputSize} from './picture-tools.js'

export const MAX_TARGET_KB = Math.floor(LIMITS.outputChars * 3 / 4 / 1024)

export function normalizeOptimization(options = {}) {
 const {format, quality, width, targetKB, stripExif} = options
 return {
  format: ['auto', 'png', 'jpeg', 'webp', 'avif'].includes(format) ? format : 'auto',
  quality: Math.min(100, Math.max(1, Math.round(Number(quality) || 90))),
  width: Math.min(LIMITS.maxSide, Math.max(1, Math.round(Number(width) || LIMITS.maxSide))),
  targetKB: Math.min(MAX_TARGET_KB, Math.max(0, Math.round(Number(targetKB) || 0))),
  stripExif: stripExif === true
 }
}

/** Classify a small RGBA sample. Preserve alpha and favor lossless encoding for flat artwork. */
export function selectImageFormat(rgba) {
 const colors = new Set()
 for (let i = 0; i + 3 < rgba.length; i += 4) {
  if (rgba[i + 3] < 255) return 'png'
  colors.add((rgba[i] >> 3) * 1024 + (rgba[i + 1] >> 3) * 32 + (rgba[i + 2] >> 3))
 }
 return colors.size <= 64 ? 'png' : 'webp'
}

function canvas(width, height) {
 const result = document.createElement('canvas')
 result.width = width
 result.height = height
 return result
}

export function autoImageFormat(image, rect = {sx: 0, sy: 0, sw: image.width, sh: image.height}) {
 const sample = canvas(Math.min(64, rect.sw), Math.min(64, rect.sh))
 const context = sample.getContext('2d', {willReadFrequently: true})
 context.imageSmoothingEnabled = false
 context.drawImage(image, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, sample.width, sample.height)
 return selectImageFormat(context.getImageData(0, 0, sample.width, sample.height).data)
}

/** Try at most seven encodes per size, across at most four sizes. Return the smallest result
 * if the requested budget cannot be reached. Preserve size first and then quality. */
export async function encodeWithinTarget(encode, {format, width, quality, targetKB, signal}) {
 async function checkedEncode(w, q) {
  signal?.throwIfAborted()
  const src = await encode(w, q)
  signal?.throwIfAborted()
  return src
 }
 if (!targetKB) return checkedEncode(width, quality)
 const limit = targetKB * 1024
 let smallest, smallestBytes = Infinity
 async function attempt(w, q) {
  const src = await checkedEncode(w, q)
  const bytes = dataUrlBytes(src)
  if (!bytes) throw new Error('output')
  if (bytes < smallestBytes) {
   smallest = src
   smallestBytes = bytes
  }
  return {src, bytes}
 }
 for (let pass = 0; pass < 4; pass++) {
  const full = await attempt(width, quality)
  if (full.bytes <= limit) return full.src
  let lastBytes = full.bytes
  if (format !== 'png' && quality > 1) {
   const low = await attempt(width, 1)
   lastBytes = Math.min(lastBytes, low.bytes)
   if (low.bytes <= limit) {
    let left = 1, right = quality, best = low.src
    for (let step = 0; step < 5 && right - left > 1; step++) {
     const mid = Math.floor((left + right) / 2)
     const trial = await attempt(width, mid)
     if (trial.bytes <= limit) {
      left = mid
      best = trial.src
     } else right = mid
    }
    return best
   }
  }
  if (width === 1) break
  width = Math.max(1, Math.floor(width * Math.min(.8, .95 * Math.sqrt(limit / lastBytes))))
 }
 return smallest
}

async function decode(src) {
 return new Promise((resolve, reject) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => reject(new Error('decode'))
  img.src = src
 })
}

/** Process an eligible clipboard data URL without writing originals or touching the editor. */
export async function optimizeClipboard(src, options = {}) {
 if (!autoPastable(src)) return src
 const settings = normalizeOptimization(options)
 const img = await decode(src)
 const size = outputSize(img.width, img.height, settings.width)
 const format = settings.format === 'auto' ? autoImageFormat(img) : settings.format
 if (!settings.stripExif && formatOf(src) === format && (format === 'png' || options.quality == null) &&
     size.width === img.width && size.height === img.height &&
     (!settings.targetKB || dataUrlBytes(src) <= settings.targetKB * 1024)) return src
 if (format === 'avif') {
  const {processPicture} = await import('./Picture.jsx')
  return processPicture(img, src, {...settings, format})
 }
 const result = await encodeWithinTarget((width, quality) => {
  const dimensions = outputSize(img.width, img.height, width)
  const output = canvas(dimensions.width, dimensions.height)
  const ctx = output.getContext('2d')
  if (format === 'jpeg') {
   ctx.fillStyle = '#fff'
   ctx.fillRect(0, 0, output.width, output.height)
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, output.width, output.height)
  const result = output.toDataURL('image/' + format, quality / 100)
  if (formatOf(result) !== format || !dataUrlBytes(result)) throw new Error('output')
  return result
 }, {...settings, format, width: size.width})
 if (result.length > LIMITS.outputChars) throw new Error('output')
 return result
}
