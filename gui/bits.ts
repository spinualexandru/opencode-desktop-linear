import ui from "@opencode/ui"
import type { Label, Project, State, User } from "./linear"

// The small pieces every view draws a task with.

const PRIORITY_COLORS: readonly Color[] = ["icon-weaker", "status-warning", "icon-base", "icon-base", "icon-base"]
const AVATARS: readonly Color[] = [
  "avatar-orange",
  "avatar-yellow",
  "avatar-cyan",
  "avatar-green",
  "avatar-red",
  "avatar-pink",
  "avatar-blue",
  "avatar-purple",
]

/** Below this difference between its channels a color is a gray. */
const GRAY = 24

/**
 * A color from Linear. Its grays, such as the near-white of Todo, are made for a dark window, so those take the
 * theme's own.
 */
export const linearColor = (color: string | undefined): Color => {
  if (!color || !/^#[0-9a-f]{6}$/i.test(color)) return "icon-weak"
  const channels = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))
  return Math.max(...channels) - Math.min(...channels) < GRAY ? "icon-weak" : ui.hex(color)
}

export const stateIcon = (state: Pick<State, "type" | "color"> | undefined, size = 14) => {
  const type = state?.type === "duplicate" ? "canceled" : (state?.type ?? "backlog")
  return ui.icon(`state-${type}`, { size, color: linearColor(state?.color) })
}

export const priorityIcon = (priority: number, size = 14) =>
  ui.icon(`priority-${priority}`, { size, color: PRIORITY_COLORS[priority] ?? "icon-weaker" })

export const projectMark = (project: Project | undefined, size = 10) =>
  project
    ? ui.box({ w: size, h: size, radius: 3, fill: linearColor(project.color) }, [])
    : ui.box({ w: size, h: size, radius: 3, border: "border-strong" }, [])

export const dot = (color: string, size = 8) =>
  ui.box({ w: size, h: size, radius: size / 2, fill: linearColor(color) }, [])

export const labelChip = (label: Label) =>
  ui.row({ key: `label:${label.id}`, h: 20, px: 6, gap: 5, align: "center", radius: 10, border: "border-weak" }, [
    dot(label.color, 7),
    ui.text(label.name, { size: 11, color: "text-weak", noWrap: true }),
  ])

export const avatar = (user: User | undefined, size = 18) => {
  if (!user) return ui.icon("person", { size: size - 2, color: "icon-weaker" })
  let hash = 0
  for (let index = 0; index < user.name.length; index++) hash = (hash * 31 + user.name.charCodeAt(index)) >>> 0
  return ui.box({ w: size, h: size, radius: size / 2, fill: AVATARS[hash % AVATARS.length]!, center: true }, [
    ui.text(user.name.slice(0, 1).toUpperCase(), { size: size * 0.55, weight: "semibold", color: "avatar-text" }),
  ])
}

export const problem = (message: string, action?: UiNode) =>
  ui.row({ w: "full", px: 12, py: 8, gap: 8, align: "center", radius: 6, fill: "status-danger-bg" }, [
    ui.text(message, { color: "text-base", wrap: true, grow: 1, shrink: true }),
    action,
  ])

/** The logo of who makes a model. */
export const makerIcon = (maker: string | null, size = 14) =>
  ui.icon(maker ? `maker-${maker}` : "models", { size, color: "icon-weak" })
