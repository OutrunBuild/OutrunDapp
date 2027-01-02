import type { Locale } from '@/lib/data/site-data';

import {
  LEGAL_ARBITRATION_BODY,
  LEGAL_CONTACT_URL,
  LEGAL_ENTITY_NAME,
  LEGAL_GOVERNING_LAW,
  LEGAL_TERMS_VERSION,
  type LegalDocKind,
} from './legal-config';

export interface LegalSection {
  readonly id: string;
  readonly heading: string;
  readonly paragraphs: readonly string[];
  readonly bullets?: readonly string[];
}

export interface LegalDocument {
  readonly kind: LegalDocKind;
  readonly title: string;
  readonly subtitle: string;
  readonly noticeTone: 'info' | 'warning';
  readonly noticeTitle: string;
  readonly noticeBody: string;
  readonly governingLanguageNote: string;
  readonly sections: readonly LegalSection[];
}

export interface RestrictedNoticeCopy {
  readonly title: string;
  readonly lead: string;
  readonly protocolNote: string;
  readonly legalLinksLabel: string;
  readonly switchLocaleLabel: string;
}

const EN_GOVERNING_LANGUAGE_NOTE =
  'The English version of this document is the sole legally binding version. Any translation is provided for convenience only.';

const ZH_GOVERNING_LANGUAGE_NOTE =
  '本文件的英文版本为唯一具有法律约束力的正式文本，中文译文仅供参考。如中英文表述存在任何歧义或不一致，一律以英文版本为准。';

