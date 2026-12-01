# CLAUDE.md

本文件给 Claude Code / Codex 在本仓库中工作时使用。

## 项目定位

Sider2Claude 是 Anthropic Messages API 兼容代理，目标是让 Claude Code 能通过本服务获得完整的 Anthropic 能力外观。

当前落地方案：

1. 普通 Claude 对话由 Sider 提供。
2. 混合路由的 conservative/pro 将客户端工具交给原生 Anthropic 兼容端；max 可先尝试 Sider 文本契约。主控开启后由 Sider 规划和选型，客户端执行。
3. 兼容后端默认模型为 `deepseek-v4-flash`，由 `DEEPSEEK_*` 配置，也可使用 GLM 等兼容模型。
4. 对外始终保留客户端请求中的 Claude 模型名。
5. DeepSeek 返回的 `thinking`、`redacted_thinking`、`tool_use` 内容块必须按 Anthropic Messages 结构透传。
6. 发往 DeepSeek 的历史工具轮必须先转录为文本，避免上游在 thinking 模式下要求完整 `content[].thinking` passback。
7. cc-switch 的数字窗口标签在 Sider 查找和发送时剥离，主控历史、任务、重放及限流共享基础名；对外保留请求名。
8. 明确的无工具 XML 安全分类在配置兼容后端时优先走该后端，不被主控抢占、不回退 Sider。显式 thinking disabled 在 JSON 和 Deno 真流式路径兑现。

当前指南：[项目说明](README_CN.md)、[用户指南](docs/用户使用指南.md)、[API 参考](docs/API参考.md)、[文档目录](docs/README.md)。带日期的探测只说明当时环境，不替代当前源码行为。

## 开发命令

### Sider 主控模式（2026-10-08 实证开发）

- `SIDER_CONTROLLER=true` 优先于下文的普通 `pro/max/conservative` 路由，Sider 保持规划、创作和工具选型权；工具由 Claude Code/MCP 执行，不把业务回合整体交给 GLM。
- 两套运行时主控开启后默认接管 JSON 和 SSE，`SIDER_CONTROLLER_STREAMING=false` 可退出流式接管。Deno 管理接口 `/stats/strategy` 可同时传布尔 `controllerStreaming`，覆盖值等待 KV 落库并优先于旧环境变量；路由与看板均解析有效值。新增输入上限默认 Deno 6000、Bun 14000 字符。
- 分类旁路识别 system 中明确的分类用途与 `<block>`／`<severity>`，且请求不含工具。保留完整 system、实际判定和错误，不伪造允许；回归是套件15和 `safety-classifier.test.ts`。
- 入口是两套 `utils/sider-controller.ts` 和 `controller-http.ts`；Deno KV、Bun SQLite 保存任务、父消息、工具关联、正文引用和账号租约。参数不能靠宽松 JSON 修补；完整工具结果必须续轮回到同一 Sider 会话。
- 并发额度实测按模型隔离（2026-10-24 直连 probe：同模型两路并发必有一路 1101，sonnet+haiku 三轮全部并行；250ms 间隔连续 12 次无 1101/1135）。账号池由 `SIDER_AUTH_TOKEN` 与 `SIDER_AUTH_TOKEN_1..8` 提供，最多 8 个，并按 JWT `user_id` 归并——同一账号的多个 token 并发仍会 1101，只能算一个账号。租约键 `account:<账号键>:<model>`。任务写入 `account` 后必须由同一账号续轮，只有尚未建立 `cid` 的新任务可换账号；账号被移除时返回 503，不能改投；旧版按 token 哈希写下的绑定会自动迁移。
- 主控 SSE 在**无工具且无 `stop_sequences`** 时把 Sider 文本增量实时转发（`ControllerTextSink`，`controller-http` 统一收口块生命周期）；带工具时仍整段缓冲后还原，防止文本调用行泄漏；带 `stop_sequences` 时也缓冲，服务端才能正确截断。已流出的内容不能撤回，因此一旦吐字就不再走连接重试；错误发生时先关闭已打开的文本块再发 `error`。
- 主控流式请求在首个内容产出前不提交 HTTP 头（提交窗口默认 20 秒，`SIDER_CONTROLLER_STREAM_COMMIT_MS`，0 为立即提交）。窗口内的失败（1135、冷却、登记检查点）返回真正的 HTTP 错误并带 `Retry-After`；否则客户端只能在 200 流里看到 `error` 事件，拿不到退避时长，会 1 秒后盲目重试。OpenAI／Gemini 协议层经 `protocolErrorResponse` 保留状态码与 `Retry-After`。
- Hermes 0.21 接入见 `docs/Hermes接入与Sider验证.md`。主控实际投递同时受字符和18000 UTF-8字节预算约束，按码点分片；检查点绑定分片边界，边界变化重新登记完整原文。工具执行仍在客户端。
- 部署环境的非流式主控请求总期限约 70 秒（流式默认 600 秒）。超时返回 400 并要求改用 `stream=true`，不能返回会诱发重试的 502；上下文登记进度类 429 与真实上游错误原样保留。长 Write 等耗时任务应使用流式。
- Opus 5.5 和 Sonnet 5.5 已实测工具契约、多轮失败恢复、长 Write 及 StoreContent→WriteFromRef。旧版 Opus 的历史额度数据不能作为硬排除 Opus 5.5 的依据。推理事件存在不等于 Anthropic thinking 预算参数已被兑现。
- 真实 Claude Code 2.1.195 使用 JSON Schema 2020-12，校验器必须支持该方言。模型“已完成”自述不算验收；文件复制必须检查实际 Write 成功反馈、文件存在、JSON 项数和字节完整性。
- 大上下文先完整登记规范，执行前再次提供可容纳的完整 schema，不能先登记工具后用长规范淹没它。超大工具表分段登记；参数纠正必须带相关工具的完整定义。
- Read→Write 逐字复制的重复转义已实际复现。针对完整 JSON 的连续行号展示，代理保存去行号后的原文引用，禁止模型再生成该源正文；不猜测截断内容、编码、CRLF或未知尾部换行。
- Bun 默认10秒空闲期限会与10秒SSE心跳竞争，已实测修复为服务端255秒、主控5秒ping。上游仍用独立空闲/总期限，客户端ping不能刷新上游期限。
- 配置模板与边界见 `docs/Sider主控模式.md`；新增真实套件14和 `deno/test/integration/claude-code-controller.ts`。验收须明确零失败、零上游受限；`E2E_REQUIRE_ALL_PASS=true` 将受限也计为门禁未通过。保留首轮失败和修正记录，不能只展示成功重跑。

```bash
# Bun/Node 侧
bun run dev
npm run typecheck
npm run test:integration
npm run test:regression

# Deno 侧
deno task dev
deno task test
deno task check
deno task regression
deno task test:e2e
deno task probe:sider
```

`npm run test:regression` 是提交前必须跑的确定性回归入口。
`deno task test:e2e` 打的是真实实例（默认 localhost，可用 `E2E_BASE_URL` 指向已部署环境）。

## 远程发布与生产验证闭环

以下是本项目的发布硬约束（2026-10-09 已通过实际推送、自动部署和生产复验确认）：

1. **推送远程前，集成回归必须 100% 通过。** 所有适用套件必须满足
   `pass == total`、`fail == 0`、`upstream == 0`；`upstream` 只是故障归因，
   不是通过。必须使用 `E2E_REQUIRE_ALL_PASS=true` 执行真实集成门禁；遇到上游限流或
   网络抖动时等待恢复并重新取得一份完整的全绿报告，不能带失败或受限状态推送。
   确定性回归 `npm run test:regression` 也必须通过。涉及混合路由与 Sider 主控时，
   两种运行模式要分别验证，不能拿一套模式的断言套另一套配置。
2. **`main` 成功推送 GitHub 后，Deno 会自动拉取仓库内容并部署生产实例。** 通常约
   1 分钟后就绪；这只是经验等待值，不是 SLA。等待后轮询 `/health`，以返回 200 且
   `version` 中的 Deno deployment ID 片段发生变化为新版本真正上线的判据。若尚未
   变化，按 15 秒间隔继续检查，至少给部署/冷启动保留 3 分钟窗口，不能误测旧实例。
3. **生产实例地址属于非公开部署信息，不得写入版本管控、文档、示例、测试默认值或日志。**
   地址只能通过未跟踪的本地环境变量或 GitHub `DEPLOY_URL` secret 注入。新版本上线后
   必须对注入的生产地址做功能验证闭环：先做健康、模型、鉴权与 CORS 冒烟，再针对本次
   改动跑生产定向用例；高风险路由、会话、工具或协议改动应扩大到对应生产集成套件。
   只有生产验证通过并保留不含地址/凭证的报告证据后，迭代才算完成；失败则继续修复、
   全量回归、推送、等待部署、生产复验。

标准流程：`实现与测试 -> 100% 集成回归 -> push main -> 等待约 1 分钟 -> 确认部署标识变化 -> 生产功能验证 -> 记录结果`。

## 配置

统一配置读取由 `src/utils/env.ts` 和 `deno/src/utils/env.ts` 提供：

