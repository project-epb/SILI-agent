import { Context, h } from 'koishi'

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { BaseSticker } from '../_base'

const LIMITS = { subtitle: 30, title: 20, body: 160, sign: 20 }

/**
 * Sections are separated by newlines or `|`: one section is the body; two are
 * title + body; three or more are subtitle + title + body (rest kept as lines).
 */
function splitText(text: string) {
  const parts = text.split(/\n|\||｜/).map((x) => x.trim()).filter(Boolean)
  if (parts.length <= 1) return { subtitle: '', title: '', body: parts[0] || '' }
  if (parts.length === 2) return { subtitle: '', title: parts[0], body: parts[1] }
  return { subtitle: parts[0], title: parts[1], body: parts.slice(2).join('\n') }
}

export default class P5 extends BaseSticker {
  constructor(public ctx: Context) {
    super(ctx)

    ctx
      .command('sticker.p5 [text:text]', '偷走你的心', {
        descriptionForAgents:
          '生成 P5 风格的「预告信」图片：红黑同心圆背景，每个字剪成黑白灰剪贴字。用换行或 | 分段：一段=正文；两段=标题|正文；三段及以上=副标题|标题|正文（后续段落各成一行）。标题默认「预告信」，正文默认「你的心 我收下了」，落款默认发送者昵称，-f 可改',
      })
      .alias('预告信')
      .option('from', '-f <name:string> 落款')
      .option('seed', '-s <seed:string>', { hidden: true })
      .action(async ({ session, options }, text) => {
        const { subtitle, title, body } = splitText(text?.trim() || '')
        const sign = (options?.from ?? session?.username ?? '').trim()
        const fields = { subtitle, title, body, sign }
        for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
          if (Array.from(fields[key]).length > LIMITS[key])
            return `预告信写太长了，${{ subtitle: '副标题', title: '标题', body: '正文', sign: '落款' }[key]}最多 ${LIMITS[key]} 个字`
        }
        return this.shot(fields, options?.seed || randomUUID())
      })
  }

  async shot(fields: Record<string, string>, seed: string) {
    const url = pathToFileURL(resolve(import.meta.dirname, 'index.html'))
    for (const [k, v] of Object.entries(fields)) if (v) url.searchParams.set(k, v)
    url.searchParams.set('seed', seed)

    return this.ctx.html
      .shotByUrl(url, '#sticker')
      .then((buf) => h.image(buf, 'image/jpeg'))
      .catch((e) => {
        this.logger.error('[p5] shot error:', e)
        return `预告信被截获了：${e.message || e}`
      })
  }
}
