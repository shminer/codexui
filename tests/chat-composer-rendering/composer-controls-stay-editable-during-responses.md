### 首条消息、附件与草稿恢复

准备一次性项目、两个会话、可模拟创建失败的服务和包含多个文件的测试文件夹。分别在手机与桌面布局下检查。

- 在首页输入文字并附加图片、文件和技能。依次模拟工作树、临时目录、会话创建失败，每次失败后原稿仍可编辑并能重试。创建期间再次按回车不能重复提交，期间新写的草稿不应被旧请求清除。
- 主聊天和侧窗分别上传文件夹，延迟最后一个文件。点击发送、回车、快捷引导均不能提交部分附件。移除文件夹后再释放请求，已移除的文件不应重新出现。
- 让本地存储的写入或删除临时失败，恢复后切换会话再切回。新草稿应恢复，已发送的文字不应复现。
- 在主聊天和侧窗各提交带附言的审批，先等待响应再切换会话，另一次在响应前切换。只有保持原目标时发送一次附言，其他会话不应收到它。

恢复网络与存储行为，清理测试项目、附件、草稿和临时会话。

### 新对话的模型和思考深度

- 准备一个没有已保存偏好的测试账号，模型目录中第二项为推荐模型，推荐深度为 High。
- 打开新对话，检查模型名和深度以及两个下拉列表的选中项。发送首条消息，核对请求中的模型和深度与界面相同。
- 更换目录中的推荐项并重开新对话，确认选中新的推荐项和深度，已有会话保持原选择。再手选模型和深度，刷新后确认两项仍保留。
- 新增并选中一个临时模型，再删除它。确认回到推荐模型，推荐项变化后不会固定到之前的回退值。
- 清理测试会话，恢复测试账号的模型目录和偏好。

### Composer controls stay editable during responses

#### Feature/Change Name
Model, skill, thinking, and plan controls remain usable while a thread turn is in progress.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. A thread that can produce a long enough response to interact with the composer while the assistant is responding
3. 准备一个已启用的技能和一个同名临时提示词，另备一个支持多档思考强度的模型。
4. Light theme and dark theme are available from the appearance switcher

#### Steps
1. In light theme, send a message that starts an assistant response.
2. While the response is still streaming, type a follow-up draft in the composer.
3. 先收起手机键盘，点击模型名并直接选择模型。再次打开列表，手动点击搜索框，搜索并切换模型。再打开模型列表，直接点思考强度，按 Escape 关闭。
4. 输入 `/` 和同名关键词，用上下键、Enter 和 Tab 分别选中技能和提示词。
5. 单击思考强度，选择当前模型支持的另一档。
6. Open the attachment menu and toggle plan mode.
7. Verify the stop button and send/queue behavior still match the in-progress turn state.
8. Switch to dark theme and repeat steps 1 through 7.
9. 在 320px 和 375px 宽度下打开手机键盘，选择长模型名、Extra high 和一个长名称技能。切换「+」菜单中的 Fast 开关，分别打开两个下拉框，再点击外部。
10. 输入多行草稿，切换全屏再退出。保留草稿和技能，切换到 768px 以上桌面宽度。通过 `/` 再次选择同一技能，切换回手机宽度。
11. 在 360px 和 700px 宽度下分别打开新对话和已有对话，检查浅色、深色及有排队消息时的底栏，再打开侧窗和全屏编辑。
12. 在主对话、侧窗和独立窗口中，输入「前文 /关键词 后文」，将光标置于关键词末尾，选择提示词。再用 `/` 新建提示词，重新搜索后先取消删除，再确认删除。用 `@` 添加文件。

#### Expected Results
- The message textarea remains editable while the assistant is responding.
- Model, skills, thinking, and plan controls are not disabled during the in-progress response.
- Selected controls update the composer state for the next submitted or queued message.
- Stop remains available while no draft content is present, and the submit button switches to the configured steer/queue behavior when draft content exists.
- Light-theme and dark-theme controls remain readable and do not overlap.
- 每次打开模型列表时，搜索框都不会自动获得焦点，手机键盘保持收起。手动点击搜索框后键盘弹出，输入关键词可筛选模型。
- 点击模型名或思考强度直接打开对应列表，同一时间只显示一个。选择、点击外部或按 Escape 后关闭。Fast 闪电随开关显示，长模型名省略，思考强度与右侧操作完整可见。
- 桌面与手机交互一致。切换布局和全屏时草稿、技能与参数不丢失。同名候选标明类型，技能排在前面且不重复添加，长列表可滚动。
- 选择或新建提示词只替换光标处的斜杠和关键词，保留前后文字，光标位于插入文本末尾。仅提示词可删除，取消删除不改变列表，确认后该项消失，草稿不变。文件引用仍正常。
- 手机主对话底栏和队列铺满左右两侧，只有顶部细分隔线，无外框、阴影或横向滚动。侧窗保留原有边距，手机主对话全屏编辑的工具栏保持可见。

#### Rollback/Cleanup
- Remove any disposable queued messages or test skill selections from the thread.
- 删除临时提示词，恢复原模型、思考强度、Fast、计划模式、主题和窗口宽度。
