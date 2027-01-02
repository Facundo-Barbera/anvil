# Mockups

A mockup is a page that somebody drew to look at: one HTML file, or several with `index.html`. It belongs to a project, and to a plan if it says so. Every save is a version that never changes. Mockups of a project with the same `group` are proposals for the same question, and the viewer switches between them.

| Where | What |
| --- | --- |
| `mockups`, `mockup_versions` | What there is, who saved it, and the paths of the files of each version |
| `mockups/<id of the version>/<path>` in the files bucket | The files |
| `/mockups`, with `?project=` or `?plan=` | The gallery |
| `/mockups/<id>`, with `?version=` and `?view=phone` | The viewer, at 1440 or 390 pixels |
| `/api/mockups/<ticket>/<path>` | The files, for the frame |

Bots use `save_mockup`, `list_mockups`, `get_mockup` and `delete_mockup` over MCP (`../mcp/mockups.ts`). A thread has tools with the same names on its machine, which take a path of the workspace and only reach the project of the thread (`threads.ts`). Both go through `store.ts`, where every question says whose mockups it wants: those of one person, and for a token with projects only those.

## Why what it shows can do nothing to anvil

Anybody can have written a mockup, and its files are answered at the address of anvil. So `files.ts` answers them with `sandbox allow-scripts allow-forms`, and the frame says the same. The document gets an origin of its own, also when it is opened outside of the frame:

- It has no cookies and no storage, and cannot read the page around it or lead it elsewhere.
- It loads only the files of its own version, and sends nothing to anvil or anywhere else.
- Its scripts, styles and forms work.

Never add `allow-same-origin`: together with `allow-scripts` it takes all of that back.

A document without an origin sends no cookies for its own files. So the page, which checked the person, signs an address that opens this one version for an hour, and the address is the permission, as with the links to the files of a thread.
