# MyAnimeLife

当前项目版本：**1.10.0**。项目采用语义化版本：新增功能提升次版本号，Bug 修复、视觉调整和性能优化提升补丁号；主版本仅在明确要求时提升。版本规则与推荐算法说明见 [`docs/`](docs/README.md)。

一个可以通过 GitHub Template 生成个人副本的番剧档案仓库，同时包含展示站、本地管理页和 Bangumi Scout 油猴脚本。完整记录集中保存在 `data/anime.jsonl`，轻量索引保存在 `data/anime-index.jsonl`，正在追的番剧进度（含评分与 `watchedEpisode` 集数）独立保存在 `data/watching.jsonl`，Bangumi 评分与标签的个人缓存保存在 `data/bangumi-cache.jsonl`；模板另外预置 `admin/bangumi-public-catalog.json` 与 `admin/bangumi-public.json`，让新用户无需首次下载即可搜索索引并读取公共 Bangumi 元数据。GitHub Actions 在部署时校验数据、套用模板并生成 GitHub Pages 静态网站。

## 快速开始：5 分钟启用

第一次使用请按下面的顺序操作。**先创建个人数据仓库，再启用 Pages，最后配置 Token 和油猴脚本。**

### 1. 用模板创建个人数据仓库

打开 [`Use this template`](https://github.com/zjsycwmrbig/MyAnimeLife/generate)，选择 **Create a new repository**，创建你自己的仓库，例如 `my-anime-life`。

请使用 **Use this template**，不要直接 Fork 上游仓库。模板创建会从当前空白模板生成独立仓库，不会把上游历史中的个人记录带过来。创建完成后确认以下两个文件仍为空：

```text
data/anime.jsonl
data/anime-index.jsonl
```

### 2. 启用 GitHub Pages

进入你自己的数据仓库：

```text
Settings → Pages → Build and deployment → Source → GitHub Actions
```

然后进入仓库的 **Actions** 页面，等待 `Deploy GitHub Pages` 工作流完成。第一次部署可能需要几分钟。

部署完成后，展示页和在线管理页地址通常是：

```text
展示页： https://<你的用户名>.github.io/<仓库名>/
管理页： https://<你的用户名>.github.io/<仓库名>/admin/
```

Pages 使用工作流自带的 `GITHUB_TOKEN` 部署，**不需要为 Pages 额外创建个人 Token**。如果 Actions 没有自动运行，请检查仓库的 Actions 是否被允许，并确认提交到了当前默认分支。

Pages 工作流会忽略 README/Markdown、测试、油猴脚本、备份文件和无关工作流等不会进入站点的改动；数据、模板、配置和构建脚本的提交仍会正常重新生成并部署静态页面。依赖安装使用 npm 离线缓存，并关闭审计、资金提示和安装脚本，以减少数据提交时的无效等待。完整测试仍建议在本地执行 `npm run check:all`。

模板能够预先写入工作流所需的权限声明：`.github/workflows/pages.yml` 已声明 `contents: read`、`pages: write` 和 `id-token: write`，所以新仓库不需要手动给 Pages 配置个人 Token。模板无法替用户修改 GitHub 仓库级设置；第一次使用仍需要在 `Settings → Pages` 将来源设为 **GitHub Actions**，并确认 `Settings → Actions → General` 允许工作流运行。若你把默认分支改成了 `main` 以外的名称，工作流也会自动识别仓库默认分支部署。

### 3. 创建 GitHub Fine-grained Token

在线管理页和油猴脚本只有在需要写入个人数据仓库时才需要 Token。推荐创建细粒度 Token，不要使用拥有全部仓库权限的 Classic Token。

打开 GitHub 的 [Fine-grained personal access token 创建页](https://github.com/settings/personal-access-tokens/new)，按下面设置：

1. `Token name`：填写便于识别的名称，例如 `MyAnimeLife browser`。
2. `Expiration`：选择合适的过期时间；过期后重新创建并替换即可。
3. `Resource owner`：选择你的 GitHub 账号。
4. `Repository access`：选择 **Only select repositories**，只勾选你的个人数据仓库，例如 `my-anime-life`。
5. `Repository permissions`：将 **Contents** 设置为 **Read and write**；`Metadata: Read-only` 会由 GitHub 自动附带。
6. 只有需要在在线管理页执行“从模板更新管理页”时，才额外将 **Workflows** 设置为 **Read and write**。
7. 点击 **Generate token**，Token 只会完整显示一次，请立即复制保存到密码管理器中。

权限对照如下：

| 使用场景 | 是否需要 Token | 最小权限 |
| --- | --- | --- |
| 浏览展示页、浏览在线管理页、搜索索引 | 否 | 无 |
| 油猴脚本保存评分、短评和番剧数据 | 是 | `Contents: Read and write` |
| 在线管理页编辑、批量加入、删除、同步 | 是 | `Contents: Read and write` |
| 在线管理页“从模板更新管理页” | 是 | `Contents: Read and write` + `Workflows: Read and write` |
| GitHub Pages 自动部署 | 否 | 使用 Actions 自带权限，不使用个人 Token |

不要授予 `Administration`、`Pages`、`Actions` 等无关权限。Token 只需要访问你的**个人数据仓库**，不要选择公开模板仓库 `zjsycwmrbig/MyAnimeLife`。

### 4. 连接在线管理页

打开你的 `/admin/` 管理页，点击右上角 **GitHub 连接设置**：

1. 仓库填写 `你的用户名/你的仓库名`，例如 `alice/my-anime-life`。
2. 分支填写实际存放数据的分支，默认是 `main`。
3. 粘贴刚才创建的 Token。
4. 点击 **检查连接**，看到仓库可读写后即可使用批量管理和同步。

Token 只保存在当前浏览器当前站点的本地缓存中，不会写入仓库、URL、日志或分享链接。不要在公共电脑上保存 Token；需要清除时，在连接设置中点击“清除 Token”。

管理页的仓库和分支设置会按当前 GitHub Pages 仓库隔离保存。例如你先打开 `alice/old-list`，之后再打开 `alice/new-list`，新页面不会继续使用旧仓库的管理缓存；这可以避免“展示页是空的，但管理页显示了另一仓库记录”的误判。Token 仍可在同一浏览器中复用，因为 Token 只是访问权限，不代表当前要管理的仓库。

### 5. 安装并配置油猴脚本

先安装 [Tampermonkey](https://www.tampermonkey.net/)，再点击下面的脚本安装链接：

**[点击安装 Bangumi Scout 油猴脚本](https://raw.githubusercontent.com/zjsycwmrbig/MyAnimeLife/main/userscript/dist/anime-index.user.js)**

安装后打开 Tampermonkey 的脚本菜单，进入 **Bangumi Scout 设置**，填写同一个个人数据仓库、分支和 Token。打开普通番剧页即可识别当前作品；打开 B 站个人追番页，点击识别后可以自动翻页并批量导入。

完整的识别模式、缓存、B 站批量导入和油猴设置说明见 [`userscript/README.md`](userscript/README.md)。

### 首次使用检查清单

- [ ] 个人仓库由 **Use this template** 创建，而不是直接 Fork
- [ ] `data/anime.jsonl` 和 `data/anime-index.jsonl` 初始为空
- [ ] `Settings → Pages` 的 Source 已设置为 `GitHub Actions`
- [ ] `Deploy GitHub Pages` 工作流成功完成
- [ ] Fine-grained Token 只选择个人数据仓库
- [ ] `Contents` 权限为 `Read and write`
- [ ] 在线管理页或油猴设置中的仓库地址、分支和 Token 已通过连接检查

## 先看效果

MyAnimeLife 把“发现番剧、记录感受、回顾数据”放在同一条流程里。下面的截图来自仓库内的可复现页面和 UI 测试素材：

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/showcase-home.png" alt="番剧档案展示首页" /></td>
    <td width="50%"><img src="docs/screenshots/showcase-detail.png" alt="番剧详情页" /></td>
  </tr>
  <tr>
    <td align="center"><b>展示首页</b><br />封面墙、评分、短评摘要、搜索和筛选</td>
    <td align="center"><b>详情页</b><br />评分、评价、备注、季度和外部索引</td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/showcase-admin-cards.png" alt="管理页索引卡片视图和批量录入" /></td>
    <td width="50%"><img src="docs/screenshots/showcase-userscript.png" alt="Bangumi Scout 油猴脚本识别界面" /></td>
  </tr>
  <tr>
    <td align="center"><b>在线管理页</b><br />索引卡片流、分页、批量评分和评价</td>
    <td align="center"><b>油猴识别面板</b><br />页面识别、候选匹配和一键保存</td>
  </tr>
</table>

<p align="center"><img src="docs/screenshots/showcase-settings.png" alt="Bangumi Scout 设置与 GitHub 仓库引导" width="520" /></p>
<p align="center"><b>设置与接入引导</b><br />配置个人数据仓库、分支、Token 和 Pages，脚本会逐步检查接入状态。</p>

```mermaid
flowchart LR
  A[打开番剧页面] --> B[Bangumi Scout 识别]
  B --> C{选择候选}
  C --> D[评分 / 短评 / 备注]
  D --> E[写入 anime.jsonl]
  E --> F[重建 anime-index.jsonl]
  F --> G[GitHub Pages 展示与统计]
```

> 图片只是展示用的 UI 素材，不包含模板仓库的个人记录。真正使用时，展示页会读取你自己的 `data/anime.jsonl`。

仓库中的数据和模板彼此独立：

```text
data/anime.jsonl + data/anime-index.jsonl + templates/<current>/ = dist/*
data/anime.jsonl + data/anime-index.jsonl <-> userscript/ = Bangumi Scout
```

因此替换模板不需要迁移个人记录，修改个人记录也不会触碰页面代码。

## 页面能力

- 首页展示全部番剧、封面、评分、作品年份、季度、评价摘要和匹配状态；公开页面中的日期指作品年代，不使用记录更新时间代替
- 封面优先使用记录中的地址；旧的 `http` 地址会在构建时升级为 `https`，缺少封面的 Bangumi 记录会在展示页按需恢复并缓存
- 支持标题、评价、备注和跨站索引 ID 搜索
- 我的记录支持关键词、内容状态、评分范围、作品年份和收录日期组合筛选，并可切换收录时间、修改时间、评分、作品年份和标题的正倒序
- 每部番剧有独立详情页，底部会根据 Bangumi 公共标签和个人标签缓存计算相似推荐；默认隐藏已收录作品，可切换查看全部，并按共同标签数量排序、分页展示
- 独立的 `/recommendations/` 作品推荐页基于个人标签、主观评分、公共口碑和年代偏好生成片单，前五部使用大图轮播，其余作品分页展示；支持综合、口碑和小众三种视角，仅轮播当前项主动读取简介，列表卡片悬浮时向页面中心侧向展开同高面板，面板内展示 Bangumi 资料与可滚动完整简介
- 显示 Bangumi、Bilibili、AniList、MyAnimeList 的关联 ID 和链接
- 构建时自动生成供油猴脚本读取的 `dist/data/library.json`
- 同时提供本地批量管理页和 GitHub Pages 在线管理页，可搜索、编辑评分和评价、批量删除并提交到远端
- 管理页可多选 `bangumi-data` 全量索引，逐条填写评分和评价后一次加入档案或加入并同步
- 管理页的我的记录和全量索引支持列表/封面卡片视图；分页默认每页 30 条，也支持 10 条或自定义 1 到 200 条
- 管理页可集中检查站点 ID、同季度同名和相似标题重复项，并定位编辑或批量删除
- 提供 `/insights/` 数据洞察页，使用标签切换收录趋势、年份扇状图、评分分布和索引覆盖，模块内部支持轮播
- 提供独立的 `/compare/` 同好对比页，用标签页切换收藏重合、年代构成、评分习惯、标签口味和档案完整度
- 内置三套展示模板、三套分享图版式和四套分享配色，可在管理页“站点样式”中切换
- 单番剧分享会先打开大卡片预览，可复制图片、下载 PNG 或下载 SVG
- 洞察页与同好对比页都可勾选分享模块，并切换长图或社交卡片版式
- 展示页导航提供直接进入在线管理页的入口

完整截图素材位于 [`docs/screenshots/`](docs/screenshots/)，可用于了解展示页、详情页、管理页和油猴脚本的实际界面。

GitHub Pages 会发布只读展示网站和在线管理页。在线管理页默认允许公开只读浏览；填写 GitHub Token 并验证后，Token 会缓存到当前浏览器当前站点，之后可自动填充并直接编辑记录、创建远端提交，不需要在本地启动服务器。

## 油猴脚本

`userscript/` 包含 Bangumi Scout 的完整源码、测试和可直接安装的构建产物。上游版本可以从以下地址安装：

```text
https://raw.githubusercontent.com/zjsycwmrbig/MyAnimeLife/main/userscript/dist/anime-index.user.js
```

在 Tampermonkey 中打开该地址，或新建脚本后粘贴内容即可。脚本通过 GitHub Contents API 读写个人仓库中的 `data/anime.jsonl` 和 `data/anime-index.jsonl`，不要求个人仓库与模板同名。详细设置和识别机制见 [`userscript/README.md`](userscript/README.md)。

脚本会加载到所有 HTTP/HTTPS 页面：支持的影视与动漫站点显示常规右下角悬浮入口，其他站点使用紧凑的右下角侧边隐藏入口，并且只有用户第一次点击时才初始化番剧索引。面板展开后，点击页面其他区域、窗口失焦或进入视频全屏都会自动收起；全屏期间所有脚本控件保持隐藏。

如果希望脚本更新也完全由自己的仓库管理，可以把上述地址中的 `zjsycwmrbig/MyAnimeLife` 替换成自己的 `owner/repository`。使用 Template 创建的个人数据仓库同样会包含 `userscript/dist/anime-index.user.js`。

## 创建个人仓库

推荐使用 GitHub 的 `Use this template`，不要直接 Fork。模板生成的仓库与上游提交历史无关联，只包含默认分支当前文件，因此不会继承上游历史中的番剧记录。

1. 仓库所有者在[上游设置](https://github.com/zjsycwmrbig/MyAnimeLife/settings)中启用 `Template repository`。
2. 运行 `npm run template:check`，确认公开状态、Template 开关、默认分支和空数据都正确。
3. 打开仓库页面，点击 `Use this template > Create a new repository`。
4. 修改新仓库 [`config/site.json`](config/site.json) 中的站点名称和描述。
5. 新仓库的 `data/anime.jsonl` 与 `data/anime-index.jsonl` 为空。通过油猴脚本保存第一条记录，或按 [`data/README.md`](data/README.md) 手动新增。
6. 进入新仓库 `Settings > Pages`，把 Source 设置为 `GitHub Actions`。
7. 推送到 `main` 分支，等待 `Deploy GitHub Pages` 工作流完成。

构建器会自动从 GitHub Actions 环境读取仓库地址，因此详情页能够生成正确的“在 GitHub 编辑数据”链接，不需要在配置中写死用户名。

公开模板仓库必须同时满足以下条件：

- `Visibility` 为 `Public`。
- `Settings > General > Template repository` 已勾选。
- 默认分支为 `main`。
- `data/anime.jsonl`、`data/anime-index.jsonl` 为 0 字节（`data/watching.jsonl` 在首次记录“正在追”时按需自动创建；若存在也应为 0 字节，避免旧版一键更新复制到 0 字节新文件时触发空 blob 读取 bug）。
- `data/backups` 中没有 JSON 备份文件。

如果以后给上游增加了其他分支，新用户从模板创建仓库时应保持 `Include all branches` 未勾选。油猴设置中的“检查模板”也会在创建前验证前三项；`npm run template:check` 还会检查数据文件和备份。

## 模板、Fork 与分支隔离

GitHub 不支持只 Fork 某一个分支。Fork 会复制仓库当时可见的全部分支和提交历史；GitHub 也没有“只对 Fork 隐藏 JSONL 记录”的能力。`.gitignore` 不能让已经提交的记录从 Fork 中消失，`.gitattributes export-ignore` 也只会影响源码归档。

因此本项目把 `Use this template` 作为推荐路径：

- `zjsycwmrbig/MyAnimeLife` 的 `main` 分支始终保持两个 JSONL 文件为空。
- 新用户通过 `Use this template` 生成一个提交历史无关联的个人仓库。生成结果只包含模板默认分支的当前文件，不继承其他分支，也不继承上游旧提交中的记录。
- 第一条评分或评价只会写进用户自己的个人仓库。
- 上游部署前会运行空白检查；如果模板仓库误提交了个人记录，发布流程会直接失败。
- 个人记录不要提交到上游模板，也不需要向上游发 Pull Request。
- 如果要让同一套模板生成自己的站点，请在自己的个人仓库中录入和维护记录。

当前上游历史曾包含示例记录。最新提交删除这些文件并不会把它们从 Git 历史中移除，所以直接 Fork 仍可能从旧提交恢复它们。若历史中的记录也不应继续公开，需要重建或重写上游仓库历史；已有 Fork 不会因为上游随后删除文件而自动清除旧数据。

如果希望把模板和个人数据放在不同分支，可以采用 `main + records` 组织方式：

1. 先通过 `Use this template` 创建个人仓库，此时默认 `main` 继承空模板。
2. 从 `main` 新建 `records` 分支，只在 `records` 分支提交 `data/anime.jsonl` 与 `data/anime-index.jsonl`。
3. 在仓库 `Settings > General` 中把默认分支切换为 `records`。
4. 油猴脚本的 GitHub 分支设置填写 `records`。
5. 保持 `main` 为空，不把个人记录合并回去。

Pages 工作流只在当前默认分支执行，因此把 `records` 设为默认分支后，它才会发布个人站点。分支方案便于保持 `main` 干净，但**不是隐私边界**：公开仓库的所有分支都可被访问，也都会被 Fork 复制。需要真正私密的数据时，必须使用私有仓库，或把数据拆到独立的私有仓库。

本项目当前采用“公开模板仓库 + 个人数据仓库”的双仓库工作流：

- `zjsycwmrbig/MyAnimeLife` 是公开上游模板，负责代码、页面、管理工具、油猴脚本和工作流。
- `zjsycwmrbig/my-anime-life` 是维护者的个人数据仓库，包含上游代码与个人记录。
- 新用户通过 `Use this template` 创建自己的数据仓库，而不是直接 Fork 上游。
- 上游功能更新需要同步合并到个人数据仓库，但个人仓库中的 `data/anime.jsonl`、`data/anime-index.jsonl`、`data/backups/` 和个人配置必须原样保留。
- 不应对个人数据仓库使用整仓覆盖、强制重置或会删除数据目录的同步方式。

## 本地运行

```bash
npm install
npm run validate
npm test
npm run dev
```

开发油猴脚本需要单独安装其依赖：

```bash
npm install --prefix userscript
npm run test:userscript
npm run build:userscript
npm run test:e2e:userscript
```

本地预览默认运行在：

```text
http://127.0.0.1:4173
```

本地管理页使用另一个命令启动：

```bash
npm run admin
```

默认地址为 `http://127.0.0.1:4174/admin/`。服务只监听本机回环地址，使用本地 Git 提交和推送。

常用命令：

```bash
npm run validate  # 只校验配置、Schema、模板和索引
npm run build     # 生成 dist/
npm test          # 运行构建和 Schema 测试
npm run check     # 测试后重新构建
npm run check:all # 同时检查站点和油猴脚本
npm run admin     # 启动本地数据管理页
npm run build:userscript        # 构建油猴脚本
npm run test:userscript         # 运行油猴脚本单元测试
npm run test:e2e:userscript     # 运行油猴脚本浏览器测试
```

## 本地管理页

管理页面向已经克隆到本机的个人仓库，可以：

- 按标题、评价、备注、作品年份和站点 ID 搜索
- 按已评分、未评分、已有短评、已有备注以及评分、作品年份、收录日期范围组合筛选
- 按添加时间、修改时间、评分、作品年份和标题正倒序排列，默认显示最新添加的记录
- 多选并批量删除番剧
- 编辑标题、评分、评价和备注
- 在全量索引中按中文标题、原名、站点 ID、年份和来源查找作品
- 多选全量索引作品，逐条设置评分、评价、展示标题和备注，一次写入本地
- 可切换列表和封面卡片流式视图，批量选中详情按最近选中顺序显示并带有封面加载状态
- 已选数量会固定显示，可一次“加入本地”或“加入并同步”；批次内重复和已在档案中的站点 ID 会汇总跳过
- 重复检查会显示确定重复和疑似重复分组，支持按组选择、定位到记录编辑和批量删除
- 查看当前分支、origin 和未提交状态
- 一键提交 `data/anime.jsonl`、`data/anime-index.jsonl` 与备份，并推送到 origin

保存时页面会读取当前 JSONL，原子写入完整数据和重建后的索引，再从本地 Git 仓库提交。若本地已有其他未跟踪文件，它们不会进入这次数据提交。

每次内容实际发生变化时，覆盖前都会生成一个同时包含完整 JSONL 和索引 JSONL 的快照：

```text
data/backups/library-<timestamp>-<hash>.json
```

配置中的 `backupLimit` 默认为 `5`。超过上限时，按备份文件名从旧到新删除；JSONL 文件以当前写出的完整内容为准，不做追加。

## GitHub Pages 在线管理

构建后的管理页地址为：

```text
https://<owner>.github.io/<repository>/admin/
```

同一套管理界面会自动识别运行环境：

- 在 `localhost` 或 `127.0.0.1` 上由 `npm run admin` 启动时，使用本地 Node 服务、文件系统和 Git 命令。
- 在其他静态托管环境中，直接使用 GitHub API 读取和写入数据仓库，不依赖本地服务。

在线模式的行为：

- 公开数据仓库不填写 Token 也能浏览记录、全量索引、重复检查和统计信息。
- 公开浏览通过 HEAD SHA 从 `raw.githubusercontent.com` 读取配置、记录索引和个人 Bangumi 缓存，只使用两次 GitHub API 调用来确定当前提交和 Git 树。
- 编辑、批量加入和删除需要 GitHub 细粒度 Token；验证成功后 Token 会保存在当前浏览器当前站点的 `localStorage` 中，之后打开管理页会自动填充，不会写入 URL、日志或仓库文件。点击“清除 Token”会同时删除本地缓存；请只在自己的设备上使用，并仅授予目标数据仓库的 `Contents: Read and write` 权限。
- 编辑番剧数据时只需对目标数据仓库授予 `Repository permissions > Contents: Read and write`。如果还要在管理页执行“从模板更新”，模板中包含 `.github/workflows/`，Token 还必须额外授予 `Repository permissions > Workflows: Read and write`；不需要 Actions、Administration 或其他仓库权限。
- 每次在线修改都会先读取远端 HEAD，再用 Git Data API 创建 blobs、tree、commit，最后以非强制方式更新分支。番剧数据、轻量索引和新备份位于同一个提交中；Bangumi 个人缓存使用独立提交，不创建番剧备份。
- 如果编辑期间远端分支已有新的提交，更新分支会被拒绝，页面会提示先刷新再重试，不会覆盖其他人的改动。
- 每次实际修改前仍会生成包含完整 JSONL 和索引 JSONL 的备份，并按 `backupLimit` 在同一个提交中轮换旧备份。
- 在线模式的“同步远端”不会重复推送，因为保存已经完成远端提交；它会重新读取 GitHub 上的最新状态。

### 全量索引

管理页的“全量索引”视图使用 npm 包 [`bangumi-data`](https://github.com/bangumi-data/bangumi-data) 作为发现和选择作品的公共目录。它不会修改或替代个人记录，只有点击“添加到我的档案”后，才会在本机数据中创建记录。

- 第一次进入该视图时优先读取模板内置索引，再在后台检查更新；完整的新索引建立成功后才替换本机缓存。
- 下载优先使用 jsDelivr，失败时回退到 unpkg。
- 本地管理页将索引缓存在 `.cache/bangumi-data.catalog.json`，该目录已加入 `.gitignore`，不会提交到个人仓库。
- GitHub Pages 在线管理页优先在 Web Worker 中下载索引，并缓存到浏览器的 IndexedDB；如果浏览器禁用模块 Worker 或 Worker 启动失败，会自动回退到主线程完成同一套索引读取，避免整页不可用。
- 缓存默认 24 小时内直接复用；超过 24 小时后再次进入或点击“检查索引更新”时，才检查 npm 版本。也可以随时手动检查。
- 搜索会优先展示中文标题，同时匹配日文原名、其他译名、Bangumi/Bilibili/AniList/MAL 站点 ID，并支持空格分词模糊匹配。
- 记录 ID 或任一外部站点 ID 已存在时会阻止添加，避免同一作品重复入库。

`bangumi-data` 的部分版本不提供可直接依赖的封面字段。管理页会先使用索引自带的 `coverUrl` 或图片字段；分页加载后，再只为当前页缺少封面的条目按 Bangumi ID 惰性请求封面并缓存到浏览器。封面服务不可用时仍会显示标题首字占位图，不会阻塞索引搜索和批量选择。

发现页还会以 Bangumi Archive 静态快照和 Bangumi API 作为评分与标签来源，为当前页已有 Bangumi ID 的番剧自动读取评分、评分人数、排名和标签。新结果先进入浏览器 IndexedDB；“本页重新获取”会强制刷新当前页。“全量获取”默认折叠，提供只补缺失条目的“增量获取”和覆盖本机全部公共数据的“全量重新获取”。“更新到仓库”只会把个人仓库中尚不存在的缓存补入 `data/bangumi-cache.jsonl`，不会覆盖已有个人缓存。

个人缓存按 `subjectId` 覆盖，同一 Bangumi 条目的较新 `fetchedAt` 胜出。它和番剧记录、评分、评价是不同数据，不会修改个人记录，也不会进入模板仓库；模板更新会完整保留 `data/`，因此个人缓存不会被管理页更新覆盖。请求失败不会覆盖已有缓存，没有可用 Bangumi 信息的条目也不会显示评分或标签。Bangumi 评分区间、标签、信息可用性和评分排序只针对当前页的个人或本机缓存。

### 从模板更新管理页

GitHub Pages 在线管理页的“关于我们”页面提供“检查模板更新”和“拉取最新管理页”。它会读取公开模板仓库 `zjsycwmrbig/MyAnimeLife` 的 `main` 分支，并在当前数据仓库创建一次新的 Git 提交。整个 `data/` 目录和 `config/site.json` 会沿用数据仓库中的版本，包括番剧记录、索引、备份和站点样式设置；其他文件会按模板当前版本重建，当前仓库自行修改的页面、工作流和脚本可能被覆盖。

更新需要对当前数据仓库拥有 `Contents: Read and write` 和 `Workflows: Read and write` 权限的细粒度 Token，因为同步范围包含 `.github/workflows/`。执行前页面会显示覆盖提醒并要求确认；如果更新期间分支产生了新提交，操作会被拒绝，不会强制覆盖远端改动。

### 数据洞察与同好对比

构建器会生成 `/insights/` 数据概览页和 `/compare/` 同好对比页，使用已隐藏软删除记录后的个人数据计算：

- 近 7 天、近 30 天和近 365 天新增数量
- 最近 12 个月收录趋势
- 番剧年份扇状图、逐年分布、各年代平均评分和评分最高年代
- 评分区间、未评分比例、外部站点索引及季度信息覆盖率

页面顶部的“分享洞察图”会打开分享工作台。用户可以只选择需要的概览模块，并在长图和卡片版式之间切换；图案完全在浏览器本地生成，支持复制 PNG、下载 PNG 和下载 SVG。同好对比也使用同一套分享工作台，可选择对比总览、收藏重合、年代构成、评分习惯、共同评分差、标签口味和档案完整度。

“同好对比”页面会读取当前站点的 `/data/library.json`，并根据 `owner/repository` 和分支，从以下公开地址读取双方轻量索引与 Bangumi 缓存：

```text
https://raw.githubusercontent.com/<owner>/<repository>/refs/heads/<branch>/data/anime-index.jsonl
https://raw.githubusercontent.com/<owner>/<repository>/refs/heads/<branch>/data/bangumi-cache.jsonl
```

只支持可公开读取的仓库和分支；单个索引响应最多读取 8 MiB，Bangumi 缓存最多读取 24 MiB。作品先按记录 `id` 匹配，再按 Bangumi、Bilibili、AniList、MAL 等稳定外部 ID 匹配。不同季度应由不同记录 ID 和季度元数据表达，不会被主动合并为同一部作品。对比结果按“概览、重合收藏、年代构成、评分习惯、口味标签、档案完整度”分模块展示，包括最大单作评分差、同标签平均评分差和标签偏好雷达。重合收藏、评分差、标签评分差等长列表均可在页内分页查看全部；年代模块按双方已标注年代的收藏占比展示偏好差，不再使用最早、最新或中位数代表年代口味。任意一方没有可用公开缓存时，页面会明确提示数据不足，不会推测标签结果。

对比链接可以直接使用以下格式分享，对方打开后会自动填入分享者的仓库并开始比较：

```text
https://<pages-host>/insights/?peer=<owner>/<repository>&branch=<branch>
```

GitHub Pages 上的 `repository.slug` 会从 Actions 环境自动取得；本地预览时需要在 `config/site.json` 中显式填写。静态页面无法在对方未登录或未授权的情况下自动识别其 GitHub 用户名，因此不会猜测访客自己的 Fork 地址；对方可以修改输入框后继续比较自己的仓库。

## 仓库结构

```text
.
├─ .github/workflows/pages.yml
├─ .github/workflows/userscript.yml
├─ admin/
│  ├─ index.html
│  ├─ styles.css
│  ├─ app.js
│  ├─ catalog.js
│  ├─ duplicates.js
│  ├─ runtime.js
│  ├─ github-client.js
│  ├─ browser-catalog-store.js
│  └─ catalog-worker.js
├─ config/site.json
├─ data/
│  ├─ anime.jsonl
│  ├─ anime-index.jsonl
│  └─ backups/
├─ schemas/
│  ├─ anime.schema.json
│  └─ anime-index.schema.json
├─ scripts/
│  ├─ admin-data.mjs
│  ├─ admin.mjs
│  ├─ admin-store.mjs
│  ├─ build.mjs
│  ├─ catalog-data.mjs
│  ├─ catalog-store.mjs
│  ├─ duplicate-data.mjs
│  ├─ insights-data.mjs
│  ├─ library-data.mjs
│  ├─ validate.mjs
│  └─ serve.mjs
├─ templates/
│  ├─ default/
│  ├─ compact/
│  └─ spotlight/
├─ userscript/
│  ├─ src/
│  ├─ tests/
│  ├─ e2e/
│  └─ dist/anime-index.user.js
└─ tests/
```

`dist/` 是构建产物，不提交到 Git。GitHub Actions 会把整个目录上传为 Pages artifact。

## 数据标准

`data/anime.jsonl` 是唯一数据源。每行保存一条完整的 JSON 对象，文件末尾保留换行；空库就是一个 0 字节文件。

```text
data/anime.jsonl
```

`data/anime-index.jsonl` 是从完整数据确定性生成的轻量索引，用于重复检测和公开页面接口。不要手工维护它；运行管理页、构建或校验流程会比对两份数据是否一致。

`id` 创建后不要修改。推荐使用稳定来源：

```text
bili-292073015
bgm-420628
manual-01jabcdef
```

`data/anime.jsonl` 中一行的最小示例：

```json
{"schemaVersion":1,"id":"bili-292073015","title":"相反的你和我","rating":9.2,"review":"我的评价。","coverUrl":"https://example.com/cover.jpg","note":"我的备注。","externalIds":{"bangumi":"525565","bilibiliMedia":"292073015","bilibiliSeason":"129142","anilist":"184951","mal":"60371"},"season":{"key":"bgm:525565","number":1,"label":"第1季","year":2023},"match":{"status":"matched","method":"site-id","source":"bangumi-data","confidence":1,"matchedTitle":"正反対な君と僕","matchedAt":"2026-10-25T08:30:00Z"},"createdAt":"2026-10-25T08:30:00Z","updatedAt":"2026-10-25T08:30:00Z"}
```

字段规则：

| 字段 | 规则 |
|---|---|
| `id` | 在完整文件中不可重复，创建后不要修改 |
| `title` | 页面展示名称，可以来自匹配或手动输入 |
| `rating` | `null` 表示未评分，否则为 `0` 到 `10` 的数字 |
| `review` | 我的评价，支持 Markdown，原始 HTML 会被禁用 |
| `coverUrl` | 封面 URL；没有时为 `null` |
| `note` | 给人看的补充备注，支持 Markdown |
| `externalIds` | 跨站索引，全部使用字符串 |
| `season` | 可选季度身份；`number` 与 `label` 必须同时填写或同时为 `null` |
| `match` | 匹配状态、来源、方式、置信度和原始标题 |
| `createdAt` | 创建时间，ISO 8601 时间字符串 |
| `updatedAt` | 最后更新时间，ISO 8601 时间字符串 |
| `deletedAt` | 可选；非空时默认页面会隐藏该记录 |

完整约束见 [`schemas/anime.schema.json`](schemas/anime.schema.json)，详细编辑说明见 [`data/README.md`](data/README.md)。

构建器还会额外检查：

- 是否存在重复 `id`
- 同一个 Bilibili、Bangumi、AniList 或 MAL ID 是否被多条记录占用
- 季度编号与季度标签是否成对出现
- JSON 是否符合 Schema
- `anime-index.jsonl` 是否与 `anime.jsonl` 确定性重建的结果完全一致
- 模板声明和入口文件是否完整

## 公开数据接口

构建结果包含：

```text
/data/library.json
```

该文件是生成产物，不需要手动维护。结构如下：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-10-25T12:00:00.000Z",
  "itemCount": 0,
  "items": []
}
```

油猴脚本应读取这个地址，而不是直接遍历 GitHub 仓库。更新 JSONL 数据后，GitHub Actions 会重新生成它。

## 更换模板

内置模板：

| 模板 | 布局特点 | 适合场景 |
|---|---|---|
| `default` | 封面卡片与编号档案风 | 通用展示，兼顾封面和评价摘要 |
| `compact` | 单列高密度清单，缩小封面和工具栏 | 记录很多、频繁搜索和快速扫描 |
| `spotlight` | 深色海报墙，放大封面和标题 | 以视觉浏览和作品回顾为主 |

在管理页“站点样式”中切换模板，或直接修改 `config/site.json`。这些设置不需要迁移 `data/anime.jsonl` 或 `data/anime-index.jsonl`：

```json
{
  "template": "compact",
  "share": {
    "template": "auto",
    "accent": "teal"
  }
}
```

分享模板支持 `auto`、`default`、`compact`、`spotlight`。`auto` 会跟随展示模板；分享配色支持 `coral`、`teal`、`blue`、`amber`。单番剧分享图统一读取封面、标题、10 分评分、短评和作品年代；洞察分享图使用同一套模板与配色，并支持按模块生成长图或卡片。

管理页也会读取同一份展示模板、分享配色、站点标题和品牌标识：切换选项时可即时预览，保存后管理页、阅读页和分享图使用同一套外观配置。首页评分和年份筛选使用离散双端档位，既可直接选择起止值，也可点击或拖动刻度条。

管理页顶部的“回到阅读页”入口固定在左侧，不再展示仓库、分支和写权限状态。进入“关于我们 / 更新管理页”时会自动比较模板仓库与当前数据仓库的非数据文件树；只有检测到差异时才显示醒目的更新提示和“拉取最新管理页”按钮，否则只保留“检查更新”。

模板目录必须包含自己的 `template.json`：

```json
{
  "id": "default",
  "name": "Archive",
  "contractVersion": 1,
  "entrypoints": {
    "index": "index.njk",
    "detail": "detail.njk",
    "insights": "insights.njk",
    "notFound": "404.njk"
  },
  "assets": "assets"
}
```

模板契约版本当前为 `1`。构建器向模板提供：

- `site`：站点配置
- `repository`：当前 GitHub 仓库信息
- `records`：首页记录集合
- `record`：详情页当前记录
- `similarEndpoint`：详情页当前记录的相似推荐分片地址
- `similarCatalogEndpoint`：全部相似推荐分片的概览地址
- `stats`：收录数、已评分数量和平均分
- `insights`：收录窗口、月度趋势、年代、评分和索引覆盖统计
- `homeUrl`：适合当前页面层级的首页地址
- `assetRoot`：适合当前页面层级的静态资源地址
- `currentDataUrl`：统计页读取当前档案公开数据的相对地址
- `generatedAt`：本次构建时间

默认模板还使用 `Nunjucks` 的 `markdown`、`formatDate`、`formatDateTime` 和 `json` 过滤器。其他模板可以完全重写 HTML、CSS 和浏览器脚本，但不能修改数据字段。

## 数据源说明

仓库初始为空，不附带演示番剧或第三方站点数据。油猴脚本完成识别后，会把稳定站点 ID、标题、评分和评价写入 `data/anime.jsonl`，并同步重建 `data/anime-index.jsonl`。

后续如果接入 Bilibili PGC 或 Bangumi API，应将这些访问封装在独立 adapter 中，并进行缓存、限流和失败回退。Bilibili 的 `media_id` 与 `season_id` 必须分别保存。

## License

仓库代码使用 MIT License。用户自行写入的番剧名称、封面和元数据归各自权利方所有。
