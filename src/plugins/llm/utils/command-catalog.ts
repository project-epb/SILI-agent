import { Context } from 'koishi'

import { isForbiddenAgentCommand } from '../tools'

declare module 'koishi' {
  namespace Command {
    interface Config {
      /** agent catalog 专用描述；存在则覆盖 description（仅对 agent 生效，不影响人类 help）。必须是确定性静态串。 */
      descriptionForAgents?: string
      /** agent 调 help 时详情段专用文案（更技术性）；缺省回落 description/usage。 */
      helpForAgents?: string
      /** 仅对人类 help 隐藏，agent catalog 仍可见（投影到 config.hidden 落地）。 */
      hideForHuman?: boolean
      /** 仅对 agent catalog 隐藏，人类 help 正常可见。 */
      hideForAgents?: boolean
    }
  }
}

export interface CommandCatalogArg {
  name: string
  type: string
  required: boolean
  description?: string
}

export interface CommandCatalogOption {
  name: string
  type: string
  description?: string
  /** Set only when the option asks for more than its command does. */
  authority?: number
}

export interface CommandCatalogEntry {
  name: string
  description: string
  /** Long-form usage block (multi-line, often with examples). */
  usage?: string
  examples?: string[]
  /** agent-only 详情文案（来自 command config 的 helpForAgents）；优先于 description 渲染。 */
  agentHelp?: string
  args: CommandCatalogArg[]
  options: CommandCatalogOption[]
  aliases: string[]
  children: CommandCatalogEntry[]
  /** Koishi authority the caller needs (command config, default 1). */
  authority?: number
}

function renderEntry(entry: CommandCatalogEntry, indent: number): string {
  const pad = ' '.repeat(indent * 2)
  const argSig = entry.args
    .map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`))
    .join(' ')
  const head = [entry.name, argSig].filter(Boolean).join(' ')
  const lines: string[] = []
  lines.push(`${pad}${head} — ${entry.description}`)

  if (entry.args.length) {
    const argDescs = entry.args
      .map(
        (a) =>
          `${a.name}(${a.type}${a.description ? ', ' + a.description : ''})`
      )
      .join(', ')
    lines.push(`${pad}  参数: ${argDescs}`)
  }

  if (entry.options.length) {
    const optDescs = entry.options
      .map((o) => `${o.name}${o.description ? '(' + o.description + ')' : ''}`)
      .join(', ')
    lines.push(`${pad}  选项: ${optDescs}`)
  }

  if (entry.aliases.length) {
    lines.push(`${pad}  别名: ${entry.aliases.join(', ')}`)
  }

  for (const child of entry.children) {
    lines.push(renderEntry(child, indent + 1))
  }

  return lines.join('\n')
}

export function renderCommandCatalog(entries: CommandCatalogEntry[]): string {
  const header = '## 可用指令\n'
  if (!entries.length) {
    return header + '\n（暂无可用指令）'
  }
  const body = entries.map((e) => renderEntry(e, 0)).join('\n')
  return header + '\n' + body
}

/**
 * Find an entry in the catalog by exact name (recurses into children).
 */
export function findCatalogEntry(
  entries: readonly CommandCatalogEntry[],
  name: string
): CommandCatalogEntry | null {
  for (const e of entries) {
    if (e.name === name) return e
    const found = findCatalogEntry(e.children, name)
    if (found) return found
  }
  return null
}

export function* searchCatalogEntries(
  entries: readonly CommandCatalogEntry[],
  keyword: string
): Generator<CommandCatalogEntry> {
  const query = keyword.toLowerCase()
  for (const entry of entries) {
    if (
      entry.name.toLowerCase().includes(query) ||
      entry.description.toLowerCase().includes(query)
    ) {
      yield entry
    }
    yield* searchCatalogEntries(entry.children, query)
  }
}

/**
 * Detailed rendering for a single entry, written for the agent. Crucially
 * different from koishi's native `help`: child commands are listed with
 * their real dot-namespaced names (e.g. `wiki.connect`) so the agent
 * cannot misread space-separated paths as separate commands.
 */
export function renderCatalogEntryDetail(entry: CommandCatalogEntry): string {
  const lines: string[] = []
  const argSig = entry.args
    .map((a) => (a.required ? `<${a.name}>` : `[${a.name}]`))
    .join(' ')
  const heading = [entry.name, argSig].filter(Boolean).join(' ')

  lines.push(`# ${heading}`)
  lines.push('')
  lines.push(entry.agentHelp?.trim() || entry.description?.trim() || '(无描述)')
  if (entry.authority !== undefined) {
    lines.push('')
    lines.push(`权限等级：${entry.authority}（执行者的 authority 低于它会被拒绝）`)
  }

  if (entry.usage?.trim()) {
    lines.push('')
    lines.push('## 用法')
    lines.push(entry.usage.trim())
  }

  if (entry.args.length) {
    lines.push('')
    lines.push('## 参数')
    for (const a of entry.args) {
      const tags = [a.required ? '必需' : '可选', `类型: ${a.type}`].join(', ')
      const desc = a.description ? ' — ' + a.description : ''
      lines.push(`- \`${a.name}\` (${tags})${desc}`)
    }
  }

  if (entry.options.length) {
    lines.push('')
    lines.push('## 选项')
    lines.push('将下列键和值传入 `options` 对象。')
    for (const o of entry.options) {
      const desc = o.description ? ' — ' + o.description : ''
      const tags = [o.type, o.authority ? `权限 ${o.authority}` : ''].filter(Boolean).join(', ')
      lines.push(`- \`${o.name}\` (${tags})${desc}`)
    }
  }

  if (entry.examples?.length) {
    lines.push('', '## 示例', entry.examples.join('\n\n'))
  }

  if (entry.aliases.length) {
    lines.push('')
    lines.push(`## 别名`)
    lines.push('（仅供参考，name 填原始名）')
    lines.push(entry.aliases.map((a) => `\`${a}\``).join(', '))
  }

  if (entry.children.length) {
    lines.push('')
    lines.push('## 子指令')
    lines.push('使用下列完整名称查询帮助或调用。')
    for (const c of entry.children) lines.push(catalogLine(c))
  }

  return lines.join('\n')
}

