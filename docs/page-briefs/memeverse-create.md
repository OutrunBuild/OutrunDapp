# Brief：`/memeverse/launch`（Consensus Launch 创建页）

- surfaces.json ID：surface.launch；**表单机制主源=source.memeverse.registration verse/registration-details.md**；四项生命周期事实（双门槛/快速创世/365 天锁定/治理链枢纽）分源补引 source.memeverse.state-machines state-machines/source.memeverse.genesis genesis（表单机制与生命周期事实分源）
- 依据：product-intent.md surface.launch；source.outrunbook.memeverse-lifecycle:22/36/51-62/77
- 实现：`components/create/create-form.tsx` 等 `components/create/*`

## 1. 用户任务

- 目标用户：P5 发起人
- 用户任务：设定规则（选链+治理链、创世时长、Fast Genesis 开关〔快速创世，glossary B〕）→ 校验 symbol → 看费用报价 → 提交 → 跟踪跨链注册状态
- 完成定义：创世开启、进入阶段推进（Verse 页可见）
- 最重要的一个决策：**治理链选哪条**（治理链=质押/收益/投票枢纽，source.outrunbook.memeverse-omnichain:13）

## 2. 核心组件

| 组件 | 职责 |
|---|---|
| 基本信息表单 | 名称/symbol（格式校验：source.memeverse.registration 规则读链校验，冲突实时提示）/描述/图片（必填——裁剪后经 `/api/upload/logo` 持久化到 R2，返回的 HTTPS URL 作为注册 `uri` 上链；上传成功前 Launch 禁用，失败可重试；合约只校验 `uri` 非空且 ≤512 字节）/**社交链接选填**（Website/X/Telegram——详情与列表展示位；链上元数据是否容纳标 `pending-manifest`，暂存前端/索引层） |
| 链选择 | 多链启动选择器（六链限 §5）+ 治理链单选（必选其一）。治理链 = 注册参数 `omnichainIds[0]`（YieldVault/Governor 落点，`MemeverseLauncherUpgradeable.sol:292`／`MemeverseLaunchImpl.sol:352`），不约束提交交易所在链；提交链 = 钱包所在且部署表带 venue 的链（`registration()` 与 `registerAtCenter()` 均无发起链检查） |
| 参数表单 | 创世时长（1–3 天=注册中心 min/maxDurationDays 读链值）、Fast Genesis 开关（机制=快速创世：默认关闭；开启=任一门槛达标即可提前结束创世，无需等到截止——state-machines:33-35/lifecycle.md:52-54；UI 命名 Fast Genesis，glossary B；链上字段 `genesis.fastGenesis`）。**初始定价/最低成功额度不渲染**：非注册参数（source.memeverse.registration §3），OB lifecycle.md:22 张力登记 source-map §6 对账区 |
| 费用报价卡 | 注册费用+多链部署费（source.memeverse.registration 费用口径；**报价结构以 spec 为准，字段依赖冻结 ABI 后确认的标 `pending-manifest`**） |
| 提交与状态 | 提交→跨链注册状态（逐链部署进度；源链与目标链事件分开） |

单页表单：基本信息→社区链接（选填）→创世规则；注册报价（随选链联动）并入表单卡尾部 Communities 下方+合约固定条款（锁定期 FIXED_LOCKUP_DURATION=365 天，无输入）；审阅卡（复用确认参与信息形态，报价总额在审阅行内）后提交。密度=中低。

## 3. 数据依赖

symbol/名称占用校验=RPC（实时防抖）；费用报价=RPC（参数联动刷新，`uri` 落地后重算报价）；跨链注册状态=RPC 事件+Graph（RSC 轮询降级）；token logo 上传=同仓 `POST /api/upload/logo`（写 R2，返回 HTTPS URL 作为注册 `uri`，失败态可重试，R2 配置缺失或存储错误时 503/502 fail-closed）。

### req.create.logo-upload
裁剪确认后，token logo 必须经 `POST /api/upload/logo` 上传到 R2 并返回一个 HTTPS URL，该 URL 作为注册 `uri` 进入 `registration()` 载荷（合约只校验 `uri` 非空且 ≤512 字节，不限制前缀）。路由按 magic bytes 只接受 PNG/JPEG/WebP、按 2 MiB 上限截断请求体，拒绝 SVG 与非法类型（415/413）；相同字节按内容哈希（`token-logos/<sha256>.<ext>`）不重复写入。返回的 URL 经 `logoUriOk` 二次校验（HTTPS、无凭据、≤512 字节），校验失败不得提交；裁剪确认后，Launch 在成功的 `uri` 落地前保持禁用（上传中与失败态）。R2 配置缺失、存储上游错误或共享限流后端不可用时路由 fail-closed（503/502），前端展示失败态并提供重试。R2 PUT 设 8 秒总截止时间（幂等键下最多重试 1 次），浏览器上传 15 秒超时后同样进入失败态并可重试。上传写入按可信客户端地址共享限流桶（`LOGO_UPLOAD_*`），与 `/airdrop` 共用代理信任与 Redis 后端。

## 4. URL 状态

单页表单，无步骤 URL 状态；草稿暂存 localStorage（版本化 schema）。

## 5. 文案键

`create.govChainNote`（治理链=质押、收益分配、DAO 治理所在链——glossary 全口径）/ `create.fastLabel`+`fastNote`（Fast Genesis：任一门槛达标即可提前结束创世，无需等到截止时间）/ `create.durationNote`（创世时长 min/max 读值口径）/ `create.rowLockup`（锁定期 365 天硬约束，lifecycle.md:62）/ `create.symbolError`|`symbolTaken`（symbol 格式与占用校验）。剩余资金去向**不展示**。

## 6. 全状态标注

state.wallet.disconnected rendered-here（可填不可提）；state.wallet.wrong-network rendered-here（钱包链无 venue 时禁提并引导切链；钱包链带 venue 则就地提交，不受治理链约束）；state.account.connected-eoa、state.account.enabling、state.account.delegated、state.transaction.authorizing delegated（启用/授权/签名）；交易签名至终态（见状态矩阵） rendered-here（部署状态弹窗：源链确认≠部署完成；逐链状态由 `readRegistrationSpread` 读各链 launcher `getStageByVerseId` 判定，revert=`InvalidVerseId` 即未落地，不依赖 tx-center 的 `destination-confirmed`）；state.data.loading rendered-here（校验/报价骨架）；state.data.empty N/A（表单无空态语义）；state.data.error rendered-here（校验失败+重试）；state.protocol.paused N/A；state.protocol.undeployed rendered-here（未部署链不可选）；state.data.index-lag rendered-here（注册状态查询降级）；state.transaction.rejected rendered-here（回表单草稿保留）。

## 7. 可点击主流程（写操作——已接 useTxCenter 真实写路径，Kernel type-4 直签 + EIP-1559）

填基本信息（logo/名称/Symbol/时长/资金类型/社区链接）→ symbol 实时校验 → 选链+治理链 → 参数 → 表单尾报价区（费用总额随参数实时刷新）→ Launch 直发钱包签名（无站内确认卡）→ 提交后跨链注册进行中（提交链由钱包所在链决定：带 `MemeverseRegistrationCenter` 则直发 `registration`；只带 `MemeverseRegistrarOmnichain` 则经 `registerAtCenter` 跨至 hub、native-drop 资助 hub 扇出；治理链只决定 `omnichainIds[0]`）→ 部署状态弹窗（`RegistrationSpreadDialog`：逐链列出「注册中 / 已上线」，hub 生成 verseId 后治理链先上线即出现「查看详情」；全链上线按钮变「完成」，点击关闭并复位表单）。注册成功后 verse 详情页经索引可见；失败（占用/费用不可得）走表单内错误行，不弹窗

## 8. 错误恢复

symbol 冲突：行内提示+建议；校验失败：字段级错误（不弹窗）；提交失败：错误解码+重试（草稿保留）；部分链长时间未落地：弹窗 >3min 显示等待说明行（跨链投递由 LayerZero 官方 DVN 自动完成，无手动重试入口；真机口径见 AGENTS.md §9），面板随全链落地自行消失。

## 9. 视觉证据

DESIGN.md 四轴；表单组件行为契约（键盘/错误呈现）；费用报价卡 tabular-nums；无签名动效（唯一品牌 moment 限交易确认）。

## 10. 数据场景

`normal`/`wrong-network`/`zero-balance`（费用余额不足）/`user-rejected`/`tx-failure`（部署部分失败）；symbol 占用=表单校验行为（断言，RPC 防抖）。