1. 运行时环境变量优先。
2. dotenv 文件兜底：**`deno/.env` 是唯一配置源**，找不到才回退仓库根 `.env`（旧布局兼容）。
   两个运行时与集成测试（`deno/test/integration/config.ts`）走同一优先级——三者必须一致，
   否则测试会拿着不匹配的 `AUTH_TOKEN` 打出一片 401。
3. 调用方默认值最后。

注意第 2 条的一个陷阱：`withEnv` 之类只能删**环境变量**，删不掉 dotenv 里的值。
所以「把某个变量设为 undefined 来验证代码默认值」是错的——那只会落到 dotenv。
测试要验证默认值就显式传该值，不要依赖「本地 dotenv 恰好等于默认值」。

关键变量：

```env
AUTH_TOKEN=your-client-token
# ADMIN_TOKEN=管理凭证（/stats/strategy），不填回退 AUTH_TOKEN
# STATS_TOKEN=只读看板凭证；STATS_PUBLIC=true 才公开看板
# ALLOW_OPEN_AUTH=true 仅本地开发：未配 AUTH_TOKEN 时放行任意 ≥10 字符 token
# SIDER_TOKEN_PASSTHROUGH=true 才把客户端 token 当 Sider 凭证
# MAX_REQUEST_BODY_BYTES=33554432
SIDER_AUTH_TOKEN=your-sider-jwt
SIDER_API_URL=https://sider.ai/api/chat/v1/completions

DEEPSEEK_BASE_URL=https://api.deepseek.com/anthropic
DEEPSEEK_API_KEY=your-deepseek-key
DEEPSEEK_MODEL=deepseek-v4-flash

DEFAULT_BACKEND=sider
AUTO_FALLBACK=true
PREFER_SIDER_FOR_CHAT=true
DEBUG_ROUTING=false

# 超过此体量的请求不投 Sider（实测 44K 字符会被 code 603 硬拒）
# 仅 SIDER_STRATEGY=conservative 时生效
SIDER_MAX_INPUT_CHARS=30000

# Sider 投递策略三档：conservative（默认，静态阈值+固定冷却）/ pro（自适应碰撞，纯对话）/ max（pro 基础上工具也投 Sider）
# aggressive 是 pro 的旧名，仍被兼容解析为 pro。也可在 /stats 页面随时切换（存 KV，跨实例）
SIDER_STRATEGY=conservative
```

工具能力兜底上游统一走 `DEEPSEEK_*` 一套配置，**没有 `ANTHROPIC_BASE_URL` /
`ANTHROPIC_API_KEY` 这两个环境变量**（历史上曾作为兼容别名，已移除）。
`DEEPSEEK_BASE_URL` 可指向任意 Anthropic 兼容端：要用 Z.AI 的 GLM-5.3，只需把
`DEEPSEEK_BASE_URL` 改成 Z.AI 的 Anthropic 兼容入口、`DEEPSEEK_API_KEY` 改成 Z.AI 的 key、
`DEEPSEEK_MODEL` 改成 GLM-5.3 的模型名，其余不用动。

`DEFAULT_BACKEND=anthropic` 仍兼容为 `deepseek`（那是路由后端名，不是上游配置变量）。

不要把 Claude Code 客户端连到本服务用的 `ANTHROPIC_BASE_URL=http://localhost:4141`
当作服务端的 DeepSeek 上游配置——那是客户端视角的变量，服务端只认 `DEEPSEEK_*`。

不要打印或提交真实 token。

## 核心架构

```text
客户端 Anthropic 请求
  |
  v
认证中间件 AUTH_TOKEN
  |
  v
RouterEngine
  |-- XML 分类 -> 已配置的原生兼容后端
  |-- 主控适用请求 -> KV/SQLite + Sider 文本契约
  |-- 混合普通对话 -> Sider（受配置与能力限制）
  |-- 混合工具 -> 兼容后端；max 可先尝试 Sider
  |-- tool_result -> 上一回合后端
  v
响应标准化为 Anthropic Messages
```

关键文件：

- `src/routes/messages-hybrid.ts` / `deno/src/routes/messages-hybrid.ts`
- `src/routing/router-engine.ts` / `deno/src/routing/router-engine.ts`
- `src/adapters/anthropic-adapter.ts` / `deno/src/adapters/anthropic-adapter.ts`
- `src/config/backends.ts` / `deno/src/config/backends.ts`
- `src/config/models.ts` / `deno/src/config/models.ts`
- `src/utils/sider-throttle.ts` / `deno/src/utils/sider-throttle.ts`（pro/max 的自适应限流）
- `src/utils/textual-tool-use.ts` / `deno/src/utils/textual-tool-use.ts`（文本工具调用还原，Sider 与 DeepSeek 共用）
- `src/utils/runtime-strategy.ts` / `deno/src/utils/runtime-strategy.ts`（运行时策略切换）
- `deno/src/utils/sider-telemetry.ts`（运行遥测，仅 Deno 侧）
- `src/utils/sider-availability.ts` / `deno/src/utils/sider-availability.ts`（保守策略的固定冷却）

## 路由原则

- **成本前提**：Sider 是包年订阅（边际成本 0），DeepSeek 按量付费。因此策略是
  「能用 Sider 完成的就不要用 DeepSeek，DeepSeek 只做能力补齐与兜底」。
- 普通对话优先 Sider。
- 以下普通路由规则适用于未被主控接管的请求；明确 XML 分类优先匹配 `rule_0_safety_classifier`。
- **Anthropic 提供方工具（服务端工具）必须旁路主控并走兼容后端**（`rule_4_provider_tools`，`allowFallback: false`）。判定以显式 `type` 优先：`web_search_20250305` 一类的名字与 Sider 原生工具 `web_search` 重名，只看名字会误判；其余“非 Claude Code、非 Sider 原生、且没有 `input_schema`”的未知工具同样不能进主控——文本契约描述不了，模型会要求补充 schema。规则必须排在 tool_result 连续性之前，否则续轮会被上一回合的 Sider 记录带回。`controllerHandlesRequest` 也排除这类请求。
- conservative/pro 下，Claude Code 内置工具（如 `Bash`、`Read`、`Write`、`Edit`、`Task`）、MCP 和未知工具由已配置的兼容后端处理；max 可先试 Sider 文本契约。
- `tool_result` 回合优先延续上一回合后端，避免工具调用上下文断裂。
  但延续规则带能力守卫：本轮若含 Claude Code 工具或 MCP/自定义工具
  （`hasClaudeCodeTools || hasMcpTools`）、策略不支持 Sider 文本工具而记录的后端是 Sider，必须跳过延续、
  交给工具规则走 DeepSeek。原因是没有显式 `X-Conversation-ID` 的请求共用
  `continuous-conversation` 这一个会话槽位，上一回合很可能是另一段纯对话。
  改动 `rule_1_tool_result_continuity` 时不要把这个守卫去掉。
- 会话后端记忆有 TTL（1 小时）与容量上限（500 条，超出按最近使用淘汰），
  并随 `/v1/messages/conversations/cleanup` 一起回收。
- Sider 续轮通过真实 `cid + parent_message_id` 关联历史；即使客户端只发送
  一条新的 user 消息，也必须使用会话中已保存的助手消息 ID 作为父消息。
  不要用 `messages.length > 1` 限制本地父消息的读取，Node/Bun 与 Deno 均须覆盖此场景。
- 普通混合对话的 fallback 受配置和规则控制；兼容工具请求不盲目改投 Sider。max 与主控按各自已测文本契约处理。
- **Sider 有两道硬约束，路由必须提前避让**（数字均来自实测，见「Sider Probe」一节）：
  1. 单请求体量：约 32,000 字符通过、44,000 字符被 `code 603: Too many words in
     the query` 硬拒。
  2. 用量额度**按模型分开**：超出返回 `code 1135`。实测同一时刻 sonnet-5 可用而
     opus-4.8 已耗尽，因此熔断必须按模型隔离，一刀切会误伤还有额度的模型。
  这两道门只影响「要不要**主动选** Sider」，不改变既有 fallback —— Sider 真失败
  时该兜底还是兜底。入口统一在 `RouterEngine.siderUsable()`。
