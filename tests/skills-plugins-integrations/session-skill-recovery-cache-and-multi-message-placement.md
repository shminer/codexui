### Session skill recovery cache and multi-message placement

#### Feature/Change Name
Recovered selected-skill metadata is cached per session log and attached to the latest user message in the turn.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. At least one installed skill is available in the composer `Skills` dropdown
3. Light theme and dark theme both available from the appearance switcher

#### Steps
1. In light theme, open an existing thread or start a new thread.
2. Select one skill from the composer `Skills` dropdown.
3. Type and send a short message.
4. Refresh or reopen the same thread twice.
5. Confirm the sent user message still shows one skill chip and does not accumulate duplicate chips.
6. Switch to dark theme and repeat steps 2-5 with another message.
7. 在同一轮用相同正文先后发送两条消息，第一条选择技能 A，第二条使用引导并选择技能 B。刷新两次，检查每条消息的技能标签。
8. Run `pnpm vitest run src/server/codexAppServerBridge.inlinePayload.test.ts`.

#### Expected Results
- Skill metadata recovered from session JSONL remains visible after repeated history loads.
- Repeated loads reuse the unchanged session recovery parse instead of reparsing the same log for every turn-bearing RPC.
- 已明确归属的技能保持在原消息上，技能 A 不重复显示在引导消息中。仅有整轮日志、无法确定归属的技能仍补到最后一条用户消息。
- Skill chips remain readable in both light and dark themes.

#### Rollback/Cleanup
- Remove disposable test messages/threads if needed.

---
