# aionrs PR 提案：为 Session.messages 添加 per-turn token usage

- 日期: 2026-05-20
- 状态: 草稿 (内部讨论用), 后续推送至 iOfficeAI/aionrs 仓库作为 PR description
- 目标仓库: https://github.com/iOfficeAI/aionrs (tag v0.1.25 基准)
- 关联: AionUi v3 使用统计扩展 (docs/prds/settings/agent_usage/v2-observability-design.md 后续)

---

## 1. 背景

aionrs 当前已经在 `~/.aionrs/sessions/<date>_<id>.json` 持久化 Session 状态, 包含:

```rust
pub struct Session {
    pub id: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub provider: String,
    pub model: String,
    pub cwd: String,
    pub total_usage: TokenUsage,    // ← session 级累计
    pub messages: Vec<Message>,
}
```

`total_usage` 是 session 启动以来 4 类 token (input / output / cache_creation / cache_read) 的全量累计, 在每个 turn 结束时由 engine 累加 (engine.rs:555-558)。

**当前缺失**: `Vec<Message>` 里 assistant Message 不带 per-turn 的 token usage。所有 token 数据**只能拿到 session 终值**, 无法做时间维度分析。

## 2. 动机

aionrs 是通用 Rust agent runtime。下游产品 (Cline, Continue, AionUi 等) 想做 token 使用分析时, session-level 累计不够用:

- 趋势图: 想画 "用户今天 LLM 调用量", 需要 per-turn 的 timestamp + usage
- 成本归因: 单 session 跨多个 model 切换 (大模型 → 小模型 fallback) 时, 终值无法区分每段消耗
- 性能分析: "哪个 prompt 段触发了 cache miss"需要看 turn 序列
- 用户视角的真实时间窗 (今日 / 7d / 30d): 长会话跨午夜时全部计入结束日期, 精度退化

session-level `total_usage` 已经有了, 但**这是聚合, 不是流水**。流水数据 (per-turn) 在 engine 内部完整存在 (`turn_usage: TokenUsage`, engine.rs:515), 只需要在写入 `messages` 时一并保留即可——零额外计算。

## 3. 提案

### 3.1 数据结构改动 (向后兼容)

`crates/aion-types/src/message.rs`:

```rust
/// One conversational turn. May carry per-turn LLM usage stats when this
/// message is an assistant turn produced by the engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: Role,
    pub content: Vec<ContentBlock>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timestamp: Option<DateTime<Utc>>,

    /// Token usage attributed to this turn.
    /// - Set by the engine when emitting an assistant Message after a
    ///   provider stream completes.
    /// - `None` for: user messages, tool-result messages, legacy sessions
    ///   serialized before this field was added, and any Message produced
    ///   outside the engine (tests, manual construction).
    /// - Sum of all assistant messages' `usage` in a session equals
    ///   `Session.total_usage` (modulo turns interrupted before stream end).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TokenUsage>,
}
```

**兼容性**:

- `#[serde(default)]` + `#[serde(skip_serializing_if = "Option::is_none")]`
- 旧 session.json (无 `usage` 字段) 反序列化为 `None`, 不报错
- `Message::new()` / `Message::now()` 构造函数不改, 新字段默认 `None`
- 加可选构造函数 `Message::now_with_usage(role, content, usage)` 给 engine 用
- 任何用 `Message { role, content, timestamp }` struct literal 的代码会编译失败 → 需要更新, 但 grep 显示这种用法只在 engine.rs 自身和测试里 (受控范围)。如果希望完全无破坏, 可以加 `#[non_exhaustive]` 或保持现有构造函数为权威入口

**Builder 模式备选** (如果 reviewer 倾向更保守):

```rust
impl Message {
    pub fn with_usage(mut self, usage: TokenUsage) -> Self {
        self.usage = Some(usage);
        self
    }
}
// 用法: Message::now(role, content).with_usage(turn_usage)
```

Builder 模式完全无破坏 (现有所有 `Message::new`/`now` 调用点不需改), 推荐用这种。

### 3.2 engine 改动

`crates/aion-agent/src/engine.rs` 大约第 621 行附近:

```rust
// 原代码
self.messages
    .push(Message::now(Role::Assistant, assistant_content));

// 改后 (builder 模式)
self.messages.push(
    Message::now(Role::Assistant, assistant_content).with_usage(turn_usage.clone()),
);
```

`turn_usage` 在同一个作用域里已经存在 (engine.rs:515, 在 `LlmEvent::Done` 分支里被填充)。无新增计算, 只是改一行 push。

### 3.3 不变量

新增可在文档和测试里断言的不变量:

```
Σ(session.messages[i].usage) over assistant messages with usage != None
  ==
  session.total_usage
```

例外:

- session 在 stream 完成前被中断 (`UserAborted`) 时, 当前 turn 没有 `LlmEvent::Done`, `turn_usage` 为零, 与 `total_usage` 一致 (都不计入此 turn)
- 通过 `messages.push(...)` 手动注入的 Message 不带 usage, 不影响不变量

### 3.4 兼容性矩阵

| 场景                                                    | 行为                                                                                                                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 旧 v0.1.25 写入的 session.json + 新 binary 读           | ✅ 反序列化 OK, `messages[].usage` 均为 `None`, `total_usage` 正常                                                                                           |
| 新 binary 写入的 session.json + 旧 v0.1.25 binary 读    | ✅ 旧版 ignore 未知 `usage` 字段, 行为不变                                                                                                                   |
| 新 binary 写入的 session.json + 第三方下游 deserializer | ✅ 多数 JSON 库 ignore 未知字段; 严格 deserializer 需加 `#[serde(deny_unknown_fields)]` 移除后才能用——但 aionrs 自身和当前已知下游都没用 deny_unknown_fields |
| 中途升级 (旧 session 接着用新版跑)                      | ✅ load 时 `usage` 默认 None, 新增 turn 写时填值; 同一 session 出现 None + Some 混杂是合法状态                                                               |

