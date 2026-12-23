# 生产环境上线计划

本计划覆盖 Outrun DApp 生产前端、OutrunBackend 派生索引、观测告警、发布与回滚。当前处于本地测试阶段，默认前端部署平台为 Vercel；Cloudflare 在完成运行时兼容性验证前只作为 DNS/CDN/安全代理候选，不作为默认应用运行时。实现细节以现有架构和契约文档为准，本文件只定义生产上线顺序、门禁和回滚。

- 架构与部署约束：`docs/architecture.md`
- 性能与数据预算：`docs/engineering/performance.md`、`docs/audit/outrun-dapp-performance-architecture-audit.md`
- 后端运行与运维：`../OutrunBackend/docs/spec.md`、`../OutrunBackend/docs/runbook.md`
- 安全与 CSP：`docs/security/`, `docs/security/csp-origins.json`, `proxy.ts`
- 交付闸门：`AGENTS.md`, `pnpm gates`

**不可突破的原则**

- 不修改白名单、不删除失败用例、不弱化预算或安全断言来上线。
- 不新增第二数据源、构建数据源开关或静态数据快照；所有展示读数继续遵守链上/子图真源、OutrunBackend 派生索引可重建、缺失为 `null` 的规则。
- 客户端不接触服务端密钥；`NEXT_PUBLIC_*` 只放公开标识；DSN 只按现有监控边界使用。
- Preview、Staging、Production 环境变量、域名和钱包配置完全隔离。
- 每个生产发布记录应用 commit、lockfile hash、ABI 版本与 deployment manifest hash；没有匹配的合约/ABI 清单时停止写操作并回滚。

## 1. 当前前置状态

本地已完成的工作不代替生产门禁。生产前仍需处理：

- **主网/测试网环境模式**：当前 `lib/web3/chains.ts` 的主网条目是结构性未部署状态，主网 RPC/子图/合约地址和主网/测试网切换模式未作为生产完成项。生产前完成主网配置、模式隔离与对应测试。
- **主网合约与 ABI**：按 `docs/architecture.md` 的合约并行开发与 ABI 冻结流程，完成 ABI `v1` 冻结、三主网合约部署、manifest 地址/部署块/实现 codehash 认证及 Kernel V3.3 链上证据复核。未认证的链保持只读。
- **代码合并**：重构分支通过独立 review 并合入受保护主分支后再进入生产发布；本计划不替代代码审查。
- **完整视觉与交互验收**：zh/en、三档视口、连接/恢复/OAuth/断开/错误/降级/空态等受影响的真实浏览器截图与 axe 走查必须完成；`pnpm gates` 和 `pnpm test:e2e` 不替代人工状态验收。
- **真实测试网基线**：复跑 `local-testnet-baseline.md` 的 Locked 路径。Unlocked 页面需要已解锁的公网测试网 Verse，或使用与本地 Anvil fork 同步的隔离子图验证；仅推进 fork 时间不会更新公网子图。两类样本分列，不当作生产 p75。

## 2. 平台与拓扑

### 2.1 环境划分

| 环境 | 数据网络 | 代码来源 | 用途与要求 |
| --- | --- | --- | --- |
| Preview | 测试网 | PR 分支 | 视觉/功能验收；仅测试网密钥，禁止生产密钥 |
| Staging | 三条测试网 | 接近生产构建 | 真实合约、Privy、Kernel、Graph 集成；完整 smoke/axe/CSP/钱包状态验收 |
| Production | 三条主网 | 受保护主分支 | 真实用户流量；只使用主网配置；禁止复用 Preview/Staging 密钥 |

### 2.2 前端平台（默认 Vercel）

- Vercel 项目设置 Node.js `26.x`，并记录实际 `process.version`；本地/CI 仍按 `.node-version` 使用 `26.15.1`。
- `vercel.json` 的 install command 保持 `node scripts/bootstrap-pnpm.mjs`，确保 pnpm 版本由 `packageManager` 锁定；构建前确认 frozen lockfile。
- 生产只从受保护主分支产生；生产域名、Preview、Staging 使用独立环境变量和访问控制。
- 核对生产响应：`Content-Security-Policy` 每请求一个 nonce、`frame-ancestors 'none'`、HSTS、`X-Frame-Options: DENY`、COOP/CORP/Permissions-Policy 生效，且不出现 `X-Powered-By`。
- 在真实域名执行 `node scripts/check-csp-policy.mjs --base-url https://<production-host> --path /`；同时检查代理/CDN 是否剥离或改写 `X-Middleware-Rewrite` 以及安全头。
- Vercel 多实例不会共享当前进程内 L1 缓存。上线前用真实流量/日志确认缓存复用、外部 RPC/Graph 调用和写后失效是否在预算内；若重复调用或延迟超过预算，再按审计中的共享 L2 方案评审，不在上线前默认引入新基础设施。

