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
