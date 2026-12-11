# 推荐返佣合约实现计划（Memeverse）

执行仓库：`~/Web3Project/Memeverse`。本文件和 `referral-design.md` 是 Dapp 仓库里的工作设计/计划稿（临时，不是 spec；后面可删除）。合约真源是 Memeverse 仓库的 spec：本任务先写 `docs/spec/referral/README.md` 并在 `docs/spec/README.md` §2 登记，spec review 通过后再写代码。前端不在本计划范围内，合约完成并通过验收后再做。

## 0. 执行前

按 Memeverse 控制文件顺序读：

1. `AGENTS.md`
2. `.harness/policy.json`
3. `.harness/runtime/main-session-contract.md`
4. `src/AGENTS.md`、`test/AGENTS.md`、`script/AGENTS.md`（按改动范围）
5. `.harness/runtime/editing-conventions.md`

然后：

- 先列 planned files，跑 `bash script/harness/gate.sh --classify-only --planned-files <...>`；按 gate 输出的 orchestration/writer/review/verifier 流程执行。
- 本地验证用 `npm run gate:fast`；交付前按 policy 要求用 `npm run gate:full`（Solidity 改动带 `CHANGE_CLASSIFIER_DIFF_FILE` 或 `GATE_DIFF_BASE`）。
- 不在代码/测试/非审计文档里写审计或 review 的 finding ID；不在 Solidity 注释/字符串里引用产品文档路径；Memeverse 文档按 `File.sol::function` 引用，不写行号。
- 先写 Memeverse spec：`docs/spec/referral/README.md`（canonical home）+ `docs/spec/README.md` §2 登记 + 现有 `docs/` 边界更新（见 §13）；spec review 通过后才进入代码。
- 代码 review 时以 Memeverse spec 为 checklist，逐项确认代码与 spec 对齐；使用仓库的 spec-reviewer / `spec-to-code-compliance`；spec 不引用 Dapp 工作稿路径。
- spec 不是不可错的：实现、测试或 review 发现 spec 与合约行为、约束或可实现性冲突时，先停下来，把证据和修正写进 Memeverse spec，过 spec review，再改代码；禁止在代码里静默偏离 spec，禁止让代码成为事实上的 spec 而不回写。若 spec 修正涉及经济模型、资金流、权限、升级、外部合约或验收阈值，按 Memeverse/AGENTS.md 升级给用户拍板，不本地决定。
- 本计划是“全新代码/全新部署”：不保留旧字段、旧 API、旧事件、旧存储布局、迁移或 deprecated 路径。

## 1. 目标、边界与不变量

### 1.1 目标

- 新增独立的 `MemeverseReferralRegistry`（UUPS + LayerZero OApp），承载绑定、档位、返佣账本、领取和懒同步。
- hook 只负责 swap 结算：首笔绑定入口、向 Registry 取推荐返佣/折扣、折扣减免、返佣 custody、`payRebate`、本地 cache。
- 外部 registrar（活动方合约）作为白名单调用 `bindReferral`；不开放用户钱包随意绑定；本计划不实现活动合约。
- 同步从第一天是 OApp；首发不做 eager、不做 keeper、不在 swap 路径发消息；推荐人在前端预检目标链后自己触发。

### 1.2 边界

- 只改合约、部署脚本、合约文档与测试；不改 Dapp 前端。
- 不引入链下映射服务、keeper（合约支持未来加，不实现）、预言机、转发器/adapter。
- 不做 pause；不做按笔覆盖；不做按币种分别绑定。
- 外部 registrar/活动合约不在本计划实现范围；Registry 只提供 registrar 接口和白名单。

### 1.3 不变量

- LP 份额恒为 `0.65F`；推荐经济只从 `P = 0.35F` 切。
- 同币种：`国库 + 推荐返佣金额 + 折扣金额 = P`；`推荐返佣金额 + 折扣金额 ≤ P`；舍入差进国库。
- LOCAL 绑定或交易后不可改；SYNC 在 `firstTradeAt == 0` 可被 registrar/hook 首笔覆盖；sync 永不覆盖任何已有绑定。
- `referrer != referee`；`referrer != 0`。
- 活跃每 epoch 每个 referee 最多计一次；档位 = `max(activeCount[e], activeCount[e−1])`。
- 两个期限独立：返佣 730 天、折扣 365 天，起点都是 `firstTradeAt`。
- 折扣到期后折扣金额归国库，推荐返佣继续到 730 天；730 天后两者都停，pending 仍可领。
- PT/POL 与 A=0 的币种不产生推荐返佣/折扣/活跃。
- preview == execution（含首笔推荐人地址场景）。
- 跨链同步不在 swap 路径；trader 不为同步付 gas。
- `rebateCustody[currency] == Σ pendingRebate[*][currency]`（按币种）；LP fee 与返佣 custody 分账，claim 不能动 LP fee。
- Registry 升级不丢关系；hook 升级不丢 cache/Registry 地址。

## 2. 合约拓扑与信任边界

| 合约 | 职责 |
|---|---|
| `MemeverseReferralRegistryUpgradeable` | 关系、source、firstTradeAt、档位/activeCount、pending、领取、A、registrar、hook、OApp peer、同步 |
| `MemeverseUniswapHookUpgradeable` + `SwapFacet` | 首笔入口、cache、向 Registry 取推荐返佣/折扣、费拆分、折扣、custody、`payRebate` |
| `MemeverseUniswapHookLens` | 带折扣的报价；`previewReferral` / `previewFirstSwap` |
| 外部 registrar（活动方合约，外部） | 由活动方实现；`bindReferral`；白名单 registrar |

### 2.1 双向调用

- hook → Registry：`onFirstSwap`、`onReferredSwap`（`onlyHook`）。
- Registry → hook：`payRebate`（领取）、`onReferrerSynced`（同步写入后更新 cache）（hook 侧 `onlyRegistry`）。
- Registry → Registry：LayerZero `_lzSend` / `_lzReceive`（peer 鉴权）。
- 外部 registrar → Registry：`bindReferral`（`onlyRegistrar`）。

