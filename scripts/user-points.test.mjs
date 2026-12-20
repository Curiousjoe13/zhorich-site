import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, mkdir, writeFile, readFile, cp } from "node:fs/promises"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { archive, identify, profilesFor, resolvePeople } from "./points-profiles.mjs"
import {
  aggregate,
  gameCount,
  enhancePointPages,
  readContributions,
  userSlug,
} from "./user-points.mjs"
import { slug } from "./enhance-points-banners.mjs"

const row = (user, name, points) => ({ user, name, points: String(points) })
const table = (slug, headers, rows) =>
  '<body data-slug="' +
  slug +
  '" data-basepath="/prefix"><article><div class="table-container"><table><thead><tr>' +
  headers.map((h) => "<th>" + h + "</th>").join("") +
  "</tr></thead><tbody>" +
  rows.map((cells) => "<tr>" + cells.map((x) => "<td>" + x + "</td>").join("") + "</tr>").join("") +
  "</tbody></table></div></article></body>"
const userPage = (rows) => table(userSlug, ["User", "Game", "Points"], rows)
const avatar = "https://static-cdn.jtvnw.net/jtv_user_pictures/test-profile_image-300x300.png"
const account = (id) => ({
  id,
  login: "user" + id,
  display_name: "Player",
  profile_image_url: avatar,
})
const credentials = { clientId: "fixture", appToken: "test-app-token" }

test("Aggregate exact game names, stable IDs and archive without losing large values", () => {
  const identities = identify(["Old", "New", archive], [], {
    Old: { id: "52" },
    New: { id: "52" },
    [archive]: { id: "52" },
  })
  const rows = [
    row(archive, "Z", 1),
    row("Old", "A", 2),
    row("New", "A", 3),
    row("New", "A II", 4),
    row("B", "X", "9007199254740999"),
  ]
  const { cards, total } = aggregate(rows, identities)
  assert.equal(total, 9007199254741009n)
  assert.deepEqual(
    cards.map((c) => c.user),
    ["B", "Old", archive],
  )
  assert.deepEqual(
    cards[1].games.map((g) => g.points),
    ["5", "4"],
  )
  assert.deepEqual(
    aggregate(rows, identities, "source").cards.map((c) => c.user),
    ["Old", "B", archive],
  )
  assert.equal(cards[2].identity, undefined)
  assert.deepEqual([1, 2, 11, 21, 24, 35].map(gameCount), [
    "1 игра",
    "2 игры",
    "11 игр",
    "21 игра",
    "24 игры",
    "35 игр",
  ])
})

test("No approximate matches, reassigned logins or cross-platform merges", () => {
  const names = ["Alice", "Alicе", "A lice", "Old", "shared", "recycled", "hidden", "VK", archive]
  const users = [
    { type: "twitch", name: "alice", id: "1" },
    { type: "twitch", name: "shared", id: "4" },
    { type: "vk", name: "shared", id: "7" },
    { type: "twitch", name: "recycled", id: "9" },
    { type: "vk", name: "vk", id: "8" },
  ]
  const matches = identify(
    names,
    users,
    { hidden: { id: "3", hide: true } },
    { old: "1", recycled: "2" },
  )
  assert.deepEqual([...matches.keys()], ["Alice", "Old", "hidden"])
  assert.equal(matches.get("hidden").hidden, true)
  assert.equal(matches.get("Old").id, matches.get("Alice").id)
})

test("Validate headers and reject negative, fractional or malformed contributions", () => {
  for (const v of ["", "1.5", "-1", "12 34", "NaN", "3,000"])
    assert.throws(() => readContributions(userPage([["User", "Game", v]])))
  const source = userPage([["New", "Game", "12 345"]])
  assert.throws(() => readContributions(source.replace("<th>User", "<th>Nickname")))
  assert.equal(readContributions(source).rows[0].points, "12345")
  assert.throws(() => readContributions(source.replace(userSlug, slug)))
})

test("Batch unique Twitch IDs, reject untrusted avatars, keep no login or token", async () => {
  const ids = Array.from({ length: 102 }, (_, i) => String(i + 1))
  const batches = []
  const fetcher = async (url, opts) => {
    const u = new URL(url)
    assert.equal(u.origin + u.pathname, "https://api.twitch.tv/helix/users")
    assert.ok(!u.searchParams.has("login"))
    assert.match(opts.headers.Authorization, /^Bearer /)
    const batch = u.searchParams.getAll("id")
    batches.push(batch.length)
    return Response.json({
      data: batch
        .filter((id) => id !== "2")
        .map((id) =>
          id === "1"
            ? { ...account(id), profile_image_url: "https://invalid.example/secret.png" }
            : account(id),
        ),
    })
  }
  const { profiles } = await profilesFor([...ids, "1", "2"], { credentials, fetcher })
  assert.deepEqual(batches, [100, 2])
  assert.equal(profiles["1"].avatar, "")
  assert.equal(profiles["2"].missing, true)
  assert.equal(profiles["3"].avatar, avatar)
  assert.deepEqual(Object.keys(profiles["3"]).sort(), ["avatar", "checked", "missing"])
  const hit = await profilesFor(ids, { credentials, cache: profiles, fetcher })
  assert.equal(hit.hits, 102)
  assert.equal(batches.length, 2)
})

