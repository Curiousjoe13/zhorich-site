import { loadQuartzConfig, loadQuartzLayout } from "./quartz/plugins/loader/config-loader"

const config = await loadQuartzConfig(
  process.env.QUARTZ_LOCAL_ROOT === "1" ? { baseUrl: "127.0.0.1" } : undefined,
)
export default config
export const layout = await loadQuartzLayout()