### 2.2 地址一致性

- hook 的 `referralRegistry` 存 hook proxy storage（`IMemeverseHookStorage`），`initialize` 一次性写入；`SwapFacet` 通过共享 ERC-7201 storage 直接读。不要用 immutable：immutable 只能构造函数赋值，proxy `initialize` 写不了，delegatecall 的 facet 也读不到；升级时 storage 自动保留。
- Registry 在 `setHook` 时校验 `hook.referralRegistry() == address(this)`，一次性写入 `hook` 并设 `epochStart = block.timestamp`。
- peer 使用 Registry 代理地址，不是 implementation。

## 3. 参数与常量

| 名称 | 值 | 位置 |
|---|---|---|
| `PROTOCOL_FEE_SHARE_BPS` | 3500 | 现有 `FeeMath`，不改 |
| 总让利 C（占毛费 F bps） | T1 500、T2 1000、T3 1500 | Registry 常量 |
| 折扣下限（占 F bps） | T1 0、T2 250、T3 500 | Registry 常量 |
| 推荐返佣下限（占 F bps） | T1 0、T2 250、T3 500 | Registry 常量 |
| 折扣比例 | `clamp(discountBps, 折扣下限, 总让利 − 推荐返佣下限)` | 结算时计算 |
| 推荐返佣比例 | `总让利 − 折扣比例` | 结算时计算 |
| 返佣期限 | 730 days | 常量 |
| 折扣期限 | 365 days | 常量 |
| 活跃 epoch | 30 days | 常量 |
| T2 活跃人数 | 15 | 常量 |
| T3 活跃人数 | 50 | 常量 |
| A（UUSD） | 35 × 10^decimals，协议费/epoch | owner setter |
| A（UETH） | 0.02 × 10^18，协议费/epoch | owner setter |
| A（UBNB） | 0.05 × 10^18，协议费/epoch | owner setter |
| 其他币种 A | owner 显式设置；0 = 不参与 | owner setter |
| `MAX_DISCOUNT_BPS` | 1500 | 常量，设置值上限 |

公式（`P` 为该笔毛协议费，`F` 为毛费；`Currency` 为协议费币种）：

```text
折扣比例     = clamp(discountBps, floor_t, C_t − minR_t)
推荐返佣比例 = C_t − 折扣比例
推荐返佣金额 = FullMath.mulDiv(P, 推荐返佣比例, 3500)
折扣金额     = FullMath.mulDiv(P, 折扣比例, 3500)
国库         = P − 推荐返佣金额 − 折扣金额
```

- `discountBps` 默认 0；按推荐人全局、按链独立；只影响之后的交易。
- 金额向下取整；`总让利 ≤ 3500` 保证 `推荐返佣金额 + 折扣金额 ≤ P`。
- `A` 是协议费口径；UUSD/UETH/UBNB 的成交量参考分别约 $10k / $17k / $8.6k（1% 费率、35% 协议费）。
- 档位/期限/总让利/折扣下限/推荐返佣下限/T2/T3 都是常量；要改走 UUPS 升级。A 是 owner setter（新币种需要）。

## 4. 存储

### 4.1 Registry（ERC-7201 命名空间）

```solidity
struct Binding {
    address referrer;      // 0 = 未绑定
    uint8 source;          // 0 none, 1 LOCAL, 2 SYNC
    uint64 boundAt;
    uint64 firstTradeAt;   // 0 = 尚未交易；>0 = hasTraded
}

struct EpochFee {
    uint64 epoch;
    uint256 amount;        // 本 epoch 协议费
}

struct ReferralRegistryStorage {
    mapping(address referee => Binding) binding;
    mapping(address referrer => uint16) referrerDiscountBps;
    mapping(address referrer => uint8) lastTier;
    mapping(address referrer => mapping(uint64 epoch => uint32)) activeCount;
    mapping(address referee => mapping(address currency => EpochFee)) epochFee;
    mapping(address referee => uint64) lastActiveEpoch; // 存 epoch+1；0 = 从未计过
    mapping(address referrer => mapping(address currency => uint256)) pendingRebate;
    mapping(address currency => uint256) activityThreshold;
    mapping(address registrar => bool) isRegistrar;
    address hook;
    uint64 epochStart;
}
```

- `Binding` 打包成 2 个 slot（20+1+8+8=37 bytes）；`firstTradeAt=0` 表示 `hasTraded=false`，不另存 bool。
- 期限由 `firstTradeAt + 730/365 days` 实时计算；不存 `expiresAt`，因为期限是常量。
- `epochFee` 用 epoch 戳 + amount；新 epoch 首次写入时重置。
- `activeCount` 按 epoch 存；只写活跃事件，不按 epoch 批量清零。
- `referrerDiscountBps` 是推荐人设置值；有效值结算时 clamp。
- `lastTier` 只用于事件/UI 历史；有效档位实时计算。
- Registry 的 OApp 存储（endpoint/peer/delegate）由 `OutrunOAppUpgradeable` 自带，命名空间独立。
- 关系一份、币种无关：一条链一个 referrer；币种只影响 A/活跃和返佣币种，不影响绑定。

### 4.2 hook 存储

```solidity
struct ReferralCache {
    address referrer;
    uint64 firstTradeAt;   // 起始时间；过期由 Registry 用当前期限算
    bool resolved;         // 首次公开 swap 已调过 Registry
}
mapping(address principal => ReferralCache) referralCache;
mapping(Currency => uint256) rebateCustody; // hook 已收到的返佣 custody
address referralRegistry;      // initialize 一次性写入；存 storage，不用 immutable
```

- 删除旧 `uint24 referrerRebateBps` 和 `mapping(address => mapping(Currency => uint256)) pendingRebate`。
- 删除 hook 的 `claimRebate`、`pendingRebateOf`、`referrerRebateBps`、`setReferrerRebateBps`、旧 `ReferralRebateAccrued`/`ReferralRebateClaimed` 事件的实现入口。
- 新增 `referralRegistry()`、`referralCacheOf(address)`、`payRebate(Currency,address,uint256)`、`onReferrerSynced(address,address,uint64 firstTradeAt)`。

