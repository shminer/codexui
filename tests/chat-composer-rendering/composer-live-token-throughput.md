### Feature: Live and retained output-token throughput above the composer

#### Prerequisites
- Run the app with a Codex app-server that emits `thread/tokenUsage/updated` with `turnId`.
- Prepare a normal prompt, a tool-using prompt, and two threads. Use light and dark themes.

#### Steps
1. 发送普通消息，检查收到第一段非空正文前的状态。记录从轮次开始到首段正文的时间。
2. 等待多段正文和整轮结束，用输出累计值增量除以整轮秒数核对平均 TPS。
3. 切换会话再返回，开始新一轮，检查统计重置。
4. Run the tool-using prompt and observe the line during a tool wait. Complete a turn with no usage, then reload the page.
5. Repeat in light and dark themes at desktop, `375x812`, and `768x1024` viewports.
6. While a turn runs, queue one message and then several messages. Inspect the TPS line, queue and input together; edit, steer, delete and reorder queued messages. Expand the terminal and trigger an approval request. Repeat the queue checks in a side conversation and its popped-out window.
7. In an existing main thread, click the side-conversation icon next to Send/Stop. Minimize and reopen the side chat. Confirm that its own input has no nested side-chat icon. Open the main input's add menu and inspect Goal; type a draft, switch threads and return, then reload.

#### Expected Results
- 输入框上方仅展示可用数据，例如「首字 1.8s · 平均 42.6 TPS」。两项都缺失时整行隐藏。
- 首字只记录一次。整轮完成后才显示平均 TPS，包括工具与等待时间。中途重连、缺少可信基线或累计值回退时隐藏平均值。
- Switching threads displays that thread's own latest result; reload restores completed results from existing local summaries. The line stays readable without clipping or overlap in both themes and all viewports.
- With queued messages, the order is TPS, queue, input. TPS stays outside the continuous queue/input border and wraps on narrow screens. Queue and input have matching left/right edges, no gap and no rounded input corners at their shared boundary. Without a queue, the input has its full rounded outline. The terminal sits above the input area; approvals retain a queue directly attached to the request panel. Queue actions never submit the input form.
- Main composers enable the side-conversation icon, Goal and draft persistence by default. Side composers explicitly disable these capabilities; their drafts are stored per parent thread in this browser. Main drafts survive thread switching and reload.

#### Rollback/Cleanup
- No cleanup is needed. Test turns remain in their threads; disposable local summaries can be cleared by removing `codex-web-local.turn-summaries.v1` from browser storage.
- Remove disposable queued messages, close the test terminal and end any temporary side conversation after the layout check.
