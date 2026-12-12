import { describe, it, expect } from 'vitest'
import { BurstFolder, digestLine } from '../burst'

function setup(limit = 2) {
  let now = 0
  const timers: { at: number; fn: () => void; live: boolean }[] = []
  const released: { targets: string[]; digest: string }[] = []
  const folder = new BurstFolder(
    { limit, window: 600, quiet: 100 },
    (fn, ms) => {
      const t = { at: now + ms, fn, live: true }
      timers.push(t)
      return () => void (t.live = false)
    },
    (targets, digest) => released.push({ targets, digest }),
    () => now
  )
  const advance = (ms: number) => {
    now += ms
    for (const t of timers) if (t.live && t.at <= now) (t.live = false), t.fn()
  }
  return { folder, released, advance }
}

const pr = (n: number) => `bob drafted a pull request org/repo#${n} (main ← f${n})\nTitle: Fix ${n}\nbody`

describe('BurstFolder', () => {
  it('lets the first few through, then folds the rest into one digest after a lull', () => {
    const { folder, released, advance } = setup()
    expect(folder.offer('bob', ['g'], pr(1))).toBe('send')
    expect(folder.offer('bob', ['g'], pr(2))).toBe('send')
    expect(folder.offer('alice', ['g'], pr(9))).toBe('send')
    expect(folder.offer('bob', ['g'], pr(3))).toBe('held')
    advance(50)
    expect(folder.offer('bob', ['g'], pr(4))).toBe('held')
    advance(99)
    expect(released).toEqual([])
    advance(1)
    expect(released).toEqual([
      {
        targets: ['g'],
        digest: 'bob — 2 more events:\n- drafted a pull request org/repo#3 (main ← f3): Fix 3\n- drafted a pull request org/repo#4 (main ← f4): Fix 4',
      },
    ])
  })

  it('releases by the end of the window even if the sender never pauses', () => {
    const { folder, released, advance } = setup(1)
    folder.offer('bob', ['g'], pr(1))
    for (let i = 0; i < 12; i++) {
      folder.offer('bob', ['g'], pr(i + 2))
      advance(60)
    }
    expect(released.length).toBe(1)
  })

  it('starts afresh once the window has passed', () => {
    const { folder, advance } = setup(1)
    folder.offer('bob', ['g'], pr(1))
    advance(601)
    expect(folder.offer('bob', ['g'], pr(2))).toBe('send')
  })

  it('limit 0 never folds', () => {
    const { folder } = setup(0)
    for (let i = 0; i < 5; i++) expect(folder.offer('bob', ['g'], pr(i))).toBe('send')
  })
})

describe('digestLine', () => {
  it('keeps a message without a title as its first line', () => {
    expect(digestLine('bob', 'bob merged pull request org/repo#1\nFix')).toBe('merged pull request org/repo#1')
  })
})