## 5. Registry 接口与行为

### 5.1 接口

```solidity
function bindReferral(address referee, address referrer) external returns (bool bound); // onlyRegistrar
function onFirstSwap(address referee, address referrerHint)
    external returns (address referrer, uint64 firstTradeAt); // onlyHook
function onReferredSwap(address referee, address currency, uint256 protocolFee)
    external returns (uint256 rebate, uint256 discount); // onlyHook
function claimRebate(address currency, address recipient) external returns (uint256 amount);
function requestSync(address referee, uint32 dstEid) external payable;
function quoteSync(address referee, uint32 dstEid) external view returns (uint256 nativeFee);

function setRegistrar(address registrar, bool allowed) external; // onlyOwner
function setHook(address hook_) external;                        // onlyOwner, 一次性
function setActivityThreshold(address currency, uint256 amount) external; // onlyOwner
function setReferrerDiscountBps(uint16 discountBps) external;    // 推荐人本人
function setPeer(uint32 eid, bytes32 peer) external;             // onlyOwner（OApp）
function setDelegate(address delegate) external;                 // onlyOwner（OApp）

function referrerOf(address referee) external view returns (address);
function bindingOf(address referee) external view returns (Binding memory);
function hasTraded(address referee) external view returns (bool);
function referrerTier(address referrer) external view returns (uint8);
function activeCount(address referrer, uint64 epoch) external view returns (uint32);
function referralSettings(address referrer) external view returns (uint16);
function activityThreshold(address currency) external view returns (uint256);
function pendingRebate(address referrer, address currency) external view returns (uint256);
function referrerExpiresAt(address referee) external view returns (uint64);
function discountExpiresAt(address referee) external view returns (uint64);
function hook() external view returns (address);
function epochStart() external view returns (uint64);
function isRegistrar(address) external view returns (bool);
function previewReferral(address referee, address currency, uint256 protocolFee)
    external view returns (uint8 tier, uint256 rebate, uint256 discount, bool eligible);
function previewFirstSwap(address referee, address referrerHint, address currency, uint256 protocolFee)
    external view returns (uint8 tier, uint256 rebate, uint256 discount, bool eligible);
function peers(uint32 eid) external view returns (bytes32);
```

### 5.2 `bindReferral`

```text
require(msg.sender is registrar)
require(referee != 0 && referrer != 0 && referrer != referee)
if firstTradeAt[referee] != 0: return false
b = binding[referee]
if b.referrer == 0:
    binding[referee] = {referrer, LOCAL, now, 0}; emit ReferralBound; return true
if b.source == SYNC:
    binding[referee] = {referrer, LOCAL, now, 0}; emit ReferralRebound; return true
return false
```

- 已 LOCAL 不改；已交易不绑；外部 registrar 收到 false 仍继续（是否成功由活动方决定）。
- `referee` 必须是用户自己的钱包（EIP-7702 EOA 或用户自己的合约钱包），不能是 registrar/中继/公共合约；`referrer` 是链接地址。`referrerHint` 就是 hookData 前 20 字节里的推荐人地址。
- 不要求 `msg.sender == referee`；registrar 是受信任的。

### 5.3 `onFirstSwap`

```text
require(msg.sender == hook)
if firstTradeAt[referee] != 0: return existing referrer + firstTradeAt  // 防御性
firstTradeAt[referee] = now
if binding[referee].referrer == 0 && valid(referrerAddress):
    binding[referee] = {referrerAddress, LOCAL, now, now}; emit ReferralBound
else if binding[referee].source == SYNC && valid(referrerAddress) && referrerAddress != binding[referee].referrer:
    binding[referee] = {referrerAddress, LOCAL, now, now}; emit ReferralRebound
// 已 LOCAL / 推荐人地址无效：不改
emit RefereeFirstTrade(referee, binding[referee].referrer, now)
return binding[referee].referrer, now
```

- `valid(referrerAddress) = referrerAddress != 0 && referrerAddress != referee`。
- 首笔可能是零协议费或 PT/POL；绑定和时钟照常，经济效果由 `onReferredSwap` 判定。
- 本函数不做推荐返佣/折扣；统一走 `onReferredSwap`，让首笔和后续走同一结算路径。

### 5.4 `onReferredSwap`

```text
require(msg.sender == hook)
if firstTradeAt[referee] == 0: return (0, 0)
referrer = binding[referee].referrer
if referrer == 0: return (0, 0)
if activityThreshold[currency] == 0: return (0, 0)  // 不合格币种

nowTs = block.timestamp
referrerActive = nowTs < firstTradeAt + 730d
discountActive = nowTs < firstTradeAt + 365d
if !referrerActive: return (0, 0)

require(nowTs >= epochStart)
e = (nowTs − epochStart) / 30d
prev = (e == 0) ? 0 : activeCount[referrer][e−1]
active = max(prev, activeCount[referrer][e])
tier = countTier(active)
if tier != lastTier[referrer]: lastTier = tier; emit ReferrerTierChanged

C = carveBps(tier); floor = floorBps(tier); minR = referrerMinBps(tier)
discountBps = clamp(referrerDiscountBps[referrer], floor, C − minR)
rebateBps = C − discountBps
rebateAmount = mulDiv(protocolFee, rebateBps, 3500)
discountAmount = discountActive ? mulDiv(protocolFee, discountBps, 3500) : 0

pendingRebate[referrer][currency] += rebateAmount
if rebateAmount > 0: emit ReferralRebateAccrued(referee, referrer, currency, rebateAmount)

// 活跃：只在返佣期内计，折扣到期不影响
ef = epochFee[referee][currency]
if ef.epoch != e: ef.epoch = e; ef.amount = 0
ef.amount += protocolFee
if ef.amount >= activityThreshold[currency] && lastActiveEpoch[referee] != e + 1:
    lastActiveEpoch[referee] = e + 1
    activeCount[referrer][e] += 1
    emit RefereeActive(referee, referrer, e)
    newTier = countTier(max(prev, activeCount[referrer][e]))
    if newTier != tier:
        lastTier[referrer] = newTier
        emit ReferrerTierChanged(referrer, tier, newTier, e)  // 下一笔生效

if discountAmount > 0: emit RefereeDiscountApplied(referee, referrer, currency, discountAmount, tier)
return (rebateAmount, discountAmount)
```

