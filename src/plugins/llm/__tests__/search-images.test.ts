import { describe, expect, it, vi } from 'vitest'

import {
  type ImageSearchResult,
  buildSearchImagesHandler,
} from '../tools/search-images'
import { turnImages } from '../utils/inbound-images'

const hex = (c: string) => c.repeat(12)
const ref = (id: string) => ({
  id,
  sha1: id.padEnd(40, '0'),
  type: 'image/webp',
  width: 1,
  height: 1,
})

const hit = (n: number): ImageSearchResult => ({
  title: `t${n}`,
  pageUrl: `https://page/${n}`,
  imageUrl: `https://img/${n}`,
  content: '',
})

/** Images are named after the last character of their URL; `https://img/x` cannot be downloaded. */
function setup(results: ImageSearchResult[]) {
  const searchImages = vi.fn(async () => results)
  const tool = buildSearchImagesHandler({ searchImages })
  const source = new Uint8Array([7])
  const html = vi.fn(async (_body: string) => new TextEncoder().encode('S'))
  const ctx = {
    get: () => ({ html }),
    http: {
      file: async (url: string) => {
        if (url.endsWith('x')) throw new Error('404')
        return {
          data: new TextEncoder().encode(url.slice(-1)).buffer,
          type: 'image/png',
        }
      },
    },
    llm: {
      images: {
        get: async (id: string) => (id === hex('a') ? ref(id) : undefined),
        urlOf: () => undefined,
        read: async (id: string) => ({
          ref: ref(id),
          bytes: source,
          type: 'image/webp',
        }),
        put: async (bytes: Uint8Array) =>
          ref(hex(new TextDecoder().decode(bytes))),
      },
      imageRefs: { register: async () => 'beef' },
    },
  }
  const turnState = {}
  const call = (args: any, iteration = 1) =>
    tool.execute(args, {
      ctx,
      turnState,
      logger: { warn() {} },
      iteration,
    } as any) as Promise<any>
  return { searchImages, call, turnState, source, html }
}

describe('search_images', () => {
  it('searches only by an image from this conversation, and sends its bytes', async () => {
    const { searchImages, call, turnState, source } = setup([hit(1)])
    expect((await call({ image: 'http://169.254.169.254/' })).content).toMatch(
      /^Error/
    )
    expect(searchImages).not.toHaveBeenCalled()
    turnImages(turnState).known.add(hex('a'))
    await call({ image: hex('a'), query: 'q', max_results: 5 })
    expect(searchImages).toHaveBeenCalledWith({
      query: 'q',
      image: source,
      maxResults: 5,
    })
  })

  it('does not spend a search on an image that is gone', async () => {
    const { searchImages, call, turnState } = setup([hit(1)])
    turnImages(turnState).known.add(hex('b'))
    expect((await call({ image: hex('b') })).content).toContain('expired')
    expect(searchImages).not.toHaveBeenCalled()
  })

  it('numbers the sheet as the text does when an image fails, with the original first', async () => {
    const { call, turnState, html } = setup([
      hit(1),
      { ...hit(2), imageUrl: 'https://img/x' },
      hit(3),
    ])
    turnImages(turnState).known.add(hex('a'))
    const out = await call({ image: hex('a') })
    const labels = [...html.mock.calls[0][0].matchAll(/>([^<>]+)<\/b>/g)]
    expect(labels.map((m) => m[1])).toEqual(['原图', '1', '3'])
    expect(out.content).toMatch(/## 3\. t3\n图片：<image id="333333333333"/)
  })

  it('counts the sheet as one image, and leaves its images viewable', async () => {
    const { call, turnState } = setup([1, 2, 3, 4, 5].map(hit))
    const out = await call({ query: 'q' })
    expect(out.images).toEqual([hex('S')])
    const state = turnImages(turnState)
    expect(state.viewed).toBe(1)
    expect(state.known.has(hex('5'))).toBe(true)
    expect(state.seen.has(hex('5'))).toBe(false)
  })

  it('still lists the results when the sheet cannot be drawn', async () => {
    const { call, html } = setup([hit(1)])
    html.mockRejectedValue(new Error('no browser'))
    const out = await call({ query: 'q' })
    expect(out.images).toEqual([])
    expect(out.content).toContain('https://page/1')
  })

  it('stops after the per-turn limit', async () => {
    const { searchImages, call } = setup([hit(1)])
    for (let i = 0; i < 3; i++) await call({ query: 'q' }, i)
    expect(searchImages).toHaveBeenCalledTimes(2)
  })
})
