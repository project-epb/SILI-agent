import type { ToolDefinition } from '../providers/_base'
import { type ImageRef, type ImageStore, imageTag } from '../services/image-store'
import { decodeUrl, turnImages } from '../utils/inbound-images'
import type { ToolHandler, ToolResult } from './types'

/** Images attached per tool batch, however many view_image calls it holds. */
export const VIEW_IMAGES_PER_BATCH = 4
export const VIEW_IMAGES_PER_TURN = 8

export const VIEW_IMAGE_TOOL: ToolDefinition = {
  name: 'view_image',
  description: `查看图片。images 每项是 \`<image id="…"/>\` 的 id，或 \`<img src="…"/>\` 的 URL（原样复制）。同一批调用合计最多附 ${VIEW_IMAGES_PER_BATCH} 张，每轮最多 ${VIEW_IMAGES_PER_TURN} 张。`,
  parameters: {
    type: 'object',
    properties: {
      images: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        maxItems: VIEW_IMAGES_PER_BATCH,
      },
    },
    required: ['images'],
    additionalProperties: false,
  },
}

export const IMAGE_EXPIRED = 'expired: the image can no longer be downloaded'

/** An image argument as `TurnImages.known` holds it: an id, or a decoded URL. */
export function normalizeImageArg(arg: unknown): string {
  const s = String(arg).trim()
  return /^https?:/.test(s) ? decodeUrl(s) : s
}

/** The stored image behind an id or URL, downloaded only if it is not stored already. */
export async function loadImage(store: ImageStore, item: string): Promise<ImageRef | undefined> {
  const isUrl = /^https?:/.test(item)
  const stored = isUrl ? undefined : await store.get(item)
  if (stored) return stored
  const url = isUrl ? item : store.urlOf(item)
  return url ? store.fetch(url) : undefined
}

export const viewImageHandler: ToolHandler = {
  definition: VIEW_IMAGE_TOOL,
  async execute(args, { ctx, turnState, logger, iteration = 0 }): Promise<ToolResult> {
    const wanted = [
      ...new Set(
        (Array.isArray(args?.images) ? args.images : [])
          .map(normalizeImageArg)
      ),
    ] as string[]
    if (!wanted.length) return { content: 'Error: images is empty.' }
    const state = turnImages(turnState)
    const unknown = wanted.filter((s) => !state.known.has(s))
    if (unknown.length)
      return { content: `Error: not an image id or image URL from this conversation: ${unknown.join(', ')}` }
    if (state.batch.iteration !== iteration) state.batch = { iteration, count: 0 }

    const store = ctx.llm.images
    const lines: string[] = []
    const ids: string[] = []
    for (const item of wanted) {
      const isUrl = /^https?:/.test(item)
      const hinted = isUrl ? store.idOfUrl(item) : item
      if (hinted && state.seen.has(hinted)) {
        lines.push(`${item}: already viewed earlier in this conversation; see above`)
        continue
      }
      if (state.batch.count >= VIEW_IMAGES_PER_BATCH || state.viewed >= VIEW_IMAGES_PER_TURN) {
        const cap = state.viewed >= VIEW_IMAGES_PER_TURN
          ? `${VIEW_IMAGES_PER_TURN} per turn`
          : `${VIEW_IMAGES_PER_BATCH} per batch of calls; view it in a later step`
        lines.push(`${item}: not attached, limit is ${cap}`)
        continue
      }
      let id: string | undefined
      try {
        id = (await loadImage(store, item))?.id
      } catch (e) {
        logger.warn('[view_image] fetch failed: %s', (e as Error)?.message ?? e)
      }
      if (!id) {
        lines.push(`${item}: ${IMAGE_EXPIRED}`)
        continue
      }
      const ref = await store.get(id)
      state.known.add(id)
      state.seen.add(id)
      state.batch.count++
      state.viewed++
      ids.push(id)
      lines.push(`${item}: ${ref ? imageTag(ref) : `<image id="${id}"/>`} attached below`)
    }
    return { content: lines.join('\n'), images: ids }
  },
}