- 本笔推荐返佣/折扣用 `tier`（结算开始时）；本笔活跃只影响下一笔。
- 推荐返佣在 `referrerActive` 内都累计，即使 `rebateAmount == 0`（T1 推荐人设折扣=5）也计活跃；档位不被推荐返佣卡住。
- 折扣到期（365 天）后 `discountAmount=0`，推荐返佣继续到 730 天；折扣金额归国库。
- 730 天后不做任何记账。
- 合格币种由 A>0 判定；PT/POL A=0。

### 5.5 `claimRebate`

```text
amount = pendingRebate[msg.sender][currency]
if amount == 0: return 0
pendingRebate[msg.sender][currency] = 0           // CEI
require(hook != 0)
hook.payRebate(currency, recipient, amount)       // hook 从 custody 转账
emit ReferralRebateClaimed(msg.sender, currency, recipient, amount)
return amount
```

- `recipient != 0`；`nonReentrant`；Registry 先清零，失败整体回滚。
- hook `payRebate` 只接受 `msg.sender == referralRegistry`；检查 `rebateCustody[currency] >= amount`；先 `rebateCustody[currency] -= amount`，再 `currency.transferWithGuard(recipient, amount)`；`nonReentrant`。
- 不变量 `rebateCustody[currency] == Σ pendingRebate[*][currency]`；LP fee 与返佣 custody 分账，claim 不能用 LP fee 垫付。

### 5.6 同步

```text
requestSync(referee, dstEid) payable:
    require(referrerOf[referee] != 0)
    peer = peers[dstEid]; require(peer != 0)
    message = abi.encode(uint8(1), referee, referrer, boundAt)
    fee = endpoint.quote(...)
    require(msg.value >= fee.nativeFee)
    receipt = _lzSend(dstEid, message, options, fee, msg.sender)
    emit ReferralSyncRequested(referee, referrer, dstEid, receipt.guid, fee.nativeFee)

_lzReceive(origin, guid, message, ...):
    // OApp 基座已校验 endpoint + peer
    (version, referee, referrer, srcBoundAt) = abi.decode(...)
    require(version == 1)
    require(referee != 0 && referrer != 0 && referrer != referee)
    if binding[referee].referrer == 0:
        binding[referee] = {referrer, SYNC, srcBoundAt, firstTradeAt[referee]}
        emit ReferralSynced(referee, referrer, origin.srcEid, srcBoundAt)
        if firstTradeAt[referee] != 0 && hook != 0:
            hook.onReferrerSynced(referee, referrer, firstTradeAt[referee])
    else:
        emit ReferralSyncSkipped(referee, referrer, binding[referee].referrer, origin.srcEid)
```

- 目标链已有任何绑定 → skip，不 revert。
- 本地 registrar 在 `firstTradeAt=0` 时可覆盖 SYNC；hook 首笔推荐人地址同规则。
- 交易后 sync 只影响未来 swap；目标链期限仍从目标链 `firstTradeAt` 算，源链 `firstTradeAt` 不参与。目标链未交易时，同步后从目标链首笔起算 24/12。
- `quoteSync` 与 `requestSync` 使用同一 options/gas 常量。

### 5.7 视图与设置

- `previewReferral` / `previewFirstSwap` 复用 `onReferredSwap` 纯计算部分，不写状态；`previewReferral` 仅适用于 `firstTradeAt > 0`，`firstTradeAt == 0` 直接返回 0；`previewFirstSwap` 仅在 `firstTradeAt == 0` 时用推荐人地址（`referrerHint`）模拟 `onFirstSwap`（unbound / LOCAL / SYNC / 地址覆盖 / 无地址），按 `firstTradeAt=now` 计算完整 730/365，`firstTradeAt != 0` 直接返回 0。
- `referrerTier` 实时按当前 epoch 计算；`lastTier` 只做历史。
- `setReferrerDiscountBps`：`discountBps <= MAX_DISCOUNT_BPS`；只影响之后；emit `ReferrerSplitUpdated`。
- `setActivityThreshold`：currency != 0；amount=0 表示停用；emit。
- `setRegistrar`：owner；emit。
- `setHook`：`hook == 0`；`hook.referralRegistry() == address(this)`；设 `epochStart`（若为 0）；emit `HookUpdated`/`EpochStarted`。
- `setPeer`/`setDelegate`：OApp 基座；owner；peer 用代理地址 bytes32。

### 5.8 错误

`NotRegistrar`、`NotHook`、`NotRegistry`、`InvalidReferrer`、`SelfReferral`、`AlreadyBound`（仅内部/设置用；bind 返回 false 不 revert）、`NotBound`、`HasTraded`、`HookAlreadySet`、`HookMismatch`、`InvalidThreshold`、`InvalidDiscount`、`InvalidRecipient`、`InvalidDestination`、`NoPeer`（OApp 自带）、`InsufficientFee`、`NothingToClaim`、`InvalidMessageVersion`、`ZeroAddress`。

## 6. hook 集成

### 6.1 首笔与 cache

- hook 在 `SwapFacet.beforeSwapLogic` 里解析 principal；若 `referralCache[principal].resolved == false`：
  - 调 `Registry.onFirstSwap(principal, referrerAddress)`；写入 cache（referrer、firstTradeAt、resolved=true）。
  - 同一笔首笔随后在结算 helper 里调 `onReferredSwap`（此时 firstTradeAt 已写），首笔也有推荐返佣/折扣；无论 P 是否为 0、无论池是否合格，都调用。
