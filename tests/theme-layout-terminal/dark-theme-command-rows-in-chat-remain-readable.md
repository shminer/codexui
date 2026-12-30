### Feature: Dark theme command rows in chat remain readable

#### Prerequisites
- App is running from this repository.
- Open any thread that contains command execution entries.
- Appearance is set to `Dark` in Settings.

#### Steps
1. Open a thread with one or more command execution rows in the conversation.
2. Verify command label text, grouped command label text, and status text in collapsed rows.
3. Locate a file-change summary row (for example: `▶ 2 files changed · 2 edited`) and verify the chevron and summary text are readable.
4. Expand a command row to show output and inspect the output panel border contrast.
5. Confirm status colors for running/success/error command rows are distinguishable in dark mode.
6. Toggle back to `Light` theme and confirm command rows still use the existing light styling.

#### Expected Results
- Command labels and grouped command labels are readable against dark row backgrounds.
- File-change summary rows keep readable chevron and summary text in dark mode.
- Default status text is readable in dark mode.
- Running/success/error status colors remain visible in dark mode.
- Expanded command output border is visible without using a bright light-theme border.
- Light theme command row styling is unchanged.

#### Rollback/Cleanup
- Return appearance setting to the previous user preference.

### 手机端长命令与历史折叠

- 准备 375px 宽的对话，包含连续的成功、失败命令和一条正在执行的长 PowerShell 命令，另备一条 `/bin/bash -lc` 命令。
- 在浅色和深色主题下分别检查。运行中的长命令默认折叠，最多预览两行，状态「运行中」保持可见，输出隐藏。
- 点击预览行，确认命令正文完整换行，输出随执行更新。点「原始命令」可查看启动前缀，切换前后复制命令都应得到相同原文。复制输出时只得到输出内容。
- 在执行期间点顶部「收起」，确认正文恢复两行以内的预览，后续输出不会自动展开命令。再次点开应能看到最新输出。两条命令并行时，展开或收起其中一条不影响另一条。
- 检查历史组，确认有失败时显示异常标记。展开后每条命令最多预览两行，点开可查看完整内容和输出。运行结束后应并入相邻历史。并行执行时每条运行中的命令都应可见。
- 展开 Worked 记录，确认命令的显示、复制与折叠一致。完成后恢复原主题和窗口宽度。
