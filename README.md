# Codex Control for Stream Deck

Codex Control turns an Elgato Stream Deck into a compact Codex command console inspired by the Codex Micro workflow: persistent agent keys, live task status, approvals, stop/new-task controls, skill launching, and a reasoning-effort dial for Stream Deck+.

It connects to the local Codex App Server already authenticated through the ChatGPT app or Codex CLI. It does not require, store, or package an OpenAI API key.

## Quick install

1. Download `com.thejasonhowell.codex-control.streamDeckPlugin`.
2. Double-click the file to install it in Stream Deck.
3. Open the **Codex Control** category and drag the desired actions onto a profile.
4. If macOS prompts for permission, allow **Stream Deck** in **System Settings → Privacy & Security → Accessibility**.

## Included actions

- **Codex Agent** — runs or continues a saved prompt in a selected workspace. Add several keys with names such as `BUILD`, `DEBUG`, `EXPLAIN`, or `TEST`.
- **Desktop Task Status** — follows the active or most recently updated Codex desktop task. Its color and status label update automatically; press it to bring Codex forward.
- **Live Repository Review** — reviews the selected repository's uncommitted changes in read-only mode.
- **Launch Codex Skill** — discovers the skills available for a workspace and launches the selected skill.
- **Approve Codex** — accepts a waiting plugin agent request; without an Agent key, it approves the active request in the Codex desktop app.
- **Reject Codex** — declines a waiting plugin agent request; without an Agent key, it declines the active request in the Codex desktop app.
- **Stop Codex Agent** — interrupts the focused or most recently active turn.
- **New Codex Task** — clears a focused Agent key's saved thread, or opens a new task in the Codex desktop app when no Agent key is configured.
- **Send Clipboard to Codex** — sends clipboard text to the focused agent, steers an active turn, or answers a pending user-input request.
- **Codex Reasoning** — adjusts a focused Agent key or the active desktop task. On Stream Deck+, rotate the dial to adjust effort, press to cycle it, and long-touch to reset to Medium.
- **Open Codex** — brings the ChatGPT/Codex desktop app to the front.

Agent keys own persistent Codex threads. When one is configured, the shared controls target the last Agent key you pressed unless another agent is waiting. Without an Agent key, Approve, Reject, New Task, and Reasoning control the active Codex desktop task directly.

## Live states

Agent keys update automatically:

- Gray — idle
- Blue — thinking
- Cyan — responding
- Purple — running a tool or command
- Amber — waiting for approval or input
- Green — done
- Red — error

The **Desktop Task Status** key mirrors the Codex Micro status scheme:

- White — idle
- Red — working (pulses while active)
- Amber — waiting for approval or a response
- Green — complete
- Red with an X — error
- Off/dark — no task found

Red and amber pulse while the task is active. The key reads the local Codex task lifecycle and does not start, resume, or modify a task.
Task names are intentionally omitted from the key so the status label stays readable.

The full final response or review is copied to the clipboard by default.

## Suggested profile

For a regular Stream Deck:

```text
STATUS      BUILD       DEBUG       REVIEW
APPROVE     REJECT      STOP        NEW TASK
SKILL       CLIPBOARD   REASONING   OPEN CODEX
```

For Stream Deck+, put **Codex Reasoning** on a dial and use the touchscreen feedback to see the focused agent and current effort.

## Requirements

- macOS 13 or later
- Stream Deck 7.1 or later
- ChatGPT desktop app with Codex, or a recent authenticated Codex CLI
- Node.js 20 or later when building from source

Desktop approval and new-task controls use macOS keyboard automation. If macOS asks, allow **Stream Deck** in **System Settings → Privacy & Security → Accessibility**.

When the CLI path is blank, the plugin prefers the Codex binary bundled with `/Applications/ChatGPT.app`, then falls back to common Homebrew locations.

## Build from source

```sh
npm install
npm run package
```

The project has no Python runtime dependencies. `requirements.txt` is included for environments that expect the file and documents that Node dependencies are managed by `package.json` and `package-lock.json`.

The build commands are:

```sh
npm run build      # compile the plugin
npm run validate   # validate the Stream Deck manifest and bundle
npm run package    # build and create the installable package
```

Double-click the generated `com.thejasonhowell.codex-control.streamDeckPlugin` file to install it.

## Repository layout

```text
src/                                           TypeScript source
com.thejasonhowell.codex-control.sdPlugin/     Stream Deck plugin bundle
com.thejasonhowell.codex-control.streamDeckPlugin
                                               Ready-to-install package
package.json                                   Node dependencies and scripts
requirements.txt                               Python dependency declaration
```

## Safety

- Agent and skill keys default to a read-only sandbox.
- Workspace write access must be selected explicitly for each key.
- Network access is disabled in the sandbox policy used by these actions.
- Approval keys act only when you press the corresponding physical Stream Deck key.
- Child processes use argument arrays with `shell: false`.

Codex App Server is currently an experimental Codex interface, so updating the ChatGPT app or Codex CLI may occasionally require a corresponding plugin update.

## License

Codex Control for Stream Deck is licensed under the [GNU General Public License v3.0](LICENSE).

## Disclaimer

This project was created with [OpenAI Codex](https://openai.com/codex/).
