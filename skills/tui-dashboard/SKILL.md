---
name: tui-dashboard
description: 'Build interactive Deno + Ink terminal dashboards (TUI) for long-running pipelines/CLI tools. Use when you need a live-terminal UI with a total-progress bar, a per-item progress bar, and a scrolling log area that all update in place (no rolling console spam). Covers the "log area fills viewport + progress bars pinned to bottom" layout, a module-level UIState object mutated by an async pipeline while a React App re-renders on a timer, CLI-side subprocess output capture via zx $, and ETA/speed math. Also covers adaptive width via useStdout, a full-width auto-elongating progress bar, keeping the right-side ETA/time always visible, and correctly counting CJK/full-width chars as 2 terminal columns (visibleLen/wcWidth). Trigger words: Ink TUI, terminal dashboard, progress bar, ETA, log panel, live CLI UI, Deno Ink, progress watch, adaptive width, full-width column, CJK width, progress bar fill remaining.'
---

# Ink TUI Dashboard (total progress + per-item progress + log)

Turn a long-running pipeline (downloads → transform → validate → upload, etc.) into an **in-place-updating, non-scrolling** terminal TUI: a log panel that flexes to fill the top, with a per-item progress bar, a total progress bar, and a status row pinned to the bottom. This skill is **generic and business-agnostic** — the "total + per-item + log" TUI architecture applies to any batch-processing script.

## When to Use
- You need a live terminal view of a long task's overall completion, the current item's progress, and the latest logs.
- You dislike `console.log` scrolling spam and want progress bars/logs to update in place on the terminal.
- You write cluster/batch scripts in Deno + React + Ink + zx and want a clear visual hierarchy.

## Core Architecture

Separate **state** from **rendering** so the pipe logic runs entirely outside React:

1. **Module-level `UIState` singleton** — all progress/logs/phase live here, in a plain mutable JS object.
2. **Main flow `runPipeline()` (async, plain function)** — only does business logic and mutates `UIState`; never touches any React component. Call it at the end of the file, in parallel with `render(<App/>)`.
3. **`App` component** force-redraws on a `setInterval(() => force(), 250)` timer and reads from `UIState` each frame. **It does not manage progress via React state** — progress is "pushed" into `UIState`, the UI "pulls" from `UIState`.

```
UIState (module singleton)
   ^ mutate                      ^ read
   |                              |
runPipeline()  ──start──▶  render(<App/>)  ──setInterval──▶  redraw every 250ms
(pure logic, mutates UIState)        (reads UIState, draws Box/Text)
```

This one-way data flow avoids the complexity of entangling React state with a long async loop.

## Layout (three regions: log fills + bars pinned to bottom)

Use `Box flexDirection="column"` for the regions, with `width` capping the total width (this spec uses 70).

```
┌──────────────────────────────────────────────────────┐
│  (log panel) flexGrow=1, overflowY=hidden, last N rows │  ← flexes to fill
│  (grows automatically with terminal rows)              │
├──────────────────────────────────────────────────────┤
│ Item:  ██████░░░░  45%  ...          ETA 02:13        │  ← pinned
│ Total: ██████████ 12/30        [00:05 < 00:21 | 2.0/s] │  ← pinned
│ Processing: item-07…  (done 12/30)                    │  ← pinned
└──────────────────────────────────────────────────────┘
```

Key points / pitfalls (**the layout row count must be calculated precisely, otherwise Ink clamps fixed-height containers → constant flicker**):
- **Bottom fixed region rows = 3 `marginTop=1` gaps + 3 content rows (item/total/status) = 6**.
- **Log max height `maxLogHeight = rows - 6`**; do NOT lock the root `Box` to `height=rows` (it would overflow and clip).
- **Dynamic sliding-window log panel**: `logHeight = min(logs.length, maxLogHeight)`. When logs are few it uses only the actual rows and pushes the bars below down as logs grow; once it hits the bottom the height is fixed and new logs use `slice(-logHeight)` to **evict the top row**.
```ts
const maxLogHeight = Math.max(1, rows - 6);
const logHeight = Math.min(UIState.logs.length, maxLogHeight);
const logSlice = UIState.logs.slice(-logHeight);
// log panel: <Box flexDirection="column" flexGrow={1} height={logHeight} maxHeight={maxLogHeight}>
// progress/status rows each get marginTop={1} to stay pinned; root Box sets only width, not height
```

