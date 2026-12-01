/**
 * `user.flag` / `channel.flag`: read and set koishi's built-in flags, e.g.
 * `user.flag -u <user> -s ignore` to make SILI ignore someone. koishi core
 * still honours these flags; plugin-admin 2.x dropped the commands that set
 * them, so they live here with plugin-admin 1.x's behaviour.
 *
 * Targeting other users/channels (`-u` / `-c`) comes from plugin-admin's
 * `admin: { user | channel }` command config, so plugin-admin must be loaded.
 */
import {
  Channel,
  Command,
  Context,
  Dict,
  User,
  difference,
  enumKeys,
} from 'koishi'

export const name = 'admin-flag'

const zhCN = {
  'unknown-flag': '未找到标记 {0}。',
  'all-flags': '全部标记为：{0}。',
  'no-flags': '未设置任何标记。',
  'current-flags': '当前的标记为：{0}。',
}

function flagAction(
  cmd: Command,
  map: Dict<string | number>,
  key: 'user' | 'channel'
) {
  return cmd
    .option('list', '-l 查看全部标记')
    .option('set', '-s 添加标记', { authority: 4 })
    .option('unset', '-S 删除标记', { authority: 4 })
    .action(async ({ options, session }, ...args: string[]) => {
      // The command's userFields/channelFields load `flag`; the generic Command
      // type does not carry that.
      const target = session[key] as unknown as { flag: number }
      const names = enumKeys(map)
      const bit = (name: string) => map[name] as number
      if (options.set || options.unset) {
        const notFound = difference(args, names)
        if (notFound.length)
          return session.text('admin-flag.unknown-flag', [notFound.join(', ')])
        for (const name of args) {
          if (options.set) target.flag |= bit(name)
          else target.flag &= ~bit(name)
        }
        return
      }
      if (options.list)
        return session.text('admin-flag.all-flags', [names.join(', ')])
      const current = names.filter((name) => target.flag & bit(name))
      if (!current.length) return session.text('admin-flag.no-flags')
      return session.text('admin-flag.current-flags', [current.join(', ')])
    })
}

export function apply(ctx: Context) {
  ctx.i18n.define('zh-CN', 'admin-flag', zhCN)

  const user = ctx
    .command('user.flag [...flags]', '标记信息', {
      authority: 3,
      checkUnknown: true,
      admin: { user: true },
    })
    .userFields(['flag'])
  flagAction(user, User.Flag, 'user')

  const channel = ctx
    .command('channel.flag [...flags]', '标记信息', {
      authority: 3,
      checkUnknown: true,
      admin: { channel: true },
    })
    .channelFields(['flag'])
  flagAction(channel, Channel.Flag, 'channel')
}
