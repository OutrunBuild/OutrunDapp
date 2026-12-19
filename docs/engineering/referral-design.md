# 推荐返佣机制设计

设计稿。推荐返佣规则以 Memeverse spec（`~/Web3Project/Memeverse/docs/spec/referral/README.md`，唯一 canonical home）为准；本文是设计说明与指针，与 spec 冲突处以 spec 为准。旧机制已从 Memeverse 工作区代码删除；推荐返佣服务（按笔归因、无跨链同步）已实现并通过测试（工作区未入本仓 source-map §1 基线）；全新部署，本仓 page briefs 已按 spec 同步。

## 0. 一句话

LP 的 65% 不动；从协议 35% 里按档位切出总让利 C（5/10/15% of total fee），推荐人设折扣比例、自己拿推荐返佣 = 总让利 − 折扣；每一笔 swap 按 hookData 的推荐人地址归因，没带有效地址才用绑定；绑定只在首笔交易时写一次、之后任何路径不改，关系按链独立：合约没有跨链通道，每条链的绑定只由该链的 registrar 或首笔 swap 写入，用户在其它链的绑定靠前端把邀请链接里的推荐人地址带进该链的首笔 swap；外部 registrar 白名单才可调用 `bindReferral`，不开放用户钱包随意绑定。

## 1. 不可动约束

- LP 份额固定 65%：毛费 F 的 65% 归 LP，任何情况下不缩水（referral spec §8.1：`FeeMath.sol::splitFeeBps` 与 `PROTOCOL_FEE_SHARE_BPS = 3500`）。
- 推荐经济只从协议 35% 切：推荐返佣、被推荐人折扣（协议费减免）、国库三者之和 = 协议费 P；LP 不参与。
- 被推荐人折扣是**即时手续费减免**，不是可领取奖励；它从协议份额扣，不改变 LP 的 65%，也不改变基础费率 F 的定价。
- 返佣/折扣一律 in-kind，币种 = 该笔协议费币种；合约内不换汇、不铸币。
- 关系按链独立：每条链一份绑定、一份档位、一份 pending；没有全局身份，也没有链下映射服务。
- 按笔归因：每一笔公开 swap 都读 hookData 前 20 字节的 referrer 地址；有效（非 0 且不等于 principal）时这一笔的推荐人就是它，否则（没传、传 0、传本人）用该用户绑定的推荐人。档位、折扣设置、返佣收款人、活跃度和事件里的 referrer 都跟着这一笔的推荐人。
- 绑定只写一次：绑定只在首笔交易时写入（registrar 预绑、首笔带有效地址且尚未绑定两条路径），之后任何路径都不改，没有改绑事件。
- 可组合性：任何前端在每一笔 swap 里带自己的地址即可拿到那一笔的返佣；不要求注册、白名单或覆盖权限；用户已有的绑定不受影响，首笔之后传地址只管这一笔、不写绑定。
- 全新代码/全新部署：不保留旧推荐字段、旧 API、旧事件、旧存储布局或迁移逻辑。
- Registry 是可升级合约（UUPS，基座 `OutrunOwnableUpgradeable`）：升级不能丢推荐关系；存储用 ERC-7201 命名空间。owner 存于基座的命名空间 `outrun.storage.Ownable`（不在 Registry 命名空间内），只能经 `transferOwnership` 转移并发 `OwnershipTransferred`，不可放弃——合约上没有 `renounceOwnership` 入口；升级门 = `onlyOwner` 且目标有代码。
- 绑定按链独立，合约没有跨链通道：每条链的绑定只由该链的 registrar 或首笔 swap 写入；用户在其它链的绑定依赖集成方在该链的首笔 swap 带上邀请链接里的推荐人地址。
- 不做 pause/暂停开关。
- 不设按推荐人的金额上限：成本由档位费率 C 和 730 天返佣期限约束；不做终身不封顶。
- 协议费币种目标 = uAsset 族；PT/POL 是普通池，不参与返佣、折扣、档位计数；部署脚本必须逐链注册 uAsset。

## 2. 合约拓扑

