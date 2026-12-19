### Composer mode scoping and Fast mode support

#### Feature/Change Name
Plan mode is scoped to the current chat. The Fast mode switch is visible in the composer add menu for every model.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. At least two existing threads are available
3. At least two models are selectable, including a model such as `gpt-6.2-sol`
4. Light theme and dark theme both available from the appearance switcher
5. Record the original top-level `service_tier` in the local Codex config, including whether it is unset.

#### Steps
1. In light theme, open thread A, open the composer add menu, and enable Plan mode.
2. Open thread B and confirm Plan mode is off by default.
3. Return to thread A and confirm Plan mode remains on for that thread.
4. Open Start new thread, enable Plan mode, send a first message, and confirm the created thread starts in Plan mode.
5. Return to Start new thread again and confirm Plan mode is off for the next new chat.
6. Select `gpt-6.2-sol` or another available model. Open the composer add menu.
7. Turn Fast mode on if needed and confirm a lightning icon appears next to the selected model. Reload the page, reopen the menu, and confirm the switch is still on.
8. Select another model, reopen the menu, and confirm the switch is still visible and on. Turn it off, reload, and confirm the switch is off and the icon is gone.
9. Switch to dark theme and repeat steps 1–8.
10. Open an existing chat using a model that supports Fast. With the browser network inspector open, turn Fast on and send a new message. Inspect the `turn/start` RPC body, wait for the turn to finish, then turn Fast off and send another message in the same chat.
11. While a turn is running, queue a message in the main chat. Toggle Fast before the active turn finishes, then check the Codex turn log when the queued message starts.
12. Set `service_tier = "priority"` in the local Codex config and reload the page. Repeat with `service_tier = "fast"`.
13. Start a Fast turn. While it runs, disable Fast and send a steer. After completion, send a new message. Repeat from Standard to Fast in the main and side chats.
14. Remove the top-level `service_tier`, reload, and send a message in a chat previously set to Fast.
15. Enable Fast and reload. Delay the initial `config/read` response in the network inspector, send a message in an existing chat, then release the response.
16. In a local test bridge, make the first `config/read` during dequeue fail. Queue a message during an active turn and let the next read succeed with Standard selected.

#### Expected Results
- Enabling Plan mode in one existing thread does not enable it in other existing threads.
- A new-chat Plan mode selection applies to the created chat but does not persist as the default for later new chats.
- The Fast mode switch is visible above Plan mode for either selected model. The setting survives reload, and the lightning icon follows the switch state.
- In the same existing chat, the first new turn sends `serviceTier: "priority"` and the next sends `serviceTier: "default"`. The queued turn uses the speed selected when it starts. All three omit `serviceTierForTurn`.
- A steer sends the new `serviceTier` and keeps the active turn ID and speed. The next turn uses the new speed.
- With no configured tier, the switch is off and the request sends `serviceTier: "default"` even in the previously Fast chat.
- The first send waits for the pending read and sends `serviceTier: "priority"` without a second config request for the turn.
- Failed dequeue reads leave the message at the front of the queue. Recovery sends it once with `serviceTier: "default"`.
- Both `priority` and `fast` show the switch as enabled after reloading.
- Composer controls and menus remain readable in light and dark themes.

#### Rollback/Cleanup
- Turn Plan mode off in any test threads if desired.
- Remove any network delays and test bridge failure overrides.
- Restore the original `service_tier` value, or remove the key if it was originally unset.

---
