import ui from "@opencode/ui"
import type { Milestone } from "./linear"
import { milestoneKey } from "./navigation"
import type { Navigation } from "./navigation"
import { visibilityButton } from "./sidebar"
import { parseDay } from "./tasks"
import type { Workspace } from "./workspace"

const DIALOG = "linear-milestone"

export function createMilestones(ctx: WindowContext, workspace: Workspace, navigation: Navigation) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const changed = ctx.CreateSignal<[]>()
  const name = ctx.CreateEditor()
  const description = ctx.CreateEditor()
  const date = ctx.CreateEditor()
  let selected = ""
  let projectId = ""
  let base: Milestone | undefined
  let saving = false

  const open = (id: string, milestone?: Milestone) => {
    if (saving || !workspace.project(id)) return
    projectId = id
    base = milestone
    name.SetText(base?.name ?? "")
    description.SetText(base?.description ?? "")
    date.SetText(base?.targetDate ?? "")
    changed.Fire()
    Dialog.Open(DIALOG)
  }

  const invalidDate = () => !!date.Text().trim() && !parseDay(date.Text())
  const clearingDescription = () => !!base?.description && !description.Text().trim()
  const changes = () => {
    const title = name.Text().trim()
    const text = description.Text()
    const targetDate = parseDay(date.Text())
    return {
      ...(title !== base?.name ? { name: title } : {}),
      ...(text !== (base?.description ?? "") ? { description: text } : {}),
      ...(targetDate !== (base?.targetDate ?? null) ? { targetDate } : {}),
    }
  }
  const canSave = () =>
    !saving &&
    !workspace.isProjectBusy(projectId) &&
    !!name.Text().trim() &&
    !invalidDate() &&
    !clearingDescription() &&
    Object.keys(changes()).length > 0

  const submit = async () => {
    if (!Dialog.IsOpen(DIALOG) || !canSave()) return
    saving = true
    changed.Fire()
    const result = base
      ? await workspace.updateMilestone(base.id, changes())
      : await workspace.createMilestone({ projectId, name: name.Text().trim(), ...changes() })
    saving = false
    changed.Fire()
    if (result && Dialog.IsOpen(DIALOG)) Dialog.Close()
  }

  name.Submitted.Connect(() => void submit())
  date.Submitted.Connect(() => void submit())
  workspace.changed.Connect(() => {
    if (selected && !workspace.project(selected)) selected = ""
    if (!Dialog.IsOpen(DIALOG)) return
    if (!workspace.project(projectId) || (base && workspace.milestone(base.id)?.projectId !== projectId)) Dialog.Close()
  })

  ctx.AddDialog({
    id: DIALOG,
    title: I18n.T("field.milestone"),
    render: (view) => {
      const version = [changed.Version(), name.Version(), description.Version(), date.Version(), workspace.changed.Version()]
      return view.Memo(DIALOG, version.join(":"), () => ui.frame({ w: "full", pad: 16, gap: 12, focusReturn: DIALOG }, [
        ui.text(I18n.T(base ? "milestone.edit" : "milestone.new"), { weight: "medium", color: "text-strong" }),
        ui.text(workspace.project(projectId)?.name ?? "", { w: "full", truncate: true, color: "text-weak" }),
        ui.field({
          key: "milestone-name",
          editor: name,
          label: I18n.T("milestone.name"),
          placeholder: I18n.T("milestone.name"),
          w: "full",
          readOnly: saving,
        }),
        ui.field({
          key: "milestone-description",
          editor: description,
          label: I18n.T("field.description"),
          placeholder: I18n.T("field.description"),
          multiline: true,
          minH: 90,
          w: "full",
          invalid: clearingDescription(),
          readOnly: saving,
        }),
        ...(clearingDescription()
          ? [ui.text(I18n.T("milestone.keepDescription"), { w: "full", wrap: true, color: "text-weak" })]
          : []),
        ui.field({
          key: "milestone-date",
          editor: date,
          label: I18n.T("milestone.date"),
          placeholder: I18n.T("milestone.date"),
          invalid: invalidDate(),
          w: "full",
          readOnly: saving,
        }),
        ui.row({ w: "full", gap: 6, align: "center" }, [
          ui.spacer(),
          ui.button({
            key: "milestone-cancel",
            text: I18n.T("action.cancel"),
            variant: "ghost",
            disabled: saving,
            onPress: () => Dialog.Close(),
          }),
          ui.button({
            key: "milestone-submit",
            text: I18n.T(base ? "action.save" : "milestone.create"),
            variant: "contrast",
            loading: saving,
            disabled: !canSave(),
            onPress: () => void submit(),
          }),
        ]),
      ]))
    },
  })

  const remove = async (item: Milestone) => {
    const confirmed = await Dialog.ConfirmAsync({
      title: I18n.T("milestone.delete.title", { name: item.name }),
      body: I18n.T("milestone.delete.body", { project: workspace.project(item.projectId)?.name ?? "" }),
      confirmLabel: I18n.T("milestone.delete"),
      destructive: true,
    })
    const current = workspace.milestone(item.id)
    if (confirmed && current?.projectId === item.projectId && current.name === item.name)
      await workspace.deleteMilestone(item.id)
  }

  const renderMilestone = (item: Milestone) => {
    const busy = workspace.isMilestoneBusy(item.id) || workspace.isProjectBusy(item.projectId)
    const key = milestoneKey(item.id)
    return ui.settingsRow(
      {
        id: key,
        key,
        title: item.name,
        description: item.targetDate ?? "",
        help: item.description ?? "",
      },
      ui.row({ gap: 6, align: "center" }, [
        visibilityButton(I18n, navigation, key, item.name),
        ui.button({
          key: `edit:${key}`,
          text: I18n.T("action.edit"),
          disabled: busy,
          onPress: () => open(item.projectId, item),
        }),
        ui.iconButton({
          key: `delete:${key}`,
          icon: "trash",
          label: I18n.T("milestone.delete"),
          help: I18n.T("milestone.delete"),
          variant: "ghost-muted",
          disabled: busy,
          onPress: () => void remove(item),
        }),
      ]),
    )
  }

  return {
    version: () => changed.Version(),
    render() {
      const projects = [...workspace.catalog().projects].sort((a, b) => a.name.localeCompare(b.name))
      if (!projects.length) return [ui.text(I18n.T("project.none"), { color: "text-weaker" })]
      const id = selected || (projects.length === 1 ? projects[0]!.id : "")
      const milestones = workspace.milestonesFor(id)
      return [
        ui.row({ w: "full", align: "center", gap: 8, wrap: true }, [
          ui.select({
            key: "milestone-project",
            label: I18n.T("field.project"),
            placeholder: I18n.T("pick.project"),
            value: id,
            options: projects.map(({ id, name }) => ({ value: id, label: name })),
            onChange: ({ value }) => {
              selected = value ?? ""
              changed.Fire()
            },
          }),
          ui.spacer(),
          ui.button({
            key: "milestone-new",
            text: I18n.T("milestone.new"),
            icon: "plus-small",
            disabled: !id || workspace.isProjectBusy(id),
            onPress: () => open(id),
          }),
        ]),
        ...(id
          ? [
              milestones.length
                ? ui.settingsList({}, milestones.map(renderMilestone))
                : ui.text(I18n.T("milestone.none"), { color: "text-weaker" }),
            ]
          : []),
      ]
    },
  }
}