| 合约 | 角色 | 关键点 |
|---|---|---|
| `MemeverseReferralRegistry`（UUPS） | 关系、档位、返佣账本、领取 | 绑定/档位/ pending 的唯一真源；registrar 白名单；`hook` 上线后设置；`onlyHook` 只给交易累计 |
| `MemeverseUniswapHookUpgradeable` + facets | swap 结算、费拆分、折扣、返佣 custody、首笔绑定入口 | 本地 cache 省 gas；首次公开 swap 调 Registry；参考费率调 Registry；`payRebate` 只给 Registry |
| 外部 registrar（活动方合约，外部） | 由活动方实现，不在本服务范围 | 白名单 registrar；在其流程里调 `bindReferral`；不是用户钱包直接写 Registry |

### 2.1 信任路径

| 写入 | 调用者 | 鉴权 |
|---|---|---|
| 本地绑定（外部 registrar/预热） | 外部 registrar | `isRegistrar[msg.sender]` |
| 首笔绑定 / 首次交易时钟 | hook | `msg.sender == hook`（Registry 侧），hook 侧只对真实 swapper 的首次公开 swap 调用 |
| 推荐人分账设置 | 推荐人本人 | `msg.sender == referrer` |
| 领取 | 推荐人本人 | pending 归 `msg.sender`；Registry 调 hook `payRebate` |
| 交易累计/费率计算 | hook | `onlyHook` |
| 升级/registrar/hook/A | owner（多签） | `onlyOwner` + UUPS `_authorizeUpgrade` |

### 2.2 资金流

- swap 时：hook 算毛协议费 P；向 Registry 取推荐返佣金额/折扣金额；LP fee 不变；trader 应付减少折扣金额；`P − 推荐返佣金额 − 折扣金额` 进国库；推荐返佣金额留在 hook custody；Registry 记 `pendingRebate[referrer][currency] += 推荐返佣金额`。
- 领取时：推荐人调 Registry `claimRebate(currency, recipient)`；Registry 先清零 pending，再调 hook `payRebate(currency, recipient, amount)`；hook 从 custody 转账。CEI + nonReentrant。
- 外部 registrar 绑定时：registrar 调 Registry `bindReferral`；只写关系，不产生资金流；活动激励由活动方自己发。

## 3. 绑定

### 3.1 两条绑定路径

1. **外部 registrar（预热期）**：活动方合约在其领取/参与流程里调 `bindReferral(referee, referrer)`；调用者必须是白名单 registrar；用户钱包不直接调；被推荐人 `referee` 必须是用户自己的钱包（EIP-7702 EOA 或用户自己的合约钱包），推荐人 `referrer` 是链接地址；本服务不实现活动合约。已有任何绑定或已交易返回 false，registrar 的流程本身不因 false 失败。
2. **首笔公开 swap（上线后）**：hook 解码 `hookData` 前 20 字节作为推荐人地址（代码参数 `referrerHint`；就是这单是谁推荐的）；该链首次公开 swap 调 Registry `onFirstSwap`。推荐人地址非零且不等于 principal 才有效；有效且用户尚未绑定时写入 LOCAL；已有绑定时不改，即使地址不同。

### 3.2 绑定状态机

状态由 `binding.referrer` 与 `firstTradeAt` 两者决定。

| 状态 | 条件 | 可发生的转移 |
|---|---|---|
| `UNBOUND` | referrer=0，firstTradeAt=0 | registrar → `LOCAL`；首笔带有效地址 → `LOCAL`；首笔不带有效地址 → `TRADED_UNBOUND` |
| `TRADED_UNBOUND` | referrer=0，firstTradeAt>0 | 终态，任何路径都不再写入 |
| `LOCAL` | referrer≠0 | 终态；到期只停止经济效果，绑定保留 |

规则：

- `referrer != 0`、`referrer != referee`；推荐人地址为零或等于 principal 视为无效。
- 已有绑定不可改：registrar 与 hook 首笔都只写空槽；两者之间先到先得。
- 关系币种无关：一条链一份绑定；币种只影响 A/活跃和返佣币种，不影响绑定。
- `firstTradeAt` 只在该链首次公开 swap 写入；preorder settlement 不写；`hasTraded = firstTradeAt != 0`。
- 首笔绑定和首次交易时钟是同一笔交易：`onFirstSwap` 设 `firstTradeAt=now`，两个期限从这里起算。
- hookData 前 20 字节的 referrer 地址每一笔都读：有效时这一笔的推荐人就是它，无效时用绑定里的推荐人，不 revert；地址只在首笔参与绑定，首笔之后只管这一笔、不写绑定；其余 hookData 语义不变。
- 集成方不需要注册或白名单：自己的前端在每一笔 swap 带自己的地址即可拿到那一笔的返佣，用户是否已绑定不影响；绑定本身只在用户首笔且尚未绑定时才写得进去。