## State Model

```ts
const UIState = {
  logs: [],            // log lines (string array, capped at 1000 keeping the tail)
  phase: "init",       // init | prepare | running | done | error
  statusText: "",
  totalItems: 0,       // total items to process
  doneItems: 0,        // items done  → drives the total progress bar
  currentItem: "",     // label of the item currently being processed
  perItemProgress: 0,  // 0..1        → drives the per-item progress bar
  perItemExpected: 0,  // expected count for the current item (e.g. target artifacts)
  perItemDone: 0,      // actual count for the current item
  totalStartTime: Date.now(),
  itemStartTime: Date.now(),
};
```

## Log Capture

- `pushLog(text)`: splits on `\n`, strips a trailing `\r`, skips empty lines, and enforces a capacity cap.
- Capture subprocess stdout/stderr into the log panel via zx `$` instead of echoing directly (echoing would pollute the Ink render):

```ts
function pushLog(text) {
  for (const line of String(text).split("\n")) {
    const t = line.replace(/\r$/, "");
    if (!t) continue;
    UIState.logs.push(t);
  }
  const CAP = 1000;
  if (UIState.logs.length > CAP) UIState.logs = UIState.logs.slice(-CAP);
}

async function runCmd(cmd, args) {
  const o = await $`${cmd} ${args}`;   // $.nothrow=true → does not throw, returns ProcessOutput
  pushLog(o.stdout);
  if (o.stderr && o.stderr !== o.stdout) pushLog(o.stderr);
  return o.exitCode;
}
```

## Per-item progress drive (watcher)

Per-item progress = number of "generated artifact files" in an output directory / expected count. Use a `setInterval` watcher polling the directory (300ms) and writing back to `UIState`, without blocking the main flow:

```ts
function startItemWatcher(item) {
  stopWatcher();
  UIState.currentItem = item.id;
  UIState.itemStartTime = Date.now();
  UIState.perItemExpected = 0; UIState.perItemDone = 0; UIState.perItemProgress = 0;
  // expected = count of files matching INPUT_PATTERN in the input directory (denominator)
  (async () => {
    const dir = path.join(INPUT_DIR, item.name);
    let n = 0;
    if (await fs.pathExists(dir))
      for (const e of await fs.readdir(dir)) if (INPUT_PATTERN.test(e)) n++;
    UIState.perItemExpected = n;
  })();
  watcherTimer = setInterval(async () => {
    UIState.perItemDone = await countOutputFiles(item.name);   // numerator = generated artifacts
    UIState.perItemProgress = UIState.perItemExpected > 0
      ? Math.min(1, UIState.perItemDone / UIState.perItemExpected) : 0;
  }, 300);
}
```

## Total progress + ETA

