// PostuiSQL layout prototype: one screen, mock data, enough keys to feel the navigation.
import {
  center,
  type Color,
  createChart,
  drawBox,
  type Frame,
  type Key,
  matchesShortcut,
  mergeStyles,
  paint,
  type Rect,
  split,
  type StyleInput,
  text,
  truncate,
  widthOf,
} from "tui"
import {
  type Cell,
  type Col,
  datasets,
  ordersPerDay,
  profiles,
  queryNodes,
  revenueByMonth,
  schemaNodes,
  snippets,
} from "./data.ts"

// ───────────────────────────────────────────────────────────── palette

const C = {
  bg: "#10121a",
  overlay: "#1b1f2e",
  fg: "#c5c9d6",
  muted: "#6c7189",
  faint: "#3d4259",
  border: "#343950",
  focus: "#5b9cf5",
  rowBg: "#181c29",
  cursorBg: "#3b6fc4",
  cursorFg: "#ffffff",
  green: "#86c97f",
  yellow: "#e3b65c",
  red: "#e56b78",
  purple: "#b592f2",
  cyan: "#6cc5ba",
} as const

function put(frame: Frame, x: number, y: number, value: string, style: StyleInput, clip: Rect, bg: Color = C.bg) {
  if (y < clip.y || y >= clip.y + clip.rows) {
    return x
  }
  return text(frame, x, y, value, mergeStyles({ bg, fg: C.fg }, style), clip)
}

function fit(value: string, width: number, right = false) {
  const cut = truncate(value, width)
  const gap = " ".repeat(Math.max(0, width - widthOf(cut)))
  return right ? gap + cut : cut + gap
}

// ───────────────────────────────────────────────────────────── state

type PanelId = "profiles" | "schema" | "queries" | "changes" | "sql" | "results"
type Tab = "Results" | "Structure" | "Chart" | "Explain" | "Relations"
const sidePanels: PanelId[] = ["profiles", "schema", "changes", "queries"]
const panelOrder: PanelId[] = ["profiles", "schema", "changes", "queries", "sql", "results"]

interface Open {
  kind: "table" | "snippet" | "report"
  title: string
  dataset: string
  sql: string[] | null
  where: { col: number; value: Cell }[]
  order: { col: number; desc: boolean } | null
  chart: boolean
}

type Change =
  | { type: "update"; table: string; id: string; col: number; old: Cell; next: Cell }
  | { type: "delete"; table: string; id: string }
  | { type: "insert"; table: string; id: string; cells: Cell[] }

function openTable(name: string): Open {
  return { kind: "table", title: name, dataset: name, sql: null, where: [], order: null, chart: false }
}

const S = {
  focus: "schema" as PanelId,
  lastSide: "schema" as PanelId,
  lastMain: "results" as PanelId,
  zoom: false,
  profile: 0,
  cursors: { profiles: 0, schema: 3, queries: 1, changes: 0 } as Record<string, number>,
  tops: { profiles: 0, schema: 0, queries: 0, changes: 0 } as Record<string, number>,
  collapsed: new Set<string>(["audit"]),
  open: openTable("orders"),
  jumps: [] as Open[],
  tab: "Results" as Tab,
  row: 0,
  col: 0,
  top: 0,
  left: 0,
  checked: new Set<string>(),
  sqlLine: 0,
  sqlInsert: false,
  editing: null as string | null,
  changes: [] as Change[],
  redo: [] as Change[],
  inserted: 0,
  pending: "",
  count: "",
  cmd: null as string | null,
  help: false,
  review: false,
  toast: "",
  toastStyle: "muted" as "muted" | "green" | "red" | "yellow",
}

const rects: Partial<Record<PanelId, Rect>> = {}
const grid = { x: 0, y: 0, rows: 0, columns: [] as { col: number; x: number; width: number }[] }
const listTop: Partial<Record<PanelId, { y: number; rows: number }>> = {}
let quit: () => void = () => {}

function setQuit(handler: () => void) {
  quit = handler
}

function toast(message: string, style: typeof S.toastStyle = "muted") {
  S.toast = message
  S.toastStyle = style
}

// ───────────────────────────────────────────────────────────── derived data

function readOnly() {
  return profiles[S.profile]?.readOnly === true
}

function cols(): Col[] {
  return datasets[S.open.dataset]?.cols ?? []
}

interface ViewRow {
  id: string
  cells: Cell[]
  flag: "" | "new" | "del"
  edited: Set<number>
}

function viewRows(): ViewRow[] {
  const data = datasets[S.open.dataset]
  if (!data) {
    return []
  }
  const table = data.name
  const rows: ViewRow[] = data.rows.map((cells) => ({ id: cells[0] ?? "", cells: [...cells], flag: "", edited: new Set() }))
  const added: ViewRow[] = []
  for (const change of S.changes) {
    if (change.table !== table) {
      continue
    }
    if (change.type === "insert") {
      added.unshift({ id: change.id, cells: [...change.cells], flag: "new", edited: new Set() })
      continue
    }
    const row = rows.find((item) => item.id === change.id) ?? added.find((item) => item.id === change.id)
    if (!row) {
      continue
    }
    if (change.type === "delete") {
      row.flag = "del"
    } else {
      row.cells[change.col] = change.next
      row.edited.add(change.col)
    }
  }
  let out = rows.filter((row) => S.open.where.every((filter) => row.cells[filter.col] === filter.value))
  const order = S.open.order
  if (order) {
    const numeric = ["int", "num"].includes(data.cols[order.col]?.kind ?? "")
    out = [...out].sort((a, b) => {
      const left = a.cells[order.col] ?? ""
      const right = b.cells[order.col] ?? ""
      const cmp = numeric ? Number(left) - Number(right) : left < right ? -1 : left > right ? 1 : 0
      return order.desc ? -cmp : cmp
    })
  }
  return [...added, ...out]
}

function quote(col: Col | undefined, value: Cell) {
  if (value === null) {
    return "NULL"
  }
  return col && ["int", "num", "bool"].includes(col.kind) ? value : `'${value.replaceAll("'", "''")}'`
}

function sqlLines(): string[] {
  if (S.open.sql) {
    return S.open.sql
  }
  const data = datasets[S.open.dataset]
  const lines = ["SELECT *", `FROM ${data?.schema ?? "public"}.${S.open.dataset}`]
  S.open.where.forEach((filter, index) => {
    const col = data?.cols[filter.col]
    const test = filter.value === null ? `${col?.name} IS NULL` : `${col?.name} = ${quote(col, filter.value)}`
    lines.push(index === 0 ? `WHERE ${test}` : `  AND ${test}`)
  })
  if (S.open.order) {
    lines.push(`ORDER BY ${data?.cols[S.open.order.col]?.name}${S.open.order.desc ? " DESC" : ""}`)
  }
  lines[lines.length - 1] += ";"
  return lines
}

function changeSql(change: Change): string {
  const data = datasets[change.table]
  const pk = data?.cols[0]?.name ?? "id"
  if (change.type === "delete") {
    return `DELETE FROM ${data?.schema}.${change.table} WHERE ${pk} = ${change.id};`
  }
  if (change.type === "insert") {
    const names = data?.cols.slice(1).map((col) => col.name).join(", ")
    const values = change.cells.slice(1).map((cell, index) => quote(data?.cols[index + 1], cell)).join(", ")
    return `INSERT INTO ${data?.schema}.${change.table} (${names}) VALUES (${values});`
  }
  const col = data?.cols[change.col]
  const was = change.old === null ? `${col?.name} IS NULL` : `${col?.name} = ${quote(col, change.old)}`
  return `UPDATE ${data?.schema}.${change.table} SET ${col?.name} = ${quote(col, change.next)} WHERE ${pk} = ${change.id} AND ${was};`
}

