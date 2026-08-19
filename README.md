# tui-dashboard Skill

A skill building **interactive terminal dashboards (TUIs)** for long-running pipelines and CLI tools — built with **Deno + React + Ink**.

It helps you turn a batch-processing script into a live, in-place-updating terminal UI: a scrolling log panel that fills the viewport, a per-item progress bar, and a total progress bar pinned to the bottom with a live ETA — all updating **in place** (no rolling console spam).

> This skill is intentionally **domain-agnostic**: the "total progress + per-item progress + log panel" layout works for any batch pipeline (downloads, conversions, data processing, codegen, etc.), not any single use case.

## Demo

![tui-dashboard demo](demo/tui-dashboard.gif)

An animated preview of the rendered dashboard — run it yourself with `deno run -A demo/demo.jsx`.

## What it does

Given a long-running pipeline, this skill shows you how to build a terminal dashboard with:

- **Total progress bar** — overall completion across all items.
- **Per-item progress bar** — progress within the currently-processing item.
- **Scrolling log panel** — a sliding window of the latest log lines that fills the viewport and shifts as new lines arrive.
- **Live ETA / speed** — elapsed, remaining, and items-per-second.
- **Adaptive width** — progress bars auto-elongate/shorten to fill the terminal width, while the right-side ETA/time is always kept fully visible (with correct CJK/full-width character counting).

## Key concepts

The skill centers on a clean **"state pushed in, UI pulls out"** architecture:

- A **module-level `UIState` singleton** (plain mutable JS object) holds all progress, logs, and phase.
- A pure async **`runPipeline()`** mutates `UIState` and never touches React.
- The **`App` component** re-renders on a `setInterval(...)` timer and reads from `UIState`.

```
UIState (module singleton)
   ^ mutate                      ^ read
   |                              |
runPipeline()  ──start──▶  render(<App/>)  ──setInterval──▶  redraw every 250ms
(pure logic, mutates UIState)        (reads UIState, draws Box/Text)
```

It also covers:

- **Ink flicker troubleshooting** — precise row-count accounting for the bottom-pinned bars, dynamic sliding-window logs, and correct redraw frequencies.
- **Subprocess output capture** via `npm:zx` `$` (feeding stdout/stderr into the log panel instead of `console.log`).
- **Adaptive width / ETA math** and treating CJK/full-width characters as 2 terminal columns.

## Repository layout

```
.
├── README.md
├── demo/                        # ready-to-run English demo + animated preview
│   ├── demo.jsx                 #   run: deno run -A demo.jsx
│   └── tui-dashboard.gif        #   animated preview of the rendered TUI
└── skills/
    └── tui-dashboard/
        ├── SKILL.md             # the full skill specification (trigger words +
        │                        #   architecture, layout, code templates)
        └── examples/
            └── minimal.jsx      # minimal runnable example (simulates 30 items)
```

## Quick start

1. **Install the skill** — place the `skills/tui-dashboard` folder under your workspace `.copilot/skills/` (or the appropriate VS Code skill directory) so Copilot can surface it.
2. **Run the demo** (already includes the dependencies):
   ```bash
   deno run -A demo/demo.jsx
   ```
3. **Run the minimal example**:
   ```bash
   deno run -A skills/tui-dashboard/examples/minimal.jsx
   ```
4. Open `skills/tui-dashboard/SKILL.md` and follow the `App` component template and layout rules to adapt it to your own pipeline.

### Dependencies

The examples use the following `npm:` / `jsr:` imports (declare them in your `deno.json` or inline as shown in the demos):

```jsonc
// deno.json
{
  "imports": {
    "react": "npm:react@^18.3.1",
    "ink": "npm:ink@^5.1.0",
    "zx": "npm:zx@^8.8.5"
  },
  "compilerOptions": { "jsx": "react-jsx" }
}
```

- **Ink** provides the `render`, `Box`, `Text`, and `useStdout` primitives for the terminal UI.
- **zx** is optional — use it when you need to capture subprocess output into the log panel.
- The CJK-width helpers (`wcWidth` / `visibleLen`) are self-contained and need no extra dependency.

## License

This project is open source. See the individual files for details.
