# Brief：`/memeverse/explore`（Memeverse 发现）

- surfaces.json ID：surface.discovery
- 依据：architecture §2；source.memeverse.state-machines verse/state-machines.md、source.memeverse.lifecycle lifecycle-details.md；source.outrunbook.memeverse-lifecycle、source.outrunbook.memeverse-vs-pump-fun；product-intent.md surface.discovery
- 产品性选择：阶段=分组维度；默认创世中 tab；排序/过滤项见下文
- 实现：`components/discovery/discovery-page.tsx` 等 `components/discovery/*`

## 1. 用户任务

- 目标用户：P1/P5（浏览与发起）；三档路径的选品起点
- 用户任务：按阶段浏览 Verse；过滤/搜索；比较（进度/规模/剩余时间）；进入目标 Verse
- 完成定义：点击进入 `/memeverse/[verseId]`
- 最重要的一个决策：**选哪个 Verse 参与**（比较创世进度与规模）

## 2. 核心组件

| 组件 | 职责 |
|---|---|
| 阶段 tab | 创世中（默认）/锁定中/已解锁——阶段=分组维度，不跨阶段混排；无「全部」tab、无「退款」tab（退款态 Verse 的动线由 Portfolio 页承接，发现页内经搜索可达） |
| 排序切换 | 按阶段 tab 区分排序项：创世中=创建时间/创世截止/累计募集（全链 Σ(normal+leverage) 按 uAsset×USD 折算排序，与卡上「全链筹集」同数；live 降级同口径，无价资产回退 uAsset 原值、单一无价行沉底）/参与人数/进度；锁定中=创建时间/解锁时间/交易量(24h)/市值/质押年化/国库资金；已解锁=同锁定中减解锁时间；跨阶段搜索视图仍按当前 tab 的排序项执行，可空字段（该槽位无读数）恒沉底 |
| 黄昏区 | 已截止未推进的 Verse 留在创世中 tab，卡片只显示绝对截止时间、排序按截止时间数值无「末位」特判；截止后的推进与倒计时由详情页 EndGenesisButton 承载（口径见 verse-overview 黄昏区段） |
| 过滤器 | 查看链（单链单选，无「全部链」：各链创世独立结算，跨链合计进度无合约定义；默认第一条有子图端点的链；无子图端点的链在选项中禁用并标注，URL `?chain=` 常写）/创世模式（全部/Normal Mode/Fast Genesis——按链上 fastGenesis 创建参数过滤，URL `?mode=normal\|fast`）。创世模式筛选仅创世中 tab 显示（Locked/Unlocked 无模式筛选）；其余阶段 `mode` 参数忽略不生效、切换 tab 时从 URL 收敛 |
| 搜索框 | 名称/symbol 为 trim+小写+子串包含；完整 CA（`0x`+40 位 hex）精确匹配（子图以 Bytes 存地址，无子串字段）；query 非空时不按 tab 阶段过滤，跨阶段生效。CA=子图 `verse.memecoin`——代币合约在注册时即部署（MemeverseLaunchImpl.sol:76），创世中/退款/锁定/已解锁全阶段携带；创世成功后才部署的是四池流动性与治理组件 |
| Verse 列表 | 行/卡（按阶段 tab 明示字段集，不同阶段展示不同信息）：通用列=名称、symbol、阶段徽章、治理链标识、缩略图（仅内置媒体资产的行有；链上数据行无资产→空框=null 槽，symbol 字标在卡头）；**卡头市值**=（名称与徽章之间）单行 `MC:` 标签+美元口径（`$` 前缀，B/M/K 缩写固定两位小数、随 locale 不换算亿/万、无 ≈），数值=`Verse.marketCapUsd` 分阶段：创世=Σ 各落地链 ((normal+杠杆本金)×7/10+preorder)（uAsset 计；杠杆本金=子图 `totalLeveragedDebt`=POLend `getTotalLeveragedDebt`，即创世参与资金「普通资金+杠杆本金」进主池的 70%，不是杠杆利息）× 当前 uAsset 美元价、已部署（锁定/已解锁）=Σ 各链（本链代币供应 × 本链主池价，uAsset 计）× uAsset 美元价、退款=0（该链未部署流动性、代币零供应——供应仅在创世成功结算时铸造；链上定义为 0 而非 null）；任一链缺价或缺供应时该链贡献缺失→显示其余链合计（部分和）；全部链不可读、或该 uAsset 无美元价时不渲染；排序表路径由后端在 USD 单位内折算同口径；**创世中（默认）**=所选链单链口径进度（普通资金+杠杆利息距该链最低成功额度 %，lifecycle.md:35-49；每条链的 genesis 各自独立结算，禁用跨链合计进度）+创世截止（`genesisEndtime` 键，绝对时间戳）+Fast Genesis 徽章（fastGenesis=true，青色功能信号）+全链筹集槽（`omniRaised`=Σ 各落地链 (normal+leverage)，不含预购；**部分和**——读失败的链跳过、不整槽作废，db 路径回退 `size_uasset`/Σ`local_holders` 同行为）；**锁定中与已解锁**（两阶段卡内容一致）=Staking APR (7D)+Volume (24h)（$，美元口径）+参与人数（信号区三行读数，APR 置顶；参与人数=全链参与地址合计 `omni_holders`（各链 distinct 计数相加，跨链不去重；排序项同口径））+国库资金（$，美元口径；排序表=后端按资产白名单估值，live 回退仅计治理方本币 uAsset 余额，标签统一为「国库资金」）+解锁时间（绝对，`endTime+FIXED_LOCKUP_DURATION(365d)` 推导——MemeverseRegistrationLib.sol:14）；数据口径=Staking APR 取金库 7D 档 ratio→百分数（db `staking_apr`，live 同链金库 7d 窗口，与详情页同窗口同值）；Volume 为 USD（db `volume_uasset_24h × uAsset 美元价`，live 各落地链小时桶求和 × uAsset 美元价）；国库资金为 USD（db `treasury_usd`，live 治理链金库余额 × uAsset 美元价）；机制口径 source.outrunbook.memeverse-memecoin-staking+dao-governance.md，生产读链上值；卡片不展示描述行。无列表「展示模式切换」（Normal/Flash 切换不采纳）；Fast Genesis 徽章+筛选按链上创建参数，属采纳范围（glossary B） |

