/**
 * Stars arrive as one digest per repo, never one message per click: starring and unstarring
 * over and over would otherwise flood the chat with "x starred repo".
 *
 * Per repo and target set, stars are collected and released once nobody has starred or
 * unstarred for `quiet`, and no later than `window` after the first. An unstar before release
 * takes the person off the list. Someone already announced for a repo within `memory` is not
 * announced again. The total is the stargazer count GitHub sent with the latest event.
 *
 * In memory only: a restart drops a pending digest and forgets who was announced.
 */

export interface StarOptions {
  quiet: number
  window: number
  memory: number
}

export interface StarEvent {
  repo: string
  login: string
  /** `created` (starred) or `deleted` (unstarred). */
  action: string
  total: number
}

type Pending = { repo: string; targets: string[]; logins: string[]; total: number; firstAt: number; cancel?: () => void }

export class StarDigest {
  private pending = new Map<string, Pending>()
  /** `repo\nlogin` → when that star was announced. */
  private announced = new Map<string, number>()

  constructor(
    private opts: StarOptions,
    private schedule: (fn: () => void, ms: number) => () => void,
    private release: (targets: string[], digest: string) => void,
    private now: () => number = Date.now
  ) {}

  offer(targets: string[], star: StarEvent): void {
    const t = this.now()
    const key = `${star.repo}\n${[...targets].sort().join('\n')}`
    let p = this.pending.get(key)
    if (star.action === 'created') {
      const at = this.announced.get(`${star.repo}\n${star.login}`)
      if (at !== undefined && t - at < this.opts.memory) return
      if (!p) {
        p = { repo: star.repo, targets, logins: [], total: star.total, firstAt: t }
        this.pending.set(key, p)
      }
      if (!p.logins.includes(star.login)) p.logins.push(star.login)
    } else if (star.action === 'deleted') {
      if (!p) return
      p.logins = p.logins.filter((l) => l !== star.login)
    } else {
      return
    }
    p.total = star.total
    p.cancel?.()
    const due = Math.min(this.opts.quiet, p.firstAt + this.opts.window - t)
    p.cancel = this.schedule(() => this.flush(key), Math.max(0, due))
  }

  private flush(key: string): void {
    const p = this.pending.get(key)
    if (!p) return
    this.pending.delete(key)
    if (!p.logins.length) return
    const t = this.now()
    for (const [k, at] of this.announced) if (t - at >= this.opts.memory) this.announced.delete(k)
    for (const login of p.logins) this.announced.set(`${p.repo}\n${login}`, t)
    this.release(p.targets, formatStars(p.repo, p.logins, p.total))
  }
}

/** At most this many names; the rest are counted. */
const NAMES = 10

export function formatStars(repo: string, logins: string[], total: number): string {
  const names = logins.slice(0, NAMES).join(', ') + (logins.length > NAMES ? ` and ${logins.length - NAMES} more` : '')
  const n = logins.length
  return `${repo} +${n} star${n === 1 ? '' : 's'}: ${names} (total ${total} stargazers)`
}
