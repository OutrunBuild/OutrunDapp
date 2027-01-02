# Brief：法律文档与受限访问页（legal）

- 依据：docs/architecture.md#2；lib/compliance/legal-config.ts；lib/compliance/legal-documents.ts；lib/compliance/geo-policy.ts
- 术语：glossary.md（用户可见文案与条款仅使用 Outrun、Memeverse、uAsset、UUSD、UETH、UBNB、USR、POL、PT、YT、Genesis Staking、Leveraged Genesis、GenesisCredit）
- 渲染边界：`/terms`、`/privacy`、`/risk` 复用 `OutrunShell`（`current={undefined}`）与共享 RSC 阅读页 `LegalDocumentPage`；`/restricted` 使用独立极简壳层 `RestrictedPage`，`app/layout.tsx` 在 `x-compliance-restricted: 1` 时跳过挂载 `<Web3Providers>`。

## 1. surface.terms 服务条款（`/terms`）

- surfaces.json ID：surface.terms
- 实现：`app/[locale]/terms/page.tsx` → `components/compliance/legal-document-page.tsx`
- 职责：承载中英双语服务条款（en 无前缀 `/terms`，zh `/zh/terms`），声明英文版本为唯一具法律约束力的准据文本；涵盖非托管纯中立前端界面界定、未审计合约与测试网声明、合格用户与受限司法辖区、链上执行不可逆与费用自担、禁止行为、免责与责任上限、新加坡法与 SIAC 独立仲裁及放弃集体诉讼、可分割性与完整协议、版本变更与联系渠道。
- 交互与导航：页头提供 Terms / Privacy / Risk 三页互跳标签条、版本号元数据（`data-numeric`）与英文准据提示条；桌面左 sticky 目录 + 右 `68ch` 正文阅读区；`surface.chain-selector` 在本路由隐藏。
- 状态标注：`state.wallet.disconnected` rendered-here（顶栏可连接钱包，不影响阅读）；`state.wallet.connecting` delegated（surface.wallet-selector）；`state.data.error` rendered-here（路由级 `app/error.tsx` 边界）；其余交易、账户与协议状态均为 N/A（纯只读文档页）。

## 2. surface.privacy 隐私政策（`/privacy`）

- surfaces.json ID：surface.privacy
- 实现：`app/[locale]/privacy/page.tsx` → `components/compliance/legal-document-page.tsx`
- 职责：如实披露数据最小化原则、Privy 及 Google/X OAuth 嵌入式钱包认证、Cloudflare Turnstile 与边缘地理防护、Sentry 与 `/csp-report` 参数剥离、必需功能 Cookies 与 `localStorage` 类别、服务端 IP 限流、推荐短码 Postgres 持久化、Token Logo Cloudflare R2 公开存储警示、Airdrop API 服务端代理与公链基础设施请求、区块链不可变性以及用户权利与联系渠道。
- 交互与导航：与 `surface.terms` 共享双栏目录与三页互跳标签条；`surface.chain-selector` 隐藏。
- 状态标注：同 `surface.terms`。

## 3. surface.risk 风险披露（`/risk`）

- surfaces.json ID：surface.risk
- 实现：`app/[locale]/risk/page.tsx` → `components/compliance/legal-document-page.tsx`
- 职责：首条突出披露智能合约尚未完成第三方安全审计与资金全损风险；逐条覆盖 EIP-7702 委托与嵌入式钱包风险、Memecoin 波动与 365 天固定锁仓、POL/PT/YT 结算分层风险、Leveraged Genesis 不可退前置费用风险、Genesis Staking 底层协议与异步赎回风险、uAsset/PSM 铸造上限与 USR 储蓄风险（严禁向金库地址直接转账）、LayerZero OFT 跨链滞留与治理暂停及监管风险。
- 交互与导航：页头保留警示横幅与三页互跳标签条；`surface.chain-selector` 隐藏。
- 状态标注：同 `surface.terms`。

## 4. surface.restricted 访问受限页（`/restricted`）

