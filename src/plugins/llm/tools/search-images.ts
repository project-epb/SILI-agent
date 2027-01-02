import type { ToolDefinition } from '../providers/_base'
import { type SheetCell, contactSheetHtml } from '../services/contact-sheet'
import { type ImageRef, imageTag } from '../services/image-store'
import { turnImages } from '../utils/inbound-images'
import type { ToolContext, ToolHandler, ToolResult } from './types'
import {
  IMAGE_EXPIRED,
  VIEW_IMAGES_PER_BATCH,
  VIEW_IMAGES_PER_TURN,
  loadImage,
  normalizeImageArg,
} from './view-image'

export const IMAGE_SEARCHES_PER_TURN = 2
const DEFAULT_RESULTS = 8
const MAX_RESULTS = 12
/** A page's summary runs to 800 characters; its opening is enough to tell what the page is. */
const SUMMARY_CHARS = 160

export const SEARCH_IMAGES_TOOL: ToolDefinition = {
  name: 'search_images',
  description: `搜图，query 和 image 至少给一个。只给 query：按文字找图。给 image：以图搜图，找它的出处和相似图，query 作补充。结果附一张对照图，把搜到的图缩小拼在一起，格子上的序号对应结果编号。每轮最多 ${IMAGE_SEARCHES_PER_TURN} 次。`,
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '要找什么图，关键词或一句话' },
      image: {
        type: 'string',
        description:
          '`<image id="…"/>` 的 id，或 `<img src="…"/>` 的 URL（原样复制）',
      },
      max_results: {
        type: 'integer',
        description: `返回几张，1-${MAX_RESULTS}，默认 ${DEFAULT_RESULTS}`,
        minimum: 1,
        maximum: MAX_RESULTS,
      },
    },
    additionalProperties: false,
  },
}

export interface ImageSearchInput {
  query?: string
  /** Bytes of the picture to search by. */
  image?: Uint8Array
  maxResults: number
}

export interface ImageSearchResult {
  title: string
  /** The page the image is on. */
  pageUrl: string
  imageUrl?: string
  alt?: string
  siteName?: string
  content: string
}

export interface ImageSearchClient {
  searchImages(input: ImageSearchInput): Promise<ImageSearchResult[]>
}

/** QQ takes no larger image, and one that fails to upload fails the whole message. */
const MAX_SENDABLE_BYTES = 10 * 1024 * 1024

const CALLS_KEY = 'imageSearchCalls'

/**
 * Found images are downloaded here and named by short ids: their links are
 * 360 characters of signature, which a model would pay for and miscopy. The
 * `<image id>` is for looking, the `[koishi:img ref]` for sending; the latter
 * keeps the original bytes, so a GIF stays animated.
 */
async function storeFound(url: string, { ctx, logger }: ToolContext) {
  try {
    const { data, type } = await ctx.http.file(url)
    const bytes = new Uint8Array(data)
    const image = await ctx.llm.images.put(bytes)
    const ref =
      type?.startsWith('image/') && bytes.length <= MAX_SENDABLE_BYTES
        ? await ctx.llm.imageRefs.register(
            `data:${type.split(';')[0]};base64,${Buffer.from(bytes).toString('base64')}`
          )
        : undefined
    return { image, ref }
  } catch (e) {
    logger.warn('[search_images] fetch failed: %s', (e as Error)?.message ?? e)
  }
}

/**
 * One image of everything found, for the model to compare at a glance; the
 * picture searched by goes first. Undefined without a browser to draw it.
 */
async function drawSheet(
  found: ({ image: ImageRef } | undefined)[],
  source: string | undefined,
  { ctx, logger }: ToolContext
): Promise<ImageRef | undefined> {
  const html = ctx.get('html')
  const cells: SheetCell[] = []
  const add = async (label: string, id: string, reference = false) => {
    const stored = await ctx.llm.images.read(id)
    if (stored)
      cells.push({ label, type: stored.type, bytes: stored.bytes, reference })
  }
  if (source) await add('原图', source, true)
  for (const [i, got] of found.entries())
    if (got) await add(String(i + 1), got.image.id)
  if (!html || !found.some(Boolean)) return
  try {
    const shot = await html.html(contactSheetHtml(cells), '#sheet', {
      type: 'png',
    })
    return shot && (await ctx.llm.images.put(new Uint8Array(shot)))
  } catch (e) {
    logger.warn(
      '[search_images] contact sheet failed: %s',
      (e as Error)?.message ?? e
    )
  }
}