## 4. 测试

| 测试                                                                                                                                                     | 覆盖            |
| -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| `aion-types` 单测: 序列化/反序列化, 旧 JSON 无 `usage` 字段不报错                                                                                        | 兼容性          |
| `aion-agent` 单测: engine 跑 mock provider 一个 turn 后, `messages` 最后一条 assistant Message `usage.is_some()` 且值与 LlmEvent::Done 提供的 usage 相等 | engine 填值正确 |
| `aion-agent` 单测: 跑 N turn 后, `Σ messages[].usage == session.total_usage` 不变量                                                                      | 数学一致性      |
| `aion-agent` 单测: 用户在 turn 中途 Quit (UserAborted) 后, 最后一个 turn 不写入带 usage 的 assistant Message                                             | 中断场景        |

测试用现有 `MockProvider` (engine.rs:899 附近) 即可, 无需新依赖。

## 5. 非目标 (本 PR 不做)

- ❌ 给 user/tool_result Message 添加 usage (这些 turn 不消耗 LLM token, `Option<TokenUsage>` 自然为 None)
- ❌ 改变 `Session.total_usage` 计算逻辑 (保持向后兼容, 仍是终值)
- ❌ 添加 per-turn duration / per-turn tool call 统计 (有价值但属另一个 PR, 范围爆炸)
- ❌ 修改 `OutputSink::emit_stream_end` signature (该 trait 已经有完整 4 类 token 参数, 是 host 决定怎么消费)
- ❌ aionrs 自己写额外的 events.jsonl (已有 session.json 持久化, 加字段比另写文件简单)

## 6. 改动量估算

| 文件                                      | 改动                     | 行数       |
| ----------------------------------------- | ------------------------ | ---------- |
| `crates/aion-types/src/message.rs`        | 加字段 + builder 方法    | +12 / -0   |
| `crates/aion-agent/src/engine.rs`         | 一处 push 改成 builder   | +1 / -1    |
| `crates/aion-types/src/message.rs` (test) | 序列化/反序列化测试      | +25        |
| `crates/aion-agent/src/engine.rs` (test)  | engine 填值 + 不变量测试 | +40        |
| **合计**                                  |                          | **~80 行** |

## 7. PR 提交清单

向 iOfficeAI/aionrs 提 PR 前:

- [ ] 在 aionrs 仓库新分支实现上述改动
- [ ] `cargo test --workspace` 全绿
- [ ] `cargo fmt --all -- --check`
- [ ] `cargo clippy --workspace -- -D warnings`
- [ ] 序列化兼容性: 用 v0.1.25 写一个 session.json, 用 new binary 加载, 验证 OK
- [ ] 反向兼容性: 用 new binary 写一个 session.json, 用 v0.1.25 加载, 验证 OK
- [ ] PR description 引用本提案 (URL 或全文)
- [ ] 在 CHANGELOG (release-please 自动生成) 标注 `feat(types): add optional per-turn usage to Message`

## 8. 后续 (本 PR 范围外)

aionrs 这边落地后, AionUi 端的消费工作 (与本 PR 解耦):

1. AionUi 端写 `AionrsParser`, 扫 `~/.aionrs/sessions/*.json` 与 `~/<aionrs-cwd>/.aionrs/sessions/*.json` (cwd-local)
2. 把 `Session.messages[].usage` 展平为 per-event `UsageEvent`, 时间用 `Message.timestamp` (缺失时退回 `session.updated_at`)
3. 与现有 `ClaudeParser` / `CodexParser` 同构, 进入 v2 聚合管线
4. 仪表盘 by_agent / by_project / by_model 自动包含 aionrs 维度, 无需前端改动

---

## 附录 A: aionrs 当前代码定位

| 位置                                       | 内容                                                  |
| ------------------------------------------ | ----------------------------------------------------- |
| `crates/aion-types/src/message.rs:64-72`   | `TokenUsage` struct (已有)                            |
| `crates/aion-types/src/message.rs:Message` | 要加字段的位置                                        |
| `crates/aion-agent/src/engine.rs:515`      | `turn_usage` 变量定义 (turn 内 LLM stream 完成后填充) |
| `crates/aion-agent/src/engine.rs:621`      | assistant Message push 处, 主要改动点                 |
| `crates/aion-agent/src/engine.rs:555-558`  | `total_usage` 累加 (保持不变)                         |
| `crates/aion-agent/src/session.rs:9-18`    | Session struct (无需改)                               |
| `crates/aion-agent/src/session.rs:86`      | session save (序列化自动带新字段)                     |

## 附录 B: 等价的备选实现

如果 reviewer 不喜欢往 `Message` 加字段, 备选方案是新引入 `TurnSummary` 类型挂在 Session 上:

```rust
pub struct TurnSummary {
    pub message_index: usize,     // 指向 messages[i]
    pub timestamp: DateTime<Utc>,
    pub usage: TokenUsage,
}

pub struct Session {
    // ...existing fields...
    pub turns: Vec<TurnSummary>,  // 新增, 与 messages 平行
}
```

**Trade-off**:

- ✅ `Message` 完全不变, 第三方更稳
- ❌ 需要维护 `message_index` 与 `messages` 的一致性 (重排/删除消息时)
- ❌ 查询时需要 join, 不如直接挂在 Message 上自然
- ❌ Session struct 加一个字段, 序列化更冗长

推荐主提案 (Option<TokenUsage> 直接挂 Message), 备选保留供讨论。
