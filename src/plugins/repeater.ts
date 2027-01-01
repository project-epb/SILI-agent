import { Context, Dict, Random, Session, Time } from 'koishi'

import { isBotMessage } from '@/utils/formatSession'

import BasePlugin from './_boilerplate'

export interface RepeatState {
  content: string
  times: number
  users: Dict<number>
  /** 本段复读链已经发生过 bot 跟读 */
  repeatTriggered: boolean
  /** 本段复读链冷场后 bot 已经接过话 */
  cooldownTriggered: boolean
  /** 本段最后一条复读的时间戳 */
  lastAt: number
  /**
   * 这条 content 命中了 plugin 内置语料（如 cooldownTexts 中的静态字符串）。
   * 遇到这种 state 既不跟读也不在冷场时接话——挡掉用户故意模仿 bot
   * 说话骗它接话的情况。
   * 在 makeState() 时算一次，避免每条消息重复查 Set。
   */
  matchedBuiltinText: boolean
}

/**
 * 文案池条目：可以是固定字符串，也可以是 `(state, session) => string` 回调。
 * **回调内不要调用 `session.send`**——只返回要发的字符串，发送由 plugin 统一处理。
 */
export type RepeatTextEntry =
  string | ((state: RepeatState, session: Session) => string)

export interface Config {
  /** 第几条同内容开始有概率跟读，最小 3。默认 4 */
  repeatStartAt?: number
  /** 复读到第几条后，冷场时 bot 才可能接话。默认 10 */
  cooldownStartAt?: number
  /** 多久（毫秒）没人继续复读算冷场。默认 15 秒 */
  cooldownDelay?: number
  /** 每次冷场时接话的概率，每段最多接一次。默认 0.6 */
  cooldownProb?: number

  /** 跟读起始概率。默认 0.5 */
  repeatInitialProb?: number
  /** 跟读概率每多 1 条递增量（封顶 1.0）。默认 0.2 */
  repeatStepProb?: number
  /** 跟读链被打断时质询打断者的概率（单点）。默认 0.7 */
  queryProb?: number
  /** 距最后一条复读超过多久（毫秒）就不再质询，那时话题早就过去了。默认 1 分钟 */
  queryWithin?: number

  /** Escape hatch：完全自定义跟读概率，覆盖 *InitialProb / *StepProb */
  computeRepeatProb?: (state: RepeatState) => number
  /** Escape hatch：完全自定义质询概率（拿到打断者的 session） */
  computeQueryProb?: (state: RepeatState, breaker: Session) => number

  /** 冷场语料池（冷场接话时随机抽一条） */
  cooldownTexts?: RepeatTextEntry[]
  /** 质询语料池（命中质询时随机抽一条；通常用回调拼 `<at>`） */
  queryTexts?: RepeatTextEntry[]

  /**
   * 关闭内置语料守卫。默认开启 = 用户复读 bot 冷场/质询语料时不会触发
   * bot 跟读，挡掉故意模仿 bot 骗跟读的情况。如有特殊需求（例如调试，
   * 或希望 bot 跟读自己的话）可显式置为 true 关掉。
   */
  disableBuiltinTextGuard?: boolean
}

const DEFAULTS = {
  repeatStartAt: 4,
  repeatInitialProb: 0.5,
  repeatStepProb: 0.2,
  cooldownStartAt: 10,
  cooldownDelay: 15 * Time.second,
  cooldownProb: 0.6,
  queryProb: 0.7,
  queryWithin: Time.minute,
}

type ResolvedConfig = Config & typeof DEFAULTS

export default class PluginRepeater extends BasePlugin<ResolvedConfig> {
  private readonly statusStore = new Map<string, RepeatState>()
  /** 各群冷场倒计时的取消函数 */
  private readonly cooldownTimers = new Map<string, () => void>()
  /**
   * 内置语料中的所有静态字符串集合：建 state 时用它给 RepeatState
   * 打 matchedBuiltinText 标记。函数项依赖运行时 state/session 无法静态
   * 匹配，跳过。
   */
  private readonly builtinTextSet: Set<string>

  constructor(ctx: Context, userConfig: Config = {}) {
    const config: ResolvedConfig = { ...DEFAULTS, ...userConfig }
    if (config.repeatStartAt < 3) config.repeatStartAt = 3
    super(ctx, config, 'repeater')

    this.builtinTextSet = new Set(
      [...(config.cooldownTexts ?? []), ...(config.queryTexts ?? [])].filter(
        (t): t is string => typeof t === 'string'
      )
    )

    this.handleRepeatChain()
  }

  private getStatusKey(session: Session): string {
    return `${session.platform}:${session.selfId}:${session.channelId}`
  }

  private makeState(content: string, userId: string): RepeatState {
    return {
      content,
      times: 1,
      users: { [userId]: 1 },
      repeatTriggered: false,
      cooldownTriggered: false,
      lastAt: Date.now(),
      matchedBuiltinText: this.config.disableBuiltinTextGuard
        ? false
        : this.builtinTextSet.has(content),
    }
  }

