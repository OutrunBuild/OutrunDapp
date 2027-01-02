# 状态矩阵

> 路径以现役路由为准（verse 子功能=详情页 tab）。状态编号引用以 state-catalog 为准。

> 状态语义由 `docs/page-briefs/state-catalog.md` 定义。这里记录各状态的组件表现、操作反馈与适用范围。
> 视觉语言全部走 tokens.css；文案消费化。

## 1. 连接与账户状态（§1 + §11.2）

| # | 状态 | 呈现要点 | 载体组件 |
|---|---|---|---|
| state.wallet.disconnected | 未连接 Disconnected | 只读可浏览（任意支持链）；CTA `Connect wallet`；无自动弹窗 | account-menu / account-dialog |
| state.wallet.connecting | 连接中 Connecting | 显式点击等待钱包岛时顶栏占位、连接 CTA 忙碌；就绪后钱包列表弹层+选中 spinner。chunk 失败或 7s 超时→state.data.error，可关闭或重新加载；后台预热不进入 state.wallet.connecting | wallet-control / connect-wallet-cta / account-center-provider / wallet-selector-dialog |
| state.account.external-eoa | 普通外部 EOA | `Standard wallet`+升级引导（交易前一次性）；能力提示非阻断 | account-menu / account-dialog |
| state.account.embedded-eoa | Privy embedded EOA | 同 state.account.external-eoa 语义，来源标注 `Outrun wallet`（命名走 §2 术语） | account-menu / account-dialog |
| state.account.enabling | 智能账户启用中（Authorization requested/signed、Delegation pending） | 随首次写操作在动作弹窗与钱包内无感推进；账户弹窗不展开九态 | action-dialogs / tx-status |
| state.account.delegated | 已启用 Kernel delegated | 默认执行常态，后续写操作直接进入 Type-4 流程；账户弹窗不常驻显示状态徽章 | tx-status |
| state.account.unsupported-delegation | Unsupported delegation | 写操作行内警示并引导替换或切换账户，不提供继续入口（§14） | action-dialogs / tx-status |
| state.wallet.wrong-network | 错误网络 | 触发器警示+网络对照说明+切换确认 | chain-selector-dialog |
| state.account.changing-delegation | 替换/撤销委托中 | 架构层内部状态；写操作行内引导替换，账户弹窗不设撤销面板 | action-dialogs / tx-status |

## 2. 交易与签名流程（§1 + §7）

| # | 状态 | 呈现要点 |
|---|---|---|
| state.transaction.preparing | Preparing / Preflighting | 交易中心步骤 1-2；可取消 |
| state.transaction.authorizing | Awaiting authorization（7702 授权签名） | 钱包指引文案；首启含授权含义说明（§14：目标实现/链/权限） |
| state.transaction.simulating | Simulating Type-4 transaction | 禁用提交；失败→解码错误+恢复（调参/重试/取消），禁止发送（§7） |
| state.transaction.signing | Awaiting transaction signature | 明确与 state.transaction.authorizing 区分（两步签名各自可见） |
| state.transaction.submitting / state.transaction.confirming | Submitted / Confirming | 进度弹窗 hash+浏览器链接；同步写入账户弹窗「最近交易」进行中行，顶栏账户钮显示在途计数 |
| state.transaction.succeeded | Confirmed | 成功回执入场（`.tx-success`）+结果摘要；账户弹窗「最近交易」更新为已确认行与浏览器链接 |
| state.transaction.reverted | Reverted | 错误解码+恢复动作；明确「Swap 失败≠账户未启用」（§6.3）；账户弹窗「最近交易」保留失败行与解码原因 |
| state.transaction.replaced | Replaced / Cancelled | 终态说明+去向；已广播后被替换/取消记入最近交易，签名前用户拒签不污染历史 |
| state.transaction.rejected | User rejected（拒签） | 非错误语气：「Request cancelled in your wallet」+重试入口 |
| state.transaction.source-confirmed | 跨链发送完成（源腿） | 源链回执即收尾进 Confirmed；Bridge 纯转账随后自动打开跨链状态弹窗；到账移入「最近到账」历史（24h/5 条，含目的链送达交易链接）；窗口关着时只出站内通知，不弹窗（`components/design-system/contracts/global.md` §48）；测试网与主网都由 LayerZero 官方 DVN 自动投递（§7） |
| state.transaction.insufficient-gas | gas 不足 | 签名前阻断（§6.4）+原生币补充入口 |

## 3. 数据与页面状态（§1 + §10 + §15）

