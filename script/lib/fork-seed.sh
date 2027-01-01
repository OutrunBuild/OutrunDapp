#!/usr/bin/env bash
# Shared fork-only seed helpers: deployment lookups, registrar discovery, and cheatcode funding.
# Sourced after RPC, CHAIN_ID, CAST and REPO are set; functions only, no top-level actions.

address_of() {
  node -e "const d=require('${REPO}/deployments/testnet/${CHAIN_ID}.json');process.stdout.write(d.contracts['$1']??'')"
}

load_required_contracts() {
  LAUNCHER=$(address_of MemeverseLauncher)
  FAUCET=$(address_of Faucet)
  USDC=$(address_of MockUSDC)
  UUSD=$(address_of 'UAsset.UUSD')
  PSM=$(address_of 'OutrunPSM.UUSD')
  for pair in "MemeverseLauncher:$LAUNCHER" "Faucet:$FAUCET" "MockUSDC:$USDC" "UAsset.UUSD:$UUSD" "OutrunPSM.UUSD:$PSM"; do
    [ -n "${pair#*:}" ] || { echo "deployments/testnet/${CHAIN_ID}.json lacks ${pair%%:*}"; exit 1; }
  done
}

# Registrar = 4th field of getLauncherContracts (localLzEndpoint, lzEndpointRegistry,
# yieldDispatcher, memeverseRegistrar, …). Owner signs the fork-side setup.
registrar_of() {
  $CAST call --rpc-url "$RPC" "$LAUNCHER" \
    "getLauncherContracts()(address,address,address,address,address,address,address,address,address,address)" |
    sed -n 4p
}

fund() {
  $CAST rpc --rpc-url "$RPC" anvil_setBalance "$1" 0x8ac7230489e80000 > /dev/null
  $CAST rpc --rpc-url "$RPC" anvil_impersonateAccount "$1" > /dev/null
}
