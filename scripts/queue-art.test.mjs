import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { parse } from "parse5"
import { enhanceQueue, queueSlug, queueNames, gameKey } from "./queue-art.mjs"

const page =
  "<article><table><thead><tr><th>№</th><th>Игра</th><th>Статус</th><th>Комментарий</th></tr></thead><tbody>" +
  '<tr><td>1</td><td>Outward (кооп с <a href="/test">Player</a>)<br>Overlord  2<br></td><td>✅</td><td>Текст<br>Ещё текст</td></tr>' +
  "<tr><td>2</td><td>A &amp; B / C</td><td>✅/❌</td><td></td></tr></tbody></table></article>"

test("Queue artwork follows game lines and ignores comments, nicknames and extra breaks", () => {
  const keys = [...queueNames(parse(page))].map(gameKey)
  assert.deepEqual(keys, ["outward", "overlord 2", "a & b / c"])
  assert.equal(gameKey("Dark Forces (remaster)"), "dark forces (remaster)")
  assert.equal(gameKey("Metal: Hellsinger (игра за баллы)"), "metal: hellsinger")
})

test("Queue build preserves source markup and keeps multi-title rows together offline", async (t) => {
  const output = await mkdtemp(join(tmpdir(), "compact-games-"))
  t.after(() => rm(output, { recursive: true, force: true }))
  const path = join(output, queueSlug + ".html")
  const root = join(output, "assets")
  const cache = join(root, "cache", "queue")
  await mkdir(cache, { recursive: true })
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, page)
  await writeFile(join(root, "queue.json"), JSON.stringify({ Outward: 2, "A & B / C": [2, 3] }))
  for (const i of [2, 3]) await writeFile(join(cache, i + ".webp"), "local" + i)
  const opts = { root, output, offline: true }
  await enhanceQueue(opts)
  const next = await readFile(path, "utf8")
  assert.equal(next.replace(/ data-queue-art="[^"]*"/, ""), page)
  const article = parse(next).childNodes[0].childNodes.find((n) => n.tagName === "body")
    .childNodes[0]
  const art = JSON.parse(article.attrs.find((a) => a.name === "data-queue-art").value)
  assert.deepEqual(art["A & B / C"], ["2.webp", "3.webp"])
  assert.deepEqual(art["Outward (кооп с Player)"], ["2.webp"])
  assert.equal(art["Overlord  2"], undefined)
  await enhanceQueue(opts)
  assert.equal(await readFile(path, "utf8"), next)
})
