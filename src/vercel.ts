import { createHostedHandler } from "./hosted.js";
const handle = createHostedHandler();

export default {
  async fetch(request: Request): Promise<Response> {
    const response = await handle(request, process.env);
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
};