export function buildSearchImagesHandler(
  client: ImageSearchClient
): ToolHandler {
  return {
    definition: SEARCH_IMAGES_TOOL,
    async execute(args, toolCtx): Promise<ToolResult> {
      const { ctx, turnState, logger, iteration = 0 } = toolCtx
      const query = typeof args?.query === 'string' ? args.query.trim() : ''
      const wanted = args?.image ? normalizeImageArg(args.image) : ''
      if (!query && !wanted)
        return { content: 'Error: give "query", "image", or both.' }
      const max = args?.max_results ?? DEFAULT_RESULTS
      if (!Number.isInteger(max) || max < 1 || max > MAX_RESULTS)
        return {
          content: `Error: max_results must be an integer from 1 to ${MAX_RESULTS}.`,
        }

      const state = turnImages(turnState)
      if (wanted && !state.known.has(wanted))
        return {
          content: `Error: not an image id or image URL from this conversation: ${wanted}`,
        }
      const calls = (turnState[CALLS_KEY] as number | undefined) ?? 0
      if (calls >= IMAGE_SEARCHES_PER_TURN)
        return {
          content: `Error: search_images 这一轮已经用了 ${calls} 次（上限 ${IMAGE_SEARCHES_PER_TURN}）。用已有的结果回答，没找到就如实说。`,
        }

      let source: ImageRef | undefined
      let image: Uint8Array | undefined
      if (wanted) {
        try {
          source = await loadImage(ctx.llm.images, wanted)
          image = source && (await ctx.llm.images.read(source.id))?.bytes
        } catch (e) {
          logger.warn(
            '[search_images] source fetch failed: %s',
            (e as Error)?.message ?? e
          )
        }
        if (!image) return { content: `Error: ${wanted}: ${IMAGE_EXPIRED}` }
      }

      turnState[CALLS_KEY] = calls + 1
      let results: ImageSearchResult[]
      try {
        results = await client.searchImages({
          query: query || undefined,
          image,
          maxResults: max,
        })
      } catch (e) {
        return {
          content: `Error: image search failed: ${(e as Error)?.message || String(e)}`,
        }
      }
      if (!results.length) return { content: '(没有搜到图片)' }

      const found = await Promise.all(
        results.map((r) =>
          r.imageUrl ? storeFound(r.imageUrl, toolCtx) : undefined
        )
      )

      if (state.batch.iteration !== iteration)
        state.batch = { iteration, count: 0 }
      const room =
        state.batch.count < VIEW_IMAGES_PER_BATCH &&
        state.viewed < VIEW_IMAGES_PER_TURN
      const sheet = room
        ? await drawSheet(found, source?.id, toolCtx)
        : undefined
      if (sheet) {
        // Only the sheet was seen: an image in it can still be viewed in full.
        state.known.add(sheet.id)
        state.seen.add(sheet.id)
        state.batch.count++
        state.viewed++
      }

      const lines = [
        image ? '# 以图搜图结果' : `# 搜图结果："${query}"`,
        sheet
          ? `对照图：${imageTag(sheet)}，附在下方，格子上的序号就是结果编号${image ? '，红框是原图' : ''}。看不清的用 view_image 看那一张。`
          : '这次没有附对照图，要看画面请用 view_image。',
      ]
      if (image)
        lines.push(
          '搜不到原图时，这里列的也会是长得像的别的图。逐张和原图对比画面，是同一幅才能用它说出处；都不是就是没找到原图。页面讲的也未必是它配的这张图，几条说法对得上才可信。'
        )
      results.forEach((r, i) => {
        lines.push('', `## ${i + 1}. ${r.title.trim() || '(无标题)'}`)
        const got = found[i]
        if (got) {
          state.known.add(got.image.id)
          lines.push(`图片：${imageTag(got.image)}`)
          if (got.ref) lines.push(`发送：[koishi:img ref="${got.ref}"]`)
        } else lines.push('图片：没能下载')
        lines.push(
          `来源页：${r.pageUrl}${r.siteName ? `（${r.siteName}）` : ''}`
        )
        if (r.alt) lines.push(`图片说明：${r.alt}`)
        const text = r.content.replace(/\s+/g, ' ').trim()
        if (text)
          lines.push(
            `页面摘要：${text.length > SUMMARY_CHARS ? `${text.slice(0, SUMMARY_CHARS)}…` : text}`
          )
      })
      return { content: lines.join('\n'), images: sheet ? [sheet.id] : [] }
    },
  }
}
