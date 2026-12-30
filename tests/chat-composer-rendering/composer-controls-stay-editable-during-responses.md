### Composer controls stay editable during responses

#### Feature/Change Name
Model, skill, thinking, and plan controls remain usable while a thread turn is in progress.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. A thread that can produce a long enough response to interact with the composer while the assistant is responding
3. At least one installed skill or saved prompt
4. Light theme and dark theme are available from the appearance switcher

#### Steps
1. In light theme, send a message that starts an assistant response.
2. While the response is still streaming, type a follow-up draft in the composer.
3. Open the model dropdown and select a different model.
4. Open the skills dropdown and select a skill or saved prompt.
5. Open the thinking dropdown and select a different value.
6. Open the attachment menu and toggle plan mode.
7. Verify the stop button and send/queue behavior still match the in-progress turn state.
8. Switch to dark theme and repeat steps 1 through 7.
9. 在 320px 和 375px 宽度下打开手机键盘，选择长模型名、Extra high 和一个长名称技能。点击组合按钮，分别操作模型、思考强度和技能，再点击菜单外部。
10. 输入多行草稿，切换全屏再退出。保留草稿和技能，切换到 768px 以上桌面宽度。分别使用组合菜单和输入框中的 `/` 选择同一技能，切换回手机宽度。
11. 在 360px 和 700px 宽度下分别打开新对话和已有对话，检查浅色、深色及有排队消息时的底栏，再打开侧窗和全屏编辑。

#### Expected Results
- The message textarea remains editable while the assistant is responding.
- Model, skills, thinking, and plan controls are not disabled during the in-progress response.
- Selected controls update the composer state for the next submitted or queued message.
- Stop remains available while no draft content is present, and the submit button switches to the configured steer/queue behavior when draft content exists.
- Light-theme and dark-theme controls remain readable and do not overlap.
- 手机普通模式上方为模型、思考强度组合按钮和侧窗，下方为加号、输入框和发送或停止按钮。多行输入时左右按钮保持底部对齐。键盘弹出时技能搜索框可见，长候选列表可滚动。
- 桌面保留上方输入和底部工具栏，组合菜单与手机一致。切换布局和全屏时草稿、技能与参数不丢失，技能不重复添加，所有按钮均在边框内。
- 手机主对话底栏和队列铺满左右两侧，只有顶部细分隔线，无外框、阴影或横向滚动。两侧按钮保留安全间距，侧窗和全屏编辑仍使用原有边距。

#### Rollback/Cleanup
- Remove any disposable queued messages or test skill selections from the thread.