### 3.3 绑定伪代码

```text
swapReferrer(referee, x):                    // 这一笔的推荐人；onFirstSwap / onReferredSwap / 两个 preview 共用
  if x != 0 && x != referee: return x
  return binding[referee].referrer

bindReferral(referee, referrer):            // onlyRegistrar
  require(referee != 0 && referrer != 0 && referrer != referee)
  if firstTradeAt[referee] != 0: return false          // 已交易：registrar 不能再绑
  if binding[referee].referrer != 0: return false      // 已有任何绑定：不改
  binding[referee] = {referrer, now, 0}
  emit ReferralBound(referee, referrer, now)
  return true

onFirstSwap(referee, referrerAddress):       // onlyHook
  if firstTradeAt[referee] != 0:
      return binding[referee].referrer + firstTradeAt   // 防御性幂等
  firstTradeAt[referee] = now
  if binding[referee].referrer == 0 && valid(referrerAddress):
      binding[referee] = {referrerAddress, now, now}
      emit ReferralBound(referee, referrerAddress, now)
  // 已有绑定不论地址是否有效、是否相同都不改
  emit RefereeFirstTrade(referee, swapReferrer(referee, referrerAddress), now)
  return binding[referee].referrer, now
```

### 3.4 这一笔的推荐人

每一笔公开 swap 的推荐人（swap referrer）由这一笔 `hookData` 前 20 字节的地址和该用户的绑定共同决定（`swapReferrer`，完整行为表见 referral spec §5.1、§5.4）：

- 地址有效（非 0 且不等于 principal）→ 这一笔的推荐人就是该地址；没传、传 0、传本人 → 地址无效，不 revert、等同没传，这一笔的推荐人是绑定里的推荐人，未绑定则为无。
- 档位、折扣设置、返佣收款人、活跃度记到谁名下，以及 `RefereeFirstTrade` / `ReferralRebateAccrued` / `RefereeActive` / `RefereeDiscountApplied` 事件里的 `referrer`，全部跟着这一笔的推荐人；绑定只是没带有效地址时的默认值。
- 传地址只管这一笔：已交易未绑定的用户传任何地址，都只是这一笔临时算该地址的，绑定保持为空；已绑定的用户传另一个地址，这一笔按该地址算，绑定不变。
- hook cache 的 `referrer` 仍是 Registry 绑定的镜像，只在首笔 `onFirstSwap` 之后写入。hook 每一笔都解码地址，并在结算时把它传给 `onReferredSwap(principal, referrerHint, currency, P)`；该调用不写绑定，hook 不因它改 cache。调用条件：这一笔有推荐人（cache 已绑定，或 cache 未绑定但地址有效）才调；`P = 0`、池不合格都不是跳过的理由，Registry 对 `P = 0` 或 A = 0 返回 0。

## 4. 分账与档位

### 4.1 分账

| 档位 | 总让利 C（占毛费 F） | 折扣下限 | 推荐返佣下限 | 推荐返佣范围 | 折扣范围 | 国库（两者都有效时） | LP |
|---|---|---|---|---|---|---|---|
| T1 | 5% | 0% | 0% | 0–5% | 0–5% | 30% | 65% |
| T2 | 10% | 2.5% | 2.5% | 2.5–7.5% | 2.5–7.5% | 25% | 65% |
| T3 | 15% | 5% | 5% | 5–10% | 5–10% | 20% | 65% |