function changeLabel(change: Change): { mark: string; label: string; color: Color } {
  if (change.type === "delete") {
    return { mark: "-", label: `${change.table} #${change.id}`, color: C.red }
  }
  if (change.type === "insert") {
    return { mark: "+", label: `${change.table} (new row)`, color: C.green }
  }
  const col = datasets[change.table]?.cols[change.col]?.name
  return { mark: "~", label: `${change.table} #${change.id} ${col}`, color: C.yellow }
}

function visibleSchema() {
  return schemaNodes.filter((node) => node.depth === 0 || !S.collapsed.has(node.group ?? ""))
}

function tabs(): Tab[] {
  if (S.open.kind === "table") {
    return ["Results", "Structure", "Chart", "Explain", "Relations"]
  }
  return ["Results", "Chart", "Explain"]
}

// ───────────────────────────────────────────────────────────── drawing helpers

function panel(frame: Frame, rect: Rect, id: PanelId, title: string): Rect {
  rects[id] = rect
  const focused = S.focus === id
  const color = focused ? C.focus : C.border
  const inner = drawBox(frame.cells, rect, {
    border: "rounded",
    style: frame.styles.style({ bg: C.bg, fg: color }),
  })
  const index = panelOrder.indexOf(id) + 1
  put(frame, rect.x + 2, rect.y, ` ${index} `, { fg: focused ? C.focus : C.muted, bold: focused }, rect)
  put(frame, rect.x + 5, rect.y, `${title} `, { fg: focused ? C.fg : C.muted, bold: focused }, rect)
  return { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: inner.rows }
}

function footer(frame: Frame, rect: Rect, value: string) {
  const label = ` ${truncate(value, Math.max(0, rect.columns - 6))} `
  put(frame, rect.x + rect.columns - widthOf(label) - 2, rect.y + rect.rows - 1, label, { fg: C.muted }, rect)
}

function list(
  frame: Frame,
  inner: Rect,
  id: PanelId,
  count: number,
  draw: (index: number, y: number, active: boolean, bg: Color) => void,
) {
  listTop[id] = { y: inner.y, rows: inner.rows }
  const cursor = Math.max(0, Math.min(S.cursors[id] ?? 0, count - 1))
  S.cursors[id] = cursor
  let top = S.tops[id] ?? 0
  if (cursor < top) {
    top = cursor
  }
  if (cursor >= top + inner.rows) {
    top = cursor - inner.rows + 1
  }
  top = Math.max(0, Math.min(top, Math.max(0, count - inner.rows)))
  S.tops[id] = top
  for (let line = 0; line < inner.rows && top + line < count; line++) {
    const index = top + line
    const active = index === cursor
    const bg = active ? (S.focus === id ? C.cursorBg : C.rowBg) : C.bg
    if (active) {
      paint(frame, { x: inner.x, y: inner.y + line, columns: inner.columns, rows: 1 }, { bg })
    }
    draw(index, inner.y + line, active, bg)
  }
}

// ───────────────────────────────────────────────────────────── sidebar panels

function drawProfiles(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "profiles", "Profiles")
  list(frame, inner, "profiles", profiles.length, (index, y, active, bg) => {
    const profile = profiles[index]
    if (!profile) {
      return
    }
    const connected = index === S.profile
    const lit = active && S.focus === "profiles"
    put(frame, inner.x, y, connected ? "●" : "○", { fg: connected ? C.green : C.muted }, inner, bg)
    const badge = `${profile.readOnly ? "RO " : ""}${profile.scope}`
    const room = inner.columns - 3 - widthOf(badge)
    put(frame, inner.x + 2, y, fit(profile.name, room), { fg: lit ? C.cursorFg : C.fg, bold: connected }, inner, bg)
    const x = inner.x + inner.columns - widthOf(badge)
    if (profile.readOnly) {
      put(frame, x, y, "RO", { fg: C.yellow, bold: true }, inner, bg)
    }
    put(frame, x + (profile.readOnly ? 3 : 0), y, profile.scope, { fg: lit ? C.fg : C.muted }, inner, bg)
  })
}

function drawSchema(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "schema", "Schema")
  const nodes = visibleSchema()
  list(frame, inner, "schema", nodes.length, (index, y, active, bg) => {
    const node = nodes[index]
    if (!node) {
      return
    }
    const lit = active && S.focus === "schema"
    const indent = node.depth * 2
    if (node.kind === "schema") {
      const mark = S.collapsed.has(node.group ?? "") ? "▸" : "▾"
      put(frame, inner.x, y, `${mark} ${node.label}`, { fg: lit ? C.cursorFg : C.fg, bold: true }, inner, bg)
      return
    }
    const openNow = S.open.kind === "table" && S.open.dataset === node.table && node.group === "public"
    const count = node.count ?? ""
    const room = inner.columns - indent - widthOf(count) - 1
    const color = lit ? C.cursorFg : openNow ? C.focus : node.kind === "view" ? C.purple : C.fg
    put(frame, inner.x + indent, y, fit(node.label, room), { fg: color, bold: openNow }, inner, bg)
    put(frame, inner.x + inner.columns - widthOf(count), y, count, { fg: lit ? C.fg : C.muted }, inner, bg)
  })
}

function drawQueries(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "queries", "Queries & reports")
  list(frame, inner, "queries", queryNodes.length, (index, y, active, bg) => {
    const node = queryNodes[index]
    if (!node) {
      return
    }
    const lit = active && S.focus === "queries"
    if (node.kind === "header") {
      put(frame, inner.x, y, fit(node.label, inner.columns), { fg: lit ? C.fg : C.muted, italic: true }, inner, bg)
      return
    }
    const report = node.kind === "report"
    const openNow = S.open.kind !== "table" && S.open.title === node.label
    put(frame, inner.x + 1, y, report ? "▦" : "◇", { fg: report ? C.purple : C.cyan }, inner, bg)
    put(frame, inner.x + 3, y, fit(node.label, inner.columns - 3), { fg: lit ? C.cursorFg : openNow ? C.focus : C.fg, bold: openNow }, inner, bg)
  })
}

function drawChanges(frame: Frame, rect: Rect) {
  const title = S.changes.length ? `Changes (${S.changes.length})` : "Changes"
  const inner = panel(frame, rect, "changes", title)
  if (S.changes.length === 0) {
    listTop.changes = { y: inner.y, rows: inner.rows }
    put(frame, inner.x, inner.y, fit("Nothing queued", inner.columns), { fg: C.muted }, inner)
    return
  }
  list(frame, inner, "changes", S.changes.length, (index, y, active, bg) => {
    const change = S.changes[index]
    if (!change) {
      return
    }
    const item = changeLabel(change)
    const lit = active && S.focus === "changes"
    put(frame, inner.x, y, item.mark, { fg: item.color, bold: true }, inner, bg)
    put(frame, inner.x + 2, y, fit(item.label, inner.columns - 2), { fg: lit ? C.cursorFg : C.fg }, inner, bg)
  })
}

// ───────────────────────────────────────────────────────────── SQL editor

const keywords = new Set(
  "SELECT FROM WHERE AND OR ORDER BY GROUP LIMIT AS IN IS NULL NOT DESC ASC JOIN ON LEFT INNER HAVING".split(" "),
)

function drawSqlLine(frame: Frame, x: number, y: number, line: string, clip: Rect, bg: Color) {
  let at = x
  for (const match of line.matchAll(/--.*$|'[^']*'|\d+(?:\.\d+)?|[A-Za-z_][A-Za-z_0-9]*|\s+|./g)) {
    const token = match[0]
    let style: StyleInput = { fg: C.fg }
    if (token.startsWith("--")) {
      style = { fg: C.muted, italic: true }
    } else if (token.startsWith("'")) {
      style = { fg: C.green }
    } else if (/^\d/.test(token)) {
      style = { fg: C.yellow }
    } else if (keywords.has(token.toUpperCase())) {
      style = { fg: C.purple, bold: true }
    } else if (/^[a-z_]+$/.test(token) && line[(match.index ?? 0) + token.length] === "(") {
      style = { fg: C.cyan }
    }
    at = put(frame, at, y, token, style, clip, bg)
  }
}

