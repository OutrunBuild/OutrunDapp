#!/usr/bin/env bash
# Fork-only seed for the Anvil vault suite: one verse driven into the **Locked** stage — the
# yield vault and its share token deploy at Genesis→Locked — and a staker holding that verse's
# memecoin through the real preorder path (preorder in Genesis, claim once the linear unlock
# vests). seed-integration-verse.sh seeds the opposite shape (a Genesis verse) for the
# participation suites; run both on one fork. The genesis book must clear the uAsset's minimum
# success threshold, or the stage advance resolves into Refund.
#
#   anvil --fork-url <archive RPC for the chain> --port 8545
#   bash script/seed-integration-vault-verse.sh [rpc] [chainId] [verseId]
#   TEST_CHAIN_ID=<chainId> ANVIL_URL=<rpc> VAULT_VERSE_ID=<verseId> VAULT_STAKER_KEY=<printed key> \
#     pnpm exec vitest run tests/integration --no-file-parallelism
#
# Fork-only cheats are confined to this script: impersonation, balance injection, the block-time
# warp and a throwaway staker key. Every token movement goes through the deployed contracts
# (faucet claim → PSM mint → launcher genesis / preorder → changeStage → preorder claim).
set -euo pipefail
RPC="${1:-http://localhost:8545}"
CHAIN_ID="${2:-11155111}"
VERSE_ID="${3:-1000000000000000000000002}"
CAST="${CAST_BIN:-cast}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

address_of() {
  node -e "const d=require('${REPO}/deployments/${CHAIN_ID}.json');process.stdout.write(d.contracts['$1']??'')"
}

# (a * num / den) in base units: the amounts overflow shell arithmetic.
share() {
  node -e "process.stdout.write(String((BigInt('${1}') * ${2}n) / ${3}n))"
}

LAUNCHER=$(address_of MemeverseLauncher)
FAUCET=$(address_of Faucet)
USDC=$(address_of MockUSDC)
UUSD=$(address_of 'UAsset.UUSD')
PSM=$(address_of 'OutrunPSM.UUSD')
for pair in "MemeverseLauncher:$LAUNCHER" "Faucet:$FAUCET" "MockUSDC:$USDC" "UAsset.UUSD:$UUSD" "OutrunPSM.UUSD:$PSM"; do
  [ -n "${pair#*:}" ] || { echo "deployments/${CHAIN_ID}.json lacks ${pair%%:*}"; exit 1; }
done

# Registrar = 4th field of getLauncherContracts (localLzEndpoint, lzEndpointRegistry,
# yieldDispatcher, memeverseRegistrar, …). Owner signs the fork-side setup.
REGISTRAR=$($CAST call --rpc-url "$RPC" "$LAUNCHER" \
  "getLauncherContracts()(address,address,address,address,address,address,address,address,address,address)" |
  sed -n 4p)
OPERATOR=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "owner()(address)" | tail -1)
# Third field of getLauncherParameters (executorRewardRate, preorderCapRatio, preorderVestingDuration, …).
VESTING=$($CAST call --rpc-url "$RPC" "$LAUNCHER" \
  "getLauncherParameters()(uint256,uint256,uint256,uint128,uint128)" | sed -n 3p | cut -d' ' -f1)
# First field of fundMetaDatas (minTotalFund, fundBasedAmount): the genesis success threshold.
MIN_FUND=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "fundMetaDatas(address)(uint256,uint256)" "$UUSD" |
  sed -n 1p | cut -d' ' -f1)

NOW=$(date +%s)
END_TIME=$((NOW + 600))
UNLOCK_TIME=$((NOW + 30 * 86400))
# The vault deploys only on the verse's governance chain (its first omnichain id): this fork.
OMNICHAIN_IDS="[$(printf '%s\n' "$CHAIN_ID" 421614 84532 | awk '!seen[$0]++' | paste -sd, -)]"
GENESIS_USER=0x1000000000000000000000000000000000000011
# 5% above the threshold; the PSM mint is sized above the genesis pull to absorb its fee.
GENESIS=$(share "$MIN_FUND" 105 100)

fund() {
  $CAST rpc --rpc-url "$RPC" anvil_setBalance "$1" 0x8ac7230489e80000 > /dev/null
  $CAST rpc --rpc-url "$RPC" anvil_impersonateAccount "$1" > /dev/null
}
send_as() { $CAST send --unlocked --from "$1" --rpc-url "$RPC" "${@:2}" > /dev/null; }
# Faucet claim → PSM mint: `amount` of uAsset lands for `who` (the mint is sized 5% above it).
fund_uusd() {
  local who="$1" amount="$2" minted
  minted=$(share "$amount" 105 100)
  send_as "$who" "$FAUCET" "claim(address)" "$USDC"
  send_as "$who" "$USDC" "approve(address,uint256)" "$PSM" "$minted"
  send_as "$who" "$PSM" "mint(address,uint256)" "$who" "$minted"
}