- 推荐人只设**折扣比例**（`discountBps`）；有效折扣比例 = `clamp(设置值, 折扣下限, 总让利 − 推荐返佣下限)`；推荐返佣比例 = `总让利 − 折扣比例`。总让利 C 和国库份额固定，推荐人的选择只在推荐返佣与折扣之间分配。
- 默认设置 0，所以默认取折扣下限：T1 0%、T2 2.5%、T3 5%；对应推荐返佣 5%、7.5%、10%。推荐人可主动让利（调高折扣比例，降低推荐返佣）。
- T3 推荐返佣最低 5%，防止纯折扣通道挂靠；T1 推荐返佣可为 0（全部给折扣），且档位只由活跃人数决定，不会被推荐返佣为 0 卡住。
- 设置按推荐人（本链上以其为这一笔的推荐人的全部 swap 与币种）生效，只影响之后的交易；档位变化时有效折扣比例自动 clamp，不改存储的设置值。
- 计算（`P` = 该笔折扣前毛协议费，即现行四路径结算数学返回的 `protocolFee`；输出侧币腿上是 grossed-up 金额，不严格等于 `0.35 × F`——档位/让利按「占 F 的 bps」表述是名义口径，金额计算只认 `P`，referral spec §8.2）：
  ```text
  推荐返佣金额 = P × 推荐返佣比例 / 3500
  折扣金额     = P × 折扣比例 / 3500
  国库         = P − 推荐返佣金额 − 折扣金额
  ```
  `FullMath.mulDiv` 向下取整；`推荐返佣金额 + 折扣金额 ≤ P` 由 `总让利 ≤ 3500` 保证；舍入差进国库。
- 折扣是**协议费减免**：交易者实付 = `F − 折扣金额`；LP 仍拿 `0.65F`；推荐返佣金额进 pending。折扣不转账、不进 pending、不是返利。
- 费用流向（F=100，T3，推荐返佣 10、折扣 5）：

  | 项 | 金额 | 说明 |
  |---|---|---|
  | LP | 65 | 按毛费 65%；不受折扣影响 |
  | 协议费名义 | 35 | 毛费 35% |
  | 推荐返佣 | 10 | 从协议费真实切出；进 pending；可领取 |
  | 折扣 | 5 | 协议费减免；不向交易者收；交易者保留；不是返利 |
  | 国库 | 20 | 35 − 10 − 5 |
  | 交易者实付 | 95 | 65 + 10 + 20；少付 5 |

- 1% 费率例子：总费率 1% → 用户实付 0.95%；LP 0.65%；推荐返佣 0.10%；折扣 0.05%；国库 0.20%。折扣是这 0.05% 没被收，留在用户口袋，不是返利。
- 折扣 365 天到期后不再生效，折扣金额归国库；推荐返佣继续到 730 天。730 天后推荐返佣也停止，国库拿完整 P。
- 每 $1M 被推荐成交额、1% 费率、默认分账：T1 推荐返佣 $500 / 折扣 $0 / 国库 $3,000；T2 $750 / $250 / $2,500；T3 $1,000 / $500 / $2,000；LP 恒 $6,500。推荐人调折扣只改变推荐返佣与折扣之间的分配，国库和 LP 不变。
- 盈亏平衡增量比例 `p* = 总让利 / 35%`：T1 14.3%、T2 28.6%、T3 42.9%。这是增长政策参考，不是档位门槛。

### 4.2 档位

