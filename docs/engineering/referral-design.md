# 推荐返佣机制设计

设计稿，未实现。链上现行仍是全局 `referrerRebateBps`（默认 10% of total fee）的旧机制；本文是全新部署的目标状态。实现时同步更新 Memeverse spec 与本仓 page briefs。

## 0. 一句话

LP 的 65% 不动；从协议 35% 里按档位切出总让利 C（5/10/15% of total fee），推荐人设折扣比例、自己拿推荐返佣 = 总让利 − 折扣；绑定只认首笔，关系按链独立；Registry 从第一天就是 LayerZero OApp，跨链同步是懒同步、推荐人自付、前端先查目标链；外部 registrar 白名单才可调用 `bindReferral`，不开放用户钱包随意绑定。

## 1. 不可动约束

- LP 份额固定 65%：毛费 F 的 65% 归 LP，任何情况下不缩水（`Memeverse/src/swap/libraries/FeeMath.sol:13`，`PROTOCOL_FEE_SHARE_BPS = 3500`）。
- 推荐经济只从协议 35% 切：推荐返佣、被推荐人折扣（协议费减免）、国库三者之和 = 协议费 P；LP 不参与。
- 被推荐人折扣是**即时手续费减免**，不是可领取奖励；它从协议份额扣，不改变 LP 的 65%，也不改变基础费率 F 的定价。
- 返佣/折扣一律 in-kind，币种 = 该笔协议费币种；合约内不换汇、不铸币。
- 关系按链独立：每条链一份绑定、一份档位、一份 pending；没有全局身份，也没有链下映射服务。
- 归因只认绑定：首笔之后 hookData 的 referrer 字段不再参与归属；不做按笔覆盖。
- 可组合性靠首触：任何前端在自己的用户首笔 swap 里带 referrer 即可绑定；不要求注册、白名单或覆盖权限。
- 全新代码/全新部署：不保留旧推荐字段、旧 API、旧事件、旧存储布局或迁移逻辑。
- Registry 是可升级合约（UUPS）：升级不能丢推荐关系；存储用 ERC-7201 命名空间。
- Registry 从第一天就是 OApp：同步能力不靠后改造；是否同步由 peer 配置和触发决定。
- 跨链同步绝不发生在 swap 路径：交易者永远不为跨链同步付 gas；同步由推荐人/keeper/活动方在独立交易里触发。
- 不做 pause/暂停开关。
- 不设按推荐人的金额上限：成本由档位费率 C 和 24 个月返佣期限约束；不做终身不封顶。
- 协议费币种目标 = uAsset 族；PT/POL 是普通池，不参与返佣、折扣、档位计数；部署脚本必须逐链注册 uAsset。

## 2. 合约拓扑

| 合约 | 角色 | 关键点 |
|---|---|---|
| `MemeverseReferralRegistry`（UUPS + OApp） | 关系、档位、返佣账本、领取、跨链同步 | 绑定/档位/ pending 的唯一真源；registrar 白名单；`hook` 上线后设置；`onlyHook` 只给交易累计；OApp peer 即同步开关 |
| `MemeverseUniswapHookUpgradeable` + facets | swap 结算、费拆分、折扣、返佣 custody、首笔绑定入口 | 本地 cache 省 gas；首次公开 swap 调 Registry；参考费率调 Registry；`payRebate` 只给 Registry |
| 外部 registrar（活动方合约，外部） | 由活动方实现，不在本服务范围 | 白名单 registrar；在其流程里调 `bindReferral`；不是用户钱包直接写 Registry |
| LayerZero Endpoint/DVN | 跨链消息 | Registry 之间点对点 peer；懒同步；无 eager claim 消息 |

### 2.1 信任路径

