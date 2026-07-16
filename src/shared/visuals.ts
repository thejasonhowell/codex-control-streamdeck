import type { AgentState } from "./codex-control.js";
import type {
  DesktopTaskSnapshot,
  DesktopTaskState,
} from "./desktop-codex.js";

type VisualSpec = {
  accent: string;
  background: string;
  label: string;
};

const STATE_VISUALS: Record<AgentState, VisualSpec> = {
  idle: { accent: "#94a3b8", background: "#1f2937", label: "IDLE" },
  thinking: { accent: "#60a5fa", background: "#12345b", label: "THINKING" },
  responding: { accent: "#22d3ee", background: "#164e63", label: "RESPONDING" },
  running: { accent: "#c084fc", background: "#4c1d95", label: "RUNNING" },
  waiting: { accent: "#fbbf24", background: "#78350f", label: "WAITING" },
  done: { accent: "#4ade80", background: "#14532d", label: "DONE" },
  interrupted: { accent: "#cbd5e1", background: "#334155", label: "STOPPED" },
  error: { accent: "#f87171", background: "#7f1d1d", label: "ERROR" },
};

function svgData(svg: string): string {
  return `data:image/svg+xml;charset=utf8,${encodeURIComponent(svg)}`;
}

function agentGlyph(accent: string): string {
  return `
    <circle cx="72" cy="62" r="24" fill="none" stroke="${accent}" stroke-width="7"/>
    <path d="M44 118c4-22 14-34 28-34s24 12 28 34" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="7"/>
    <circle cx="112" cy="37" r="10" fill="${accent}"/>
  `;
}

export function agentStateImage(state: AgentState): string {
  const visual = STATE_VISUALS[state];
  return svgData(`
    <svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
      <defs>
        <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="${visual.background}"/>
          <stop offset="1" stop-color="#090d14"/>
        </linearGradient>
      </defs>
      <rect width="144" height="144" rx="18" fill="url(#bg)"/>
      <rect x="5" y="5" width="134" height="134" rx="15" fill="none" stroke="${visual.accent}" stroke-opacity=".45" stroke-width="4"/>
      ${agentGlyph(visual.accent)}
    </svg>
  `);
}

export function agentTitle(label: string, state: AgentState): string {
  const compactLabel = label.trim().toUpperCase().slice(0, 12) || "AGENT";
  return `${compactLabel}\n${STATE_VISUALS[state].label}`;
}

const DESKTOP_TASK_VISUALS: Record<DesktopTaskState, VisualSpec> = {
  none: { accent: "#334155", background: "#05080d", label: "NO TASK" },
  idle: { accent: "#f8fafc", background: "#111827", label: "IDLE" },
  working: { accent: "#ff3b30", background: "#3f0d0a", label: "WORKING" },
  waiting: { accent: "#fbbf24", background: "#78350f", label: "NEEDS INPUT" },
  complete: { accent: "#32d74b", background: "#0d3b18", label: "COMPLETE" },
  error: { accent: "#ff453a", background: "#4c1010", label: "ERROR" },
};

function desktopStatusLight(
  state: DesktopTaskState,
  accent: string,
  pulse: boolean,
): string {
  const animated = state === "working" || state === "waiting";
  const haloOpacity =
    state === "none"
      ? ".04"
      : animated
        ? pulse
          ? ".42"
          : ".12"
        : ".2";
  const dotOpacity =
    state === "none" ? ".2" : animated && !pulse ? ".72" : "1";
  const haloRadius = animated && pulse ? 38 : 34;
  const errorMark =
    state === "error"
      ? `
        <path d="M62 49l20 20M82 49L62 69" fill="none" stroke="#fff"
          stroke-linecap="round" stroke-width="6"/>
      `
      : "";

  return `
    <circle cx="72" cy="59" r="${haloRadius}" fill="${accent}" fill-opacity="${haloOpacity}"/>
    <circle cx="72" cy="59" r="26" fill="${accent}" fill-opacity="${dotOpacity}"/>
    <circle cx="72" cy="59" r="26" fill="none" stroke="#fff" stroke-opacity=".18"
      stroke-width="2"/>
    ${errorMark}
  `;
}

