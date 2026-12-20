import { cp, mkdir, mkdtemp, readFile, rm, writeFile, lstat } from "node:fs/promises"
import { basename, dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"
import { createServer } from "node:http"
import serve from "serve-handler"
import { prepareContent } from "./prepare-content.mjs"
import { enhanceQueue } from "./queue-art.mjs"
import { note, slug, readPoints } from "./enhance-points-banners.mjs"
import { enhancePointPages, userNote, userSlug } from "./user-points.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
process.chdir(root)
const flag = (name) => process.argv.includes("--" + name)
const preview = flag("preview")
const local = (preview || flag("local")) && !flag("pages")
const offline = flag("offline")
const connect = local && flag("connect-twitch")
const key = process.env.STEAMGRIDDB_KEY
delete process.env.STEAMGRIDDB_KEY
function take(name) {
  const value = process.env[name]
  delete process.env[name]
  return value
}
const credentials = {
  accounts: take("POINTS_TWITCH_ACCOUNTS"),
  clientId: take("TWITCH_CLIENT_ID"),
  appToken: take("TWITCH_APP_TOKEN"),
  clientSecret: take("TWITCH_CLIENT_SECRET"),
}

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
        for (const page of [note, userNote]) {
          const path = page === note ? source.trim() : join(dirname(source.trim()), basename(page))
          const md = await readFile(path, "utf8").catch((e) => {
            console.warn("Points: source unavailable, using repository snapshot (" + e.code + ")")
          })
          if (md !== undefined) {
            const front = md.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1]
            if (!front || !/^publish:\s*true\s*$/m.test(front)) throw Error("Note is not published")
            await writeFile(join(stage, page), md)
            console.log("Points: using local Obsidian source (read only)", page)
          }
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
    await enhanceQueue({ offline })
    run("scripts/enhance-tabs.mjs")
    if (key) process.env.STEAMGRIDDB_KEY = key
    let check
    await enhancePointPages({
      offline,
      refresh: flag("refresh"),
      verifyProfiles: connect
        ? (result) => {
            check = result
          }
        : undefined,
      credentials,
      order: process.env.POINTS_USER_ORDER,
    })
    // Only the interactive setup needs a live reply before storing new credentials.
    if (connect) {
      if (!check?.accountIds) process.exitCode = 12
      else if (check.reason) process.exitCode = /^HTTP (400|401|403)$/.test(check.reason) ? 10 : 11
    }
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
  server.listen(port, "127.0.0.1", () => {
    for (const page of [slug, userSlug])
      console.log("http://127.0.0.1:" + port + prefix + "/" + page)
  })
}