桌面：tab+搜索一排，过滤器左列，列表主区（表格型——four.meme/pons 列表为密度参照系，非视觉参照）。移动：tab 横滑，过滤器抽屉，列表卡片纵排。密度=中。

## 3. 数据依赖

排序列表/计数/进度主路径=OutrunBackend 只读 Metrics API（读取 `verse_totals`/`verse_metrics` 派生索引，api→graph（仅关键词搜索）→live（完整分页：子图原生时间戳键 `createtime`/`endtime`/`unlocktime` 走 O(1) `(field, id)` keyset 游标无行数上限；派生排序含全链 `participants` 在 <1000 行窗口内两阶段轻量排序+按页补卡+30s 入口缓存支持连续翻页；live 游标会话粘滞、刷新首页恢复 API；命中 1000 行上限时自动重定向规范 URL 至 `createtime` keyset、游标持久化 `cap` 并在排序下拉框禁用派生项），三跳之内静默降级——无可见横幅；none（三跳都不可答）→结果区 error 态（danger 描边 + 原因 + Retry / 换链），口径见 architecture.md §9.2 与 spec §7/§10）；关键词搜索与卡片展示字段补齐=Graph（RSC，短缓存+去重）；交易热度（已解锁 tab）=排名表 `volume_uasset_24h`（API 主档），live/搜索档=Graph 按小时桶现算。

## 4. URL 状态

