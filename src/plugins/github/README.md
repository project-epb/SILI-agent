# koishi-plugin-github

将 GitHub 仓库事件推送到聊天频道，并支持**引用一条推送消息直接对相应资源进行操作**——评论、加 reaction、关闭、合并、回显链接等，无需离开聊天窗口。

## 特性

- 📥 **事件推送**：接收仓库 webhook，将 issue / PR / 评论 / push 等事件渲染成消息推送到订阅频道。
- 💬 **引用回复交互**：在时限内引用（quote）一条推送消息，即可对其对应的 GitHub 资源执行操作。
- 🔐 **OAuth 网页授权**：用户通过标准 OAuth Web Flow 绑定自己的 GitHub 账号；所有写操作以该用户身份执行，token 过期自动刷新。
- 🪝 **自助注册 webhook**：通过命令在仓库上创建 / 删除 webhook，无需手动到 GitHub 后台配置。
- ✅ **签名校验**：每次投递按 `X-Hub-Signature-256`（HMAC-SHA256）校验，拒绝伪造请求。
- ⚡ **即时响应**：收到 webhook 后立即返回 `200`，广播异步进行，避免触发 GitHub 的重投递；内置内存级去重防止重复推送。

## 前置准备

1. 在 GitHub 创建一个 [OAuth App](https://github.com/settings/developers)。
2. 将 **Authorization callback URL** 设为 `<selfUrl><path>/authorize`（例如 `https://example.com/github/authorize`，`path` 见下方配置）。
3. 记下 App 的 **Client ID** 与 **Client Secret**，填入插件配置。

授权请求的 scope 为 `admin:repo_hook,repo`（创建 webhook 与读写仓库所需）。

## 配置


| 配置项          | 类型          | 默认值              | 说明                                                       |
| ----------------- | --------------- | --------------------- | ------------------------------------------------------------ |
| `appId`         | `string`      | —                  | OAuth App 的 Client ID                                     |
| `appSecret`     | `string`      | —                  | OAuth App 的 Client Secret                                 |
| `path`          | `string`      | `/github`           | webhook 与 OAuth 回调路由的基础路径                        |
| `redirect`      | `string`      | 自动推导            | OAuth 回调地址；留空时由`selfUrl + path + /authorize` 推导 |
| `messagePrefix` | `string`      | `[GitHub] `         | 每条推送消息的前缀                                         |
| `replyFooter`   | `string`      | `''`                | 机器人代发评论时追加的签名（会附在评论末尾）               |
| `replyTimeout`  | `number` (ms) | `3600000`（1 小时） | 消息 → 操作映射的**内存**存活时间（热层）                 |
| `replyColdTimeout` | `number` (ms) | `604800000`（7 天） | 该映射在**数据库**中的存活时间（冷层），见下方说明     |
| `bodyMaxLength` | `number`      | `500`               | 消息中 issue / PR / 评论正文的截断长度，`0` 表示不截断     |
| `filterBots`    | `boolean`     | `true`              | 屏蔽由自动程序触发的事件，见下方「屏蔽自动程序」           |
| `extraBotLogins` | `string[]`   | `[]`                | 额外视为自动程序的账号 login                               |
| `burstLimit`    | `number`      | `3`                 | 同一人在 `burstWindow` 内正常推送的条数，超出的折叠成摘要；0 = 不折叠 |
| `burstWindow`   | `number` (ms) | `600000`            | 见下方「草稿与连发」                                       |
| `burstQuiet`    | `number` (ms) | `120000`            | 发送者安静这么久后，发出攒下的摘要                         |
| `starQuiet`     | `number` (ms) | `600000`            | 没人再点 star 这么久后，发出该仓库的 star 汇总             |
| `starWindow`    | `number` (ms) | `3600000`           | 汇总最迟在第一个 star 之后多久发出                         |

> webhook 接收路由为 `<path>/webhook`，OAuth 回调路由为 `<path>/authorize`。

## 快速开始

命令前缀取决于你的机器人部署，下文一律省略前缀。

```
# 1. 绑定 GitHub 账号（返回一个授权链接，点击后在浏览器完成授权）
github.authorize

# 2. 在仓库上注册 webhook（写入全局注册表），并顺带订阅到当前频道
github.registry -a owner/repo -s
```

完成后，该仓库的事件就会推送到当前频道。之后其他频道也可以只订阅、无需重复注册：

```
github.subscribe -a owner/repo      # 当前频道订阅（仓库须已在全局注册表中）
github.subscribe -l                 # 查看当前频道订阅了哪些仓库
github.subscribe -d owner/repo      # 当前频道取消订阅，不影响其他频道
```

不想在某个频道接收某些事件（比如 commit 推送太吵）时，按「频道 × 仓库」关掉它们：

```
github.filter owner/repo                       # 查看当前频道对该仓库关掉了哪些事件
github.filter -x owner/repo push create delete # 不再推送这些事件
github.filter -i owner/repo push               # 恢复推送
```

事件名即 webhook 事件名，见下方「支持的事件」。只影响当前频道，其他频道照常推送。

> 两层概念不要混淆：`github.subscribe` 只管**当前频道**；`github.registry` 管**全局注册表**，所有频道共用。`github.registry -d` 会删除 webhook 并移除**所有频道**对该仓库的订阅，只想让本频道不再接收推送时用 `github.subscribe -d`。

## 引用回复交互

**引用（quote）机器人推送的某条消息**并发送以下内容，即可对该消息对应的 GitHub 资源操作。可引用的时限见下方「引用回复的两层时限」：


| 输入              | 效果                                                                             |
| ------------------- | ---------------------------------------------------------------------------------- |
| 直接输入文本      | 在对应 issue / PR 下发表评论（**不引用**原文，用于直接表态）                     |
| 直接发送 emoji 名 | 加 reaction（支持`+1` `-1` `laugh` `confused` `heart` `hooray` `rocket` `eyes`） |
| `.reply <文本>`   | **引用**原消息并评论（正文前带上 `> 原文`）                                      |
| `.react <emoji>`  | 加 reaction                                                                      |
| `.link`           | 回显该资源的链接                                                                 |
| `.close [文本]`   | 关闭 issue / PR，可附一句评论                                                    |
| `.base <分支>`    | 修改 PR 的 base 分支                                                             |
| `.merge [标题]`   | 合并 PR（merge commit）                                                          |
| `.rebase [标题]`  | 以 rebase 方式合并 PR                                                            |
| `.squash [标题]`  | 以 squash 方式合并 PR                                                            |
| `.help`           | 列出**当前这条消息**支持的快捷操作                                               |

不同事件支持的操作不同（例如 `.merge` 仅对 PR 有效）；对某条消息使用它不支持的操作时，会提示可用列表。所有写操作以引用者绑定的 GitHub 身份执行，未绑定时会引导其先授权。

### 引用回复的两层时限

「消息 → 可执行操作」的映射分两层存放：

| 层 | 存放位置 | 时限 | 说明 |
| --- | --- | --- | --- |
| 热 | 内存 | `replyTimeout`（1 小时） | 同步命中，零开销 |
| 冷 | 数据库 | `replyColdTimeout`（7 天） | 内存未命中时回查，命中后重新载入内存 |

两层各自独立过期：条目从内存消失后，数据库里的行仍在，因此**重启机器人、或引用几天前的推送消息，快捷操作依然可用**。冷层过期的行在每次启动时清理一次，没有定时任务。

数据库不可用时，一切降级为纯内存行为（不影响推送，也不影响热层内的引用回复）。

## 命令参考


| 命令                                     | 说明                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `github.authorize`（别名 `github.auth`） | 通过 OAuth 绑定 GitHub 账号                                                               |
| `github.whoami`                          | 查看自己绑定的 GitHub 账号（实时查询；agent 以此确认群友身份）                            |
| `github`（别名 `gh`）                    | 显示 GitHub 相关指令的帮助                                                                |
| `github.subscribe [repo]`                | **当前频道**订阅管理：`-l` 列出、`-a` 订阅、`-d` 取消订阅                                 |
| `github.filter <repo> [...events]`       | **当前频道**对该仓库的事件过滤：无选项查看、`-x` 关闭、`-i` 恢复                          |
| `github.registry [repo]`                 | **全局**注册表（webhook）管理：无参数列出已注册仓库、`-a` 注册、`-d` 删除并移除所有频道的订阅、`-s` 注册后顺带订阅当前频道 |
| `github.issue <title> [body] -r <repo>`  | 新建一个 issue                                                                            |
| `github.star <repo>`                     | star 一个仓库                                                                             |

> `github.subscribe` 的 `-a` / `-d`、`github.filter` 的 `-x` / `-i` 默认需要 authority 2。

## 支持的事件

`push`、`issues`、`issue_comment`、`pull_request`、`pull_request_review`、`pull_request_review_comment`、`commit_comment`、`create`、`delete`、`fork`、`milestone`、`star`。

机器人自身产生的评论（例如通过引用回复代发的评论）在被 webhook 推回时会自动去除签名，不会造成重复噪声。

## 屏蔽自动程序

`filterBots`（默认开启）会丢弃**由自动程序触发**的一切事件 —— renovate 一次开十几个 PR 时连带产生的建分支 / 删分支 / PR / 评论全部静默。

判据有两条：

1. **`sender.type === 'Bot'`**：凡以 GitHub App 身份动作的账号都命中（`renovate[bot]`、`dependabot[bot]`、`github-actions[bot]` 等）。这比匹配 `[bot]` 后缀可靠——少数 App 身份的 login 并不带该后缀（如 Copilot）。
2. **`extraBotLogins` 名单**：跑在**普通用户账号**上的自动化（自托管 Renovate 用的 PAT 账号、老式 CI 账号）在 payload 里就是 `type: "User"`，无法自动识别，需要手动列出其 login（大小写不敏感）：

   ```yaml
   extraBotLogins:
     - renovate-bot
     - my-ci-account
   ```

判据是**触发事件的人**，而非内容作者：人类合并 bot 提交的 PR、在 bot 开的 issue 下回复，这些消息**仍会推送**。

被丢弃的投递会记一条 debug 日志（含事件名与 sender），排查「某条事件为什么没推」时可开 debug 级别查看。

## 草稿与连发

**草稿 PR 不推送**：以草稿打开、转回草稿、在草稿上请求评审都静默；作者标为 ready for review 时推一条完整通知（标题、正文、分支），相当于草稿的「打开」。

**连发折叠**：同一人（对同一组频道）在 `burstWindow` 内的前 `burstLimit` 条照常推送；之后的先攒着，发送者安静 `burstQuiet` 后、最迟首条被攒起后 `burstWindow` 内，合成一条摘要发出，每个事件一行。摘要本身算一条，持续刷屏的人每停顿一次得到一条摘要。被折叠的事件不能引用回复（摘要不带快捷回复上下文）；计数只在内存里，重启时攒着的摘要会丢。

**star 汇总**：star 从不单条推送。按仓库攒起来，没人再点 `starQuiet` 后（最迟首个之后 `starWindow`）发一条 `org/repo +3 stars: alice, bob, carol (total 45 stargazers)`。发出前取消 star 的人会从名单里划掉；同一人同一仓库 24 小时内只播报一次，反复点 star / 取消刷不了屏。

## 工作原理

- **账号绑定**：`github.authorize` 生成带一次性 state 的授权链接；用户在浏览器授权后，回调路由用 code 换取 access / refresh token 并与其聊天账号关联。请求失败时呈现自带的结果页而非空白错误。
- **事件推送**：`github.registry -a` 调用 GitHub API 在仓库上创建 webhook 并记录其 secret；每次投递用该 secret 校验签名后，按订阅关系渲染并广播到相应频道。
- **引用回复**：广播时，插件把「消息 → 该事件支持的操作及对应 API 地址」的映射同时写入内存（`replyTimeout`）与数据库（`replyColdTimeout`）；当用户引用某条消息时据此定位资源并执行操作，内存未命中则回查数据库。详见上文「引用回复的两层时限」。

## License

[MIT](./LICENSE)