### 2.3 Cloudflare 候选路径

Cloudflare 默认只可先作为 DNS/CDN/WAF 放在 Vercel 或自托管源站前面。选择 Cloudflare Workers/Pages/OpenNext 作为应用运行时时，必须先完成兼容性 spike 并留证：

- Next.js 16.5.3 的动态路由、`proxy.ts` 每请求 CSP nonce、RSC/Flight、Server Actions 返回节点、cookies、流式响应、请求重写与安全头。
- `node:*` API、Postgres 客户端、持久化 SWR 磁盘缓存/文件系统语义、`next start` 构建产物与 Vercel 部署差异。
- 真实浏览器 smoke/axe、钱包登录/恢复、OAuth 回跳、写后刷新、CSP 三判据、回滚与日志。
- 任一项不通过就保持 Vercel 生产；不得为了平台切换修改数据真源、CSP 或测试断言。

### 2.4 OutrunBackend 拓扑

早期生产可以**不启用** OutrunBackend：DApp 保持 `OUTRUN_METRICS_MODE=auto`、不配置 `DATABASE_URL`，由现有降级阶梯走 Graph/live。启用后端时：

- 后端使用 OutrunBackend 的 `docker-compose.yml` + `compose.prod.yml`，目标资源为其文档验证的 4 vCPU / 8 GB 主机档；单机单 worker，Postgres 16 与 worker 在同一受控主机/私有网络。
- DApp 服务端只使用只读角色连接 Postgres（`deploy/readonly-role.sql`）；`DATABASE_URL`、`RECOMPUTE_TOKEN` 永远不进入浏览器包。
- `RECOMPUTE_TOKEN` 至少 32 字符，DApp 与后端一致；后端 recompute 端口只绑定回环或私有网络，禁止裸开公网。
- 若 DApp 在 Vercel 而 worker 在另一台主机，回环 `127.0.0.1:4176` 不可达：必须按跨仓契约将 recompute 做成服务端可配、带 token 的私有网络/HTTPS 端点并测试；在完成前接受写后派生行按 lane 周期收敛，不把 recompute 失败当写失败。
- 后端生产主网支持需要扩展其链配置/地址/子图映射并通过 OutrunBackend 自身 gates；这项属于跨边界变更，未完成前不要把主网 DB 读路径当作生产必需能力。

## 3. 环境变量与密钥清单

只列变量名，不把真实值写入仓库或文档。

### 3.1 OutrunDapp

- 目标链集对应的 RPC 主/备键：Alchemy 主端点、Infura fallback；主网与测试网分开配置，公共 RPC 不进入生产 fallback。
- Subgraph 端点：`SUBGRAPH_ENDPOINT_*`（生产用 Graph Network，测试网 staging 用 Studio；按当前 `lib/web3/chains.ts`/部署配置补齐主网条目）。Graph Network 网关与凭据只留服务端。验收 Portfolio 的 SSR 和连接兜底两条路径：浏览器只接收公开的 Studio 查询 URL；无合规地址时传 `null`，验证 CDP 仓位走既有 RPC 全表扫描，并复测请求预算。
- 钱包：`NEXT_PUBLIC_PRIVY_APP_ID`；在 Privy 控制台配置生产域名、允许 origin 与用量上限。
- 监控：`NEXT_PUBLIC_SENTRY_DSN`（构建期）、服务端 `SENTRY_DSN`（运行时，若配置）；启用 RUM 时按平台补对应变量并更新 CSP/隐私登记。
- 可选后端：`DATABASE_URL`（只读角色，server-only）、`RECOMPUTE_TOKEN`（与后端一致）、`OUTRUN_METRICS_MODE=auto`、`METRICS_STALE_MS`、`CURSOR_SECRET`（多实例时共享；单实例可留空）。
- 来源/代理：`APP_ORIGIN` 与平台自动提供的 `VERCEL_URL`/`VERCEL_PROJECT_PRODUCTION_URL` 按现有 CSP 报告逻辑配置；生产域名必须稳定。
- `NEXT_PUBLIC_*` 会编入构建产物，变更需重建；服务端密钥可独立轮换。

### 3.2 OutrunBackend