- 30 天 epoch，锚点 `epochStart` 在 hook 激活时设置；`epoch = (now − epochStart) / 30 days`。
- 活跃 = 该被推荐人在本 epoch 内，任一**合格费币种**累计协议费 ≥ A_c；同一 epoch 只计一次；不跨币种求和；一笔 dust 不算。
- 档位按推荐人本链的活跃被推荐人数：`active = max(e == 0 ? 0 : activeCount[referrer][e−1], activeCount[referrer][e])`；T2=15，T3=50；其余 T1。
- `activeCount[referrer][epoch]` 在某个被推荐人本 epoch 第一笔跨过 A_c 的 swap 归因给该推荐人时 +1（每个被推荐人每 epoch 只让一个推荐人 +1）；`lastActiveEpoch[referee]` 存 `epoch + 1`（0 表示从未计过）防重复，避免 0 与合法 epoch 0 碰撞。
- 档位可升可降：新 epoch 的 `active=0`，`previous` 仍是上一 epoch 的活跃数，所以第一个无活跃 epoch 仍保留原档；再下一个 epoch 两个计数都为 0，按 T1 结算（降档可能直接到 T1）。档位只影响之后的入账，不追溯。
- `e=0` 时上一 epoch 视为 0；`epochStart` 之前不产生活跃。
- 档位按链独立：同一条链的 Registry 只统计本链活跃朋友；绑定、档位与活跃数都按链各算各的。推荐人可能在 A 链 T3、B 链 T1；B 链的折扣/返佣按 B 链档位。
- 本笔 swap 的推荐返佣/折扣用这一笔的推荐人在结算开始时的档位；本笔产生的活跃只影响之后的 swap。跨阈值的那笔不追溯。
- A 的初始值（协议费口径，每 30 天 epoch）：**UUSD 35、UETH 0.02、UBNB 0.05**；按 1% 费率、35% 协议费折算约 $10k / $17k / $8.6k 成交量。其他合格币种必须由 owner 显式设置 A，A=0 视为不参与；PT/POL 永远不设 A。
- 档位只数“在本链、关系在 730 天返佣期内、本 epoch 第一笔达到 A_c 的 swap 归因给该推荐人”的被推荐人；被推荐人折扣是否已过 365 天不影响计数。
- A 只用于活跃判定，不参与返佣金额；推荐返佣金额只由 P、总让利、折扣比例决定。

## 5. 期限

- 推荐人返佣 730 天，被推荐人折扣 365 天；两个期限独立检查，起点都是该链**首次公开 swap** 的 `firstTradeAt`，不是绑定时刻。预热期绑定不会提前烧掉期限。
- 期限是合约常量；要改只能升级实现。升级后所有关系的到期都按 `firstTradeAt + 新常量` 计算（包括已有关系），必须公告；不设 owner 可改期限的 setter，避免日常操作改已有承诺。
- 延长只向前：升级后仍有效的关系统一延长；已过期但 `firstTradeAt + 新期限 > now` 的关系恢复；过去的空档不补 pending、不补 `RefereeActive`、不补 `activeCount`/档位。没有逐关系循环、无迁移、无 cache 刷新；操作 = 一次部署 + 一次 `upgradeToAndCall` + 公告。返佣和折扣是两个独立期限，可以只延一个。
- 计时只由 `firstTradeAt` 决定，后续交易不重置、不延长。
- 到期后：推荐人不再累计新返佣、不再计活跃、不再算档位；已入账 pending 仍可领取。被推荐人折扣到期后该笔恢复全价；折扣金额归国库；推荐返佣继续到 730 天。
- 首笔公开 swap 若落在 PT/POL（不合格池），`firstTradeAt` 照常写入，计时照常开始，但该笔没有推荐返佣/折扣/活跃；这是刻意选择——推荐窗口从用户第一次使用产品开始，不从第一次合格费开始。
- hook 侧只存 `firstTradeAt`（起始时间），过期时间由 Registry 用当前期限实时算；hook 不存过期时间，也不拿过期时间当硬门，这样期限升级对已有关系同样生效。

## 6. 返佣币种与资格

- 只有协议费币种为 uAsset 族（UUSD/UETH/UBNB 等）且 Registry 配置了 A>0 的 swap 参与返佣/折扣/活跃。
- 合格判定 = 该币种在 hook 注册为协议费币种（`supportedProtocolFeeCurrencies`）且 Registry `activityThreshold[currency] > 0`（referral spec §9.3）。PT/POL 两侧都不是 uAsset，A 不设置，经济效果为零。
- Registry 在 `onReferredSwap` 只按 A 判定并返回金额；hook 不按 A 预筛（这一笔有推荐人就调用：已绑定，或带了有效地址）。对「Registry 返回的返佣或折扣 > 0 但该币种未在 hook 注册」，hook 整笔回滚 `ReferralCurrencyNotSupported(currency)`；部署断言：凡 A > 0 的币种必须在 hook 注册（referral spec §9.3、§19.2）。
- 协议费币种由 hook 的 `_resolveSwapFeeContext` 决定：输入已注册 → 输入；否则输出已注册 → 输出；两者都未注册 → 输入（规则本体：`uniswap-v4.md §3.3`，经 referral spec §9.3 引用）；返佣和折扣都用该币种。
- 不合格币种的 swap：绑定/首笔时钟照常，但不产生推荐返佣、不产生折扣、不计活跃；国库拿完整协议费。
- 目标部署策略：逐链把 uAsset 注册为协议费币种，并同步设置 Registry 的 A。三个测试链实测 `supportedProtocolFeeCurrencies` 目前为空；部署脚本必须补注册并逐链复核，否则实际会按输入币计（含 memecoin），与目标不符。
- 前端待领只按 Registry 的实际 pending 币种列出，不写死 `UAsset.*` 白名单。