```ts
function formatDuration(ms) {
  if (!isFinite(ms) || ms <= 0) return "--:--";
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s/60)).padStart(2,"0")}:${String(s%60).padStart(2,"0")}`;
}
function calculateETA(current, total, startTime) {
  const elapsed = Math.max(1, Date.now() - startTime);
  if (current <= 0) return { elapsedStr: formatDuration(elapsed), remainingStr: "--:--", speedStr: "0.0/s" };
  const perSec = current / (elapsed / 1000);
  const remainingMs = perSec > 0 ? ((total - current) / perSec) * 1000 : 0;
  return { elapsedStr: formatDuration(elapsed), remainingStr: formatDuration(remainingMs), speedStr: `${perSec.toFixed(1)}/s` };
}
```

Pure-character progress bar (avoids third-party cli-progress components):

```tsx
const Bar = ({ percent, width = 22, color = "green" }) => {
  const p = Math.max(0, Math.min(1, percent));
  const n = Math.round(width * p);
  return (
    <Text color={color}>
      {"█".repeat(n)}<Text dimColor>{"░".repeat(width - n)}</Text>
    </Text>
  );
};
```

## App component skeleton (template)

```tsx
const WIDTH = 70;
const App = () => {
  const [, force] = useReducer((x) => x + 1, 0);
  const rows = useMemo(terminalRows, []);   // stable value, read once; don't re-layout every frame from stdout.rows
  useEffect(() => { const t = setInterval(() => force(), 250); return () => clearInterval(t); }, []);

  const maxLogHeight = Math.max(1, rows - 6);
  const logHeight = Math.min(UIState.logs.length, maxLogHeight);
  const logSlice = UIState.logs.slice(-logHeight);

  const totalEta = calculateETA(UIState.doneItems, Math.max(1, UIState.totalItems), UIState.totalStartTime);
  const itemEta = calculateETA(UIState.perItemProgress * 100, 100, UIState.itemStartTime);
  const totalPercent = UIState.totalItems > 0 ? UIState.doneItems / UIState.totalItems : 0;

  let status = UIState.statusText;
  if (UIState.phase === "prepare") status = "Preparing…";
  else if (UIState.phase === "running") status = `Processing: ${UIState.currentItem || "…"}`;
  if (UIState.doneItems > 0) status = `${status}  (done ${UIState.doneItems}/${UIState.totalItems})`;

  return (
    <Box flexDirection="column" width={WIDTH}>
      {/* log panel: dynamic-height sliding window, no overflow, no full-screen lock */}
      <Box flexDirection="column" flexGrow={1} height={logHeight} maxHeight={maxLogHeight}>
        {logSlice.map((log, i) => (
          <Text key={i} color="gray" wrap="truncate">{log}</Text>
        ))}
      </Box>
      {/* per-item progress (pinned to bottom) */}
      <Box flexDirection="row" width={WIDTH} justifyContent="space-between" marginTop={1}>
        <Box>
          <Text>Item: </Text><Bar percent={UIState.perItemProgress} color="cyan" />
          <Text dimColor> {Math.round(UIState.perItemProgress*100)}% {UIState.perItemDone}/{UIState.perItemExpected}</Text>
        </Box>
        <Text dimColor>ETA {itemEta.remainingStr}</Text>
      </Box>
      {/* total progress (pinned to bottom) */}
      <Box flexDirection="row" width={WIDTH} justifyContent="space-between" marginTop={1}>
        <Box><Text bold>Total: </Text><Bar percent={totalPercent} color="green" /></Box>
        <Text color="yellow">[{totalEta.elapsedStr} &lt; {totalEta.remainingStr} | {totalEta.speedStr}]</Text>
      </Box>
      {/* status row (pinned to bottom) */}
      <Box marginTop={1}><Text color={UIState.phase === "error" ? "red" : "white"}>{status}</Text></Box>
    </Box>
  );
};

