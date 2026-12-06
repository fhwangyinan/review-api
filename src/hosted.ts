import {
  Logger,
  logOptions,
  logRequest,
  diagnostic,
  errorFields,
} from "./logging.js";
import { createReviewApi, type ReviewApi } from "./service.js";
import { optionsFromEnv, type Env } from "./config.js";

// Each hosted entry keeps its own warm-instance cache; cursors remain stateless.
export function createHostedHandler() {
  let previousKey: string | undefined, api: ReviewApi | undefined;
  return async (request: Request, env: Env): Promise<Response> => {
    const failure = (error: unknown, body: unknown) => {
      let logger: Logger;
      try {
        logger = new Logger(
          logOptions(env as Record<string, string | undefined>),
        );
      } catch {
        logger = new Logger(logOptions({}));
      }
      return logRequest(logger, request, undefined, async () => {
        diagnostic("error", "service.configuration_failed", errorFields(error));
        return Response.json(body, { status: 500 });
      });
    };
    try {
      if (
        (!env.REVIEW_API_SOURCE_ORDER ||
          env.REVIEW_API_SOURCE_ORDER.split(",").some(
            (source) => source.trim().toLowerCase() === "netease",
          )) &&
        !env.WYY_API_BASE_URL?.trim()
      )
        return failure(new TypeError("Missing upstream configuration"), {
          error: "WYY_API_BASE_URL is required. Configure an api-enhanced URL.",
        });
      const options = optionsFromEnv(env),
        logging = logOptions(env as Record<string, string | undefined>),
        key = JSON.stringify([options, logging]);
      if (!api || previousKey !== key) {
        api = createReviewApi({ ...options, logger: new Logger(logging) });
        previousKey = key;
      }
      return await api.fetch(request);
    } catch (error) {
      return failure(error, { error: "Invalid service configuration" });
    }
  };
}