## 7. 按链独立绑定

- 合约没有跨链通道：Registry 不是 OApp，不收不发跨链消息；每条链一份绑定，只由该链的 registrar 或首笔 swap 写入（referral spec §4.3、§11）。
- 各链先到先得：一条链上的绑定不会被另一条链上发生的事改写，也不存在跨链覆盖或抢客的路径。
- 本前端的选择（合约不保证）：保存邀请链接里的推荐人地址 30 天；该链首笔 swap 带上这个地址，合约在这一笔上绑定。**首笔之后不再带地址**：该链已交易过的 swap 不带任何推荐人地址，按该链的绑定归因（产品负责人已定）。地址过期后用户才在一条新链交易，这一笔不带地址，不绑定。
- 过期的后果：用户换了设备或浏览器、用了不带该地址的其它前端、或前端保存的地址已过期时，用户在其它链的首笔不会绑定原推荐人；合约不提供补救通道（referral spec §21.2）。
- 没有链下映射服务、同步页或 keeper；交易者在 swap 路径上不为任何跨链动作付 gas。

## 8. 状态机

### 8.1 绑定

见 §3.2。终态：`TRADED_UNBOUND` 与 `LOCAL` 都是终态，任何路径不改。到期不是绑定状态，只停止经济效果。

### 8.2 档位

| 状态 | 条件 | 转移 |
|---|---|---|
| T1 | active < 15 | 本 epoch 活跃跨过 15 → T2；上一 epoch 保留 |
| T2 | 15 ≤ active < 50 | 跨过 50 → T3；活跃不足时按 max(current, previous) 降档；两个计数都为 0 → T1 |
| T3 | active ≥ 50 | 连续一个 epoch 无活跃后，下一个 epoch 按 max 结果降档；两个计数都为 0 时直接到 T1 |

档位不是存储的判别联合，而是由 `max(activeCount[e], activeCount[e−1])` 实时计算；`lastTier` 只用于事件和 UI 历史。这样不需要在 epoch 边界跑批量任务。

## 9. 事件与视图

### 9.1 Registry 事件

| 事件 | 参数 | 时机 |
|---|---|---|
| `ReferralBound` | referee, referrer, boundAt | registrar/首笔绑定 |
| `RefereeFirstTrade` | referee, referrer, firstTradeAt | 该链首次公开 swap（含零费/PT-POL）；referrer = 首笔这一笔的推荐人，可能为 0 |
| `ReferralRebateAccrued` | referee, referrer, currency, amount | 每笔返佣入 pending（带 referee）；referrer = 这一笔的推荐人 |
| `ReferralRebateClaimed` | referrer, currency, recipient, amount | 领取 |
| `RefereeDiscountApplied` | referee, referrer, currency, amount, tier | 每笔即时折扣；referrer = 这一笔的推荐人 |
| `RefereeActive` | referee, referrer, epoch | 本 epoch 首次达到 A；referrer = 这一笔（第一笔达到门槛的 swap）的推荐人 |
| `ReferrerTierChanged` | referrer, oldTier, newTier, epoch | 档位变化 |
| `ReferrerSplitUpdated` | referrer, oldDiscountBps, newDiscountBps | 推荐人改折扣比例 |
| `ActivityThresholdUpdated` | currency, oldThreshold, newThreshold | owner 改 A |
| `RegistrarUpdated` | registrar, allowed | owner 改白名单 |
| `HookUpdated` | hook | owner 设置 hook |
| `EpochStarted` | epochStart | hook 激活时 |

- indexed 口径：所有地址参数一律 indexed（每条事件不超过 3 个），其余参数为 data（referral spec §14）。

### 9.2 视图

