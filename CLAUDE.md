# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

SILI 是基于 [Koishi](https://koishi.chat/) 的群聊机器人，主要部署在官方 QQ bot，也支持 Discord / KOOK / DingTalk / 卫星等。

Runtime: **bun**（dev 与生产统一）。bun 同时是包管理器和运行时——`bun ./src/index.ts` 直接跑 TS/JSX，取代了过去的 tsx。`engines.node >= 24.11` 说的是所需的 Node API 兼容级别（部分原生 API 依赖；bun 自带 CJS 兼容运行时，koishi 的 CJS loader 才跑得起来），**不代表要装 Node —— 容器里没有 node 二进制**，`process.versions.node` 由 bun 的兼容层提供。JSX 经 `src/satori-jsx/` 的 shim 暴露具名导出（satori 是 default-only ESM，严格 loader 直接 import 具名会失败）。

**SILI 命令前缀按部署不同**：生产环境是 `!`、测试 / 本地 dev 是 `;`。本文档示例命令一律不带前缀（写 `chat` / `debug.event` / `llm.compact`），按你所在环境补上即可。

## Scripts

| | |
|---|---|
| `bun start` | 生产启动 |
| `bun dev` | 本地开发（`bun --watch ./src/index.ts`） |
| `bun test` / `npx vitest run` | 跑全量测试一次 |
| `bun test:watch` / `npx vitest` | watch 模式 |
| `npx vitest run <path>` | 跑单个文件 / 目录 |
| `npx tsc --noEmit -p .` | 类型检查（见下方「已知 tsc 噪音」） |
| `bun run format` | prettier 格式化 `src`（脚本已限定到 `src`，不碰根目录 docs/config）；`bun run format:check` 只校验不改 |

测试在 `__tests__/` 子目录里，与被测代码同级 —— 大部分目录都自带一个（`src/plugins/llm/__tests__/`、`src/utils/__tests__/` 等）。

## 代码风格 & 已知 tsc 噪音

**格式化**：`.prettierrc.cjs` 配了 `@trivago/prettier-plugin-sort-imports`，import 有分组顺序（`dotenv → koishi → node: → @/ → ~/ → $utils/ → @koishijs/ → koishi- → 第三方 → 相对`，组间空行）。format 脚本只跑 `src`（根目录 docs/config 不归 prettier 管）。注意 `src` 里仍有一批历史文件未格式化，所以 **别整体跑 `bun run format`（会 reformat 历史文件、污染 diff）——推送前只格式化本次改动过的文件**，单独作为最后一笔提交，别混进功能 diff。

**已知 tsc 噪音**：`npx tsc --noEmit` 会报若干 `ctx.plugin(...)` 的 `No overload matches this call`——koishi 4.9 前后一次较大的类型调整所致，命中的是几个停更的老第三方插件，**不影响实际运行**。别把它们当成自己改动引入的错误。另一类是 `plugins/` 下控制台插件（llm-admin、llm-dashboard、qqbot-admin、sticker-admin、feedback、linux-admin）的 `ctx.console.addListener('xxx/...')` 报错：要么是事件名 `not assignable to parameter of type 'keyof Events'`，要么是处理函数返回 `Promise<...>` 与 `Events` 里声明的同步返回类型不匹配。`@koishijs/console` 的 `Events` 类型扩展在本仓库对各插件生效不全，同样不影响运行。

## 路径别名（tsconfig）

```
@/*       → src/*
~/*       → src/plugins/*
$utils/*  → src/utils/*
```

非标准的 alias 集合，平时 grep / import 时注意。

## JSX

JSX 不是 React。`tsconfig.json` 里 `"jsxImportSource": "@satorijs/element"` —— `.tsx` 文件里的 JSX 编译成 satori h-elements（`<image src=...>` / `<at id=...>` / `<random>...</random>`），是 koishi 发消息的原生表示。**不要当 React 用**（没有 useState / Fragment 语义不同 / 等等）。

## 顶层结构

```
src/
├── index.ts            入口：解析 profile → 加载 env → 创建 app → 安装 profile → 启动
├── bootstrap.ts        env 加载、App 与核心服务（server、数据库）
├── profiles/           v5 安装入口、插件配置和公共初始化
├── adapters/           自研适配器（minecraft）
├── modules/            进程级辅助（logging / firewall / fallback handler …）
├── services/           对外注入式服务（html 渲染、QQ NT emoji reaction、piggyback…）
├── utils/              纯函数工具
└── plugins/            业务插件（一个文件 / 一个目录 = 一个 koishi plugin）
    ├── llm/            ← 自研 LLM agent 栈，整个项目最重的部分（独立 README）
    ├── debug/          调试命令（`debug.*`，authority 3+）
    ├── mediawiki/      MediaWiki 查询
    ├── pixiv.ts        Pixiv 图片
    ├── dice.ts         骰子
    └── ...             （每个文件就是一个 koishi 命令插件）
```

在 `src/plugins/` 实现插件，在 `src/profiles/v5.ts` 的 `served` 上下文注册。该上下文负责官方 QQ 的群与私聊访问控制。公共命令和账户绑定入口由 QQ 守卫单独放行。入群广告过滤挂在根上下文，收到官方 QQ 入群事件即可运行。

唯一 profile 为 `v5`。入口按 `--profile=v5`、`SILI_PROFILE=v5`、默认值的顺序读取，之后才加载 dotenv。NapCat 在配置了 `ONEBOT_SELFID` 的实例中用于旧账号绑定。

## QQ 官方接口文档

查官方 QQ bot 的接口、事件、错误码时，`git clone --depth 1` <https://github.com/koishi-shangxue-plugins/koishi-plugin-adapter-qq-crack-qqwiki> 后本地 grep。它每天从 bot.q.qq.com/wiki 爬一次存成 markdown，按中文目录组织（`服务端接口/`、`起步指南/`），比线上 wiki 好检索。官方源仓库 `tencent-connect/bot-docs` 停更于 2025-04，别用。

## Koishi 指令命名

父指令一旦接受参数，`父 子` 的空格写法就会失效（koishi 解析到带参数的指令就不再向下找子指令），子指令只能用 `父.子` 调用。要挂子指令的父指令不要带参数；需要「指令名 + 参数」的用法时，父指令做成不带参数的命名空间（如 `mw`），参数指令用 `mw/wiki [title]` 挂在下面。现有的 `wiki`、`pixiv` 已踩此坑，为兼容用户习惯保持现状，新功能不要照抄。

## LLM 插件特别说明

`src/plugins/llm/` 是项目最重的子系统。改它之前必读两份文档：

- `src/plugins/llm/README.md` —— 子模块清单 + 一次 chat 的端到端流程图
- `src/plugins/llm/CLAUDE.md` —— Claude 编辑须知（DB schema 陷阱、协议中央目录、provider 适配差异等踩坑点）

Claude Code 进入该目录工作时会自动叠加加载那份 CLAUDE.md。

## Docker 镜像是纯运行时基座

`docker/sili-core.dockerfile` 产出的镜像**只含 OS、字体、Chrome 的系统依赖库和 bun**。三样东西不在镜像里：

| | 在哪 | 谁负责填充 |
| --- | --- | --- |
| 源码 | compose 挂载宿主目录 | 宿主 `git pull` |
| `node_modules` | named volume `sili_node_modules` | `scripts/docker-entrypoint.sh` |
| Chrome 本体 | named volume `sili_puppeteer_cache` | 同上 |

所以**改依赖、升 puppeteer 都只需要 restart，不必重新构建镜像**；只有动字体、系统库、bun 版本时才需要 rebuild。

改 Dockerfile 前先读文件头的注释，几条硬约束：

- **别把 `node_modules` 或 Chrome 装回镜像**——会被 volume 遮蔽，纯属浪费层。
- **别加 `VOLUME /root/.cache/puppeteer`**——匿名卷每次容器重建都遗留一份约 370 MB 的孤儿，且复用旧卷会遮蔽新版 Chrome。
- **`libgbm1` 拉进来的 mesa + libllvm20（约 178 MB）是镜像最大的单块，不要动**——那是 headless Chrome 的软件渲染栈，删了 HTML 渲染直接废。
- **`git` 是运行时依赖**，`version` 命令要跑 `git rev-parse --short HEAD`。
- **`bun install` 必须带 `PUPPETEER_SKIP_DOWNLOAD=true`**——puppeteer 在 bun 的默认信任列表里，postinstall 会照跑，直连被墙的 `storage.googleapis.com` 且不认 `PUPPETEER_DOWNLOAD_BASE_URL`，整个 install 会挂在 DNS 超时上。浏览器一律由 `puppeteer browsers install chrome --base-url` 走国内镜像装。

首次部署 / 换机器时两个 volume 是空的，要下约 400 MB 依赖 + 375 MB Chrome。生产切换时先用一次性容器预热，避免服务空窗：

```bash
docker compose run --rm --no-deps --entrypoint bash core -c \
  'PUPPETEER_SKIP_DOWNLOAD=true bun install --frozen-lockfile && bun puppeteer browsers install chrome --base-url "$PUPPETEER_DOWNLOAD_BASE_URL"'
docker compose up -d --force-recreate core
```

`.dockerignore` 用的是「全部排除 + 显式放行」的白名单写法，新增需要进构建上下文的文件时记得加进去。

## 本地开发偏好

本机部署 + 容器操作 / 日志位置 / restart 流程等环境特定的事写在 `CLAUDE.local.md`（gitignore），由各部署环境各自维护。

@CLAUDE.local.md
