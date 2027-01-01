import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PluginRepeater, { type Config, type RepeatState } from '../repeater'

// koishi 包顶层会拉 loader 等运行时副作用，在 vitest 下加载失败；
// 测试只需要 BasePlugin 用到的 snakeCase + plugin 自身用到的 Random.pick，
// 其他全 stub 掉即可。
vi.mock('koishi', () => {
  const snakeCase = (s: string) =>
    s.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
  return {
    Context: class {},
    Logger: class {},
    snakeCase,
    Time: { second: 1000, minute: 60_000 },
    Random: {
      // 测试里通过控制 Math.random 已经能覆盖概率分支；这里固定取首元素，
      // 让 pickText 的结果可预测。
      pick: <T>(arr: readonly T[]): T => arr[0],
    },
  }
})

type MiddlewareFn = (
  session: any,
  next: () => Promise<void>
) => Promise<void> | void

function makeMockCtx() {
  const middlewares: MiddlewareFn[] = []
  const ctx: any = {
    logger: () => ({
      info: () => {},
      warn: () => {},
      error: () => {},
      success: () => {},
      debug: () => {},
    }),
    setTimeout: (fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms)
      return () => clearTimeout(timer)
    },
    middleware: (fn: MiddlewareFn) => {
      middlewares.push(fn)
      return () => {}
    },
  }
  return { ctx, middlewares }
}

interface SessionInit {
  content: string
  userId: string
  selfId?: string
  channelId?: string
  platform?: string
}

function makeSession(init: SessionInit) {
  const sent: any[] = []
  const session: any = {
    platform: init.platform ?? 'test',
    selfId: init.selfId ?? 'bot',
    channelId: init.channelId ?? 'ch1',
    userId: init.userId,
    content: init.content,
    elements: [],
    send: async (msg: any) => {
      sent.push(msg)
    },
  }
  return { session, sent }
}

async function fire(mw: MiddlewareFn, session: any): Promise<void> {
  await mw(session, () => Promise.resolve())
}

/** Run a sequence of (content, userId) through the middleware, returning all
 *  messages bot tried to send. Channel/platform are fixed for the run. */
async function runChain(
  mw: MiddlewareFn,
  events: Array<[content: string, userId: string]>
): Promise<any[]> {
  const all: any[] = []
  for (const [content, userId] of events) {
    const { session, sent } = makeSession({ content, userId })
    await fire(mw, session)
    all.push(...sent)
  }
  return all
}

function setup(config: Config = {}): {
  mw: MiddlewareFn
  plugin: PluginRepeater
} {
  const { ctx, middlewares } = makeMockCtx()
  const plugin = new PluginRepeater(ctx, config)
  return { mw: middlewares[0], plugin }
}