- **三档投递策略，由 `SIDER_STRATEGY` 选择**（也可在 `/stats` 页面随时切换）：
  - `conservative`（默认）：静态 `SIDER_MAX_INPUT_CHARS` 门 + 固定两档冷却熔断，
    实现在 `utils/sider-availability.ts`。冷却依据实测额度窗口：**opus 档 1 小时**
    （单窗口仅 2~3 次，等 200 秒仍未恢复，属小时/天级），**其余 60 秒**
    （约 6 次/分钟，与上游提示 "try again after 1 minutes" 一致）。
    但这两档只是**兜底**——见下面「1135 的时长由上游给」。
  - `pro`：三道门全部交给 `utils/sider-throttle.ts` 的自适应限流器，阈值由运行中的
    603 / 1135 反馈碰撞学习。纯对话优先 Sider，工具请求仍全部给 DeepSeek。
  - `max`：在 `pro` 基础上，**工具调用也先投 Sider**（靠往 prompt 注入文本工具契约，
    见下「Max 策略」），失败再 fallback DeepSeek。
  只有 `code 1135` 该**立即**触发熔断——把每个错误码都当额度问题，会把偶发抖动
  放大成长时间不可用。但「不立即熔断」不等于「什么都不学」，实测另有两类失败：
  - **`1101` 并发受限**：Sider 同一时刻只接一个 active request。遥测实测 13 次
    1101 全落在两簇里，中位相邻间隔 **6 毫秒**、92% 的间隔 <2 秒，每簇恰好一个
    请求成功。这类走 `recordSiderConcurrencyLimit`，**只乘性降速、绝不停投**——
    一次 10 并发会瞬间产生 9 次连续 1101，走停投通道的话第 3 次就把一个完全健康
    的模型停投 5 分钟。降速才是对症的：令牌少了，能同时挤进来的请求就少。
    `deno/test/sider-throttle.test.ts` 里「并发簇只降速」是关键回归，别删。
  - **`707` 等持久性拒绝**：某模型在 Sider 侧根本接不了（`claude-fable-5` 恒返回
    707，三次复现无一成功），与时机、载荷都无关，上面几个维度学不到任何东西，
    于是每个请求都白撞一次 Sider 再 fallback。这类由 `recordSiderRejection` 兜住，
    判据保守到三条闸：只认明确的业务错误码（`siderCode ≠ 0`，网络抖动/超时不算）、
    要连续 3 次（任一次成功即清零）、停投可恢复（复用 1135 的 half-open 探测窗口，
    退避从 5 分钟起、翻倍、opus 封顶 1 小时其余 30 分钟）。改这里时不要把
    「一次成功即清零」去掉——没有它，跨越很长时间的孤立故障会攒够 3 次，把偶发
    放大成停投，正是这条通道要避免的事。
    **退避阶梯与 1135 的必须各记各的**（`rejectBackoffMs` vs `backoffMs`），两个理由：
    共用会串扰（707 把它抬到 5 分钟后，紧接着一次 1135 的首次退避也变成 5 分钟而非
    30 秒）；且封顶必须严格大于起步值，否则 `min(cap, backoff × 2)` 恒等于起步值，
    指数退避形同虚设——曾经 base 与 cap 都是 5 分钟，`claude-fable-5` 这种恒 707 的
    模型永远每 5 分钟白撞一次，退不上去。

  一句话区分：**1135/603/1101 都假设「换个时机或换个载荷就能成功」，只有 707
  这类是「这个模型现在压根接不了」**。把 1101 错分进后者是真实发生过的回归。
- **1135 的冷却时长优先用上游自己给的，不要硬编码**。上游在消息里明说：
  `You've reached the current usage limit. ... Please try again after 117 minutes.`
  实测跨度 **1 / 117 / 261 / 272 分钟**，任何固定值都会在两个方向同时出错：
  上游说 1 分钟而 opus 罚 1 小时，白白闲置 59 分钟的可用额度；上游说 272 分钟而
  非 opus 只罚 60 秒，之后每分钟去撞一次墙。
  - 解析在 `parseSiderRetryAfterMs`（`sse-line-reader.ts` / Node 侧 `sider-client.ts`），
    结果连同上游原文一起挂在 `SiderUpstreamError` 上（`retryAfterMs` / `upstreamMessage`）。
    **`noteSiderOutcome` 必须把它一路传给限流层**——这个值历史上就在 `error.message`
    里，只是在那一层被丢掉了。
  - **拿到时长就跳过「连续 3 次」那道门**：那道门是在没有信息时靠反复碰撞去区分
    「偶发」与「真耗尽」的，上游已经明说的时候再撞两次纯属浪费。上游没给才回到
    原来的猜测阶梯（连续 3 次 + 指数退避 + half-open 探测）。
  - **clamp 到 [30 秒, 2 小时]**：额度持续回血且有 DeepSeek 兜底，盲信 272 分钟等于
    把整段窗口的额度白扔；夹住之后交给 half-open 探测去摸真正的恢复点。
  - 解析不出返回 `undefined`，整套行为退回改动前的固定两档——上游随时可能改文案，
    这个函数失效时不能连冷却一起失去。
- **`603` 映射成 413 而不是 502**：它是**调用方的输入过长**，不是上游故障。报 502
  会让客户端以为是服务端抖动而去重试，而重试同一个超长载荷必然再失败。
  对应 `AnthropicError` 的 `request_too_large`。
- **所有 429 都要带 `Retry-After`，包括上游透传的那些**。Anthropic / OpenAI 官方 SDK
  都靠这个头退避；缺了它 SDK 会退化成固定间隔盲重试，反而加重本就额度稀缺的上游。
  取值优先用上游给的时长，没有才用 60 秒默认值。
  **只覆盖非流式路径**——流式一旦开始 HTTP 头早已发出，那时的失败只能在 SSE body 里
  用 `error` 事件表达，这是协议决定的，不是漏了。
- **策略是运行时可变的**：`utils/runtime-strategy.ts`（Deno 侧存 KV 跨实例收敛、
  Node 侧存进程内存）。`config.routing.siderStrategy` 被包成 getter，优先读运行时
  覆盖、其次读环境变量。读点（路由、契约注入、统计）无需感知这个差异。
  **统计/看板这类不该触发完整配置加载的路径**用 `currentEffectiveSiderStrategy()`，
  不要在这里调 `loadBackendConfig()`——那在无 token 的环境（如测试）会抛错。
- **Max 策略的工具链路**：Sider 的 `tools` 字段对 Claude Code 工具是死路
  （`buildSafeToolsConfig` 只保留 Sider 原生工具），所以契约必须拼进 `multi_content[0].text`。
  契约原文来自 `probe-sider-tool-loop.ts` 的 `contract()`，一字未改（改了就要重跑
  probe 的 5/5 套件）；格式 `[tool_use:X] id=Y input={...}` 与历史转录、解析器三者同构。
  `parseTextualToolUseLine` 已提成共享模块 `utils/textual-tool-use.ts`，Sider 与 DeepSeek
  通道共用。响应侧 `convertSiderToAnthropic` 跑还原，还原出 `tool_use` 后 `stop_reason`
  必须改判 `tool_use`（否则 agent 循环停住）。
- **Max 的还原失败判据是「形状像调用却解析不出」**（`TEXTUAL_TOOL_LINE_SHAPE` 命中但
  `unparsedCount > 0`），**不是「没有 tool_use」**——契约明确允许模型不需要工具时直接
  作答，probe 实测 5/5。把后者判成失败会把正常回答也兜底掉。`SiderToolRestoreError`
  上抛触发 fallback。Max 下的工具请求走 **Sider 合成流**（先非流式收完、还原、再切 SSE），
  真流式逐 delta 直发会把调用行当正文吐出去，来不及还原。
- **为什么要有 `pro` / `max`**：保守策略把 Sider 从「先试试，不行再兜底」变成了
  「永远不试」。静态 30K 门对 Claude Code **恒成立**（每轮重发完整 system prompt +
  CLAUDE.md + 全历史），实测 Sider 占比只剩 6%，且 fallback 计数为 0 —— 后者是
  决定性证据：不是试了失败，是根本没试。而 Sider 是包年订阅、额度**持续回血**，
  「一次 1135 锁死一小时」等于把白撞一次的代价换成浪费整个窗口的额度。
- 自适应限流器按模型维护三个独立收敛的维度，思路取自 TCP 拥塞控制的 AIMD：
  1. **频次**：令牌桶。1135 -> 乘性降速（×0.6）并清空令牌；连续 8 次成功 ->
     加性升速（×1.2）。速率会在上游真实容量附近微振荡，这就是「动态碰撞」。
     令牌不足时**不投 Sider 也不算失败**，直接走 DeepSeek。
  2. **体量**：603 是最硬的实测证据，直接把上限降到失败载荷的 85%，不必等多次
     采样；只有载荷已达上限 90% 却仍成功，才敢上探（×1.1）。喂进去的必须是
     **实际发给 Sider 的载荷长度**（`multi_content[0].text.length`），不是
     `inputCharCount` —— 后者含 system 与全历史，与真正投出去的东西不是一回事。
  3. **配额耗尽**：上游给了时长就直接按它熔断；没给才走猜测阶梯——速率已降到底
     仍连续 3 次 1135 才短暂停投，退避从 30 秒起指数翻倍（opus 封顶 1 小时、
     其余 5 分钟），到期用 **half-open 放行一个探测**自己摸出恢复时刻。
     探测成功即解除并重置退避。
     **half-open 探测也要过体量门**：拿一个必然被 603 拒的载荷去探测，证明不了
     额度有没有恢复，只是白撞一次——等下一个正常体量的请求来做探测。