| 写入 | 调用者 | 鉴权 |
|---|---|---|
| 本地绑定（外部 registrar/预热） | 外部 registrar | `isRegistrar[msg.sender]` |
| 首笔绑定 / 首次交易时钟 | hook | `msg.sender == hook`（Registry 侧），hook 侧只对真实 swapper 的首次公开 swap 调用 |
| 跨链同步 | LayerZero endpoint | `msg.sender == endpoint` + `peers[srcEid] == origin.sender` |
| 推荐人分账设置 | 推荐人本人 | `msg.sender == referrer` |
| 领取 | 推荐人本人 | pending 归 `msg.sender`；Registry 调 hook `payRebate` |
| 交易累计/费率计算 | hook | `onlyHook` |
| 升级/registrar/hook/A/peer | owner（多签） | `onlyOwner` + UUPS `_authorizeUpgrade` |

### 2.2 资金流

- swap 时：hook 算毛协议费 P；向 Registry 取推荐返佣金额/折扣金额；LP fee 不变；trader 应付减少折扣金额；`P − 推荐返佣金额 − 折扣金额` 进国库；推荐返佣金额留在 hook custody；Registry 记 `pendingRebate[referrer][currency] += 推荐返佣金额`。
- 领取时：推荐人调 Registry `claimRebate(currency, recipient)`；Registry 先清零 pending，再调 hook `payRebate(currency, recipient, amount)`；hook 从 custody 转账。CEI + nonReentrant。
- 外部 registrar 绑定时：registrar 调 Registry `bindReferral`；只写关系，不产生资金流；活动激励由活动方自己发。
- 同步时：推荐人在源链调 Registry `requestSync(referee, dstEid)` 并付 LZ fee；目标链 `_lzReceive` 写绑定或 skip；目标链用户交易时正常享受折扣/返佣。

## 3. 绑定

### 3.1 三条绑定路径

1. **外部 registrar（预热期）**：活动方合约在其领取/参与流程里调 `bindReferral(referee, referrer)`；调用者必须是白名单 registrar；用户钱包不直接调；被推荐人 `referee` 必须是用户自己的钱包（EIP-7702 EOA 或用户自己的合约钱包），推荐人 `referrer` 是链接地址；本服务不实现活动合约。已绑定返回 false，registrar 的流程本身不因 false 失败。
2. **首笔公开 swap（上线后）**：hook 解码 `hookData` 前 20 字节作为推荐人地址（代码参数 `referrerHint`；就是这单是谁推荐的）；该链首次公开 swap 调 Registry `onFirstSwap`。推荐人地址非零且不等于 principal 才绑；已绑定 LOCAL 则忽略这个地址；已绑定 SYNC 且尚未交易则允许本地覆盖。
3. **跨链同步**：目标链 `_lzReceive` 在无绑定时写 SYNC；已有任何绑定则 skip；同步永不覆盖。

### 3.2 绑定状态机

状态由 `binding.referrer`、`binding.source`、`firstTradeAt` 三者决定；`source` 是 LOCAL（registrar/hook 首笔）或 SYNC（跨链）。

| 状态 | 条件 | 可发生的转移 |
|---|---|---|
| `UNBOUND` | referrer=0，firstTradeAt=0 | registrar → `LOCAL`；首笔推荐人地址 → `LOCAL`；sync → `SYNC`；首笔无推荐人地址 → `TRADED_UNBOUND` |
| `TRADED_UNBOUND` | referrer=0，firstTradeAt>0 | sync → `SYNC`；registrar/首笔推荐人地址永久拒绝 |
| `LOCAL` | source=LOCAL | sync skip；registrar 返回 false；不可 rebind；到期只停止经济效果，绑定保留 |
| `SYNC` | source=SYNC | sync skip；registrar/hook 首笔且在 `firstTradeAt=0` 时可覆盖为 `LOCAL`；交易后不可覆盖 |

规则：