render(<App />);
runPipeline();  // pure logic, only mutates UIState
```

## zx integration notes (npm:zx in Deno)

- Named import: `import { $, fs, chalk, path } from "npm:zx@^8.8.5";` (`$`/`fs`/`chalk`/`path` are all legal named exports from the zx main entry; `fs` is fs-extra).
- `$.shell = "/usr/bin/bash"; $.nothrow = true; $.verbose = false;` — `nothrow` makes `await $` return a `ProcessOutput` instead of throwing, so check `o.exitCode`; `verbose=false` suppresses echo so it doesn't pollute the Ink render.
- **Correct way to capture output (pitfall)**: `await $` resolves directly to a `ProcessOutput`; `o.stdout`/`o.stderr`/`o.exitCode` are **strings/numbers** ready to use. **Do NOT `await p.exitCode` then `await p.stdout`** — `p.stdout` is a `Readable` stream; awaiting it gets you a Stream, and `pushLog` would receive `[object …]`. To read text from a stream, use `p.text()` (after `exitCode`).
- **Silent check commands use `$({ quiet: true })`**: for env checks/readiness checks where you only care about the exit code/criterion, `quiet:true` hides the subprocess stdout/stderr (not printed to the terminal) but output is still readable from `o.stdout`/`o.stderr`:
```ts
const o = await $({ quiet: true })`python -c "${code}"`;   // no printing
const ok = o.exitCode === 0;                              // or judge via o.stdout
```
- Environment setup: `try { Deno.env.set("FORCE_COLOR", "3"); } catch {}; chalk.level = 3;`
- Shebang: `#!/usr/bin/env -S deno run --allow-read --allow-write --allow-run --allow-env`
- Declare imports in `deno.json`: `"react": "npm:react@^18.3.1", "ink": "npm:ink@^5.1.0", "zx": "npm:zx@^8.8.5"`, with `compilerOptions.jsx = "react-jsx"`.
- A minimal runnable example is in `[examples/minimal.jsx](./examples/minimal.jsx)` (simulates 30 items and shows the three-region layout; run it directly with `deno run -A`).

## Flicker troubleshooting checklist
Ink's `render()` is full-screen (alternate screen buffer) and re-renders the whole frame each time, so flicker is most visible on slow terminals and the VS Code integrated terminal. Check each item:
1. **Count layout rows precisely**: the bottom fixed region (3 `marginTop` gaps + item/total/status 3 content rows) = 6 rows. If the root `Box` is locked to `height=rows` but the log panel is computed as `rows-4`, total content = `rows+2` overflows the fixed height → Ink clips every frame + logs grow → constant flicker. **Use `logHeight = rows-6`, or don't lock the root height and give the log panel a dynamic `min(logs.length, maxLogHeight)`**.
2. **Be careful with `overflowY="hidden"`**: combined with a dynamic height it may re-layout repeatedly when the content fills up. Use `slice(-logHeight)` to precisely control rendered row count so the total is constant and Ink doesn't scroll/clip.
3. **Read terminal rows once**: use `useMemo(terminalRows, [])` (`Deno.consoleSize().rows`), don't recompute every frame from `useStdout().stdout.rows` — a jittering `rows` triggers a full-screen relayout.
4. **Redraw frequency**: `setInterval(force, 250)` is enough; if it still flickers, drop to 500ms (indistinguishable for progress/ETA).
5. **Don't `console.log` subprocess output during render**; a subprocess progress bar (`\r`-refreshed) pushed line-by-line via `pushLog` also causes high-frequency row additions → prefer a sliding window in the log panel rather than unbounded growth.

## Common pitfalls
- **Don't `console.log` subprocess output directly while Ink renders** — it breaks the TUI; always route through `pushLog` into `UIState.logs`.
- **Push progress INTO `UIState`, pull it OUT in the UI** — don't manage progress state inside components.
- **Remember to stop the watcher** — call `stopWatcher()` to `clearInterval` after each item finishes, or on `error`/`done`.
- **Worker directory polling**: take the expected count from the input directory file count and the actual count from matched names in the output directory (e.g. `/^out-\d+\.dat$/`); the two may differ, so cap with `Math.min(1, …)`.
- **Count ONLY the truly corresponding input files — don't match broadly (pitfall)**: the input directory often contains thumbnails/metadata/temp files (e.g. `thumbnail.jpg`, `.tmp`) in addition to the real inputs. A broad regex such as `/.(jpg|png)$/` or `*.*` includes them in the denominator, so `12/365` can never reach 100%. The denominator is accurate only when it maps **one-to-one** with each item's artifacts — e.g. if inputs are `part-001.in` and artifacts are `part-001.out`, use `^part-\d+\.in$`.
- **`$` array expansion**: in `${cmd} ${args}`, passing an array as `args` expands to multiple escaped arguments, but prefer writing literals directly in the template.