- 后续 swap：
  - `referrer == 0` → 不调 Registry，P 全额进国库。
  - `referrer != 0` → 调 `Registry.onReferredSwap(principal, currency, P)`，拿推荐返佣金额/折扣金额；不要用 `now >= referrerExpiresAt` 跳过，Registry 按 `firstTradeAt + 当前期限` 自己返回 0，期限升级对已有关系生效。
- `onFirstSwap` 的推荐人地址来自 `hookData` 前 20 字节；首笔之后该字段忽略，不 revert；其余 hookData 不变。
- preorder settlement 不调 `onFirstSwap`、不写 `firstTradeAt`、不参与返佣；公开 swap 才写。
- `onReferrerSynced`：`onlyRegistry`；写 cache（referrer、firstTradeAt、resolved=true）；用于交易后同步到达。
- `payRebate`：`onlyRegistry`；检查/扣减 `rebateCustody[currency]`；`Currency.transferWithGuard`；`nonReentrant`；不发 swap 路径。

### 6.2 结算

- 在现有 `_resolveSwapFeeContext` 得到毛协议费 P 和费币种后，调用 Registry 拿推荐返佣金额/折扣金额。
- 所有四条路径共用同一个 helper（建议 `_settleReferralFee(principal, currency, P)`），只调用一次：
  - `protocolFeeCollected = P − 折扣金额`（trader 应付减少折扣金额）；
  - `国库 = P − 折扣金额 − 推荐返佣金额`；
  - 推荐返佣金额留在 hook custody（与 LP fee 合并 take 的路径：`poolManager.take(currency, address(this), lpFee + 推荐返佣金额)`；独立路径：单独 take 推荐返佣金额）；同时 `rebateCustody[currency] += 推荐返佣金额`；
  - 折扣金额不向交易者收、不转账、不进 pending；交易者少付；
  - Registry 已在 `onReferredSwap` 里记 pending/活跃；hook 不再写 pending、不再发旧事件；
  - `ProtocolFeeCollected.amount` = 国库实收；
  - `RefereeDiscountApplied` / `ReferralRebateAccrued` 由 Registry 发；
  - CEI：Registry 记账（effect）→ 国库 take → custody take → `ProtocolFeeCollected`。
- `推荐返佣金额 + 折扣金额 ≤ P` 由总让利上限保证；hook 侧加防御检查，超了 revert。
- `claimRebate` 从 hook 移到 Registry；hook 保留 custody、`rebateCustody` 和 `payRebate`。
- 旧 `referrerRebateBps`/`pendingRebate` 字段与 `setReferrerRebateBps`、`claimRebate`、`pendingRebateOf`、`referrerRebateBps` 视图全部删除；这是全新部署。

### 6.3 四条路径

1. exact-in，协议费在输入侧
2. exact-in，协议费在输出侧
3. exact-out，协议费在输入侧
4. exact-out，协议费在输出侧

每条路径都要求：

- LP fee 不变；
- trader 应付 = `F − 折扣金额`；
- 国库 = `P − 推荐返佣金额 − 折扣金额`；
- 推荐返佣金额进 custody / Registry pending；
- 折扣金额不转账、不进 pending；
- preview == execution；
- 任一步失败原子回滚。

改动点：`src/swap/libraries/OrdinarySwapMath.sol`（FeeSplit/SettlementPlan/finalize 增加 discount）、`src/swap/SwapFacet.sol`（`_collectKnownInputFees`、`_settleProtocolFee`、`_collectProtocolFee`、beforeSwap merge）、`src/swap/MemeverseUniswapHookLens.sol`、`src/swap/MemeverseSwapFeeBase.sol`（资格 helper）。

### 6.4 其他路径

- `MemeverseSwapRouter`：透传 hookData；首笔推荐人地址由 hook 解；不改。
- `SettlementFacet`：preorder 不携带 referrer、不写 firstTradeAt、不返佣；共享 math 改后回归。
- `DynamicFeeFacet`：不改。
- `MemeverseYTFlashSwapRouter`：PT/POL 普通池；首笔照常写 firstTradeAt/缓存，但无推荐返佣/折扣/活跃；回归。
- `MemeverseFeePreviewReader`（verse 创世费预览）：不涉及 swap 返佣；不改。

## 7. Lens 与预览

- `MemeverseUniswapHookLens` 的报价必须读 Registry，按 `bindingOf.firstTradeAt` 路由：
  - `firstTradeAt == 0`：`previewFirstSwap(referee, referrerAddress, currency, P)`（处理 unbound / LOCAL / SYNC / 地址覆盖 / 无地址）；
  - `firstTradeAt > 0 && referrer != 0`：`previewReferral(referee, currency, P)`；
  - 其余（已交易未绑定）：推荐返佣/折扣=0。
- 报价的四条路径与执行共用 `OrdinarySwapMath` 的 discount 字段，不能复制费率公式。
- `previewFirstSwap` 在 `firstTradeAt == 0` 时模拟 `onFirstSwap` 的绑定规则（推荐人地址有效、已 LOCAL 忽略、SYNC 覆盖、无地址保持），不写状态，返回 expiry 用 `now+730/365`；`firstTradeAt != 0` 返回 0。
- 首笔推荐人地址的报价 API 需要把该地址传进 Lens；前端以后接。

## 8. OApp / LayerZero

- Registry 继承 `OutrunOAppUpgradeable`（先例：`MemeverseRegistrarOmnichainUpgradeable`）；constructor 传本链 endpoint（immutable，零地址拒绝）；`initialize(owner)` 调 `__Ownable_init` + `__OApp_init`；`_disableInitializers`。
- `_authorizeUpgrade` 校验新实现 endpoint 一致（照 registrar 的 probe 模式）；存储命名空间；owner-only。
- `setPeer(eid, bytes32(uint256(uint160(registryProxy))))`；`setDelegate`；DVN/executor 配置在 endpoint 侧（部署脚本/运维），不在合约。
- `requestSync`/`quoteSync` 用固定 options：`SYNC_RECEIVE_GAS`（建议 150k，实测校准）+ 必要的 native drop；多目标/批量不在 v1。
- 消息版本 1；`_lzReceive` 只做绑定写入/跳过 + hook 通知；malformed 才 revert。
- 首发不设 peer 也能部署；不配 peer = 不同步。外部 registrar 调用不发消息。
- 测试用现有 OApp/LZ mock 脚手架；覆盖 only endpoint、only peer、无 peer、重复消息、skip、hook 未设置、hook 通知 revert 后重试。

