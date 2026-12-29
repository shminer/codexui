### Feature: Skills dropdown closes after selection in composer

#### Prerequisites
- App is running from this repository.
- At least one thread exists and can be selected.
- At least one installed skill is available.

#### Steps
1. Open an existing thread so the message composer is enabled.
2. Click the `Skills` dropdown in the composer footer.
3. Click any skill option in the dropdown list.
4. Re-open the `Skills` dropdown and click the same skill again to unselect it.
5. 在手机组合菜单里选择技能后取消选择。在输入框键入 `/` 和已安装技能名的部分字符，点击匹配项。在已有正文中重复操作，用方向键和 Enter 或 Tab 选择同一个技能。
6. 按 Esc 取消选择列表。输入网址、`/tmp/src`、`@src` 和中文输入法候选词，确认各自的输入行为。

#### Expected Results
- The skills dropdown closes immediately after each selection click.
- Selected skill appears as a chip above the composer input when checked.
- Skill chip is removed when the skill is unchecked on the next selection.
- 斜杠候选只列技能。选择后只移除检索片段，保留前后正文和光标位置，标签不重复，消息不会自动发出。Esc 保留原文，网址和多级路径不触发技能提示，文件检索仍可用，输入法确认不会误选技能。

#### Rollback/Cleanup
- Remove the selected skill chip(s) before leaving the thread, if needed.