| # | 状态 | 呈现要点 |
|---|---|---|
| state.data.loading | Loading | 骨架（保持结构）+ `aria-live` 宣布 |
| state.action.preparing | Preparing（点击动作 → 确认弹窗之间） | 动作按钮原地进入准备态：转圈 +「正在准备交易」，`aria-busy` / `aria-disabled`，保持亮色不置灰；确认弹窗 spec 就位即开，Network fee 行占位「正在计算费用」，数值落地原位填入（contract §7.1） |
| state.page.navigating | Navigating（点击站内导航 CTA → 新路由提交之间） | 链接钮原地进入 busy 态：转圈 +「正在加载」，`aria-busy` / `aria-disabled`，皮肤保持静息态、不响应 hover / 按压 / 点击；状态源=框架 Link pending，新路由提交即回静息（`NavCta`，components.md「导航 CTA pending 态」） |
| state.data.empty | Empty（零余额/零仓位/无数据） | `.empty-state` 结构（contract §10）+行动引导 |
| state.data.error | Error（RPC 故障） | 内联错误+`Retry`；不吞错 |
| state.protocol.paused | Paused（协议暂停） | 黄横幅（受影响操作禁用+原因）+只读不受影响 |
| state.protocol.undeployed | Undeployed（未部署） | 结构化 `Not available on this chain yet`（禁零地址/占位地址，§5） |
| state.data.index-lag | Index lag（subgraph 索引滞后） | 历史类区块空态 `Syncing — history unavailable in this snapshot`（唯一现役位=蜡烛图空态）；聚合数字由数据层等索引追平后收敛（写后刷新管线），界面不做「以链上读值为准」类提示 |
| state.page.result | 成功/失败终态（页面级） | 结果区+后续动作 |
| state.network.testnet | 部署环境身份=testnet | 持续可见测试网标识（构建身份驱动、无切换控件，§5） |
| state.compliance.unaccepted | 合规未确认 | 当前条款版本未确认；触发链上写或客户端钱包签名时拦截并打开 `ComplianceAckDialog` |
| state.compliance.prompting | 合规确认弹窗中 | 弹窗展示 3 条风险与辖区要点及两项必选复选框；未全勾选时黄主钮禁用，并发写请求复用同一待决弹窗；取消返回 `state.compliance.unaccepted` 并保留草稿 |
| state.compliance.accepted | 合规已确认 | 当前条款版本已写入 `localStorage`（隐私模式内存保活），后续写/签自动放行；版本号升级后自动回落重弹 |

## 4. 路由 × 状态适用表（组件层视图）

| 路由 | 必测状态集 |
|---|---|
| `/` | state.wallet.disconnected/state.account.external-eoa/state.account.delegated · state.data.loading/state.page.navigating/state.data.empty/state.data.error · state.network.testnet |
| 404（`app/not-found.tsx`） | state.page.navigating（返回首页 CTA） |
| `/memeverse/explore` | state.wallet.disconnected · state.data.loading/state.page.navigating/state.data.empty/state.data.error/state.data.index-lag · state.data.index-unavailable · 搜索空结果 |
| `/memeverse/launch` | 表单校验态 · state.create.logo-uploading/state.create.logo-uploaded/state.create.logo-upload-failed（裁剪→上传 R2→返回 uri，上传中/失败时 Launch 禁用，失败可重试） · state.transaction.authorizing/state.transaction.simulating · state.protocol.paused（暂停期创建禁用） · state.page.navigating（注册进度弹窗的查看跳转） |
| `/memeverse/[verseId]` | VerseStage 四态 · 领取矩阵 · state.account.delegated 前置 · state.protocol.paused/state.protocol.undeployed · state.data.error（数据源全链不可读→路由 error 面，component-contract §49） · state.page.navigating（交易成功弹窗的后续链接） |
| `/memeverse/[verseId]`（liquidity tab） | 交易与签名全流程（动态费率分解）· state.account.external-eoa 升级引导 · state.protocol.undeployed · 池卡 池/我的 双面切换（未连接/未落定/零仓=无切换钮恒池面；我的面估值腿独立降级，component-contract §47） |
| `/memeverse/[verseId]`（pol tab） | state.transaction.authorizing/state.transaction.simulating/state.transaction.signing（会话包裹）· state.data.empty/state.data.index-lag |
| `/memeverse/[verseId]`（vault tab） | 异步两步赎回状态 · 委托状态 · 上限 5 笔提示 |
| `/memeverse/[verseId]`（dao tab） | 周期结算/领取直写（提案列表与站内投票当前不提供） |
| `/portfolio` | 嵌入动线四线（铸造/PSM/USR/赎回）各自状态 · 跨链 BridgeDialog 发起及消息状态（state-catalog.md「跨链消息」） · 卡片右上角跨链状态按钮与弹窗 · state.page.navigating（连接全空态的 Explore 钮）· state.data.empty/state.protocol.paused/state.data.index-lag · 密度 state.transaction.preparing 局部 |
| `/referral` | state.wallet.disconnected · state.data.empty（无推荐记录/无待领） · 逐币种待领领取 state.transaction.authorizing/state.transaction.simulating · 链接生成/复制反馈 |
| `/faucet` | state.wallet.disconnected · state.data.empty（无可领） · 冷却中态（ClaimTooSoon 行内） · batchClaim 原子失败回滚 · UUSD 兑换（PSM quote 态） · state.network.testnet |
| `/terms` | state.wallet.disconnected · state.data.error（纯只读法律文档页，顶栏保留连接入口，隐藏链选择器） |
| `/privacy` | state.wallet.disconnected · state.data.error（纯只读法律文档页，顶栏保留连接入口，隐藏链选择器） |
| `/risk` | state.wallet.disconnected · state.data.error（纯只读法律文档页，警示横幅 + 顶栏保留连接入口，隐藏链选择器） |
| `/restricted` | state.data.error（独立极简隔离壳层，跳过 Web3Providers，纯 `<a>` 语言切换） |

## 5. 状态文案规范

- 主动语态、动作命名贯穿流程（Publish→Published）；错误=发生了什么+怎么恢复，不道歉不含糊。
- 状态标签双语单语渲染（zh/en 各自完整），默认 en。
- 数字/时间/地址在状态中同样 data-numeric。
