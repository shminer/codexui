### Selected skills visible on sent chat messages

#### 对话中追加技能和子代理委派

1. 准备两个同名但路径不同的测试技能，分别要求回复独立的验证词。在手机和桌面打开主会话与侧窗，启动一轮较长的任务。
2. 只选技能、不填正文，分别用引导按钮和 Ctrl/Cmd+Enter 提交。已有排队消息时确认优先发送当前技能，原队列不变。再将带技能的消息排队，编辑后手动引导一次，另一次等待自动发送。
3. 同一轮用相同正文分别选择两个不同路径的技能，再发不带技能的引导。检查请求保留技能项及对应名称、路径，刷新后每条仅显示自己的技能。没有选技能的消息仍按原格式发送。混合图片和附件时，本地图片只列一次。
4. 明确要求父代理委派子任务，再追加带技能的引导并要求继续该子任务。检查创建和后续委派消息是否包含适用的名称与路径，核对独立验证词及子代理实际读取记录。未授权委派时，技能选择本身不触发创建子代理。
5. 删除临时测试技能和排队消息，关闭测试会话。

#### Feature/Change Name
Selected composer skills are shown as skill chips on the user message after send/history load.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. At least one installed skill is available in the composer `Skills` dropdown
3. Light theme and dark theme both available from the appearance switcher

#### Steps
1. In light theme, open an existing thread or start a new thread.
2. Open the composer `Skills` dropdown and select one skill.
3. Type and send a short message.
4. Confirm the sent user message shows exactly one `Skill` chip with the selected skill name. Send another message with the same skill and confirm each message independently has one chip.
5. Click the skill chip and confirm the current browser tab opens the skill `SKILL.md` file through the local browse view.
6. Refresh, then reopen the thread and confirm each message still has exactly one visible and clickable chip for that skill.
7. Switch to dark theme and repeat steps 2-6 with another message.

#### Expected Results
- Selected skills are visible on the user message, not only in the composer before send.
- Skill chips show the skill name and expose the skill path in the tooltip.
- Skill chips link to the selected skill file using the local browse route in the current tab.
- Skill chips remain visible after thread history reload.
- Duplicate skill records with the same normalized path produce one chip per message; same-name skills at different paths remain distinct.
- Skill chips are readable in both light and dark themes.

#### Rollback/Cleanup
- Remove disposable test messages/threads if needed.

---