- `DATABASE_URL`、`RECOMPUTE_TOKEN`、三条链 `SUBGRAPH_URL_*`；健康告警按 runbook 配置 `HEALTHCHECK_PING_URL`，可选 `HEALTH_ALERT_WEBHOOK`、Telegram 变量。
- `.env` 权限 `chmod 600`；不得提交到 git，不得在日志/错误消息/前端 bundle 中出现。
- 主网启用时补齐 OutrunBackend `config/chains.json` 与主网 subgraph/RPC 配置，并同步跨仓契约 fixture 和测试。

## 4. 观测、基线与告警

### 4.1 上线前接入

- **Vercel 路径**：按已选方向接入 Speed Insights 或等价生产 RUM；接入前核对套餐额度、采样、隐私边界，并在 `docs/security/csp-origins.json` 登记所需 origin，更新相关 CSP 测试与文档。新增依赖必须过 `pnpm gates` 中的依赖审计闸。
- **非 Vercel 路径**：使用第一方 beacon（同源上报）+ `Server-Timing` + 服务端结构化日志；同样完成 CSP/隐私审查。
- **Sentry**：按现有延迟初始化、脱敏和采样配置使用；无 DSN 不加载、不发送。未经明确决定不要把 tracing 采样或 Session Replay 打开。
- **服务端结构化日志**：至少记录路由、耗时、外部调用计数/耗时、缓存命中、降级 source、breaker 状态；禁止记录查询串、密钥、完整用户地址或交易签名。
- **合成与可用性**：为生产 `/`、`/portfolio`、`/memeverse/explore` 和真实 Verse 详情设置外部可用性探测；保留 Playwright 合成 smoke 作为发布后检查。

### 4.2 告警阈值

沿用 `docs/architecture.md` 的监控口径，至少覆盖：

- RPC 5 分钟错误率 > 1% 或 p95 > 2 秒。
- Graph 查询错误率 > 1% 或索引落后超过 120 秒；索引落后时静默降级，不做用户可见报错。
- 交易 Pending 超过 2 分钟提示用户，超过 10 分钟触发运维告警。
- Privy、Alchemy、Infura、Graph、Vercel 用量达到 70% 预警、90% 高优先级告警。
- OutrunBackend worker 心跳超过 `METRICS_STALE_MS`（默认 1 小时）、任一 lane 过期、`backfill_done` 未全链完成、worker 服务退出/重复实例锁冲突（日志 exit 78）、Postgres 不可用或备份失败。
- 生产主机/TLS 证书/域名/健康检查死信；`pnpm health:alert` 的定时器必须真实触发并能发出失败通知。

### 4.3 上线后基线

上线后用真实流量采集 7 天：每路由 p50/p75 TTFB/LCP/INP/CLS、首屏 JS brotli、外部 RPC/Graph 调用与费用、DB source 命中/降级比例、worker 心跳与 lane 延迟、Privy MAU、Vercel/Cloudflare 用量、Sentry 错误率。把实测值与审计目标对比，再决定是否启用共享 L2、后端扩展、RSC 流式边界或其他 Phase 3 可选项；没有实测不锁定生产性能数字。

## 5. 发布、验收与回滚

### 5.1 发布前门禁

在合并到受保护主分支前执行：

```bash
pnpm install --frozen-lockfile
node scripts/check-runtime.mjs --strict
pnpm gates
```

在 Staging 部署后执行：

```bash
E2E_BASE_URL=https://<staging-host> pnpm test:e2e
node scripts/check-csp-policy.mjs --base-url https://<staging-host> --path /
```

并人工完成 zh/en 三档视口截图与 axe 走查、钱包连接/恢复/OAuth/断开/Privy 不可达、Portfolio 连接过渡、Verse tab/写后刷新、错误与降级态验收。主网发布前确认 ABI/地址/codehash/Kernel 认证证据、主网配置及环境变量隔离全部通过；未完成则停在 Staging。

### 5.2 发布顺序

1. 合并受保护主分支；确认工作树干净、commit、lock hash、ABI 版本和 deployment manifest hash记录完整。
2. 发布 Production；先观察只读页面、CSP/安全头、健康检查和关键路由 5xx，再按已认证链逐步验证钱包连接和最小真实写操作。
3. 观察 24 小时：错误率、延迟、降级 source、外部调用与用量、worker 健康；无异常后再扩大流量/启用后端读路径。
4. 若启用后端：先部署/迁移/回填并通过 `pnpm health`，再配置 DApp 只读角色与 recompute，最后验证 auto gate 与回退到 Graph/live。

### 5.3 回滚