- `referrer != 0`、`referrer != referee`；推荐人地址为零或等于 principal 视为无效。
- LOCAL 绑定或交易后不可改；SYNC 在 `firstTradeAt == 0` 可被 registrar 或 hook 首笔覆盖为 LOCAL；LOCAL 之间先到先得。
- 关系币种无关：一条链一份绑定；币种只影响 A/活跃和返佣币种，不影响绑定。
- `firstTradeAt` 只在该链首次公开 swap 写入；preorder settlement 不写；`hasTraded = firstTradeAt != 0`。
- 首笔绑定和首次交易时钟是同一笔交易：`onFirstSwap` 设 `firstTradeAt=now`，两个期限从这里起算。
- hookData 只有前 20 字节的 referrer 字段参与首笔绑定；其余 hookData 语义不变，首笔之后 referrer 字段被忽略但不 revert。
- 集成方不需要注册或白名单：自己的前端在用户首笔带自己的地址即可；已绑定的用户拿不到，除非用户本地覆盖 SYNC（交易前）。

### 3.3 绑定伪代码

```text
bindReferral(referee, referrer):            // onlyRegistrar
  require(referee != 0 && referrer != 0 && referrer != referee)
  if firstTradeAt[referee] != 0: return false          // 交易后本地 registrar 不可绑
  b = binding[referee]
  if b.referrer == 0:
      binding[referee] = {referrer, LOCAL, now, 0}
      emit ReferralBound(referee, referrer, LOCAL, now)
      return true
  if b.source == SYNC:
      binding[referee] = {referrer, LOCAL, now, 0}
      emit ReferralRebound(referee, b.referrer, referrer, LOCAL)
      return true
  return false                                          // 已 LOCAL，不改

onFirstSwap(referee, referrerAddress):       // onlyHook
  if firstTradeAt[referee] != 0:
      return existing referrer + firstTradeAt          // 防御性幂等
  firstTradeAt[referee] = now
  b = binding[referee]
  if b.referrer == 0 && valid(referrerAddress):
      binding[referee] = {referrerAddress, LOCAL, now, now}
      emit ReferralBound(referee, referrerAddress, LOCAL, now)
  else if b.source == SYNC && valid(referrerAddress) && referrerAddress != b.referrer:
      binding[referee] = {referrerAddress, LOCAL, now, now}
      emit ReferralRebound(referee, b.referrer, referrerAddress, LOCAL)
  // 已 LOCAL 或无推荐人地址：不改
  emit RefereeFirstTrade(referee, binding[referee].referrer, now)
  return binding[referee].referrer, now

applySync(referee, referrer, srcBoundAt):   // only endpoint+peer
  if binding[referee].referrer == 0:
      binding[referee] = {referrer, SYNC, srcBoundAt, firstTradeAt[referee]}
      emit ReferralSynced(referee, referrer, srcEid, srcBoundAt)
      if firstTradeAt[referee] != 0 && hook != 0:
          hook.onReferrerSynced(referee, referrer, firstTradeAt[referee])
  else:
      emit ReferralSyncSkipped(referee, referrer, binding[referee].referrer, srcEid)
```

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
- 设置按推荐人全局生效，只影响之后的交易；档位变化时有效折扣比例自动 clamp，不改存储的设置值。
- 计算（`P = 毛协议费 = 35% × F`）：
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
- 折扣 12 个月到期后不再生效，折扣金额归国库；推荐返佣继续到 24 个月。24 个月后推荐返佣也停止，国库拿完整 P。
- 每 $1M 被推荐成交额、1% 费率、默认分账：T1 推荐返佣 $500 / 折扣 $0 / 国库 $3,000；T2 $750 / $250 / $2,500；T3 $1,000 / $500 / $2,000；LP 恒 $6,500。推荐人调折扣只改变推荐返佣与折扣之间的分配，国库和 LP 不变。
- 盈亏平衡增量比例 `p* = 总让利 / 35%`：T1 14.3%、T2 28.6%、T3 42.9%。这是增长政策参考，不是档位门槛。

### 4.2 档位