function drawSql(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "sql", `SQL · ${S.open.title}`)
  const lines = sqlLines()
  S.sqlLine = Math.max(0, Math.min(S.sqlLine, lines.length - 1))
  const top = Math.max(0, Math.min(S.sqlLine - inner.rows + 1, lines.length - inner.rows))
  for (let row = 0; row < inner.rows && top + row < lines.length; row++) {
    const index = top + row
    const current = index === S.sqlLine
    const y = inner.y + row
    const bg = current && S.focus === "sql" ? C.rowBg : C.bg
    if (bg !== C.bg) {
      paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, { bg })
    }
    const number = current ? String(index + 1).padEnd(3) : String(Math.abs(index - S.sqlLine)).padStart(3)
    put(frame, inner.x, y, number, { fg: current ? C.yellow : C.faint, bold: current }, inner, bg)
    drawSqlLine(frame, inner.x + 4, y, lines[index] ?? "", inner, bg)
  }
  if (S.focus === "sql") {
    frame.cursor = { x: inner.x + 4, y: inner.y + S.sqlLine - top, shape: S.sqlInsert ? "bar" : "block" }
  }
  footer(frame, rect, S.open.sql ? "saved snippet" : "generated from the table · edit to filter or sort")
}

// ───────────────────────────────────────────────────────────── results tabs

function cellText(col: Col | undefined, value: Cell) {
  if (value === null) {
    return "NULL"
  }
  if (col?.kind === "bool") {
    return value === "true" ? "✓ true" : "✗ false"
  }
  return value
}

function drawGrid(frame: Frame, inner: Rect, outer: Rect) {
  const columns = cols()
  const rows = viewRows()
  const body: Rect = { x: inner.x, y: inner.y + 1, columns: inner.columns, rows: inner.rows - 1 }
  S.row = Math.max(0, Math.min(S.row, rows.length - 1))
  S.col = Math.max(0, Math.min(S.col, columns.length - 1))
  if (S.row < S.top) {
    S.top = S.row
  }
  if (S.row >= S.top + body.rows) {
    S.top = S.row - body.rows + 1
  }
  S.top = Math.max(0, Math.min(S.top, Math.max(0, rows.length - body.rows)))

  const widths = columns.map((col, index) => {
    let width = widthOf(col.name) + (col.pk || col.fk ? 3 : 0) + 2
    for (const row of rows.slice(S.top, S.top + body.rows)) {
      width = Math.max(width, widthOf(cellText(col, row.cells[index] ?? null)) + (col.fk ? 2 : 0))
    }
    return Math.min(width, 28)
  })
  const lead = 4
  const room = inner.columns - lead
  if (S.col < S.left) {
    S.left = S.col
  }
  for (;;) {
    let used = 0
    for (let index = S.left; index <= S.col; index++) {
      used += (widths[index] ?? 0) + 2
    }
    if (used - 2 <= room || S.left >= S.col) {
      break
    }
    S.left++
  }

  grid.x = inner.x
  grid.y = body.y
  grid.rows = body.rows
  grid.columns = []
  let x = inner.x + lead
  for (let index = S.left; index < columns.length && x < inner.x + inner.columns; index++) {
    grid.columns.push({ col: index, x, width: widths[index] ?? 0 })
    x += (widths[index] ?? 0) + 2
  }

  put(frame, inner.x + 2, inner.y, rows.length > 0 && rows.every((row) => S.checked.has(row.id)) ? "◼" : "◻", { fg: C.muted }, inner)
  for (const column of grid.columns) {
    const col = columns[column.col]
    if (!col) {
      continue
    }
    const sorted = S.open.order?.col === column.col ? (S.open.order.desc ? " ▼" : " ▲") : ""
    const key = col.pk ? " pk" : col.fk ? " fk" : ""
    const active = column.col === S.col && S.focus === "results"
    const right = ["int", "num"].includes(col.kind)
    const label = fit(`${col.name}${sorted}`, column.width - widthOf(key), false)
    if (right) {
      const whole = fit(`${col.name}${key}${sorted}`, column.width, true)
      put(frame, column.x, inner.y, whole, { fg: active ? C.focus : C.fg, bold: true }, inner)
    } else {
      const end = put(frame, column.x, inner.y, truncate(`${col.name}${sorted}`, column.width), { fg: active ? C.focus : C.fg, bold: true }, inner)
      put(frame, end, inner.y, key, { fg: C.muted }, inner)
    }
    void label
  }

  for (let line = 0; line < body.rows && S.top + line < rows.length; line++) {
    const row = rows[S.top + line]
    if (!row) {
      continue
    }
    const y = body.y + line
    const current = S.top + line === S.row
    const checked = S.checked.has(row.id)
    const bg = current || checked ? C.rowBg : C.bg
    if (bg !== C.bg) {
      paint(frame, { x: inner.x, y, columns: inner.columns, rows: 1 }, { bg })
    }
    const mark = row.flag === "new" ? "+" : row.flag === "del" ? "-" : row.edited.size ? "~" : " "
    const markColor = row.flag === "new" ? C.green : row.flag === "del" ? C.red : C.yellow
    put(frame, inner.x, y, mark, { fg: markColor, bold: true }, inner, bg)
    put(frame, inner.x + 2, y, checked ? "◼" : "◻", { fg: checked ? C.focus : C.faint }, inner, bg)
    for (const column of grid.columns) {
      const col = columns[column.col]
      const value = row.cells[column.col] ?? null
      const onCell = current && column.col === S.col && S.focus === "results"
      const cellBg = onCell ? C.cursorBg : bg
      let style: StyleInput = { fg: C.fg }
      if (value === null) {
        style = { fg: C.muted, italic: true }
      } else if (col?.kind === "json" || col?.kind === "array") {
        style = { fg: C.cyan }
      } else if (col?.kind === "enum") {
        style = { fg: C.purple }
      } else if (col?.kind === "bool") {
        style = { fg: value === "true" ? C.green : C.muted }
      }
      if (row.flag === "new") {
        style = { fg: C.green }
      }
      if (row.edited.has(column.col)) {
        style = { fg: C.yellow, bold: true }
      }
      if (row.flag === "del") {
        style = { fg: C.red, strikethrough: true }
      }
      if (onCell) {
        style = { ...style, fg: C.cursorFg }
      }
      const right = col ? ["int", "num"].includes(col.kind) : false
      if (onCell && S.editing !== null) {
        const shown = fit(S.editing, column.width)
        put(frame, column.x, y, shown, { fg: C.fg, underline: true }, inner, C.overlay)
        frame.cursor = { x: Math.min(column.x + widthOf(S.editing), column.x + column.width - 1), y, shape: "bar" }
        continue
      }
      const arrow = col?.fk && value ? " →" : ""
      const shown = fit(cellText(col, value), column.width - widthOf(arrow), right)
      const end = put(frame, column.x, y, shown, style, inner, cellBg)
      if (arrow) {
        put(frame, end, y, arrow, { fg: onCell ? C.cursorFg : C.muted }, inner, cellBg)
      }
    }
  }

  const col = columns[S.col]
  const estimate = S.open.where.length || S.open.kind !== "table" ? String(rows.length) : (datasets[S.open.dataset]?.estimate ?? "")
  const picked = S.checked.size ? `${S.checked.size} selected · ` : ""
  footer(frame, outer, `${picked}row ${rows.length ? S.row + 1 : 0} of ${estimate} · ${col?.name} ${col?.type}${col?.nullable ? "" : " NOT NULL"} · 42 ms`)
}