const DOCUMENTS: Record<Locale, Record<LegalDocKind, LegalDocument>> = {
  en: {
    terms: {
      kind: 'terms',
      title: 'Terms of Service',
      subtitle:
        'Conditions governing access to the Outrun hosted web interface and interaction with underlying permissionless smart contracts.',
      noticeTone: 'info',
      noticeTitle: 'Non-Custodial Interface & Experimental Software',
      noticeBody:
        'Outrun is a non-custodial web interface to unaudited, permissionless smart contracts. By connecting a wallet, signing messages, or submitting transactions through this site, you confirm that you have read and agreed to these Terms, the Privacy Policy, and the Risk Disclosure.',
      governingLanguageNote: EN_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'acceptance',
          heading: '1. Acceptance & Governing Language',
          paragraphs: [
            'These Terms of Service (“Terms”) form a binding agreement between you and ' +
              LEGAL_ENTITY_NAME +
              ' (“we”, “us”, or “Maintainers”) governing your access to and use of the Outrun web interface (the “Interface”). By accessing the Interface, connecting a wallet, signing any message, or submitting any on-chain transaction through the Interface, you agree to be bound by these Terms, our Privacy Policy, and our Risk Disclosure.',
            'If you do not agree to every provision of these Terms, do not access or use the Interface. The English version of these Terms is the sole legally binding version, and any Chinese or other translation is provided strictly for informational reference.',
          ],
        },
        {
          id: 'non-custodial-interface',
          heading: '2. Non-Custodial Interface vs. Permissionless Protocol',
          paragraphs: [
            'The Interface is solely a neutral, non-custodial front-end software portal that helps you view public blockchain state and construct unsigned transaction payloads for autonomous, permissionless smart contracts deployed on public blockchains (the “Protocol”), including Memeverse, Genesis Staking, Leveraged Genesis, Yield Vault, Preorder, uAsset (UUSD, UETH, UBNB), PSM, USR, and GenesisCredit contracts.',
            'We do not hold, custody, control, or have access to your private keys, seed phrases, or digital assets. We do not match or route orders, do not execute transactions on your behalf, do not operate as a broker, dealer, exchange, investment adviser, or custodian, do not solicit any transaction, and owe you no fiduciary duty. Nothing on the Interface constitutes financial, investment, legal, or tax advice.',
            'Optional social login and embedded wallet features are supplied by independent third-party infrastructure providers, including Privy and Google or X OAuth. ' +
              LEGAL_ENTITY_NAME +
              ' can never view, export, control, or recover your embedded wallet private keys or recovery credentials.',
          ],
        },
        {
          id: 'experimental-unaudited',
          heading: '3. Experimental & Unaudited Software / Testnet Notice',
          paragraphs: [
            'The Protocol smart contracts and the Interface are experimental software and have not completed an independent third-party security audit. Smart contracts, cross-chain messaging, and client-side signing flows may contain critical vulnerabilities, logic errors, or economic design defects that can cause total and irreversible loss of digital assets.',
            'Where the Interface connects to test networks, testnet tokens, balances, and positions have zero real-world monetary value, cannot be redeemed for mainnet assets or fiat currency, and may be reset, wiped, or deprecated at any time without notice.',
          ],
        },
        {
          id: 'eligibility-restricted-jurisdictions',
          heading: '4. Eligibility & Restricted Jurisdictions',
          paragraphs: [
            'You represent and warrant that you have reached the legal age of majority in your jurisdiction and have full legal capacity to enter into these Terms. If you access the Interface on behalf of an organization, you represent that you are authorized to bind that organization.',
            'You may not access or use the Interface if you are located in, incorporated in, or a resident of any comprehensively sanctioned jurisdiction, or if you are subject to sanctions or designated on any restricted-party list maintained by the Office of Foreign Assets Control (OFAC), the United Nations (UN), or the European Union (EU).',
          ],
          bullets: [
            'Restricted jurisdictions include Cuba, Iran, North Korea, Syria, Russia, Belarus, and the sanctioned regions of Ukraine (Crimea, Sevastopol, Donetsk, Luhansk, Kherson, and Zaporizhzhia).',
            'You must not use a VPN, Tor, proxy server, or any other technical method to bypass geographic or sanctions access controls.',
            'Users outside restricted jurisdictions are solely responsible for determining whether their access to the Interface and interaction with the Protocol comply with all laws and regulations applicable in their own jurisdiction.',
          ],
        },
        {
          id: 'on-chain-execution-fees',
          heading: '5. On-Chain Execution, Fees & Irreversibility',
          paragraphs: [
            'Blockchain transactions are broadcast directly to public networks and are irreversible once confirmed. Neither we nor any third party can reverse, cancel, refund, or modify a confirmed on-chain transaction.',
            'You are solely responsible for all blockchain gas fees, omnichain messaging fees, and publicly parameterized Protocol fees displayed or enforced by the smart contracts. When you create or register a Memeverse, you are solely responsible for the legality, accuracy, and intellectual property clearance of its name, symbol, description, and uploaded Token Logo.',
          ],
        },
        {
          id: 'prohibited-conduct',
          heading: '6. Prohibited Conduct',
          paragraphs: [
            'You agree not to misuse the Interface or engage in unlawful or harmful activity in connection with it. Prohibited conduct includes:',
          ],
          bullets: [
            'Money laundering, terrorist financing, sanctions evasion, or transacting with illicit proceeds.',
            'Market manipulation, wash trading, spoofing, or fraudulent token launches designed to deceive users.',
            'Probing, attacking, overloading, or scraping the Interface, or bypassing security controls on upload, airdrop, referral, or rate-limited API endpoints.',
            'Uploading infringing, unlawful, malicious, or personally identifiable content as a Token Logo or metadata field.',
          ],
        },
        {
          id: 'warranties-liability-indemnification',
          heading: '7. No Warranties (“AS IS”), Limitation of Liability & Indemnification',
          paragraphs: [
            'THE INTERFACE AND ALL RELATED CONTENT ARE PROVIDED ON AN “AS IS” AND “AS AVAILABLE” BASIS WITHOUT WARRANTIES OF ANY KIND, WHETHER EXPRESS, IMPLIED, OR STATUTORY, INCLUDING IMPLIED WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT, AVAILABILITY, OR ACCURACY.',
            'TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, ' +
              LEGAL_ENTITY_NAME.toUpperCase() +
              ' AND ITS CONTRIBUTORS SHALL NOT BE LIABLE FOR ANY INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY, OR PUNITIVE DAMAGES, OR ANY LOSS OF DIGITAL ASSETS, PROFITS, REVENUE, DATA, OR GOODWILL ARISING FROM OR RELATING TO THE INTERFACE OR THE PROTOCOL. TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, OUR AGGREGATE LIABILITY FOR ALL CLAIMS ARISING OUT OF OR RELATING TO THESE TERMS OR THE INTERFACE SHALL NOT EXCEED THE GREATER OF (A) THE TOTAL INTERFACE FEES YOU PAID DIRECTLY TO ' +
              LEGAL_ENTITY_NAME.toUpperCase() +
              ' DURING THE TWELVE (12) MONTHS IMMEDIATELY PRECEDING THE EVENT GIVING RISE TO THE CLAIM OR (B) $100 USD.',
            'You agree to defend, indemnify, and hold harmless ' +
              LEGAL_ENTITY_NAME +
              ' and its contributors from and against all claims, damages, losses, liabilities, and reasonable legal expenses arising out of your breach of these Terms, your violation of applicable law, your Memeverse token metadata or uploaded Token Logo, or your misuse of the Interface.',
          ],
        },
        {
          id: 'dispute-resolution-arbitration',
          heading: '8. Dispute Resolution, Binding Arbitration & Class Action Waiver',
          paragraphs: [
            'These Terms and any dispute or claim arising out of or in connection with them or the Interface are governed by and construed in accordance with the laws of ' +
              LEGAL_GOVERNING_LAW +
              ', without regard to conflict-of-law principles.',
            'Any dispute, controversy, or claim arising out of or relating to these Terms or the Interface shall be referred to and finally resolved by binding individual arbitration administered by the ' +
              LEGAL_ARBITRATION_BODY +
              ' in accordance with the SIAC Rules for the time being in force. The seat of arbitration shall be ' +
              LEGAL_GOVERNING_LAW +
              ', the tribunal shall consist of one (1) arbitrator, and the language of the arbitration shall be English.',
            'CLASS ACTION WAIVER & JURY TRIAL WAIVER: TO THE MAXIMUM EXTENT PERMITTED BY APPLICABLE LAW, YOU AND WE AGREE THAT EACH MAY BRING CLAIMS ONLY IN AN INDIVIDUAL CAPACITY AND NOT AS A PLAINTIFF OR CLASS MEMBER IN ANY PURPORTED CLASS, COLLECTIVE, CONSOLIDATED, OR REPRESENTATIVE PROCEEDING. BOTH PARTIES WAIVE ANY RIGHT TO A TRIAL BY JURY. ANY CLAIM MUST BE COMMENCED WITHIN ONE (1) YEAR AFTER THE CAUSE OF ACTION ACCRUES, OR IT IS PERMANENTLY BARRED.',
          ],
        },
        {
          id: 'severability-survival',
          heading: '9. Severability, Survival & Entire Agreement',
          paragraphs: [
            'Mandatory-Law Savings & Severability: If any provision of these Terms — including any warranty disclaimer, limitation of liability, arbitration clause, or class action waiver — is found wholly or partially invalid, illegal, or unenforceable under mandatory law in a particular jurisdiction, that provision shall be narrowed or severed only to the minimum extent required to comply with that mandatory law, and the remaining provisions shall remain in full force and effect.',
            'Sections concerning non-custodial status, warranties, limitation of liability, indemnification, dispute resolution, and severability survive termination of your use of the Interface. Together with the Privacy Policy and Risk Disclosure, these Terms constitute the entire agreement between you and ' +
              LEGAL_ENTITY_NAME +
              ' regarding the Interface.',
          ],
        },
        {
          id: 'modifications-contact',
          heading: '10. Modifications & Contact',
          paragraphs: [
            'We may update these Terms from time to time by publishing a revised version and incrementing the legal terms version identifier (current version: ' +
              LEGAL_TERMS_VERSION +
              '). When the terms version changes, the Interface will require you to review and confirm the updated Terms before executing new on-chain write or signature actions.',
            'Official project maintenance and compliance contact information is published at ' +
              LEGAL_CONTACT_URL +
              ' and, when configured, through the legal contact email shown in the document footer.',
          ],
        },
      ],
    },

    privacy: {
      kind: 'privacy',
      title: 'Privacy Policy',
      subtitle:
        'A factual account of what data the Outrun web interface processes, which third-party services operate in the stack, and what remains permanently public on-chain.',
      noticeTone: 'info',
      noticeTitle: 'Data Minimization & Public Blockchain Transparency',
      noticeBody:
        'We do not require real-name KYC, never access your private keys or seed phrases, and do not load third-party advertising trackers or behavioral analytics pixels. Public blockchain data is permanent and cannot be erased.',
      governingLanguageNote: EN_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'scope-minimization',
          heading: '1. Scope & Data Minimization',
          paragraphs: [
            'This Privacy Policy describes how ' +
              LEGAL_ENTITY_NAME +
              ' processes technical and operational data when you visit or use the Outrun web interface. We follow data minimization principles: we do not ask for real-name KYC documents unless a future feature explicitly states otherwise, we never handle or store private keys or seed phrases, and we do not embed advertising trackers, marketing pixels, or behavioral profiling SDKs such as Google Analytics or PostHog.',
          ],
        },
        {
          id: 'data-and-processors',
          heading: '2. Categories of Data Processed & Third-Party Processors',
          paragraphs: [
            'Operating a modern Web3 web interface involves specific infrastructure providers and strictly necessary browser or server storage. The list of active components below reflects our actual technical stack:',
          ],
          bullets: [
            'Privy (authentication and embedded wallet SDK) and Google / X OAuth: if you choose social login or an embedded wallet, Privy processes your authentication session, OAuth identity tokens, and embedded wallet lifecycle under Privy’s own privacy policy. Standard browser wallet connections do not invoke social OAuth.',
            'Cloudflare Turnstile & Edge Security: selected anti-abuse checks use Cloudflare Turnstile (challenges.cloudflare.com), and edge infrastructure evaluates request geography for sanctions and geo-compliance enforcement.',
            'Sentry & CSP Reporting (/csp-report): runtime error telemetry and Content Security Policy violation reports are sent to Sentry to diagnose defects and security anomalies. Our server-side /csp-report collector strips URL query parameters — such as OAuth codes or search terms — before forwarding reports.',
            'Strictly Necessary Cookies: cookies are used solely for locale preference, session recovery hints, and the session-scoped connected public wallet address cookie (outrun_account) used for server-side account rendering. We do not set cross-site advertising or tracking cookies.',
            'Browser localStorage (Functional Categories): local browser storage holds only functional state — wallet and session connection state, recent transaction activity history, referral attribution records, omnichain transfer progress tracking, interface chain preferences, and your legal acknowledgment version and timestamp. It never stores private keys or real-name identity records.',
            'App-Server IP Rate Limiting & Edge Logs: IP addresses and standard request headers are processed by edge/proxy infrastructure for network operations and geo-compliance, and by our application server on /api/airdrop/*, /api/upload/logo, and /api/referral/* for anti-abuse rate limiting with short rolling-window retention.',
            'Referral Short-Code Storage (Postgres): when you actively generate a referral short code via /api/referral/code, our server stores your public wallet address and assigned short code in Postgres so referral links can be resolved.',
            'Token Logo Public Storage (Cloudflare R2): images uploaded through /api/upload/logo are stored in Cloudflare R2 at a publicly accessible URL and written into on-chain registration metadata. Do not include any personal, private, or sensitive information in any Token Logo image.',
            'Airdrop API Server Proxy & On-Chain Infrastructure: /api/airdrop/* requests are proxied by our same-origin server to the Airdrop API for eligibility queries, wallet-binding signature verification, and claim status synchronization. The browser and server also query public blockchain RPC nodes, The Graph subgraphs, and LayerZero omnichain endpoints.',
          ],
        },
        {
          id: 'blockchain-immutability',
          heading: '3. Blockchain Immutability',
          paragraphs: [
            'When you submit transactions or register metadata on public blockchains, your wallet address, transaction calldata, token balances, and linked metadata URLs are recorded permanently on public ledgers. Blockchain records are visible to anyone globally and cannot be edited, concealed, or deleted by ' +
              LEGAL_ENTITY_NAME +
              ' or any interface operator.',
          ],
        },
        {
          id: 'retention-and-rights',
          heading: '4. Retention, Security & User Rights',
          paragraphs: [
            'Off-chain operational records are retained only as long as needed for their stated purpose: rate-limit counters expire automatically across short rolling windows, diagnostic logs follow provider retention limits, and Postgres referral mappings persist while referral routing remains active. Public R2 logos tied to on-chain metadata and on-chain records themselves cannot be erased from public blockchains.',
            'Depending on your jurisdiction (including under the GDPR or CCPA), you may have rights to request access to, correction of, or deletion of off-chain personal data under our direct control, subject to technical feasibility and immutable public-chain boundaries. To exercise these rights or ask privacy questions, reach us via ' +
              LEGAL_CONTACT_URL +
              ' or the legal contact email listed in the document footer when configured.',
          ],
        },
      ],
    },

    risk: {
      kind: 'risk',
      title: 'Risk Disclosure',
      subtitle:
        'Material smart-contract, custody, liquidity lock-up, tranching, leverage, yield-adapter, stable-asset, and omnichain risks associated with using Outrun.',
      noticeTone: 'warning',
      noticeTitle: 'Unaudited Contracts — High Risk of Total Loss',
      noticeBody:
        'Outrun smart contracts have NOT completed a third-party security audit. Interacting with decentralized protocols and memecoins carries extreme financial and technical risk, including permanent total loss of committed assets. Only participate with funds you can afford to lose completely.',
      governingLanguageNote: EN_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'unaudited-smart-contracts',
          heading: '1. Unaudited Smart Contracts & Total Loss Risk',
          paragraphs: [
            'The Outrun Protocol smart contracts have not completed an independent third-party security audit. Unaudited contracts carry a heightened risk of undiscovered software defects, reentrancy or accounting exploits, privilege misconfigurations, and economic attacks.',
            'A contract exploit, integration flaw, or frontend compromise can result in immediate, permanent, and total loss of your digital assets with no insurance, deposit protection, or recovery mechanism.',
          ],
        },
        {
          id: 'wallet-eip7702-embedded',
          heading: '2. Wallet, EIP-7702 Delegation & Embedded Account Risks',
          paragraphs: [
            'Transactions constructed through the Interface may utilize EIP-7702 smart account delegation (including Kernel batch execution) to bundle approvals and protocol calls. Bugs or vulnerabilities in the delegation implementation, smart account module, or wallet client could result in unexpected asset movements or failed batches.',
            'If you choose a Privy embedded wallet authenticated with Google or X OAuth, you accept third-party authentication outage risks, OAuth account hijacking, and permanent loss of access if your social account is suspended or compromised. Once you confirm an action inside the site confirmation surface, an embedded wallet can sign and broadcast without displaying a separate external wallet popup.',
          ],
        },
        {
          id: 'memecoin-volatility-lockup',
          heading: '3. Memecoin Volatility & Fixed 365-Day Lock-Up',
          paragraphs: [
            'Memecoins launched through Memeverse are highly speculative digital assets with no guaranteed utility, backing, or market demand. Prices can swing violently within minutes and may fall to zero.',
            'When a Memeverse Genesis stage succeeds and meets its launch criteria, the initial primary pool liquidity is locked by smart contract for a fixed duration of 365 days. Locked primary liquidity cannot be withdrawn early under any market condition.',
          ],
        },
        {
          id: 'pol-pt-yt-settlement',
          heading: '4. POL / PT / YT Tranching & Settlement Risks',
          paragraphs: [
            'The protocol’s liquidity tranching equation — 1 POL = 1 PT + 1 YT — splits locked primary-pool LP claims into senior and junior settlement claims. It is NOT a fixed-rate bond, deposit, or principal-protected guarantee.',
          ],
          bullets: [
            'Secondary market prices for POL, PT, and YT can diverge materially from nominal or accounting values due to liquidity depth, volatility, and time to unlock.',
            'If the underlying memecoin declines severely, the residual settlement value of YT at unlock may be zero.',
            'Receiving LP, POL, PT, or YT tokens does not complete an exit back to uAsset principal. You must execute the full unlock and settlement exit flow when eligible.',
          ],
        },
        {
          id: 'leveraged-genesis',
          heading: '5. Leveraged Genesis Risks',
          paragraphs: [
            'The absence of oracle-based mid-term liquidation in Leveraged Genesis does not eliminate downside risk. Once Genesis meets its threshold and transitions into the locked state, all upfront fees paid — including uAsset routed to the protocol treasury and GenesisCredit permanently burned — are non-refundable.',
            'If post-unlock settlement produces no residual surplus above the senior claim, 100% of your upfront fees are lost. Upfront fees are refunded in full only when Genesis fails to reach its threshold and enters the refund state.',
          ],
        },
        {
          id: 'genesis-staking-vault-preorder',
          heading: '6. Genesis Staking Positions, Vault Redemption & Preorder Unlock Risks',
          paragraphs: [
            'Genesis Staking positions and vaults interact with external yield-bearing assets (such as wstETH, sUSDS, sUSDe, aUSDC, and slisBNB) and their third-party protocols. Any depeg, exploit, slashing event, liquidity crunch, or contract pause in those external protocols transmits directly to Outrun positions.',
          ],
          bullets: [
            'Redeeming a Genesis Staking position requires supplying an equal amount of the corresponding uAsset separately. If your uAsset was deployed into a Memeverse Genesis or bridged to another chain, you must acquire or bridge back the required uAsset before redemption.',
            'The exact asset returned upon redemption is governed by the protocol adapter matrix and may differ from the asset you originally deposited.',
            'Yield Vault redemptions follow a two-step asynchronous waiting period, and Preorder assets unlock progressively according to their release schedule. Instant full withdrawal is unavailable during these periods, and you remain exposed to market price movement until final settlement.',
          ],
        },
        {
          id: 'uasset-psm-usr',
          heading: '7. uAsset, PSM & USR Savings Risks',
          paragraphs: [
            'uAssets (such as UUSD, UETH, and UBNB) are ecosystem-anchored protocol tokens. UETH and UBNB track the market volatility of their respective crypto assets. UUSD is NOT a fiat bank deposit, carries no deposit insurance, and provides no legal guarantee of fiat redemption.',
            'The Peg Stability Module (PSM) is subject to mint caps and available reserve balances. Reserve depletion or cap exhaustion can temporarily halt par-value conversions or exits.',
            'USR savings yield depends on governance-configured protocol parameters and funded payout budgets. Yield can decline to zero or pause accrual if payout budgets are exhausted. NEVER send tokens via a direct transfer to the USR savings vault contract address — direct transfers do not mint vault shares and cannot be recovered.',
          ],
        },
        {
          id: 'omnichain-governance-regulatory',
          heading: '8. Omnichain (LayerZero OFT), Governance Mutability, Pause & Regulatory Risks',
          paragraphs: [
            'Cross-chain transfers and omnichain state synchronization rely on LayerZero OFT messaging and decentralized verifier networks. Cross-chain packets may experience delays, congestion, or stuck delivery states that require you to pay gas manually to retry or settle.',
            'Interface views rely on RPC providers and The Graph subgraphs whose indexing may temporarily lag behind live blockchain state. Protocol parameters — including interest rates, conversion fees, and mint or debt caps — may be modified through governance, and smart contracts retain emergency pause controls.',
            'Digital-asset laws and enforcement policies evolve rapidly across jurisdictions and may restrict or terminate access to specific features or regions at any time.',
          ],
        },
      ],
    },
  },

  zh: {
    terms: {
      kind: 'terms',
      title: '服务条款',
      subtitle: '适用于访问 Outrun 托管网页界面以及通过该界面与底层无许可智能合约交互的法律条款。',
      noticeTone: 'info',
      noticeTitle: '非托管界面与实验性软件声明',
      noticeBody:
        'Outrun 仅是用于访问未审计、无许可公链智能合约的非托管前端界面。连接钱包、签署消息或通过本站提交链上交易，即表示你已阅读并同意本服务条款、隐私政策及风险披露。',
      governingLanguageNote: ZH_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'acceptance',
          heading: '1. 条款接受与效力语言',
          paragraphs: [
            '本服务条款（简称“本条款”）是你与 ' +
              LEGAL_ENTITY_NAME +
              '（简称“界面维护方”或“我们”）之间就访问和使用 Outrun 网页界面（简称“本界面”）达成的具有约束力的协议。当你访问本界面、连接钱包、签署任何消息或通过本界面发起链上交易时，即视为你接受本条款、隐私政策及风险披露的全部内容。',
            '如果你不同意本条款的任何内容，请勿访问或使用本界面。本条款的英文版本为唯一具有法律约束力的正式文本，中文译文仅供参考。',
          ],
        },
        {
          id: 'non-custodial-interface',
          heading: '2. 非托管界面与无许可协议边界',
          paragraphs: [
            '本界面仅是中立的非托管前端技术门户，用于展示公开区块链状态并协助你构造面向公链无许可智能合约（简称“协议”，涵盖 Memeverse、Genesis Staking、Leveraged Genesis、Yield Vault、Preorder、uAsset（UUSD、UETH、UBNB）、PSM、USR 与 GenesisCredit）的未签名交易数据。',
            '我们不托管、不控制、也无法接触你的私钥、助记词或数字资产。我们不撮合或路由订单、不代客执行交易、不作为经纪商、交易商、交易所、投资顾问或托管机构运作、不招揽任何交易，也不对你承担任何信义义务。本界面展示的任何信息均不构成投资、法律或税务建议。',
            '可选的社交登录与嵌入式钱包功能由独立第三方基础设施（包括 Privy 及 Google/X OAuth）提供。' +
              LEGAL_ENTITY_NAME +
              ' 始终无法查看、导出、控制或恢复你的嵌入式钱包私钥与恢复凭据。',
          ],
        },
        {
          id: 'experimental-unaudited',
          heading: '3. 实验性未审计软件与测试网提示',
          paragraphs: [
            '协议智能合约与本界面均处于实验性阶段，当前尚未完成独立第三方安全审计。智能合约、跨链消息及客户端签名流程可能存在严重漏洞、逻辑缺陷或经济模型风险，可能导致数字资产永久性全部损失。',
            '当本界面连接至测试网络时，测试网代币、余额与仓位不具备任何现实货币价值，不能兑换为主网资产或法定货币，且随时可能被重置、清空或停用。',
          ],
        },
        {
          id: 'eligibility-restricted-jurisdictions',
          heading: '4. 使用资格与受限司法辖区',
          paragraphs: [
            '你声明并保证你已达到所在司法辖区的法定成年年龄，并具备订立本条款的完全法律行为能力。如果你代表组织访问本界面，你保证已获得代表该组织受本条款约束的充分授权。',
            '如果你位于、注册于或常住于任何受全面制裁的司法辖区，或属于美国海外资产控制办公室（OFAC）、联合国（UN）或欧盟（EU）制裁清单所列个人或实体，均禁止访问或使用本界面。',
          ],
          bullets: [
            '受全面制裁及受限辖区包括古巴、伊朗、朝鲜、叙利亚、俄罗斯、白俄罗斯，以及乌克兰克里米亚、塞瓦斯托波尔、顿涅茨克、卢甘斯克、赫尔松与扎波罗热受制裁地区。',
            '禁止使用 VPN、Tor、代理服务器或任何其他技术手段规避地理限制或制裁访问控制。',
            '位于非受限地区的用户须自行确认并独立承担访问本界面及与协议交互符合其所在司法辖区适用法律的责任。',
          ],
        },
        {
          id: 'on-chain-execution-fees',
          heading: '5. 链上执行、费用与不可撤销性',
          paragraphs: [
            '链上交易直接广播至公开区块链网络，一经确认即不可撤销。我们及任何第三方均无法撤回、取消、退款或修改已确认的链上交易。',
            '你须自行承担全部链上 Gas 费、跨链消息费以及智能合约公开参数规定的协议费用。创建或注册 Memeverse 时，其名称、符号、描述及上传的 Token Logo 的合法性、真实性与知识产权合规责任均由创建者独立承担。',
          ],
        },
        {
          id: 'prohibited-conduct',
          heading: '6. 禁止行为',
          paragraphs: ['你同意不得滥用本界面或借助本界面从事任何违法或损害性活动，包括但不限于：'],
          bullets: [
            '洗钱、恐怖主义融资、规避制裁或使用非法所得进行链上交互。',
            '市场操纵、对敲刷量、欺骗性报价或以误导用户为目的的欺诈性代币发行。',
            '探测、攻击、恶意冲击或爬取本界面，或绕过上传、空投、推荐及限流接口的安全防护。',
            '在 Token Logo 或链上元数据中上传侵权、违法、恶意内容或个人身份敏感信息。',
          ],
        },
        {
          id: 'warranties-liability-indemnification',
          heading: '7. 无担保声明、责任限制与赔偿义务',
          paragraphs: [
            '本界面及相关内容均按“现状（AS IS）”及“可用状态（AS AVAILABLE）”提供，不附带任何明示、默示或法定的担保，包括但不限于适销性、特定用途适用性、所有权、不侵权、持续可用性或数据准确性的默示担保。',
            '在适用法律允许的最大范围内，' +
              LEGAL_ENTITY_NAME +
              ' 及其贡献者不对因使用或无法使用本界面或协议所引起的任何间接、附带、特殊、后果性、惩戒性或惩罚性损害赔偿，以及任何数字资产、利润、收益、数据或商誉损失承担责任。在适用法律允许的最大范围内，我们对与本条款或本界面相关的全部索赔所承担的累计赔偿责任上限，不超过（甲）索赔事件发生前 12 个月内你直接向界面维护方支付的界面费用总额与（乙）100 美元两者中之较高者。',
            '你同意就因你违反本条款、违反适用法律、提交 Memeverse 元数据或上传 Token Logo 或滥用本界面所引发的一切索赔、损失、责任及合理法律费用，向 ' +
              LEGAL_ENTITY_NAME +
              ' 及其贡献者提供抗辩、赔偿并使其免受损害。',
          ],
        },
        {
          id: 'dispute-resolution-arbitration',
          heading: '8. 争议解决、约束性仲裁与放弃集体诉讼',
          paragraphs: [
            '本条款以及因本条款或本界面引起的任何争议或索赔，均受新加坡（' +
              LEGAL_GOVERNING_LAW +
              '）法律管辖并据其解释，不适用法律冲突规则。',
            '凡因本条款或本界面引起或与之相关的任何争议、分歧或索赔，均应提交新加坡国际仲裁中心（' +
              LEGAL_ARBITRATION_BODY +
              '），按照申请仲裁时现行有效的 SIAC 仲裁规则进行具有终局约束力的个人仲裁。仲裁地为新加坡，仲裁庭由一名（1 名）仲裁员组成，仲裁语言为英文。',
            '放弃集体诉讼与陪审团审判：在适用法律允许的最大范围内，双方同意仅以个人名义提出索赔，不得作为原告或成员参与任何形式的集体诉讼、共同诉讼、合并诉讼或代表诉讼，且双方均放弃陪审团审判的权利。任何索赔必须在诉因产生后一（1）年内提出，逾期将永久丧失追索权。',
          ],
        },
        {
          id: 'severability-survival',
          heading: '9. 可分割性、条款存续与完整协议',
          paragraphs: [
            '强制性法律保留与可分割性：如果本条款中的任何条款（包括免责声明、责任上限、仲裁条款或放弃集体诉讼条款）在特定司法辖区被认定全部或部分无效、违法或不可执行，应在符合当地强制性法律的前提下作最小必要裁减或分割，不影响其余条款的效力与可执行性。',
            '关于非托管边界、无担保声明、责任限制、赔偿义务、争议解决及可分割性的条款在你停止使用本界面后继续有效。本条款连同隐私政策与风险披露共同构成你与 ' +
              LEGAL_ENTITY_NAME +
              ' 就本界面达成的完整协议。',
          ],
        },
        {
          id: 'modifications-contact',
          heading: '10. 条款变更与联系方式',
          paragraphs: [
            '我们可能不时修订本条款并提升法律条款版本号（当前版本：' +
              LEGAL_TERMS_VERSION +
              '）。当版本号变更时，本界面将在你发起新的链上写操作或签名操作前要求重新审阅并确认最新版本。',
            '官方维护与合规联系渠道发布于 ' +
              LEGAL_CONTACT_URL +
              '，如页面底部的联系区域已展示联系邮箱，亦可通过该邮箱与我们联系。',
          ],
        },
      ],
    },

    privacy: {
      kind: 'privacy',
      title: '隐私政策',
      subtitle:
        '如实说明 Outrun 网页界面处理的数据类别、第三方基础设施以及公开区块链的不可变特性。',
      noticeTone: 'info',
      noticeTitle: '数据最小化与公开链透明说明',
      noticeBody:
        '我们不要求实名 KYC，绝不接触或存储你的私钥与助记词，不接入广告追踪或行为画像 SDK。公开区块链上的交易与注册元数据永久公开且不可删除。',
      governingLanguageNote: ZH_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'scope-minimization',
          heading: '1. 适用范围与数据最小化原则',
          paragraphs: [
            '本隐私政策说明 ' +
              LEGAL_ENTITY_NAME +
              ' 在你访问或使用 Outrun 网页界面时如何处理技术与运行数据。我们坚持数据最小化原则：除非未来特定功能另行明示，否则不要求实名 KYC，绝不接触或存储用户私钥或助记词，也不接入 Google Analytics、PostHog 或广告像素等第三方广告追踪与行为画像 SDK。',
          ],
        },
        {
          id: 'data-and-processors',
          heading: '2. 处理的数据类别与第三方处理方',
          paragraphs: [
            '为保障前端正常运行、防滥用与链上交互，本界面涉及以下真实技术组件与必要存储：',
          ],
          bullets: [
            'Privy（身份认证与嵌入式钱包 SDK）及 Google / X OAuth：当你选择社交登录或嵌入式钱包时，由 Privy 负责认证会话、OAuth 身份令牌及嵌入式钱包生命周期管理，受 Privy 自身隐私政策管辖。使用普通浏览器钱包不会触发社交登录流程。',
            'Cloudflare Turnstile 与边缘安全防护：部分反滥用校验使用 Cloudflare Turnstile（challenges.cloudflare.com），边缘安全基础设施同时按地理合规策略评估请求来源地区。',
            'Sentry 与安全策略上报（/csp-report）：收集前端与服务端运行错误以及内容安全策略（CSP）违规报告，用于排查缺陷与安全异常。我们的 /csp-report 服务端收集器会在转发前强制剥离 URL Query 敏感参数（如 OAuth code 与搜索词）。',
            '必需功能 Cookies：仅用于保存语言偏好、会话恢复提示以及用于服务端账户视图渲染的会话级公开钱包地址 Cookie（outrun_account），不设置任何跨站广告追踪 Cookie。',
            '浏览器本地存储（localStorage，按功能类别列举）：仅保存前端运行所需的状态，包括会话与钱包连接状态、近期交易活动记录、推荐归因记录、跨链转账进度跟踪、界面链偏好设置以及合规条款确认版本号与时间，不含私钥或实名身份信息。',
            '应用服务端 IP 限流与边缘日志：IP 地址与常规请求头既由边缘与反向代理基础设施按网络运维与地理合规策略处理，也会由本应用服务端在 /api/airdrop/*、/api/upload/logo、/api/referral/* 接口用于防滥用限流并作短期滑动窗口留存。',
            '推荐短码存储（Postgres）：当你主动通过 /api/referral/code 签发推荐短码时，服务端会将你的公开钱包地址与对应推荐短码持久化写入应用数据库（Postgres），用于解析推荐链接。',
            'Token Logo 公开存储（Cloudflare R2）：通过 /api/upload/logo 上传的图片将以公开可访问的 Cloudflare R2 URL 持久化保存，并写入链上注册元数据。请勿在 Logo 图片中包含任何个人身份或敏感信息。',
            'Airdrop API 服务端代理与链上基础设施：/api/airdrop/* 请求经同域服务端转发至 Airdrop API，用于完成资格查询、钱包绑定签名校验与领取状态同步。浏览器与服务端还会向公链 RPC、The Graph 子图及 LayerZero 跨链基础设施发起读写请求。',
          ],
        },
        {
          id: 'blockchain-immutability',
          heading: '3. 区块链数据的公开性与不可变性',
          paragraphs: [
            '当你向公开区块链提交交易或写入注册元数据时，你的钱包地址、交易输入数据、代币余额及相关公开链接将永久记录在公开账本上。任何人均可全球查询此类链上信息，' +
              LEGAL_ENTITY_NAME +
              ' 及任何界面维护方均无法修改、隐藏或删除已上链的数据。',
          ],
        },
        {
          id: 'retention-and-rights',
          heading: '4. 数据留存、安全与用户权利',
          paragraphs: [
            '链下运维数据仅在实现既定功能所需的期限内留存：限流计数在短期滑动窗口结束后自动过期，运行错误日志遵循第三方服务留存周期，Postgres 推荐短码映射在推荐解析服务存续期间保留。已关联链上元数据的公开 R2 图片以及区块链账本记录本身无法从公链中删除。',
            '根据你所在司法辖区的适用法律（包括 GDPR 或 CCPA），你可能有权就我们直接控制的链下个人数据申请访问、更正或删除，但须受技术可行性与不可变公链边界的限制。如需行使上述权利或咨询隐私事宜，请通过 ' +
              LEGAL_CONTACT_URL +
              ' 或页面底部的联系区域展示的合规联系邮箱（如已配置）与我们联系。',
          ],
        },
      ],
    },

    risk: {
      kind: 'risk',
      title: '风险披露',
      subtitle:
        '针对 Outrun 合约审计状态、账户委托、流动性锁仓、分层结算、杠杆创世、生息仓位、uAsset/USR 及跨链机制的逐项风险提示。',
      noticeTone: 'warning',
      noticeTitle: '合约尚未审计 — 存在资金全损风险',
      noticeBody:
        'Outrun 智能合约尚未完成第三方安全审计。参与去中心化协议与 Memecoin 具有极高的技术与市场风险，可能导致投入资金永久全损。请仅使用你能够承受全部损失的资金。',
      governingLanguageNote: ZH_GOVERNING_LANGUAGE_NOTE,
      sections: [
        {
          id: 'unaudited-smart-contracts',
          heading: '1. 未审计智能合约与全损风险',
          paragraphs: [
            'Outrun 协议智能合约尚未完成独立第三方安全审计。未审计合约存在更高的潜在安全隐患，包括未知代码漏洞、重入或记账攻击、权限配置失误以及经济模型被利用的风险。',
            '一旦发生合约被黑、集成故障或前端异常，可能导致你的数字资产立即、永久且全部损失，且没有任何存款保险或官方赔付机制。',
          ],
        },
        {
          id: 'wallet-eip7702-embedded',
          heading: '2. 钱包、EIP-7702 账户委托与嵌入式钱包风险',
          paragraphs: [
            '通过本界面构造的交易可能使用 EIP-7702 智能账户委托（含 Kernel 批处理执行）以合并授权与协议调用。委托实现合约、智能账户模块或钱包客户端存在缺陷时，可能导致非预期资产转移或批处理执行异常。',
            '如果你选择使用 Privy 嵌入式钱包配合 Google/X OAuth 登录，你须承担第三方认证服务中断、社交账号被盗、被封禁或失权导致永久无法访问资产的风险。此外，嵌入式钱包在站点确认面完成后可直接完成签名并广播，不会额外弹出第三方外部钱包确认窗。',
          ],
        },
        {
          id: 'memecoin-volatility-lockup',
          heading: '3. Memecoin 剧烈波动与固定 365 天锁仓',
          paragraphs: [
            '通过 Memeverse 发行的 Memecoin 属于高度投机性资产，没有任何价值支撑或流动性保证，价格可能在极短时间内剧烈波动甚至归零。',
            '当 Memeverse 创世阶段达标并进入锁定态后，主池初始流动性将按智能合约规则固定锁仓 365 天，锁仓期间无论市场如何波动均无法提前撤出底池。',
          ],
        },
        {
          id: 'pol-pt-yt-settlement',
          heading: '4. POL / PT / YT 分层与结算风险',
          paragraphs: [
            '协议流动性分层关系 1 POL = 1 PT + 1 YT 表示锁定主池 LP 的优先与劣后结算权益拆分，绝不是固定利率债券、存款凭证或保本承诺。',
          ],
          bullets: [
            '受流动性深度、市场波动与剩余锁仓期影响，POL、PT 与 YT 的二级市场价格可能大幅偏离名义价值或账面价值。',
            '若底层 Memecoin 价格大幅下跌，到期解锁结算时 YT 的剩余结算价值可能归零。',
            '收到 LP、POL、PT 或 YT 凭证并不代表已完成 uAsset 本金退出，你必须在满足条件后完整执行解锁与结算退出流程。',
          ],
        },
        {
          id: 'leveraged-genesis',
          heading: '5. Leveraged Genesis 杠杆创世风险',
          paragraphs: [
            'Leveraged Genesis 不设预言机中途清算，但这并不意味着不会亏损。创世一旦达标进入锁定态，你所支付的全部前置费用（包括进入协议国库的 uAsset 以及永久销毁的 GenesisCredit）均不可退还。',
            '如果解锁结算后扣除优先权益不存在剩余价值，你支付的前置费用将承担 100% 损失。仅当创世未达标并进入退款态时，前置费用才会全额退还。',
          ],
        },
        {
          id: 'genesis-staking-vault-preorder',
          heading: '6. Genesis Staking 仓位、Yield Vault 赎回与 Preorder 解锁风险',
          paragraphs: [
            'Genesis Staking 仓位与金库涉及底层生息资产（如 wstETH、sUSDS、sUSDe、aUSDC、slisBNB 等）及其第三方协议。外部协议发生的脱锚、被黑、罚没、流动性枯竭或合约暂停风险均会直接传导至你的仓位。',
          ],
          bullets: [
            '赎回 Genesis Staking 仓位须另行持有等值的对应 uAsset。如果你的 uAsset 已投入 Memeverse 创世或已跨链至其他网络，须先自行备齐或桥回相应 uAsset 方可赎回。',
            '赎回实际返回的底层资产由协议适配器矩阵决定，未必与你最初存入的资产种类相同。',
            'Yield Vault 赎回采用两步异步等待期机制，Preorder 资产按解锁进度分批释放。在等待与释放期间无法即时全额提取，且你须持续承担市场价格波动风险。',
          ],
        },
        {
          id: 'uasset-psm-usr',
          heading: '7. uAsset、PSM 与 USR 储蓄风险',
          paragraphs: [
            'uAsset（包括 UUSD、UETH 与 UBNB）为生态内锚定协议代币。UETH 与 UBNB 随对应加密资产价格波动。UUSD 不是法定货币银行存款，不享受任何存款保险，也不提供法定货币赎回保证。',
            '锚定稳定模块（PSM）受铸造上限（mint cap）与储备余额约束，储备枯竭或触及上限时可能暂停面值兑换或退出。',
            'USR 储蓄利率由治理配置的协议参数与实付预算共同决定，利率可能降至零或在预算耗尽时暂停增息。切勿向储蓄金库地址直接转账，直接转账不会铸造储蓄份额，且资金无法找回。',
          ],
        },
        {
          id: 'omnichain-governance-regulatory',
          heading: '8. 跨链（LayerZero OFT）、治理参数可变性、暂停与监管风险',
          paragraphs: [
            '跨链资产转移与状态同步依赖 LayerZero OFT 消息网络与去中心化验证节点，跨链数据包可能出现延迟、拥堵或滞留。数据包滞留时，需由用户自付 Gas 发起重试或手动结算。',
            '界面展示数据依赖公共 RPC 节点与 The Graph 子图索引，索引延迟可能导致页面展示滞后于最新链上状态。协议利率、兑换费率、铸造上限与债务上限等参数均可经治理调整，且合约保留紧急暂停权限。',
            '全球各司法辖区的加密监管政策随时可能变化，并可能影响特定功能或地区对本界面的可用性。',
          ],
        },
      ],
    },
  },
};

const RESTRICTED_NOTICES: Record<Locale, RestrictedNoticeCopy> = {
  en: {
    title: 'Access Restricted in Your Region',
    lead: 'This hosted Outrun web interface is unavailable from your current jurisdiction due to sanctions and regional compliance controls.',
    protocolNote:
      'This restriction applies only to this hosted web interface. The underlying Outrun smart contracts remain autonomous and permissionless on public blockchains.',
    legalLinksLabel: 'Legal documents remain available for review',
    switchLocaleLabel: '中文',
  },
  zh: {
    title: '当前所在地区无法访问本托管界面',
    lead: '受制裁与地区合规策略限制，Outrun 托管网页界面暂不向你当前所在的司法辖区提供服务。',
    protocolNote:
      '此限制仅适用于本托管网页前端界面，Outrun 底层智能合约在公开区块链上仍保持自主与无许可运行。',
    legalLinksLabel: '你仍可查阅以下法律文件',
    switchLocaleLabel: 'English',
  },
};

export function getLegalDocument(locale: Locale, kind: LegalDocKind): LegalDocument {
  return DOCUMENTS[locale][kind];
}

export function getRestrictedNotice(locale: Locale): RestrictedNoticeCopy {
  return RESTRICTED_NOTICES[locale];
}
