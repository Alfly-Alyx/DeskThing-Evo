import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ColorExtractor } from '../../../src/main/services/music/ColorExtractor'

const { readFile, stats, sharp, logError } = vi.hoisted(() => ({
  readFile: vi.fn(),
  stats: vi.fn(),
  sharp: vi.fn(),
  logError: vi.fn()
}))

vi.mock('node:fs', () => ({ promises: { readFile } }))
vi.mock('sharp', () => ({ default: sharp }))
vi.mock('electron', () => ({ app: { getPath: () => 'C:\\test-profile' } }))
vi.mock('@server/utils/logger', () => ({ default: { error: logError } }))

const artwork = (index: number): string =>
  `/resource/image/audio/local-0123456789abcdef-${index.toString(16).padStart(12, '0')}.png`

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: Error) => void
} {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.clearAllMocks()
  readFile.mockReset().mockResolvedValue(Buffer.from('cover'))
  stats.mockReset().mockResolvedValue({ dominant: { r: 30, g: 60, b: 90 } })
  sharp.mockReset().mockImplementation(() => ({ stats }))
})

describe('ColorExtractor immutable local artwork', () => {
  it('shares a concurrent extraction and reuses its completed color on later music ticks', async () => {
    const image = deferred<Buffer>()
    readFile.mockReturnValueOnce(image.promise)
    const extractor = new ColorExtractor()
    const first = extractor.extractFromImage(artwork(1))
    const second = extractor.extractFromImage(artwork(1))
    expect(readFile).toHaveBeenCalledTimes(1)
    image.resolve(Buffer.from('same cover'))
    const colors = await Promise.all([first, second])
    expect(colors[0]).toMatchObject({ hex: '#1e3c5a', value: [30, 60, 90], isDark: true })
    expect(colors[1]).toEqual(colors[0])
    expect(await extractor.extractFromImage(artwork(1))).toEqual(colors[0])
    expect(readFile).toHaveBeenCalledTimes(1)
    expect(sharp).toHaveBeenCalledTimes(1)
    expect(stats).toHaveBeenCalledTimes(1)
  })

  it('extracts a new color when the image content hash changes for the same track', async () => {
    stats.mockResolvedValueOnce({ dominant: { r: 255, g: 0, b: 0 } })
      .mockResolvedValueOnce({ dominant: { r: 0, g: 255, b: 0 } })
    const extractor = new ColorExtractor()
    expect((await extractor.extractFromImage(artwork(1))).hex).toBe('#ff0000')
    expect((await extractor.extractFromImage(artwork(2))).hex).toBe('#00ff00')
    expect((await extractor.extractFromImage(artwork(1))).hex).toBe('#ff0000')
    expect(stats).toHaveBeenCalledTimes(2)
  })

  it.each(['read', 'decode'])('retries after a temporary %s failure instead of caching the default', async (failure) => {
    if (failure === 'read') readFile.mockRejectedValueOnce(new Error('not ready'))
    else stats.mockRejectedValueOnce(new Error('not ready'))
    const extractor = new ColorExtractor()
    const failed = await Promise.all([
      extractor.extractFromImage(artwork(1)),
      extractor.extractFromImage(artwork(1))
    ])
    expect(failed[0]).toMatchObject({ hex: '#000000', error: 'not ready' })
    expect(failed[1]).toEqual(failed[0])
    expect(logError).toHaveBeenCalledTimes(1)
    expect((await extractor.extractFromImage(artwork(1))).hex).toBe('#1e3c5a')
    expect(readFile).toHaveBeenCalledTimes(2)
  })

  it('bounds completed colors at 32 and keeps a recently used cover', async () => {
    const extractor = new ColorExtractor()
    for (let index = 0; index < 32; index++) await extractor.extractFromImage(artwork(index))
    await extractor.extractFromImage(artwork(0))
    await extractor.extractFromImage(artwork(32))
    await extractor.extractFromImage(artwork(0))
    expect(readFile).toHaveBeenCalledTimes(33)
    await extractor.extractFromImage(artwork(1))
    expect(readFile).toHaveBeenCalledTimes(34)
  })

  it('bounds pending entries too, and an evicted failure cannot remove the newer request', async () => {
    const oldImage = deferred<Buffer>()
    const newImage = deferred<Buffer>()
    readFile.mockReturnValueOnce(oldImage.promise)
    const extractor = new ColorExtractor()
    const oldResult = extractor.extractFromImage(artwork(0))
    for (let index = 1; index <= 32; index++) await extractor.extractFromImage(artwork(index))
    readFile.mockReturnValueOnce(newImage.promise)
    const replacement = extractor.extractFromImage(artwork(0))
    oldImage.reject(new Error('old read failed'))
    expect((await oldResult).error).toBe('old read failed')
    const sameReplacement = extractor.extractFromImage(artwork(0))
    expect(readFile).toHaveBeenCalledTimes(34)
    newImage.resolve(Buffer.from('new read'))
    const [first, second] = await Promise.all([replacement, sameReplacement])
    expect(first).toEqual(second)
    expect(first.error).toBeUndefined()
  })

  it.each([
    '/resource/image/audio/local-0123456789abcdef.png',
    '/resource/image/audio/local-0123456789abcdef-12345678901.png',
    '/resource/image/audio/local-0123456789abcdef-1234567890123.png',
    '/resource/image/audio/local-0123456789abcdef-123456789abc.png?changed=1',
    '/resource/image/another-app/local-0123456789abcdef-123456789abc.png',
    '/resource/image/audio/cover.png',
    '/resource/thumbnail/cover',
    'file:///C:/music/cover.png'
  ])('does not cache a mutable or differently formed local URL: %s', async (url) => {
    stats.mockResolvedValueOnce({ dominant: { r: 255, g: 0, b: 0 } })
      .mockResolvedValueOnce({ dominant: { r: 0, g: 255, b: 0 } })
    const extractor = new ColorExtractor()
    expect((await extractor.extractFromImage(url)).hex).toBe('#ff0000')
    expect((await extractor.extractFromImage(url)).hex).toBe('#00ff00')
    expect(readFile).toHaveBeenCalledTimes(2)
    expect(stats).toHaveBeenCalledTimes(2)
  })

  it('keeps arbitrary remote URLs uncached without accessing the network in this test', async () => {
    const fetchImage = vi.fn().mockResolvedValue({ arrayBuffer: async () => new ArrayBuffer(4) })
    vi.stubGlobal('fetch', fetchImage)
    try {
      const extractor = new ColorExtractor()
      await extractor.extractFromImage('https://example.invalid/cover.png')
      await extractor.extractFromImage('https://example.invalid/cover.png')
      expect(fetchImage).toHaveBeenCalledTimes(2)
      expect(stats).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
