# 制作自己的课程包

一个课程包对应一次会议或一组相关场景。先用完整示例跑通，再替换为自己的内容。以下命令在仓库根目录执行，目标目录应为新目录。

```sh
cp -R packs/demo ../my-private-pack
ENCORE_PACK=../my-private-pack npm run check:pack
ENCORE_PACK=../my-private-pack npm start
```

也可把 `ENCORE_PACK=../my-private-pack` 写入未跟踪的 `.env`。路径相对于仓库根目录，也可填绝对路径。服务只在启动时加载，不会通过网页上传或修改源资料。请把私人包放在仓库外。直接修改 `packs/demo` 下已跟踪的文件会把你的内容带入 Git 变更。

## 从纪要到练习

1. 从允许使用的纪要里挑几次你想重来的交流，给每段起一个稳定的英文 ID。把长背景压缩成几句与本段目标相关的英文。
2. 区分说过的话、可供尝试的表达与虚构的搭档反应。每段挑两句想换种说法的原话，设计三个逐步深入的问题，另写一段从具体细节延展开的短对话。
3. 为每条示范生成或自行录制可使用的 MP3。请确保台词改变时也替换音频。应用不会自动读取云端会议或合成新课件。
4. 验证课程包、启动、试听并实际跟练。检查器验证结构与所需音频存在，不判断台词是否一致。

## 文件约定

| 文件 | 需要填写的内容 |
| --- | --- |
| [pack.json](../packs/demo/pack.json) | `version` 为 1。`id` 区分偏好，`title`、`date`、`avatar` 用于展示。`partner` 是搭档称呼。`partnerLabel`、`learnerLabel` 显示在背景页。`role`、`learnerRole` 和 `background` 使用简短英文，供角色扮演。 |
| [scenes.json](../packs/demo/scenes.json) | 按顺序列出场景、时间范围、上下文、目标、三个表达锚点和三轮问题、提示与回答。`quote` 是补充原句，`rewrite` 为替代表达。 |
| [lessons.json](../packs/demo/lessons.json) | 以场景 ID 为键。`seed` 是实时模式用到的英文摘要。`dialog` 为六句交替对话，搭档先说。`moves` 对应学员三次回应。`fork` 与 `extra` 提供延展方向和例句。 |
| [phrases.json](../packs/demo/phrases.json) | 每幕两句原话。各自提供时间、表达要点、随和版 `casual`、清晰版 `clear`、亲切版 `warm`。 |
| `voice/` | 为当前课程提供每幕 23 个本地音频文件。 |
| `recordings/` | 私人课程首次启动自动创建。请勿与其他课程共用。 |

场景 ID 以小写字母开头，只使用小写字母、数字和连字符。对应的三个 JSON 表和 `topicFocus` 需使用同一组场景 ID。`units` 每两个场景设置一个单元标题，最后一个单元可只有一幕。`topicFocus` 为每幕指定一项技能，可选 `followup`、`priority`、`story`、`stance`、`tradeoff`、`trust`。

`sources` 允许留空。每个引用用 `"notes": ["https://example.org/meeting", "会议说明"]` 这样的键值对，`lessons.json` 的 `source` 填引用键数组。`minutes` 是可选的会议原文入口。链接仅从浏览器打开。`credits` 说明材料出处。`redactions` 填需要在文字教练请求里遮盖的姓名和别名。此列表不会连同提示词发给模型，实时角色指令和语音不受此过滤，请自行精简敏感背景。

## 每幕的 23 个 MP3

下表中 `id` 替换为场景 ID，序号从 0 开始。

| 文件名 | 台词 | 数量 |
| --- | --- | --- |
| `id-0.mp3` 至 `id-2.mp3` | `turns[i].question` | 3 |
| `id-answer-0.mp3` 至 `id-answer-2.mp3` | `turns[i].answer` | 3 |
| `id-example-0.mp3` 至 `id-example-2.mp3` | `anchors[i].example` | 3 |
| `id-dialog-0.mp3` 至 `id-dialog-5.mp3` | `dialog[i]` | 6 |
| `id-phrase-0-casual.mp3` 等 | 两条 `phrases` 分别搭配 `casual`、`clear`、`warm` | 6 |
| `id-extra.mp3` 和 `id-rewrite.mp3` | 话题延展示范和补充改写 | 2 |

## 目录与端口隔离

`npm start` 读取 `PORT`，默认为 3971。私人包可用 `ENCORE_DATA` 改变录音目录。`npm run demo` 强制加载示例，端口取 `ENCORE_DEMO_PORT` 或 3972。示例音频记录只使用 `ENCORE_DEMO_DATA` 或默认的 `data/demo/recordings`。不要把两个目录设成相同路径。发布前请检查 `git status` 和 `git diff --cached`，确认只包含可公开的课程。
