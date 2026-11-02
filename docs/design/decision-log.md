# 设计决策日志（Stage-01）

> 人工决策记录：每条含决策语句（用户原话要点）、约束效力范围、证据引用。AI 不得代选、不得事后改写。

> 收录标准（2026-10-10 用户裁定，极简口径）：只登记仍生效、且无法从当前代码与设计系统文档直接恢复的裁定。过程轮次、像素微调、已被后续裁定取代或已完全落地于代码/文档的记录不入册；既有过程轮次已清除（git 历史可溯）。

## 2026-10-31 浏览器端公共 RPC 跨链余额读数（Bridge 显示面）

- **决策**（用户原话要点）：非当前链余额不需要服务端查，「用户浏览器端直接用公共 RPC 查也可以」，维护一个全链公共 RPC 端点列表；「一条链最好有多个 RPC 可用」；设计登记备主网——「以后主网的时候会换新的 RPC」。
- **效力范围**：
  - 仅限显示级读数（余额/行情类展示）。一切写操作仍走 `getActiveEip1193Provider()`（AGENTS.md §2.3 钱包双轨不动）；服务端 transport（`getPublicClient` 的 Alchemy/Infura）不动；`architecture.md` §5「公共 RPC 不进生产 fallback」继续有效——浏览器端点表是独立的显示面通道，不是服务端 fallback。
  - `chains.ts` 客户端配置 `rpc=null`（wallet-provider reads only）按本决议放开一条口子：新增独立的浏览器端点表模块承载端点，**禁止**把公共端点回填进 `OutrunChainConfig.rpc` 或任何服务端配置。
  - 端点表只装已部署链；未部署链无端点条目，读数天然 fail-closed（调用方降级为不显示）。
  - 新增 origin 必须过 CSP `connect-src` 登记（`docs/security/csp-origins.json` + `tests/unit/csp-registry.test.ts` 键集锁）。
  - 读数失败/超时降级为现有 `Balance: --` 槽位，禁止伪造零或占位数（§1.2 null 不渲染纪律）。
- **主网演进**：主网部署认证轮时**唯一改动点是浏览器端点表**——换带域名限制（referer allowlist）与用量上限的 key 端点（key 随浏览器 bundle 公开，必须靠域名限制收敛滥用面），或届时重审 server route；裸无主公共端点禁入主网。
- **证据**：`lib/web3/chains.ts:317-321`（assembleClientConfig rpc=null 及其注释）、`docs/architecture.md:195`、`lib/web3/public-client.ts`（服务端多链读数先例）、`docs/security/csp-origins.json`（connect-src 已登记公共 BSC 端点的先例）、`components/portfolio/live-balances.ts:991`（现余额探针只走钱包 provider 当前链）。

## 2026-10-31 文字错位回声单色档统一左上

- **决策**（用户原话要点）：四方向×四色 16 张样张（`echo-probe/`）比选后拍板「左上好看，就按这个方向统一，开干」。
- **效力范围**：
  - `--echo-yellow` / `--echo-magenta` / `--echo-magenta-px` 翻为左上（-x,-y），与既有 `--echo-cyan` / `--echo-success` 合流——全站单色文字回声唯一方向=左上。
  - `--echo-duo`（青左上+品红右下对角对）保留不随统一翻转：故障标题/弹窗标题的双通道分离即其表达内容。
  - chrome 线层回声（`.ax-echo-bar`、顶栏签名线品红下移+左移滞后、page-intro 底部回声线）是线长滞后几何，豁免同向。
  - 品牌 OR symbol 三层级联方向为右下（logo-spec §1）；文字回声方向经样张裁决刻意偏离，以本决议为准。
- **证据**：`components/design-system/tokens.css`（--echo-* 组及注释）、`echo-probe/`（16 样张+grid.png，临时比对材料，可删）。

## 2026-10-31 duo 错位量动态化（min(0.08em, 2px)，随字号自适应）

- **决策**（用户原话要点）：分档裁定后复审 22/20px 位点样张，裁定 verse ticker「也挺小的，可以用 0.08」，并要求「设置一个根据字体大小动态调整的 CSS」——取代同日早些的 ≥20px/≤18px 分档裁定（该条按收录标准移除，git 历史可溯）。
- **效力范围**：
  - `--echo-duo` 偏移=min(0.08em, 2px)，单 token 自适应，`--echo-duo-sm` 退役；全部 duo 位点（verse ticker / token strip / 登录 tagline / 账户弹窗标题 / 主池交易对 / Explore 卡 symbol / 四个一级页 h1）统一消费同一 token。
  - 实际偏移：18px≈1.44px、20px≈1.6px、22px≈1.76px、≥25px 钉 2px；四个 h1 静态层由 1.8–2.64px 收敛到 2px（回到 1–2px 回声契约的字面口径）。
  - 单色回声维持 1px 硬档体系，不随本决议分档。
- **证据**：`components/design-system/tokens.css`（--echo-duo min() 公式）、`echo-probe/render-duo.mjs`（四档自适应样张）。


## 2026-11-01 Swap 输出只认链上报价，废除线性换算回退

- **决策**（用户原话要点）：输入量小时数字看着对、输入量一大就离谱，「算出来的数量比池子里的代币数量还高几万亿倍」；Uniswap 的输出量不可能大于池子里有的量；「这东西从链上应该能够直接报价，能查出来的呀」。
- **效力范围**：
  - `components/verse/swap-panel.tsx` 的产出量三处（Buy 数量、最低到账、产出侧 ≈$ 回声）只取自 `quoteSwap` 报价；参考价×输入量的线性外推彻底退出显示面（它忽略池子深度，实测在 33,089 uAsset 的池子上报出 1.7e12）。
  - 无报价态（断连/读失败/刷新窗口）=输出槽 `--`（取价中仍为 pending spinner）、产出侧美元回声不渲染、CTA 锁「这笔交易无法报价/Unable to quote this trade」；报价失败与取价中在 CTA 文案上分开。
  - 参考换算保留但只服务 Rate 行的**单价**（1 sell ≈ N buy），不再乘输入量。
  - int128 上限（`MAX_SWAP_AMOUNT`，池腿计量：储备买按 PSM 18 位面值）在发请求前判掉，CTA 报「数量过大」；报价抛错在 dev 下打 `[swap] quote failed`（此前是空 catch，导致根因不可追）；同额报价在刷新失败时保留，不再闪空。
  - 取代 2026-10-27「无 live 报价=SSR 参考价线性换算回退」的旧裁定；待拍板项（是否改为服务端代报价给断连用户）不在本决议内。
- **证据**：`components/verse/swap-panel.tsx`（displayOut / minReceivedText / quoteUnavailable）、`components/global/copy.ts`（swapQuoteUnavailable）、`components/design-system/component-contract.md` §25 报价口径、`docs/design-system/components.md` 交易台持久区行；链上复核 `cast call MemeverseSwapRouter.quoteSwap`（大额输入被封顶在池子余额）。
