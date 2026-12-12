/**
 * Folds a burst of pushes from one sender into a digest, so one person (or their AI) opening a
 * dozen pull requests in a row does not flood the chat with a dozen full messages.
 *
 * Per sender and target set: the first `limit` messages within `window` go out as usual. Past
 * that, messages are held and released as one digest once the sender has been quiet for `quiet`,
 * and no later than `window` after the first held one. A digest counts as one sent message, so
 * a sender who keeps going gets a digest per lull instead of a message per event.
 *
 * In memory only: a restart forgets the counts and drops a held digest. Rare, and cheap.
 */

export interface BurstOptions {
  /** Messages per sender let through as usual within `window`; 0 turns folding off. */
  limit: number
  window: number
  quiet: number
}

type Held = { sender: string; targets: string[]; lines: string[]; firstAt: number; cancel?: () => void }

/** At most this many lines in a digest; the rest are counted. */
const DIGEST_LINES = 20

export class BurstFolder {
  private sent = new Map<string, number[]>()
  private held = new Map<string, Held>()

  constructor(
    private opts: BurstOptions,
    /** Run `fn` after `ms`; returns a function that cancels it (koishi's ctx.setTimeout). */
    private schedule: (fn: () => void, ms: number) => () => void,
    private release: (targets: string[], digest: string) => void,
    private now: () => number = Date.now
  ) {}

  /** `send` to push `message` as usual, `held` when it went into the sender's pending digest. */
  offer(sender: string, targets: string[], message: string): 'send' | 'held' {
    if (this.opts.limit <= 0) return 'send'
    const key = `${sender}\n${[...targets].sort().join('\n')}`
    const t = this.now()
    let held = this.held.get(key)
    if (!held) {
      const recent = (this.sent.get(key) ?? []).filter((at) => t - at < this.opts.window)
      this.sent.set(key, recent)
      if (recent.length < this.opts.limit) {
        recent.push(t)
        return 'send'
      }
      held = { sender, targets, lines: [], firstAt: t }
      this.held.set(key, held)
    }
    held.lines.push(digestLine(sender, message))
    held.cancel?.()
    const due = Math.min(this.opts.quiet, held.firstAt + this.opts.window - t)
    held.cancel = this.schedule(() => this.flush(key), Math.max(0, due))
    return 'held'
  }

  private flush(key: string): void {
    const held = this.held.get(key)
    if (!held) return
    this.held.delete(key)
    this.sent.get(key)?.push(this.now())
    this.release(held.targets, formatDigest(held.sender, held.lines))
  }
}

/** One line for a digest: the message's first line without the sender, and its title if any. */
export function digestLine(sender: string, message: string): string {
  const [head = '', second = ''] = message.split('\n')
  const what = head.startsWith(`${sender} `) ? head.slice(sender.length + 1) : head
  return second.startsWith('Title: ') ? `${what}: ${second.slice('Title: '.length)}` : what
}

export function formatDigest(sender: string, lines: string[]): string {
  const shown = lines.slice(0, DIGEST_LINES).map((l) => `- ${l}`)
  if (lines.length > DIGEST_LINES) shown.push(`- … and ${lines.length - DIGEST_LINES} more`)
  return [`${sender} — ${lines.length} more events:`, ...shown].join('\n')
}