## 9. 事件与索引器

Registry 事件：

`ReferralBound(referee, referrer, source, boundAt)`、`ReferralRebound(referee, oldReferrer, newReferrer, source)`、`ReferralSynced(referee, referrer, srcEid, srcBoundAt)`、`ReferralSyncSkipped(referee, incomingReferrer, existingReferrer, srcEid)`、`ReferralSyncRequested(referee, referrer, dstEid, guid, fee)`、`RefereeFirstTrade(referee, referrer, firstTradeAt)`、`ReferralRebateAccrued(referee, referrer, currency, amount)`、`ReferralRebateClaimed(referrer, currency, recipient, amount)`、`RefereeDiscountApplied(referee, referrer, currency, amount, tier)`、`RefereeActive(referee, referrer, epoch)`、`ReferrerTierChanged(referrer, oldTier, newTier, epoch)`、`ReferrerSplitUpdated(referrer, oldDiscountBps, newDiscountBps)`、`ActivityThresholdUpdated(currency, oldThreshold, newThreshold)`、`RegistrarUpdated(registrar, allowed)`、`HookUpdated(hook)`、`EpochStarted(epochStart)`。

- `referrer`/`referee` 都 indexed 的交易事件 topic 数检查；如 gas 紧，按索引器需求取舍，但 Friends 表按 referee 过滤优先保留。
- 旧 `ReferrerRebateBpsUpdated`、旧 `ReferralRebateAccrued`（无 referee）、旧 `ReferralRebateClaimed`（hook 版）不再存在。
- 子图：Friends 按 `ReferralBound`/`ReferralRebound`/`ReferralSynced`；收益按 `ReferralRebateAccrued`/`Claimed`；折扣按 `RefereeDiscountApplied`；档位/活跃按 `ReferrerTierChanged`/`RefereeActive`；同步按 `Requested`+`Synced/Skipped`+`guid`。
- `ProtocolFeeCollected.amount` 仍是国库实收；对账式：`国库 + 推荐返佣金额 + 折扣金额 = P`。

## 10. 逐文件改动

### 10.1 新增

| 文件 | 内容 |
|---|---|
| `src/referral/MemeverseReferralRegistryUpgradeable.sol` | UUPS + OApp Registry；storage、绑定、档位、pending、claim、sync、setters、views |
| `src/referral/interfaces/IMemeverseReferralRegistry.sol` | 接口、事件、错误、Binding/Source 类型 |
| `src/referral/libraries/ReferralMath.sol` | tier/carve/floor/minR/clamp/mulDiv 纯函数；Registry 与测试共用 |
| `test/referral/...` | Registry、tier、split、claim、sync、preview 测试 |
| `test/referral/ReferralOApp.t.sol` | OApp 消息、peer、skip、hook 通知 |
| `test/mocks/ReferralRegistrarMock.sol` | 模拟外部 registrar |
| `test/mocks/ReferralHookMock.sol` | 模拟 hook 双向调用（按需） |

### 10.2 修改

| 文件 | 改动 |
|---|---|
| `src/swap/interfaces/IMemeverseHookStorage.sol` | 删 `referrerRebateBps`/`pendingRebate`；加 `referralRegistry`、`referralCache`、`rebateCustody` |
| `src/swap/interfaces/IMemeverseUniswapHook.sol` | 删旧 referral 视图/setter；加 `referralRegistry`、`referralCacheOf`、`payRebate`、`onReferrerSynced` |
| `src/swap/MemeverseUniswapHookUpgradeable.sol` | initialize 加 Registry（存 hook storage，不 immutable）；删旧 claim/view/setter；加 `payRebate`/`onReferrerSynced`/`referralRegistry` |
| `src/swap/SwapFacet.sol` | cache/首笔/`onFirstSwap`/`onReferredSwap`；折扣；删旧 rebate 记账/事件；结算改造 |
| `src/swap/libraries/OrdinarySwapMath.sol` | discount 字段；四条路径；舍入/守恒 |
| `src/swap/MemeverseUniswapHookLens.sol` | quote 增加 `referrerHint` 参数；`previewReferral`/`previewFirstSwap`；已交易推荐人地址返回 0；折扣报价 |
| `src/swap/interfaces/IMemeverseUniswapHookLens.sol` | quote 接口加 `referrerHint`；`previewFirstSwap` 的 `firstTradeAt != 0 → 0` 语义 |
| `src/swap/MemeverseSwapFeeBase.sol` | 资格 helper（A + 协议费币种） |
| `src/swap/SettlementFacet.sol` | 确认 preorder 不写 firstTradeAt/不返佣；回归 |
| `src/swap/MemeverseSwapRouter.sol` | 不改（hookData 透传）；确认 YT flash referrer |
| `src/swap/DynamicFeeFacet.sol` | 不改 |
| `script/**` | Registry/hook 部署；registrar/A/peer/hook 配置；uAsset 协议费币种注册 |
| `contracts/abi/**` | 按仓库流程重新导出 |
| `docs/**` | 见 §13 |

## 11. 部署与配置

### 11.1 顺序

1. 逐链部署 Registry implementation + UUPS proxy；initialize owner（多签）。
2. 逐链设置 OApp delegate/peer（peer 用各链 Registry 代理地址）；DVN/executor 配置。
3. 配置外部 registrar 白名单：活动合约由活动方部署；本计划只调用 `setRegistrar(externalRegistrar, true)`；绑定由活动方流程触发。
4. 逐链 `setActivityThreshold(UUSD, 35e6)`、`UETH, 0.02e18`、`UBNB, 0.05e18`；其他 uAsset 按部署表；PT/POL 不设。
5. 部署新 hook（constructor/initialize 带 Registry 地址）；部署/接线 facets；owner 注册 uAsset 协议费币种。
6. `Registry.setHook(hook)`：校验 `hook.referralRegistry() == Registry`；设 `epochStart`；一次性。
7. 配置同步 peer（朋友链）；不配 = 不同步；配了 = 懒同步可用。
8. 验证：`Registry.hook()`、`hook.referralRegistry()`、`peers`、`isRegistrar`、`activityThreshold`、`hook.supportedProtocolFeeCurrencies`；三链逐项 `cast call`。