- `referrerOf(referee)`、`bindingOf(referee)`（referrer, boundAt, firstTradeAt）、`hasTraded(referee)`。
- `referrerTier(referrer)`（按当前 epoch 实时计算）、`activeCount(referrer, epoch)`、`referralSettings(referrer)`、`activityThreshold(currency)`。
- `previewReferral(referee, referrerHint, currency, P)`（返回 tier、推荐返佣、折扣、eligible；`firstTradeAt > 0` 的报价用，带这一笔报价假定的地址，`firstTradeAt == 0` 返回 0）、`previewFirstSwap(referee, referrerHint, currency, P)`（仅 `firstTradeAt == 0` 的报价用；地址有效且未绑定时按写入了绑定来算，已有绑定不改；已交易返回 0）。
- `pendingRebate(referrer, currency)`、`referrerExpiresAt(referee)`、`discountExpiresAt(referee)`。
- `hook()`、`isRegistrar(address)`、`epochStart()`。
- hook 侧：`referralRegistry()`、`referralCacheOf(principal)`、`payRebate(Currency,address,uint256)`、`rebateCustodyOf(Currency)`；旧 `pendingRebateOf` / `referrerRebateBps` 删除。
- Lens：保留 `quoteSwap(hook, key, params, trader)` 签名不变（等价 `referrerHint = address(0)`，是「不传地址的那笔交易」的报价）；`quoteSwapWithReferrer(hook, key, params, trader, referrerHint)` 是「传了该地址的那笔交易」的报价，对每一种用户状态都成立；`SwapQuote` 尾部追加 `referralRebateAmount` / `referralDiscountAmount`，`estimatedProtocolFeeAmount` = 交易者实付协议费 `P − 折扣金额`（referral spec §12、§13.3）。
- 不带地址的报价对「带地址的执行」不是保守报价：执行按所传地址的档位与折扣设置结算，该地址的有效折扣更低时，报价承诺的金额优于成交。传了地址的集成方（第三方前端、聚合器）必须用 `quoteSwapWithReferrer` 报同一个地址；不传地址的集成方用 `quoteSwap`，报价与执行一致。

### 9.3 索引器/子图

- Friends 表按 `ReferralBound` 重建；每链独立。一笔返佣、折扣或活跃归哪个推荐人以事件里的 `referrer` 为准，不能用绑定关系推断。
- 收益按 `ReferralRebateAccrued` + `ReferralRebateClaimed`；被推荐人折扣按 `RefereeDiscountApplied`；对账用 `ProtocolFeeCollected`（treasury 实收）+ 两个 Registry 事件。
- 档位历史按 `ReferrerTierChanged`；活跃按 `RefereeActive`。
- 旧 `ReferrerRebateBpsUpdated`、旧签名的 `ReferralRebateAccrued`、旧 `ReferralRebateClaimed`（hook 版）不再存在。

## 10. 前端规则（合约完成后做）

- 生成推荐链接：连接钱包在该链 Registry `hasTraded == true` 才生成；外部活动页的链接规则由活动方自己定义（预热期没有交易）。
- 落地页：`ref == 当前钱包` 忽略并提示；否则把推荐人地址保存在本地，保留 30 天（见 §7），该链首笔 swap 带上这个地址；首笔之后不再带地址（产品负责人已定），该链后续 swap 按绑定归因。
- 每链独立：`?ref=` 全链通用，但绑定、档位、pending、领取都按链展示。
- 报价与归因：带了推荐人地址的 swap 必须用 `quoteSwapWithReferrer` 报同一个地址——第三方前端、聚合器带的是自己的地址；不带地址的 swap 用 `quoteSwap`（referral spec §12）。本前端只在用户该链首笔 swap 带保存的地址，首笔之后不带地址、按绑定归因；保存的地址与该链上的绑定不一致时（例如 registrar 预绑 A、保存的是 B），首笔仍带 B（这一笔归 B），之后的不带地址、按绑定归因。是否带地址是各前端自己的选择，合约不保证。
- 推荐人页：我的推荐人、绑定时间、档位、活跃朋友数、pending、领取、折扣设置。
- 被推荐人页：referred by X、折扣到期时间、当前折扣；不显示可领取（折扣是即时减免）。
- 页面 briefs / state-catalog / glossary 在实现前端时同步更新；本轮不改。