fund "$REGISTRAR"
fund "$OPERATOR"
fund "$GENESIS_USER"

echo "registering verse $VERSE_ID on chain $CHAIN_ID (fundraising closes $END_TIME, governance chain = this chain)"
send_as "$REGISTRAR" "$LAUNCHER" \
  "registerMemeverse(string,string,uint256,uint128,uint128,uint32[],address,bool)" \
  "Vault Seed Verse" "VSEED" "$VERSE_ID" "$END_TIME" "$UNLOCK_TIME" "$OMNICHAIN_IDS" "$UUSD" false

echo "genesis $(share "$GENESIS" 1 1000000000000000000) UUSD from one user (clears the $(share "$MIN_FUND" 1 1000000000000000000) threshold)"
fund_uusd "$GENESIS_USER" "$GENESIS"
send_as "$GENESIS_USER" "$UUSD" "approve(address,uint256)" "$LAUNCHER" "$GENESIS"
send_as "$GENESIS_USER" "$LAUNCHER" "genesis(uint256,uint256,address)" "$VERSE_ID" "$GENESIS" "$GENESIS_USER"

# The staker signs with its own key (the suite's wallet client needs it): preorder the memecoin
# now, in Genesis, at 90% of the live capacity.
STAKER_KEY=$($CAST wallet new 2>&1 | sed -n 's/^Private key: *//p')
STAKER=$($CAST wallet address --private-key "$STAKER_KEY" 2>&1 | tail -1)
$CAST rpc --rpc-url "$RPC" anvil_setBalance "$STAKER" 0x8ac7230489e80000 > /dev/null
CAPACITY=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "previewPreorderCapacity(uint256)(uint256)" "$VERSE_ID" |
  sed -n 1p | cut -d' ' -f1)
PREORDER=$(share "$CAPACITY" 9 10)
echo "preorder $(share "$PREORDER" 1 1000000000000000000) UUSD for staker $STAKER (capacity $(share "$CAPACITY" 1 1000000000000000000))"
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$FAUCET" "claim(address)" "$USDC" > /dev/null
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$USDC" "approve(address,uint256)" "$PSM" \
  "$(share "$PREORDER" 105 100)" > /dev/null
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$PSM" "mint(address,uint256)" "$STAKER" \
  "$(share "$PREORDER" 105 100)" > /dev/null
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$UUSD" "approve(address,uint256)" "$LAUNCHER" "$PREORDER" > /dev/null
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$LAUNCHER" "preorder(uint256,uint256,address)" \
  "$VERSE_ID" "$PREORDER" "$STAKER" > /dev/null

# Past the fundraising window the permissionless advance resolves the verse into Locked (the
# genesis book clears the threshold); the vault, its share token and the governor deploy inline.
# The deploy chain is too heavy for a lazy fork to estimate inside cast's default request
# timeout: send with a fixed gas limit and a long timeout instead.
$CAST rpc --rpc-url "$RPC" evm_increaseTime "$($CAST to-hex $((END_TIME - $(date +%s) + 60)))" > /dev/null
$CAST send --unlocked --from "$GENESIS_USER" --rpc-url "$RPC" --rpc-timeout 900 --gas-limit 120000000 \
  "$LAUNCHER" "changeStage(uint256)" "$VERSE_ID" > /dev/null

# Preorder memecoin vests linearly from the settlement: half the duration in, half is claimable.
$CAST rpc --rpc-url "$RPC" evm_increaseTime "$($CAST to-hex $((VESTING / 2)))" > /dev/null
$CAST send --private-key "$STAKER_KEY" --rpc-url "$RPC" "$LAUNCHER" "claimUnlockedPreorderMemecoin(uint256)" \
  "$VERSE_ID" > /dev/null

STAGE=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "getStageByVerseId(uint256)(uint8)" "$VERSE_ID" | tail -1)
VAULT=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "getYieldVaultByVerseId(uint256)(address)" "$VERSE_ID" | tail -1)
MEMECOIN=$($CAST call --rpc-url "$RPC" "$VAULT" "asset()(address)" | tail -1)
STAKED=$($CAST call --rpc-url "$RPC" "$MEMECOIN" "balanceOf(address)(uint256)" "$STAKER" | sed -n 1p | cut -d' ' -f1)
echo "seeded locked verse $VERSE_ID: stage=$STAGE memecoin=$MEMECOIN vault=$VAULT"
echo "staker $STAKER holds $(share "$STAKED" 1 1000000000000000000) memecoin"
echo
echo "run the suite with:"
echo "  TEST_CHAIN_ID=$CHAIN_ID ANVIL_URL=$RPC VERSE_ID=1000000000000000000000001 \\"
echo "  VAULT_VERSE_ID=$VERSE_ID VAULT_STAKER_KEY=$STAKER_KEY \\"
echo "  pnpm exec vitest run tests/integration --no-file-parallelism"
