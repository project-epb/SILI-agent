import { Context, Schema, Time, h } from 'koishi'

import BasePlugin from '~/_boilerplate'

import { applyCommands, makeRepoStore } from './commands'
import { HISTORY_TABLE, HistoryStore } from './history'
import { GitHubHttp } from './http'
import { applyOAuth } from './oauth'
import { migrateRepoRename } from './rename'
import { ReplyHandler, addressesSomeoneElse, formatHelp, parseReplyCommand } from './reply'
import { SubscriptionStore } from './subscribe'
import type { Config as GitHubConfig } from './types'
import { applyWebhook } from './webhook'

// Re-export the config type and the Schema value under the same public name
// (koishi's interface+Schema idiom; aliased import avoids a merged-declaration clash).
export type Config = GitHubConfig

declare module 'koishi' {
  interface Events {
    /** Re-read subscriptions from the channel table into the in-memory index. */
    'github/rebuild-index'(): void
  }
}

export default class PluginGitHub extends BasePlugin<Config> {
  static inject = { required: ['database', 'server', 'http'], optional: ['channelMessageHistory'] }

  static Config: Schema<Config> = Schema.object({
    path: Schema.string().default('/github'),
    appId: Schema.string(),
    appSecret: Schema.string(),
    redirect: Schema.string(),
    messagePrefix: Schema.string().default('[GitHub] '),
    replyFooter: Schema.string().role('textarea').default(''),
    replyTimeout: Schema.natural().role('ms').default(Time.hour),
    replyColdTimeout: Schema.natural().role('ms').default(Time.week),
    bodyMaxLength: Schema.natural().default(500),
    pushMaxCommits: Schema.natural().default(5),
    filterBots: Schema.boolean().default(true),
    extraBotLogins: Schema.array(Schema.string()).default([]),
    burstLimit: Schema.natural().default(3),
    burstWindow: Schema.natural().role('ms').default(10 * Time.minute),
    burstQuiet: Schema.natural().role('ms').default(2 * Time.minute),
    starQuiet: Schema.natural().role('ms').default(10 * Time.minute),
    starWindow: Schema.natural().role('ms').default(Time.hour),
  })

  private store = new SubscriptionStore()

