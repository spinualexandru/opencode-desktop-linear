import { expect, mock, test } from "bun:test"
import type { Issue } from "../gui/linear"
import type { Navigation } from "../gui/navigation"
import type { PickRequest } from "../gui/picker"
import type { Workspace } from "../gui/workspace"

// Keep the host controls as plain objects so we can exercise the dialog callbacks.
mock.module("@opencode/ui", () => ({
  default: new Proxy({}, { get: () => (props: unknown, children: unknown) => ({ props, children }) }),
}))
const { createMilestones } = await import("../gui/milestones")
const { createNewTask } = await import("../gui/new-task")
const { createFields } = await import("../gui/fields")

const item = { id: "m", projectId: "p", name: "Beta", description: "Test", targetDate: "2027-01-02" }
const projects = ["p", "q"].map((id) => ({ id, name: id, teamIds: ["t"] }))
const team = { id: "t", name: "Team" }
const navigation = { hidden: { Get: () => [] } } as unknown as Navigation

function setup() {
  let open = false
  let render: (view: View) => unknown
  const confirm = mock(async (_options: unknown) => false)
  const dialog = { Open: () => open = true, Close: () => open = false, IsOpen: () => open, ConfirmAsync: confirm }
  const signal = { Version: () => 0, Connect() {}, Fire() {} }
  const ctx = {
    GetService: (name: string) => name === "Dialog" ? dialog : { T: (key: string) => key, Date: String },
    CreateSignal: () => signal,
    CreateEditor() {
      let text = ""
      return { Submitted: signal, Version: () => 0, Text: () => text, SetText: (s: string) => text = s }
    },
    AddDialog: (config: { render: typeof render }) => render = config.render,
  } as unknown as WindowContext
  const workspace = {
    changed: signal,
    catalog: () => ({ projects }),
    project: (id: string) => projects.find((project) => project.id === id),
    milestone: () => item,
    milestonesFor: (id: string) => id === "p" ? [item] : [],
    isMilestoneBusy: () => false,
    isProjectBusy: () => false,
    deleteMilestone: mock(async () => true),
    updateMilestone: mock(async () => item),
    createMilestone: mock(async () => item),
    visibleTeams: () => [team],
    team: () => team,
    issue: () => ({ projectId: "p" }),
    update: mock(async () => ""),
    createIssue: mock(async () => ({ id: "task" })),
  } as unknown as Workspace
  const view = { Memo: (_: string, __: string, build: () => unknown) => build() } as View
  const control = (key: string, tree = render(view)) => {
    const find = (node: any): any => {
      if (Array.isArray(node)) return node.map(find).find(Boolean)
      return node?.props?.key === key ? node.props : node?.children && find(node.children)
    }
    return find(tree)
  }
  return { ctx, workspace, confirm, control }
}

test("Settings only deletes a milestone after destructive confirmation", async () => {
  const { ctx, workspace, confirm, control } = setup()
  const list = createMilestones(ctx, workspace, navigation)
  control("milestone-project", list.render()).onChange({ value: "p" })
  const remove = control("delete:milestone:m", list.render())
  remove.onPress()
  await Promise.resolve()
  expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ destructive: true }))
  expect(workspace.deleteMilestone).not.toHaveBeenCalled()
  confirm.mockResolvedValue(true)
  remove.onPress()
  await Promise.resolve()
  expect(workspace.deleteMilestone).toHaveBeenCalledWith("m")
})

test("Settings validates the target date and sends only edited milestone fields", async () => {
  const { ctx, workspace, control } = setup()
  const list = createMilestones(ctx, workspace, navigation)
  control("milestone-project", list.render()).onChange({ value: "p" })
  control("milestone-new", list.render()).onPress()
  control("milestone-name").editor.SetText(" Launch ")
  control("milestone-date").editor.SetText("2027-02-29")
  expect(control("milestone-submit").disabled).toBe(true)
  control("milestone-date").editor.SetText("2027-02-28")
  control("milestone-submit").onPress()
  await Promise.resolve()
  expect(workspace.createMilestone).toHaveBeenCalledWith({ name: "Launch", projectId: "p", targetDate: "2027-02-28" })
  control("edit:milestone:m", list.render()).onPress()
  control("milestone-date").editor.SetText("")
  control("milestone-submit").onPress()
  expect(workspace.updateMilestone).toHaveBeenCalledWith("m", { targetDate: null })
})

test("new task resets the milestone when switching projects and submits the final choice", () => {
  const { ctx, workspace, control } = setup()
  createNewTask(ctx, workspace, () => {})()
  control("new-title").editor.SetText("Task")
  control("new-project").onChange({ value: "p" })
  control("new-milestone").onChange({ value: "m" })
  control("new-project").onChange({ value: "q" })
  expect(control("new-milestone").value).toBe("none")
  expect(control("new-milestone").disabled).toBe(true)
  control("new-project").onChange({ value: "p" })
  control("new-milestone").onChange({ value: "m" })
  control("new-create").onPress()
  expect(workspace.createIssue).toHaveBeenCalledWith({ teamId: "t", title: "Task", projectId: "p", projectMilestoneId: "m" })
})

test("the detail picker offers the project milestones and can clear the selection", () => {
  const { ctx, workspace } = setup()
  const open = mock((_request: PickRequest) => {})
  const fields = createFields(ctx, workspace, { open })
  fields.milestone({ id: "task", projectId: "p", projectMilestoneId: "m" } as Issue, "detail-milestone")
  const request = open.mock.calls[0]![0]
  expect(request.sections[0]!.choices.map((choice) => choice.id)).toEqual(["none", "m"])
  request.onPick("none")
  expect(workspace.update).toHaveBeenCalledWith("task", { projectMilestoneId: null })
})
