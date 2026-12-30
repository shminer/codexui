### Composer expands long drafts to full screen

#### Feature/Change Name
Thread composer full-screen expand control for multi-line drafts.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev --host 127.0.0.1 --port 4173`)
2. Any existing thread is open and send controls are enabled
3. Light theme and dark theme both available from the appearance switcher

#### Steps
1. 在浅色主题中输入单行短消息，再输入第二行。清空后，粘贴一段能自然换行的长文本，分别在有、无技能标签时重复检查。
2. 确认两行时出现向外的斜向双箭头，点击区域至少为 36px，正文和标签不被遮挡。
3. Click the expand button.
4. 在手机键盘打开时展开，检查正文、技能、附件和底部的模型、侧窗、发送按钮。移动光标，继续编辑，再删除至一行。确认右上角向内的双箭头仍可点击。
5. Click the collapse button.
6. Confirm the composer returns to its normal inline size with the draft still intact.
7. Switch to dark theme and repeat steps 1-6.
8. 在桌面重复以上步骤，并确认发送后恢复普通输入框。

#### Expected Results
- Short drafts do not show the expand control.
- Long or overflowing drafts show an icon-only expand control.
- Full-screen mode uses the same draft state and submit controls as inline mode.
- Full-screen and inline states are readable in light theme and dark theme.
- 手机主对话展开时覆盖应用工具栏，暂时隐藏速度统计和队列，操作栏留在键盘上方。收起后恢复原布局，光标和草稿保留。桌面展开时保留顶部导航，普通模式保留圆角框体。

#### Rollback/Cleanup
- Clear the draft from the composer.

---
