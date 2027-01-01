### Floating terminal window and virtual keys

在明暗主题下分别使用 320px、375px 和桌面宽度，打开终端并拖到最窄。手机端首行应为 Tab、Ctrl、Esc、PgUp、PgDn，第二行放四个方向键，按钮不遮挡缩放手柄。桌面保持原排布。完成后关闭测试终端。

手机和平板键盘复查

1. 在 375×812、768×1024 触屏设备上打开有多屏输出的终端，收起键盘。依次轻触 PgUp、PgDn 和四个方向键。输入框不应被重新聚焦，键盘保持收起。
2. 在手机横竖屏、平板、Windows 触控屏及 Linux 桌面上，普通 Bash 输出区点击 Page Up 和 Page Down 应能上下翻阅历史，不发送按键。单指上下滑动及鼠标滚轮应能滚动，终端外的页面保持原位。切换到备用缓冲区或先按 Ctrl 再翻页时，每次只发送一次原生按键。
3. 收起软键盘后，用轻触和鼠标点击翻页均不应重新聚焦。直接点终端正文仍可输入，再按方向键或翻页应保持已有输入焦点。方向键每次只发送一个对应序列。
4. 在明暗主题下复查，退出测试程序并关闭测试终端。

#### Feature/Change Name
The integrated Bash terminal is a draggable, resizable floating window on desktop and mobile, with a bottom shortcut row for common terminal control keys.

#### Prerequisites/Setup
1. App server running from this repository.
2. A thread or new chat with a selected local project folder.
3. Integrated terminal available from the header terminal command control.

#### Steps
1. Open the terminal and confirm it appears as a floating window above the conversation.
2. On a desktop viewport, drag the top horizontal grip to each screen edge.
3. Confirm the whole window, including the title bar and Close action, remains visible at every edge.
4. Drag the bottom-right resize grip wider, narrower, taller, and shorter.
5. Confirm the xterm grid refits without clipped prompt text and the Bash session remains connected.
6. Open a second terminal tab, switch tabs, and resize the window again.
7. Confirm only the active session receives the new terminal grid size and neither session is restarted.
8. In the bottom shortcut row, press Tab, Esc, PgUp, PgDn, and each direction key while Bash is focused.
9. Start `vim`, press `i`, type text, press Esc, enter `:q!`, and press Enter.
10. Confirm Vim enters insert mode, displays the typed text, exits normally, and no xterm parser error appears in the browser console.
11. Confirm each shortcut acts once and preserves the previous input focus.
12. Tap Ctrl, then press C on the physical keyboard; confirm the active Bash command is interrupted and Ctrl returns to its inactive appearance immediately.
13. Repeat step 12 with a physical direction key, PgUp, and PgDn.
14. On a narrow touch viewport, press and hold the top horizontal grip, then drag continuously with touch input; resize with the bottom-right grip and rotate, pinch-zoom, or otherwise offset the visual viewport while the terminal is open.
15. Open the virtual keyboard, then confirm the floating terminal is clamped inside the visible viewport with its title bar and Close action still available.
16. Switch the app between light and dark themes and repeat steps 1 through 5.
17. Hide the terminal, reopen it, and confirm it starts at the default centered geometry rather than restoring the prior drag or resize state.

#### Expected Results
- The terminal is a non-modal floating window above the application header and conversation, while Diff overlays remain above the terminal.
- The top horizontal grip and bottom-right resize handle work continuously with mouse and touch without activating terminal tabs or header actions accidentally.
- Window geometry never extends beyond the visible viewport after dragging, resizing, orientation changes, pinch zoom, visual-viewport offsets, or virtual-keyboard changes.
- The xterm grid fits its visible host and reports only changed column or row dimensions to the active PTY.
- Tab, Esc, and all four direction controls send one input each to the active session. PgUp and PgDn scroll locally in the normal buffer at any width unless Ctrl is armed. Otherwise they send one input each.
- Vim handles its terminal mode query without an xterm parser error, accepts input, and exits normally.
- Ctrl applies only to the next physical keyboard key, then resets; physical keyboard Ctrl combinations remain native xterm input.
- Existing New, Hide, Close, tab switching, quick commands, terminal output, and error handling remain usable.

#### Rollback/Cleanup
- Close terminal tabs created for this test, then hide the floating terminal.
