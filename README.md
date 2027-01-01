# opencode-desktop-linear

Your [Linear](https://linear.app) tasks inside OpenCode Desktop, as a list or a board, grouped by project.

- **Tasks** in the sidebar shows every task, grouped by project. The projects you work on most come first.
- Expand **Projects** or **Milestones** to filter the list or board, even for projects without tasks. Click **Tasks** or the filter’s × to clear the selection. **New task** fills in the selection and the first compatible team by name.
- In **Projects**, click the chevron beside a project to see its active task sessions. Click a ticket to open its session. A warning marks requests for permission or an answer, even when the project is collapsed. Finished and stopped sessions disappear.
- Hover over a sidebar item to pin or hide it. Project pins also apply to Tasks. Restore a hidden item with the eye icon in **Settings > Linear > Projects** or **Milestones**. Hiding an item only removes its sidebar shortcut.
- Drag a card to another status on the board, or change status, priority, assignee, labels, project, milestone, estimate, due date, title and description in place.
- Assign a task to a model and it starts working on it, in the OpenCode project you linked. Or start a session yourself, with the task typed in.
- Sort by one field or several, pin projects to the top, search, and filter to your own tasks.

## Install

Add the folder or the package to `plugins` in `~/.config/opencode/opencode.json`:

```json
{ "plugins": ["/path/to/opencode-desktop-linear"] }
```

Then turn it on in **Settings > Extensions > Plugins**.

## Set up

1. Open **Settings > Linear** and paste a personal API key with read and write access. Linear makes one under [Security & access](https://linear.app/settings/account/security).
2. In **Links**, link each OpenCode project to a Linear project. The dropdown marks matches to the project or folder name as **Suggested**. If your search has no matches, choose **Create new** to use the search text as the project name. **Create and link** returns you to the same row with the new project selected.
3. In **Teams**, turn off the teams you do not want to see.

## Manage Linear projects

In **Settings > Linear > Projects**, choose **New project** or **Edit** to set a name, optional summary and one or more teams. If the team list is incomplete, edit membership in Linear. The trash icon asks before moving a project to Linear’s trash and removing its OpenCode links. Local folders and sessions stay in place.

In **Settings > Linear > Milestones**, pick a project to create or edit its milestones. Each has a name, optional Markdown description and optional target date. You can clear the date; Linear only accepts a replacement for an existing description. Confirming deletion permanently removes the milestone and keeps its tasks in the project.

## Work on a task

- **New task** on the list or board creates a task in Linear. Choose a team, enter a title, and optionally add a project, milestone and description. Changing a task’s project clears its milestone.
- The trash icon on an open task asks before moving it and its accessible, unarchived subtasks to Linear's trash. This leaves OpenCode sessions running.
- **Model**, on an open task or as the icon on a row or card, opens a model selector like the one in the prompt box. Picking a model creates a session with the task's title, description and fields, and starts it right away. The line at the bottom says in which project, and changes it.
- Left and right change the effort. An effort goes for every model in the list that has it, because a pick starts work.
- A running task shows a spinner, and a warning when the session needs you. Press it to open or stop the session, or to give the task to another model.
- **Start session** opens a new session with the task typed in, for you to change and send.
- Without a linked project, or with several, it asks where to work.

The task moves to In Progress when a model starts, unless it already has a status of that kind, and to Done when the model finishes. It stays where it is if the model fails or is stopped, or if someone moved it in the meantime. Sessions you start yourself do not move it. OpenCode counts a model as finished when it ends its turn, so a model that ends with a question in plain text also moves its task to Done.

OpenCode does not tell plugins your favorite, recent and hidden models, so the selector has its own favorites and recent models, and lists what OpenCode lists by default. A search finds the others.

## How it works

- The API key goes in your system's keyring. Without a keyring it lasts until the app closes. It is only sent to `api.linear.app`.
- Tasks are kept on this computer, so the page is there before Linear answers. That copy has open tasks and those finished in the last 14 days, up to 5,000.
- Changes made in Linear are read when the window gets focus and every minute while Tasks is open. Everything is read again every 30 minutes.
- **Most active** adds up your recent OpenCode sessions in the linked projects. An older session counts less: half after two weeks. Projects without sessions follow, by your own recent Linear tasks.
- A change shows right away, and goes back if Linear refuses it. If a description changed in Linear while you were editing it, saving asks first.

## Develop

```sh
bun install
bun run typecheck
bun test
opencode-desktop --plugin-dir ./gui --plugin-hot
```

| File | What it has |
| --- | --- |
| `gui/init.ts` | Settings page, title bar item, commands |
| `gui/sidebar.ts`, `navigation.ts` | Sidebar sections, pins, visibility and task selection |
| `gui/linear.ts` | Linear's API |
| `gui/workspace.ts` | API key, local copy, syncing, changes |
| `gui/settings.ts`, `projects.ts`, `milestones.ts` | Connection, Linear projects and milestones, links and teams |
| `gui/opencode.ts` | OpenCode's projects and how much each is used |
| `gui/work.ts` | Sessions for tasks: starting, following, stopping |
| `gui/models.ts`, `model-picker.ts` | The model selector |
| `gui/tasks.ts` | Sorting, grouping, board columns |
| `gui/page.ts` | The page in the main pane |
| `gui/screen.ts`, `list.ts`, `board.ts`, `detail.ts` | What is on it |
| `gui/picker.ts`, `fields.ts`, `sort.ts` | Popovers |

To use a mock server in place of Linear's (only `127.0.0.1` and `localhost` work, so a project's config cannot send your key elsewhere):

```json
{ "plugin_options": { "linear": { "apiUrl": "http://127.0.0.1:4612/graphql" } } }
```

The model logos are from [models.dev](https://models.dev) (MIT, © 2025 models.dev), except Anthropic's.
