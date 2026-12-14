# 自主任务、执行循环和任务图

## 使用入口

在「自动化 → 编排 → 自主任务」创建。深度编排的计划也能交给自主任务，原有工作流仍可选。Bot 讨论可带入选定发言，交接前能核对角色、引用与任务目标。重用一次任务的设置时，需要重新检查引用，写入许可不会沿用。

| 场景 | 选择 | 结束条件 |
| --- | --- | --- |
| 查一项明确的表格值、JSON 字段或受支持的计算 | 本机查值 | 证据唯一时给出答案，证据不足就停。没有模型调用 |
| 需要查证或解释，可能涉及多个来源 | 只读调研 | 按需并行搜集，汇总和独立复核。单值任务可选本机优先，不能确定时再请模型判断 |
| 改代码且项目可信 | 修改并验证 | 审阅变更与验证命令，明确批准后写入，检查通过再复核。需要再次修改时重新审批 |

Persistent 是交互会话的一项设置，见 [Effort 与 Persistent](effort-ultracode.md)。自主任务按图执行，有自己的暂停、恢复、结束和资源限制。二者不会在同一任务上叠加两套续跑循环。

## 实现分工

- **宿主**在 `server/src/harness/controller.ts`。它验证请求、绑定工作区和模型、执行工具、保存阶段记录并处理审批、中止、暂停与恢复。`server/src/orchestra/service.ts` 用原有运行列表和互斥锁管理自主任务。`orchestra.host.options`、`orchestra.host.start`、`orchestra.host.pause`、`orchestra.host.decide` 走 WebSocket，恢复和取消沿用编排接口。
- **执行循环**在 `loop.ts`。工具输入经过校验，查找、读取、局部证据提取、单值证明和文件变更由宿主执行。`focus.ts` 只对满足条件的局部查询摘取原文。`proof.ts`、`table.ts` 与 `facts.ts` 负责本机核验，要求证据可追溯。相互矛盾、多行引号、歧义或超出规则的计算不得贸然推断。
- **执行图**由 `graph.ts` 构造。计划和调查分支先执行，依赖满足后汇总。修改请求额外经过审批、写入和验证。失败时可以产生修正节点。独立复核和交付前再次检查版本。暂停、取消、待批准或结果未知时不能宣告完成。
- **调度**由 `server/harness-kernel/lib.rs` 的 Rust 代码控制。它通过 `kernel.ts` 调用固定的无导入 Wasm 模块，使用 64 位依赖掩码检查最多 64 个节点。拓扑布局可以复用，节点完成状态、上下文、许可和答复都要重新计算。`slots.ts` 和 `tickets.ts` 负责并发与取消，旧工作流也要占用相应的执行名额。应用仍然使用 Node、React 和 Electron。
- **模型传输**在 `model.ts`。直接使用已配置的 API 模型或支持的本机模型。把任务中选定的模型、版本和来源绑定在一起，分支可指定不同模型。支持的协议和模型由 options 返回。只收流式 Responses 的端点和连接向导共用读取器，详见[快速连接](quick-connect.md)。

## 执行边界

1. 文件操作按项目根、忽略规则、路径与链接检查。模型看见文件片段不等于拥有写权限。写入前核对读取凭据和文件版本，外部修改会阻止陈旧提案。模型不能通过参数提供任意 shell 命令。
2. `presets.ts` 是验证命令的唯一清单。界面展示和实际执行共用参数，选择的 Node、npm、Cargo、Go 或 pytest 会运行项目里的代码。只在信任该项目后批准。程序不会提供操作系统级隔离。
3. 输入模型的上下文需按任务控制。给 Bot 的私有设定和给任务图的可见引用分开。转给 API 的目标、引用和文件片段仍会到达选择的服务商。在给用户导出的诊断里检查有没有路径、原文、密钥和命令输出。
4. `availability.ts` 对暂时无法调用的模型处理有限重试。暂停时保存当前阶段，恢复时重新校验工作区。写入和测试可能已经产生外部影响，遇到执行结果未知必须停在可检查的状态。不要把重试模型调用的逻辑套用到有副作用的步骤。
5. 本地查值、减少请求、减少传输量和上游前缀缓存分别计量。缓存读取率用有有效计数的输入加权。厂商把缓存读取从 input 拆出时先归一化。缺失计数不能补零，不能把 0 次调用报成 100% 命中。比较时同时看答对数、计量覆盖、总输入、总输出、总耗时和失败情况。

## 并发显示

网页端用 `/ws?stream=display-v1&frames=1` 同时选择文字合并和多会话合包。每个会话的文字、思考块、块序号和上级工具分别处理。第一段和停顿后重新出现的第一段立即发出。后续文字最多等一个 30 ms 的批次。同批有多个会话时，只用一个 `display` 消息发送，窗口按顺序分发原事件。工具输入、审批、停止和请求回复先刷新待发文字。监听原始事件的客户端没有选择合并，继续收到原消息。

