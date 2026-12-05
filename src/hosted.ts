import { createReviewApi, type ReviewApi } from "./service.js";
import { optionsFromEnv, type Env } from "./config.js";

// Each hosted entry keeps its own warm-instance cache; cursors remain stateless.
export function createHostedHandler() {
  let previousKey: string | undefined, api: ReviewApi | undefined;
  return async (request: Request, env: Env): Promise<Response> => {
    try {
      if (
        (!env.REVIEW_API_SOURCE_ORDER ||
          env.REVIEW_API_SOURCE_ORDER.split(",").some(
            (source) => source.trim().toLowerCase() === "netease",
          )) &&
        !env.WYY_API_BASE_URL?.trim()
      )
        return Response.json(
          {
            error:
              "WYY_API_BASE_URL is required. Configure an api-enhanced URL.",
          },
          { status: 500 },
        );
      const options = optionsFromEnv(env),
        key = JSON.stringify(options);
      if (!api || previousKey !== key) {
        api = createReviewApi({
          ...options,
          log: (message) => console.log(message),
        });
        previousKey = key;
      }
      return await api.fetch(request);
    } catch (error) {
      console.error("Review API configuration failed");
      return Response.json(
        { error: "Invalid service configuration" },
        { status: 500 },
      );
    }
  };
}
