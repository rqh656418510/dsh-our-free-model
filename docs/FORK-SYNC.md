# 同步上游：fork 日常维护手册

本仓库是 [`Ebony-Vinyl/dsh-our-free-model`](https://github.com/Ebony-Vinyl/dsh-our-free-model) 的 fork，
在 `no-ads` 分支上去掉了广告入口与全屏公告弹窗，其余功能与上游保持一致。

这份文档只讲一件事：**怎么在不丢自己改动的前提下，持续吸收上游更新。**

> **TL;DR（每个上游版本跑一遍）**
>
> ```bash
> git fetch upstream --tags
> git checkout main && git merge --ff-only upstream/main && git push origin main
> git checkout no-ads && git merge main        # 有冲突 → 按第 5 节解决，别急着提交
> npm run build:client                         # client.js 现在是 client/src/** 分片的生成物
> npm run build:standalone-ui                  # 用合并后的源码重建控制台产物
> git add -A -- client.js packages/standalone/web
> git commit -m "chore: 同步上游并重建控制台产物"
> node scripts/build-client.mjs --check && node scripts/build-standalone-ui.mjs --check && node scripts/client-lint.mjs
> git grep -nE 'SponsorBanner|ofm_sponsor|SPONSOR_CARD_URL|showUrgentModal|urgentShownIds|ofm-sponsor|SponsorNotice|SponsorPage' -- ':!docs'   # 必须无输出，见 4.1
> git push origin no-ads
> ```
>
> - 如果第 3 行已经自动合并成功，第 6 行就是一次普通提交；如果停在冲突里，第 6 行同时**完成这次合并**。
> - 没冲突时重建也常会改动 `app.js` / `assets.json`（上游改了 `frontend/**`），所以这一步不能省；工作区真的没有变化时 `git commit` 会提示 nothing to commit，跳过即可。

> 命令按 **Git Bash** 书写（`\` 续行）。PowerShell 下请把续行写成一整行，`printf`/`grep` 换成 `Add-Content`/`Select-String`。

---

## 1. 仓库拓扑

| 名字       | 地址                                                                                                                                                            | 角色                    |
|------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------|-------------------------|
| `origin`   | `git@github.com:rqh656418510/dsh-our-free-model.git`                                                                                                            | 你自己的 fork，只推这里 |
| `upstream` | `https://gh-proxy.com/https://github.com/Ebony-Vinyl/dsh-our-free-model.git`（GitHub 代理镜像，等价于 `https://github.com/Ebony-Vinyl/dsh-our-free-model.git`） | 上游，只拉不推          |

| 分支     | 用途           | 规则                                                |
|----------|----------------|-----------------------------------------------------|
| `main`   | 上游镜像       | **永远只做快进合并，不在这上面写提交**              |
| `no-ads` | 我们的工作分支 | 去广告改动只落在这里；每个上游版本以一次 merge 汇入 |

```
upstream/main ──(ff-only)──> origin/main
                                  │
                                  └──(merge)──> origin/no-ads
```

`main` 保持"纯镜像"是这套流程能长期跑下去的前提：它永远不会冲突，也永远能用 `git diff main upstream/main` 一眼看出偏差。

---

## 2. 一次性配置（已配置好，重装环境时照此重建）

```bash
# 如果 origin 还指向上游，先改名，再把 fork 加回来
git remote rename origin upstream
git remote add origin git@github.com:rqh656418510/dsh-our-free-model.git

# 让 main 跟随 fork 的 main（同步时显式使用 upstream/main，见第 3 节）
git push -u origin main
git push -u origin no-ads
git push origin --tags

# 建议开启：冲突解决方案自动重放，同样的冲突只解一次
git config rerere.enabled true
git config rerere.autoupdate true
```

> **不要** `git init` 重建仓库。只有保留上游历史，`merge upstream/main` 才是普通合并而非"两棵无关历史"。
> 若代理镜像失效，把上游地址换成直连即可：`git remote set-url upstream https://github.com/Ebony-Vinyl/dsh-our-free-model.git`。

---

## 3. 日常同步（每个上游版本执行一次）

```bash
# 1) 取上游（含 tag）
git fetch upstream --tags

# 2) main 只做快进，然后推回 fork
git checkout main
git merge --ff-only upstream/main
git push origin main

# 3) 把改动分支跟上来
git checkout no-ads
git merge main

# 4) 解冲突（见第 5 节）→ 校验（见第 4 节）→ 推送
git push origin no-ads
```

如果 `merge --ff-only` 报错，说明 `main` 上被写下过提交，先查清楚：

```bash
git log --oneline main ^upstream/main    # 应输出空；有输出就是 main 被污染了
```

`no-ads` 只有自己用，想保持线性也可以改成 `git rebase main`，但推之前要 `--force-with-lease`；用 merge 更省心，推荐保持 merge。

---

## 4. 合并后必做的校验

```bash
node scripts/build-client.mjs --check          # client/src/** 分片与生成的 client.js 一致
node scripts/build-standalone-ui.mjs --check   # 控制台产物与源码一致
node scripts/client-lint.mjs                   # 文案字典、ofm_* 样式配平
node scripts/standalone-frontend-test.mjs      # assets.json 与 web/ 目录一致
node scripts/standalone-page-lifecycle-test.mjs
node scripts/standalone-nav-test.mjs
```

### 4.1 广告残留自检（最容易漏的一步）

上游的广告有**五类落点**，只 grep `client.js` 会漏掉后四类，而且后四类**都不产生合并冲突**，git 会静默并入——合并命令返回成功不代表没有广告回来：

| # | 落点                              | 典型标识                                                                                       | 只查 `client.js` |
|---|-----------------------------------|------------------------------------------------------------------------------------------------|------------------|
| 1 | `client.js`（插件浏览器半边）     | `SponsorBanner`、`ofm_sponsor`、`SPONSOR_CARD_URL`、`showUrgentModal`、`urgentShownIds`        | 能发现           |
| 2 | 控制台前端与文案字典              | `frontend/i18n.mjs` 的 `nav.sponsor`、侧边栏 sponsor 菜单、`sponsor.tsx` 路由、`SponsorNotice` | **漏**           |
| 3 | UI 测试里的「等广告弹窗再关」兜底 | `scripts/*-ui-test.mjs` 的 `.ofm-sponsor-dialog` / `.ofm-sponsor-close`，以及预置 `ofm.sponsor.last-shown.v1` 跳过每日弹窗的 `noSponsor` 脚本 | **漏**           |
| 4 | 被上游整体重写的文档              | README 拆页后新出现的 `docs/features.md` 里"`urgent` 触发全屏弹窗"之类描述                     | **漏**           |
| 5 | 新增语言字典里为已删功能补的译文  | 俄语 `ru` 的 `sponsor.banner*`、`news.urgentTitle`/`holdHint`/`gotIt`（功能已删，上游只补了翻译） | **漏**           |

全仓检查（Git Bash，**必须无输出**）：

```bash
git grep -nE 'SponsorBanner|ofm_sponsor|SPONSOR_CARD_URL|showUrgentModal|urgentShownIds|ofm-sponsor|SponsorNotice|SponsorPage' \
  -- '*.js' '*.ts' '*.tsx' '*.mjs' '*.css' '*.json' ':!docs' ':!feed'
```

PowerShell 等价写法（也**必须无输出**）：

```powershell
Get-ChildItem -Recurse -File -Path packages,scripts,src,locale,client.js,index.js |
  Where-Object { $_.FullName -notmatch 'node_modules' } |
  Select-String -Pattern 'SponsorBanner|ofm_sponsor|SPONSOR_CARD_URL|showUrgentModal|urgentShownIds|ofm-sponsor|SponsorNotice|SponsorPage'
```

再查一遍**中文文案**（`赞助`/`赞助商`）。同样限定源码后缀——`*.md` 与二进制会误报（例如 `README.md` 里「无隶属、认可或赞助关系」是法律声明，`vendor/magpie/bin/*.exe` 是二进制）：

```bash
git grep -nE '赞助' -- '*.js' '*.ts' '*.tsx' '*.mjs' '*.css' '*.json' ':!docs' ':!feed'
```

`feed/announcements.json` 里的「赞助」是上游历史公告正文，属于运行时数据，可以保留。产物也要看一眼（i18n 字典会被打进 `app.js`）：

```powershell
Select-String -Path packages\standalone\web\app.js,packages\standalone\web\app.css -Pattern 'sponsor|Sponsor|赞助'
```

> 别被 `.ofm_*` 样式误导：独立端 `packages/standalone/web/app.css` 里的 `.ofm_root` 规则不是从 `frontend/` 编译出来的，而是 `scripts/lib/standalone-shared-ui.mjs` 在构建时从 `client.js` 的 `shared.CSS` 提取后注入的。所以 `client.js` 删掉一段样式后必须 `npm run build:standalone-ui` 重建，产物才会跟着干净；反过来，产物里有 `ofm_sponsor` 而 `frontend/` 搜不到，先看这个插件，不要翻错目录。字典同理——`DICT` 也是从 `client.js` 提出来打进 `app.js` 的。

再补两道兜底：

```powershell
Select-String -Path client.js -Pattern 'sponsor' -CaseSensitive:$false   # 应为 0；4.1 的 grep 区分大小写，漏得掉 'sponsor.bannerTag' 这种键
node scripts/client-lint.mjs                                            # 会报"某键只有 ru、没有 zh""从未使用"这类残留
```

### 4.2 有输出怎么办

按第 5 节删掉对应行或文件（`client.js` 见 5.3，前端与文案见 5.2/5.4），`npm run build:standalone-ui` 重建产物，再回到 4.1 重跑一次 grep，直到为空。

> **案例（2026-11-28，同步上游 `e72860e` / v2.9.1）**
>
> 合并零冲突，`client.js` 也干净（上游 31 处标识一处都没回来），但静默带回了 3 处残留：
>
> 1. `packages/standalone/frontend/i18n.mjs`：`'nav.sponsor': '来自赞助商的广告'` / `'Sponsor spotlight'`
>    —— 死键，没有 UI 引用，却会被编译进 `app.js` 产物；
> 2. 同文件：`nav.groupSponsor` 被我们复用为「项目支持」分组标签，键名仍带广告语义，已改名 `nav.groupSupport`；
> 3. `scripts/standalone-react-ui-test.mjs`：三行等待/关闭 `.ofm-sponsor-dialog` 的兜底逻辑。
>
> 清理提交：`ce78a5c`。这三处正是"自动合并不报冲突"的典型形态，所以 4.1 的检查要跑**全仓**而不是只看一个文件。
>
> **案例（2026-12-01，同步上游 `2a4581a` / v2.9.2）**
>
> `client.js` 这次是 705 行的自动合并、零冲突，广告标识一处没回（仍是 0 处）；但上游把 README 的公告正文拆进了新文件 `docs/features.md`，其中两处仍写着"`urgent` 级别触发全屏弹窗"。这就是上表第 4 类：文档被整段重写，我们的措辞随旧 README 一起被覆盖，grep 标识符查不出来。处理办法见 5.4：取上游重写版，再把措辞搬到新位置。

> **案例（2026-12-06，同步上游 `52eef7c` / v3.0.0）**
>
> 冲突只有生成物，`client.js` 是自动合并、零冲突，但上游新增的俄语 locale 把已删功能的译文带了回来：`sponsor.bannerTag`/`bannerTitle`/`bannerDescription`/`bannerCta` 四个键，加上赞助横幅（`client.js:4890` 起）和窄窗赞助卡（`client.js:5123` 起）两段 CSS，共 17 处 `sponsor`（我们的基线 0 处，上游 57 处）。它们没有任何 JS 或标签引用，是纯死代码。另一处是 `client-lint` 报出的 `news.urgentTitle`/`news.holdHint`/`news.gotIt`——urgent 弹层我们早已删除，俄语却补了这三个键。
>
> 清理：删掉这三段 → `npm run build:standalone-ui` → 产物 `app.js`/`app.css` 的 `sponsor` 归零 → `client-lint` 恢复 `OK`。合并提交 `fbdd9fe`。
>
> 随后的全仓审计又翻出一处 grep 抓不到的：`scripts/native-accounts-ui-test.mjs` 用 `context.addInitScript` 预置 `localStorage['ofm.sponsor.last-shown.v1']`，专门跳过每日赞助弹窗——键名既不含 `ofm-sponsor` 也不是 `SponsorBanner`，只有 4.1 里那条大小写不敏感的 `sponsor` 兜底扫描才看得见。
>
> 结论：**上游每轮新增的 locale 都要单独看一眼**，翻译补全只会发生在 zh/en 之外的字典里。

> **案例（2026-12-26，同步上游 `73a4f07` / v3.2.7）**
>
> 上游把 `client.js` 拆成 `client/src/**` 的 40 个分片，新增 `client/parts.json` 与 `scripts/build-client.mjs`，`client.js` 变成生成物；去广告改动必须落到分片（`00-prologue.js`、`10-copy.js`、`20-styles.js`、`45-dom.js`、`60-pages/72-free.js`、`74-eac.js`、`90-apply.js`），否则 `build-client --check` 立刻报不一致。上游还把广告入口扩到了 Studio：`frontend/runtime/pages.ts`、`studio-app.tsx`、`studio-entry.css`，加上 README 的赞助商区块与 `docs/images/rails/sponsor-sky.svg`、`docs/images/sponsor-beichen-logo.png`。脚本侧新出现的兜底（`eac-discovery-ui-test`、`multimodal-demo`、`standalone-multimodal-ui-test`、`ui-perf-audit`、`local-hub-market-ui-browser`）和 `client/source-test.mjs` 里的 build-sponsor 测试块也要一并删掉。全流程：改分片 → `npm run build:client` → `npm run build:standalone-ui` → 4.1 全仓 grep 为空。

另外 `node scripts/build-manifest.mjs --check` 会一直报 `client.js` 与清单不一致，这是**预期状态**（见第 7 节），不是合并出错。

### 4.3 v3.2.7 同步后控制台卡在「正在加载页面…」

上游 v3.2.7 新增的 Agent 图谱（`/api/management/workbench/agent-graph?summary=1`）会在每个控制台页面顶栏轮询，最初它在 HTTP 事件循环里同步扫描本机 Agent 会话。Cursor 适配器用的是 `key LIKE 'composerData:%'` / `LIKE 'bubbleId:<id>:%'`，在 `key` 的自动索引上无法走范围查询；当 Cursor 的 `%APPDATA%\Cursor\User\globalStorage\state.vscdb` 很大（本机 12.8 GB）时，一次请求就卡住事件循环数分钟，`/assets/*.js` 分片和 `/api/management/summary` 全部排队，于是很多页面停在加载提示。

`no-ads` 上的修复（同步上游后不能直接覆盖）：

- `packages/standalone/agent-sessions/adapters/vscode.mjs`：Cursor/VS Code 系列的前缀查询改为 `key >= ? AND key < ?` 的索引区间（保留 `rowid` 顺序），只在小库上保留 `%chatSession%`/`%composerData%` 子串兜底；同一 `state.vscdb` 在 Windows/大小写不敏感文件系统上去重后只扫一次。
- `packages/standalone/agent-sessions/worker.mjs`、`remote.mjs`：Agent 图谱扫描搬进 Worker（排队、15s 超时、关闭清理），`management.mjs` 改为 `await` 并在 `dispose()` 释放；扫描再慢也只影响这条请求，不会冻结整个服务。
- `scripts/agent-sessions-test.mjs` 增加 Cursor composer/bubble 区间边界与 Worker 测试；`scripts/pack-standalone.mjs` 把两个新文件加入打包清单。

自查：`node scripts/agent-sessions-test.mjs`、`node scripts/standalone-management-test.mjs`。实测修复前 Cursor 适配器超过 60s 未返回，修复后整轮扫描约 0.7s，扫描期间请求 `app.js` 约 4ms 返回。

---

## 5. 冲突处理手册

### 5.1 `packages/standalone/web/*`（生成物冲突，最常见）

两边的控制台产物文件名带内容哈希，只要两边都构建过，`packages/standalone/web/` 整个目录都会对不上。
**不要手工合并、不要粘压缩代码**，直接取上游一侧，再用合并后的源码整体重建：

```bash
# 1) 冲突文件先取上游一侧（内容马上会被重建覆盖）
git checkout --theirs -- packages/standalone/web

# 2) 用"合并后的源码"重新构建（会生成新的哈希文件并自动清理旧文件）
npm run build:standalone-ui

# 3) 把重建结果并入这次合并
git add -A -- packages/standalone/web
node scripts/build-standalone-ui.mjs --check   # 确认一致
git commit --no-edit
```

重建会把上游对 `frontend/**` 的改动和我们已经合并的去广告改动同时吸收，产物自然只剩一套。

> **v3.2.7 起 `client.js` 也是生成物**：源码拆在 `client/src/**`（顺序见 `client/parts.json`），`npm run build:client` 生成 `client.js`，`node scripts/build-client.mjs --check` 验证。冲突时不要手改 `client.js`（先 `git checkout --theirs -- client.js`），把去广告改动落到对应分片再重建；`git add` 时要连 `client.js` 一起加。

> **行尾陷阱**：v3.0.0 把 `scripts/plugin-nav-layout-ui-test.mjs` 和 `scripts/ui-preview.mjs` 以 CRLF 入库（`git ls-files --eol` 显示 `i/crlf`），而 `.gitattributes` 规定 `text=auto eol=lf`，于是工作区永远被判成"已修改"，`git checkout -- <文件>` 也修不好，`git checkout no-ads` 会被拦住报 "Please commit your changes or stash them"。处理：`git add --renormalize <这两个文件>` 让它们以 LF 并入合并提交；只是切分支被 dirty 挡住时用 `git checkout -f no-ads`。上游再带 CRLF 文件进库时同样处理。

### 5.2 我们删掉的文件被上游修改（modify/delete 冲突）

上游改到了被我们删除的广告文件时，git 会报 `deleted by us`。**保留删除**，不要 "accept theirs"：

```bash
git rm src/sponsor.js src/sponsor.css \
       packages/standalone/frontend/sponsor.tsx \
       scripts/build-sponsor.mjs scripts/sponsor-test.mjs scripts/sponsor-ui-test.mjs \
       docs/sponsor-advertisement.md
git add -A
```

### 5.3 `client.js` 文本冲突

`client.js` 同时承载两件事：插件浏览器半边（我们改过）+ 上游的新功能。冲突时：

1. 先解成"能跑"的状态（保留上游新增逻辑、保留我们的删除）；
2. 用第 4 节的 `grep` 自检广告代码没回来；
3. `node scripts/client-lint.mjs` 必须通过——它会检查文案键与 `ofm_*` 样式是否配平，删多删少都会报错。

### 5.4 README / 文档冲突

保留我们的措辞（广告与 urgent 弹窗行为已改），只吸收上游新增的章节。

注意：自 v2.9.2 起上游把 README 改成"索引页"，正文拆进 `docs/features.md`、`docs/install.md`、`docs/architecture.md`、`docs/privacy-and-network.md` 等。这类整体重写的 README 直接取上游（`git checkout --theirs -- README.md README_EN.md`），再把我们的措辞改动搬到现在的新位置——公告行为的描述就在 `docs/features.md` 的「公告与升级」「接收公告」两处。`docs/verification-history*.md` 是上游历史验证记录、`docs/RELEASING.md` 是上游维护者的发布说明，保留其原措辞即可。

### 5.5 想放弃这次合并

```bash
git merge --abort
```

合并已完成但想重来：

```bash
git reset --hard HEAD~1        # 只在自己的工作分支上用
```

### 5.6 生成物被"本地运行中的实例"改写（不是冲突，但很坑）

如果 DSH 或独立服务正跑着这个目录的代码，它可能在启动/热重载时**按 `vendor/channel-pack/pack.js` 重新生成** `packages/standalone/channels/business.mjs`。而上游仓库里 `pack.js` 目前落后于 `vendor/channel-pack/src/`（`src/qoder-wasm.ts` 的内存回收修复还没进 `pack.js`），于是重新生成会把已经修好的产物"降级"。

判断方法：`git status` 里出现你没动过的 `packages/standalone/channels/business.mjs`，`git diff` 里是文件头 `原渠道包 SHA256` 变了 + 删掉若干修复代码。

处理：

```bash
git restore -- packages/standalone/channels/business.mjs   # 以提交里的版本为准
```

提交前先 `git status` 扫一眼；需要长时间折腾仓库时，最好先停掉本地在跑的 DSH / 独立服务。

---

## 6. 可选：让生成物冲突彻底消失

```bash
printf 'packages/standalone/web/** merge=ours\n' >> .gitattributes
git config merge.ours.driver true
```

之后合并 `packages/standalone/web/**` 会静默保留自己这一侧，不再停在冲突里；**但必须记得合并后跑一次 `npm run build:standalone-ui`**，否则会留着过期产物。
注意这是本机 git 配置，别人 clone 后没有这条配置；不要把它当成"CI 也会这样"。

---

## 7. 版本、清单与自动升级（最容易被覆盖的地方）

- 插件内"检查更新 / 立即升级"读的是**上游签名的** `feed/manifest.json`，装下来的是**带广告的官方 `client.js`**。
  上游一发新版本、点一次升级，`no-ads` 的改动就被整体覆盖。
- 因此：**日常不要点插件里的升级**；要更新就跟上游合并（第 3 节），不要用应用内升级。
- 合并后 `build-manifest --check` 报 `client.js: size … in the manifest, … on disk` 属正常——清单由维护者私钥签名，我们改不了也不该伪造。
- 真要用应用内升级/自己发版，三件事缺一不可：
  1. `package.json` 版本抬到**高于**上游；
  2. `node scripts/build-manifest.mjs --key <你的 Ed25519 私钥>` 重签清单；
  3. 把 `src/updater.js` 里 `PINNED_MANIFEST_PUBLIC_KEY` 换成你自己的公钥（否则插件拒绝安装你签的包）。
- 想连公告/升级源都走自己的仓库，改 `src/feed.js`、`src/updater.js` 里的 `REPO` 常量，或把插件设置里的 `feedUrl` 指向你的仓库。

---

## 8. 不要做的事

- ❌ `git init` 或重新 clone 后手工搬文件——会丢失与上游的共同历史；
- ❌ 直接往 `main` 提交——镜像分支一旦有本地提交，`--ff-only` 永远失败；
- ❌ `git push --all` / `git push --mirror`——会把上游几十个分支和 refs 一起推上去；
- ❌ 手工编辑 `packages/standalone/web/*`——只能由 `npm run build:standalone-ui` 生成；
- ❌ 提交 `node_modules/`、`.verify/`、`packages/desktop/src-tauri/.node-license-cache/`；
- ❌ 无视 `git status` 里莫名其妙出现的 `packages/standalone/channels/business.mjs`（见 5.6，是本地运行中的实例重建的，直接还原）；
- ❌ 在 `no-ads` 上 `git push --force`（除非你确认只有自己用，并加 `--force-with-lease`）。

---

## 9. 我们相对上游改了什么（冲突时对照用）

**删除**
- `src/sponsor.js`、`src/sponsor.css`
- `packages/standalone/frontend/sponsor.tsx`
- `scripts/build-sponsor.mjs`、`scripts/sponsor-test.mjs`、`scripts/sponsor-ui-test.mjs`
- `docs/sponsor-advertisement.md`、`docs/images/sponsor-beichen-examples.jpg`、`docs/images/sponsor-ui-preview.jpg`
- `docs/images/rails/sponsor-sky.svg`、`docs/images/sponsor-beichen-logo.png`（v3.2.7 新增的赞助素材）

**修改**
- `client/src/00-prologue.js`、`10-copy.js`、`20-styles.js`、`45-dom.js`、`60-pages/72-free.js`、`74-eac.js`、`90-apply.js`（生成 `client.js`）：去掉「北辰 API 中转站」横幅（组件/常量/中英文案/样式）；去掉 urgent 公告的全屏弹层（`showUrgentModal`、启动补弹、到到达弹层），urgent 改为红色 toast；连带的文案键与 `.ofm_holdhint` 样式一并删除。每轮同步还要复查上游新增 locale 是否又补了这些已删功能的译文（v3.0.0 的俄语 locale 就补回了 `sponsor.banner*` 与 `news.urgent*`）
- `packages/standalone/frontend/app.tsx`、`components/shell.tsx`、`system/shell.css`、`runtime/pages.ts`、`studio-app.tsx`、`studio-entry.css`：去掉侧边栏「来自赞助商的广告」菜单、`sponsor` 路由、每日弹窗挂载与 Studio 的赞助页签
- `packages/standalone/frontend/i18n.mjs`：删除 `nav.sponsor` 文案键（中英两套字典），`nav.groupSponsor` 改名为 `nav.groupSupport`
- `scripts/build-standalone-ui.mjs`、`client/source-test.mjs`、`scripts/test-all.mjs`：移除广告相关构建/套件登记与 build-sponsor 测试块
- `scripts/*-ui-test.mjs`、`scripts/*-e2e*`、`scripts/multimodal-demo.mjs`、`scripts/ui-perf-audit.mjs`、`packages/standalone/tests/local-hub-market-ui-browser.mjs`：去掉"等广告弹窗再关"的兜底逻辑
- `scripts/native-accounts-ui-test.mjs`：删掉预置 `ofm.sponsor.last-shown.v1` 的 `noSponsor` init script（每日赞助弹窗早已移除，预置只会掩盖回归）
- `src/feed.js`：`holdSeconds` 注释更新（字段仍归一化，客户端不再弹层）
- `README.md`、`README_EN.md`：删除上游新增的赞助商区块（v3.2.7 起又出现）

---

## 10. 当前状态快照

- 记录时间：2026-12-26
- 上游基线：`73a4f07`（Merge pull request #1461 from Ebony-Vinyl/release/sync-3.2.7，v3.2.7）
- 版本：`package.json` 为 `3.2.7`（与上游同版本，故不会触发应用内升级）
- 客户端源码：`client/src/**` 40 个分片生成 `client.js`（1349113 字节），`build-client --check` 通过
- 控制台产物：已由合并后的源码重建（64 个本地资源，含 Studio 入口），`build-standalone-ui --check` 通过
- 广告自检：4.1 的全仓 grep 无输出；`client.js` 广告标识 0 处（上游同基线为 57 处）；产物 `app.js`（90582 字节）/`app.css`（625621 字节）无 sponsor
- 校验：`client-lint` OK（1368 个文案键、365 条样式规则、40 个分片）、`client-source`（25 项）、`standalone-frontend-test`、`standalone-nav-test`（7/7）、`typecheck:standalone` 通过；`standalone-page-lifecycle-test` 按上游说明跳过
- 分支状态：`main`=`upstream/main`=`73a4f07`；本地 `no-ads` 同步提交 `5e05ab0c`；`origin/main`=`52eef7c`、`origin/no-ads`=`0918fca`（本环境无 SSH 凭据，未能推送）
- tag：`v3.0.1`–`v3.2.7` 等已 fetch 到本地，但**没有**推到 fork（避免触发 fork 的 release 工作流）