function drawStructure(frame: Frame, inner: Rect) {
  const data = datasets[S.open.dataset]
  if (!data) {
    return
  }
  let y = inner.y
  put(frame, inner.x, y++, fit("Column", 18) + fit("Type", 18) + fit("Null", 6) + "Key", { fg: C.muted, bold: true }, inner)
  for (const col of data.cols) {
    put(frame, inner.x, y, fit(col.name, 18), { fg: C.fg, bold: col.pk }, inner)
    put(frame, inner.x + 18, y, fit(col.type, 18), { fg: C.cyan }, inner)
    put(frame, inner.x + 36, y, fit(col.nullable ? "yes" : "no", 6), { fg: C.muted }, inner)
    put(frame, inner.x + 42, y, col.pk ? "PRIMARY KEY" : col.fk ? `→ ${col.fk}.id` : "", { fg: col.pk ? C.yellow : C.focus }, inner)
    y++
  }
  y++
  put(frame, inner.x, y++, "Indexes", { fg: C.muted, bold: true }, inner)
  for (const index of data.indexes) {
    put(frame, inner.x, y++, index, { fg: C.fg }, inner)
  }
  if (data.indexes.length === 0) {
    put(frame, inner.x, y++, "none (this is a view)", { fg: C.muted }, inner)
  }
}

function drawBars(frame: Frame, area: Rect, labels: string[], values: number[], color: Color) {
  const max = Math.max(...values, 1)
  const axis = widthOf(String(max)) + 1
  const plot: Rect = { x: area.x + axis, y: area.y, columns: area.columns - axis, rows: area.rows - 1 }
  if (plot.rows < 2 || plot.columns < values.length * 2) {
    return
  }
  const slot = Math.floor(plot.columns / values.length)
  const bar = Math.max(1, Math.min(6, slot - 1))
  plot.x += Math.floor((plot.columns - slot * values.length) / 2)
  put(frame, area.x, plot.y, fit(String(max), axis - 1, true), { fg: C.muted }, area)
  put(frame, area.x, plot.y + plot.rows - 1, fit("0", axis - 1, true), { fg: C.muted }, area)
  const blocks = " ▁▂▃▄▅▆▇█"
  values.forEach((value, index) => {
    const eighths = Math.round((value / max) * plot.rows * 8)
    const x = plot.x + index * slot + Math.floor((slot - bar) / 2)
    for (let row = 0; row < plot.rows; row++) {
      const fill = Math.max(0, Math.min(8, eighths - row * 8))
      if (fill > 0) {
        put(frame, x, plot.y + plot.rows - 1 - row, (blocks[fill] ?? "█").repeat(bar), { fg: color }, area)
      }
    }
    put(frame, plot.x + index * slot, area.y + area.rows - 1, fit(labels[index] ?? "", slot), { fg: C.muted }, area)
  })
}

function drawChartTab(frame: Frame, inner: Rect) {
  if (!S.open.chart && S.open.dataset !== "v_monthly_revenue") {
    put(frame, inner.x, inner.y, "No chart saved for this query.", { fg: C.muted }, inner)
    put(frame, inner.x, inner.y + 2, "A chart is a small block next to the SQL in the snippet file:", { fg: C.fg }, inner)
    put(frame, inner.x + 2, inner.y + 4, "-- @chart bar x=month y=revenue", { fg: C.green }, inner)
    put(frame, inner.x, inner.y + 6, "Press c here to pick a chart type and columns (not in this prototype).", { fg: C.muted }, inner)
    return
  }
  put(frame, inner.x, inner.y, "bar", { fg: C.focus, bold: true }, inner)
  put(frame, inner.x + 4, inner.y, "x = month · y = revenue (EUR)", { fg: C.muted }, inner)
  drawBars(
    frame,
    { x: inner.x, y: inner.y + 2, columns: inner.columns, rows: inner.rows - 2 },
    revenueByMonth.map((row) => row.month),
    revenueByMonth.map((row) => row.revenue),
    C.focus,
  )
}

function drawExplain(frame: Frame, inner: Rect) {
  const nodes = [
    { depth: 0, label: "Sort", detail: "created_at DESC", ms: 41.8, rows: "1,204" },
    { depth: 1, label: "Hash Join", detail: "orders.customer_id = customers.id", ms: 36.2, rows: "1,204" },
    { depth: 2, label: "Seq Scan on orders", detail: "filter: status = 'paid'", ms: 29.4, rows: "1,204 (est. 310)" },
    { depth: 2, label: "Hash → Index Scan on customers", detail: "customers_pkey", ms: 2.1, rows: "24" },
  ]
  put(frame, inner.x, inner.y, "EXPLAIN ANALYZE", { fg: C.muted, bold: true }, inner)
  put(frame, inner.x + 17, inner.y, "41.8 ms total · slowest node highlighted", { fg: C.muted }, inner)
  const barWidth = Math.max(8, Math.min(24, Math.floor(inner.columns / 4)))
  nodes.forEach((node, index) => {
    const y = inner.y + 2 + index * 2
    const slow = index === 2
    const branch = node.depth === 0 ? "" : `${"  ".repeat(node.depth - 1)}└─ `
    const labelRoom = inner.columns - barWidth - 12
    put(frame, inner.x, y, fit(`${branch}${node.label}`, labelRoom), { fg: slow ? C.red : C.fg, bold: true }, inner)
    const filled = Math.round((node.ms / 41.8) * barWidth)
    put(frame, inner.x + labelRoom + 1, y, "█".repeat(filled), { fg: slow ? C.red : C.focus }, inner)
    put(frame, inner.x + labelRoom + 1 + filled, y, "░".repeat(barWidth - filled), { fg: C.faint }, inner)
    put(frame, inner.x + labelRoom + barWidth + 2, y, fit(`${node.ms.toFixed(1)} ms`, 9, true), { fg: slow ? C.red : C.muted }, inner)
    put(frame, inner.x + widthOf(branch), y + 1, truncate(`${node.detail} · rows ${node.rows}`, inner.columns - widthOf(branch)), { fg: C.muted }, inner)
  })
}

function tableBox(frame: Frame, rect: Rect, name: string, lines: { label: string; mark: string }[], focused: boolean, clip: Rect) {
  if (rect.x < clip.x || rect.x + rect.columns > clip.x + clip.columns || rect.y + rect.rows > clip.y + clip.rows) {
    return
  }
  const inner = drawBox(frame.cells, rect, {
    border: focused ? "heavy" : "single",
    style: frame.styles.style({ bg: C.bg, fg: focused ? C.focus : C.border }),
  })
  put(frame, rect.x + 2, rect.y, ` ${name} `, { fg: focused ? C.focus : C.fg, bold: true }, rect)
  lines.forEach((line, index) => {
    put(frame, inner.x + 1, inner.y + index, fit(line.label, inner.columns - 5), { fg: C.fg }, inner)
    put(frame, inner.x + inner.columns - 3, inner.y + index, line.mark, { fg: line.mark === "pk" ? C.yellow : C.focus }, inner)
  })
}

