// What is typed in each clip of the README. Change it here, then run `node media/readme/make.ts`.
// The clips play at the speed of the recording: the pauses here are those that are seen.
import type { Recording } from "../reveal/record/terminal.ts"

/** The bytes a terminal sends for the keys that have a name. */
const named: Record<string, string> = {
  Enter: "\r",
  Esc: "\x1b",
  Tab: "\t",
  Space: " ",
  "Ctrl+d": "\x04",
  "Ctrl+n": "\x0e",
  "Ctrl+o": "\x0f",
  "Ctrl+u": "\x15",
  "Ctrl+w": "\x17",
}

export interface Clip {
  name: string
  /** A shell instead of the program, for the command line. */
  shell?: boolean
  /** The role of the development server that logs in, when it is not the usual one. */
  role?: string
  /** It changes the data: it runs after the others, which show the same copy of the seed. */
  writes?: boolean
  /** Before the mark `start` nothing is shown. The clip ends at the mark `end`. */
  play: (app: Recording) => Promise<void>
}

/** Presses keys one after the other, and shows each one. */
async function press(app: Recording, list: string, each = 600): Promise<void> {
  for (const key of list.split(" ")) {
    app.type(named[key] ?? key, key)
    await app.sleep(each)
  }
}

/** Presses keys that the clip does not show, most of the time before it starts. */
async function quietly(app: Recording, list: string, each = 60): Promise<void> {
  for (const key of list.split(" ")) {
    app.type(named[key] ?? key)
    await app.sleep(each)
  }
}

/** Types a text, a character at a time. The clip shows it as one key. */
async function write(app: Recording, text: string, each = 70, shown?: string): Promise<void> {
  for (const [index, character] of [...text].entries()) {
    app.type(character, index === 0 ? shown : undefined)
    await app.sleep(each)
  }
}

/** Changes the size of a panel a few times: a count, `Ctrl+w` and a key, shown as one. */
async function resize(app: Recording, key: string, times = 1, count = 1): Promise<void> {
  for (let done = 0; done < times; done += 1) {
    const before = count === 1 ? "" : String(count)
    app.type(`${before}${named["Ctrl+w"]}${key}`, `${before} Ctrl+w ${key}`.trim())
    await app.sleep(count === 1 ? 130 : 260)
  }
}

/** Types lines in a shell and runs them: a line that ends with a pipe goes on with the next one. */
async function run(app: Recording, lines: readonly string[], stay: number): Promise<void> {
  for (const line of lines) {
    await write(app, line, 26)
    await app.sleep(250)
    await quietly(app, "Enter")
  }
  await app.sleep(stay)
}

/** Connects to the shop, and opens a table when one is given. */
async function connect(app: Recording, table?: string): Promise<void> {
  await app.see(/not connected/)
  await app.quiet(300)
  await quietly(app, "Enter")
  await app.see(/v_monthly_revenue/)
  await app.quiet(400)
  if (table !== undefined) {
    await quietly(app, "g2")
    await write(app, `/${table}`, 20)
    await quietly(app, "Enter Enter")
    await app.see(/row 1 of/)
    await quietly(app, "g6")
  }
  await app.quiet(500)
}

/** The end of a clip: the last screen stays long enough to be read before it starts again. */
async function end(app: Recording, stay = 1500): Promise<void> {
  await app.sleep(stay)
  app.mark("end")
}

async function begin(app: Recording, wait = 700): Promise<void> {
  app.mark("start")
  await app.sleep(wait)
}