- 30 天 epoch，锚点 `epochStart` 在 hook 激活时设置；`epoch = (now − epochStart) / 30 days`。
- 活跃 = 该被推荐人在本 epoch 内，任一**合格费币种**累计协议费 ≥ A_c；同一 epoch 只计一次；不跨币种求和；一笔 dust 不算。
- 档位按推荐人本链的活跃被推荐人数：`active = max(e == 0 ? 0 : activeCount[referrer][e−1], activeCount[referrer][e])`；T2=15，T3=50；其余 T1。
- `activeCount[referrer][epoch]` 在某个被推荐人本 epoch 首次跨过 A_c 时 +1；`lastActiveEpoch[referee]` 存 `epoch + 1`（0 表示从未计过）防重复，避免 0 与合法 epoch 0 碰撞。
- 档位可升可降：新 epoch 的 `active=0`，`previous` 仍是上一 epoch 的活跃数，所以第一个无活跃 epoch 仍保留原档；再下一个 epoch 两个计数都为 0，按 T1 结算（降档可能直接到 T1）。档位只影响之后的入账，不追溯。
- `e=0` 时上一 epoch 视为 0；`epochStart` 之前不产生活跃。
- 档位按链独立：同一条链的 Registry 只统计本链活跃朋友；跨链同步只搬关系，不搬档位、活跃数或推荐人设置。推荐人可能在 A 链 T3、B 链 T1；B 链的折扣/返佣按 B 链档位。
- 本笔 swap 的推荐返佣/折扣用结算开始时的档位；本笔产生的活跃只影响之后的 swap。跨阈值的那笔不追溯。
- A 的初始值（协议费口径，每 30 天 epoch）：**UUSD 35、UETH 0.02、UBNB 0.05**；按 1% 费率、35% 协议费折算约 $10k / $17k / $8.6k 成交量。其他合格币种必须由 owner 显式设置 A，A=0 视为不参与；PT/POL 永远不设 A。
- 档位只数“本链已绑定、关系在 24 个月返佣期内、本 epoch 达到 A_c”的朋友；被推荐人折扣是否已过 12 个月不影响计数。
- A 只用于活跃判定，不参与返佣金额；推荐返佣金额只由 P、总让利、折扣比例决定。

## 5. 期限

- 推荐人返佣 24 个月（730 天），被推荐人折扣 12 个月（365 天）；两个期限独立检查，起点都是该链**首次公开 swap** 的 `firstTradeAt`，不是绑定时刻。预热期绑定不会提前烧掉期限。
- 期限是合约常量；要改只能升级实现。升级后所有关系的到期都按 `firstTradeAt + 新常量` 计算（包括已有关系），必须公告；不设 owner 可改期限的 setter，避免日常操作改已有承诺。
- 延长只向前：升级后仍有效的关系统一延长；已过期但 `firstTradeAt + 新期限 > now` 的关系恢复；过去的空档不补 pending、不补 `RefereeActive`、不补 `activeCount`/档位。没有逐关系循环、无迁移、无 cache 刷新；操作 = 一次部署 + 一次 `upgradeToAndCall` + 公告。返佣和折扣是两个独立期限，可以只延一个。
- 计时只由 `firstTradeAt` 决定，后续交易不重置、不延长。
- 到期后：推荐人不再累计新返佣、不再计活跃、不再算档位；已入账 pending 仍可领取。被推荐人折扣到期后该笔恢复全价；折扣金额归国库；推荐返佣继续到 24 个月。
- 首笔公开 swap 若落在 PT/POL（不合格池），`firstTradeAt` 照常写入，计时照常开始，但该笔没有推荐返佣/折扣/活跃；这是刻意选择——推荐窗口从用户第一次使用产品开始，不从第一次合格费开始。
- 同步在交易后到达时，绑定沿用目标链已有的 `firstTradeAt`；源链 `firstTradeAt` 不参与目标链期限。目标链还没交易时，同步后在目标链首笔起算 24/12。这是按链独立；如果要源时钟封顶，另行定义。
- hook 侧只存 `firstTradeAt`（起始时间），过期时间由 Registry 用当前期限实时算；hook 不存过期时间，也不拿过期时间当硬门，这样期限升级对已有关系同样生效。

## 6. 返佣币种与资格