  constructor(ctx: Context, config: Config) {
    super(ctx, config, 'github')

    // Reuse the legacy schema verbatim so prod data + registered webhooks keep working.
    ctx.model.extend('user', {
      'github.accessToken': 'string(50)',
      'github.refreshToken': 'string(50)',
      'github.username': 'string(50)',
    })
    ctx.model.extend('channel', {
      'github.webhooks': 'json',
    })
    ctx.model.extend('github', {
      id: 'integer',
      name: 'string(50)',
      secret: 'string(50)',
    })
    // Snapshot of the quick-reply context so a restart doesn't strand the messages
    // pushed in the last `replyTimeout`. See HistoryStore for the expiry story.
    ctx.model.extend(
      HISTORY_TABLE,
      {
        messageId: 'string(255)',
        actions: 'json',
        body: 'text',
        expireAt: 'timestamp',
      },
      { primary: 'messageId' }
    )

    // The in-memory subscription index mirrors `channel.github.webhooks`. Rebuild
    // it on startup, and on 'github/rebuild-index' after something rewrites
    // those rows directly (e.g. v5 group migration).
    const rebuildIndex = async () => {
      const channels = await ctx.database.get('channel', {}, [
        'id',
        'platform',
        'github',
      ])
      this.store.clear()
      for (const { id, platform, github } of channels) {
        const webhooks = github?.webhooks ?? {}
        for (const repo in webhooks) {
          this.store.subscribe(repo, `${platform}:${id}`, webhooks[repo])
        }
      }
      this.logger.info('subscription index rebuilt')
    }
    ctx.on('ready', rebuildIndex)
    ctx.on('github/rebuild-index', rebuildIndex)

    const http = new GitHubHttp(ctx, this.config)
    const repoStore = makeRepoStore(ctx)
    const history = new HistoryStore(
      ctx,
      this.config.replyTimeout ?? Time.hour,
      this.config.replyColdTimeout ?? Time.week
    )
    ctx.on('ready', () => history.prune())

    applyOAuth(ctx, this.config, http)
    applyCommands(ctx, this.config, http, this.store, repoStore)

    applyWebhook(ctx, this.config, {
      getHook: async (hookId) => {
        const [row] = await ctx.database.get('github', [hookId])
        return row ? { name: row.name, secret: row.secret } : undefined
      },
      targets: (repo, event, action) => this.store.targets(repo, event, action),
      recordHistory: (ids, actions, body) => history.record(ids, actions, body),
      onRename: (hookId, oldName, newName, secret) =>
        migrateRepoRename(hookId, oldName, newName, secret, this.store, {
          setHookName: async (id, name, sec) => {
            await ctx.database.set('github', id, { name, secret: sec })
          },
          getChannels: () =>
            ctx.database.get('channel', {}, [
              'id',
              'platform',
              'github',
            ]) as any,
          upsertChannels: async (rows) => {
            await ctx.database.upsert('channel', rows)
          },
        }),
    })

    // ---- quick-reply interactions (quote a pushed message → act on the GitHub resource) ----
    const footer = this.config.replyFooter ?? ''

    // koishi emits before-attach-user synchronously, right before observeUser — so this hook
    // cannot await the cold layer. Widen to "any quote": the cost is one extra projected
    // column on a query that already runs, not an extra query.
    ctx.before('attach-user', (session, fields) => {
      if (session.quote) fields.add('github')
    })

    ctx.middleware(async (session, next) => {
      if (!session.quote?.id) return next()
      // A QQ official quote names the pushed message by a reference index
      // (`REFIDX_…`), not by the id history is keyed by; channelMessageHistory
      // maps it back (by index, else by the quoted text).
      const quoteId =
        (await ctx.channelMessageHistory?.findQuote(session))?.messageId ?? session.quote.id
      const entry = await history.fetch(quoteId)
      if (!entry) return next()
      const elements = h.parse(session.stripped.content)
      if (addressesSomeoneElse(elements, session.selfId)) return next()
      // Text unescaped (`a < b`, not `a &lt; b`); a mention elsewhere in the text would otherwise
      // reach GitHub as a raw `<at id=…/>` tag.
      const body = h
        .transform(elements, { at: ({ name }) => (name ? `@${name}` : '') })
        .map((el) => (el.type === 'text' ? el.attrs.content : el.toString()))
        .join('')
        .trim()
      if (!body) return next() // empty reply (bare @bot / whitespace) — don't post an empty comment
      const { name, message, quoted } = parseReplyCommand(body)
      // Mark handled the moment we take over: our actions hit the GitHub API via ctx.http
      // (not session.send) and resolve to undefined on success — without this flag the
      // FallbackHandler would see no result + the QQ-prepended @bot and fire `chat`.
      if (name === 'help') {
        session._handled = true
        return formatHelp(Object.keys(entry.actions))
      }
      // Own-property check so inherited names (toString/constructor/...) miss instead
      // of resolving to a truthy Function and throwing on the `...params` spread.
      const params = Object.prototype.hasOwnProperty.call(entry.actions, name)
        ? (entry.actions as Record<string, any[]>)[name]
        : undefined
      if (!params) {
        // An explicit ".command" this message type doesn't support (e.g. .close on a push):
        // tell the user the available actions rather than silently dropping to the chat handler.
        if (body.startsWith('.')) {
          session._handled = true
          return (
            `此消息不支持「.${name}」。\n` +
            formatHelp(Object.keys(entry.actions))
          )
        }
        return next()
      }
      session._handled = true
      // Middleware sessions carry no static user fields (Observed<never>); the github
      // field is attached at runtime by the attach-user hook above. Match the codebase
      // idiom of `session.user as any` for reading such extended fields.
      const su = session.user as any
      const user = { id: su.id, github: su.github }
      // Quote the original (entry.body) ONLY for an explicit `.reply`; a plain-text comment,
      // `.close <意见>`, `.merge`, etc. are bare — their message addresses the whole issue/PR,
      // not the quoted comment. buildQuotedComment omits the quote block when quotedText is ''.
      const quotedText = quoted ? entry.body : ''
      const handler = new ReplyHandler(
        ctx,
        http,
        user,
        message,
        quotedText,
        footer
      )
      return (handler as any)[name](...params)
    })
  }
}
