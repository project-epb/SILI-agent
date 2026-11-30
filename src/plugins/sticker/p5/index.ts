import { Context, h } from 'koishi'

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { BaseSticker } from '../_base'

const LIMITS = { title: 20, body: 120, sign: 20 }

/** First line (or the part before `|`) is the title; the rest is the body. */
function splitText(text: string) {
  const m = text.match(/^([^\n|｜]*)[\n|｜]([\s\S]*)$/)
  if (!m) return { title: '', body: text.trim() }
  return { title: m[1].trim(), body: m[2].trim() }
}

export default class P5 extends BaseSticker {
  constructor(public ctx: Context) {
    super(ctx)

    ctx
      .command('sticker.p5 [text:text]', '偷走你的心', {
        descriptionForAgents:
          '生成红黑拼贴风格的「预告信」图片，每个字剪成不同字体的贴纸。第一行（或 | 前）是标题、其余是正文，只给一段就只有正文、标题默认「预告信」；不填默认「你的心 我收下了」；落款默认发送者昵称，-f 可改',
      })
      .alias('预告信')
      .option('from', '-f <name:string> 落款')
      .option('seed', '-s <seed:string>', { hidden: true })
      .action(async ({ session, options }, text) => {
        const { title, body } = splitText(text?.trim() || '')
        const sign = (options?.from ?? session?.username ?? '').trim()
        const fields = { title, body, sign }
        for (const key of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
          if (Array.from(fields[key]).length > LIMITS[key])
            return `预告信写太长了，${{ title: '标题', body: '正文', sign: '落款' }[key]}最多 ${LIMITS[key]} 个字`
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
