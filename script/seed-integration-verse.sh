#!/usr/bin/env bash
# Fork-only seed for the Anvil integration suites: register one verse whose uAsset is UUSD with an
# open fundraising window, then put a Genesis deposit on its book so `previewPreorderCapacity` is
# non-zero. The participation suites need exactly that shape — a verse in Genesis with no capacity
# reverts the preorder legs, and the credit legs only work on the OFT home chain (Ethereum Sepolia).
#
#   anvil --fork-url <archive RPC for the chain> --port 8545
#   bash script/seed-integration-verse.sh [rpc] [chainId] [verseId]
#   TEST_CHAIN_ID=<chainId> ANVIL_URL=<rpc> VERSE_ID=<verseId> pnpm exec vitest run tests/integration
#
# Fork-only cheats are confined to this script: impersonation and balance injection. Every token
# movement goes through the deployed contracts (faucet claim → PSM mint → launcher genesis).
set -euo pipefail
RPC="${1:-http://localhost:8545}"
CHAIN_ID="${2:-11155111}"
VERSE_ID="${3:-1000000000000000000000001}"
CAST="${CAST_BIN:-cast}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

address_of() {
  node -e "const d=require('${REPO}/deployments/${CHAIN_ID}.json');process.stdout.write(d.contracts['$1']??'')"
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

NOW=$(date +%s)
END_TIME=$((NOW + 7 * 86400))
UNLOCK_TIME=$((NOW + 30 * 86400))
SEED_USER=0x1000000000000000000000000000000000000001
OMNICHAIN_IDS="[$(printf '%s\n' 421614 84532 11155111 | grep -v "^${CHAIN_ID}$" | paste -sd, -)]"

fund() {
  $CAST rpc --rpc-url "$RPC" anvil_setBalance "$1" 0x8ac7230489e80000 > /dev/null
  $CAST rpc --rpc-url "$RPC" anvil_impersonateAccount "$1" > /dev/null
}
fund "$REGISTRAR"
fund "$OPERATOR"
fund "$SEED_USER"

echo "registering verse $VERSE_ID on chain $CHAIN_ID (fundraising closes $END_TIME)"
$CAST send --unlocked --from "$REGISTRAR" --rpc-url "$RPC" "$LAUNCHER" \
  "registerMemeverse(string,string,uint256,uint128,uint128,uint32[],address,bool)" \
  "Seed Verse" "SEEDV" "$VERSE_ID" "$END_TIME" "$UNLOCK_TIME" "$OMNICHAIN_IDS" "$UUSD" false > /dev/null

echo "genesis 500 UUSD (faucet claim → PSM mint → launcher genesis)"
$CAST send --unlocked --from "$SEED_USER" --rpc-url "$RPC" "$FAUCET" "claim(address)" "$USDC" > /dev/null
$CAST send --unlocked --from "$SEED_USER" --rpc-url "$RPC" "$USDC" "approve(address,uint256)" "$PSM" \
  1000000000000000000000 > /dev/null
$CAST send --unlocked --from "$SEED_USER" --rpc-url "$RPC" "$PSM" "mint(address,uint256)" \
  "$SEED_USER" 1000000000000000000000 > /dev/null
$CAST send --unlocked --from "$SEED_USER" --rpc-url "$RPC" "$UUSD" "approve(address,uint256)" "$LAUNCHER" \
  500000000000000000000 > /dev/null
$CAST send --unlocked --from "$SEED_USER" --rpc-url "$RPC" "$LAUNCHER" "genesis(uint256,uint256,address)" \
  "$VERSE_ID" 500000000000000000000 "$SEED_USER" > /dev/null

STAGE=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "getStageByVerseId(uint256)(uint8)" "$VERSE_ID" | tail -1)
CAPACITY=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "previewPreorderCapacity(uint256)(uint256)" "$VERSE_ID" | tail -1)
UASSET=$($CAST call --rpc-url "$RPC" "$LAUNCHER" "getUAssetByVerseId(uint256)(address)" "$VERSE_ID" | tail -1)
echo "seeded verse $VERSE_ID: stage=$STAGE preorderCapacity=$CAPACITY uAsset=$UASSET"
