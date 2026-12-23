# open-figma-mcp

**Let any AI agent read and edit your live Figma file — no API token, no rate limits.**

<p>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-yellow.svg" alt="License: MIT" /></a>
  <img src="https://img.shields.io/badge/tools-85-blue" alt="85 tools" />
  <img src="https://img.shields.io/badge/tests-161%20passing-brightgreen" alt="161 tests passing" />
  <a href="https://github.com/Hemil4/open-figma-mcp"><img src="https://img.shields.io/badge/fork%20of-Hemil4%2Fopen--figma--mcp-lightgrey" alt="Fork of Hemil4/open-figma-mcp" /></a>
</p>

An MCP server that talks to Figma through a local plugin instead of the REST API. Works with Claude, Cursor, Codex, GitHub Copilot and any MCP client.

> This is a fork of [Hemil4/open-figma-mcp](https://github.com/Hemil4/open-figma-mcp) by Hemil Patel, maintained by [RHK1335](https://github.com/RHK1335). It focuses on giving agents **everything they need to turn a design into code**.

---

## Why

- **No token, no limits.** REST-based servers stop at ~6 calls/month on free plans and 200/day on Dev seats. This one runs inside Figma Desktop, so the only limit is your machine.
- **Read and write.** 85 tools covering nodes, styles, variables, components, prototypes and exports.
- **Stays local.** The bridge listens on `127.0.0.1` only. No OAuth, no hosted service.

## What this fork adds

| Area | What the agent now sees |
|------|-------------------------|
| Strokes | Weight per side, inside/outside/center, dash pattern |
| Sizing | Fixed / Hug / Fill, grow, stretch, absolute position, min/max, clipping |
| Components | Main component (library or local), properties, variants, which property drives which layer |
| Tokens | Names of bound variables and styles, with collection and library info |
| Text | Weight, case, decoration, truncation, mixed-style ranges, pixel line height for `AUTO` |
| Fills & effects | Hidden fills flagged, gradient stops, mask flag, per-corner radii, hex effect colors |
| Search | Components on every page; `scope: "document"` to search the whole file |
| Export | Multi-node SVG export runs in parallel (28 icons in ~30 ms) |

Empty or default fields are no longer written, so output is shorter and easier for agents to read.

## How it works

```
AI agent ⇄ MCP server (Node.js) ⇄ ws://127.0.0.1:18765 ⇄ Figma plugin ⇄ your Figma file
```

Your AI tool starts the server. The plugin, running in Figma Desktop, connects to it, and every tool call makes the round trip. Several AI tools can share one plugin at the same time. If the one that started the bridge closes, another running one takes it over and the plugin reconnects on its own.

---

## Quick start

**No `npm install`, no build.** The ready-to-run files are already in the repo. You only need:

- [Node.js](https://nodejs.org) 18 or newer
- Figma Desktop (the plugin does not run in the browser)

**1. Download**

Either clone it:

```bash
git clone https://github.com/RHK1335/open-figma-mcp.git
```

or, on GitHub, click **Code → Download ZIP** and extract it.

Put the folder somewhere it will stay, for example `C:\Tools\open-figma-mcp` or `~/tools/open-figma-mcp`. Your AI tool runs the server from this path, so don't leave it in a folder you clean out.

**2. Add it to your AI tool**

Replace the path with the full path to your folder:

```bash
claude mcp add -s user open-figma-mcp -- node /path/to/open-figma-mcp/server/dist/index.js
```

On Windows, put the path in quotes:

```bash
claude mcp add -s user open-figma-mcp -- node "C:\Tools\open-figma-mcp\server\dist\index.js"
```

<details>
<summary>Codex, Claude Desktop, Cursor, VS Code</summary>

**Codex CLI**

```bash
codex mcp add open-figma-mcp -- node /path/to/open-figma-mcp/server/dist/index.js
```

**`.mcp.json`** (Claude Desktop and most MCP clients)

```json
{
  "mcpServers": {
    "open-figma-mcp": {
      "command": "node",
      "args": ["/path/to/open-figma-mcp/server/dist/index.js"]
    }
  }
}
```

**`.vscode/mcp.json`** (Cursor, VS Code, GitHub Copilot)

```json
{
  "servers": {
    "open-figma-mcp": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/open-figma-mcp/server/dist/index.js"]
    }
  }
}
```

</details>

**3. Install the Figma plugin**

1. In Figma Desktop: **Plugins → Development → Import plugin from manifest…**
2. Pick `plugin/manifest.json` from your folder.
3. Open a file and run **Plugins → Development → Open Figma MCP**. It should say **Connected**.

**4. Try it**

Start a new session in your AI tool and ask something like *"What is selected in Figma?"* or *"Run figma_status"*.

**If something doesn't work**

| Problem | Fix |
|---------|-----|
| Plugin says **Disconnected** | Start a session in your AI tool first, then click **Reconnect** in the plugin |
| `node` is not found | Install Node.js, then restart your AI tool (and terminal) |
| The AI tool doesn't list any `figma_` tools | Check the path in step 2 points to `server/dist/index.js` and that the file exists |

**Updating**

Run `git pull`, or download the ZIP again and replace the folder. Then restart your AI tool and close and reopen the plugin window. Nothing needs to be rebuilt.

> The `open-figma-mcp` package on npm is the original upstream release and does not include this fork's changes.

---

## Tools

| Group | Count | Examples |
|-------|------:|----------|
| Read | 19 | `figma_get_design_context`, `figma_get_node`, `figma_search_nodes`, `figma_get_variable_defs` |
| Create & modify | 32 | `figma_create_frame`, `figma_set_auto_layout`, `figma_set_fills`, `figma_find_replace_text` |
| Styles & variables | 13 | `figma_create_text_style`, `figma_bind_variable_to_node`, `figma_create_variable` |
| Pages, components, prototype | 11 | `figma_add_page`, `figma_swap_component`, `figma_set_reactions` |
| Export & generation | 6 | `figma_get_screenshot`, `figma_export_tokens`, `figma_generate_screen` |
| Screens & status | 4 | `figma_status`, `figma_create_screen_frames`, `figma_get_screen` |

<details>
<summary>Full tool list</summary>

**Read — document & selection**

| Tool | Description |
|------|-------------|
| `figma_get_document` | Serialized file tree (depth + detail level) |
| `figma_get_metadata` | File name, pages, current page, selection count |
| `figma_get_pages` | List pages without loading trees |
| `figma_get_selection` | Currently selected nodes |
| `figma_get_node` | Single node by ID |
| `figma_get_nodes_info` | Multiple nodes by ID |
| `figma_get_design_context` | Depth-limited tree for selection, page, node(s) or screen |
| `figma_search_nodes` | Find nodes by name/type (page, whole document or subtree). A document search goes page by page, stops at `limit`, and after `timeBudgetMs` (default 40 s) returns a partial result with `truncated`, `searchedPages` and `skippedPages` |
| `figma_scan_text_nodes` | All text nodes under a scope. `detail: "minimal"` returns only id and text, and says what it leaves out |
| `figma_scan_nodes_by_types` | All nodes of given types under a scope |
| `figma_get_viewport` | Viewport center and zoom |

**Read — styles, variables, libraries**

| Tool | Description |
|------|-------------|
| `figma_get_styles` | Local paint, text, effect and grid styles |
| `figma_get_variable_defs` | Variable collections and values; `values` has the final value per mode, aliases followed |
| `figma_get_local_components` | Components and sets with variants, across all pages |
| `figma_get_annotations` | Figma annotations (Dev Mode notes) and plugin-data annotations |
| `figma_get_fonts` | Fonts used, optionally available fonts |
| `figma_get_reactions` | Prototype reactions on a node, and which nodes inside it have their own |
| `figma_get_libraries` | Components, styles, variables, fonts, pages, file metadata |
| `figma_search_design_system` | Search components, styles, variables, fonts, pages |

**Create**

| Tool | Description |
|------|-------------|
| `figma_create_frame` | Frame with optional auto-layout, fill, parent |
| `figma_create_rectangle` | Rectangle with optional fill and radius |
| `figma_create_ellipse` | Ellipse or circle |
| `figma_create_text` | Text node (font loaded automatically) |
| `figma_import_image` | Base64 image as a rectangle fill |
| `figma_create_component` | Turn a frame into a component |
| `figma_create_section` | Section to organize frames |

**Modify**

| Tool | Description |
|------|-------------|
| `figma_set_text` | Update text content |
| `figma_set_fills` / `figma_set_strokes` | Set or append solid fill / stroke |
| `figma_set_opacity` | Opacity 0–1 |
| `figma_set_corner_radius` | Uniform or per-corner radius |
| `figma_set_auto_layout` | Direction, padding, spacing, alignment |
| `figma_set_visible` | Show or hide |
| `figma_lock_nodes` / `figma_unlock_nodes` | Lock or unlock |
| `figma_rotate_nodes` | Absolute rotation |
| `figma_reorder_nodes` | Bring to front, send to back, … |
| `figma_set_blend_mode` | Multiply, screen, overlay, … |
| `figma_set_constraints` | Horizontal and vertical constraints |
| `figma_move_nodes` / `figma_resize_nodes` | Move or resize |
| `figma_rename_node` / `figma_batch_rename_nodes` | Rename one, or many by regex, prefix, suffix, numbering |
| `figma_clone_node` / `figma_reparent_nodes` | Clone or move under a new parent |
| `figma_find_replace_text` | Find and replace across text (regex) |
| `figma_set_effects` | Shadows and blurs |
| `figma_align_distribute` | Align and distribute nodes |
| `figma_set_layout_grid` | Layout grid on a frame |
| `figma_measure_spacing` | Bounds, gaps, overlaps, alignment deltas |
| `figma_delete_nodes` | Delete nodes |

**Styles & variables**

| Tool | Description |
|------|-------------|
| `figma_create_paint_style` / `figma_create_text_style` / `figma_create_effect_style` / `figma_create_grid_style` | Create styles |
| `figma_update_paint_style` | Rename or recolor a paint style |
| `figma_delete_style` | Delete a local style |
| `figma_apply_style_to_node` | Link a style to a node |
| `figma_bind_variable_to_node` | Bind a variable to a node property |
| `figma_create_variable_collection` | New collection |
| `figma_add_variable_mode` | Add a mode (e.g. Light/Dark) |
| `figma_create_variable` | Color, number, string or boolean variable |
| `figma_set_variable_value` | Value for a mode |
| `figma_delete_variable` | Delete a variable |

**Pages, components, prototype**

| Tool | Description |
|------|-------------|
| `figma_navigate_to_page` / `figma_add_page` / `figma_rename_page` / `figma_delete_page` | Manage pages |
| `figma_load_page` | Load a page without switching to it (needs Figma's server connection; see [Keep the Figma window visible](#keep-the-figma-window-visible)) |
| `figma_group_nodes` / `figma_ungroup_nodes` | Group or ungroup |
| `figma_create_component_set` | Combine components into a set |
| `figma_swap_component` | Swap an instance's main component |
| `figma_detach_instance` | Detach an instance |
| `figma_set_reactions` / `figma_remove_reactions` | Prototype reactions |

**Export & generation**

| Tool | Description |
|------|-------------|
| `figma_get_screenshot` | PNG, JPG, SVG or PDF as base64 |
| `figma_save_screenshots` | Export straight to files |
| `figma_export_frames_to_pdf` | Multi-frame PDF |
| `figma_export_tokens` | Styles and variables as design tokens |
| `figma_generate_diagram` | Diagram frame with boxes and connectors |
| `figma_generate_screen` | App screen from a JSON element list |

**Screens & status**

| Tool | Description |
|------|-------------|
| `figma_status` | Bridge and plugin status |
| `figma_create_screen_frames` | Sitemap → frames + screen registry |
| `figma_get_screen_registry` | Read the registry |
| `figma_get_screen` | One screen by key, with live node details |

</details>

### Screen registry

Turn a sitemap into frames once, then refer to screens by a stable key instead of node IDs:

```jsonc
// figma_create_screen_frames
{ "projectName": "CRM", "screens": [{ "key": "login", "title": "Login", "route": "/login" }] }

// any create/modify tool afterwards
{ "screenKey": "login", "text": "Welcome back", "fontSize": 32 }
```

The registry is saved to `.open-figma-mcp/screen-registry.json` and keeps working when frames move or get renamed.

---

## Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `FIGMA_MCP_PORT` | `18765` | Bridge port (all servers must use the same one) |
| `FIGMA_MCP_EXPORT_DIR` | current folder | Where exported files may be written |
| `FIGMA_MCP_ALLOW_ANY_PATH` | off | `1` allows writing exports anywhere |
| `FIGMA_MCP_REGISTRY_PATH` | `.open-figma-mcp/screen-registry.json` | Screen registry location |
| `OPEN_FIGMA_MCP_TIMEOUT_MS` | per tool (30–120 s) | Raises every tool's wait for the plugin; it never lowers one |
| `OPEN_FIGMA_MCP_MAX_WAIT_MS` | `600000` | Longest the bridge waits for one request, even while the plugin reports progress |

### Search results

- `truncated: true` means the result is incomplete; `reason` says why. After `reason: "limit"`, pass `nextOffset` as `offset` to continue.
- `hidden: true` marks layers that are not visible, also when only a parent is hidden. `includeHidden: false` leaves them out and `hiddenSkipped` says how many.
- Without `nodeId`, `pageIds` or `scope` only the open page is searched; `searched` names it.
- `omitted` appears when a short form (`detail: "minimal"`) leaves fields out, `childCount` when `depth` cuts children off.
- `textCase` appears when the canvas shows a text differently from how it was typed (`characters`).
- Next to its result, every answer from Figma names the file and the open page it came from.
- Names match in any letter case; `İ`, `I`, `ı` and `i` count as the same letter.
- Calls that read several nodes return `{ nodeId, error }` for one that cannot be read, next to the others.

### Several open files

The plugin works in one file at a time. If you run it in a second file, that one takes over (answers then name the other file) and the first shows *"Another file took over"*; click **Reconnect** there to switch back.

### Keep the Figma window visible

The plugin uses `documentAccess: "dynamic-page"`: Figma loads a page the first time something on it is read, and needs its server connection for that. When the Figma window is completely covered by other windows, minimized or showing another tab, Figma drops this connection after a few minutes and reconnects only once the window is visible again (about 10 s).

- Pages that were already loaded can still be read.
- Anything else fails with *"Figma Desktop is not connected to Figma's servers"*. Bring the window to the front, wait about 10 seconds and retry. The error also comes for a node id that does not exist, because Figma cannot check it while offline.
- `figma_status` shows the window state (`lastPluginStatus.figmaWindow`), the last failure (`lastPluginStatus.lastLoadFailure`) and the last bridge error (`lastError`).

Only a completely covered window counts as hidden, so leaving a part of it uncovered, or keeping it on a second screen, should avoid the problem.

### Large files

Document-wide searches load and search one page at a time and return a partial result with `skippedPages` when their time budget is spent. While a slow page loads, the plugin reports progress to the bridge every 5 s, and the wait restarts with each report.

## Security

- The bridge has **no password**. Keep it on `127.0.0.1` and never expose the port.
- Web pages are refused by their `Origin`, and a browser connection can only act as the plugin, never send commands. Programs on your computer can still connect.
- The plugin manifest allows all network domains for easier development. Treat it as a development plugin, not a Community release.

## Development

Only needed if you change the source code.

`server/dist/index.js` is a single bundled file that includes all dependencies, and `plugin/dist/code.js` is the bundled plugin. Both are committed so users can run the project without installing anything. After changing anything in `server/src` or `plugin/src`, rebuild and commit the `dist` files together with your change.

```bash
npm install        # dev tools: TypeScript, esbuild, tsx
npm run build      # server + plugin
npm test           # 161 tests, Node's built-in runner
npm run typecheck  # server types
npm run dev        # run the server from source
```

A new tool needs two matching edits: a `ToolSpec` in `server/src/index.ts` and a `case` in `handleCommand` in `plugin/src/code.ts`. Then run `npm run build`.

## Credits & license

Original project by [Hemil Patel](https://github.com/Hemil4/open-figma-mcp). Fork changes by [RHK1335](https://github.com/RHK1335). Released under the [MIT License](LICENSE).

Related projects: [figma-mcp-go](https://github.com/vkhanhqui/figma-mcp-go) · [figma-mcp-bridge](https://github.com/magic-spells/figma-mcp-bridge) · [cursor-talk-to-figma-mcp](https://github.com/grab/cursor-talk-to-figma-mcp) · [gethopp/figma-mcp-bridge](https://github.com/gethopp/figma-mcp-bridge)
