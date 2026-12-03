import { Buffer } from "node:buffer";
/** Minimal NetEase adapter, derived from the MIT-licensed api-enhanced request
 * modules. See THIRD_PARTY_NOTICES.md and data/NETEASE_LICENSE.txt. */
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import rsa from "./data/netease-rsa.json" with { type: "json" };
import { isMap } from "./names.js";
import { integer, parseInteger } from "./track.js";
import type { Transport, UpstreamResponse } from "./transport.js";
export interface NeteaseOptions {
  cookie?: string;
  fetcher?: typeof fetch;
}
const aes = (text: string, key: string, mode: "cbc" | "ecb") => {
  const cipher = createCipheriv(
    "aes-128-" + mode,
    Buffer.from(key),
    mode === "cbc" ? Buffer.from("0102030405060708") : null,
  );
  return Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
};
function rawRsa(text: string): string {
  const modulus = BigInt("0x" + rsa.modulus);
  let base = BigInt("0x" + Buffer.from(text).toString("hex")),
    exponent = BigInt(rsa.exponent),
    result = 1n;
  for (; exponent > 0n; exponent >>= 1n) {
    if (exponent & 1n) result = (result * base) % modulus;
    base = (base * base) % modulus;
  }
  return result.toString(16).padStart(rsa.modulus.length, "0");
}
export function weapi(
  data: Record<string, unknown>,
  secret = Array.from(
    randomBytes(16),
    (n) =>
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[n % 62],
  ).join(""),
) {
  return {
    params: aes(
      aes(JSON.stringify(data), "0CoJUm6Qyw8W8jud", "cbc").toString("base64"),
      secret,
      "cbc",
    ).toString("base64"),
    encSecKey: rawRsa([...secret].reverse().join("")),
  };
}
export function eapi(path: string, data: Record<string, unknown>) {
  const text = JSON.stringify(data),
    digest = createHash("md5")
      .update(`nobody${path}use${text}md5forencrypt`)
      .digest("hex");
  return {
    params: aes(
      `${path}-36cd479b6b5-${text}-36cd479b6b5-${digest}`,
      "e82ckenh8dichen8",
      "ecb",
    )
      .toString("hex")
      .toUpperCase(),
  };
}
export function route(
  path: string,
  q: Record<string, string>,
): { uri: string; data: Record<string, unknown>; crypto: "weapi" | "eapi" } {
  const common = {
    s: q.keywords,
    type: q.type || 1,
    limit: q.limit || 30,
    offset: q.offset || 0,
  };
  switch (path) {
    case "/search":
      return { uri: "/api/search/get", data: common, crypto: "eapi" };
    case "/cloudsearch":
      return {
        uri: "/api/cloudsearch/pc",
        data: { ...common, total: true },
        crypto: "eapi",
      };
    case "/song/detail": {
      const ids = (q.ids ?? "").split(/\s*,\s*/).map((id) => parseInteger(id));
      if (
        ids.length === 0 ||
        ids.length > 1000 ||
        ids.some((id) => id === null || id <= 0)
      )
        throw new TypeError("Invalid song IDs");
      return {
        uri: "/api/v3/song/detail",
        data: { c: JSON.stringify(ids.map((id) => ({ id }))) },
        crypto: "weapi",
      };
    }
    case "/artists":
      return {
        uri: `/api/v1/artist/${validId(q.id)}`,
        data: {},
        crypto: "weapi",
      };
    case "/artist/songs":
      return {
        uri: "/api/v1/artist/songs",
        data: {
          id: validId(q.id),
          private_cloud: "true",
          work_type: 1,
          order: q.order || "hot",
          offset: q.offset || 0,
          limit: q.limit || 100,
        },
        crypto: "eapi",
      };
    case "/artist/album":
      return {
        uri: `/api/artist/albums/${validId(q.id)}`,
        data: { limit: q.limit || 30, offset: q.offset || 0, total: true },
        crypto: "weapi",
      };
    case "/album":
      return {
        uri: `/api/v1/album/${validId(q.id)}`,
        data: {},
        crypto: "weapi",
      };
    case "/comment/new": {
      const id = validId(q.id),
        sort = Number(q.sortType) || 99,
        pageNo = q.pageNo || 1,
        pageSize = q.pageSize || 20,
        sortType = sort === 1 ? 99 : sort;
      if (q.type !== undefined && q.type !== "0")
        throw new TypeError("Only song comments are supported");
      const cursor =
        sortType === 99
          ? String((Number(pageNo) - 1) * Number(pageSize))
          : sortType === 2
            ? "normalHot#" + (Number(pageNo) - 1) * Number(pageSize)
            : q.cursor || "0";
      return {
        uri: "/api/v2/resource/comments",
        data: {
          threadId: "R_SO_4_" + id,
          pageNo,
          showInner: true,
          pageSize,
          cursor,
          sortType,
        },
        crypto: "eapi",
      };
    }
    case "/comment/music":
      return {
        uri: `/api/v1/resource/comments/R_SO_4_${validId(q.id)}`,
        data: {
          rid: q.id,
          limit: q.limit || 20,
          offset: q.offset || 0,
          beforeTime: q.before || 0,
        },
        crypto: "weapi",
      };
    default:
      throw new TypeError("Unsupported NetEase route");
  }
}
function validId(raw: string) {
  const value = parseInteger(raw ?? "");
  if (value === null || value <= 0) throw new TypeError("Invalid ID");
  return raw;
}
export class NeteaseTransport implements Transport {
  private readonly fetcher: typeof fetch;
  private readonly cookies: Record<string, string> = {};
  private readonly deviceId: string;
  private readonly wnmcid: string;
  constructor(options: NeteaseOptions = {}) {
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
    this.deviceId = randomBytes(16).toString("hex");
    this.wnmcid = randomBytes(3).toString("hex") + "." + Date.now() + ".01.0";
    for (const pair of (options.cookie ?? "").split(";")) {
      const at = pair.indexOf("=");
      if (at > 0)
        this.cookies[pair.slice(0, at).trim()] = pair.slice(at + 1).trim();
    }
  }
  async request(
    path: string,
    query: Record<string, string>,
    signal: AbortSignal,
  ): Promise<UpstreamResponse> {
    const { uri, data, crypto: mode } = route(path, query),
      cookie = {
        ...this.cookies,
        __remember_me: "true",
        ntes_kaola_ad: "1",
        _ntes_nuid: this.cookies._ntes_nuid ?? this.deviceId,
        _ntes_nnid: this.cookies._ntes_nnid ?? this.deviceId + "," + Date.now(),
        WNMCID: this.wnmcid,
        WEVNSM: "1.0.0",
        osver: "16.2",
        deviceId: this.deviceId,
        os: "iPhone OS",
        channel: "distribution",
        appver: "9.0.90",
      };
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://music.163.com/",
      "User-Agent":
        mode === "weapi"
          ? "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36"
          : "NeteaseMusic 9.0.90/5038 (iPhone; iOS 16.2; zh_CN)",
    };
    let form: Record<string, string>, url: string;
    if (mode === "weapi") {
      form = weapi({
        ...data,
        e_r: false,
        csrf_token: this.cookies.__csrf ?? "",
      });
      headers.Cookie = Object.entries(cookie)
        .map(([key, value]) => key + "=" + value)
        .join("; ");
      url = "https://music.163.com/weapi/" + uri.slice(5);
    } else {
      const header: Record<string, string> = {
        osver: cookie.osver,
        deviceId: cookie.deviceId,
        os: cookie.os,
        appver: cookie.appver,
        versioncode: "140",
        mobilename: "",
        buildver: String(Math.trunc(Date.now() / 1000)),
        resolution: "1920x1080",
        __csrf: this.cookies.__csrf ?? "",
        channel: cookie.channel,
        requestId:
          Date.now() +
          "_" +
          Math.floor(Math.random() * 1000)
            .toString()
            .padStart(4, "0"),
      };
      for (const key of ["MUSIC_U", "MUSIC_A", "NMTID"])
        if (this.cookies[key]) header[key] = this.cookies[key];
      headers.Cookie = Object.entries(header)
        .map(
          ([key, value]) =>
            encodeURIComponent(key) + "=" + encodeURIComponent(value),
        )
        .join("; ");
      form = eapi(uri, { ...data, e_r: false, header });
      url = "https://interfacepc.music.163.com/eapi/" + uri.slice(5);
    }
    const response = await this.fetcher(url, {
      method: "POST",
      headers,
      body: new URLSearchParams(form),
      signal,
    });
    for (const value of response.headers.getSetCookie()) {
      const match = /^(MUSIC_A|NMTID|__csrf)=([^;]*)/.exec(value);
      if (match) this.cookies[match[1]] = match[2];
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    let body: unknown;
    try {
      body = JSON.parse(bytes.toString("utf8"));
    } catch {
      try {
        const decipher = createDecipheriv(
          "aes-128-ecb",
          Buffer.from("e82ckenh8dichen8"),
          null,
        );
        body = JSON.parse(
          Buffer.concat([decipher.update(bytes), decipher.final()]).toString(
            "utf8",
          ),
        );
      } catch {
        body = null;
      }
    }
    if (isMap(body) && body.code != null) body.code = Number(body.code);
    return { code: response.status, body };
  }
}