- 限流器的**检查与消耗必须分开**（`canUseSider` 只读 / `consumeSiderSlot` 扣费）。
  `applyRoutingRules` 在规则匹配的最开始就要判定 Sider 可用性，但那一刻还不知道
  工具规则会不会把决策覆盖成 DeepSeek。若检查即扣费，每个走 DeepSeek 的工具请求
  都会白扣一次 Sider 额度，纯对话就没得用了。扣费只在 `decide()` 拿到最终决策
  且后端为 sider 时发生。测试守着这条线。
- 长文本判据（`detectLongFormSignals`）**只看最后一条 user 消息**，不看历史、
  不看 assistant 回复、不看 `tool_result` 内容。曾经扫描整段对话，导致
  「对话越长越必然误判」：判据是「出现创作动词 且 出现长文体裁词」，而任何一段
  像样的编码对话里这两类词都必然出现，实测最后一轮只说「请继续」也会被判成
  长文生成而路由去 DeepSeek。改这里时不要把输入换回全文。
- Sider 用 `HTTP 200 + SSE 内 code != 0` 表达业务失败（如 1135 用量超限）。
  这类失败必须转成 `SiderUpstreamError` 上抛（1135 -> 429、603 -> 413，其余 -> 502），
  非流式据此触发 fallback。
  判定保守：仅当收到非 0 code 且完全没拿到文本时才判失败。
- **流式的 Sider 失败会先尝试无感切到 DeepSeek**，切不了才发 Anthropic `error`
  事件。窗口判据是「一个内容块都还没开过」（`currentBlock === null &&
  blockIndex === -1`）：那时客户端只收到过 `message_start`，而该事件不带任何后端
  烙印（id 本地生成、model 是客户端请求的模型名），因此改由 DeepSeek 续吐在协议
  上不可区分。已经吐过内容就没有回退空间——半路切换会让文本断裂或重复，只能报错。
  这层兜底是激进投递的**前置安全网**：主动碰撞额度上限意味着失败变多，没有它，
  「优先投 Sider」等于「让用户天天看到失败」。受全局 `AUTO_FALLBACK` 控制，
  不受规则级 `allowFallback` 影响（那个标志是为非流式的「重发一次」设计的）。
  **但客户端断连不算 Sider 失败**：断连后 `controller.enqueue` 会抛，放任它冒泡会被
  当成上游故障，进而对一个**已经离开的客户端**发起一次完整的（要付费的）DeepSeek
  兜底请求，还会把断连算进 Sider 的失败率。`send()` 里捕获后置 `closed = true`，
  让后续 send 静默返回、流自然收尾。
- **读上游流的地方，提前退出必须 `cancel()` 上游 reader，不能只 `releaseLock()`**。
  收口统一在 `utils/stream-cancel.ts` 的 `cancelUpstreamReader`，调用点一律放在读
  循环的 `finally` 里——一处覆盖全部出口，逐个 `return` 前补 cancel 的写法漏一个
  就是一次泄漏。四条路径都要有：Sider SSE 行读取（`sse-line-reader.ts`）、
  DeepSeek 透传（`anthropic-adapter.ts`）、协议映射（`protocols.ts`，这条原先连
  `finally` 都没有，`controller.error()` 之后 reader 永久 locked）、Node 侧
  `sider-client.ts`。
  最高频的泄漏路径是 1135：`onWarning` 回调同步 throw 穿出读循环，每次撞额度都会
  留下一条挂到 30 秒超时才断的上游连接。而 Sider 是**单并发**的，一条泄漏的流很
  可能正让下一个请求撞 1101。
- 协议层（OpenAI / Gemini）的流式映射必须透传 Anthropic `error` 事件，
  否则上游失败时客户端只会收到空流 + `[DONE]`。
- 重复响应缓存只服务非流式路径。请求指纹刻意忽略 `stream` 字段（用于跨
  流式/非流式识别客户端重试的观测语义），因此缓存键必须额外带流式标记，
  不能让非流式请求回放流式响应。
- DeepSeek adapter 需要兼容 `text`、`thinking`、`redacted_thinking`、`tool_use`，真实上游可能在工具请求前返回推理块。
- Write 文本调用只接受严格 JSON 和完整字符串参数；禁止修补其引号或路径转义。
  长正文可能含 `file_path`／`content` 同名字段，宽松修补会把它们识别成外层参数，
  导致路径覆盖或正文截断。无效 Write 应阻止下发并明确报错，不猜测目标文件或正文。
  合法结构化 Write 的内容按原样保留；正文里的 JSON／业务格式仍由应用验证。
- 上游工具响应也使用 `stream:true` 获取生成进度，完整拼接后再按既有逻辑校验和合成客户端流。
  `DEEPSEEK_REQUEST_TIMEOUT_MS` 现表示连续无上游数据的空闲超时，默认 300000 毫秒；
  每轮独立总时长上限 600000 毫秒。客户端 `message_start`／ping 不能刷新上游空闲计时。
  正文读取同样受超时控制，异常必须取消 reader；超时不能盲目重试已执行的服务端工具。
  日志用 `upstreamStream`、`upstream_first_chunk` 和 `timeoutPhase` 区分活动流与真正卡住。
- Anthropic 兼容端还可能返回 `server_tool_use` 与搜索、网页抓取、代码执行结果块。
  它们是上游服务端工具：适配器内部保留原始结构，客户端出口统一转成文本记录，
  保留调用 ID、输入、结果、来源和错误，非流式、合成流与真流式均需转换。
  VS Code Claude Code 插件实测不接受这些扩展块，不能直接透传；也不能把它们编码成客户端 `tool_use`，
  也不能仅因存在服务端工具就把 `stop_reason` 改成 `tool_use`。
  生产 GLM 兼容端还会在助手响应中用通用 `tool_result` 编码结果，必须一并保留，
  不能因它不是专用的 `web_search_tool_result` 等类型而中断响应。
  `deno/test/messages-hybrid-stream.test.ts` 与 `test/server-tools.unit.test.ts` 覆盖
  `claude-opus-5.5`、3 条消息、17 个工具的合成流和后续历史回传。
  `deno/test/server-tool-stream.test.ts` 覆盖真流式分段输入、并发隔离与异常 reader 清理，
  `deno/test/integration/suites/11-client-tools.ts` 覆盖真实搜索和 README 失败后换 MCP 工具、
  写入文档的循环。差异依据与真实客户端验证见 [上游兼容与 Claude Code 验证](docs/上游兼容与ClaudeCode验证.md)。
- **上游三处不符合 Anthropic 规范的行为，一律在本服务层兜住**（probe 脚本见
  `deno/tools/probe-deepseek-tool-choice.ts`、`probe-upstream-stop-sequences.ts`、
  `probe-upstream-max-tokens.ts`；改这三处前先重跑对应 probe）：
  1. **`tool_choice` 被完全忽略**：no/auto/any/tool/none 五种形态返回一模一样的
     `tool_use`。所以 `none` 只能靠**不发 tools** 兑现（`suppressTools`），
     透传和注入文本指令都拦不住它；同时响应侧要跳过文本工具调用还原，
     否则等于替上游把禁令推翻。代价是这一轮缓存前缀会变，属 `none` 语义的必要开销。
  2. **`stop_sequences` 截断作用在 thinking 上**，推理里撞到序列就整个停下，
     返回 `content=[thinking]`、正文 0 字；命中还报 `stop_reason:"end_turn"`。
     因此**不发给上游**，改由 `utils/stop-sequences.ts` 在正文 text 块上截断，
     Sider 与 DeepSeek 两条通道共用同一份实现（Sider 端压根不支持）。
     只作用于 text：thinking 是内部推理、`tool_use` 是结构化调用，都不该被切。
  3. **thinking 与正文共享 `max_tokens`**：小预算下推理吃光配额，返回
     「HTTP 200 + `stop_reason:max_tokens` + 正文 0 字」。`thinking:{type:'disabled'}`
     是唯一实测有效的开关（`budget_tokens`、`reasoning.enabled` 都被忽略）。
     但这一条**不能硬编码**——见下面「上游能力自适应」。

### 上游能力自适应

`DEEPSEEK_BASE_URL` 可以指向任意 Anthropic 兼容端：今天是 Z.AI 的
`glm-5.3-flash`，明天可能换回 DeepSeek 官方的 `deepseek-v4-flash`。
**两家行为并不一致**，且 CLAUDE.md 里的历史记录已经吃过一次亏：早先记着
「DeepSeek 对 `tool_choice:{type:'tool'}` 会 400」，换成 GLM 后实测不再 400。
所以上游差异一律**从响应里学**，不按 provider 名字猜、也不要用户配开关。

实现在 `utils/upstream-capabilities.ts`，目前只学一件事：这个上游会不会让
thinking 吃光小预算。

- **判据**：`stop_reason === 'max_tokens'` 且有 thinking 块且正文为空。三者缺一
  不可——有正文说明预算够用（那是规范的截断），没 thinking 则是普通输出截断。
- **首次撞上自动重试**：立刻带 `thinking:{type:'disabled'}` 重发一次，把正常内容
  交给调用方。那个空响应本来就是废的，重试是净收益，调用方对这次修正无感。
- **学到之后不再撞**：同一 `baseUrl::model` 的后续小预算请求直接注入，无额外往返。
  阈值由**实测失败点 × 2** 推出，不写死魔数；失败点只增不减，避免抖动。