function drawRelations(frame: Frame, inner: Rect) {
  const data = datasets[S.open.dataset]
  if (!data) {
    return
  }
  put(frame, inner.x, inner.y, "depth 1", { fg: C.focus, bold: true }, inner)
  put(frame, inner.x + 8, inner.y, "references ◀ this table ◀ referenced by", { fg: C.muted }, inner)
  const outgoing = data.cols.filter((col) => col.fk).map((col) => col.fk as string)
  const incoming = data.referencedBy
  const width = Math.max(16, Math.min(26, Math.floor((inner.columns - 12) / 3)))
  const gap = Math.max(4, Math.floor((inner.columns - width * 3) / 2))
  const lines = data.cols.slice(0, Math.max(3, inner.rows - 6)).map((col) => ({ label: col.name, mark: col.pk ? "pk" : col.fk ? "fk" : "" }))
  const mid: Rect = { x: inner.x + width + gap, y: inner.y + 2, columns: width, rows: lines.length + 2 }
  tableBox(frame, mid, data.name, lines, true, inner)
  const side = (names: string[], x: number, left: boolean) => {
    names.forEach((name, index) => {
      const other = datasets[name]
      const rect: Rect = { x, y: inner.y + 2 + index * 5, columns: width, rows: 4 }
      const link = left ? { label: "id", mark: "pk" } : { label: `${data.name.replace(/s$/, "")}_id`, mark: "fk" }
      tableBox(frame, rect, name, [link, { label: `… ${(other?.cols.length ?? 2) - 1} more`, mark: "" }], false, inner)
      const y = rect.y + 1
      const from = left ? x + width : mid.x + width
      const to = left ? mid.x : x
      if (y < inner.y + inner.rows) {
        put(frame, from, y, `◀${"─".repeat(Math.max(0, to - from - 1))}`, { fg: C.muted }, inner)
      }
    })
  }
  side(outgoing, inner.x, true)
  side(incoming, mid.x + width + gap, false)
  if (outgoing.length + incoming.length === 0) {
    put(frame, inner.x, mid.y + mid.rows + 1, "No foreign keys in or out.", { fg: C.muted }, inner)
  }
}

function drawResults(frame: Frame, rect: Rect) {
  const inner = panel(frame, rect, "results", "")
  let x = rect.x + 5
  for (const tab of tabs()) {
    const active = tab === S.tab
    x = put(frame, x, rect.y, ` ${tab} `, active ? { fg: C.bg, bold: true } : { fg: C.muted }, rect, active ? (S.focus === "results" ? C.focus : C.muted) : C.bg)
  }
  const body = inner
  if (S.tab === "Results") {
    drawGrid(frame, body, rect)
  } else if (S.tab === "Structure") {
    drawStructure(frame, body)
  } else if (S.tab === "Chart") {
    drawChartTab(frame, body)
  } else if (S.tab === "Explain") {
    drawExplain(frame, body)
  } else {
    drawRelations(frame, body)
  }
}

// ───────────────────────────────────────────────────────────── report (dashboard)

const lineChart = createChart()

function drawReport(frame: Frame, rect: Rect) {
  rects.sql = undefined
  const inner = panel(frame, rect, "results", `Report · ${S.open.title}`)
  const body = inner
  const [tiles, , charts] = split(body, "rows", [4, 1, -1])
  const stats = [
    { label: "Revenue this month", value: "€ 88,412", delta: "+24% vs Nov", color: C.green },
    { label: "Orders this month", value: "1,204", delta: "+11% vs Nov", color: C.green },
    { label: "Refund rate", value: "3.1%", delta: "+0.4 pt", color: C.red },
  ]
  const tileRects = split(tiles, "columns", [-1, -1, -1], 2)
  stats.forEach((stat, index) => {
    const tile = tileRects[index]
    if (!tile) {
      return
    }
    const box = drawBox(frame.cells, tile, { border: "single", style: frame.styles.style({ bg: C.bg, fg: C.border }) })
    put(frame, tile.x + 2, tile.y, ` ${truncate(stat.label, tile.columns - 6)} `, { fg: C.muted }, tile)
    put(frame, box.x + 1, box.y, stat.value, { fg: C.fg, bold: true }, box)
    put(frame, box.x + 1, box.y + 1, stat.delta, { fg: stat.color }, box)
  })
  const [left, right] = split(charts, "columns", [-1, -1], 2)
  const leftBox = drawBox(frame.cells, left, { border: "single", style: frame.styles.style({ bg: C.bg, fg: C.border }) })
  put(frame, left.x + 2, left.y, ` ${truncate("Revenue by month · bar · revenue-by-month.sql", left.columns - 6)} `, { fg: C.muted }, left)
  drawBars(
    frame,
    { x: leftBox.x + 1, y: leftBox.y, columns: leftBox.columns - 2, rows: leftBox.rows },
    revenueByMonth.map((row) => row.month.slice(0, 1)),
    revenueByMonth.map((row) => row.revenue),
    C.focus,
  )
  const rightBox = drawBox(frame.cells, right, { border: "single", style: frame.styles.style({ bg: C.bg, fg: C.border }) })
  put(frame, right.x + 2, right.y, ` ${truncate("Orders per day · line · inline SQL", right.columns - 6)} `, { fg: C.muted }, right)
  lineChart.draw(frame, { x: rightBox.x + 1, y: rightBox.y, columns: rightBox.columns - 2, rows: rightBox.rows }, {
    series: [{ values: ordersPerDay, style: { bg: C.bg, fg: C.cyan } }],
  })
  footer(frame, rect, "3 queries · refreshed 12 s ago · r refresh · Enter opens a block's query")
}

// ───────────────────────────────────────────────────────────── overlays and bars

const helpKeys: [string, string][] = [
  ["Tab / Shift+Tab", "next / previous panel"],
  ["Ctrl+h j k l", "panel to the left / down / up / right"],
  ["g1 … g6", "jump to a numbered panel"],
  ["+", "zoom the focused panel"],
  ["j k h l, 5j, gg, G", "move (counts work)"],
  ["Ctrl+d / Ctrl+u", "half a page down / up"],
  ["Enter", "open the table, query, report or profile"],
  ["[ ]", "previous / next tab of the results panel"],
  ["i or Enter (grid)", "edit the cell, Enter queues, Esc cancels"],
  ["o", "queue a new row"],
  ["dd", "queue a delete (selected rows, or this row)"],
  ["Space", "select the row"],
  ["u / Ctrl+r", "undo / redo a queued change"],
  ["f", "filter by this cell's value (rewrites the SQL)"],
  ["s", "sort by this column (rewrites the SQL)"],
  ["X", "clear filters and sort"],
  ["gd / Ctrl+o", "follow the foreign key / jump back"],
  ["y", "copy the cell"],
  ["a (Changes) or :w", "review the queued SQL and apply"],
  [": / ? / q", "command line / this help / quit"],
]

function overlay(frame: Frame, columns: number, rows: number, title: string): Rect {
  const rect = center(frame.rect, Math.min(columns, frame.rect.columns - 4), Math.min(rows, frame.rect.rows - 2))
  paint(frame, rect, { bg: C.overlay })
  const inner = drawBox(frame.cells, rect, { border: "rounded", style: frame.styles.style({ bg: C.overlay, fg: C.focus }) })
  put(frame, rect.x + 2, rect.y, ` ${title} `, { fg: C.fg, bold: true }, rect, C.overlay)
  return { x: inner.x + 1, y: inner.y, columns: inner.columns - 2, rows: inner.rows }
}

function drawHelp(frame: Frame) {
  const inner = overlay(frame, 70, helpKeys.length + 4, "Keys")
  helpKeys.forEach(([key, what], index) => {
    put(frame, inner.x, inner.y + 1 + index, fit(key, 21), { fg: C.focus, bold: true }, inner, C.overlay)
    put(frame, inner.x + 21, inner.y + 1 + index, truncate(what, inner.columns - 21), { fg: C.fg }, inner, C.overlay)
  })
}

