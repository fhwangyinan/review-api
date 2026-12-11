# 发布到 GHCR 与 Docker Hub

[文档导航](README.md) · [镜像下载](image-mirrors.md) · [Docker 部署](docker.md)

本项目默认发布到 GHCR。维护者可配置 Docker Hub 凭据，让同一份构建同时发布到两个仓库，保留主服务、QQ、酷狗三个镜像的版本标签、`latest` 标签及 `amd64` / `arm64` 架构。实现方式参考 [Docker 官方双仓库发布说明](https://docs.docker.com/build/ci/github-actions/push-multi-registries/)。

**Docker Hub 发布需要完成下面的配置并成功运行一次工作流。首次发布验证前，不要把文中的占位地址作为已经可用的下载地址。** 默认部署模板继续使用 GHCR，不会自动切换现有用户的镜像地址。

## 1. 创建 Docker Hub 账号与公开仓库

1. 登录 [Docker Hub](https://hub.docker.com/)，没有账号时先注册并验证邮箱。
2. 记下自己的 Docker ID，即 Docker Hub 用户名；它可以与 GitHub 用户名不同。个人发布时，镜像的 namespace 就用这个用户名。
3. 在该用户名下创建名为 `review-api` 的 **Public** 仓库。三个服务共用一个仓库，用 `latest`、`qq-latest`、`kugou-latest` 等标签区分。

例如用户名是 `exampleuser`，镜像仓库就是 `exampleuser/review-api`。该名字只演示结构，不是本项目已发布的公共地址。组织发布则使用组织名作为 namespace，登录账号需有该仓库的推送权限。

## 2. 生成访问令牌

在 [Docker Home](https://app.docker.com/) 进入右上角头像 → **Account settings → Personal access tokens → Generate new token**：

- 描述可填 `review-api-github-actions`。
- 选择允许读取和推送镜像的仓库权限（Read / Write），不需要删除权限或 Cloud Sandboxes 权限。
- 按自己的维护周期设置有效期；过期后需要生成新令牌并更新 GitHub Secret。
- 生成后将令牌直接保存到下一步的 GitHub Secret。令牌只显示一次，不要发到聊天、写进 Compose、提交到仓库或放进普通变量。

具体页面与权限名称以 [Docker 官方 PAT 教程](https://docs.docker.com/security/access-tokens/personal-access-tokens/) 为准。这里的令牌用于 GitHub 自动发布，不是评论 API 的访问令牌，普通部署者拉取公开镜像不需要它。

## 3. 配置 GitHub Actions

在本项目或自己的 fork 中进入 **Settings → Secrets and variables → Actions**，填写：

| 位置 | 名称 | 填什么 |
| --- | --- | --- |
| **Secrets** → New repository secret | `DOCKERHUB_TOKEN` | 上一步生成的 Docker Hub 访问令牌 |
| **Variables** → New repository variable | `DOCKERHUB_USERNAME` | 生成令牌的 Docker Hub 用户名，不是邮箱 |
| **Variables** → New repository variable | `DOCKERHUB_NAMESPACE` | 镜像所属的用户名或组织名，使用小写；个人发布时与上一项相同 |

建议先设置 Secret 和用户名，最后设置 namespace。`DOCKERHUB_NAMESPACE` 非空即启用双仓库发布；没有配置时仍只发布 GHCR。配置了 namespace，但缺少用户名或令牌时，工作流会明确报错，不会静默跳过。GitHub 操作入口见 [官方 Secrets 说明](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)。

这些是 **GitHub 仓库的 Actions 配置**，不是 Vercel 环境变量，也不是 NAS 的 `.env`。GHCR 继续使用工作流自带的 `GITHUB_TOKEN`，不用另建 GHCR 令牌。

## 4. 发布与验证

配置完成后，在 GitHub **Actions → Publish container images → Run workflow** 选择包含该配置的分支，可发布当前版本；以后推送与 `package.json` 版本一致的 `vX.Y.Z` 标签也会触发。手动运行会更新对应版本与 `latest` 标签，应选择自己实际准备发布的代码。

工作流先验证代码，再为每个服务构建一次，将同一构建推送到两个仓库，检查各标签包含 `amd64` 和 `arm64`，并运行容器检查。不要仅看到任务已启动就修改用户的部署地址；应等待整个发布工作流成功，再确认 Docker Hub 仓库对未登录用户可见、镜像可拉取。

成功发布后，Docker Hub 地址的结构为：

| 服务 | 可变标签 | 固定版本标签 |
| --- | --- | --- |
| 主服务 | `你的namespace/review-api:latest` | `你的namespace/review-api:X.Y.Z` |
| QQ | `你的namespace/review-api:qq-latest` | `你的namespace/review-api:qq-X.Y.Z` |
| 酷狗 | `你的namespace/review-api:kugou-latest` | `你的namespace/review-api:kugou-X.Y.Z` |

将占位符换成实际 namespace 和已发布版本。镜像名可显式加 `docker.io/` 前缀。通过 `docker buildx imagetools inspect 实际镜像地址` 查看清单和架构，再按 [Docker 部署](docker.md) 拉取并重新创建容器。

api-enhanced 是独立上游，不包含在这三个镜像中；其镜像仍按上游官方地址部署，访问 GHCR 有困难时可单独使用 [国内镜像通道](image-mirrors.md)。发布本项目的三个镜像到 Docker Hub，不会自动迁移第四个服务。

## 下载网络与故障处理

Docker Hub 便于使用现有的 Docker Hub 镜像缓存，但实际速度取决于部署网络和镜像服务；不保证国内直连可用。它还存在 [拉取额度与限流](https://docs.docker.com/docker-hub/usage/)，多人共用出口时可能遇到 `429`。

发布时遇到 `unauthorized` 或 `denied`，检查 Docker ID、令牌是否过期、是否有推送权限，以及 namespace 和公开仓库是否属于该账号或其组织。需要暂停 Docker Hub 发布时，移除 `DOCKERHUB_NAMESPACE` 变量；保留原 GHCR 发布配置即可。