- **上游拒绝 `disabled` 时降级**：记成终态并返回原响应。继续发只会把每个小预算
  请求都变成 400，比拿到空响应更糟。

**实测差异对照**（2026-08，本地 DeepSeek 官方 vs 线上 Z.AI，同一套代码只差上游）：

| 能力 | `glm-5.3-flash` | `deepseek-v4-flash-vision-exp` |
|---|---|---|
| `tool_choice: {type:'tool'}` | HTTP 200 | **HTTP 400**「Thinking mode does not support this tool_choice」 |
| `tool_choice: none` | 忽略，仍调工具 | 原生生效 |
| `stop_sequences` | 截 thinking、报 `end_turn` | **完全符合规范** |
| thinking 吃预算的阈值 | 256 仍失败，1024 才正常 | 64 失败，**256 已正常** |
| `thinking:{type:'disabled'}` | 有效 | 有效 |
| `budget_tokens` / `reasoning.enabled` | 忽略 | 忽略 |
| 图片校验 | 宽容 | 严格（边缘 PNG 会 400） |

这张表是「不能硬编码」最直接的证据：**没有任何一家的行为可以代表另一家**。
注意第 4 行——若沿用早先硬编码的 1024 阈值，DeepSeek 在 256~1024 区间会被无谓
关掉 thinking；而能力学习让两家各自收敛到自己的水位。

`deno/tools/ab-compare-upstreams.ts` 是这张表的可执行版本：换上游或改动兼容层
之后跑一遍，确认两侧不仅各自正确、而且**彼此一致**。

抹不平的差异必须说清楚：上游 4xx/5xx 的原因说明由 `formatUpstreamErrorDetail`
带进错误消息。原先只给一句 `400 Bad Request`，用户面对图片被拒时无从下手；
现在能看到「unsupported image ... formats: webp, png, jpeg, and gif」。
上游的图片校验策略不该由本服务代劳（替用户转码是越界）。

对没有这个缺陷的上游，判据永不命中，整套机制零影响。

另两项修复（`none` 摘 tools、`stop_sequences` 服务端截断）**在任何上游下都正确**，
因此无条件生效，不进能力表：前者「工具不可见」比任何参数都可靠，后者服务端截断
与上游原生实现结果一致（只是对正确实现的上游略费 token）。

**换上游时要自己确认的一件事**：视觉。DeepSeek 侧支持图片的是
`deepseek-v4-flash-vision-exp` 这类视觉模型，普通 `deepseek-v4-flash` 未必吃图。
路由的 `rule_4_vision_input` 只保证图片不被送去 Sider，保证不了上游模型本身认不认
——配非视觉模型又发图片时，仍会拿到「我没有收到图片」。
- **视觉输入必须原样透传，且只能走 DeepSeek 通道**。上游（实为 `glm-5.3-flash`）
  是 VLM，原生吃图文混排；Sider 通道走 `multi_content` 协议，实测把图片喂过去
  模型会答「我没有收到图片」——HTTP 200、有回答、只是没看见图。这类**静默失败**
  最难被使用方察觉，因此：
  1. `sanitizeMessagesForUpstream` 遇到含图片的消息改走**数组形态** content
     （图片原样保留、其余块仍转文本）；不含图片的消息**必须维持纯字符串**，
     否则请求前缀逐轮变形会打断上游 prompt 缓存；
  2. 路由加 `rule_4_vision_input`，带图片一律走 DeepSeek 且 `allowFallback: false`
     ——fallback 回 Sider 等于把图再丢一次，宁可把错误暴露出来。
- **上游 prompt 缓存是 DeepSeek 成本的最大杠杆**（deepseek-v4-flash 命中价 $0.007/M、
  未命中 $0.22/M，31 倍差）。缓存是自动的、`cache_control` 在该端被忽略，唯一
  决定命中率的是**发往上游的请求前缀是否逐字节稳定**。三条硬约束
  （`deno/test/prompt-cache.test.ts` 守着，改动 adapter 前先看它）：
  1. 固定指令（防模仿提示词等）必须挂 `system`，**绝不能追加到最后一条 user
     消息尾部**——那条消息下一轮就不再是"最后一条"、后缀消失，同一逻辑位置
     两轮字节不同，缓存前缀在那里断掉（实测 15 轮 agent 循环命中率 81%→90%）。
  2. `tools` 数组渲染在最前面，原样透传，不得按轮次增删/重排。
  3. `tool_choice` 只有 `{type:'tool'}` 会被上游 400（thinking 模式限制，
     实测见 `deno/tools/probe-deepseek-tool-choice.ts`），仅这一种摘掉改注入
     文本；auto/any/none 原生透传。注意 `none` 是合法形态，别让它退化进
     "强制指定工具"分支（曾注入 `named "undefined"`）。
  上游 usage 的 `cache_read_input_tokens` / `cache_creation_input_tokens` 必须一路
  透传进统计与 `/stats` 磁贴（`cacheHitRate`）；**`input_tokens` 是未命中的余量**，
  命中越多它越小，单独看它会误以为输入变少了。迭代工具：`deno/tools/probe-deepseek-cache.ts`
  （`PROBE_CACHE_MODE=tail-inject` 跑修复前行为的对照组）。
- DeepSeek 对历史工具轮的 thinking passback 校验很严格；请求侧不要把 Claude Code 压缩后的历史 `thinking` / `tool_use` / `tool_result` 结构原样转发，应转成文本上下文。
- 历史工具轮被转录成文本后，上游会把转录格式当成调用协议模仿，输出纯文本的
  「工具调用」。这会让响应退化成 `stop_reason: end_turn` 且无 `tool_use` 块，
  Claude Code 据此判定回合结束、**agent 循环提前停止**。因此：
  1. `parseTextualToolUseLine` 必须认识**当前 sanitize 实际产出的每一种格式**
     （`Previous assistant tool request:` 与 `[tool_use:Name]`）。改转录格式时
     必须同步改这个解析器，否则兜底网会对着自己的输出漏掉。
  2. 还原出 `tool_use` 后，`stop_reason` 必须由 `end_turn` 改判为 `tool_use`。
  3. 还原带 guard：行内 id 若已出现在本次请求历史的 `tool_use.id` /
     `tool_result.tool_use_id` 中，说明模型在复述历史而非发起新调用，保持文本
     不还原——否则 `Bash`/`Write` 这类写操作会被重复执行一次。
  4. 防模仿提示词（`applyToolProtocolInstruction`）点名的格式必须与上下文里
     真实出现的转录格式一致，否则等于没禁。
  5. `input_json` 的解析必须容错，`parseLooseToolInputJson` 是三级递进：
     严格 JSON → 补未转义反斜杠 → 补未转义内层双引号。**每加一类畸形都要
     有对应的实测载荷做测试**，因为漏一类就等于「Claude Code 每隔几轮停一次」。
     - 反斜杠：Windows 路径 `C:\Users`、正则 `\s` 等非法转义；
     - 内层双引号：`echo "x"`、`python -c "…"`、`curl -H "…"`——带引号是
       Bash 调用的常态，这一类命中率极高。
  6. **修内层双引号靠 schema 制导，不是靠猜。** 一个 `"` 只有在其后紧跟
     `,"<本工具 input_schema 声明过的键>":` 时才算值结束，键集由
     `collectToolInputKeys(request.tools)` 采集并一路透传到解析器。
     通用 JSON 修复器没有这个信息，只能在「截断」与「合并」之间赌，
     赌错方向会把 `rm -rf /tmp/x` 截成 `rm -rf /`。
     候选取**最早**的合法键终止符；一个都没有才退化为「值延伸到对象结束」——
     这个方向只会让内容偏多，不会截断，对 shell 命令是更安全的失败方向。
     动 `escapeInnerQuotes` 时不要改掉这两条取向。
  7. 还原失败必须走 `textual_tool_use_unparsed` 告警。没有它，现象只是
     「助手莫名停下、要人说『请继续』」，只能靠翻聊天记录截图复原现场。

## 模型清单

两套运行时必须保持一致：

- `src/config/models.ts`
- `deno/src/config/models.ts`

