import { setTimeout as sleep } from "node:timers/promises"

export function normalize(name) {
  return name
    .replace(/[™®©]/gu, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’ʼ]/gu, "'")
    .replace(/[‐‑‒–—−]/gu, "-")
    .replace(/\s*-\s*/gu, "-")
    .replace(/\s+/gu, " ")
    .trim()
}

let next = 0
let cooldown = 0
const cdns = ["shared.akamai.steamstatic.com", "shared.fastly.steamstatic.com"]
const grid = "www.steamgriddb.com"
async function request(url, image = false) {
  const { protocol, hostname, port, username, password } = new URL(url)
  const hosts = image
    ? [...cdns, "cdn2.steamgriddb.com"]
    : [grid, "store.steampowered.com", "api.steampowered.com"]
  if (protocol !== "https:" || port || username || password || !hosts.includes(hostname))
    throw Error("Invalid provider URL")
  if (Date.now() < cooldown) throw Error("Provider rate limit")
  const limit = image ? 8 * 1024 * 1024 : 2 * 1024 * 1024
  for (let attempt = 0; attempt < 2; attempt++) {
    await sleep(Math.max(0, next - Date.now()))
    next = Date.now() + 350
    const response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(7500),
      headers: hostname === grid ? { Authorization: "Bearer " + process.env.STEAMGRIDDB_KEY } : {},
    })
    if (response.status === 429) cooldown = Date.now() + 60000
    if (!response.ok) {
      await response.body?.cancel()
      if (response.status >= 500 && !attempt) {
        await sleep(900)
        continue
      }
      throw Error("HTTP " + response.status)
    }
    if (
      Number(response.headers.get("content-length")) > limit ||
      (image && !response.headers.get("content-type")?.startsWith("image/"))
    ) {
      await response.body?.cancel()
      throw Error("Invalid asset response")
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      bytes += chunk.length
      if (bytes > limit) throw Error("Download limit")
      chunks.push(chunk)
    }
    const body = Buffer.concat(chunks)
    return image ? body : JSON.parse(body.toString())
  }
}

export const download = (url) => request(url, true)

export async function searchSteam(name) {
  const language = /\p{Script=Cyrillic}/u.test(name) ? "russian" : "english"
  const query = new URLSearchParams({ term: name.replace(/[’‘]/g, "'"), l: language, cc: "us" })
  const result = await request("https://store.steampowered.com/api/storesearch/?" + query)
  const candidates = result.items
    .filter((x) => x.type === "app" && Number.isSafeInteger(x.id))
    .map(({ id, name }) => ({ id, name }))
  const exact = candidates.filter((x) => normalize(x.name) === normalize(name))
  if (result.total > result.items.length && exact.length)
    return { candidates, appId: null, language }
  return { candidates, appId: exact.length === 1 ? exact[0].id : null, language }
}

export async function steamGame(appId, language = "english") {
  if (!Number.isSafeInteger(appId) || appId <= 0) throw Error("Invalid Steam AppID")
  const input = {
    ids: [{ appid: appId }],
    context: { language, country_code: "US" },
    data_request: { include_assets: true, include_screenshots: true },
  }
  const data = await request(
    "https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=" +
      encodeURIComponent(JSON.stringify(input)),
  )
  const game = data.response?.store_items?.[0]
  if (game?.appid !== appId || game.type !== 0 || !game.name)
    throw Error("Not a verified Steam base game: " + appId)
  const a = game.assets
  function urls(fields) {
    if (!a?.asset_url_format?.startsWith("steam/apps/" + appId + "/")) return []
    return fields.flatMap((field) => {
      if (!a[field] || !/^[\w./-]+$/.test(a[field]) || a[field].includes("..")) return []
      const path = a.asset_url_format.replace("$" + "{FILENAME}", a[field])
      return cdns.map((host) => "https://" + host + "/store_item_assets/" + path)
    })
  }
  const background = urls(["library_hero", "library_hero_2x"])
  const shot = game.screenshots?.all_ages_screenshots?.[0]?.filename
  if (!background.length && shot?.startsWith("steam/apps/" + appId + "/ss_")) {
    const root = "https://" + cdns[0] + "/store_item_assets/"
    background.push(root + shot, root + shot.replace(".jpg", ".1920x1080.jpg"))
  }
  return { name: game.name, thumbnail: urls(["header", "header_2x"]), background }
}

// Never send the API key to a CDN. Use an explicit Grid ID for non-Steam titles.
export async function gridArtwork({ gridId, appId }, layer) {
  const id = gridId ?? appId
  if (!Number.isSafeInteger(id) || id < 1) throw Error("Invalid Grid game")
  const kind = layer === "thumbnail" ? "grids" : "heroes"
  const path = kind + "/" + (gridId ? "game" : "steam") + "/" + id
  const result = await request(
    "https://" + grid + "/api/v2/" + path + "?types=static&nsfw=false&humor=false",
  )
  const pick = result.data?.find(
    (x) =>
      !x.nsfw &&
      !x.humor &&
      x.width / x.height >= (kind === "grids" ? 2 : 2.4) &&
      (kind !== "grids" || x.width / x.height < 2.25) &&
      x.url?.startsWith("https://cdn2.steamgriddb.com/"),
  )
  return pick && { url: pick.url, credit: pick.author?.name, id: pick.id }
}
