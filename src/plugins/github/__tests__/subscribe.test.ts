import { describe, it, expect, vi } from 'vitest'

// The koishi barrel pulls in loader side-effects that fail under vitest
// (see src/plugins/__tests__/repeater.test.ts). subscribe.ts only needs
// `camelize`, so stub the module with a faithful copy of cosmokit's impl.
vi.mock('koishi', () => ({
  camelize: (source: string) =>
    source.replace(/[_-][a-z]/g, (str) => str.slice(1).toUpperCase()),
}))

import { disabledEvents, filterTargets, setEventsEnabled, SubscriptionStore } from '../subscribe'

describe('filterTargets', () => {
  it('includes a channel with empty meta (no filters)', () => {
    expect(filterTargets({ 'mock:1': {} }, 'push')).toEqual(['mock:1'])
  })
  it('excludes a channel that disabled the event', () => {
    expect(filterTargets({ 'mock:1': { push: false } }, 'push')).toEqual([])
  })
  it('excludes a channel that disabled the specific action', () => {
    expect(filterTargets({ 'mock:1': { issues: { opened: false } } }, 'issues', 'opened')).toEqual([])
  })
  it('includes when a different action is disabled', () => {
    expect(filterTargets({ 'mock:1': { issues: { closed: false } } }, 'issues', 'opened')).toEqual(['mock:1'])
  })
  it('camelizes hyphenated/underscored events', () => {
    expect(filterTargets({ 'mock:1': { pullRequest: false } }, 'pull_request', 'opened')).toEqual([])
  })
  it('event===true includes regardless of action', () => {
    expect(filterTargets({ 'mock:1': { issues: true } }, 'issues', 'closed')).toEqual(['mock:1'])
  })
})

describe('SubscriptionStore', () => {
  it('subscribes and resolves targets', () => {
    const s = new SubscriptionStore()
    s.subscribe('org/repo', 'mock:1', {})
    expect(s.targets('org/repo', 'push')).toEqual(['mock:1'])
  })
  it('unsubscribe one cid leaves others', () => {
    const s = new SubscriptionStore()
    s.subscribe('org/repo', 'mock:1', {})
    s.subscribe('org/repo', 'mock:2', {})
    s.unsubscribe('org/repo', 'mock:1')
    expect(s.targets('org/repo', 'push')).toEqual(['mock:2'])
  })
  it('unsubscribe without cid drops the whole repo', () => {
    const s = new SubscriptionStore()
    s.subscribe('org/repo', 'mock:1', {})
    s.unsubscribe('org/repo')
    expect(s.targets('org/repo', 'push')).toEqual([])
  })
  it('unknown repo yields no targets', () => {
    expect(new SubscriptionStore().targets('nope/nope', 'push')).toEqual([])
  })
})

describe('setEventsEnabled', () => {
  const known = ['push', 'issue_comment', 'create']

  it('turns events off under their camelized key, which filterTargets then drops', () => {
    const { filter, unknown } = setEventsEnabled({}, ['push', 'issue_comment'], false, known)
    expect(unknown).toEqual([])
    expect(filter).toEqual({ push: false, issueComment: false })
    expect(filterTargets({ 'qq:1': filter }, 'issue_comment', 'created')).toEqual([])
    expect(filterTargets({ 'qq:1': filter }, 'create')).toEqual(['qq:1'])
  })
  it('turning an event back on removes its key instead of storing true', () => {
    const { filter } = setEventsEnabled({ push: false, create: false }, ['push'], true, known)
    expect(filter).toEqual({ create: false })
  })
  it('rejects unknown event names and leaves the filter unchanged', () => {
    const original = { push: false }
    const { filter, unknown } = setEventsEnabled(original, ['push', 'commits'], true, known)
    expect(unknown).toEqual(['commits'])
    expect(filter).toBe(original)
  })
  it('disabledEvents lists only whole-event switches, in known order', () => {
    expect(disabledEvents({ create: false, push: false, issues: { opened: false } }, known)).toEqual([
      'push',
      'create',
    ])
  })
})