function drawReview(frame: Frame) {
  const inner = overlay(frame, 96, S.changes.length + 8, `Review ${S.changes.length} queued change${S.changes.length === 1 ? "" : "s"}`)
  put(frame, inner.x, inner.y + 1, "BEGIN;", { fg: C.purple, bold: true }, inner, C.overlay)
  S.changes.forEach((change, index) => {
    const item = changeLabel(change)
    put(frame, inner.x, inner.y + 2 + index, item.mark, { fg: item.color, bold: true }, inner, C.overlay)
    put(frame, inner.x + 2, inner.y + 2 + index, truncate(changeSql(change), inner.columns - 2), { fg: C.fg }, inner, C.overlay)
  })
  put(frame, inner.x, inner.y + 2 + S.changes.length, "COMMIT;", { fg: C.purple, bold: true }, inner, C.overlay)
  put(frame, inner.x, inner.y + inner.rows - 1, "Enter apply in one transaction · D discard all · Esc keep editing", { fg: C.muted }, inner, C.overlay)
}

const hints: Record<PanelId, string> = {
  profiles: "Enter connect · n new profile (repo or user) · e edit · ? help",
  schema: "Enter open table · h l fold · / search · ? help",
  queries: "Enter open · n new snippet · R new report · ? help",
  changes: "a review and apply · u undo · Ctrl+r redo · D discard all · ? help",
  sql: "i insert · Enter run · 3j · gg=G format · Ctrl+e $EDITOR · ? help",
  results: "i edit · o new · dd delete · Space select · f filter · s sort · gd follow FK · [ ] tabs · ? help",
}

function drawBars2(frame: Frame, status: Rect, hint: Rect) {
  const mode = S.cmd !== null ? "COMMAND" : S.editing !== null || (S.focus === "sql" && S.sqlInsert) ? "INSERT" : "NORMAL"
  const modeBg = mode === "INSERT" ? C.green : mode === "COMMAND" ? C.yellow : C.focus
  let x = put(frame, status.x, status.y, ` ${mode} `, { fg: C.bg, bold: true }, status, modeBg)
  const profile = profiles[S.profile]
  x = put(frame, x + 1, status.y, profile?.name ?? "", { fg: C.fg, bold: true }, status)
  x = put(frame, x, status.y, ` › ${S.open.kind === "table" ? `public.${S.open.title}` : S.open.title}`, { fg: C.muted }, status)
  if (readOnly()) {
    x = put(frame, x + 2, status.y, " READ-ONLY ", { fg: C.bg, bold: true }, status, C.yellow)
  }
  if (S.changes.length) {
    x = put(frame, x + 2, status.y, `${S.changes.length} queued`, { fg: C.yellow, bold: true }, status)
  }
  const keysShown = `${S.count}${S.pending}`
  const right = `${keysShown ? `${keysShown}  ` : ""}${S.toast}`
  const color = S.toastStyle === "green" ? C.green : S.toastStyle === "red" ? C.red : S.toastStyle === "yellow" ? C.yellow : C.muted
  const room = status.x + status.columns - x - 2
  if (room > 4) {
    const shown = truncate(right, room)
    put(frame, status.x + status.columns - widthOf(shown), status.y, shown, { fg: color }, status)
  }
  if (S.cmd !== null) {
    put(frame, hint.x, hint.y, `:${S.cmd}`, { fg: C.fg }, hint)
    frame.cursor = { x: hint.x + 1 + widthOf(S.cmd), y: hint.y, shape: "bar" }
  } else {
    const line = S.open.kind === "report" && S.focus === "results" ? "j k move between blocks · Enter open its query · r refresh · e edit layout · ? help" : hints[S.focus]
    put(frame, hint.x, hint.y, truncate(line, hint.columns), { fg: C.muted }, hint)
  }
}

// ───────────────────────────────────────────────────────────── view

function view(frame: Frame) {
  frame.cursor = null
  paint(frame, frame.rect, { bg: C.bg, fg: C.fg })
  const [work, status, hint] = split(frame.rect, "rows", [-1, 1, 1])
  const report = S.open.kind === "report"
  if (report && S.focus === "sql") {
    S.focus = "results"
  }

  for (const id of panelOrder) {
    rects[id] = undefined
  }
  if (S.zoom) {
    drawPanel(frame, S.focus, work, report)
  } else {
    const sideWidth = work.columns >= 120 ? 34 : work.columns >= 96 ? 30 : 26
    const [side, main] = split(work, "columns", [sideWidth, -1])
    const sizes = work.rows >= 32
      ? [2 + profiles.length, -2, -1, -1]
      : sidePanels.map((id) => (id === S.lastSide ? -1 : 3))
    const sideRects = split(side, "rows", sizes)
    sidePanels.forEach((id, index) => {
      const rect = sideRects[index]
      if (rect) {
        drawPanel(frame, id, rect, report)
      }
    })
    if (report) {
      drawReport(frame, main)
    } else {
      const sqlRows = Math.max(5, Math.min(Math.max(sqlLines().length + 2, 8), Math.floor(main.rows * 0.4)))
      const [top, bottom] = split(main, "rows", [sqlRows, -1])
      drawSql(frame, top)
      drawResults(frame, bottom)
    }
  }
  drawBars2(frame, { ...status, x: status.x + 1, columns: status.columns - 2 }, { ...hint, x: hint.x + 1, columns: hint.columns - 2 })
  if (S.review) {
    drawReview(frame)
  }
  if (S.help) {
    drawHelp(frame)
  }
}

function drawPanel(frame: Frame, id: PanelId, rect: Rect, report: boolean) {
  if (id === "profiles") {
    drawProfiles(frame, rect)
  } else if (id === "schema") {
    drawSchema(frame, rect)
  } else if (id === "queries") {
    drawQueries(frame, rect)
  } else if (id === "changes") {
    drawChanges(frame, rect)
  } else if (id === "sql") {
    drawSql(frame, rect)
  } else if (report) {
    drawReport(frame, rect)
  } else {
    drawResults(frame, rect)
  }
}

// ───────────────────────────────────────────────────────────── actions

function focus(id: PanelId) {
  if (id === "sql" && S.open.kind === "report") {
    id = "results"
  }
  S.focus = id
  if (sidePanels.includes(id)) {
    S.lastSide = id
  } else {
    S.lastMain = id
  }
  S.editing = null
}

function show(next: Open, remember = false) {
  if (remember) {
    S.jumps.push(S.open)
  }
  S.open = next
  S.row = 0
  S.col = 0
  S.top = 0
  S.left = 0
  S.sqlLine = 0
  S.checked.clear()
  S.tab = next.kind === "snippet" && next.chart ? "Chart" : "Results"
}

function queue(change: Change) {
  S.changes.push(change)
  S.redo = []
}

function guardWrite() {
  if (readOnly()) {
    toast("This profile is read-only: editing is disabled", "yellow")
    return false
  }
  if (datasets[S.open.dataset]?.view || S.open.sql?.some((line) => line.includes("GROUP BY"))) {
    toast("Not editable: the result has no primary key", "yellow")
    return false
  }
  if (S.tab !== "Results") {
    return false
  }
  return true
}

function moveList(id: PanelId, delta: number, count: number) {
  S.cursors[id] = Math.max(0, Math.min((S.cursors[id] ?? 0) + delta, count - 1))
}

function listCount(id: PanelId) {
  return id === "profiles" ? profiles.length : id === "schema" ? visibleSchema().length : id === "queries" ? queryNodes.length : S.changes.length
}

function activate(id: PanelId) {
  if (id === "profiles") {
    S.profile = S.cursors.profiles ?? 0
    const profile = profiles[S.profile]
    toast(`Connected to ${profile?.target}${profile?.readOnly ? " (read-only)" : ""}`, "green")
    return
  }
  if (id === "schema") {
    const node = visibleSchema()[S.cursors.schema ?? 0]
    if (!node) {
      return
    }
    if (node.kind === "schema") {
      const group = node.group ?? ""
      if (S.collapsed.has(group)) {
        S.collapsed.delete(group)
      } else {
        S.collapsed.add(group)
      }
      return
    }
    show(openTable(node.table ?? "orders"))
    focus("results")
    return
  }
  if (id === "queries") {
    const node = queryNodes[S.cursors.queries ?? 0]
    if (!node || node.kind === "header") {
      return
    }
    if (node.kind === "report") {
      show({ kind: "report", title: node.label, dataset: "v_monthly_revenue", sql: null, where: [], order: null, chart: true })
      focus("results")
      return
    }
    const snippet = snippets[node.id ?? ""]
    if (snippet) {
      const where = node.id === "pending" ? [{ col: 2, value: "pending" }] : []
      show({ kind: "snippet", title: node.label, dataset: snippet.dataset, sql: snippet.sql, where, order: null, chart: snippet.chart })
      focus("results")
    }
    return
  }
  if (id === "changes" && S.changes.length) {
    S.review = true
  }
}