### 11.2 部署注意

- 旧部署脚本没有 `setProtocolFeeCurrency` 调用；必须新增并逐链复核。注册 uAsset 会改变收费腿，fork 测四条路径与报价。
- 旧 hook/旧 Registry 地址不复用；全新部署。
- peer 地址是代理，不是 implementation；Registry 升级不改 peer。
- 外部 registrar 的权限在活动结束后可移除；移除后其绑定调用会 revert，由活动方捕获/忽略或活动结束前停止调用。
- `setHook` 一次性；hook 地址错了只能升级 Registry（或部署新 Registry）；重新部署 hook 不会更新 Registry 的一次性 `hook` 指针；部署脚本先校验。

## 12. 验证实验与测试矩阵

### 12.1 单元

- 绑定：registrar 未绑定/已 LOCAL/已 SYNC 交易前/交易后/自绑/零地址/未授权；首笔无推荐人地址/有推荐人地址/自推荐人地址/已 LOCAL/已 SYNC 覆盖/零费/PT-POL；首笔后推荐人地址忽略；preorder 不写；每链独立。
- 同步：目标未绑定写入；目标 LOCAL skip；目标 SYNC skip；交易后写入；同一 referrer 幂等；本地 registrar 覆盖 SYNC；hook 首笔覆盖 SYNC；skip 不 revert；版本/格式错误 revert；无 peer；only endpoint；only peer；hook 通知；hook 未设置；hook 通知 revert 重试。
- 档位：A 按币种；UUSD/UETH/UBNB；任一币种达标一次；跨币种不求和；epoch 重置；lastActiveEpoch 防重复；T1/T2/T3 边界 14/15/49/50；max(current, previous)；降档；每链独立；730 天后不计活跃；365–730 天推荐返佣仍计；epoch 0 首次达标计 1、同一 epoch 第二次不重复、e=1 再次计 1。
- 分账：折扣比例 clamp；推荐返佣比例=总让利−折扣；默认折扣=下限；T1 0/5；T2 2.5/7.5；T3 5/10；改档后 clamp；改折扣只影响之后；舍入；折扣到期归国库；推荐返佣到期停止。
- 期限：目标链 firstTradeAt 起算；24/12 边界；源链 firstTradeAt 不参与；同步后按目标链；pending 到期可领；升级期限只向前，空档不补；已过期但新期限覆盖 now 的恢复；仍有效的延长。
- 领取：pending 清零；hook 转账；零 pending；recipient 零；rebateCustody 不足回滚；不能动 LP fee；重入。
- 权限：registrar/hook/owner/peer/endpoint；`setHook` 一次性；`setReferrerDiscountBps` 本人。
- 预览：Lens 四条路径 == 执行；首笔 pre-trade 状态全部覆盖：`UNBOUND + 推荐人地址`、`UNBOUND + 无地址`、`LOCAL + 地址`、`LOCAL + 无地址`、`SYNC + 无地址`、`SYNC + 不同地址`（关键覆盖）、`SYNC + 同地址`；首笔推荐返佣/折扣；`TRADED_UNBOUND + 地址` 的 quote/execute 推荐返佣/折扣均为 0；折扣/档位；PT/POL。
- 升级：Registry 存储保留；endpoint 校验；hook cache/Registry 地址保留；`referralRegistry` 从 hook storage 读取，升级后不变；期限升级只向前：仍有效的延长，已过期但新期限覆盖 now 的恢复，空档不补 pending/活跃/档位，无逐关系操作/迁移/cache 刷新。

### 12.2 不变量/模糊

- LP 恒 0.65F；`国库 + 推荐返佣金额 + 折扣金额 = P`；`推荐返佣金额 + 折扣金额 ≤ P`。
- LOCAL 绑定或交易后不可改；SYNC 在 `firstTradeAt=0` 可覆盖；sync 永不覆盖；`referrer != referee`。
- 活跃每 epoch 每人一次；档位按 max；无循环/批量。
- PT/POL/A=0 无经济效果。
- 期限延长只向前；空档不补 pending/活跃/档位；已过期但新期限覆盖 now 才恢复。
- `rebateCustody[currency] == Σ pendingRebate[*][currency]`（按币种），claim 不能动 LP fee。
- preview == 执行（覆盖全部 `firstTradeAt == 0` 的 bound/unbound 首笔状态 + `TRADED_UNBOUND + 推荐人地址 = 0`）。

### 12.3 Fork/集成

- 真实 v4 PoolManager；四池四路径；exact-in/out；uAsset 协议费腿；PT/POL；preorder；YT flash；首笔；同步 mock；外部 registrar mock；claim。
- 三链新部署回归；旧地址不复用。

### 12.4 Gas/体积

- forge gas snapshot：无推荐、有推荐 T1/T2/T3、首笔、首次活跃、降档、sync 源/目标、claim；对比基线。
- 预估：首笔 `onFirstSwap` +40–70k；被推荐 swap `onReferredSwap` +30–50k（含外部调用/活跃写）；未推荐 +2–4k（cache 读）；sync 源 +100–200k + LZ fee，目标 +80–150k；claim +50–80k。用实测校准。
- `forge build --sizes`：Registry、hook、SwapFacet、Lens、Router 全部 ≤23,500 B。基线以本次改动前的 `forge build --sizes` 实测为准；Registry 新增需实测。若 hook Router 超限：把 Registry 调用/cache 拆到 `ReferralFacet`，或减少视图/custom error；若 SwapFacet 超限：拆 facet，但先测 delegatecall 热路径成本。

## 13. Memeverse spec 与文档（先写，后代码）