模型清单严格同步参考仓库
[`goldenhawksu/sider2api` 的 `deno_pro.ts`](https://github.com/goldenhawksu/sider2api/blob/main/deno_pro.ts)
中的 `MODEL_MAPPING`。当前目录为 112 个模型（2026-11-27），后续以参考映射和源码为准。
`gpt-6.2-sol`、`gpt-6.2-astra`、`claude-fable-5.2` 为 2026-11-27 用户指定并经
Sider 直连验证的增补，同步参考时保留；`gemini-4-hydrogen` 与 `gemini-4-neon`
同日返回 `1000: invalid model`，未收录。
`gpt-6.1-terra`、`gemini-4-argon`、`gemini-4-argon-think` 是按用户显式清单增补的，
参考映射当时尚未列出，同步参考时不要按「参考没有」删除。`deepseek-v4.1-flash`
同日实测被 Sider 以 `1000: invalid model` 拒绝，未收录，`deepseek-v4-flash` 保留。
新增、删除或改映射时，必须同步两份文件并更新 `deno/test/hybrid-routing.test.ts`
与 `deno/test/model-exposure.test.ts` 里的计数与 id 断言。

两个文件内容应保持逐字一致。Claude 家族用 `model(id, siderModel)` 声明，
只有对外名与 Sider 名不同时才写第二个参数；其余上游模型放在
`SIDER_UPSTREAM_MODELS` 字符串数组里（这些模型对外名与 Sider 名一致）。

未知 Claude 模型按家族保守映射：

- 普通 Opus -> `claude-opus-5.5`；thinking -> `claude-opus-4.8-think`
- 普通 Haiku -> `claude-haiku-5.5`；thinking -> `claude-haiku-4.5-think`
- 普通 Sonnet -> `claude-sonnet-5.5`；thinking -> `claude-sonnet-5-think`

主控要求明确登记的基础模型，不使用家族兜底。窗口后缀不增加目录项；实际发送和状态归一到基础名，响应保留请求名。回归见 `model-context-window.test.ts`、`model-exposure.test.ts` 和两套主控测试。

### 更新模型映射：标准操作流程

用户在 2026-10-07 明确选择了**严格同步、删除参考未列出的上游模型**。
以后执行“更新模型映射”时默认沿用此规则，包括删除参考未列出的旧别名，
无需重复询问是否保留；用户提出新的同步要求时以新要求为准。

1. **检查本地基线**：检查 Git 工作区，完整读取两份模型配置及相关测试，
   比较双运行时的差异；运行相关测试和类型检查，区分已有失败与本次引入的问题。
2. **获取参考映射**：只读获取
   `https://raw.githubusercontent.com/goldenhawksu/sider2api/main/deno_pro.ts`，
   提取 `MODEL_MAPPING` 并记录抓取日期或参考版本；可缓存到临时目录用于离线比对。
   获取失败时说明阻塞原因，不凭记忆猜测最新模型，也不把临时参考文件提交到仓库。
3. **比较并同步**：列出新增、删除和映射值变化，严格同步模型键与目标值，
   两份 `models.ts` 内容必须逐字一致；保持现有数据结构和代码风格，
   只改相关配置、测试与过时的模型记忆。参考值不同于键时须保留真实映射关系。
4. **检查兜底目标**：删除模型时检查 `mapModelName` 的家族兜底是否仍指向已删除条目，
   必要时改为参考中同家族的有效模型，普通与 `-think` 分别核对。
   模型清单删除与未知名称的家族兜底是不同语义，不因清单同步擅自删除兜底机制。
5. **更新并运行验证**：更新 `deno/test/model-exposure.test.ts` 和
   `deno/test/hybrid-routing.test.ts` 的数量、模型 id 与映射断言；
   同步 `deno/test/integration/config.ts` 的默认模型及集成套件中的模型常量，
   避免已删除的模型仍被用作正常作答或详情查询的测试样例。
   验证新增模型可发现并正确映射、删除模型不再出现在列表且详情接口返回 404。
   将两个运行时导出的完整映射与参考逐项比较，确认无缺失、无额外键、目标值相同，
   并验证大小写兼容及兜底目标存在。再运行下列确定性回归与类型检查。
6. **检查并报告**：运行 `git diff --check`，审查修改范围；报告参考来源、
   同步后模型数量、主要增删、兜底变化和实际验证结果，明确未执行或失败的检查。
   映射一致性验证不能宣称已证明所有模型在真实 Sider 上游可用；能力 probe 按需另行执行。

```bash
# 模型相关测试：先验证本次改动
deno test --allow-env --allow-read=deno deno/test/model-exposure.test.ts deno/test/hybrid-routing.test.ts

# 完整确定性回归：Deno 单元测试、主入口/探针类型检查、Node/Bun 类型检查及适配器测试
npm run test:regression

# Deno 集成测试入口的类型检查，不调用真实上游
deno check deno/test/integration/run.ts

git diff --check
```

## Sider Probe

probe 脚本：`deno/tools/probe-sider-capabilities.ts`

常用命令：

```bash
deno task probe:sider
```

筛选变量：

```bash
SIDER_PROBE_MODEL=claude-sonnet-4.6
SIDER_PROBE_CASES=simple_chat,anthropic_tool_shape
SIDER_PROBE_CASE_TIMEOUT_MS=20000
SIDER_PROBE_OUTPUT=sider-capability-probe-results.json
```

probe 结论用于更新模型清单和路由策略，但临时 JSON 不应默认提交。

### 深度 probe：Sider 能否承接工具循环

`deno/tools/probe-sider-tool-loop.ts`（共用客户端 `sider-probe-client.ts`）回答的是
可证伪的问题，不是"模型自称支不支持"。**客户端必须做限速感知**（节流 + 1135 冷却
重试 + 被限样本从合规率分母剔除），否则测出来的是吞吐而不是能力。

已得结论（2026-08，claude-sonnet-5 / opus 档）：

- Sider **原生不提供** Anthropic `tool_use` 块；
- 但**契约驱动的文本工具调用可靠**：sonnet-5 单轮 5/5、带引号命令 5/5、
  无需工具时不乱调 5/5、结果续轮不重复调 5/5、15 工具大 schema 5/5，
  多轮循环能收敛。还原可直接复用 `parseTextualToolUseLine`；
- Sider **服务端保存会话**（`cid + parent_message_id`）：首轮 24KB 之后，
  续轮只需发几百字节即可准确召回，因此 603 限制只约束**单轮新增内容**；
- 真正的瓶颈是**吞吐与额度**，不是能力：约 6 次/分钟，且 opus 档单窗口仅 2~3 次、
  200 秒不恢复。这是旧 Opus 的吞吐观察，不能否定当前 Opus 5.5 已验证的主控循环。

当时第 2 期曾建议仅对 Sonnet／Haiku 启用契约；当前实现不按家族硬排除 Opus，按实际模型配额和检查点处理。后续调整依据新探测，不能把历史建议当成当前限制。

## 用量统计

`GET /stats.json`（需要看板凭证，见「维护约束」）回答"最近的调用由谁完成、比例多少、工具用了多少"；`GET /` 不再携带 `usage`：

- `totals`：真实上游调用数、sider/deepseek 各自次数、fallback 次数、流式次数、
  工具调用次数，以及 `cachedReplays`（命中重复响应缓存、未触达上游的请求，
  单列以解释"发了 N 次为何统计只有 M 次"）。
- **看板主体统一到近 24 小时窗口**（趋势图、模型表、顶部磁贴、后端占比同一口径），
  历史累计降级为页脚一行 `lifetimeRequests` 对照。混用「全时累计 + 24 小时趋势」正是
  此前「归因三项之和对不上 DeepSeek 总数」的来源——归因字段是后加的，全时累计把没有
  该字段的旧数据永久带着，账永远平不了。实现上 `totals` 与 `models` 由 24 个小时桶
  求和得出，`['stats', ...]` 的全时累计继续写、只留一个 `requests` 给页脚对照。
- `backendShare`：后端占比；`lastHour`：最近 1 小时同口径聚合。
- `tools`：工具调用频次 Top 8；`recent`：最近 10 条明细（时间/模型/后端/
  是否 fallback/工具/是否流式/耗时）。

- `trend`：近 24 小时按小时分桶（空桶保留，时间轴连续）。**趋势由独立的
  按桶累计维护（`trendBuckets`），绝不能改回遍历 `recent`**——`recent` 有
  200 条上限，用它算趋势会让早期桶被静默截断，且失真是单向的（越早掉得
  越狠），图会长成"什么都刚刚发生"的假曲棍球棒，形状比绝对值先坏掉。
  桶按 24 小时窗口淘汰；`models`：按模型聚合的
  请求数与 token 数，并按**归因**拆出该模型走 DeepSeek 的三个来源。
- **模型 × 小时、工具 × 小时用独立 key 前缀**（`['mstat', bucket, model, field]`、
  `['tstat', bucket, name]`），**不塞进 `['stats']`**——塞进去会让 collect() 那次
  全量前缀扫描从几百 key 涨到几千，而 /stats 每 5 秒就扫一次。这些桶走 `sum`
  mutation（无竞争），回收复用趋势桶的「扫描时顺手删旧桶」套路。`sider` 不单独存，
  由 `requests - deepseek` 还原。**不要用 CAS 单 key 存全模型 × 小时**：那是把
  `['live']` 的例外模式套到主路径规模的写量上，会复现「并发 30 条只活 4 条」。
- **快照有 3 秒 TTL 缓存**（`getStatsSnapshot`）：让 KV 扫描频率与客户端数解耦
  （每个打开 /stats 的客户端每 5 秒各触发一次全量扫描）。测试的 `waitForStats`
  每轮必须先 `resetSnapshotCache()`，否则会反复拿到同一份旧快照，把轮询退化成
  「每次等满 3 秒」。TTL 取 3 秒略小于刷新间隔 5 秒，保证每次刷新都能看到新数据。
- **DeepSeek 归因**（`deepseekTools` / `deepseekFallback` / `deepseekRouting`）回答
  「某模型这一轮到底 fallback 了多少次 DeepSeek」：
  - `tools`：ruleId ∈ {`rule_1_tool_result_continuity`, `rule_2_claude_tools`,
    `rule_3_mcp_tools`, `rule_4_provider_tools`}，请求带 Claude Code / MCP /
    提供方工具，本就该由 DeepSeek 承接；
  - `fallback`：实际后端 ≠ 路由初判，即 Sider 调用失败后被迫兜底——**只有这一类
    说明 Sider 配额/可用性出了问题**；
  - `routing`：其余主动选择 DeepSeek 的规则（长文本、默认后端）。
  判定在 `classifyDeepSeekReason()`（放统计模块，因为这是观测语义而非路由语义），
  埋点处把 `(selectedBackend, decision.backend, decision.ruleId)` 传进去。
  不变式：三个分项之和恒等于 `deepseek`，按模型与按总量都成立，测试守住。
  新增路由规则时若它把请求判给 DeepSeek，必须决定归入 `tools` 还是 `routing`
  （不加就默认落进 `routing`）。
- `GET /stats` 渲染自包含的 HTML 看板（内联 SVG+CSS，无外部依赖）：环形图
  （模型分布）+ 面积图（token 趋势）+ 表格 + 后端堆叠条，浅色/深色随系统。
  `GET /stats.json` 返回同一份快照的原始 JSON。
- 模型表有一列「走 DeepSeek」按归因展示（零值不渲染成 0，用 `—` 占位），
  受限兜底单独着色（`.warn-num`）——它是唯一需要用户采取行动的分项。
- 配色取 dataviz 参考调色板前三个分类槽位（浅深两套已过 validate_palette），
  模型超过 8 个折叠为「其他」，绝不循环取色；模型名/工具名经 HTML 转义。
- 页面所有时间戳按固定 **UTC+8**（北京/上海）渲染，页头标注时区。
  绝不能用 `Date#getHours()` / `getMinutes()` —— 那读运行时本地时区，
  Deno Deploy 进程时区是 UTC，页面会晚 8 小时。用
  `new Date(ts + DISPLAY_TZ_OFFSET_MS)` 配 `getUTCHours()` 换算。
  注意：开发机若本身在 UTC+8，`getHours()` 会碰巧正确，本地测不出问题，
  因此 `deno/test/stats-page.test.ts` 里有一例通过替换全局 `Date`
  模拟 UTC 运行时来守这条线，改时间渲染时不要删。
- 页面每 5 秒自动刷新，**局部替换而非整页重载**：内联脚本重新 GET `/stats`，
  用 `DOMParser` 解析后按 8 个区域 id 逐个比对 `innerHTML`，
  **相同就不写 DOM**（写入即重绘，这是不抖动的关键）。
  不用 `<meta http-equiv="refresh">`（闪白、滚动归零）；也不改成客户端读
  `/stats.json` 自行渲染（donut/trendChart 逻辑会变成两份，必然漂移）。
  另有并发保护（`inFlight`）、页面不可见时暂停、失败静默重试。
  新增可变区域时必须同时加 `id` 并登记进脚本的 `REGIONS`，
  否则该区域永远不刷新；已有测试断言两者数量与对应关系一致。

实现在 `src/utils/usage-stats.ts` 与 `deno/src/utils/usage-stats.ts`（双侧一致，
`stats-page.ts` 同）。
埋点在请求完成处：Deno 侧非流式与**三条**流式路径各埋一次（Sider 真流式、
DeepSeek 合成流式、DeepSeek 无工具真流式）；Node 侧流式是 buffered 模式
（先走完非流式再转 SSE），因此只在非流式完成点埋一次、用请求自身的 stream
标志区分，避免双计。
DeepSeek 无工具真流式拿不到汇总响应，token 从 SSE 事件里捡：`input_tokens`
在 `message_start`、`output_tokens` 在 `message_delta`。

持久化（解决"打开 /stats 看到全 0"）：Deno Deploy 会拉起多个隔离实例并
回收空闲实例，纯进程内统计在生产上几乎必然让用户命中空实例。**全部统计**
（总量/模型/趋势/工具频次 + `recent` 明细 + `lastHour` 窗口）由
`deno/src/utils/usage-stats-kv.ts` 写入 Deno KV，两种存储形态：

1. 聚合计数走 `['stats', ...]` 下的 sum mutation——无竞争、原子累加，
   每请求的全部增量编码成一次 atomic commit，fire-and-forget 不阻塞响应。
2. 明细与滑动窗口走**单个** `['live']` key，存 `{recent, minutes}`，
   用 check-versionstamp 的 CAS 更新。不用"一条明细一个 key"是因为
   `/stats` 每 5 秒自动刷新，那样每次刷新都要 list 几百个 key；
   定长数组塞一个 key，读取恒为 1 次 get。
   - `recent` 定长 20 条（看板展示 10 条），写入时截断；
   - `lastHour` 由 60 个分钟桶求和得到，保住**真滑动窗口**语义
     （若改用小时桶，10:05 时"最近 1 小时"只有 5 分钟数据，是降级）；
     窗口相对**读取时刻**计算，服务闲置一小时后残留的旧桶不再计入。

**`['live']` 的 CAS 更新必须同实例内串行化**（`enqueueLive` 的 promise
队列）。`persistUsage` 是 fire-and-forget，并发请求会同时读到同一个
versionstamp 争抢同一次提交，只有一个能赢——实测未串行化时并发写 30 条
只活下来 4 条。串行后同实例零竞争，跨实例竞争交给 `updateLive` 的 3 次重试。
队列有深度上限（64），极端流量下宁可丢观测数据也不让待处理写无限堆积。
`deno/test/usage-stats-kv.test.ts` 有并发回归测试守这条线。

**不要用 `expireIn` 做过期**：实测 `:memory:` KV 上写多久都不生效
（Deno 2.5.4），本地测不出来的行为不能作为正确性依赖。回收是确定性的：
`recent`/`minutes` 在写入时按长度和窗口裁剪；趋势旧桶（>25 小时）在
`collect()` 扫描时顺手删——趋势 key 永不覆盖写，不回收会无限堆积，
而 `/stats` 每 5 秒全扫一次，堆积直接变成刷新开销。

`STATS_KV` 环境变量控制模式：未设 = 完全跳过 KV（零开销
降级，其余测试不受影响）；`memory` = :memory: KV 走全链路（测试用）；
`kv` = 默认 openKv()（Deploy 上连平台数据库，本地会落文件）。

KV 仍属 unstable API：类型靠文件顶部的 `/// <reference lib="deno.unstable" />`，
运行时需要 `--unstable-kv`（deno.json 的 dev/start/test/regression 已加；
Deploy 平台默认开放）。`usage-stats-kv.ts` 仅 Deno 侧存在，Node/Bun 运行时
无 Deno KV——`src/utils/usage-stats.ts` 的 `getStatsSnapshot()` 恒返回进程内
快照，两侧调用方代码保持一致。

启用生产持久化的平台步骤（代码无法替代）：Deno Deploy 后台 Databases 里
Provision 一个 Deno KV 数据库并关联本应用，再在应用环境变量里加
`STATS_KV=kv`。未配置时自动降级，页脚会显示"未持久化"警示。

约束：

- `recent` 只记白名单字段，不得混入消息内容、**认证 token** 或请求参数。
  （`tokens` 字段是 input+output 的聚合计数，属统计量，不在此列。）
- 回放请求不计入 `requests` 与占比，否则会稀释"由谁完成"的真实比例。
- KV 写失败必须静默（进程内统计仍在），KV 读带 2s 超时并回退进程内——
  统计永远不能拖垮或阻塞请求。
- 归因字段必须同时写进 KV（`usage-stats-kv.ts` 的 `REASON_FIELD` 与
  `MODEL_FIELDS`）。生产上 `/stats` 的聚合读的是 KV，只留进程内的话
  用户看到的三个分项永远是 0。
- 趋势必须由 `trendBuckets` 而非 `recent` 计算（见上文，形状会失真）。
- `['live']` 的写入必须经 `enqueueLive` 串行，绕过它直接 CAS 会丢明细。

## 运行遥测

`utils/sider-telemetry.ts`（Deno 侧，Node 侧为 no-op）把每次 Sider 调用记进
`['tele', hourBucket, ts]`，`GET /stats/telemetry.json` 导出，供离线分析优化调度。
白名单字段：`ts` / `model` / `strategy` / `payloadChars` / `ok` / `siderCode` /
`ms` / `hasTools` / `restoredToolUse`；主控另记 `phase/outcome/correctionCount`、
`payloadUtf8Bytes/questionMarks/replacementCharacters`——**不含任何消息内容**。

- **零竞争写**：键用时间戳，天然唯一，`kv.set` 不需要 CAS、不需要串行队列。
  遥测是允许有损的旁路数据，一旦为了「精确条数」去读改写，就把写路径拖回了
  `['live']` 那种全局协调瓶颈。
- **容量硬上限靠写入端节流**（每实例每小时 40 条），不靠读时裁剪。纯时间窗口
  回收不足以保证条数上限（高流量下窗口内条数仍无界），而精确裁剪需要计数器
  读改写。上限 = 25 桶 × 40 条 × 实例数。
- 回收走确定性扫描删旧桶（同趋势桶），**不用 `expireIn`**。
- 埋点在 `noteSiderOutcome`：只有这一层同时握有模型、载荷长度、错误码、耗时与
  `restoredToolUse`。`restoredToolUse` 由 `callSider` 里还原后的 `content` 是否含
  `tool_use` 块得出，是「Max 策略下 Sider 有没有真接住工具」的直接观测。
- **`/stats` 的「Sider 投递健康度」卡片由 `aggregateSiderHealth()` 驱动**，不再只读
  进程内的 `getSiderThrottleSnapshot()`。原因：限流器状态是进程内的，而 Deploy 多
  实例 + 空闲回收让快照几乎必然落在没有碰撞记录的实例上——线上实测那张表长期为空。
  遥测已在 KV 里，聚合出来正好补这个缺口。两个数据源合并渲染：遥测为主表（保证有
  内容），限流器速率/体量上限作为补充列。
  **聚合只扫最近 2 个小时桶**，不读满 25 桶保留窗口：`/stats` 每 5 秒刷新一次，
  全量扫描会让这张卡的开销随实例数线性增长，正是趋势桶当初要避开的坑。
  不要反过来把限流器状态写进 KV——AIMD 是每实例独立收敛的，跨实例共享会破坏语义。

## 测试策略

确定性测试（mock 上游，`deno task test`）：

- `deno/test/hybrid-routing.test.ts`
- `deno/test/deepseek-adapter.test.ts`
- `deno/test/sider-upstream-error.test.ts`
- `deno/test/duplicate-cache-isolation.test.ts`
- `deno/test/messages-hybrid-stream.test.ts`
- `deno/test/usage-attribution.test.ts`
- `deno/test/sider-first-routing.test.ts`
- `deno/test/sider-throttle.test.ts`
- `deno/test/sider-error-codes.test.ts`（1135 时长解析与 clamp、603 映射 413、保守档冷却取值）
- `deno/test/sider-max-strategy.test.ts`
- `deno/test/sider-telemetry.test.ts`
- `deno/test/prompt-cache.test.ts`（上游缓存：usage 缓存字段透传、前缀逐轮稳定、tool_choice 透传边界）
- `deno/test/vision-passthrough.test.ts`（图片块原样透传；无图片时仍压平成字符串以保住缓存前缀）
- `deno/test/tool-choice-none.test.ts`（none 摘 tools 兑现语义、不还原文本工具调用）
- `deno/test/stop-sequences.test.ts`（正文截断、stop_reason 改判、thinking 不受影响，两通道一致）
- `deno/test/upstream-capabilities.test.ts`（能力学习：判据、阈值推导、按上游隔离、拒绝降级）
- `deno/test/upstream-adaptation.test.ts`（adapter 集成：首次自动重试、学后直接注入、无缺陷上游零影响）
- `deno/test/upstream-error-detail.test.ts`（上游 4xx/5xx 的原因说明必须带到调用方）

重点覆盖：

- DeepSeek 原生 `tool_use` 能力补齐。
- DeepSeek 响应侧 `thinking` / `redacted_thinking` 透传。
- Claude Code 工具续轮历史转录，避免 DeepSeek `content[].thinking` passback 400。
- 文本工具调用兜底：两种转录格式都能还原成 `tool_use` 且 `stop_reason` 改判，
  复述历史 id 不还原，普通文本不误判；`input_json` 的三类畸形（未转义反斜杠、
  非法转义、未转义内层双引号）都有实测载荷用例，且命令不得被截断。
- Sider 的 SSE 内业务错误码（如 1135 用量超限）必须上抛，不能吞成空回复。
- 带工具的 `tool_result` 续轮不得被会话延续规则路由回 Sider。
- 重复响应缓存按流式隔离，流式响应不得被等价非流式请求回放。
- Sider-first 三条：长文本判据不误伤续轮（且真长文需求不被误伤）、超体量请求不投
  Sider、熔断按模型隔离且到期自动恢复。
  注意 `sider-availability` 是**模块级全局状态**：任何会真的触发 1135 的测试
  （如 `sider-upstream-error.test.ts`）都必须在 finally 里 `resetSiderAvailability()`，
  否则会顺着文件执行顺序泄漏给后续测试，制造顺序相关的偶发失败。
- 上游给的 1135 时长：四种实测文案都能解析（1 / 117 / 272 分钟、小时、秒），解析
  不出时行为退回固定两档；有时长则跳过「连续 3 次」的门，且上下界被 clamp 住。
  707 的退避阶梯要能真正翻倍（5→10→20→30 分钟）且不污染 1135 的 30 秒起步。
- DeepSeek 归因：带工具的请求记 `tools` 而非 `fallback`；Sider 受限兜底记
  `fallback`；DeepSeek 无工具真流式必须被计入统计（历史上漏埋）。

Node/Bun 侧适配器单元测试（mock fetch，不需要起服务）：

- `test/deepseek-adapter.unit.test.ts`，由 `npm run test:unit:node` 单跑，
  已并入 `npm run test:regression`。与 `deno/test/deepseek-adapter.test.ts`
  对应，保证双运行时的适配器行为同步。
- `test/request-converter.unit.test.ts`，同样并入 `npm run test:unit:node`，
  验证只传真实 cid 和单条 user 消息时仍附带父消息 ID，与 Deno 转换器测试对应。

Deno 集成回归测试库（打真实实例，`deno task test:e2e`）：

- 入口 `deno/test/integration/run.ts`，默认基础01–13；`E2E_CONTROLLER=true` 注册14–18，可用套件号筛选。套件18验证Hermes的OpenAI工具循环、SSE与单次登记预算。
- 目标地址用 `E2E_BASE_URL` 覆盖，默认 `http://localhost:$PORT`。
- 套件 06 模拟 Claude Code 的真实调用形态，对一个 Sonnet 与一个 Opus
  各跑一遍完整 agent 循环，验证持续对话与连续工具调用。
- 报告写入 `deno/test/integration/reports/`（已 gitignore）。
- 主控测试按目标选择14–18，指向正确开关与共享存储的实例；`E2E_CONTROLLER` 不修改服务端模式，不能将基础混合路由断言套在主控实例上。纯Sider测试可用`E2E_LIVE_MODEL`选择模型，并记录实际过滤范围。

结果分三态：`pass` / `fail` / `upstream`。默认退出码只按 fail 判定，但发布必须设
`E2E_REQUIRE_ALL_PASS=true`，fail 或 upstream 非零均不能通过。按配额使用
`E2E_CASE_PATTERN` 时记录执行集合，不能将部分用例冒充全套。

确定性测试里**不要用固定 `setTimeout` 等 KV 落库**。写入是 fire-and-forget，
`['live']` 还要排队串行提交，耗时随机器负载浮动；实测与 `deno fmt` 并发时
固定等待会偶发不够，让门禁无故变红——一个会偶发红的门禁等于没有门禁。
用 `deno/test/usage-stats-kv.test.ts` 里的 `waitForStats` 轮询到期望状态，
顺带把该文件的耗时从 ~1.5s 降到 ~40ms。

服务级黑盒测试（Node 侧，`test/` 目录）：

- `test/run-all-tests.ts`
- `test/01-health-check.test.ts`
- `test/02-basic-messages.test.ts`
- `test/03-session-persistence.test.ts`
- `test/04-streaming.test.ts`
- `test/05-token-counting.test.ts`

提交前至少运行：

```bash
npm run test:regression
```

服务级集成测试需要先启动服务：

```bash
bun run dev
npm run test:integration
```

真实外部集成测试允许记录上游行为波动：Sider 配额、active request、timeout 或模型没有复述会话上下文时，要在报告里区分“外部服务行为”与“本服务格式/路由错误”。

## 维护约束

- 不破坏 Anthropic Messages API 响应结构。
- 不把 Sider token 或 DeepSeek key 写入源码、测试输出或文档。
- Deno 与 Node/Bun 双运行时的核心逻辑要同步。
- 修改路由、模型、DeepSeek adapter 时必须补测试。
- `deno/.env` 只作为本地配置输入，不能提交（已被 .gitignore 覆盖）。
- 鉴权默认失败关闭：未配置 `AUTH_TOKEN` 返回 503，开放模式只能由 `ALLOW_OPEN_AUTH=true` 显式开启；
  看板 `/stats*` 需要凭证或登录 cookie，管理接口只认 `ADMIN_TOKEN`（回退 `AUTH_TOKEN`）。
  `security-hardening` 两套测试守着这些边界，改鉴权或看板时先跑它们。
- 文本工具调用只还原本次请求 `tools` 中声明过的工具名；未声明的保持文本（`textual_tool_use_undeclared_skipped`）。
- 重复响应缓存键含调用方 token 与会话 ID（`replayScopeKey`），不要回退成只按正文哈希。
