### Source files open in the existing editor

#### Prerequisites/Setup
- Existing local server; disposable C/C++, Markdown, HTML with relative CSS, image and binary files under an allowed root.
- Include a filename with spaces, Chinese characters, `#`, `%`, the literal sequence `%20` and `?`; check both editable and safe read-only modes.

#### Steps
1. In TestChat send a unique marker and links to the files, then click each real message link and directory filename.
2. Confirm Markdown filenames open in visual mode and the pencil opens source mode. C/C++ still has syntax highlighting and Raw opens the unchanged file.
3. Save a disposable edit in writable mode; refresh and confirm persistence. In read-only mode confirm Save is disabled and direct PUT remains rejected.
4. Confirm HTML relative assets and image preview still work. Try an out-of-root path and a source file larger than 10 MB.
5. Repeat in light and dark themes, including an app preference opposite to the OS theme. Keep the editor tab open, change the app preference in the main tab, and confirm both editor chrome and code theme update. Record TestChat `hrefOk`, `titleOk`, `textOk` and screenshot evidence.

#### Expected Results
- Text opens in the editor; preview/raw routes preserve HTML assets. Special characters identify the correct file.
- Read-only policy, canonical root checks and file-size limits remain enforced; saving errors are visible.

#### Rollback/Cleanup
- Revert disposable file edits and remove the test thread/files.

### Markdown 预览与直接编辑

#### 准备
- 在允许访问的目录准备相同内容的 `.MD` 和 `.markdown` 文件。包含 YAML 头、中文、相对路径图片与文件链接、表格、任务、代码、公式、Mermaid 及 HTML 注释。保留原始副本。
- 分别使用允许编辑和只读的服务，覆盖浅色、深色、375×812、768×1024 与桌面。

#### 操作及预期
1. 从聊天链接和目录文件名进入预览，检查公式与图片。通过铅笔直接进入源码。未修改时来回切换，磁盘内容保持原样。
2. 在预览中直接改标题、正文和表格，勾选任务，插入公式，点击公式和图表修改。切换到源码确认变更。检查原有 YAML、未修改代码、相对路径、注释和换行。
3. 下载时确认提示并对照磁盘版本。尝试离开并取消，草稿仍在。用保存按钮及 Ctrl/Cmd+S 分别保存，刷新检查持久化。
4. 保存中继续输入，后续修改仍应标记未保存。模拟断网后保存，确认失败提示与草稿保留。恢复连接后重试。
5. 只读时可切换、查看原文件和下载，不可编辑或保存。直接 PUT 应返回 403。确认超过 10 MB 的文件仍可下载。
6. 在手机上检查工具栏横向滚动、长文件名截断和宽公式局部滚动。切换主题时确认源码和正文同步更新。
7. 在长文档中选中文字，滚到中间，往返切换两种模式。确认各模式恢复位置，另一侧没有修改时仍能撤销。撤销到磁盘内容后，应自动显示已保存。
8. 点击链接，依次检查打开、修改和取消链接。点图片修改替代文字和地址，再删除。用更多菜单增删表格行列及整表，检查切到源码后的内容。
9. 在手机竖屏和横屏打开公式窗口，输入有效及无效的 LaTeX。检查即时预览、错误反馈和键盘弹出时的操作按钮。取消后文档不变。
10. 同时包含引用式链接、HTML 注释、行内换行、相邻金额及带竖线公式时，修改相邻正文并保存。刷新后确认引用仍生效，表格列数不变，原始注释保留。

#### 清理
- 恢复原始文件并删除临时文件和下载副本。