- 只有协议费币种为 uAsset 族（UUSD/UETH/UBNB 等）且 Registry 配置了 A>0 的 swap 参与返佣/折扣/活跃。
- 合格判定 = hook 的 `supportedProtocolFeeCurrencies[currency]` 为 true，且 Registry `activityThreshold[currency] > 0`。PT/POL 两侧都不是 uAsset，A 不设置，经济效果为零。
- 协议费币种由 hook 的 `_resolveSwapFeeContext` 决定：输入已注册 → 输入；否则输出已注册 → 输出；两者都未注册 → 输入（`Memeverse/src/swap/MemeverseSwapFeeBase.sol:89-100`）；返佣和折扣都用该币种。
- 不合格币种的 swap：绑定/首笔时钟照常，但不产生推荐返佣、不产生折扣、不计活跃；国库拿完整协议费。
- 目标部署策略：逐链把 uAsset 注册为协议费币种，并同步设置 Registry 的 A。三个测试链实测 `supportedProtocolFeeCurrencies` 目前为空；部署脚本必须补注册并逐链复核，否则实际会按输入币计（含 memecoin），与目标不符。
- 前端待领只按 Registry 的实际 pending 币种列出，不写死 `UAsset.*` 白名单。

## 7. 跨链同步

### 7.1 架构

- Registry 从第一天继承仓库现成的 `OutrunOAppUpgradeable`（UUPS + LayerZero OApp，命名空间存储；先例：`MemeverseRegistrarOmnichainUpgradeable`）。
- `endpoint` 是 implementation 的 immutable；每个目标链一个 Registry 代理；`setPeer(eid, peerProxy)` 由 owner 配置。**peer 就是同步开关**：没 peer 时 `_lzSend` / 入站 `lzReceive` 都 `NoPeer`；配了才可懒同步。
- 绑定/外部 registrar 调用不发任何消息；没有 eager sync，没有 claim 时跨链费。开通同步的成本只有配置和触发。
- 同步是 lazy push：源链 `requestSync(referee, dstEid)` payable；调用者付 gas + LZ fee；目标链 `_lzReceive` 写入或 skip。swap/hook 路径永不发消息。
- 触发方：首发不做 keeper，由推荐人在前端自己触发。`requestSync` 合约层 permissionless（消息内容只能是源链已有绑定，调用者改不了事实），前端只给推荐人展示自己的朋友；之后要加 keeper/batch 不需要改合约。
- 前端流程（推荐人）：
  1. 在源链列出自己是 referrer 的朋友（索引器/事件）。
  2. 对每个目标链，先 `eth_call` 目标链 `bindingOf(referee)` 和 `referrerExpiresAt`：`referrer != 0` → 显示“已在目标链绑定”（即使已过期，sync 也不会覆盖），不发交易；`referrer == 0 && firstTradeAt > 0 && now >= referrerExpiresAt` → 显示“已过期/零返佣”，默认不勾选但允许显式确认；其余继续。
  3. 目标链可同步 → 显示“同步”，调源链 `quoteSync(referee, dstEid)` 报价，推荐人签 `requestSync` 并支付 LZ fee。
  4. 轮询目标链 `referrerOf` / 事件确认结果；若竞态导致 skip，费用已花，UI 明确提示“目标链刚被绑定，本次未写入”。
- 预检是 UX 优化，不是安全保证；真正的保证在目标链 `_lzReceive` 的 guard。
- 跨链费由推荐人（或未来的 keeper/活动方）支付；目标链用户交易时不付任何跨链费。同步费用与目标链用户无关。

### 7.2 冲突规则

**同步只写空槽；永不覆盖任何已有绑定。** 本地绑定（registrar/hook 首笔）优先于同步；同步是 fallback。