/**
 * Compact rendering for the agent's system prompt: only top-level commands,
 * one line each (`name — description`), no args/options/aliases/children.
 *
 * The agent is told to call `help <command>` when it actually needs a
 * command's details. Most commands are dead weight in casual chat, so this
 * keeps the system prompt small and the prompt cache cheap.
 */
function countDescendants(entry: CommandCatalogEntry): number {
  return entry.children.reduce((n, c) => n + 1 + countDescendants(c), 0)
}

/** One `- name — description` line; a command with subcommands says how many, or the agent
 * takes the line for everything there is and never looks them up. */
function catalogLine(entry: CommandCatalogEntry): string {
  const desc = entry.description?.trim() || '(无描述)'
  const sub = countDescendants(entry)
  return `- \`${entry.name}\` — ${desc}${sub ? `（含 ${sub} 个子指令）` : ''}`
}

export function renderCompactCatalog(entries: CommandCatalogEntry[]): string {
  const header = '## 可用指令（概览）'
  if (!entries.length) {
    return header + '\n\n（暂无可用指令）'
  }
  const lines = entries.map(catalogLine)
  return header + '\n\n' + lines.join('\n')
}

/**
 * 把 `hideForHuman` 投影到官方 `config.hidden`，让 @koishijs/plugin-help
 * 对人类隐藏该命令（plugin-help 只读 config.hidden）。仅在未显式设置
 * hidden 时投影，避免覆盖使用方意图。agent 侧 buildCommandCatalog 用
 * `!hideForHuman` 豁免，故投影后 agent 仍可见。
 */
export function projectHideForHuman(config: any): void {
  if (config?.hideForHuman && config.hidden === undefined) {
    config.hidden = true
  }
}

export function buildCommandCatalog(ctx: Context): CommandCatalogEntry[] {
  const list = (ctx as any).$commander?._commandList ?? []
  const visited = new WeakSet()

  const visit = (cmd: any): CommandCatalogEntry | null => {
    if (!cmd || visited.has(cmd)) return null
    if (cmd.config?.hideForAgents) return null
    if (cmd.config?.hidden && !cmd.config?.hideForHuman) return null
    // 同时过滤掉 agent 不允许调用的命令——既不在 catalog 里出现，也不会被
    // dispatchTool 调到（双层防御）。
    if (isForbiddenAgentCommand(cmd.name)) return null
    visited.add(cmd)

    const localeFallback = ['', cmd.locale ?? '', 'zh']
    const i18n = (key: string, params = cmd.config?.params ?? {}): string =>
      ctx.i18n.render(localeFallback, [key, ''], params).join('')

    const description: string =
      cmd.config?.descriptionForAgents ||
      i18n(`commands.${cmd.name}.description`) ||
      cmd._description ||
      cmd.config?.description ||
      ''

    // koishi help: prefer `cmd._usage` (string form) over i18n. Function-form
    // `_usage` needs a session, which we don't have here — skip it.
    let usage = ''
    if (typeof cmd._usage === 'string') usage = cmd._usage
    if (!usage) usage = i18n(`commands.${cmd.name}.usage`)
    const examples: string[] = cmd._examples?.length
      ? cmd._examples.slice()
      : i18n(`commands.${cmd.name}.examples`).split('\n').filter(Boolean)

    const args: CommandCatalogArg[] = (cmd._arguments ?? []).map((a: any) => ({
      name: a.name,
      type: typeof a.type === 'string' ? a.type : 'string',
      required: !!a.required,
      description: a.description,
    }))

    const authority: number = cmd.config?.authority ?? 1
    const options: CommandCatalogOption[] = Object.values(cmd._options ?? {})
      .filter((o: any) => o.descPath !== 'commands.help.options.help')
      .map((o: any) => ({
        name: o.name,
        type: typeof o.type === 'string' ? o.type : 'string',
        description:
          i18n(
            o.descPath ?? `commands.${cmd.name}.options.${o.name}`,
            o.params ?? {}
          ) ||
          o.description ||
          '',
        ...(o.authority > authority ? { authority: o.authority } : {}),
      }))

    const aliases: string[] = cmd._aliases
      ? Object.keys(cmd._aliases).filter((a) => a !== cmd.name)
      : []

    const children = byName(
      (cmd.children ?? []).map(visit).filter(Boolean) as CommandCatalogEntry[]
    )

    return {
      name: cmd.displayName || cmd.name,
      description,
      usage,
      examples,
      agentHelp: cmd.config?.helpForAgents,
      args,
      options,
      aliases,
      children,
      authority,
    }
  }

  // 仅处理顶层命令（无 parent 或 parent 是 root）
  return byName(
    list
      .filter((cmd: any) => !cmd.parent || cmd.parent === cmd._root)
      .map(visit)
      .filter(Boolean) as CommandCatalogEntry[]
  )
}

/**
 * The catalog is in the cached system prompt; its order must not follow
 * command registration, which follows plugin load order and varies between
 * restarts. Code-point order, not locale order, so it is the same anywhere.
 */
function byName(entries: CommandCatalogEntry[]): CommandCatalogEntry[] {
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}