describe('PluginRepeater', () => {
  let randomSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // 默认必中（Math.random < prob 时命中，0 一定 < 任何 prob>0）
    randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0)
  })

  afterEach(() => {
    randomSpy.mockRestore()
  })

  describe('守卫', () => {
    it('< 3 条同内容时不进入决策', async () => {
      const { mw } = setup()
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
      ])
      expect(sent).toEqual([])
    })

    it('repeatStartAt 为 4 时第 3 条仍不跟读', async () => {
      const { mw } = setup()
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
      ])
      expect(sent).toEqual([])
    })
  })

  it('isolates repeat chains by bot in the same channel', async () => {
    const { mw } = setup()
    await runChain(mw, [
      ['草', 'A'],
      ['草', 'B'],
      ['草', 'C'],
    ])

    const other = makeSession({ content: '草', userId: 'D', selfId: 'other' })
    await fire(mw, other.session)
    expect(other.sent).toEqual([])

    const original = makeSession({ content: '草', userId: 'D' })
    await fire(mw, original.session)
    expect(original.sent).toEqual(['草'])
  })

  it('breaks a text chain when a message contains an image', async () => {
    const { mw } = setup()
    await runChain(mw, [
      ['草', 'A'],
      ['草', 'B'],
      ['草', 'C'],
    ])
    const image = makeSession({ content: '草', userId: 'D' })
    image.session.elements = [{ type: 'img' }]
    await fire(mw, image.session)
    expect(image.sent).toEqual([])
    expect(await runChain(mw, [['草', 'E']])).toEqual([])
  })

  describe('跟读分支', () => {
    it('达到 repeatStartAt 且概率命中 → 发原 content 一次', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup()
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'],
      ])
      expect(sent).toEqual(['草'])
    })

    it('概率不命中 → 不发，下一条仍可尝试', async () => {
      randomSpy.mockReturnValue(0.99) // 必不中
      const { mw } = setup()
      const sent4 = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'],
      ])
      expect(sent4).toEqual([])

      // 第 5 条切回必中：仍然能补跟读（!repeatTriggered）
      randomSpy.mockReturnValue(0)
      const { session, sent } = makeSession({ content: '草', userId: 'E' })
      await fire(mw, session)
      expect(sent).toEqual(['草'])
    })

    it('一段链内只跟读一次（4-5 都命中也只发一条）', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup()
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'], // 跟读
        ['草', 'E'], // times=5
      ])
      expect(sent).toEqual(['草'])
    })
  })

  describe('冷场分支', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())

    /** Send `count` repeats `gap` ms apart; returns an array later replies are added to. */
    async function flood(
      mw: MiddlewareFn,
      count: number,
      gap: number,
      content = '草'
    ): Promise<any[]> {
      const all: any[] = []
      for (let i = 0; i < count; i++) {
        const { session } = makeSession({ content, userId: `U${i}` })
        session.send = async (msg: any) => void all.push(msg)
        await fire(mw, session)
        await vi.advanceTimersByTimeAsync(gap)
      }
      return all
    }

    const config: Config = {
      cooldownTexts: ['QUIET'],
      cooldownStartAt: 10,
      cooldownDelay: 15_000,
    }

    it('刷得再多，只要没停下来就不接话', async () => {
      const { mw } = setup(config)
      expect(await flood(mw, 40, 1000)).toEqual(['草'])
    })

    it('冷场后接话，一段只接一次', async () => {
      const { mw } = setup(config)
      const sent = await flood(mw, 20, 1000)
      await vi.advanceTimersByTimeAsync(13_000)
      expect(sent).toEqual(['草'])
      await vi.advanceTimersByTimeAsync(1000)
      expect(sent).toEqual(['草', 'QUIET'])

      const more = await flood(mw, 10, 1000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(more).toEqual([])
    })

    it('不够 cooldownStartAt 条时，冷场也不接话', async () => {
      const { mw } = setup(config)
      const sent = await flood(mw, 9, 1000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sent).toEqual(['草'])
    })

    it('有人换了话题就不再接话', async () => {
      const { mw } = setup(config)
      const sent = await flood(mw, 20, 1000)
      await runChain(mw, [['吃了吗', 'X']])
      await vi.advanceTimersByTimeAsync(60_000)
      expect(sent).toEqual(['草'])
    })

    it('新消息还在下游处理时，倒计时已经取消', async () => {
      const { mw } = setup(config)
      const sent = await flood(mw, 20, 1000)
      const { session } = makeSession({ content: '问个问题', userId: 'X' })
      const pending = mw(
        session,
        () => new Promise<void>((resolve) => setTimeout(resolve, 30_000))
      )
      await vi.advanceTimersByTimeAsync(30_000)
      await pending
      expect(sent).toEqual(['草'])
    })

    it('复读停了很久才有人说话，不质询', async () => {
      const { mw } = setup({ queryTexts: ['QUERY'], queryWithin: 60_000 })
      await flood(mw, 5, 1000)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(await runChain(mw, [['早', 'X']])).toEqual([])
    })
  })

  describe('质询分支', () => {
    it('跟读后内容变化 + 命中 → 发质询语', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({
        queryTexts: [
          (_state: RepeatState, breaker) => `query@${breaker.userId}`,
        ],
      })
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'], // 跟读
        ['别复读了', 'E'], // 内容变化 → 质询
      ])
      expect(sent).toEqual(['草', 'query@E'])
    })

    it('未跟读时内容变化不质询', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({ queryTexts: ['QUERY'] })
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'], // times=3，但还没到 repeatStartAt=4
        ['别', 'D'], // 内容变化，state.repeatTriggered=false → 不质询
      ])
      expect(sent).toEqual([])
    })

    it('每段最多一次质询：不命中也消费机会', async () => {
      const { mw } = setup({ queryTexts: ['QUERY'] })

      // 跟读
      randomSpy.mockReturnValue(0)
      await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'],
      ])

      // 第一次内容变化，质询概率不中
      randomSpy.mockReturnValue(0.99)
      const { session: s1, sent: c1 } = makeSession({
        content: '别',
        userId: 'E',
      })
      await fire(mw, s1)
      expect(c1).toEqual([])

      // 第二次内容变化，即便概率必中也不再质询（新链 R=false）
      randomSpy.mockReturnValue(0)
      const { session: s2, sent: c2 } = makeSession({
        content: '哦',
        userId: 'F',
      })
      await fire(mw, s2)
      expect(c2).toEqual([])
    })
  })

  describe('内置语料守卫', () => {
    it('用户复读 bot 冷场语 → 不跟读', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({ cooldownTexts: ['STOP'] })
      const sent = await runChain(mw, [
        ['STOP', 'A'],
        ['STOP', 'B'],
        ['STOP', 'C'],
        ['STOP', 'D'],
      ])
      expect(sent).toEqual([])
    })

    it('static queryTexts 也被守卫覆盖', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({ queryTexts: ['QFIXED'] })
      const sent = await runChain(mw, [
        ['QFIXED', 'A'],
        ['QFIXED', 'B'],
        ['QFIXED', 'C'],
        ['QFIXED', 'D'],
      ])
      expect(sent).toEqual([])
    })

    it('用户模仿冷场语后真的"草"复读：state 链照常被打断/重建', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({ cooldownTexts: ['STOP'] })
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'], // state {草, times=3, R=F}
        ['STOP', 'D'], // 内容变化，R=F 不质询；新 state {STOP, 1, matched=T}
        ['STOP', 'E'], // {STOP, 2}
        ['STOP', 'F'], // {STOP, 3}
        ['STOP', 'G'], // {STOP, 4} 命中跟读条件但 matchedBuiltinText=true → noop
        ['草', 'H'], // 内容变化，新链 {草, 1, matched=F}
      ])
      // bot 全程没发任何东西
      expect(sent).toEqual([])
    })

    it('disableBuiltinTextGuard=true 关掉守卫', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup({
        cooldownTexts: ['STOP'],
        disableBuiltinTextGuard: true,
      })
      const sent = await runChain(mw, [
        ['STOP', 'A'],
        ['STOP', 'B'],
        ['STOP', 'C'],
        ['STOP', 'D'],
      ])
      expect(sent).toEqual(['STOP']) // 跟读了
    })
  })

  describe('配置 clamp', () => {
    it('repeatStartAt < 3 自动夹到 3', () => {
      const { plugin } = setup({ repeatStartAt: 1 })
      expect(plugin.config.repeatStartAt).toBe(3)
    })
  })

  describe('概率函数 escape hatch', () => {
    it('computeRepeatProb 覆盖默认曲线', async () => {
      randomSpy.mockReturnValue(0.5)
      const calls: number[] = []
      const { mw } = setup({
        computeRepeatProb: (state) => {
          calls.push(state.times)
          return state.times >= 5 ? 1 : 0 // 第 5 条强制必中
        },
      })
      const sent = await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'], // times=4，prob=0 不中
        ['草', 'E'], // times=5，prob=1 必中
      ])
      expect(sent).toEqual(['草'])
      expect(calls).toEqual([4, 5])
    })

    it('computeQueryProb 拿到 breaker session', async () => {
      randomSpy.mockReturnValue(0)
      const seen: { times: number; breakerId: string }[] = []
      const { mw } = setup({
        queryTexts: ['Q'],
        computeQueryProb: (state, breaker) => {
          seen.push({ times: state.times, breakerId: breaker.userId })
          return 1
        },
      })
      await runChain(mw, [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
        ['草', 'D'], // 跟读
        ['别', 'E'], // 触发 query
      ])
      expect(seen).toEqual([{ times: 4, breakerId: 'E' }])
    })
  })

  describe('多 channel 隔离', () => {
    it('不同 channelId 状态独立', async () => {
      randomSpy.mockReturnValue(0)
      const { mw } = setup()
      const fireOn = async (
        ch: string,
        events: Array<[string, string]>
      ): Promise<any[]> => {
        const all: any[] = []
        for (const [content, userId] of events) {
          const { session, sent } = makeSession({
            content,
            userId,
            channelId: ch,
          })
          await fire(mw, session)
          all.push(...sent)
        }
        return all
      }

      const ch1 = await fireOn('CH1', [
        ['草', 'A'],
        ['草', 'B'],
        ['草', 'C'],
      ])
      const ch2 = await fireOn('CH2', [
        ['草', 'A'],
        ['草', 'B'],
      ])
      expect(ch1).toEqual([])
      expect(ch2).toEqual([])

      // ch1 凑到第 4 条 → 跟读；ch2 仍在 2 → 没动作
      const ch1tail = await fireOn('CH1', [['草', 'D']])
      expect(ch1tail).toEqual(['草'])
      const ch2tail = await fireOn('CH2', [['草', 'C']])
      expect(ch2tail).toEqual([])
    })
  })
})
