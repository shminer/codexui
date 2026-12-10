### Composer mode scoping and Fast mode support

#### Feature/Change Name
Plan mode is scoped to the current chat. The Fast mode switch is visible in the composer add menu for every model.

#### Prerequisites/Setup
1. Dev server running (`pnpm run dev`)
2. At least two existing threads are available
3. At least two models are selectable, including a model such as `gpt-6.2-sol`
4. Light theme and dark theme both available from the appearance switcher

#### Steps
1. In light theme, open thread A, open the composer add menu, and enable Plan mode.
2. Open thread B and confirm Plan mode is off by default.
3. Return to thread A and confirm Plan mode remains on for that thread.
4. Open Start new thread, enable Plan mode, send a first message, and confirm the created thread starts in Plan mode.
5. Return to Start new thread again and confirm Plan mode is off for the next new chat.
6. Select `gpt-6.2-sol` or another available model. Open the composer add menu and record the initial Fast mode setting.
7. Turn Fast mode on if needed and confirm a lightning icon appears next to the selected model. Reload the page, reopen the menu, and confirm the switch is still on.
8. Select another model, reopen the menu, and confirm the switch is still visible and on. Turn it off, reload, and confirm the switch is off and the icon is gone.
9. Switch to dark theme and repeat steps 1–8.

#### Expected Results
- Enabling Plan mode in one existing thread does not enable it in other existing threads.
- A new-chat Plan mode selection applies to the created chat but does not persist as the default for later new chats.
- The Fast mode switch is visible above Plan mode for either selected model. The setting survives reload, and the lightning icon follows the switch state.
- Composer controls and menus remain readable in light and dark themes.

#### Rollback/Cleanup
- Turn Plan mode off in any test threads if desired.
- Restore the initial Fast mode setting recorded in step 6 of the first run.

---
