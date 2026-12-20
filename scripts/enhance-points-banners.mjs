import { readFile, writeFile, stat } from "node:fs/promises"
import { join } from "node:path"
import { parse } from "parse5"
import { syncArtwork } from "./points-art.mjs"
import { normalize } from "./points-providers.mjs"

export const note = "1. Основное/5. Сбор баллов на игры.md"
export const slug = "1.-основное/5.-сбор-баллов-на-игры"
export const html = (value) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
const attr = (node, key) => node.attrs?.find((x) => x.name === key)?.value
const children = (node, tag) => node.childNodes?.filter((x) => x.tagName === tag) ?? []
const text = (node) => node.value ?? (node.childNodes ?? []).map(text).join("")
function* find(node, tag) {
  if (node.tagName === tag) yield node
  for (const child of node.childNodes ?? []) yield* find(child, tag)
}
export function readTable(source, { slug, note, headers }) {
  const doc = parse(source, { sourceCodeLocationInfo: true })
  const [body] = find(doc, "body")
  const prefix = (attr(body, "data-basepath") ?? "").replace(/\/$/, "")
  if (attr(body, "data-slug") !== slug || !/^(?:\/[\p{L}\p{N}_-]+)*$/u.test(prefix))
    throw Error("Unexpected points slug or deployment path")
  const tables = [...find(body, "article")]
    .flatMap((article) => [...find(article, "table")])
    .filter((table) => {
      const head = children(table, "thead")[0]
      const labels = head ? [...find(head, "th")].map((cell) => normalize(text(cell))) : []
      return labels.length === headers.length && headers.every((label, i) => labels[i] === label)
    })
  if (tables.length !== 1)
    throw Error(
      note + ": expected exactly one " + headers.join(" | ") + " table, found " + tables.length,
    )
  const table = tables[0]
  if (!attr(table.parentNode, "class")?.split(/\s+/).includes("table-container"))
    throw Error("Quartz table markup changed")
  const rows = children(table, "tbody")
    .flatMap((section) => children(section, "tr"))
    .map((row, i) => {
      const cells = children(row, "td").map((cell) => text(cell).trim())
      const points = cells.at(-1)
      if (
        cells.length !== headers.length ||
        cells.some((v) => !v) ||
        !/^(?:\d+|\d{1,3}(?:[ \u00a0\u202f]\d{3})+)$/.test(points)
      )
        throw Error(note + ": invalid row " + (i + 1))
      return {
        ...(headers.length === 3 ? { user: cells[0] } : {}),
        name: cells.at(-2),
        points: points.replace(/\s/gu, ""),
      }
    })
  if (!rows.length) throw Error(note + ": no games")
  return {
    rows,
    prefix,
    location: table.sourceCodeLocation,
    container: table.parentNode.sourceCodeLocation,
  }
}

export function readPoints(source) {
  return readTable(source, { slug, note, headers: ["game", "points"] })
}

export const formatPoints = (points) => String(points).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0")

export async function enhancePoints(options = {}) {
  const output = options.output ?? "public"
  const file = join(output, slug + ".html")
  const source = await readFile(file, "utf8").catch((e) => {
    throw Error("Missing points page " + slug, { cause: e })
  })
  const { rows, prefix, location } = readPoints(source)
  const { result, stats } = await syncArtwork(
    [...rows.map((row) => row.name), ...(options.additionalGames ?? [])],
    options,
  )
  for (const assets of result.values()) {
    for (const asset of Object.values(assets)) {
      if (!(await stat(join(output, asset))).size) throw Error("Missing asset: " + asset)
    }
  }
  const contents = gameRows(rows, result, prefix)
  const table =
    '<table class="points-table"><thead><tr><th scope="col">Game</th><th scope="col">Points</th></tr></thead><tbody>' +
    contents +
    "</tbody></table>"
  const updated = source.slice(0, location.startOffset) + table + source.slice(location.endOffset)
  if (updated !== source) await writeFile(file, updated)
  console.log("Points:", slug, rows.length, "rows, prefix", prefix || "/")
  return { rows, stats, prefix, artwork: result }
}

export function gameRows(rows, result, prefix) {
  return rows
    .map(({ name, points }) => {
      const { thumbnail, background } = result.get(normalize(name))
      const image = (path, kind) =>
        '<img class="points-' +
        kind +
        '" src="' +
        html(prefix + "/" + path) +
        '" alt="" decoding="async" draggable="false">'
      const thumb = thumbnail
        ? image(thumbnail, "thumb")
        : '<span class="points-thumb" aria-hidden="true"></span>'
      const bg =
        '<span class="points-art" aria-hidden="true">' +
        (background ? image(background, "hero") : "") +
        "</span>"
      const number = formatPoints(points)
      const size = points.length > 9 ? "huge" : points.length > 6 ? "long" : "normal"
      return (
        "<tr><td>" +
        bg +
        '<span class="points-game">' +
        thumb +
        '<span class="points-title">' +
        html(name) +
        "</span></span></td>" +
        '<td><data class="points-' +
        size +
        '" value="' +
        points +
        '">' +
        number +
        "</data></td></tr>"
      )
    })
    .join("")
}
if (import.meta.main)
  await enhancePoints({
    offline: process.argv.includes("--offline"),
    refresh: process.argv.includes("--refresh"),
  })