test("Interactive Twitch setup checks real access even with a warm cache", async (t) => {
  const privateDir = await mkdtemp(join(tmpdir(), "points-setup-"))
  t.after(() => rm(privateDir, { recursive: true, force: true }))
  let status,
    count = 0
  const options = {
    privateDir,
    credentials: {
      clientId: "example",
      clientSecret: "private-fixture",
      accounts: '{"one":{"id":"1"}}',
    },
    verifyProfiles: (check) => {
      status = check
    },
    fetcher: async (url, opts) => {
      count++
      if (count === 3) return new Response("", { status: 401 })
      if (count === 1) {
        assert.equal(url, "https://id.twitch.tv/oauth2/token")
        assert.equal(opts.body.get("client_secret"), "private-fixture")
        assert.equal(opts.body.get("grant_type"), "client_credentials")
        return Response.json({ access_token: "temporary-fixture" })
      }
      assert.equal(url, "https://api.twitch.tv/helix/users?id=1")
      assert.equal(opts.headers.Authorization, "Bearer temporary-fixture")
      return Response.json({ data: [account("1")] })
    },
  }
  const rows = [{ user: "one" }, { user: archive }]
  await resolvePeople(rows, options)
  assert.equal(status.reason, "")
  assert.equal(status.avatars, 1)
  await resolvePeople(rows, { ...options, verifyProfiles: undefined })
  assert.equal(count, 2)
  await resolvePeople(rows, options)
  assert.equal(count, 3)
  assert.equal(status.reason, "HTTP 401")
  assert.equal(status.avatars, 1)
  assert.doesNotMatch(await readFile(join(privateDir, "helix-cache.json"), "utf8"), /fixture/)
})

test("No stale profiles, fallback on auth and network failures, purge deleted account", async () => {
  const now = 1000000000
  const cache = {
    1: { avatar, checked: now - 7 * 3600000 },
    2: { avatar, checked: now - 24 * 3600000 },
  }
  for (const status of [401, 403, 429, 0]) {
    let count = 0
    const fetcher = async () => {
      count++
      if (!status) throw Error("private")
      return new Response("", { status })
    }
    const result = await profilesFor(["1", "2"], { now, credentials, cache, fetcher })
    assert.equal(result.profiles[1].avatar, avatar)
    assert.equal(result.profiles[2], undefined)
    assert.equal(count, 1)
    assert.doesNotMatch(result.reason, /private/)
  }
  const result = await profilesFor(["1"], {
    now,
    credentials,
    cache,
    fetcher: async () => Response.json({ data: [] }),
  })
  assert.equal(result.profiles[1].avatar, "")
  assert.equal(result.profiles[1].missing, true)
  assert.deepEqual(Object.keys((await profilesFor(["1"], { offline: true })).profiles), [])
})

test("Both pages reuse artwork, new rows, offline fallback, no repeated cards or private mapping", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "points-users-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const output = join(folder, "public"),
    root = join(folder, "games"),
    privateDir = join(folder, "private")
  const file = join(output, userSlug + ".html")
  await mkdir(dirname(file), { recursive: true })
  await cp("game-art", root, { recursive: true })
  await writeFile(join(output, slug + ".html"), table(slug, ["Game", "Points"], [["Cairn", "8"]]))
  const rows = [
    ["test_user", "Jedi Academy", "30000"],
    ["test_user", "Cairn", "40000"],
    ["&lt;user&gt;", "Unknown &amp; game", "3"],
    [archive, "Cairn", "1"],
  ]
  await writeFile(file, userPage(rows))
  const opts = {
    root,
    output,
    privateDir,
    offline: true,
    credentials: { accounts: JSON.stringify({ test_user: { id: "888812345" } }) },
  }
  const result = await enhancePointPages(opts)
  assert.equal(result.total, "70004")
  const first = await readFile(file, "utf8")
  assert.equal(first.match(/<details/g).length, 3)
  assert.equal(first.match(/<img /g).length, 6)
  assert.ok(first.includes('value="70000"') && first.includes("2 игры"))
  assert.ok(first.includes('src="/prefix/static/points/'))
  assert.ok(first.includes("&lt;user&gt;") && first.includes("Unknown &amp; game"))
  assert.doesNotMatch(first, /888812345|<details open|undefined|<user>/)
  await enhancePointPages(opts)
  assert.equal(await readFile(file, "utf8"), first)
  rows[0][2] = "90000"
  await writeFile(file, userPage(rows.reverse()))
  const updated = await enhancePointPages(opts)
  assert.equal(updated.total, "130004")
  assert.match(await readFile(file, "utf8"), /value="130000"/)
})
