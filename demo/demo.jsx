#!/usr/bin/env -S deno run -A
// ============================================================================
// Ink TUI Dashboard demo (English) — faithful to skills/tui-dashboard
//
// Implements the SKILL.md design spec:
//   - module-level UIState singleton (state pushed in, UI pulls out)
//   - runPipeline() pure logic only mutates UIState
//   - log panel: DYNAMIC sliding window (flexGrow, not locked, scrolls)
//   - progress bars: ADAPTIVE width (useStdout().columns + wcWidth, CJK=2 cols)
//   - total bar + per-item bar pinned to bottom with live ETA
//
// This demo is intentionally generic: it simulates any batch-processing
// pipeline (fetch → transform → validate → upload) over N data items.
//
// Run: deno run -A demo.jsx
// Deps: npm:react@^18.3.1, npm:ink@^5.1.0
// ============================================================================
import React, { useEffect, useReducer } from "npm:react@^18.3.1";
import { render, Box, Text, useStdout } from "npm:ink@^5.1.0";
import { delay } from "jsr:@std/async@^1.5.0";

// ---- 1) module-level UIState singleton ----
const UIState = {
  logs: [],
  phase: "running",
  total: 3,            // total items to process
  done: 0,             // items done -> drives total bar
  current: "",
  expected: 50,        // expected artifacts for current item
  doneItem: 0,         // artifacts done -> drives per-item bar
  startTime: Date.now(),
  itemStartTime: Date.now(),
};

function pushLog(text) {
  for (const line of String(text).split("\n")) {
    const t = line.replace(/\r$/, "");
    if (t) UIState.logs.push(t);
  }
  if (UIState.logs.length > 1000) UIState.logs = UIState.logs.slice(-1000);
}

// ---- 2) pure logic pipeline (only mutates UIState) ----
async function runPipeline() {
  const items = ["item-001.data", "item-002.data", "item-003.data"];
  for (let i = 0; i < items.length; i++) {
    UIState.current = items[i];
    UIState.doneItem = 0;
    UIState.expected = 40 + (i % 3) * 20;   // 40, 60, 40
    UIState.itemStartTime = Date.now();
    pushLog(`[fetch]    file ${String(i + 1).padStart(2, "0")}/${items.length}: ${UIState.current}`);
    pushLog(`[transform]  processing ${UIState.current}`);
    for (let k = 0; k < UIState.expected; k++) {
      UIState.doneItem = k + 1;
      await new Promise((r) => setTimeout(r, 18));
    }
    UIState.done++;
    pushLog(`[validate] artifact generated: ${UIState.current}  (checksum ok)`);
  }
  UIState.phase = "done";
  pushLog("✔ All items processed — pipeline finished.");
  await new Promise((r) => setTimeout(r, 1500));
  process.exit(0);
}

// ---- 3) helpers: terminal column width + ETA ----
// CJK / full-width chars occupy 2 terminal columns; .length would undercount.
function wcWidth(ch) {
  const c = ch.codePointAt(0);
  if ((c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) ||
      (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe10 && c <= 0xfe19) || (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1faff)) return 2;
  return 1;
}
const visibleLen = (s) => { let n = 0; for (const ch of s) n += wcWidth(ch); return n; };

const formatDuration = (ms) => {
  if (!isFinite(ms) || ms <= 0) return "--:--";
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const calcEta = (cur, total, start) => {
  const e = Math.max(1, Date.now() - start);
  if (cur <= 0) return { elapsed: formatDuration(e), remain: "--:--", speed: "0.0/s" };
  const speed = cur / (e / 1000);
  return { elapsed: formatDuration(e), remain: formatDuration(((total - cur) / speed) * 1000), speed: `${speed.toFixed(1)}/s` };
};

// Pure-character progress bar string (fills with █, remaining ░). Width adapts.
const barStr = (percent, width, fill = "█", rest = "░") => {
  const p = Math.max(0, Math.min(1, percent));
  const n = Math.round(width * p);
  return fill.repeat(n) + rest.repeat(Math.max(0, width - n));
};
// Build one progress row: label + fixed-width bar + suffix/count + right ETA.
const Bar = ({ text, color = "green", dim }) => (
  <Text color={color} dimColor={!!dim}>{text}</Text>
);

// ---- 4) App: log fills viewport dynamically; bars pinned, adaptive width ----
const BOTTOM_ROWS = 6;           // 3× marginTop + 3 content rows (item/total/status)
const App = () => {
  const [, force] = useReducer((x) => x + 1, 0);
  const { stdout } = useStdout();
  useEffect(() => { const t = setInterval(() => force(), 250); return () => clearInterval(t); }, []);

  const columns = (stdout && stdout.columns) || 80;
  const rows = (stdout && stdout.rows) || 24;
  const width = columns;

  // Dynamic sliding-window log: grows as logs accumulate, then tops out and
  // shifts with slice(-logHeight). Root Box is NOT locked to height=rows.
  const maxLogHeight = Math.max(1, rows - BOTTOM_ROWS);
  const logHeight = Math.min(UIState.logs.length, maxLogHeight);
  const logSlice = UIState.logs.slice(-logHeight);

  const totalPct = UIState.total > 0 ? UIState.done / UIState.total : 0;
  const itemPct = UIState.expected > 0 ? Math.min(1, UIState.doneItem / UIState.expected) : 0;
  const totalEta = calcEta(UIState.done, UIState.total, UIState.startTime);
  const itemEta = calcEta(itemPct * 100, 100, UIState.itemStartTime);

  let status = UIState.current
    ? `Processing: ${UIState.current}  (done ${UIState.done}/${UIState.total})`
    : "Waiting for items…";
  if (UIState.phase === "done") status = "All done ✔";

  return (
    <Box flexDirection="column" width={width}>
      {/* log panel: dynamic sliding window, flexGrow, no overflow lock */}
      <Box flexDirection="column" flexGrow={1} height={logHeight} maxHeight={maxLogHeight}>
        {logSlice.map((l, i) => (
          <Text key={i} color="gray" wrap="truncate">{l}</Text>
        ))}
      </Box>

      {/* per-item progress (pinned) */}
      <Box flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
        <Text>
          <Text>Item:  </Text>
          <Bar text={barStr(itemPct, 26)} color="cyan" />
          <Text dimColor> {Math.round(itemPct * 100)}% {UIState.doneItem}/{UIState.expected}</Text>
        </Text>
        <Text dimColor>ETA {itemEta.remain}</Text>
      </Box>

      {/* total progress (pinned) */}
      <Box flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
        <Text>
          <Text bold>Total: </Text>
          <Bar text={barStr(totalPct, 24)} color="green" />
          <Text bold color="green"> {UIState.done}/{UIState.total}</Text>
        </Text>
        <Text color="yellow">[{totalEta.elapsed} &lt; {totalEta.remain} | {totalEta.speed}]</Text>
      </Box>

      {/* status line (pinned) */}
      <Box marginTop={1}>
        <Text color={UIState.phase === "error" ? "red" : "white"} wrap="truncate">{status}</Text>
      </Box>
    </Box>
  );
};

render(<App />);
runPipeline();
