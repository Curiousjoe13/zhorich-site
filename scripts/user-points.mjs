import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  readTable,
  html,
  formatPoints,
  gameRows,
  enhancePoints,
} from "./enhance-points-banners.mjs"
import { archive, resolvePeople } from "./points-profiles.mjs"

export const userNote = "1. Основное/5.1 Сбор баллов пользователей.md"
export const userSlug = "1.-основное/5.1-сбор-баллов-пользователей"
export function readContributions(source) {
  return readTable(source, { slug: userSlug, note: userNote, headers: ["user", "game", "points"] })
}
const byPoints = (a, b) => (a.value === b.value ? 0 : a.value > b.value ? -1 : 1)
export function aggregate(rows, identities = new Map(), order = "points") {
  if (!["source", "points"].includes(order)) throw Error("Unknown POINTS_USER_ORDER")
  let input = 0n
  const users = new Map()
  for (const { user, name, points } of rows) {
    if (!user || !name || !/^\d+$/.test(points)) throw Error("Invalid contribution")
    const value = BigInt(points)
    input += value
    const identity = user === archive ? undefined : identities.get(user)
    const key = identity ? "twitch:" + identity.id : "name:" + user
    if (!users.has(key)) users.set(key, { user, identity, value: 0n, entries: new Map() })
    const group = users.get(key)
    group.value += value
    group.entries.set(name, (group.entries.get(name) ?? 0n) + value)
  }
  const cards = Array.from(users.values(), ({ user, identity, value, entries }) => {
    const games = Array.from(entries, ([name, sum]) => ({ name, value: sum, points: String(sum) }))
    if (order === "points") games.sort(byPoints)
    return { user, identity, value, games }
  })
  cards.sort(
    (a, b) =>
      Number(a.user === archive) - Number(b.user === archive) ||
      (order === "points" ? byPoints(a, b) : 0),
  )
  const total = cards.reduce((sum, c) => sum + c.value, 0n)
  const gameTotal = cards.flatMap((c) => c.games).reduce((sum, g) => sum + BigInt(g.points), 0n)
  if (input !== total || total !== gameTotal) throw Error("Points checksum mismatch")
  return { cards, total }
}

export function gameCount(n) {
  const form = new Intl.PluralRules("ru").select(n)
  return n + " " + (form === "one" ? "игра" : form === "few" ? "игры" : "игр")
}

const twitch =
  '<svg aria-hidden="true" viewBox="0 0 24 24"><path fill="currentColor" fill-rule="evenodd" d="M4 1h19v13l-6 6h-5l-4 4v-4H1V6zm2 2v13h4v4l4-4h3l4-4V3zm5 3h2v6h-2zm5 0h2v6h-2z"/></svg>'
const arrow =
  '<svg class="contributor-arrow" aria-hidden="true" viewBox="0 0 20 20" fill="none"><path d="m4 7 6 6 6-6" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"/></svg>'
const archiveIcon =
  '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 4h18v4H3zM5 8v12h14V8m-10 4h6"/></svg>'

function avatar({ user, identity }) {
  const initial = Array.from(user)[0].toLocaleUpperCase("ru")
  // A failed background remains transparent and leaves the initial visible.
  const portrait = identity?.avatar
    ? '<span class="contributor-photo" style="background-image:url(&quot;' +
      html(identity.avatar) +
      '&quot;)"></span>'
    : ""
  const hue = Array.from(user).reduce((h, c) => (h * 31 + c.codePointAt(0)) % 360, 0)
  return (
    '<span class="contributor-avatar" aria-hidden="true" style="--avatar-hue:' +
    hue +
    '">' +
    (user === archive ? archiveIcon : html(initial)) +
    portrait +
    "</span>"
  )
}

export function renderCards(cards, artwork, prefix) {
  const parts = cards.map((card) => {
    const { user, games, value, identity } = card
    const platform = identity?.twitch ? twitch + 'Twitch <span aria-hidden="true">·</span> ' : ""
    const roomy = String(value).length > 8 ? ' class="contributor-large"' : ""
    const score = String(value)
    return (
      "<details" +
      roomy +
      "><summary>" +
      avatar(card) +
      '<span class="contributor-name"><strong>' +
      html(user) +
      '</strong><span class="contributor-meta">' +
      platform +
      gameCount(games.length) +
      "</span></span>" +
      '<span class="contributor-total"><data value="' +
      score +
      '">' +
      formatPoints(value) +
      "</data><span>Всего баллов</span></span>" +
      arrow +
      '</summary><div class="table-container"><table class="points-table" aria-label="Вклады в игры — ' +
      html(user) +
      '">' +
      '<thead><tr><th scope="col"><span>Игра</span></th><th scope="col"><span>Баллы</span></th></tr></thead><tbody>' +
      gameRows(games, artwork, prefix) +
      "</tbody></table></div></details>"
    )
  })
  return (
    '<section class="contributors" aria-label="Вклады участников">' + parts.join("") + "</section>"
  )
}

export async function enhancePointPages(options = {}) {
  const file = join(options.output ?? "public", userSlug + ".html")
  const source = await readFile(file, "utf8").catch(() => {
    throw Error("Missing page: " + userSlug)
  })
  if (source.includes('<section class="contributors" aria-label="Вклады участников">')) {
    console.log("Already grouped:", userSlug)
    return
  }
  const { rows, prefix, container } = readContributions(source)
  const people = await resolvePeople(rows, options)
  const { cards, total } = aggregate(rows, people, options.order)
  const main = await enhancePoints({ ...options, additionalGames: rows.map((r) => r.name) })
  if (prefix !== main.prefix) throw Error("Mismatched points deployment paths")
  const markup = renderCards(cards, main.artwork, prefix)
  await writeFile(
    file,
    source.slice(0, container.startOffset) + markup + source.slice(container.endOffset),
  )
  const unconfirmed = cards
    .filter((c) => c.user !== archive && !c.identity?.twitch)
    .map((c) => c.user)
  const report = {
    page: userSlug,
    rows: rows.length,
    people: cards.length,
    games: cards.reduce((n, c) => n + c.games.length, 0),
    total: String(total),
    unconfirmed: unconfirmed.length,
  }
  console.log("User points:", report)
  await writeFile(
    join(options.privateDir ?? ".quartz-cache", "points-users-report.json"),
    JSON.stringify({ ...report, unconfirmed }, null, 2),
    { mode: 0o600 },
  )
  return report
}
