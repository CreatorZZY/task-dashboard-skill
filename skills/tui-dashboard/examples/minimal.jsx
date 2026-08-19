#!/usr/bin/env -S deno run --allow-read --allow-write --allow-run --allow-env
// ============================================================================
// Ink TUI Dashboard — minimal runnable example (following SKILL.md)
//
// Simulates a pipeline processing 30 items, demonstrating:
//   total progress bar + per-item progress bar + log panel
//   (dynamic sliding window, updates in place without scrolling spam)
//   adaptive progress-bar width (useStdout().columns + wcWidth, CJK = 2 cols)
//
// Run: deno run -A examples/minimal.jsx
// Deps (deno.json imports): react@^18.3.1, ink@^5.1.0
// ============================================================================
import React, { useEffect, useReducer } from "npm:react@^18.3.1";
import { render, Box, Text, useStdout } from "npm:ink@^5.1.0";

// ---- 1) module-level UIState singleton (progress "pushed in", UI "pulls out") ----
const UIState = {
  logs: [],
  phase: "running",
  total: 30,          // total items to process
  done: 0,            // items done → drives the total bar
  current: "",
  expected: 100,      // expected artifacts for the current item
  doneItem: 0,        // artifacts done → drives the per-item bar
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

// ---- 2) pure logic pipeline: only mutates UIState, never touches React ----
async function runPipeline() {
  for (let i = 0; i < UIState.total; i++) {
    UIState.current = `item-${String(i + 1).padStart(2, "0")}`;
    UIState.doneItem = 0;
    UIState.expected = 60 + (i % 40);          // each item expects a different count
    UIState.itemStartTime = Date.now();
    pushLog(`Processing: ${UIState.current} (expected ${UIState.expected} artifacts)`);
    for (let k = 0; k < UIState.expected; k++) {
      UIState.doneItem = k + 1;                 // advance per-item progress
      await new Promise((r) => setTimeout(r, 6));
    }
    UIState.done++;                             // advance total progress
    pushLog(`✓ Done: ${UIState.current}`);
  }
  UIState.phase = "done";
  pushLog("All done");
}

// ---- 3) helpers: terminal column width + ETA + pure-character progress bar ----
// CJK / full-width chars occupy 2 terminal columns; .length only counts 1.
// Whenever sizing by width, always use wcWidth.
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

// Pure-character progress bar (fill/remaining block chars); width adapts.
const barStr = (percent, width, fill = "█", rest = "░") => {
  const p = Math.max(0, Math.min(1, percent));
  const n = Math.round(width * p);
  return fill.repeat(n) + rest.repeat(Math.max(0, width - n));
};
// Progress bar display component (ANSI colors)
const Bar = ({ text, color = "green", dim }) => (
  <Text color={color} dimColor={!!dim}>{text}</Text>
);

// ---- 4) App: log fills viewport (sliding window) + bars pinned to bottom ----
const BOTTOM_ROWS = 6;   // 3× marginTop + 3 content rows (item/total/status)
const App = () => {
  const [, force] = useReducer((x) => x + 1, 0);
  const { stdout } = useStdout();
  useEffect(() => { const t = setInterval(() => force(), 250); return () => clearInterval(t); }, []);

  const columns = (stdout && stdout.columns) || 80;
  const rows = (stdout && stdout.rows) || 24;
  const width = columns;

  // Dynamic sliding window: uses only the actual rows when logs are few; once
  // full to the bottom, slice(-logHeight) pushes out the top row.
  // Root Box is NOT locked to height=rows (avoids fixed-height clipping → flicker).
  const maxLogHeight = Math.max(1, rows - BOTTOM_ROWS);
  const logHeight = Math.min(UIState.logs.length, maxLogHeight);
  const logSlice = UIState.logs.slice(-logHeight);

  const totalPct = UIState.total > 0 ? UIState.done / UIState.total : 0;
  const itemPct = UIState.expected > 0 ? Math.min(1, UIState.doneItem / UIState.expected) : 0;
  const totalEta = calcEta(UIState.done, UIState.total, UIState.startTime);
  const itemEta = calcEta(itemPct * 100, 100, UIState.itemStartTime);

  let status = UIState.phase === "done"
    ? "All done"
    : `Processing: ${UIState.current || "…"} (done ${UIState.done}/${UIState.total})`;

  return (
    <Box flexDirection="column" width={width}>
      {/* log panel: dynamic sliding window, flexGrow, no overflow lock */}
      <Box flexDirection="column" flexGrow={1} height={logHeight} maxHeight={maxLogHeight}>
        {logSlice.map((l, i) => (
          <Text key={i} color="gray" wrap="truncate">{l}</Text>
        ))}
      </Box>

      {/* per-item progress (pinned to bottom) */}
      <Box flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
        <Text>
          <Text>Item: </Text>
          <Bar text={barStr(itemPct, 22)} color="cyan" />
          <Text dimColor> {Math.round(itemPct * 100)}% {UIState.doneItem}/{UIState.expected}</Text>
        </Text>
        <Text dimColor>ETA {itemEta.remain}</Text>
      </Box>

      {/* total progress (pinned to bottom) */}
      <Box flexDirection="row" justifyContent="space-between" width={width} marginTop={1}>
        <Text>
          <Text bold>Total: </Text>
          <Bar text={barStr(totalPct, 22)} color="green" />
          <Text bold color="green"> {UIState.done}/{UIState.total}</Text>
        </Text>
        <Text color="yellow">[{totalEta.elapsed} &lt; {totalEta.remain} | {totalEta.speed}]</Text>
      </Box>

      {/* status row (pinned to bottom) */}
      <Box marginTop={1}>
        <Text color={UIState.phase === "error" ? "red" : "white"} wrap="truncate">{status}</Text>
      </Box>
    </Box>
  );
};

render(<App />);
runPipeline();
