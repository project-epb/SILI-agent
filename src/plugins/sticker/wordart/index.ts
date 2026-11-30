import { Context, h } from 'koishi'

import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { BaseSticker } from '../_base'

const DEFAULT_TEXT = '我已经完全学会了设计'
const MAX_LENGTH = 40

export default class WordArt extends BaseSticker {
  constructor(public ctx: Context) {
    super(ctx)

    ctx
      .command('sticker.wordart [text:text]', '我已经完全学会了设计', {
        descriptionForAgents:
          '把一句话做成随机的土味审丑海报：彩虹渐变字、Win98 弹窗、满屏 emoji、乱换字体，不填文字默认「我已经完全学会了设计」',
      })
      .alias('wordart')
      .option('seed', '-s <seed:string>', { hidden: true })
      .action(async ({ options }, text) => {
        text = text?.trim() || DEFAULT_TEXT
        if (Array.from(text).length > MAX_LENGTH)
          return `字太多了，设计大王最多排 ${MAX_LENGTH} 个字`
        return this.shot(text, options?.seed || randomUUID())
      })
  }

  async shot(text: string, seed: string) {
    const url = pathToFileURL(resolve(import.meta.dirname, 'index.html'))
    url.searchParams.set('text', text)
    url.searchParams.set('seed', seed)

    return this.ctx.html
      .shotByUrl(url, '#sticker')
      .then((buf) => h.image(buf, 'image/jpeg'))
      .catch((e) => {
        this.logger.error('[wordart] shot error:', e)
        return `审美溢出：${e.message || e}`
      })
  }
}