- A 链 X、B 链 Y，两个推荐者都发起同步：X 的 A→B 看到 B 已有 Y，skip；Y 的 B→A 看到 A 已有 X，skip。两边都不变，各保留自己的推荐者；不会来回覆盖或死循环。
- 第三条未绑定链 C，两个推荐者同时同步：先落地的消息绑定 C；后到的 skip。赢家由 LZ 送达顺序决定，不由源链绑定时间决定。若要“源链更早绑定者赢”，消息带 `srcBoundAt`，目标链在“现有绑定也是 SYNC 且未交易”时允许更早者覆盖——这是全局仲裁，增加覆盖路径和争议；v1 不做，`srcBoundAt` 仍放进事件供审计。
- 本地 registrar 与同步抢同一条链：同步先到，C 链写 SYNC；用户在 C 链通过 registrar 用另一个 referrer，本地 registrar 在 `firstTradeAt=0` 时可以覆盖 SYNC，本地选择赢；之后同步再 skip。若本地绑定先到，同步 skip。
- 同一 referrer：幂等 skip，不写，发 `ReferralSyncSkipped`。
- 交易后同步：目标链无绑定但 `firstTradeAt>0` 时允许写 SYNC；只影响未来 swap，不追溯已发生的交易；期限仍从原 `firstTradeAt` 算。
- 目标链已有绑定（LOCAL 或 SYNC）：同步永远 skip；这是防抢客规则——否则任何推荐者都能同步过去抢走本地关系，两个推荐者可以互相覆盖。
- 同步不携带档位/设置/A：目标链按自己的活跃和推荐人设置结算；推荐人可能在目标链是 T1。
- skip 发事件，不 revert；revert 会让 LZ 重试，而绑定不会消失。消息格式错误才 revert。

### 7.3 消息与安全

- 消息：`abi.encode(version, referee, referrer, srcBoundAt)`；`version=1`；目标链只接受配置了 peer 的源 chain。
- 源链 `requestSync` 检查 `referrerOf[referee] != 0`；目标链再检查 `referrer != 0`、`referrer != referee`。
- 目标链鉴权：`msg.sender == endpoint` + `peers[origin.srcEid] == origin.sender`（OApp 基座已实现）；不把 LayerZero endpoint 加进 registrar 白名单。
- 同步写入不走 registrar 路径，不需要额外白名单条目；registrar 白名单只给本地写入者（外部活动合约等）。
- 不做转发器/adapter：Registry 自身是 OApp 最便宜；转发器会多一个合约、一次外部调用、一个 registrar slot 和一个信任边界。
- 消息失败由 LZ 重试；目标链 `lzReceive` 因 hook 通知失败而 revert 时，消息保持可重试，owner 修复 hook 后可重放。
- 同步的目标链 hook 通知：目标链 `firstTradeAt>0` 且 hook 已设置时，Registry 调 `hook.onReferrerSynced(referee, referrer, firstTradeAt)` 更新 hook 本地 cache（只传起始时间，不传过期时间）；未交易则不通知，首笔 swap 会读 Registry。
- peer 地址是 Registry 代理地址，不是 implementation；升级 Registry 不改变 peer。

## 8. 状态机

### 8.1 绑定

见 §3.2。终态：`LOCAL`（不可再改）、`SYNC`（交易前可被本地覆盖，交易后固定）、`TRADED_UNBOUND`（只能被 sync 写成 `SYNC`）。到期不是绑定状态，只停止经济效果。

### 8.2 档位

| 状态 | 条件 | 转移 |
|---|---|---|
| T1 | active < 15 | 本 epoch 活跃跨过 15 → T2；上一 epoch 保留 |
| T2 | 15 ≤ active < 50 | 跨过 50 → T3；活跃不足时按 max(current, previous) 降档；两个计数都为 0 → T1 |
| T3 | active ≥ 50 | 连续一个 epoch 无活跃后，下一个 epoch 按 max 结果降档；两个计数都为 0 时直接到 T1 |

档位不是存储的判别联合，而是由 `max(activeCount[e], activeCount[e−1])` 实时计算；`lastTier` 只用于事件和 UI 历史。这样不需要在 epoch 边界跑批量任务。

### 8.3 同步

链上不存“待同步”状态；只有源链 `requestSync` 事件和目标链 `ReferralSynced` / `ReferralSyncSkipped` 事件。前端状态：`idle → checking → quoting → pending → applied/skipped/failed`；`pending` 是 LZ 在途，轮询目标链。

