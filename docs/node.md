# Node.js 与模块用法

[文档导航](README.md) · [接口](api.md) · [配置](configuration.md)

需要 Node.js 22 或更新版本，并已准备独立的上游 API。上游部署入口见 [上游指南](upstream.md)。以下命令在源码仓库根目录运行；日常部署也可直接使用 [Docker](docker.md)。

## 运行 HTTP 服务

```bash
npm ci
npm run build
npm start
```

默认上游为 `http://127.0.0.1:3000`，其他地址设置 `WYY_API_BASE_URL`。服务监听 `0.0.0.0:8383`，请求地址为 `http://localhost:8383/comments`。外部设备使用服务器的 IP 或域名，确保对应端口可达。停止服务使用 `Ctrl+C`，长期运行可交给系统服务管理器或进程管理器。

使用环境文件：

```bash
cp examples/node.env.example .env
node --env-file=.env dist/node.js
```

先编辑自己的配置再启动。`npm start` 本身不会自动读取 `.env`。环境文件中的值使用实际服务名 `API_USERNAME` / `API_PASSWORD`，不使用 Compose 的 `REVIEW_API_USERNAME` / `REVIEW_API_PASSWORD`。

Node.js 还会读取当前工作目录的 `config.conf`，格式与覆盖顺序见 [配置文件说明](configuration.md#nodejs-配置文件)。相对别名路径也相对于工作目录，使用服务管理器时应明确工作目录或使用绝对路径。配置和别名在启动时读取，修改后需重启。

## 打包与安装 npm 模块

当前提供源码打包及 GitHub Release 的 `.tgz` 附件；**没有在 npm 注册表发布本包**，不要直接把 `npm install music-review-api` 当作本项目的安装方式。

在源码目录生成包：

```bash
npm ci
npm pack
```

`prepack` 会自动构建 `dist`。在另一个项目中安装生成的文件（将路径和版本替换为实际值）：

```bash
npm install /absolute/path/music-review-api-1.4.4.tgz
```

包内含可执行命令 `music-review-api`、ESM 入口与类型声明。安装本地依赖后可以使用 `npx --no-install music-review-api` 启动 HTTP 服务。源码之外的运行配置需由自己的部署提供，不会写进 tarball。

## 创建接口实例

```ts
import { createReviewApi } from "music-review-api";

const api = createReviewApi({
  upstream: "http://127.0.0.1:3000",
  mapEmoji: true,
});
const url = new URL("https://example.test/comments");
url.search = new URLSearchParams({
  title: "歌曲名称",
  artist: "艺人名称",
  duration: "241",
}).toString();
const response = await api.fetch(new Request(url));
console.log(response.status, await response.json());
```

`api.fetch()` 接受标准 `Request`，返回标准 `Response`，可嵌入自己的路由适配层；示例域名只是请求对象的地址，不是上游。建议复用实例，让内存缓存和进行中的请求合并生效。

| `ReviewApiOptions`     | 用途                                                  |
| ---------------------- | ----------------------------------------------------- |
| `upstream`             | api-enhanced 根地址；省略时为 `http://127.0.0.1:3000` |
| `username`、`password` | 访问令牌输入，默认空                                  |
| `mapEmoji`             | 默认 `true`                                           |
| `aliases`              | `SongAliases`、JSON 文本或以歌曲 ID 为键的对象        |
| `cursorSecret`         | 非空稳定签名密钥                                      |
| `log`                  | 日志回调；模块默认不输出，HTTP 入口会写入控制台       |
| `fetcher`              | 自定义标准 `fetch` 实现，需支持 AbortSignal           |
| `transport`            | 完整替换上游传输层，需实现导出的 `Transport` 接口     |

`createReviewApi()` 不自动读取进程环境或配置文件。如需从环境构建：

```ts
import { createReviewApi, optionsFromEnv } from "music-review-api";
const api = createReviewApi(optionsFromEnv(process.env));
```

`optionsFromEnv` 不读取 `PORT`、`config.conf` 或别名文件；这些由 Node.js HTTP 入口处理。模块层直接提供解析后的 `aliases` 即可。

其他导出包括 `ReviewApi`、`SongLookup`、`SongAliases`、`ApiEnhancedTransport`、`mapCommentEmoji`、`mapCommentListEmoji`、`emojiMap` 和类型声明。底层查找入口示例：

```ts
import { SongLookup, ApiEnhancedTransport } from "music-review-api";
const lookup = new SongLookup(
  new ApiEnhancedTransport("http://127.0.0.1:3000"),
);
const id = await lookup.find({
  title: "歌曲名称",
  artist: "艺人名称",
  album: "",
  duration: 241,
});
```

`find` 返回歌曲 ID 或 `null`，请求异常也可能抛出错误；HTTP 接口会把相应错误转换为状态码。底层接口的参数与类型以包内声明和 [src/index.ts](../src/index.ts) 为准。

## 嵌入自己的 Worker

在自己的 Worker 项目安装本地 tarball 后，可以创建入口：

```ts
export { default } from "music-review-api/worker";
```

让自己的 Wrangler 配置指向该入口，运行时变量沿用 [Workers 教程](workers.md)。无需自己嵌入时，直接 Fork 仓库部署更简单。

## 开发命令

| 命令                                      | 说明                                                        |
| ----------------------------------------- | ----------------------------------------------------------- |
| `npm ci`                                  | 按锁文件安装依赖                                            |
| `npm run check`                           | TypeScript 类型检查                                         |
| `npm run build`                           | 构建 `dist`，供 Node.js / npm 包使用                        |
| `npm start`                               | 运行已构建的 Node.js 服务                                   |
| `npm run build:container`                 | 用 esbuild 生成 `.container-build/server.mjs`，包含运行依赖 |
| `npm test`                                | 自动生成容器包后运行匹配、接口及 Node.js 集成测试           |
| `npm run test:vercel`                     | 构建并检查 Vercel 入口、环境变量、接口与跨实例分页          |
| `npm run dev`                             | Wrangler 本地 Workers 运行时                                |
| `npm run worker:build`                    | Worker 部署前的打包检查，不发布                             |
| `npm run test:worker`                     | 构建并使用 workerd 验证 Worker 入口                         |
| `npm run format` / `npm run format:check` | 代码格式化 / 检查                                           |
| `npm run validate`                        | 类型、格式、测试、Worker 与 npm 打包清单检查                |
| `npm pack`                                | 构建并生成可安装 tarball                                    |
| `npm run deploy`                          | 实际部署到 Cloudflare，需要自己的账户授权                   |

测试用例使用模拟上游与兼容性参考数据，覆盖正例和误匹配保护。容器 CI 分别构建 amd64 / arm64 并执行运行时检查。执行测试或构建不会自动发布新版本或镜像。
