import { createHostedHandler } from "./hosted.js";
export default { fetch: createHostedHandler() };
export type { Env } from "./config.js";