  private pickText(
    pool: RepeatTextEntry[] | undefined,
    state: RepeatState,
    session: Session
  ): string | null {
    if (!pool?.length) return null
    const item = Random.pick(pool)
    const text = typeof item === 'function' ? item(state, session) : item
    return text || null
  }

  private repeatProbAt(state: RepeatState): number {
    if (this.config.computeRepeatProb)
      return this.config.computeRepeatProb(state)
    const offset = state.times - this.config.repeatStartAt
    return Math.min(
      1,
      this.config.repeatInitialProb + this.config.repeatStepProb * offset
    )
  }

  private queryProbAt(state: RepeatState, breaker: Session): number {
    if (this.config.computeQueryProb)
      return this.config.computeQueryProb(state, breaker)
    return this.config.queryProb
  }

  /**
   * 主状态机：每段复读链最多触发一次跟读、一次冷场接话、一次质询。
   *
   * - 同内容累计 → 守卫 times>=3 → 还没跟读时尝试跟读
   * - 每条复读都重新开始冷场倒计时，走完才可能接话。刷得快时倒计时走不完，
   *   bot 不会插嘴破坏气氛
   * - 内容变化 → 跟读过且复读刚停时，按概率质询打断者；无论命中都消费机会，
   *   并用本条作为新链开端（保证"每段最多一次质询"）
   */
  private handleRepeatChain(): void {
    this.ctx.middleware(async (session, next) => {
      // The chat moved on, so stop waiting for silence before downstream work starts:
      // an LLM reply can take longer than the cooldown.
      if (!isBotMessage(session))
        this.cancelCooldown(this.getStatusKey(session))

      // Post-processing middleware: run downstream first, then advance the repeat state
      // machine. Forward the downstream result so a returned Fragment isn't swallowed.
      const result = await next()
      await this.processRepeatChain(session)
      return result
    })
  }

  private cancelCooldown(key: string): void {
    this.cooldownTimers.get(key)?.()
    this.cooldownTimers.delete(key)
  }

  /** Speak up once the chain has gone quiet. Every further repeat restarts the wait. */
  private armCooldown(key: string, state: RepeatState, session: Session): void {
    this.cancelCooldown(key)
    if (
      state.cooldownTriggered ||
      state.matchedBuiltinText ||
      state.times < this.config.cooldownStartAt
    )
      return
    const cancel = this.ctx.setTimeout(async () => {
      this.cooldownTimers.delete(key)
      if (this.statusStore.get(key) !== state) return
      if (Math.random() >= this.config.cooldownProb) return
      state.cooldownTriggered = true
      const msg = this.pickText(this.config.cooldownTexts, state, session)
      if (!msg) return
      try {
        await session.send(msg)
      } catch (error) {
        this.logger.warn('failed to send the cooldown message', error)
      }
    }, this.config.cooldownDelay)
    this.cooldownTimers.set(key, cancel)
  }

  /** Advance the per-channel repeat / cooldown / query state machine for one message. */
  private async processRepeatChain(session: Session): Promise<void> {
    const { content, userId } = session
    if (!content || !userId || isBotMessage(session)) return

    const key = this.getStatusKey(session)
    if (session.elements?.some((element) => element.type !== 'text')) {
      this.statusStore.delete(key)
      return
    }
    const state = this.statusStore.get(key)

    if (!state) {
      this.statusStore.set(key, this.makeState(content, userId))
      return
    }

    // 内容变化 = 当前发言者打破了之前的复读链
    if (state.content !== content) {
      if (
        state.repeatTriggered &&
        Date.now() - state.lastAt <= this.config.queryWithin
      ) {
        // 之前 bot 跟读过，复读也刚停 → 概率质询打断者；无论命中都消费机会
        const prob = this.queryProbAt(state, session)
        if (Math.random() < prob) {
          const msg = this.pickText(this.config.queryTexts, state, session)
          if (msg) await session.send(msg)
        }
      }
      // 整段结束，本条作为新链的第一条
      this.statusStore.set(key, this.makeState(content, userId))
      return
    }

    // 同内容累计
    state.times += 1
    state.users[userId] = (state.users[userId] || 0) + 1
    state.lastAt = Date.now()
    this.armCooldown(key, state, session)

    // 守卫：≥3 次同内容才算复读
    if (state.times < 3) return

    // 跟读
    if (!state.repeatTriggered && state.times >= this.config.repeatStartAt) {
      // 守卫：state.content 是 bot 冷场/质询语料 → 不跟读，避免被
      // 用户故意模仿 bot 说话骗跟读。state 自身仍然累计，下一条
      // 不同内容来时正常重建 state。
      if (state.matchedBuiltinText) return
      if (Math.random() < this.repeatProbAt(state)) {
        state.repeatTriggered = true
        await session.send(state.content)
      }
    }
  }
}
