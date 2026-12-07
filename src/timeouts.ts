export const defaultTimeouts = {
  requestTimeoutMs: 5000,
  sourceTimeoutMs: 12000,
  totalTimeoutMs: 30000,
} as const;

export type Timeouts = {
  -readonly [K in keyof typeof defaultTimeouts]: number;
};

export const timeoutVariables = {
  requestTimeoutMs: "REVIEW_API_REQUEST_TIMEOUT_MS",
  sourceTimeoutMs: "REVIEW_API_SOURCE_TIMEOUT_MS",
  totalTimeoutMs: "REVIEW_API_TOTAL_TIMEOUT_MS",
} as const;

export function resolveTimeouts(options: Partial<Timeouts>): Timeouts {
  const result: Timeouts = { ...defaultTimeouts };
  for (const key of Object.keys(defaultTimeouts) as (keyof Timeouts)[]) {
    result[key] = options[key] ?? defaultTimeouts[key];
    if (
      !Number.isSafeInteger(result[key]) ||
      result[key] < 1 ||
      result[key] > 300000
    )
      throw new TypeError(`Invalid ${timeoutVariables[key]}`);
  }
  return result;
}
