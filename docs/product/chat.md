# Chat and questions

## What the user sees

One conversation per game. User messages are right-aligned bubbles, images above or alone; long
ones fold with Show more. Any existing file the chat names is a link: game Markdown and
images open beside it, others in their app (programs only shown). Only the prompt bar sends.
Dropped pictures stay pictures; other files become links. @ tags (max 5): local games read-only,
Genex ones in `.studio/refs/`, assets `src/assets/`.

Chat work shows its status and clock; waiting is static. A running build is one card that holds
still: steps counted and their list, each step opening its row on Builds. Run workers get no lines.

Neighboring tools group under **Worked on N steps** (or **Worked in Unreal**);
failures stay visible. Play views and assets sit under their work. Build updates use a short
status and See it; a finished build is that card with Play, opening Builds; checks stay in Builds
and Studio. A build that taught nothing adds no learned line. Exact values:
[design specification](../agent/design.md#chat-reading-and-activity).

## Questions and plans

Messages reach agents verbatim. Replies get current plugin, account and MCP facts;
asking about plugins never resumes a build. A reply may start workers in the chat's mode (Plan holds writers), stopping
with it; each is one line opening its work on Builds. Background work is one line with Stop until Genex
quits; agents may [look at apps](projects-engines.md#plugins-on-or-off) in any mode.

- `ask_user` questions show above the composer with up to three answers; ⌘↩ presses the
  first, typed words answer.
  Progress is never one; an unsaid game, look or engine before a build is: **Question 2 of 4**.
- Permission requests wait above the composer; a worker's plugin
  questions appear in its run, cancelled with it. Plugins ask Allow once or Don't allow; Claude asks **Allow once**, the grant it offers
  (**Always allow …**) or **Deny**, or takes words instead; a plan leaving Plan is approved
  into a mode. Stop, the turn's end or a restart withdraws one; answered ones collapse.
- Settings → Permissions lets cua-driver drive the Mac or PC
  ([computer use](../computer-use.md#the-persons-computer)).
- A game reply's one-line `bash` block offers **Run** and **Copy**; output shows below and
  reaches the agent unseen, reopening no build.
- **Plan mode** (Add's bulb, one message) requires **Approve** per Markdown draft.
  Genex allows three continuations for truncated plans. Incomplete drafts allow only
  **Try again**, **Make changes** or **Cancel**. Failures offer Choose model, Model providers, Try again, Dismiss.

## Sending, waiting and history

A sent message shows at once: idle, as the next bubble, **Sending** until saved.
While the chat works it reaches that work at its next step (else waits below with **Send now**,
**Edit**, **Remove**): **Sending…** until read, then sits there. A changed model or effort applies
from there; workers carry over or finish. A build's lead breaks off to answer it.
During work a sendable draft shows Send, else Stop; Stopping shows until done; a repeat
within 5 s is ignored. The stopped build shows its result, else Stopped once, with Resume. A
message a quit cut off is retried once, then left to resend.

**Rewind** sits beside every sent bubble unless the chat answers; a running build stops first.
It and later messages leave chat and model context (the log keeps them); a fresh session
answers next; it returns to the composer with pictures and follow-ups. **Restore game
files** returns the folder to before it, off at first if files changed outside the chat (else a
line says why). Its line offers **Bring back newer version** until another message; the chat
stays rewound. Files too large to save stay, named in dialog and chat. Outside Unreal projects'
changes stay ([Unreal](projects-engines.md#unreal)).

History is paged; scrolling up stops following.

## Where to work

[ChatPanel](../../src/renderer/panels/ChatPanel.tsx) feeds the transcript,
[chat components](../../src/renderer/chat) draw it,
[PromptBar](../../src/renderer/ui/PromptBar.tsx) writes.
Queue and session internals: [conversation lifecycle](../conversation-lifecycle.md).