## 9. 事件与视图

### 9.1 Registry 事件

| 事件 | 参数 | 时机 |
|---|---|---|
| `ReferralBound` | referee, referrer, source, boundAt | registrar/首笔绑定 |
| `ReferralRebound` | referee, oldReferrer, newReferrer, source | 交易前本地覆盖 SYNC |
| `ReferralSynced` | referee, referrer, srcEid, srcBoundAt | 目标链写入 SYNC |
| `ReferralSyncSkipped` | referee, incomingReferrer, existingReferrer, srcEid | 目标链已有绑定 |
| `ReferralSyncRequested` | referee, referrer, dstEid, guid, fee | 源链发起同步 |
| `RefereeFirstTrade` | referee, referrer, firstTradeAt | 该链首次公开 swap（含零费/PT-POL；referrer 可为 0） |
| `ReferralRebateAccrued` | referee, referrer, currency, amount | 每笔返佣入 pending（带 referee） |
| `ReferralRebateClaimed` | referrer, currency, recipient, amount | 领取 |
| `RefereeDiscountApplied` | referee, referrer, currency, amount, tier | 每笔即时折扣 |
| `RefereeActive` | referee, referrer, epoch | 本 epoch 首次达到 A |
| `ReferrerTierChanged` | referrer, oldTier, newTier, epoch | 档位变化 |
| `ReferrerSplitUpdated` | referrer, oldDiscountBps, newDiscountBps | 推荐人改折扣比例 |
| `ActivityThresholdUpdated` | currency, oldThreshold, newThreshold | owner 改 A |
| `RegistrarUpdated` | registrar, allowed | owner 改白名单 |
| `HookUpdated` | hook | owner 设置 hook |
| `EpochStarted` | epochStart | hook 激活时 |

OApp 自带 `PeerSet` / `DelegateSet` 等事件保留。

### 9.2 视图

- `referrerOf(referee)`、`bindingOf(referee)`（referrer, source, boundAt, firstTradeAt）、`hasTraded(referee)`。
- `referrerTier(referrer)`（按当前 epoch 实时计算）、`activeCount(referrer, epoch)`、`referralSettings(referrer)`、`activityThreshold(currency)`。
- `previewReferral(referee, currency, P)`（返回 tier、推荐返佣、折扣、eligible；仅 `firstTradeAt > 0` 的 Lens 报价用，`firstTradeAt == 0` 返回 0）、`previewFirstSwap(referee, referrerAddress, currency, P)`（仅 `firstTradeAt == 0` 的首笔报价用；处理 unbound/LOCAL/SYNC/推荐人地址覆盖/无地址；已交易返回 0）。
- `pendingRebate(referrer, currency)`、`referrerExpiresAt(referee)`、`discountExpiresAt(referee)`。
- `hook()`、`isRegistrar(address)`、`epochStart()`、`peers(eid)`、`quoteSync(referee, dstEid)`。
- hook 侧：`referralRegistry()`、`referralCacheOf(principal)`；旧 `pendingRebateOf` / `referrerRebateBps` 删除。

### 9.3 索引器/子图

- Friends 表按 `ReferralBound` / `ReferralRebound` / `ReferralSynced` 重建；每链独立。
- 收益按 `ReferralRebateAccrued` + `ReferralRebateClaimed`；被推荐人折扣按 `RefereeDiscountApplied`；对账用 `ProtocolFeeCollected`（treasury 实收）+ 两个 Registry 事件。
- 同步状态按 `ReferralSyncRequested` + `ReferralSynced` / `ReferralSyncSkipped`，带 `guid` 关联。
- 档位历史按 `ReferrerTierChanged`；活跃按 `RefereeActive`。
- 旧 `ReferrerRebateBpsUpdated`、旧签名的 `ReferralRebateAccrued`、旧 `ReferralRebateClaimed`（hook 版）不再存在。

## 10. 前端规则（合约完成后做）

