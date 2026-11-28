# dsh-session-search

[English](README.en.md) | [简体中文](README.md)

**GitHub:** [dust-iny/dsh-session-search](https://github.com/dust-iny/dsh-session-search) · [English README](https://github.com/dust-iny/dsh-session-search/blob/main/README.en.md)

DeepSeek Harness 的**会话内查找**：在会话里按 `Ctrl+F` 打开一个可展开的查找栏，高亮全部命中，并**精确跳到那一处文字**——每一条结果都对应屏幕上真实渲染的一个文本片段，跳转就是把该片段居中并加亮，不存在“跳个大概”。

它把 [dsh-session-find](https://github.com/fomalhaut1998/dsh-session-find) 与 [dsh-conversation-find](https://github.com/ACGNnsj/dsh-conversation-find) 两个插件的长处合在一起：

| 来自 | 采纳的能力 |
|---|---|
| dsh-session-find | 会话级面板：来源标签（你 / 助手 / 思考 / 工具调用 / 工具输出 / 系统）、按「第 N 轮」分组、正文 / 全部两种搜索范围、`Aa` 与正则开关 |
| dsh-conversation-find | 类浏览器的 `Ctrl+F` 浮层、输入即搜、`当前/总数`、上一个/下一个、`Esc` 关闭、全量高亮、按命中位置居中 |

## 跳转是怎么做到精准的

1. **范围是“屏幕上真实渲染的行”**：从对话滚动容器里取所有 `[data-chat-node-key]` 行（这个视图中行并不一定在 `[data-chat-flow]` 内部），逐行把文本节点拼成可回溯的字符串再匹配。因此每个结果都对应一个真实 Range，计数也是屏幕上真实存在的处数。
2. **来源与轮次**：行的 `data-chat-flow-kind` / `data-chat-group-part` / `data-chat-turn` 决定它的来源（你 / 助手 / 思考 / 工具调用 / 工具输出 / 系统）与「第 N 轮」。
3. **落点**：命中记录自己的行与行内序号；点击时在该行重新定位到同一处，把这段文字 `scrollIntoView({block:'center'})` 居中，再用 CSS Custom Highlight 单独加亮（`::highlight()`，不改 DOM、不碰输入框）。
4. 行若被折叠的步骤藏在 `hidden` 里，会先展开对应的披露控件再定位。

### 关于计数

`当前/总数` 与结果列表只统计**当前已渲染**的命中；哪类来源参与搜索由下方的来源开关决定（默认全开）。同一段文字不会因为被多个节点重复承载而重复计数。

## 安装

本地目录安装（本机已装好，可重复执行以更新）：

```sh
dsh plugin --profile desktop add file:D:/path/to/dsh-session-search
```

或在「插件」页里安装该目录。装完刷新一次页面（`Ctrl+R`）即可，无需重启。

## 用法

| 操作 | 键 |
|---|---|
| 打开 / 关闭查找栏 | `Ctrl+F`（macOS `Cmd+F`）；同时监听 `Ctrl+Shift+F`、`Alt+F`，宿主菜单抢走 `Ctrl+F` 时用它们 |
| 下一个 / 上一个 | `Enter` / `Shift+Enter`，`↓` / `↑`，`F3` / `Shift+F3`，`Ctrl+G` |
| 展开 / 收起结果列表 | 输入框右侧的清单图标（默认收起，展开时该按钮高亮） |
| 跳到第 N 条 | 点击 `3/56` 这个计数，输入序号后回车（`Esc` 取消） |
| 关闭 | `Esc` |

会话头部右侧还有一个放大镜按钮，效果与 `Ctrl+F` 相同——原生菜单截走快捷键时用它。

### 面板

- 顶部一行：搜索框、`当前/总数`、上一个、下一个、展开/收起、关闭。
- 工具行：`Aa` 区分大小写、`.*` 正则，紧跟 **来源筛选** `你` `助手` `思考` `工具调用` `工具输出` `系统` `其他` 七个开关；最右侧显示截断提示。
- 结果列表（默认收起）：按「第 N 轮」分组，每行带来源与轮次标签、命中词用黄色标出；点击任意一行即跳转。

来源开关默认只开 `你` `助手` `其他`（即对话本身）；关掉某一类，结果列表与全量高亮会同时排除它，全部关掉即为 0 条结果。勾选会被记住，刷新或下次搜索仍是你设的那一组。面板与输入框使用宿主主题令牌（`--dsw-alias-bg-*` / `--dsw-alias-border-*` / `--dsw-alias-label-*`），浅色与深色下都跟随界面。

## 偏好

`localStorage` 只存三类东西，不含会话内容：

- `dsh-session-search:query:<sessionId>`：每个会话各自的最近查询词；
- `dsh-session-search:roles`：来源筛选开关的组合；
- `dsh-session-search:match-case`、`dsh-session-search:regex`：两个开关。

## 已知限制

| 限制 | 原因 |
|---|---|
| 只搜**已渲染**的内容 | 折叠步骤里的文字与尚未加载的旧消息不在列表里；先展开/上滚再搜即可（落点会把被折叠的行展开） |
| 同一行里重复极多、上下文又无法唯一区分时，落点可能差一处 | 此时按行内序号定位 |
| 结果最多列 300 条 | 面板是滚动列表；超出时提示已截断 |
| 与其它抢 `Ctrl+F` 的插件互斥 | 同一时间只应有一个查找面板响应快捷键 |

## 结构

```
package.json        # dsh.bundle.patch + dsh.client{platform,immediately,inject} + exports["./client"]
cordis.patch.yml    # 一条 inert Host 行
index.js            # 宿主半边：空实现，让 bundle 行能挂载
client.js           # 全部逻辑：查找栏 + DOM 检索 + 高亮 + 精确跳转
locale/{zh,en}.json # 插件页展示用的标题与描述
icon.svg            # 插件图标
smoke.test.mjs      # 开发期冒烟测试（不随插件运行）
```

挂载点：`conversation.session.header.utilities`（session 作用域），该槽位提供 `useChat` 与 `sessionId`。

## License

MIT
