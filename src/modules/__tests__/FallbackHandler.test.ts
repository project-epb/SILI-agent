import { Bot, Context, MessageEncoder, sleep } from '@koishijs/core'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FallbackHandler from '../FallbackHandler'

// koishi 包顶层会拉 loader 等运行时副作用，在 vitest 下加载失败；
// 这里要跑真实的消息派发和发送流程，所以换成不带 loader 的 core。
vi.mock('koishi', () => import('@koishijs/core'))

class FakeEncoder extends MessageEncoder<Context, FakeBot> {
  private text = ''
  async flush() {
    if (!this.text) return
    this.bot.sent.push(this.text)
    this.results.push({ id: String(this.bot.sent.length) })
    this.text = ''
  }
  async visit(element: any) {
    if (element.type === 'text') this.text += element.attrs.content
    else await this.render(element.children)
  }
}

class FakeBot extends Bot<Context> {
  static MessageEncoder = FakeEncoder as any
  sent: string[] = []
  constructor(ctx: Context) {
    super(ctx, {}, 'fake')
    this.selfId = 'bot'
    this.user = { id: 'bot', name: 'bot' }
  }
}

describe('FallbackHandler', () => {
  let app: Context
  let bot: FakeBot
  let fallback: string[]

  beforeEach(async () => {
    app = new Context()
    bot = new FakeBot(app)
    fallback = []
    app.command('ping').action(() => void fallback.push('ping'))
    app
      .command('chat <text:text>')
      .action((_, text) => void fallback.push(`chat:${text}`))
    new FallbackHandler(app, { delayMs: 10, enableLog: false })
    await app.start()
  })

  afterEach(async () => {
    await app.stop()
  })

  const receive = async (text: string) => {
    const session = bot.session({
      type: 'message',
      timestamp: Date.now(),
      user: { id: 'u1', name: 'user' },
      channel: { id: 'c1', type: 0 },
      guild: { id: 'c1' },
      message: { id: 'm1' },
    } as any)
    // 赋值才会解析出 elements，写在 event 里不会。
    session.content = `<at id="bot"/> ${text}`
    bot.dispatch(session)
    await sleep(60)
  }

  it('没人接手的 @ 消息走 chat', async () => {
    await receive('说话')
    expect(fallback).toEqual(['chat:说话'])
  })

  it('只有 @ 时走 ping', async () => {
    await receive('')
    expect(fallback).toEqual(['ping'])
  })

  it.each([
    ['session.send', (s: any) => s.send('答复')],
    ['session.sendQueued', (s: any) => s.sendQueued('答复', 0)],
    [
      'bot.sendMessage 带来源 session',
      (s: any) =>
        s.bot.sendMessage(s.channelId, '答复', undefined, { session: s }),
    ],
  ])('中间件用 %s 答复后不再兜底', async (_name, reply) => {
    app.middleware(async (session) => {
      await reply(session)
    })
    await receive('说话')
    expect(bot.sent).toEqual(['答复'])
    expect(fallback).toEqual([])
  })

  it('中间件直接返回内容时正常发出且不兜底', async () => {
    app.middleware(() => '答复')
    await receive('说话')
    expect(bot.sent).toEqual(['答复'])
    expect(fallback).toEqual([])
  })

  it('与这条消息无关的发送不影响兜底', async () => {
    app.middleware(async (session, next) => {
      await session.bot.sendMessage('c1', '定时播报')
      return next()
    })
    await receive('说话')
    expect(fallback).toEqual(['chat:说话'])
  })
})