- 生成推荐链接：连接钱包在该链 Registry `hasTraded == true` 才生成；外部活动页的链接规则由活动方自己定义（预热期没有交易）。
- 落地页：`ref == 当前钱包` 忽略并提示；不写本地存储。
- 每链独立：`?ref=` 全链通用，但绑定、档位、pending、领取都按链展示。
- 推荐人页：我的推荐人、绑定时间、档位、活跃朋友数、pending、领取、折扣设置、按目标链的同步入口。
- 被推荐人页：referred by X、折扣到期时间、当前折扣；不显示可领取（折扣是即时减免）。
- 同步页：先查目标链 `bindingOf` 和 `referrerExpiresAt`；`referrer != 0` 显示已绑定（即使已过期，sync 也不会覆盖）；`referrer == 0 && firstTradeAt > 0 && now >= referrerExpiresAt` 显示“已过期/零返佣”并要求显式确认（默认不勾选）；其余显示同步按钮。展示 `quoteSync` 的 LZ fee、目标链档位、剩余返佣/折扣窗口、预计返佣；轮询结果；竞态 skip 的提示。
- 页面 briefs / state-catalog / glossary 在实现前端时同步更新；本轮不改。

## 11. 安全与风险

- 自推荐：合约只挡 `referrer == referee`；第二钱包自绑无法用地址规则根除。A=35 UUSD/epoch 使 T2 需 15 个每月各自产生 35 协议费的朋友（约 $150k/月成交量），T3 需 50 个（约 $500k/月成交量）。无金额上限，成本由总让利和 24 个月约束。
- 外部 registrar 是白名单：registrar 被攻破/参数校验不严可批量乱绑；活动合约由活动方审计、校验链接参数、每地址限领。Registry 的白名单和事件是审计面。
- 首笔绑定由用户签的 swap 授权；恶意前端可以在用户首笔塞自己的地址，但用户选择了该前端；这是首触获客的固有取舍。第三方用 hook 部署回调代币池不在本服务威胁模型；本服务池只支持标准代币。
- 同步永不覆盖本地绑定，防抢客；本地覆盖 SYNC 只允许交易前，由 registrar/hook 触发，防止 keeper 抢跑用户本地选择。
- 同步预检与落地之间有竞态；最坏结果是推荐人白付 LZ fee，目标链 skip；不产生错误绑定。
- 领取：Registry 先清零 pending 再调 hook 转账；hook `payRebate` 只接受 Registry；token 转账失败整体回滚；`nonReentrant` + CEI。
- hook custody：结算时 `rebateCustody[currency] += 推荐返佣金额`；`payRebate` 时 `-= amount`；不变量 `rebateCustody[currency] == Σ pendingRebate[*][currency]`。LP fee 与返佣 custody 分账，claim 不能动 LP fee；`payRebate` 用 `nonReentrant` + CEI。
- 升级：Registry UUPS 的 `_authorizeUpgrade` 校验新实现 endpoint 不变；存储命名空间；hook 的 `referralRegistry` 存 hook proxy storage（`initialize` 一次性写入），升级自动保留，不用 immutable。
- 部署：uAsset 协议费币种注册是硬依赖；注册会改变收费腿，必须 fork 测四条路径。
- 治理：owner 可改 registrar、A、peer、升级；hook 是一次性设置（`setHook` 后只能通过升级 Registry 修正）；不可改期限/档位/C（常量）；owner 是明示信任假设，用多签和事件披露。
- 不做 pause；发现问题靠升级/registrar 移除/停止前端，不靠暂停开关。

## 12. 实现前外部输入

- 其他合格币种的 A：owner 在注册时显式设置；UUSD 35、UETH 0.02、UBNB 0.05 已定。
- 外部 registrar 地址/接口：由活动方提供；本设计只定义 `bindReferral` 与白名单，不实现活动合约。
- LayerZero endpoint / EID / peer / DVN / executor 配置：按链部署输入。
- 协议费币种注册：三链把 uAsset 族注册进 hook；部署脚本当前缺失，必须补并复核。
- 前端：推荐页、claim 页、同步页在合约完成后实现；本轮只做合约与文档。