export function desktopTaskImage(
  state: DesktopTaskState,
  pulse = false,
): string {
  const visual = DESKTOP_TASK_VISUALS[state];
  const borderOpacity =
    state === "working" || state === "waiting"
      ? pulse
        ? ".95"
        : ".42"
      : state === "none"
        ? ".25"
        : ".65";
  return svgData(`
    <svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
      <defs>
        <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="${visual.background}"/>
          <stop offset="1" stop-color="#090d14"/>
        </linearGradient>
      </defs>
      <rect width="144" height="144" rx="18" fill="url(#bg)"/>
      <rect x="5" y="5" width="134" height="134" rx="15" fill="none" stroke="${visual.accent}" stroke-opacity="${borderOpacity}" stroke-width="5"/>
      ${desktopStatusLight(state, visual.accent, pulse)}
    </svg>
  `);
}

export function desktopTaskTitle(snapshot: DesktopTaskSnapshot): string {
  return DESKTOP_TASK_VISUALS[snapshot.state].label;
}

export function controlImage(
  kind: "approve" | "clipboard" | "new" | "reasoning" | "reject" | "stop",
  enabled = true,
): string {
  const palette = {
    approve: ["#14532d", "#4ade80"],
    clipboard: ["#164e63", "#22d3ee"],
    new: ["#1e3a8a", "#60a5fa"],
    reasoning: ["#4c1d95", "#c084fc"],
    reject: ["#7f1d1d", "#f87171"],
    stop: ["#7f1d1d", "#fb7185"],
  } as const;
  const [background, accent] = enabled ? palette[kind] : ["#1f2937", "#64748b"];

  const glyphs = {
    approve: `<path d="m38 74 22 22 46-52" fill="none" stroke="${accent}" stroke-linecap="round" stroke-linejoin="round" stroke-width="12"/>`,
    clipboard: `
      <rect x="38" y="34" width="68" height="82" rx="8" fill="none" stroke="${accent}" stroke-width="8"/>
      <path d="M57 34v-8h30v8M52 72h40M52 91h28" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="8"/>
    `,
    new: `
      <path d="M72 35v74M35 72h74" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="11"/>
      <circle cx="72" cy="72" r="48" fill="none" stroke="${accent}" stroke-opacity=".45" stroke-width="6"/>
    `,
    reasoning: `
      <path d="M47 101c-14-10-16-28-5-39-4-15 8-30 24-29 10-11 29-7 34 8 15 3 22 20 14 33 5 16-7 32-24 32H61c-5 0-10-2-14-5Z" fill="none" stroke="${accent}" stroke-width="7"/>
      <path d="M72 42v64M55 58c10 0 17 7 17 17M90 56c-10 0-18 8-18 18M54 88c10 0 18-7 18-17M91 87c-11 0-19-7-19-18" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="6"/>
    `,
    reject: `<path d="m43 43 58 58M101 43l-58 58" fill="none" stroke="${accent}" stroke-linecap="round" stroke-width="12"/>`,
    stop: `<rect x="42" y="42" width="60" height="60" rx="8" fill="${accent}"/>`,
  } as const;

  return svgData(`
    <svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
      <defs>
        <linearGradient id="bg" x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stop-color="${background}"/>
          <stop offset="1" stop-color="#090d14"/>
        </linearGradient>
      </defs>
      <rect width="144" height="144" rx="18" fill="url(#bg)"/>
      <rect x="5" y="5" width="134" height="134" rx="15" fill="none" stroke="${accent}" stroke-opacity=".4" stroke-width="4"/>
      ${glyphs[kind]}
    </svg>
  `);
}
