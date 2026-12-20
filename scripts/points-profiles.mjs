import { readFile, writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"

export const archive = "неизвестно (архив)"
const numeric = (id) => typeof id === "string" && /^[1-9]\d{0,24}$/.test(id)
const validLogin = (name) => typeof name === "string" && /^[a-zA-Z0-9_]{1,25}$/.test(name)
const hour = 3600_000
const validAvatar = (value) => {
  if (
    typeof value !== "string" ||
    !/^https:\/\/(?:static-cdn|static)\.jtvnw\.net\/[a-zA-Z0-9_./-]+\.(?:png|jpg|jpeg|webp)$/i.test(
      value,
    ) ||
    value.includes("..")
  )
    return ""
  return value
}

export function identify(names, users, accounts = {}, history = {}) {
  const candidates = new Map()
  for (const user of users) {
    if (!validLogin(user.name)) continue
    const login = user.name.toLowerCase()
    if (!candidates.has(login)) candidates.set(login, new Set())
    const id = String(user.id)
    candidates.get(login).add(user.type === "twitch" && numeric(id) ? id : null)
  }
  const matched = new Map()
  for (const name of new Set(names)) {
    if (name === archive) continue
    if (Object.hasOwn(accounts, name)) {
      const rule = accounts[name]
      if (rule && numeric(rule.id)) matched.set(name, { id: rule.id, hidden: rule.hide === true })
      continue
    }
    if (!validLogin(name)) continue
    const ids = candidates.get(name.toLowerCase())
    const previous = history[name.toLowerCase()]
    if (numeric(previous) && (!ids || (ids.size === 1 && ids.has(previous))))
      matched.set(name, { id: previous })
    else if (!previous && ids?.size === 1 && !ids.has(null)) matched.set(name, { id: [...ids][0] })
  }
  // Opting out under one spelling also hides the other aliases for the same ID.
  const hidden = new Set(
    Object.values(accounts)
      .filter((r) => r?.hide === true)
      .map((r) => r.id),
  )
  for (const identity of matched.values()) identity.hidden = hidden.has(identity.id)
  return matched
}

async function request(url, options, fetcher) {
  const response = await fetcher(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(6500),
  })
  if (!response.ok) throw Error("HTTP " + response.status)
  return response.json()
}

// Only a server-side app token is used. No personal scopes, logins or archive names.
export async function profilesFor(
  ids,
  {
    now = Date.now(),
    fetcher = fetch,
    credentials = {},
    offline = false,
    cache = {},
    refresh = false,
  } = {},
) {
  const result = Object.create(null)
  const pending = []
  let hits = 0
  for (const id of new Set(ids)) {
    if (!numeric(id)) continue
    const old = Object.hasOwn(cache, id) && cache[id]
    const age = now - old?.checked
    if (age >= 0 && age < 23 * hour) {
      result[id] = {
        checked: old.checked,
        avatar: validAvatar(old.avatar),
        missing: old.missing === true,
      }
      if (age < 6 * hour && !refresh) {
        hits++
        continue
      }
    }
    pending.push(id)
  }
  const { clientId, appToken, clientSecret } = credentials
  let reason = "",
    loaded = 0
  if (pending.length) {
    if (offline) reason = "offline"
    else if (!clientId || !(appToken || clientSecret)) reason = "Helix not configured"
    else
      try {
        let token = appToken
        if (!token) {
          const body = new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: "client_credentials",
          })
          token = (
            await request("https://id.twitch.tv/oauth2/token", { method: "POST", body }, fetcher)
          ).access_token
        }
        if (!token) throw Error("Missing app token")
        for (let i = 0; i < pending.length; i += 100) {
          const batch = pending.slice(i, i + 100)
          const query = new URLSearchParams(batch.map((id) => ["id", id]))
          const { data } = await request(
            "https://api.twitch.tv/helix/users?" + query,
            { headers: { "Client-Id": clientId, Authorization: "Bearer " + token } },
            fetcher,
          )
          if (!Array.isArray(data)) throw Error("Invalid response")
          for (const id of batch) {
            const user = data.find((u) => u?.id === id && validLogin(u.login))
            // Prefer the ledger spelling. Only keep the official CDN reference.
            result[id] = {
              checked: now,
              avatar: validAvatar(user?.profile_image_url),
              missing: !user,
            }
            if (user) loaded++
          }
        }
      } catch (e) {
        reason = /^HTTP \d{3}$/.test(e.message) ? e.message : "Helix unavailable"
      }
  }
  return { profiles: result, hits, loaded, reason }
}

async function json(path, fallback) {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""))
  } catch (e) {
    if (e.code !== "ENOENT")
      console.warn("Points users: unavailable or malformed local profile source")
    return fallback
  }
}

export async function resolvePeople(
  rows,
  {
    privateDir = ".quartz-cache",
    credentials = {},
    offline = false,
    refresh = false,
    verifyProfiles,
    fetcher,
  } = {},
) {
  await mkdir(privateDir, { recursive: true })
  const config = await json(join(privateDir, "points-users.json"), {})
  let accounts = config.accounts ?? {}
  if (credentials.accounts) {
    try {
      accounts = JSON.parse(credentials.accounts)
    } catch {
      console.warn("Points users: invalid private account mapping")
      accounts = {}
    }
  }
  if (!accounts || typeof accounts !== "object" || Array.isArray(accounts)) accounts = {}
  const users = config.streamerUsers ? (await json(config.streamerUsers, {}))?.users : []
  // These IDs come from the local ledger integration, never the Helix response.
  // Retain an old login while it still occurs in the ledger. Never silently
  // assign that contribution to a new owner of a recycled login.
  const historyFile = join(privateDir, "streamer-identities.json")
  const history = (await json(historyFile, {})) ?? {}
  const matches = identify(
    rows.map((row) => row.user),
    Array.isArray(users) ? users : [],
    accounts,
    history,
  )
  const retained = new Map()
  for (const { user } of rows) {
    if (!validLogin(user) || Object.hasOwn(accounts, user)) continue
    const login = user.toLowerCase()
    const id = history[login] ?? matches.get(user)?.id
    if (numeric(id)) retained.set(login, id)
  }
  if (config.streamerUsers)
    await writeFile(historyFile, JSON.stringify(Object.fromEntries(retained)), { mode: 0o600 })
  const path = join(privateDir, "helix-cache.json")
  const ids = [...matches.values()].filter((p) => !p.hidden).map((p) => p.id)
  const { profiles, hits, loaded, reason } = await profilesFor(ids, {
    cache: (await json(path, {})) ?? {},
    credentials,
    offline,
    refresh: refresh || Boolean(verifyProfiles),
    fetcher,
  })
  await writeFile(path, JSON.stringify(profiles), { mode: 0o600 })
  for (const identity of matches.values()) {
    const profile = profiles[identity.id]
    identity.twitch = !identity.hidden && !profile?.missing
    identity.avatar = identity.twitch ? profile?.avatar || "" : ""
  }
  const summary = {
    accountIds: new Set(ids).size,
    hits,
    loaded,
    avatars: Object.values(profiles).filter((p) => p.avatar).length,
  }
  console.log("Points profiles:", summary)
  verifyProfiles?.({ ...summary, reason })
  if (reason) console.warn("Points profiles:", reason, "— using valid cache or initials")
  return matches
}
