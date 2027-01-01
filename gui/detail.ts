import ui from "@opencode/ui"
import { avatar, labelChip, makerIcon, priorityIcon, projectMark, stateIcon } from "./bits"
import type { Fields } from "./fields"
import type { Issue, IssuePatch } from "./linear"
import type { Work } from "./work"
import type { Workspace } from "./workspace"

const LABEL_WIDTH = 88

interface DetailDeps {
  readonly workspace: Workspace
  readonly fields: Fields
  readonly work: Work
}

type Body =
  | { readonly tag: "loading" }
  | { readonly tag: "failed"; readonly error: string }
  /** `base` is what Linear has, as far as this window knows. */
  | { readonly tag: "ready"; readonly base: string }

interface Draft {
  readonly id: string
  baseTitle: string
  title: string
  description: string
  body: Body
  isSaving: boolean
}

const isTitleChanged = (draft: Draft) => draft.title !== draft.baseTitle
const isBodyChanged = (draft: Draft) => draft.body.tag === "ready" && draft.description !== draft.body.base
const isDirty = (draft: Draft) => isTitleChanged(draft) || isBodyChanged(draft)
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// One task with all its fields. Picks are saved right away; the title and description wait for Save, and keep unsaved
// text while other tasks are open.
export function createDetail(ctx: WindowContext, { workspace, fields, work }: DetailDeps) {
  const Dialog = ctx.GetService("Dialog")
  const I18n = ctx.GetService("I18n")
  const System = ctx.GetService("System")

  const changed = ctx.CreateSignal<[]>()
  const title = ctx.CreateEditor()
  const description = ctx.CreateEditor()
  /** Unsaved text of tasks that are not open. */
  const parked = new Map<string, Draft>()
  let current: Draft | null = null
  let isEditing = false

  const load = (draft: Draft) => {
    task.spawn(async () => {
      try {
        const base = await workspace.details(draft.id)
        // Text that is being written stays; saving it compares it with Linear's.
        if (isBodyChanged(draft)) return
        draft.body = { tag: "ready", base }
        draft.description = base
        if (current === draft && description.Text() !== base) description.SetText(base)
      } catch (error) {
        if (draft.body.tag !== "ready") draft.body = { tag: "failed", error: messageOf(error) }
      }
      changed.Fire()
    })
  }

  const close = () => {
    if (current && isDirty(current)) parked.set(current.id, current)
    current = null
    changed.Fire()
  }

  const open = (id: string) => {
    const issue = workspace.issue(id)
    if (!issue || current?.id === id) return
    close()
    const draft = parked.get(id) ?? {
      id,
      baseTitle: issue.title,
      title: issue.title,
      description: "",
      body: { tag: "loading" },
      isSaving: false,
    }
    parked.delete(id)
    current = draft
    isEditing = isBodyChanged(draft)
    title.SetText(draft.title)
    description.SetText(draft.description)
    load(draft)
    changed.Fire()
  }

  title.Changed.Connect((text) => {
    if (!current) return
    current.title = text
    changed.Fire()
  })
  description.Changed.Connect((text) => {
    if (!current) return
    current.description = text
    changed.Fire()
  })

  // Follows changes made elsewhere, unless the user is changing the same text.
  workspace.changed.Connect(() => {
    if (!current) return
    const issue = workspace.issue(current.id)
    if (!issue) {
      if (!isDirty(current)) close()
      return
    }
    if (isTitleChanged(current) || issue.title === current.baseTitle) return
    current.baseTitle = current.title = issue.title
    title.SetText(issue.title)
  })

  const save = async () => {
    const draft = current
    if (!draft || draft.isSaving || workspace.isDeleting(draft.id) || !isDirty(draft)) return
    const newTitle = draft.title.replace(/\s*\n\s*/g, " ").trim()
    if (!newTitle) return
    draft.isSaving = true
    changed.Fire()
    try {
      const text = draft.description
      const patch: IssuePatch = {
        ...(isTitleChanged(draft) ? { title: newTitle } : {}),
        ...(isBodyChanged(draft) ? { description: text } : {}),
      }
      if (patch.description !== undefined && draft.body.tag === "ready") {
        const latest = await workspace.details(draft.id)
        if (latest !== draft.body.base && latest !== text) {
          const isSure = await Dialog.ConfirmAsync({
            title: I18n.T("detail.conflict"),
            body: I18n.T("detail.conflict.body"),
            confirmLabel: I18n.T("detail.overwrite"),
            destructive: true,
          })
          if (!isSure) return
        }
      }
      const stored = await workspace.update(draft.id, patch)
      if (stored === null) return
      if (patch.title !== undefined) {
        const isSame = draft.title.replace(/\s*\n\s*/g, " ").trim() === newTitle
        draft.baseTitle = newTitle
        if (isSame) {
          draft.title = newTitle
          if (current === draft && title.Text() !== newTitle) title.SetText(newTitle)
        }
      }
      if (patch.description !== undefined) {
        draft.body = { tag: "ready", base: stored }
        // Linear can write the same Markdown another way.
        if (draft.description === text) {
          draft.description = stored
          if (current === draft && text !== stored) description.SetText(stored)
          isEditing = false
        }
      }
      if (!isDirty(draft)) parked.delete(draft.id)
    } catch (error) {
      ctx.GetService("Toast").Error(I18n.T("toast.failed", { task: "" }), messageOf(error))
    } finally {
      draft.isSaving = false
      changed.Fire()
    }
  }

  const remove = async (issue: Issue) => {
    const confirmed = await Dialog.ConfirmAsync({
      title: I18n.T("detail.delete.title", { task: issue.identifier }),
      body: I18n.T("detail.delete.body", { title: issue.title }),
      confirmLabel: I18n.T("detail.delete"),
      destructive: true,
    })
    if (!confirmed || current?.id !== issue.id || current.isSaving) return
    if (!(await workspace.deleteIssue(issue.id))) return
    parked.delete(issue.id)
    if (current?.id === issue.id) {
      current = null
      changed.Fire()
    }
  }

  const discard = () => {
    if (!current) return
    current.title = current.baseTitle
    title.SetText(current.baseTitle)
    if (current.body.tag === "ready") {
      current.description = current.body.base
      description.SetText(current.body.base)
    }
    isEditing = false
    changed.Fire()
  }

  for (const editor of [title, description]) editor.KeyPressed.Connect(() => void save())

  const field = (key: string, label: string, value: UiNode[], onPress: (anchor: string) => void) =>
    ui.row({ w: "full", align: "start" }, [
      ui.row({ w: LABEL_WIDTH, h: 28, align: "center" }, [ui.text(label, { size: 12, color: "text-weaker" })]),
      ui.row(
        {
          key: `detail-${key}`,
          role: "button",
          label,
          grow: 1,
          shrink: true,
          minW: 0,
          minH: 28,
          px: 6,
          py: 4,
          gap: 6,
          align: "center",
          wrap: key === "labels",
          radius: 6,
          hover: "surface-hover",
          focusable: true,
          onPress: () => onPress(`detail-${key}`),
        },
        value,
      ),
    ])

  const value = (text: string, isEmpty = false) =>
    ui.text(text, { color: isEmpty ? "text-weaker" : "text-base", truncate: true, shrink: true })

  const renderModel = (issue: Issue) => {
    const model = work.model(issue.id)
    const status = work.status(issue.id)
    if (!model)
      return status === "starting"
        ? [ui.loader({ size: 14 }), value(I18n.T("work.status.starting"))]
        : [makerIcon(null), value(I18n.T("work.assign"), true)]
    const isWorking = status === "starting" || status === "busy"
    return [
      isWorking ? ui.loader({ size: 14 }) : model.maker ? makerIcon(model.maker) : ui.icon("speech-bubble", { size: 14 }),
      value(model.name),
      ...(model.effort ? [ui.text(model.effort, { color: "text-weak", noWrap: true })] : []),
      ...(status ? [ui.text(`· ${I18n.T(`work.status.${status}`)}`, { color: "text-weaker", noWrap: true })] : []),
    ]
  }

  const renderFields = (issue: Issue) => {
    const state = workspace.state(issue.stateId)
    const user = issue.assigneeId ? workspace.user(issue.assigneeId) : undefined
    const project = issue.projectId ? workspace.project(issue.projectId) : undefined
    const milestone = issue.projectMilestoneId ? workspace.milestone(issue.projectMilestoneId) : undefined
    const milestoneName = milestone?.name ?? I18n.T(issue.projectMilestoneId ? "value.unknownMilestone" : "value.noMilestone")
    const labels = issue.labelIds.flatMap((id) => workspace.label(id) ?? [])

    return ui.col({ w: "full", gap: 2 }, [
      field("status", I18n.T("field.status"), [stateIcon(state), value(state?.name ?? "")], (anchor) =>
        fields.status(issue, anchor),
      ),
      field(
        "priority",
        I18n.T("field.priority"),
        [priorityIcon(issue.priority), value(fields.priorityText(issue.priority), issue.priority === 0)],
        (anchor) => fields.priority(issue, anchor),
      ),
      field(
        "assignee",
        I18n.T("field.assignee"),
        [avatar(user), value(user?.name ?? I18n.T("value.unassigned"), !user)],
        (anchor) => fields.assignee(issue, anchor),
      ),
      field("model", I18n.T("field.model"), renderModel(issue), (anchor) => work.choose(issue, anchor)),
      field(
        "labels",
        I18n.T("field.labels"),
        labels.length > 0 ? labels.map(labelChip) : [value(I18n.T("value.noLabels"), true)],
        (anchor) => fields.labels(issue, anchor),
      ),
      field(
        "project",
        I18n.T("field.project"),
        [projectMark(project), value(project?.name ?? I18n.T("value.noProject"), !project)],
        (anchor) => fields.project(issue, anchor),
      ),
      ...(issue.projectId
        ? [
            field(
              "milestone",
              I18n.T("field.milestone"),
              [value(milestoneName, !milestone)],
              (anchor) => fields.milestone(issue, anchor),
            ),
          ]
        : []),
      ...(fields.hasEstimates(issue)
        ? [
            field(
              "estimate",
              I18n.T("field.estimate"),
              [value(fields.estimateText(issue), issue.estimate === null)],
              (anchor) => fields.estimate(issue, anchor),
            ),
          ]
        : []),
      field(
        "due",
        I18n.T("field.due"),
        [value(issue.dueDate ? fields.dayText(issue.dueDate) : I18n.T("value.noDue"), !issue.dueDate)],
        (anchor) => fields.due(issue, anchor),
      ),
    ])
  }

  const renderBody = (draft: Draft) => {
    if (draft.body.tag === "loading") return [ui.loader({ size: 16 })]
    if (draft.body.tag === "failed")
      return [
        ui.text(draft.body.error, { color: "text-weak", wrap: true, w: "full" }),
        ui.button({ key: "retry", text: I18n.T("action.retry"), size: "small", onPress: () => load(draft) }),
      ]
    if (isEditing || isBodyChanged(draft))
      return [
        ui.field({
          key: "detail-description",
          editor: description,
          label: I18n.T("field.description"),
          placeholder: I18n.T("detail.placeholder"),
          multiline: true,
          keys: ["Mod+S", "Mod+Enter"],
          w: "full",
          minH: 160,
        }),
      ]
    if (!draft.description.trim())
      return [ui.text(I18n.T("detail.empty"), { color: "text-weaker" })]
    return [ui.markdown({ key: "detail-markdown", source: draft.description, w: "full", selectable: true })]
  }

  return {
    open,
    close,
    id: () => current?.id ?? null,
    version: () => `${changed.Version()}:${title.Version()}:${description.Version()}`,
    render() {
      const draft = current
      const issue = draft && workspace.issue(draft.id)
      if (!draft || !issue) return null
      if (workspace.isDeleting(issue.id))
        return ui.row({ w: "full", pad: 16, gap: 8, align: "center" }, [
          ui.loader({ size: 14 }),
          ui.text(I18n.T("detail.deleting", { task: issue.identifier })),
        ])
      const dirty = isDirty(draft)
      const showsEditor = isEditing || isBodyChanged(draft)

      return ui.col({ key: `detail:${draft.id}`, w: "full", h: "full" }, [
        ui.row({ w: "full", h: 40, pl: 16, pr: 8, gap: 2, align: "center" }, [
          ui.text(issue.identifier, { size: 12, color: "text-weak", selectable: true }),
          ui.spacer(),
          ui.iconButton({
            key: "detail-delete",
            icon: "trash",
            label: I18n.T("detail.delete"),
            help: I18n.T("detail.delete"),
            variant: "ghost-muted",
            disabled: draft.isSaving,
            onPress: () => void remove(issue),
          }),
          ui.iconButton({
            key: "detail-open",
            icon: "square-arrow-top-right",
            label: I18n.T("detail.open"),
            help: I18n.T("detail.open"),
            variant: "ghost-muted",
            onPress: () => System.OpenExternal(issue.url),
          }),
          ui.iconButton({
            key: "detail-close",
            icon: "close-small",
            label: I18n.T("detail.close"),
            help: I18n.T("detail.close"),
            variant: "ghost-muted",
            onPress: close,
          }),
        ]),
        ui.col({ key: "detail-scroll", w: "full", grow: 1, minH: 0, shrink: true, px: 16, pt: 4, pb: 16, gap: 14, scrollY: true }, [
          ui.field({
            key: "detail-title",
            editor: title,
            label: I18n.T("field.title"),
            placeholder: I18n.T("field.title"),
            multiline: true,
            invalid: !draft.title.trim(),
            keys: ["Mod+S", "Mod+Enter"],
            w: "full",
          }),
          ui.row({ w: "full", align: "center" }, [
            work.isAssigned(issue.id)
              ? ui.button({
                  key: "detail-session",
                  text: I18n.T("work.open"),
                  icon: "speech-bubble",
                  onPress: () => work.open(issue.id),
                })
              : ui.button({
                  key: "detail-start",
                  text: I18n.T("work.start"),
                  icon: "new-session",
                  help: I18n.T("work.start.help"),
                  onPress: () => work.draft(issue, "detail-start"),
                }),
          ]),
          renderFields(issue),
          ui.divider(),
          ui.row({ w: "full", h: 24, align: "center" }, [
            ui.text(I18n.T("field.description"), { size: 12, weight: "medium", color: "text-weak" }),
            ui.spacer(),
            ...(draft.body.tag === "ready" && !showsEditor
              ? [
                  ui.button({
                    key: "detail-edit",
                    text: I18n.T("action.edit"),
                    icon: "edit",
                    size: "small",
                    variant: "ghost",
                    onPress: () => {
                      isEditing = true
                      changed.Fire()
                      task.delay(0.05, () => description.Focus())
                    },
                  }),
                ]
              : []),
          ]),
          ...renderBody(draft),
        ]),
        ...(dirty || showsEditor
          ? [
              ui.divider(),
              ui.row({ w: "full", px: 12, py: 8, gap: 6, align: "center" }, [
                ui.spacer(),
                ui.button({
                  key: "detail-discard",
                  text: I18n.T(dirty ? "action.discard" : "action.cancel"),
                  variant: "ghost",
                  disabled: draft.isSaving,
                  onPress: discard,
                }),
                ui.button({
                  key: "detail-save",
                  text: I18n.T("action.save"),
                  variant: "contrast",
                  loading: draft.isSaving,
                  disabled: !dirty || !draft.title.trim(),
                  onPress: () => void save(),
                }),
              ]),
            ]
          : []),
      ])
    },
  }
}