## 11. 安全与风险

- 自推荐：合约只挡 `referrer == referee`；第二钱包自绑无法用地址规则根除。A=35 UUSD/epoch 使 T2 需 15 个每月各自产生 35 协议费的朋友（约 $150k/月成交量），T3 需 50 个（约 $500k/月成交量）。无金额上限，成本由总让利和 730 天期限约束。用户传自己的另一个地址时，这一笔的返佣归该地址、折扣按该地址的档位；自有收益不超过该地址档位的让利上限，每笔总让利仍 ≤ 15% of total fee。
- 外部 registrar 是白名单：registrar 被攻破/参数校验不严可批量乱绑；活动合约由活动方审计、校验链接参数、每地址限领。Registry 的白名单和事件是审计面。
- 任意一笔 swap 的推荐人地址由构造交易的一方决定（前端、聚合器、代用户执行的机器人或中继），钱包签名前用户看不到这个地址；这一笔的返佣归该地址，用户这一笔的折扣按该地址的档位与设置算——一个最低档的新地址不给用户折扣。首笔带该地址且用户尚未绑定时，用户被绑到这个地址；之后每一笔带地址都只归因那一笔。swap 由用户签名授权，用户选择了该前端；这是前端获客的固有取舍。第三方用 hook 部署回调代币池不在本服务威胁模型；本服务池只支持标准代币。
- 已有绑定不可覆盖：registrar 与 hook 首笔同样只写空槽，没有改绑路径。
- 按链独立的代价：用户换了设备或浏览器、用了不带该地址的其它前端、或前端保存的地址已过期时，用户在其它链的首笔不会绑定原推荐人；合约不提供补救通道（referral spec §21.2）。
- 领取：Registry 先清零 pending 再调 hook 转账；hook `payRebate` 只接受 Registry；token 转账失败整体回滚；`nonReentrant` + CEI。
- hook custody：结算时 `rebateCustody[currency] += 推荐返佣金额`；`payRebate` 时 `-= amount`；不变量 `rebateCustody[currency] == Σ pendingRebate[*][currency]`。LP fee 与返佣 custody 分账，claim 不能动 LP fee；`payRebate` 用 `nonReentrant` + CEI。
- 升级：Registry UUPS（基座 `OutrunOwnableUpgradeable`）的 `_authorizeUpgrade` 为 `onlyOwner` 且校验新实现有代码；存储命名空间；hook 的 `referralRegistry` 存 hook proxy storage（`initialize` 一次性写入），升级自动保留，不用 immutable。
- 部署：全新部署是系统级的——Registry、hook、Launcher（hook 绑定 write-once）、`MemeverseSwapRouter`（`hook`、`hookLens` immutable）、`MemeverseYTFlashSwapRouter`（`hook`）、Lens（不可升级）与全部池 / LP token 一并重新部署（referral spec §19.1）；hook `initialize` 末位参数 `referralRegistry_` 非零且有代码，不存在「未配置 Registry 的 hook」运行模式。uAsset 协议费币种注册是硬依赖；注册会改变收费腿，必须 fork 测四条路径；部署断言：凡 A > 0 的币种必须在 hook 注册。
- 治理：owner 可改 registrar、A、升级，可经 `transferOwnership(newOwner)` 转移所有权（仅 owner、拒绝零地址、发 `OwnershipTransferred`）；合约上没有 `renounceOwnership` 入口；hook 是一次性设置（`setHook` 后只能通过升级 Registry 修正）；不可改期限/档位/C（常量）；owner 是明示信任假设，用多签和事件披露。
- 不做 pause；发现问题靠升级/registrar 移除/停止前端，不靠暂停开关。

## 12. 外部输入

- 其他合格币种的 A：owner 在注册时显式设置；UUSD 35、UETH 0.02、UBNB 0.05 已定。
- 外部 registrar 地址/接口：由活动方提供；本设计只定义 `bindReferral` 与白名单，不实现活动合约。
- 协议费币种注册：三链把 uAsset 族注册进 hook；部署脚本当前不含这一步，由 owner 调用 `setProtocolFeeCurrency` 完成并逐链复核。
- 前端：推荐页、claim 页在合约完成后实现，不在本设计范围。
