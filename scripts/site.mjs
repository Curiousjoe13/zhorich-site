import { cp, mkdir, mkdtemp, readFile, rm, writeFile, lstat } from "node:fs/promises"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import serve from "serve-handler"
import { prepareContent } from "./prepare-content.mjs"
import { enhancePoints, note, slug, readPoints } from "./enhance-points-banners.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
process.chdir(root)
const flag = (name) => process.argv.includes("--" + name)
const preview = flag("preview")
const local = (preview || flag("local")) && !flag("pages")
const offline = flag("offline")
const key = process.env.STEAMGRIDDB_KEY
delete process.env.STEAMGRIDDB_KEY

async function build() {
  await mkdir(".quartz-cache", { recursive: true })
  // Quartz respects .gitignore even for an explicitly selected input folder.
  const stage = await mkdtemp("points-stage-")
  try {
    await cp("content", stage, {
      recursive: true,
      preserveTimestamps: true,
      filter: async (path) => {
        const rel = relative("content", path).replaceAll("\\", "/")
        if (
          rel === "Картинки/Баннеры игр" ||
          rel.split("/").some((s) => [".obsidian", "private", "templates"].includes(s))
        )
          return false
        return !(await lstat(path)).isSymbolicLink()
      },
    })
    if ((preview || local) && !flag("snapshot")) {
      const source = await readFile(".quartz-cache/points-source.txt", "utf8").catch((e) => {
        if (e.code !== "ENOENT") throw e
      })
      if (source?.trim()) {
        const md = await readFile(source.trim(), "utf8").catch((e) => {
          console.warn("Points: source unavailable, using repository snapshot (" + e.code + ")")
        })
        if (md !== undefined) {
          const front = md.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
          if (!front || !/^publish:\s*true\s*$/m.test(front)) throw Error("Note is not published")
          await writeFile(join(stage, note), md)
          console.log("Points: using local Obsidian source (read only)")
        }
      }
    }
    await prepareContent(stage)
    const run = (...args) =>
      execFileSync(process.execPath, args, {
        stdio: "inherit",
        env: {
          ...process.env,
          QUARTZ_LOCAL_ROOT: local ? "1" : "0",
          QUARTZ_OFFLINE: offline ? "1" : "0",
        },
      })
    run("--import", "./scripts/quartz-fetch.mjs", "quartz/bootstrap-cli.mjs", "build", "-d", stage)
    const fonts = "public/static/fonts/quartz-fonts.css"
    const css = await readFile(fonts, "utf8")
    await writeFile(fonts, css.replace(/https:\/\/[^)]+\/static\/fonts\//g, "./"))
    run("scripts/enhance-tabs.mjs")
    if (key) process.env.STEAMGRIDDB_KEY = key
    await enhancePoints({ offline, refresh: flag("refresh") })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

if (!flag("serve-only")) await build()
if (preview || flag("serve-only")) {
  const port = Number(process.env.PORT || 8185)
  const { prefix } = readPoints(await readFile("public/" + slug + ".html", "utf8"))
  const server = createServer(async (req, res) => {
    try {
      if (prefix && req.url === prefix) {
        res.writeHead(302, { Location: prefix + "/" })
        return res.end()
      }
      if (!req.url.startsWith(prefix + "/")) {
        res.writeHead(404)
        return res.end()
      }
      req.url = req.url.slice(prefix.length)
      res.setHeader("Cache-Control", "no-store")
      await serve(req, res, { public: "public", directoryListing: false, symlinks: false })
    } catch {
      if (!res.headersSent) res.writeHead(500)
      res.end()
    }
  })
  server.listen(port, "127.0.0.1", () =>
    console.log("http://127.0.0.1:" + port + prefix + "/" + slug),
  )
}