function applyChanges() {
  for (const change of S.changes) {
    const data = datasets[change.table]
    if (!data) {
      continue
    }
    if (change.type === "insert") {
      const next = String(Math.max(...data.rows.map((row) => Number(row[0]))) + 1)
      data.rows.unshift([next, ...change.cells.slice(1)])
    } else if (change.type === "delete") {
      data.rows = data.rows.filter((row) => row[0] !== change.id)
    } else {
      const row = data.rows.find((item) => item[0] === change.id)
      if (row) {
        row[change.col] = change.next
      }
    }
  }
  toast(`Applied ${S.changes.length} change${S.changes.length === 1 ? "" : "s"} in one transaction`, "green")
  S.changes = []
  S.redo = []
  S.checked.clear()
  S.review = false
}

function undo() {
  const change = S.changes.pop()
  if (!change) {
    toast("Nothing to undo")
    return
  }
  S.redo.push(change)
  toast(`Undid: ${changeLabel(change).label}`)
}

function redo() {
  const change = S.redo.pop()
  if (!change) {
    toast("Nothing to redo")
    return
  }
  S.changes.push(change)
  toast(`Redid: ${changeLabel(change).label}`)
}

function spatial(direction: "h" | "j" | "k" | "l") {
  const side = sidePanels.indexOf(S.focus)
  if (side >= 0) {
    if (direction === "l") {
      focus(S.lastMain)
    } else if (direction === "j") {
      focus(sidePanels[Math.min(side + 1, sidePanels.length - 1)] ?? S.focus)
    } else if (direction === "k") {
      focus(sidePanels[Math.max(side - 1, 0)] ?? S.focus)
    }
    return
  }
  if (direction === "h") {
    focus(S.lastSide)
  } else if (direction === "j" && S.focus === "sql") {
    focus("results")
  } else if (direction === "k" && S.focus === "results") {
    focus("sql")
  }
}

function cycle(step: number) {
  const order = panelOrder.filter((id) => !(id === "sql" && S.open.kind === "report"))
  const at = order.indexOf(S.focus)
  focus(order[(at + step + order.length) % order.length] ?? S.focus)
}

function command(line: string) {
  const name = line.trim()
  if (name === "q" || name === "quit") {
    quit()
  } else if (name === "w" || name === "apply") {
    if (S.changes.length) {
      S.review = true
    } else {
      toast("Nothing queued")
    }
  } else if (name === "help") {
    S.help = true
  } else if (name.startsWith("where ")) {
    toast("The prototype only rewrites the SQL through f and s", "yellow")
  } else if (name !== "") {
    toast(`Not a command in this prototype: ${name}`, "red")
  }
}

// ───────────────────────────────────────────────────────────── keys

function gridKeys(char: string, count: number, key: Key): boolean {
  const rows = viewRows()
  const columns = cols()
  const row = rows[S.row]
  const page = Math.max(1, Math.floor(grid.rows / 2))
  if (char === "j" || key.name === "down") {
    S.row = Math.min(rows.length - 1, S.row + count)
  } else if (char === "k" || key.name === "up") {
    S.row = Math.max(0, S.row - count)
  } else if (char === "l" || key.name === "right") {
    S.col = Math.min(columns.length - 1, S.col + count)
  } else if (char === "h" || key.name === "left") {
    S.col = Math.max(0, S.col - count)
  } else if (char === "0") {
    S.col = 0
  } else if (char === "$") {
    S.col = columns.length - 1
  } else if (char === "G") {
    S.row = rows.length - 1
  } else if (matchesShortcut(key, "ctrl+d")) {
    S.row = Math.min(rows.length - 1, S.row + page)
  } else if (matchesShortcut(key, "ctrl+u")) {
    S.row = Math.max(0, S.row - page)
  } else if (char === " " && row) {
    if (S.checked.has(row.id)) {
      S.checked.delete(row.id)
    } else {
      S.checked.add(row.id)
    }
    S.row = Math.min(rows.length - 1, S.row + 1)
  } else if ((char === "i" || key.name === "enter") && row) {
    if (guardWrite() && row.flag !== "del") {
      if (columns[S.col]?.pk) {
        toast("The primary key is generated: pick another column", "yellow")
      } else {
        S.editing = row.cells[S.col] ?? ""
      }
    }
  } else if (char === "o") {
    if (guardWrite()) {
      S.inserted++
      const cells = columns.map((col, index) => (index === 0 ? "(new)" : col.nullable ? null : col.kind === "ts" ? "now()" : ""))
      queue({ type: "insert", table: S.open.dataset, id: `new-${S.inserted}`, cells })
      S.row = 0
      S.col = 1
      toast("Queued a new row: fill its cells with i")
    }
  } else if (char === "f" && row) {
    if (S.open.sql) {
      toast("The prototype only rewrites generated SELECTs", "yellow")
    } else {
      S.open.where.push({ col: S.col, value: row.cells[S.col] ?? null })
      S.row = 0
      toast("Filter added to the SQL above")
    }
  } else if (char === "s") {
    if (S.open.sql) {
      toast("The prototype only rewrites generated SELECTs", "yellow")
    } else {
      const order = S.open.order
      S.open.order = order?.col === S.col ? (order.desc ? null : { col: S.col, desc: true }) : { col: S.col, desc: false }
      toast("ORDER BY updated in the SQL above")
    }
  } else if (char === "X") {
    S.open.where = []
    S.open.order = null
    toast("Filters and sort cleared")
  } else if (char === "y" && row) {
    toast(`Copied: ${row.cells[S.col] ?? "NULL"}`)
  } else if (char === "[" || char === "]") {
    const all = tabs()
    const at = all.indexOf(S.tab)
    S.tab = all[(at + (char === "]" ? 1 : -1) + all.length) % all.length] ?? "Results"
  } else {
    return false
  }
  return true
}