前端收到内容就更新会话数据。可见的流式文本直接通知订阅它的组件。另一个会话位于前台且当前会话不在任何可见分屏时，纯文字的全局刷新间隔可放宽到 240 ms。工具调用和会话状态仍即时通知。用同一机器比较时，保留输出速率、包数、主线程占用、输入到下一帧的延迟、CPU 和内存各自的读数。macOS 与 Linux 的 `ps` 采样报告 RSS，不代表进程独占的内存。

对话输入时只更新当前输入框的草稿订阅，消息列表和工具面板忽略纯草稿变更。旧消息的操作按钮按会话快照共用一次逆序查找，避免为每一条消息复制后面的历史。输入事件会优先获得一次绘制机会，连续输入时仍会刷新模型文字。此策略不改变权限、停止和工具事件的先后次序。

## 验证

安装和一般构建直接读 `kernel.generated.ts`。修改 Rust 代码时才需要准备 Rust 工具链与 `wasm32-unknown-unknown` 目标。生成后提交源和生成物，使用相同 Rust 版本运行 `node scripts/build-harness.mjs --check` 检查字节一致性。此次生成使用 rustc 1.100.0。

```sh
npm run typecheck
npm test
npm run build:all
node --import tsx --test scripts/harness-relay.test.mjs
node --test scripts/lib/linux-cpu.test.cjs
node scripts/harness-runtime.mjs
node scripts/harness-smoke.cjs --offline
node scripts/harness-smoke.cjs --room
node scripts/studio-smoke.cjs --exercise-plan
node scripts/persistent-smoke.cjs --ui
node scripts/persistent-smoke.cjs --memory
node --import tsx scripts/harness-quality.mjs --extended
node --import tsx scripts/harness-quality.mjs --transfer
node scripts/harness-bench.mjs
node --expose-gc scripts/harness-history.mjs
node --import tsx scripts/context-bench.mjs
node scripts/perf-busy.cjs --check-draft --no-walk --seconds 16 --after 30 --history 600 --convs 300 --rate 150 --parallel 4 --panel none
node scripts/perf-busy.cjs --seconds 14 --after 5 --parallel 4 --rate 150 --panel none
node scripts/perf-busy.cjs --seconds 14 --after 5 --parallel 1 --rate 1200 --panel none
```

`perf-busy.cjs` 的默认输入测试记录延迟和焦点。`--check-draft` 只在离屏窗口输出期间模拟键入。它逐次核对输入框、会话草稿与预期内容，并在任务结束后再检查。内容、事件数或并发数不匹配会导致测试失败。`summary.json` 的 `draftAudit` 只记录计数和判定。`--no-walk` 关闭 React 组件遍历。两次对比要使用相同参数与同一版采样器。

`harness-runtime.mjs` 直接加载构建产物，检查 Responses 流、工具参数、持续执行、任务图和多会话输出。它只依赖 Node 和本机已构建的项目。在三平台 CI 中独立运行，结果写入每个平台的 `harness-runtime.json`。

`persistent-smoke.cjs` 默认使用独立的临时目录和回环中转。加 `--ui` 检查模型设置和 Effort 菜单，加 `--codex` 会调用已安装的 Codex CLI。单独运行 `--memory` 约需三分钟，依次完成四个对话，保持默认设置空闲 125 秒，再在临时目录里开启「节省内存」，等待服务的例行回收。记录服务端派生进程的数量和合计 RSS，排除服务主进程和 Electron。回收后保留最后一个对话，逐一恢复其余三个并核对上轮问答。RSS 含共享内存，不能当作系统净空闲内存的变化。

`harness-quality.mjs` 默认使用脚本化对照，检验流程。要测模型能力需显式给可信的本机 GGUF 路径。多次重复同一题不能计作多道独立题。Windows 兼容层数据和原生 Windows 必须分栏报告。

`harness-relay.mjs` 的付费实测需要 `--live`、`--base`、`--model` 和进程环境变量 `CW_RELAY_KEY`。基础地址包含服务商的 API 前缀，例如 `https://example.com/v1`。协议可选 `chat`、`responses`、`responses-stream`。相同的 `--seed`、`--rows` 与 `--rounds` 下，`--scenario prefix` 用整表，`focused` 用生产摘取器，两者采用相同 JSON 要求并另记单值正确数。`exact` 经过自主任务图，单值允许本机核验。`handoff` 配合 `--panel` 指定两个不同的辅助模型，检验分角色交接、固定测试和最终复核。不要把环境变量、用户文件或会话记录放进测试输出。
