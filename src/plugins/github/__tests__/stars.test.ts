import { describe, it, expect } from 'vitest'
import { StarDigest } from '../stars'

function setup() {
  let now = 0
  const timers: { at: number; fn: () => void; live: boolean }[] = []
  const released: string[] = []
  const d = new StarDigest(
    { quiet: 100, window: 1000, memory: 5000 },
    (fn, ms) => {
      const t = { at: now + ms, fn, live: true }
      timers.push(t)
      return () => void (t.live = false)
    },
    (_targets, digest) => released.push(digest),
    () => now
  )
  const advance = (ms: number) => {
    now += ms
    for (const t of timers) if (t.live && t.at <= now) (t.live = false), t.fn()
  }
  const star = (login: string, action = 'created', total = 10) => d.offer(['g'], { repo: 'org/repo', login, action, total })
  return { star, released, advance }
}

describe('StarDigest', () => {
  it('collects stars into one message after a lull', () => {
    const { star, released, advance } = setup()
    star('alice', 'created', 11)
    advance(50)
    star('bob', 'created', 12)
    advance(99)
    expect(released).toEqual([])
    advance(1)
    expect(released).toEqual(['org/repo +2 stars: alice, bob (total 12 stargazers)'])
  })

  it('star/unstar cycling yields at most one announcement per person', () => {
    const { star, released, advance } = setup()
    for (let i = 0; i < 5; i++) {
      star('mallory', 'created')
      star('mallory', 'deleted')
    }
    advance(100)
    expect(released).toEqual([])
    star('mallory')
    advance(100)
    expect(released.length).toBe(1)
    for (let i = 0; i < 5; i++) {
      star('mallory', 'deleted')
      star('mallory', 'created')
      advance(100)
    }
    expect(released.length).toBe(1)
  })

  it('releases by the end of the window even under steady starring', () => {
    const { star, released, advance } = setup()
    for (let i = 0; i < 20; i++) {
      star(`u${i}`)
      advance(60)
    }
    expect(released.length).toBe(1)
    expect(released[0]).toMatch(/^org\/repo \+1\d stars: u0, u1, .* and \d+ more/)
  })
})