先写 Memeverse 自己的 spec，再写代码；Dapp 的 `referral-design.md` / `referral-contract-plan.md` 只是工作稿，不是 spec，后面可以删除。spec 是代码 review 的 checklist，但不是不可错的：实现中发现 spec 问题，按 §0 的协议先改 spec、复审，再改代码；最终 spec 与代码一致。

新增 canonical home：

- `docs/spec/referral/README.md`：推荐服务唯一真源——角色/信任、绑定状态机、首笔绑定与 hookData 推荐人地址、外部 registrar、EIP-7702 用户钱包身份、档位/A/epoch、分账与折扣减免、rebate custody、claim、OApp 同步、视图/事件/错误、不变量、升级、部署、hook 集成、四路径、PT/POL 排除、旧推荐删除、无缝/延长只向前。
- `docs/spec/README.md` §2 canonical-home index：登记 `docs/spec/referral/README.md`。

更新现有 docs（边界/指针，不重复新 spec 正文）：

- `docs/spec/swap/uniswap-v4.md`：referral 段改成指向新 spec 的 pointer（canonical-home restraint：最多 2 句摘要 + 链接）。
- `docs/spec/swap/swap-flow.md`：返佣资金流改为 Registry ledger + hook custody + `payRebate`；首笔/后续。
- `docs/spec/swap/swap-integration.md`：hookData 首笔语义；后续忽略推荐人地址；集成方首触。
- `docs/spec/swap/yt-flash-swap.md`：YT flash 的首笔/PT-POL 行为。
- `docs/GLOSSARY.md`：Referrer、Referee、Rebate、Discount、pendingRebate、ReferralRegistry、Tier、A、总让利、sync。
- `docs/spec/invariants.md` INV-20：新守恒、rebateCustody、绑定/同步/档位/期限不变量。
- `docs/spec/events.md`：新事件/新签名；删除旧 `ReferrerRebateBpsUpdated`。
- `docs/operations.md`：Registry/hook 部署、registrar、A、peer、sync、claim、升级。
- `docs/spec/verse/config-matrix.md`、`docs/spec/access-control.md`：旧 `referrerRebateBps` 删除；新角色/setter/view。
- `docs/implementation-map.md`、`docs/ARCHITECTURE.md`、`docs/spec/upgradeability.md`：新合约、存储、双向调用、OApp 升级。
- `docs/SECURITY_AND_APPROVALS.md`：referral 审阅边界更新（如涉及）。
- Dapp 的 `docs/page-briefs/*`（product-intent/source-map/glossary/state-catalog）在前端实现时更新，本轮不改；Dapp 设计/计划稿不进入 Memeverse spec 引用。

## 14. 实施顺序（每步可单独审查）

0. 写 Memeverse spec：`docs/spec/referral/README.md` + `docs/spec/README.md` §2 + §13 的现有 docs 边界；过 spec review。spec review 通过≠绝对正确；后续每批若发现 spec 问题，先改 spec、复审，再改代码。
1. Registry skeleton：storage/interface/math/OApp base；编译、size。
2. Registry 绑定/首笔/档位/费率 + 单元测试。
3. Registry claim + hook `payRebate` mock + 测试。
4. Registry OApp sync + mock LZ + 冲突测试。
5. hook storage/cache/Registry 调用/首笔/后续 + 测试。
6. 四路径折扣 + Lens + 测试。
7. claim/custody、preorder/YT、fork/invariant。
8. gas/size/升级；部署脚本；代码-spec 对齐复核；实现期间的 spec 修正回写/复审；验收（spec 与代码同步；Dapp 工作稿不引用）。

每步结束跑对应 gate；不要等最后才 classify。

## 15. 验收标准

- `npm run gate:full` 通过（按 policy）；`forge test` 全绿；新增测试覆盖 §12。
- 四路径 preview == 执行；LP 恒 65%；`国库 + 推荐返佣金额 + 折扣金额 = P`；`推荐返佣金额 + 折扣金额 ≤ P`。
- 绑定/同步/本地覆盖/交易后同步/自推荐/权限全部覆盖。
- 档位边界、epoch、每链独立、24/12 期限覆盖。
- Registry/hook 的 size gate 通过；gas snapshot 有前后对比。
- 三链部署后 `Registry.hook`、`hook.referralRegistry`、`peers`、`isRegistrar`、`activityThreshold`、`supportedProtocolFeeCurrencies` 全部校验通过。
- 旧推荐字段/API/事件/存储布局无残留；全新部署，无迁移。
- 文档与 ABI 同步；前端不在本计划内。
- Memeverse spec 已写、已在 `docs/spec/README.md` §2 登记、spec review 通过；代码 review 逐项确认代码与 spec 对齐；spec 不引用 Dapp 工作稿；Dapp 工作稿可删除。
- 实现期间发现的 spec 修正已回写并复审；代码与最新 spec 对齐；spec 无过时内容；spec 修正若涉及经济模型/资金流/权限/升级/外部合约/验收阈值，已有用户拍板记录。

## 16. 风险与外部输入

- 外部输入：其他币种的 A（owner 注册时定）；外部 registrar 地址/接口（活动方提供，独立工作）；LZ endpoint/EID/peer/DVN（部署输入）；三链 uAsset 协议费注册（部署脚本）。
- 残余风险：第二钱包自绑刷档（A/30 天/15/50 人提高成本但不能根除）；外部 registrar 被攻破（白名单信任）；恶意前端首笔塞地址（用户选择前端）；第三方回调代币池不在本服务威胁模型；同步竞态浪费 LZ fee（不产生错误绑定）；owner 权限（多签+事件）；LZ/DVN 安全假设。
- 本地覆盖 SYNC 是刻意选择：本地用户选择优先，同步只是 fallback；不做则 keeper 可以抢跑用户本地 claim。
- 同步不做“全局最早绑定赢”：那需要覆盖本地绑定，会抢客/争议；v1 先到先得 + 本地优先。
- 档位按链独立是刻意取舍：同步不搬档位；推荐人可能在目标链是 T1；UI 要展示每链档位。

