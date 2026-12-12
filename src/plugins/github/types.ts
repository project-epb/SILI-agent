import type { Fragment } from 'koishi'

export interface Config {
  /** Base path of the GitHub service routes. Prod uses '/api/github'. */
  path?: string
  appId?: string
  appSecret?: string
  redirect?: string
  /** Prepended to every pushed message. */
  messagePrefix?: string
  replyFooter?: string
  /** How long a pushed message stays quotable from memory. Default 1h. */
  replyTimeout?: number
  /** How long it stays quotable from the database after the memory entry is gone.
   * Survives restarts; a hit warms the entry back into memory. Default 7d. */
  replyColdTimeout?: number
  /** Max characters of an issue/PR/comment body before truncation. Default 500; 0 = no limit. */
  bodyMaxLength?: number
  /** Max commits listed in a push message; the rest collapse into a count + compare link.
   * Default 5; 0 = no limit. */
  pushMaxCommits?: number
  /** Drop events triggered by automated senders (GitHub Apps / bot accounts). Default true. */
  filterBots?: boolean
  /** Sender logins to additionally treat as automated — for automations running under an
   * ordinary user account, which GitHub reports as `type: 'User'`. */
  extraBotLogins?: string[]
  /** Pushes one sender gets within `burstWindow` before the rest fold into a digest. Default 3;
   * 0 = never fold. */
  burstLimit?: number
  /** Default 10min. */
  burstWindow?: number
  /** How long a sender must go quiet before their held digest goes out. Default 2min. */
  burstQuiet?: number
  /** Stars go out as a per-repo digest once nobody has starred for this long. Default 10min. */
  starQuiet?: number
  /** …and no later than this after the first. Default 1h. */
  starWindow?: number
}

/** Per-channel event filter meta, keyed by camelized event name.
 * `false` disables the whole event; a nested map disables specific camelized actions. */
export type EventFilter = Record<string, boolean | Record<string, boolean>>

/** A repo's subscribers: cid ('platform:id') -> filter meta. */
export type RepoConfig = Record<string, EventFilter>

/** Options threaded into renderers (e.g. body truncation length). */
export interface RenderOptions {
  bodyMaxLength: number
  /** See Config.pushMaxCommits. Omitted = 5. */
  pushMaxCommits?: number
}

/** Renders a parsed webhook payload into a chat message, or null to skip.
 * Renderers that don't need `opts` may omit the parameter. */
export type EventRenderer = (payload: any, opts: RenderOptions) => Fragment | null

/** OAuth token pair as returned by GitHub's access_token endpoint. */
export interface OAuthTokens {
  access_token: string
  refresh_token: string
}

/** The subset of a koishi user this plugin reads/writes (userFields(['id','github'])). */
export interface GitHubUser {
  id: number
  github: { accessToken: string; refreshToken: string; username?: string }
}

// koishi table augmentations. This self-written plugin owns the github schema types now
// (replacing the dead koishi-plugin-github, whose d.ts we no longer import); `username`
// is the field Task 7 adds. Shapes mirror the legacy schema so existing data keeps working.
declare module 'koishi' {
  interface User {
    github: { accessToken: string; refreshToken: string; username?: string }
  }
  interface Channel {
    github: { webhooks: Record<string, EventFilter> }
  }
  interface Tables {
    github: { id: number; name: string; secret: string }
  }
}