- surfaces.json ID：surface.restricted
- 实现：`app/[locale]/restricted/page.tsx` → `components/compliance/restricted-page.tsx`
- 职责：面向受限司法辖区或网络出口展示 HTTP 451 受限说明，明示仅本托管前端界面限制访问、公链智能合约保持无许可，并提供 `/terms`、`/privacy`、`/risk` 只读链接。
- 壳层隔离：不渲染产品导航、钱包连接按钮与 `surface.chain-selector`；语言切换使用纯 `<a>` 全页跳转链接（`/restricted` ↔ `/zh/restricted`）；`app/layout.tsx` 读取经 `proxy.ts` 净化的 `x-compliance-restricted` 请求头，跳过挂载 `<Web3Providers>`。
- 状态标注：`state.data.error` rendered-here（路由级错误边界）；其余钱包、交易与链上数据状态均为 N/A（隔离只读壳层）。

### req.compliance.legal-reachability

首页 Footer 提供 `Legal` 导航列（Terms / Privacy / Risk）；产品页桌面侧栏底部提供 `.product-sidebar__legal` 入口，移动端在主内容区底部提供 `.product-legal-bar` 入口；登录弹窗选项下方提供 `.login__legal` Clickwrap 提示且链接新标签打开。`/terms`、`/privacy`、`/risk` 与 `/restricted` 均支持 en/zh 双语渲染，中文页面保留英文准据文本声明，全站法律正文与界面文案不得出现禁用品牌词；`surface.chain-selector` 在上述四条路由隐藏；`/restricted` 跳过挂载 `<Web3Providers>` 并仅以原生 `<a>` 完成语言切换。

### req.compliance.write-gate

全站链上写操作与客户端钱包签名均须先通过 `ComplianceGateProvider` 管理的确认状态机（`state.compliance.unaccepted` → `state.compliance.prompting` → `state.compliance.accepted`）。未同时勾选两项必选确认时，主行动按钮保持禁用且 reducer 拒绝转移到 `state.compliance.accepted`；条款版本号升级后旧确认自动失效并重弹；并发触发复用同一待决弹窗；弹窗前重读 `localStorage` 以支持多标签同步；`localStorage` 不可用时降级为当前页面会话内存保活。`Web3Providers` 必须挂载 `ComplianceGateProvider`；`useTxConfirm().request()` 在 staging 与直写分支前门控并在确认后复检过期与连接状态，`useTxCenter`、`components/airdrop/` 与 `components/referral/use-referral-code.ts` 在取消时返回拒绝且不触发钱包签名；静态契约测试锁定全仓 EVM 与 Solana 客户端签名入口仅存在于已门控白名单模块。

### req.compliance.geo-block

边缘地理屏蔽由 `COMPLIANCE_GEO_BLOCK_ENABLED === 'true'` 显式启用，关闭时全量放行。启用时必须配置单一受信任头源 `COMPLIANCE_GEO_HEADER_SOURCE`（`cloudflare` 仅读 `cf-ipcountry` / `cf-region-code`，`vercel` 仅读 `x-vercel-ip-country` / `x-vercel-ip-country-region` 与 `x-vercel-waf-source`，严禁跨平台头回退）；头源缺失或非法时 Fail-Closed 返回 HTTP 503。默认基线屏蔽 OFAC 全面制裁国家、Tor 出口（Cloudflare `T1` 与 Vercel WAF `tor`）及乌克兰受制裁地区码（ISO 3166-2 国家前缀如 `UA-43` 与前导零标准化匹配），并支持环境变量覆盖或追加；国家头缺失或 `XX` 默认放行，开启 `COMPLIANCE_GEO_FAIL_CLOSED=true` 时按受限拦截。页面白名单 `/terms`、`/privacy`、`/risk`、`/restricted`（含 `/zh` 与 `/en` 前缀标准化）始终放行（含头源误配时）。页面请求经 `proxy.ts` 先净化客户端伪造的 `x-compliance-restricted` 头，命中屏蔽时返回 HTTP 451、`Cache-Control: no-store`、完整 per-request nonce CSP 并内部 rewrite 至 `/en/restricted` 且写入 `x-compliance-restricted: 1`；`proxy.ts` matcher 仅排除精确静态资产与 API 前缀，`app/[locale]/layout.tsx` 拒绝非 `en`/`zh` 的 `[locale]` 段以封堵路径别名绕过。全部 `app/api/**/route.ts` 导出处理器入口调用 `checkApiGeoBlock(request)`（屏蔽返回 451 JSON、误配返回 503 JSON，附 `Cache-Control: no-store` 与静态 `API_FALLBACK_CSP`），避免 Next.js 在 proxy 中缓冲非 GET API 请求体。