## Adaptive width + progress bar "fills as much as possible" (dynamic column width, count full-width as 2)

> Source of the pitfall: making the bar `█████ 122/559` fill as much of the row as possible while always keeping the right-side ETA/time complete, and re-laying-out as the terminal width changes. The recurring "right side keeps getting cut off by `...`" is caused by **CJK/full-width labels (such as Chinese `单项:`/`总体:`/`处理中:`) taking 2 terminal columns while `.length` counts only 1**, so the bar width is overestimated, the actual row is too wide, and Ink's second truncation cuts the right side.

**Rules:**
1. **Don't use a fixed `width=70`/`WIDTH` value**. Read the live column width with `useStdout()`; Ink re-renders automatically when the width changes (backed by `setInterval(force, 250)`):
   ```tsx
   const { stdout } = useStdout();
   const width = (stdout && stdout.columns) || 80;   // ↑ same for rows, fall back to 24
   ```
2. **Any width-based char counting/truncation must use the terminal display column width, not JS `.length`**. CJK/full-width = 2 columns, half-width = 1. Use `wcWidth()`:
   ```ts
   function wcWidth(ch) {
     const c = ch.codePointAt(0);
     if ((c>=0x1100&&c<=0x115f)||(c>=0x2e80&&c<=0xa4cf)||(c>=0xac00&&c<=0xd7a3)
       ||(c>=0xf900&&c<=0xfaff)||(c>=0xfe10&&c<=0xfe19)||(c>=0xfe30&&c<=0xfe6f)
       ||(c>=0xff00&&c<=0xff60)||(c>=0xffe0&&c<=0xffe6)||(c>=0x1f300&&c<=0x1faff)) return 2;
     return 1;
   }
   const visibleLen = (s) => { let n=0; for (const ch of s) n += wcWidth(ch); return n; };
   ```
3. **Adaptive bar "fill as much as possible"**: measure how many columns the fixed text after the bar (percent/count/right time) plus the label take, then give the remainder all to the bar:
   ```ts
   function buildBarRow({ width, label, percent, bar=(p,w)=>barStr(p,w), suffix, right }) {
     const rightStr = " " + right;                 // right (time/ETA) always fully preserved
     const suffixStr = suffix + rightStr;
     const barW = Math.max(0, width - visibleLen(label) - visibleLen(suffixStr));
     return label + bar(percent, barW) + suffixStr;
   }
   ```
4. **Don't add `wrap="truncate"` to progress/status rows** — `buildBarRow` already constrains the whole row to `width` columns; letting Ink wrap a second time would cut the right-side time. **Log rows may keep** `wrap="truncate"` (pure truncation needs).
5. **Always keep the right-side time estimate intact**: the bar takes only what's left after subtracting the right side; even if the bar shrinks to 0, never drop the right-side `ETA` (that's what users care about most).
6. **ANSI colors**: when the bar/label carry chalk colors, `visibleLen` must strip ANSI codes before counting columns (so `\x1b[...m` isn't counted as width). If you also need width-based truncation, use `splitAnsi` to split color segments from visible segments instead of a regex containing `\x1b` (triggers `no-control-regex`; use a `String.fromCharCode(27)` constant instead).

**Verification tip**: in a real terminal, dragging the window width shows the bar growing/shrinking while the right side never drops; in a non-interactive pipe (`| head`) Ink can't get the real column width and over-wraps, so truncation seen in `head` **doesn't represent** real terminal behavior — as long as you use the real width and the correct column-width convention, you don't need to debug rendering in a pipe.
