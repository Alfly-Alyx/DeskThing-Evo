const tone = (color, opacity) => {
  const opposite = color === 'black' ? '255, 255, 255' : '0, 0, 0'
  return {
    color,
    scrim: `rgba(${opposite}, ${opacity})`,
    shadow: `0 1px 2px rgba(${opposite}, 0.95), 0 2px 8px rgba(${opposite}, 0.7)`
  }
}

export const fallbackTextTone = tone('white', 0.6)

/** Match the centered object-fit image, including letterboxing in contain mode. */
export function getArtworkDrawRect(imageWidth, imageHeight, width, height, fit = 'cover') {
  if (![imageWidth, imageHeight, width, height].every(value => Number.isFinite(value) && value > 0)) return null
  const scale = (fit === 'contain' ? Math.min : Math.max)(width / imageWidth, height / imageHeight)
  const drawWidth = imageWidth * scale
  const drawHeight = imageHeight * scale
  return { x: (width - drawWidth) / 2, y: (height - drawHeight) / 2, width: drawWidth, height: drawHeight }
}

const linearChannel = value => {
  const channel = value / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

/** Choose the higher WCAG contrast using the pixels behind this text region. */
export function getRegionTextTone(pixels) {
  let luminance = 0
  let weight = 0
  let minimum = 1
  let maximum = 0
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const alpha = pixels[index + 3] / 255
    if (!alpha) continue
    const value = 0.2126 * linearChannel(pixels[index]) +
      0.7152 * linearChannel(pixels[index + 1]) + 0.0722 * linearChannel(pixels[index + 2])
    luminance += value * alpha
    weight += alpha
    minimum = Math.min(minimum, value)
    maximum = Math.max(maximum, value)
  }
  if (!weight) return fallbackTextTone
  const average = luminance / weight
  const blackContrast = (average + 0.05) / 0.05
  const whiteContrast = 1.05 / (average + 0.05)
  return tone(blackContrast >= whiteContrast ? 'black' : 'white', maximum - minimum > 0.25 ? 0.24 : 0.12)
}