`?stage=genesis|locked|unlocked&sort=…&order=…&chain=…&mode=normal|fast&query=…&cursor=…`——全部进查询参数（轴集=stage/sort/order/chain/mode/query/cursor）；`cursor` 是排序列表的 keyset 续页令牌（spec §7：指纹=chain/stage/mode/query/sort/order，过滤轴变化即丢 cursor 回第一页），关键词搜索保留 `page=`（Graph ≤1000 行窗口，仅 query 非空时生效；query 非空忽略 cursor、query 为空忽略 page）；分享还原视图；tab 切换更新 URL（后退可用）；live 命中 1000 行上限回退排序时由服务端重定向规范 `sort` 并丢弃旧派生 `cursor`。无 `all`/`refund` 值（跨阶段仅经搜索，退款态 Verse 动线由 Portfolio 承接）。

## 5. 文案键

阶段名与排序标签=`discovery` 扁平键（`progress`（Success thresholds/距最低成功额度）、`omniRaised`、`sortVolume`（Trading Volume / 24h 交易量）、`sortUnavailable`（Unavailable / 暂不可用）等，随 `sort-options.ts` 排序全集）；`mode/allModes/normalMode/fastGenesis`（创世模式筛选器）；`fastGenesis`（Fast Genesis 徽章，glossary B）。术语引 glossary B 节。

## 6. 全状态标注

state.wallet.disconnected rendered-here（未连接完全可读）；state.wallet.connecting delegated（钱包选择器）；state.wallet.wrong-network N/A（本页无写操作——错链语境由目标页承载）；state.account.connected-eoa、账户启用、授权与交易状态（见状态矩阵） N/A（本页无写操作）→ 链接交易中心/钱包面；state.data.loading rendered-here（过渡态：根 `.discovery-browser` 挂 `aria-busy`、结果区调暗，`loading.tsx` 不做——patterns.md §3.1）；state.data.empty rendered-here（按成因分三支：筛选无结果→「没有匹配的社区」+清除筛选；创世中零数据→「还没有创世中的 Verse」+去创建 CTA；锁定/已解锁零数据→「这个阶段还没有 Verse」+查看创世中；零数据文案只在数据梯给出可读页时渲染——硬失败 `source='none'`（含链子图不可用，`rowsFromChainPage` 上报）渲染 error 态（`.empty-state[data-tone="danger"]` + Retry + 其余可选链链接，`role="alert"` 只包文案），不冒充无匹配——§8 降级口径）；state.data.error rendered-here（RSC 抛错→error 边界重试）；state.protocol.paused N/A（页面级）；state.data.index-unavailable rendered-here（链缺少子图端点→过滤项禁用）；state.data.index-lag rendered-here（静默降级——数据路径承载，无横幅）；state.transaction.rejected N/A。

## 7. 可点击主流程

纯导航页：tab/排序/过滤/搜索 → 列表更新（URL 同步）→ 点行 → Verse 页。无写操作。

## 8. 错误恢复

Metrics API 挂：`NOT_READY`/`unpriced-asset` 在 gate TTL 30 s 内静默降级，其他失败熔断 30 s→live（子图原生时间戳键 keyset 全量分页；派生排序 <1000 行内可完整分页，≥1000 行自动退回 `createtime` keyset 且排序下拉框禁用派生项），前两跳静默降级无横幅；三跳全部失败时结果区渲染 error 态（danger 描边 + 原因 + Retry / 换链），不渲染「无匹配」；The Graph 挂：搜索空、列表数字仍在（Metrics API）、卡片字段空槽；worker 停：用库里最后一轮值，心跳停超 1 h→live；RSC 抛错→error 边界重试（不清空 URL 参数）；单行数据缺字段：该行降级显示，不阻塞列表。

## 9. 视觉证据

DESIGN.md 四轴；阶段徽章=VerseStage 契约；进度条零 glow、tabular-nums；列表密度参照 pons/four.meme（消费级两档），视觉语言用自身系统（不抄片段版面）。

## 10. 数据场景

`normal`/`zero-balance`（创世中空态）/`index-lag`/`undeployed`（过滤项禁用）/`rpc-fail`；列表数据=链上数据；退款态 Verse 经搜索可达、动线由 Portfolio 承接；Fast Genesis 筛选按链上 `fastGenesis` 创建参数。