function keys(key: Key, frame: Frame): boolean {
  if (key.name === "mouse") {
    return mouse(key)
  }
  if (key.event === "release") {
    return false
  }
  S.toast = ""
  const char = key.name === "char" && !key.ctrl && !key.alt ? key.text : ""

  if (S.help) {
    S.help = false
    return true
  }
  if (S.review) {
    if (key.name === "enter") {
      applyChanges()
    } else if (char === "D") {
      S.changes = []
      S.redo = []
      S.review = false
      toast("Discarded every queued change", "yellow")
    } else if (key.name === "escape" || char === "q") {
      S.review = false
    }
    return true
  }
  if (S.cmd !== null) {
    if (key.name === "enter") {
      const line = S.cmd
      S.cmd = null
      command(line)
    } else if (key.name === "escape") {
      S.cmd = null
    } else if (key.name === "backspace") {
      S.cmd = S.cmd.length ? S.cmd.slice(0, -1) : null
    } else if (char) {
      S.cmd += char
    }
    return true
  }
  if (S.editing !== null) {
    if (key.name === "enter") {
      const row = viewRows()[S.row]
      if (row && (row.cells[S.col] ?? "") !== S.editing) {
        if (row.flag === "new") {
          const change = S.changes.find((item) => item.type === "insert" && item.id === row.id)
          if (change?.type === "insert") {
            change.cells[S.col] = S.editing
          }
        } else {
          queue({ type: "update", table: S.open.dataset, id: row.id, col: S.col, old: row.cells[S.col] ?? null, next: S.editing })
        }
        toast("Queued: nothing is written until you apply", "yellow")
      }
      S.editing = null
    } else if (key.name === "escape") {
      S.editing = null
    } else if (key.name === "backspace") {
      S.editing = S.editing.slice(0, -1)
    } else if (matchesShortcut(key, "ctrl+u")) {
      S.editing = ""
    } else if (char) {
      S.editing += char
    } else if (key.name === "paste") {
      S.editing += key.text
    }
    return true
  }
  if (S.focus === "sql" && S.sqlInsert) {
    if (key.name === "escape") {
      S.sqlInsert = false
    } else {
      toast("Typing is not wired in this prototype: Esc returns to normal mode", "yellow")
    }
    return true
  }

  // counts and two-key sequences
  if (S.pending === "" && /^[1-9]$/.test(char) || (S.count !== "" && /^[0-9]$/.test(char) && S.pending === "")) {
    S.count += char
    return true
  }
  const count = Math.max(1, Number(S.count || "1"))
  const pending = S.pending
  S.pending = ""
  S.count = ""

  if (pending === "g") {
    if (char === "g") {
      if (S.focus === "results") {
        S.row = 0
      } else if (S.focus === "sql") {
        S.sqlLine = 0
      } else {
        S.cursors[S.focus] = 0
      }
    } else if (/^[1-6]$/.test(char)) {
      focus(panelOrder[Number(char) - 1] ?? S.focus)
    } else if (char === "d" && S.focus === "results") {
      const col = cols()[S.col]
      const value = viewRows()[S.row]?.cells[S.col]
      if (col?.fk && value) {
        const next = openTable(col.fk)
        next.where.push({ col: 0, value })
        show(next, true)
        toast(`Followed ${col.name} → ${col.fk}.id · Ctrl+o goes back`)
      } else {
        toast("This cell is not a foreign key")
      }
    }
    return true
  }
  if (pending === "d") {
    if (char === "d" && S.focus === "results" && guardWrite()) {
      const rows = viewRows()
      const targets = S.checked.size ? rows.filter((row) => S.checked.has(row.id)) : rows.slice(S.row, S.row + count)
      let queued = 0
      for (const row of targets) {
        if (row.flag === "new") {
          S.changes = S.changes.filter((change) => !(change.type === "insert" && change.id === row.id))
        } else if (row.flag !== "del") {
          queue({ type: "delete", table: S.open.dataset, id: row.id })
          queued++
        }
      }
      S.checked.clear()
      toast(`Queued ${queued} delete${queued === 1 ? "" : "s"}: u to undo, a in Changes to apply`, "yellow")
    }
    return true
  }
  if (pending === "ctrl+w") {
    if (char === "w") {
      cycle(1)
    } else if (char === "h" || char === "j" || char === "k" || char === "l") {
      spatial(char)
    }
    return true
  }

  if (char === "g" || char === "d") {
    S.pending = char
    S.count = count > 1 ? String(count) : ""
    return true
  }
  if (matchesShortcut(key, "ctrl+w")) {
    S.pending = "ctrl+w"
    return true
  }
  for (const direction of ["h", "j", "k", "l"] as const) {
    if (matchesShortcut(key, `ctrl+${direction}`)) {
      spatial(direction)
      return true
    }
  }
  if (key.name === "tab") {
    cycle(key.shift ? -1 : 1)
    return true
  }
  if (char === "?") {
    S.help = true
    return true
  }
  if (char === ":") {
    S.cmd = ""
    return true
  }
  if (char === "q") {
    quit()
    return true
  }
  if (char === "+") {
    S.zoom = !S.zoom
    return true
  }
  if (char === "u") {
    undo()
    return true
  }
  if (matchesShortcut(key, "ctrl+r")) {
    redo()
    return true
  }
  if (matchesShortcut(key, "ctrl+o")) {
    const back = S.jumps.pop()
    if (back) {
      show(back)
    } else {
      toast("Jump list is empty")
    }
    return true
  }
  if (key.name === "escape") {
    S.checked.clear()
    return true
  }

  if (S.focus === "results") {
    if (S.open.kind === "report") {
      if (key.name === "enter" || char === "r") {
        toast(char === "r" ? "Refreshed 3 queries" : "Would open this block's query in the SQL panel", "green")
        return true
      }
      return false
    }
    if (S.tab !== "Results" && !["[", "]"].includes(char)) {
      return false
    }
    return gridKeys(char, count, key)
  }
  if (S.focus === "sql") {
    const total = sqlLines().length
    if (char === "j" || key.name === "down") {
      S.sqlLine = Math.min(total - 1, S.sqlLine + count)
    } else if (char === "k" || key.name === "up") {
      S.sqlLine = Math.max(0, S.sqlLine - count)
    } else if (char === "G") {
      S.sqlLine = total - 1
    } else if (char === "i" || char === "a" || char === "o") {
      S.sqlInsert = true
    } else if (key.name === "enter") {
      toast(`Ran the statement under the cursor · ${viewRows().length} rows · 42 ms`, "green")
    } else {
      return false
    }
    return true
  }

  const id = S.focus
  const total = listCount(id)
  if (char === "j" || key.name === "down") {
    moveList(id, count, total)
  } else if (char === "k" || key.name === "up") {
    moveList(id, -count, total)
  } else if (char === "G") {
    S.cursors[id] = total - 1
  } else if (key.name === "enter" || char === "l") {
    activate(id)
  } else if (char === "h" && id === "schema") {
    const node = visibleSchema()[S.cursors.schema ?? 0]
    if (node?.group) {
      S.collapsed.add(node.group)
      S.cursors.schema = visibleSchema().findIndex((item) => item.kind === "schema" && item.group === node.group)
    }
  } else if (char === "a" && id === "changes") {
    activate("changes")
  } else if (char === "D" && id === "changes") {
    S.changes = []
    S.redo = []
    toast("Discarded every queued change", "yellow")
  } else {
    return false
  }
  void frame
  return true
}

function mouse(key: Key): boolean {
  const event = key.mouse
  if (!event) {
    return false
  }
  const hit = panelOrder.find((id) => {
    const rect = rects[id]
    return rect && event.x >= rect.x && event.x < rect.x + rect.columns && event.y >= rect.y && event.y < rect.y + rect.rows
  })
  if (!hit || S.help || S.review) {
    return false
  }
  if (event.action === "scroll-up" || event.action === "scroll-down") {
    const step = event.action === "scroll-down" ? 3 : -3
    if (hit === "results") {
      S.row = Math.max(0, Math.min(viewRows().length - 1, S.row + step))
    } else if (hit === "sql") {
      S.sqlLine = Math.max(0, Math.min(sqlLines().length - 1, S.sqlLine + step))
    } else {
      moveList(hit, step > 0 ? 1 : -1, listCount(hit))
    }
    return true
  }
  if (event.action !== "press") {
    return false
  }
  focus(hit)
  if (hit === "results" && S.tab === "Results" && S.open.kind !== "report") {
    const line = event.y - grid.y
    if (line >= 0 && line < grid.rows) {
      S.row = Math.min(viewRows().length - 1, S.top + line)
      const column = grid.columns.find((item) => event.x >= item.x && event.x < item.x + item.width + 2)
      if (column) {
        S.col = column.col
      }
    }
  } else if (sidePanels.includes(hit)) {
    const area = listTop[hit]
    if (area && event.y >= area.y && event.y < area.y + area.rows) {
      S.cursors[hit] = Math.min(listCount(hit) - 1, (S.tops[hit] ?? 0) + event.y - area.y)
    }
  }
  return true
}

export { keys, setQuit, view }