export const clips: readonly Clip[] = [
  {
    name: "browse",
    play: async (app) => {
      await app.see(/not connected/)
      await app.quiet(400)
      await begin(app)
      await press(app, "Enter", 100)
      await app.see(/v_monthly_revenue/)
      await app.sleep(800)
      await press(app, "g2", 500)
      await write(app, "/events", 80, "/events")
      await press(app, "Enter Enter", 500)
      await app.see(/row 1 of/)
      await press(app, "g6", 700)
      await press(app, "Ctrl+d Ctrl+d Ctrl+d", 350)
      await app.sleep(300)
      await press(app, "G", 100)
      await end(app, 1900)
    },
  },
  {
    name: "filter",
    play: async (app) => {
      await connect(app, "orders")
      await quietly(app, "l l")
      await begin(app)
      await press(app, "f", 900)
      await press(app, "l s s", 450)
      await press(app, "F", 750)
      await press(app, "a", 600)
      await press(app, "j", 350)
      await press(app, "Enter", 550)
      await press(app, "Tab", 250)
      await write(app, "USD", 110, "USD")
      await press(app, "Enter", 750)
      await press(app, "Enter", 100)
      await end(app, 1900)
    },
  },
  {
    name: "edit",
    writes: true,
    play: async (app) => {
      await connect(app, "orders")
      // Sorted by its key: the row that is edited keeps its place when the rows are read again.
      await quietly(app, "s", 300)
      await app.see(/ORDER BY id/)
      await quietly(app, "j j l l")
      await begin(app)
      await press(app, "i", 450)
      await quietly(app, "Ctrl+u")
      await write(app, "shi", 140, "shipped")
      await app.sleep(500)
      await press(app, "Enter", 800)
      await press(app, "j j", 250)
      await press(app, "dd", 900)
      await press(app, "g3", 900)
      await press(app, "a", 200)
      await app.see(/Review 2 changes/)
      await app.sleep(1600)
      await press(app, "Enter", 100)
      await end(app, 1500)
    },
  },
  {
    name: "relations",
    play: async (app) => {
      await connect(app, "orders")
      await quietly(app, "j j j l")
      await begin(app)
      await press(app, "gd", 1500)
      await press(app, "Ctrl+o", 1100)
      await press(app, "gr", 1500)
      await press(app, "Esc", 400)
      await quietly(app, "g6")
      await press(app, "] ] ] ]", 200)
      await end(app, 2000)
    },
  },
  {
    name: "editor",
    play: async (app) => {
      await connect(app)
      await quietly(app, "g5")
      await begin(app, 500)
      await press(app, "i", 350)
      await write(app, "select status, count(*) from ord", 45, "select …")
      await app.sleep(500)
      await press(app, "Ctrl+n Ctrl+n Ctrl+n", 220)
      await press(app, "Tab", 350)
      await write(app, " group by status", 45)
      await app.sleep(200)
      await press(app, "Esc", 500)
      await press(app, "gg=G", 1000)
      await press(app, "Enter", 100)
      await end(app, 2000)
    },
  },
  {
    name: "charts",
    play: async (app) => {
      await connect(app)
      await begin(app)
      await press(app, "g4", 500)
      await press(app, "j", 500)
      await press(app, "Enter", 2200)
      await press(app, "g4", 500)
      await press(app, "j", 500)
      await press(app, "Enter", 100)
      await end(app, 2400)
    },
  },
  {
    name: "reports",
    play: async (app) => {
      await connect(app)
      await begin(app)
      await press(app, "g4", 600)
      await press(app, "G", 500)
      await press(app, "Enter", 1800)
      await press(app, "l l j", 600)
      await press(app, "z", 2200)
      await press(app, "p", 2200)
      await press(app, "z", 100)
      await end(app, 1800)
    },
  },
  {
    name: "explain",
    play: async (app) => {
      await connect(app)
      await quietly(app, "g5 i")
      await write(app, "SELECT c.name, sum(o.total)", 8)
      await quietly(app, "Enter")
      await write(app, "FROM orders o JOIN customers c ON c.id = o.customer_id", 8)
      await quietly(app, "Enter")
      await write(app, "GROUP BY c.name ORDER BY 2 DESC LIMIT 5", 8)
      await quietly(app, "Esc Esc")
      await app.quiet(500)
      await begin(app)
      await write(app, ":explain analyze", 70, ":explain analyze")
      await app.sleep(300)
      await press(app, "Enter", 1800)
      await quietly(app, "g6")
      await press(app, "j j j", 500)
      await end(app, 2000)
    },
  },
  {
    name: "export",
    play: async (app) => {
      await connect(app, "customers")
      await begin(app)
      await write(app, ":export csv customers.csv", 65, ":export csv")
      await app.sleep(300)
      await press(app, "Enter", 1800)
      await end(app, 2000)
    },
  },
  {
    name: "themes",
    play: async (app) => {
      await connect(app, "orders")
      await begin(app)
      await write(app, ":theme", 90, ":theme")
      await press(app, "Enter", 800)
      await press(app, "j j j j j j j", 620)
      await press(app, "gg", 900)
      await press(app, "Enter", 100)
      await end(app, 1000)
    },
  },
  {
    name: "customize",
    play: async (app) => {
      await connect(app)
      await quietly(app, "g5 i")
      const lines = [
        "SELECT o.id, c.name, c.country, o.status, o.total, o.currency,",
        "o.details->>'channel' AS channel, o.created_at, o.shipped_at, c.email",
        "FROM orders o JOIN customers c ON c.id = o.customer_id",
        "WHERE o.status <> 'cancelled' AND o.total > 500",
        "ORDER BY o.id;",
      ]
      for (const line of lines) {
        await write(app, line, 8)
        await quietly(app, "Enter")
      }
      await quietly(app, "Esc Esc", 150)
      await quietly(app, "gg=G gg Enter", 150)
      await app.see(/row 1 of/)
      await quietly(app, "g6")
      await app.quiet(500)
      await begin(app, 900)
      await resize(app, "+", 4)
      await app.sleep(700)
      await resize(app, "-", 7)
      await app.sleep(800)
      await press(app, "g2", 500)
      await resize(app, ">", 3, 5)
      await app.sleep(700)
      await resize(app, "<", 4, 5)
      await app.sleep(700)
      await resize(app, "=")
      await app.sleep(1100)
      await press(app, "g5", 600)
      await press(app, "+", 1900)
      await press(app, "+", 700)
      await press(app, "g6", 600)
      await press(app, "+", 1200)
      await press(app, "Ctrl+d", 500)
      await app.sleep(700)
      await press(app, "+", 100)
      await end(app, 1600)
    },
  },
  {
    name: "read-only",
    role: "readonly",
    play: async (app) => {
      await app.see(/not connected/)
      await quietly(app, "j Enter")
      await app.see(/v_monthly_revenue/)
      await quietly(app, "g2")
      await write(app, "/orders", 20)
      await quietly(app, "Enter Enter")
      await app.see(/row 1 of/)
      await quietly(app, "g6 l l")
      await app.quiet(500)
      await begin(app)
      await press(app, "i", 2300)
      await press(app, "g5", 400)
      await quietly(app, "gg d G i")
      await write(app, "UPDATE orders SET total = 0;", 50, "UPDATE …")
      await press(app, "Esc", 300)
      await press(app, "Enter", 100)
      await end(app, 2800)
    },
  },
  {
    name: "cli",
    shell: true,
    play: async (app) => {
      await app.sleep(300)
      await write(app, `PS1='\\n\\[\\e[34m\\]$\\[\\e[0m\\] ' PS2='  '`, 2)
      await quietly(app, "Enter", 100)
      await quietly(app, "clear Enter", 200)
      await begin(app, 500)
      const lowest = `postuisql query shop "SELECT id, name, stock FROM products ORDER BY stock"`
      await run(app, [`${lowest} --limit 3`], 2200)
      await run(app, [`${lowest} --limit 3 --format json |`, "jq -r '.[].name'"], 2200)
      const first = `postuisql query shop "SELECT id FROM products ORDER BY stock" --limit 1`
      await run(app, [`id=$(${first} --format json |`, "jq '.[0].id')"], 700)
      const sold = "SELECT sum(quantity) FROM order_items WHERE product_id = :id"
      await run(app, [`postuisql query shop "${sold}" --param id=$id`], 2400)
      const sellers = "postuisql snippets run sales/top-products --profile shop --format csv |"
      await run(app, [sellers, "head -4 | column -t -s,"], 2400)
      await run(app, [`postuisql query shop "DELETE FROM orders"`], 1500)
      await run(app, ["echo $?"], 0)
      await end(app, 2600)
    },
  },
]
