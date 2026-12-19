import test from "node:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, copyFile, readFile, writeFile, rm, cp } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { normalize } from "./points-providers.mjs"
import { enhancePoints, readPoints, slug } from "./enhance-points-banners.mjs"
import { syncArtwork } from "./points-art.mjs"

const page = (rows, prefix = "") =>
  '<body data-slug="' +
  slug +
  '" data-basepath="' +
  prefix +
  '"><article><div class="table-container"><table><thead><tr><th> GAME </th><th>Points</th></tr></thead><tbody>' +
  rows.map(([name, value]) => "<tr><td>" + name + "</td><td>" + value + "</td></tr>").join("") +
  "</tbody></table></div></article></body>"
async function fixture(t) {
  const folder = await mkdtemp(join(tmpdir(), "game-points-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const root = join(folder, "art"),
    output = join(folder, "public"),
    file = join(output, slug + ".html")
  await cp("game-art", root, { recursive: true })
  await mkdir(dirname(file), { recursive: true })
  return { root, output, file }
}

test("Names, slug and schema checks", () => {
  assert.equal(normalize("  DON’T   STARVE Together  "), normalize("Don't Starve Together"))
  assert.equal(normalize("X — Y"), normalize("x-y"))
  assert.notEqual(normalize("X II"), normalize("X"))
  const valid = page([["A", 1]])
  for (const bad of [
    valid.replace(" GAME ", "Title"),
    valid.replace(slug, "elsewhere"),
    valid.replace(">1<", ">nil<"),
    page([]),
  ])
    assert.throws(() => readPoints(bad))
})

test("Cache follows the title, score changes and second pass are safe", async (t) => {
  const opts = await fixture(t)
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Unexpected request")
  })
  const rows = [
    ["Cairn", "3000"],
    ["Don’t Starve Together", "12001"],
  ]
  const manifest = join(opts.root, "cache/manifest.json")
  const before = await readFile(manifest, "utf8")
  await writeFile(opts.file, page(rows, "/test"))
  await enhancePoints(opts)
  const first = await readFile(opts.file, "utf8")
  assert.ok(first.includes('src="/test/static/points/'))
  assert.ok(first.includes('value="12001">12\u00a0001'))
  await enhancePoints(opts)
  assert.equal(await readFile(opts.file, "utf8"), first)
  rows[0][1] = "900001"
  await writeFile(opts.file, page(rows.reverse()))
  await enhancePoints(opts)
  const second = await readFile(opts.file, "utf8")
  const assets = (s) => [...s.matchAll(/src=".*?\/points\/([^"]+)"/g)].map((x) => x[1])
  const images = assets(first)
  assert.deepEqual(assets(second), [...images.slice(2), ...images.slice(0, 2)])
  assert.ok(second.includes("900\u00a0001"))
  assert.equal(await readFile(manifest, "utf8"), before)
  assert.equal(fetch.mock.callCount(), 0)
})

test("Missing file, manual override, unknown title and offline fallback", async (t) => {
  const opts = await fixture(t)
  const overrides = join(opts.root, "overrides.json")
  const replacement = join(opts.root, "manual", "Свой арт.webp")
  await copyFile(join(opts.root, "manual", "bfme-battle.webp"), replacement)
  const prior = await readFile(replacement)
  await writeFile(
    overrides,
    JSON.stringify({
      Cairn: { thumbnail: "Свой арт.webp" },
      B: { thumbnail: "../x.webp", background: "missing.webp" },
    }),
  )
  await writeFile(
    opts.file,
    page([
      ["Cairn", 55],
      ["B", 22],
      ["&lt;script&gt; &amp; X", 1],
    ]),
  )
  const x = await enhancePoints({ ...opts, offline: true })
  assert.equal(x.stats.manual, 1)
  assert.equal(x.stats.cached, 1)
  assert.equal(x.stats.fallback, 2)
  const markup = await readFile(opts.file, "utf8")
  assert.ok(markup.includes("&lt;script&gt; &amp; X"))
  assert.equal(markup.match(/<img /g).length, 2)
  await enhancePoints({ ...opts, offline: true })
  assert.deepEqual(await readFile(replacement), prior)
  assert.equal(await readFile(opts.file, "utf8"), markup)
  t.mock.method(globalThis, "fetch", async () => {
    throw Error("Connection lost")
  })
  const { stats } = await syncArtwork(["Cairn", "unknown title"], opts)
  assert.equal(stats.cached, 1)
  assert.equal(stats.fallback, 1)
  assert.equal(fetch.mock.callCount(), 1)
})

test("Ambiguous exact titles stay neutral and retain candidates", async (t) => {
  const opts = await fixture(t)
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ items: [1, 2].map((id) => ({ type: "app", id, name: "Twins" })) }),
  )
  const x = await syncArtwork(["Twins"], opts)
  assert.equal(x.stats.ambiguous, 1)
  assert.deepEqual(x.result.get("twins"), {})
  assert.equal(fetch.mock.callCount(), 1)
})

test("Real Steam search for a new game", { skip: !process.env.TEST_STEAM }, async (t) => {
  const opts = await fixture(t)
  await writeFile(opts.file, page([["Portal 2", 777]]))
  const x = await enhancePoints(opts)
  assert.equal(x.stats.downloaded, 2)
  assert.equal((await enhancePoints({ ...opts, offline: true })).stats.cached, 2)
})
