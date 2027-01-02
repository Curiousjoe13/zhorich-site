import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "parse5"
import sharp from "sharp"
import { normalize, searchSteam, steamGame, download } from "./points-providers.mjs"
import { html } from "./enhance-points-banners.mjs"

export const queueSlug = "1.-основное/6.-очередь-игр"

function* tags(node, name) {
  if (node.tagName === name) yield node
  for (const n of node.childNodes ?? []) yield* tags(n, name)
}
const text = (node) =>
  node.tagName === "br" ? "\n" : (node.value ?? (node.childNodes ?? []).map(text).join(""))

// Extract the same game names that the tab script will produce after splitting BRs.
// Keep multi-game rows with a slash intact. Never send comments or handles to Steam.
export function queueNames(article) {
  const games = new Set()
  for (const table of tags(article, "table")) {
    const headers = Array.from(tags(table, "th"), (t) => normalize(text(t)))
    if (headers[0] !== normalize("№") || headers[1] !== "игра" || headers[2] !== "статус") continue
    for (const row of tags(table, "tr")) {
      const game = [...tags(row, "td")][1]
      if (!game) continue
      for (const title of text(game).split("\n")) if (title.trim()) games.add(title.trim())
    }
  }
  return games
}

export function gameKey(title) {
  return normalize(title.replace(/\s+\((?:кооп с |с |мод |игра за баллы\)).*$/iu, ""))
}

// The queue and statistics sometimes use different punctuation for the same game.
const statsKey = (title) => gameKey(title).replace(/[^\p{L}\p{N}]/gu, "")

export function prioritizeStats(source, queue) {
  const heading = [...tags(parse(queue), "h1")].find((h) => /souls[-\s]?like/iu.test(text(h)))
  if (!heading) return source
  const siblings = heading.parentNode.childNodes
  const playing = new Set()
  for (const node of siblings.slice(siblings.indexOf(heading) + 1)) {
    if (node.tagName === "h1") break
    for (const row of tags(node, "tr")) {
      const [, game, status] = tags(row, "td")
      if (
        game &&
        status &&
        text(status)
          .trim()
          .replace(/\uFE0F/g, "") === "🕹"
      ) {
        playing.add(statsKey(text(game)))
      }
    }
  }
  if (!playing.size) return source

  // Move the complete section before tabs are built, including on SPA navigation.
  // Leave the original order intact if there is no matching statistics tab.
  const doc = parse(source, { sourceCodeLocationInfo: true })
  const marker = (name) =>
    [...tags(doc, "div")].find((n) => n.attrs.some((a) => a.name === "class" && a.value === name))
  const start = marker("mixa-tabs-start")
  const end = marker("mixa-tabs-end")
  if (!start || !end || start.parentNode !== end.parentNode) return source
  const nodes = start.parentNode.childNodes
  const tabs = nodes
    .slice(nodes.indexOf(start) + 1, nodes.indexOf(end))
    .filter((n) => n.tagName === "h1")
  const index = tabs.findLastIndex((tab) => playing.has(statsKey(text(tab))))
  if (index <= 0) return source
  const first = tabs[0].sourceCodeLocation.startOffset
  const from = tabs[index].sourceCodeLocation.startOffset
  const to = (tabs[index + 1] ?? end).sourceCodeLocation.startOffset
  return (
    source.slice(0, first) + source.slice(from, to) + source.slice(first, from) + source.slice(to)
  )
}

async function cover(id, cache, dest, offline) {
  if (!/^(?:[1-9]\d*|[a-z][a-z0-9-]*)$/.test(String(id))) throw Error("Invalid queue artwork ID")
  const file = String(id) + ".webp"
  let data = await readFile(join(cache, file)).catch((e) => {
    if (e.code !== "ENOENT") throw e
  })
  if (!data && !offline && Number.isSafeInteger(id)) {
    const game = await steamGame(id)
    for (const url of game.thumbnail.slice(0, 2)) {
      try {
        data = await sharp(await download(url), { limitInputPixels: 24000000 })
          .resize(192, 90)
          .webp({ quality: 89 })
          .toBuffer()
        break
      } catch (e) {
        if (e.message.includes("429")) break
      }
    }
    if (data) await writeFile(join(cache, file), data)
  }
  if (!data) return null
  await writeFile(join(dest, file), data)
  return file
}

export async function enhanceQueue({ output = "public", root = "game-art", offline = false } = {}) {
  const file = join(output, queueSlug + ".html")
  const source = await readFile(file, "utf8").catch((e) => {
    if (e.code !== "ENOENT") throw e
  })
  if (!source || source.includes("data-queue-art=")) return
  const [article] = tags(parse(source, { sourceCodeLocationInfo: true }), "article")
  if (!article) return
  const names = queueNames(article)
  if (!names.size) return
  const cache = join(root, "cache", "queue"),
    dest = join(output, "static", "queue")
  await Promise.all([cache, dest].map((d) => mkdir(d, { recursive: true })))
  const overrides = JSON.parse(await readFile(join(root, "queue.json"), "utf8"))
  const rules = new Map(Object.entries(overrides).map(([k, v]) => [normalize(k), v]))
  const images = new Map(),
    art = Object.create(null)
  const index = join(cache, "lookup.json")
  const known = JSON.parse(
    await readFile(index, "utf8").catch((e) => {
      if (e.code === "ENOENT") return "{}"
      throw e
    }),
  )
  let changed = false
  for (const title of names) {
    const key = gameKey(title)
    if (!key || key === "игра за баллы" || key === "star wars marathon:") continue
    let ids = rules.get(key) ?? (Object.hasOwn(known, key) ? known[key] : null)
    if (!ids && !offline && !/[(@/]|https?:/iu.test(key) && key.length <= 100) {
      try {
        const match = await searchSteam(key)
        if (match.appId && normalize((await steamGame(match.appId, match.language)).name) === key) {
          ids = match.appId
          known[key] = ids
          changed = true
        }
      } catch {
        console.warn("Queue: Steam lookup unavailable")
      }
    }
    const files = []
    for (const id of [ids].flat().filter(Boolean)) {
      if (!images.has(id)) {
        try {
          images.set(id, await cover(id, cache, dest, offline))
        } catch {
          images.set(id, null)
        }
      }
      if (images.get(id)) files.push(images.get(id))
    }
    if (files.length) art[title] = files
    else console.warn("Queue: no verified cover for", key)
  }
  if (changed) await writeFile(index, JSON.stringify(known, null, 2) + "\n")
  const pos = article.sourceCodeLocation.startTag.endOffset - 1
  await writeFile(
    file,
    source.slice(0, pos) +
      ' data-queue-art="' +
      html(JSON.stringify(art)) +
      '"' +
      source.slice(pos),
  )
  console.log(
    "Queue covers:",
    Object.keys(art).length,
    "titles,",
    [...images.values()].filter(Boolean).length,
    "files",
  )
}
