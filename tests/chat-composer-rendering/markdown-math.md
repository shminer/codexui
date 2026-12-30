### 聊天 Markdown 和数学公式

#### 前置条件
在允许访问的临时项目中准备 `My Files/Doc (1).md` 与 `plot.png`，打开 TestChat。分别覆盖浅色、深色、375×812、768×1024 和桌面窗口。

#### 操作与预期
1. 用本次唯一标记替换下方 `TEST-MATH-ID` 后发送消息。在实际消息行中检查加粗斜体、列表、任务、图片放大、表格和公式，确保长公式只在自身范围内横向滚动。
2. 核对文件链接的 `hrefOk`、`titleOk` 与 `textOk`，应分别指向 `/codex-local-open?path=` 加编码后的绝对路径、原路径 `./My Files/Doc (1).md`、标签“文档”。检查右键打开、复制和编辑，保存截图到 `output/playwright/testchat-markdown-math-cjs.png`。
3. 让助手流式重复公式，观察未闭合时保留源码，闭合后自动渲染。金额、行内代码、普通代码块均不应渲染为公式。非法公式保留源码。复制代码应得到完整代码内容。检查 Mermaid 的缩放和复制。
4. 在计划卡片、子代理、归档预览和独立侧窗中检查同类内容。刷新侧窗后数学字体及主题应保持正确。主会话普通消息未出现公式时，检查没有因正文渲染而单独加载 KaTeX。

````md
TEST-MATH-ID

> 1. **加粗 _斜体_**
>    - [x] [文档](./My Files/Doc (1).md)

![图片](plot.png)

金额 $5 和 $10，代码 `$x_i$`，公式 $x_i$ 与 \(y^2\)。

| 代码 | 范数 |
| --- | ---: |
| `a|b` | $|x|$ |

$$
\begin{aligned}a &= 1 \\ b &= 2\end{aligned}
$$

\[\begin{bmatrix}1&2\\3&4\end{bmatrix}\]

$\badcommand{x}$

```math
\frac{1}{2}
```

```js
const amount = '$x$'
```

```mermaid
flowchart LR
A --> B
```
````

#### 清理
删除本次临时会话及示例文件。