- 前端故障：回滚到最近匹配当前合约/代理/codehash 的生产构建；没有匹配 ABI/manifest 时进入只读维护并停止写操作。
- 后端故障：停止 worker，按其 runbook 回到上一镜像 tag；迁移只追加不回滚，必要时停旧后恢复最近 `pg_dump` 备份并重跑完整 backfill，验证 `pnpm health`。
- 数据源降级：保持现有 `db → graph → live → none` 自动阶梯；不通过修改客户端或新增开关绕过。
- 每次回滚后重新验证 CSP/安全头、健康检查、真实只读页面与关键写路径；记录 incident 与证据缺口。

## 6. OutrunBackend 启用与展示字段扩展（触发后执行）

### 6.1 启用触发条件

满足任一条件才把 DB 读路径列为生产必需：

- 发现页 live 分页缺陷已修复并验证，或业务接受单页边界；任一链 Verse 数量接近现有子图 1000 行窗口（提案在 500 行/链开始演练、800 行/链前由 DB 承接）。
- 实测 Graph/RPC 延迟或账单超过目标；或写后派生行即时可见/扩展展示字段成为已确认需求。
- 单机后端已有运行资源且实测成本与新流量收益相比可接受。

### 6.2 启用步骤（OutrunBackend 主机）

```bash
cp .env.example .env    # 填 DATABASE_URL、RECOMPUTE_TOKEN、SUBGRAPH_URL_*，chmod 600
docker compose -f docker-compose.yml -f compose.prod.yml up -d --wait postgres
pnpm migrate
docker compose -f docker-compose.yml -f compose.prod.yml up -d --build worker
pnpm backfill
pnpm health
```

验收：`pnpm health` 退出码 0、`ok: true`、三链 `backfillDone: true`、worker 心跳与所有 lane 新鲜；建立只读 `outrun_ro` 角色给 DApp；验证 loopback/私有网络 recompute；配置 `pg_dump` 备份与恢复演练、systemd 健康告警定时器；配置日志轮转。回滚见 `../OutrunBackend/docs/runbook.md` 与 §5.3。

### 6.3 Phase 4 展示字段/schema 扩展

当前未开始。含义：OutrunBackend 现有派生表只存排序键、聚合指标和部分字段；发现页 DB 路径在页缓存未命中时仍要额外查一次 Graph `VerseCards` 补卡片公开展示字段（例如 `name/symbol/description/created_at/ends_at/unlock_at/memecoin/u_asset` 等；可选首页 participant/TVL 聚合只在满足既有 60 秒新鲜度契约时考虑）。

启动条件：DB 已稳定启用、生产基线与调用记录证明 Graph 卡片补查占比值得、且获得跨边界评审授权。执行要求：

1. 先改 OutrunBackend 规格、迁移和 lane/backfill，所有新列 nullable、缺失仍回退 Graph；不改写既有数据口径，不新增第二真源或构建开关。
2. 追加迁移后先在 OutrunBackend 部署并回填，验证结构/价格/对账 lane 与跨仓 vendored contract fixtures；不把 Verse 详情实时读取搬到 DB。
3. 前端 `metrics-repository.ts` 优先读取新字段，缺失/旧后端继续走现有 Graph 回退阶梯；覆盖迁移前后、旧前端兼容、回滚场景。
4. 回滚顺序：先回滚前端读取，保留 nullable 列；后端按 runbook 回滚；旧前端必须能忽略新列。任一新旧兼容或降级测试失败，不发布。

## 7. 上线完成清单

- [ ] 主网/测试网环境模式、主网链配置与 ABI `v1`/地址/codehash/Kernel 认证证据齐全。
- [ ] 重构分支已通过独立 review 并合入受保护主分支；工作树干净。
- [ ] `pnpm gates`、Staging `pnpm test:e2e`、CSP 三判据、完整 zh/en 三视口视觉/axe 状态验收通过。
- [ ] Privy 生产域名/用量限制、RPC/Graph 生产端点与限额、CSP origin/隐私登记完成。
- [ ] Sentry/平台 RUM 或第一方 beacon、结构化日志、外部可用性探测和告警阈值接线并实测失败通知。
- [ ] 发布/回滚演练通过；有匹配旧构建、ABI/manifest 或维护只读方案。
- [ ] OutrunBackend 明确选择：未启用时确认 `OUTRUN_METRICS_MODE=auto` 且无生产 `DATABASE_URL`；启用时完成 §6.2 全部验收、备份恢复演练与只读角色。
- [ ] 生产 7 天基线已采集，性能/成本目标按实测更新；是否进入共享 L2、Phase 3 可选项或 Phase 4 展示字段由数据决定。
