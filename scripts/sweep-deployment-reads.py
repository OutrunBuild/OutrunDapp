#!/usr/bin/env python3
# sweep-deployment-reads.py — build /tmp/outrun-deploy-full.json for
# generate-deployment-artifacts.mjs from authoritative post-deploy artifacts plus chain/API reads.
#
# Sources (batch snapshots are NOT usable: resume re-runs overwrite batch broadcasts with
# assert-only reruns, wiping the create evidence):
#   1. DEPLOYED-ADDRESSES.md (regenerated from the full broadcast pipeline right after the
#      deployment; every row was chain-asserted by audit/battery.sh) — display titles already
#      match the generator's vocabulary, including SP/PSM/USR family labels.
#   2. Both repos' .env pins — singleton cross-check + dynamic template impl addresses.
#   3. EIP-1967 impl slots + doc impl appendix — proxy->implementation naming (incl. the
#      doc's "未识别代理" rows, resolved through their impl appendix entries).
#   4. Etherscan v2 getcontractcreation (ETHEREUMSCAN_API_KEY) — deployment tx + block per
#      address, past and current generations alike.
#   5. GenesisCreditRegistry.creditOf — the credit trio. PT/YT: cross-gen fallback to the
#      previous manifest address (creation info still fetched via etherscan).
#
# Row shape: { name, address, implementation?, tx?, block(hex string — generate-deployment-artifacts
# parses with parseInt(block, 16)), codehash? }
# "X (impl)" rows carry implementation codehash/tx/block. Fail-closed on missing required rows.
#
# Usage: python3 scripts/sweep-deployment-reads.py [--out /tmp/outrun-deploy-full.json]

import argparse
import gzip
import hashlib
import json
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
# The sibling repos and the deployment doc sit next to this repo: the workspace root is its parent.
WORKSPACE = ROOT.parent
DOCM = WORKSPACE / "DEPLOYED-ADDRESSES.md"
CHAIN_TAGS = {"三链": ["11155111", "84532", "421614"], "Sepolia": ["11155111"],
              "Base": ["84532"], "Arb": ["421614"]}
REPOS = {
    "memeverse": WORKSPACE / "Memeverse",
    "outstake": WORKSPACE / "OutStake",
}
# NOTE: the deployed proxies use a domain-separated EIP-1967 variant slot (same constant as
# gen-deployed-addresses.sh — NOT the standard 0x360894…369d9 implementation slot).
EIP1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"

# generator display name -> pin name
PIN_NAMES = {
    "MemeverseLauncher": "MEMEVERSE_LAUNCHER",
    "MemeverseRegistrarAtLocal": "MEMEVERSE_REGISTRAR",
    "MemeverseRegistrationCenter": "MEMEVERSE_REGISTRATION_CENTER",
    "MemeverseProxyDeployer": "MEMEVERSE_PROXY_DEPLOYER",
    "OmnichainMemecoinStaker": "OMNICHAIN_MEMECOIN_STAKER",
    "MemeverseOmnichainInteroperation": "MEMEVERSE_OMNICHAIN_INTEROPERATION",
    "POLend": "POLEND",
    "POLSplitter": "POLSPLITTER",
    "OutrunRouter": "OUTRUN_ROUTER",
    "MemeverseSwapRouter": "MEMEVERSE_SWAP_ROUTER",
    "MemeverseYTFlashSwapRouter": "MEMEVERSE_YT_FLASH_SWAP_ROUTER",
    "MemeverseUniswapHook": "MEMEVERSE_UNISWAP_HOOK",
    "MemeverseReferralRegistry": "MEMEVERSE_REFERRAL_REGISTRY",
    "Faucet": "FAUCET",
    "GenesisCreditRegistry": "CREDIT_FACTORY_PROXY",
    "UETH": "UETH", "UUSD": "UUSD", "UBNB": "UBNB",
    "MockUSDC": "MOCK_USDC", "MockSUSDS": "MOCK_SUSDS", "MockAUSDC": "MOCK_AUSDC",
    "MockOutrunAUSDCSY": "MOCK_AUSDC_SY", "MockOutrunSUSDSSY": "MOCK_SUSDS_SY",
}
IMPL_PINS = {
    "Memecoin": "MEMECOIN_IMPLEMENTATION",
    "MemecoinDaoGovernorUpgradeable": "MEMECOIN_GOVERNOR_IMPLEMENTATION",
    "MemecoinYieldVault": "MEMECOIN_VAULT_IMPLEMENTATION",
    "MemePol": "POL_IMPLEMENTATION",
    "GovernanceCycleIncentivizerUpgradeable": "CYCLE_INCENTIVIZER_IMPLEMENTATION",
}
DOC_TITLE_TO_DISPLAY = {
    "MEMEVERSE_REGISTRAR": "MemeverseRegistrarAtLocal",
    "MemeverseRegistrar": "MemeverseRegistrarAtLocal",
    "OutrunStakingPosition (wstETH)": "OutrunStakingPosition (UETH)",
    "OutrunStakingPosition (sUSDe)": "OutrunStakingPosition (UUSD)",
}
IMPLNAME_TO_DISPLAY = {
    "OutrunWstETHSYUpgradeable": "OutrunWstETHSY",
    "OutrunStakedUSDeSYUpgradeable": "OutrunStakedUSDeSY",
    "OutrunAaveV3SYUpgradeable": "OutrunAaveV3SY",
    "OutrunSlisBNBSYUpgradeable": "OutrunSlisBNBSY",
}
# rows the generator demands unconditionally / per chain
REQUIRED = {
    "*": [
        "MemeverseLauncher", "MemeverseRegistrarAtLocal", "MemeverseFeePreviewReader",
        "POLend", "POLSplitter", "MemeverseSwapRouter", "MemeverseYTFlashSwapRouter",
        "MemeverseUniswapHookLens", "MemeverseUniswapHook", "Memecoin", "MemePol",
        "MemeverseReferralRegistry",
        "UniswapLP", "MemecoinYieldVault", "PrincipalToken", "YieldToken",
        "OmnichainMemecoinStaker", "MemeverseOmnichainInteroperation",
        "MemeverseProxyDeployer", "OutrunRouter", "UETH", "UUSD", "UBNB",
        "OutrunPSM (UETH)", "OutrunPSM (UUSD)", "OutrunPSM (UBNB)",
        "OutrunUSRVault (UETH)", "OutrunUSRVault (UUSD)", "OutrunUSRVault (UBNB)",
        "Faucet", "MockUSDC", "MockSUSDS", "MockAUSDC",
        "MockOutrunAUSDCSY", "MockOutrunSUSDSSY", "GenesisCreditRegistry",
        "cUETH", "cUUSD", "cUBNB",
        "OutrunStakingPosition (aUSDC)", "OutrunStakingPosition (sUSDS)",
        "MemecoinDaoGovernorUpgradeable", "GovernanceCycleIncentivizerUpgradeable",
    ],
    "11155111": ["MemeverseRegistrationCenter", "OutrunWstETHSY", "OutrunStakedUSDeSY",
                 "OutrunStakingPosition (UETH)", "OutrunStakingPosition (UUSD)"],
    "84532": ["OutrunAaveV3SY", "OutrunStakingPosition (aUSDC(AaveV3))"],
}
# doc titles that exist but are not generator row() targets
DOC_SKIP = {"LzEndpointRegistry", "YieldDispatcher", "DynamicFeeFacet", "SettlementFacet",
            "SwapFacet", "MockAUSDCOracle", "MockSUSDSOracle", "POOL_MANAGER"}


def load_env():
    pins, key, rpcs = {}, None, {}
    for repo in REPOS.values():
        for line in (repo / ".env").read_text().splitlines():
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            v = v.split()[0] if v.split() else ""
            if k == "ETHEREUMSCAN_API_KEY" and v and not key:
                key = v
            if k == "ETHEREUM_SEPOLIA_RPC" and not rpcs.get("11155111"):
                rpcs["11155111"] = v
            if k == "BASE_SEPOLIA_RPC" and not rpcs.get("84532"):
                rpcs["84532"] = v
            if k == "ARBITRUM_SEPOLIA_RPC" and not rpcs.get("421614"):
                rpcs["421614"] = v
            if v.startswith("0x") and len(v) == 42:
                pins.setdefault(k, v.lower())
    return pins, key, rpcs


def parse_doc():
    """main rows: display->addr per chain; impl appendix: implName->addr + unidentified mapping."""
    main, impl_rows = {}, []
    for line in DOCM.read_text().splitlines():
        m = re.match(r"\| \*\*([^*]+)\*\* \| [^|]* \| `(0x[0-9a-fA-F]{40})` \| (\S+) \|", line)
        if m:
            title, addr, tag = m.group(1), m.group(2).lower(), m.group(3)
            if title in DOC_SKIP or title.startswith("POOL_MANAGER"):
                continue
            for part in tag.split(","):
                for cid in CHAIN_TAGS.get(part.strip(), []):
                    main.setdefault(cid, {})[title] = addr
            continue
        m = re.match(r"\| ([A-Za-z0-9]+)(?:（([^（）]+) 的实现）)? \| `(0x[0-9a-fA-F]{40})` \|", line)
        if m:
            impl_rows.append({"impl": m.group(1), "for": m.group(2), "addr": m.group(3).lower()})
    return main, impl_rows


def cast(args, rpc=None, retries=4):
    cmd = ["cast", *args] + (["--rpc-url", rpc] if rpc else [])
    last = None
    for i in range(retries):
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if out.returncode == 0:
            return out.stdout.strip()
        last = out.stderr.strip()[:200]
        # transient RPC/TLS hiccups are retried; reverts are terminal for `code`/`storage`
        if "tls handshake" not in last.lower() and "error sending request" not in last.lower() \
                and "timeout" not in last.lower() and "connection" not in last.lower():
            break
        time.sleep(2 + 2 * i)
    raise RuntimeError(f"cast {' '.join(args[:2])} failed: {last}")


def codehash(rpc, addr):
    code = cast(["code", addr], rpc)
    if code in ("0x", ""):
        raise RuntimeError(f"empty code at {addr}")
    return cast(["keccak", code])


def impl_of(rpc, addr):
    v = cast(["storage", addr, EIP1967_IMPL_SLOT], rpc).lower().replace("0x", "")
    tail = v[-40:]
    return ("0x" + tail) if set(tail) <= set("0123456789abcdef") and tail != "0" * 40 else None


def call_addr(rpc, to, sig, *args):
    m = cast(["call", to, sig, *args], rpc).lower().replace("0x", "")
    tail = m[-40:]
    return ("0x" + tail) if set(tail) <= set("0123456789abcdef") and tail != "0" * 40 else None


def eth_scan(key, action, params, retries=4):
    url = f"https://api.etherscan.io/v2/api?module=contract&action={action}&apikey={key}&{params}"
    for i in range(retries):
        try:
            with urllib.request.urlopen(url, timeout=60) as r:
                d = json.loads(r.read())
            if d.get("status") == "1" or action == "getcontractcreation":
                return d.get("result")
            time.sleep(2 + 2 * i)
        except Exception:
            time.sleep(2 + 2 * i)
    raise RuntimeError(f"etherscan {action} failed for {params[:80]}")


def creation_info(key, cid, addrs):
    """lowaddr -> {tx, block(decimal str)} via getcontractcreation, 5 addresses per call."""
    info = {}
    lst = sorted(addrs)
    for i in range(0, len(lst), 5):
        batch = ",".join(lst[i:i + 5])
        for r in eth_scan(key, "getcontractcreation",
                          f"chainid={cid}&contractaddresses={batch}") or []:
            if not isinstance(r, dict):
                continue
            info[r["contractAddress"].lower()] = {
                "tx": r.get("txHash"), "block": r.get("blockNumber")}
    return info


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="/tmp/outrun-deploy-full.json")
    args = ap.parse_args()

    pins, key, rpcs = load_env()
    if not key:
        sys.exit("ETHEREUMSCAN_API_KEY missing")
    doc_main, doc_impl = parse_doc()
    unident_impl = {}   # "未识别代理 0x18e6df" prefix -> impl addr
    impl_name_by_addr = {}
    for r in doc_impl:
        impl_name_by_addr[r["addr"]] = r["impl"]
        if r["for"] and r["for"].startswith("未识别代理"):
            unident_impl[r["for"]] = r["addr"]

    out, problems = {}, []

    for cid in ("11155111", "84532", "421614"):
        rpc = rpcs[cid]
        entries = {}   # display -> dict(address, implementation, tx, block)

        def put(display, addr, implementation=None, info=None, require_code=True):
            ch = codehash(rpc, addr) if require_code else None
            entries[display] = {
                "address": addr,
                **({"implementation": implementation} if implementation else {}),
                **({"tx": info.get("tx")} if info and info.get("tx") else {}),
                **({"block": info.get("block")} if info and info.get("block") else {}),
                **({"codehash": ch} if ch else {}),
            }

        # 1. doc main rows (+ resolve 未识别代理 via impl appendix)
        for title, addr in doc_main.get(cid, {}).items():
            display = DOC_TITLE_TO_DISPLAY.get(title, title)
            if title.startswith("未识别代理"):
                prefix = title.split("（")[0]
                ia = unident_impl.get(prefix)
                iname = impl_name_by_addr.get(ia, "")
                display = IMPLNAME_TO_DISPLAY.get(iname)
                if not display:
                    problems.append(f"{cid}: cannot name {title} (impl {iname})")
                    continue
            put(display, addr, info=None)  # info merged after batch fetch below

        # 2. pins not covered by doc rows (dynamic template impls etc.)
        for display, pin in PIN_NAMES.items():
            if display == "MemeverseRegistrationCenter" and cid != "11155111":
                continue
            a = pins.get(pin)
            if a and not any(e["address"] == a for e in entries.values()):
                put(display, a, info=None)
        for display, pin in IMPL_PINS.items():
            a = pins.get(pin)
            if a and display not in entries:
                put(display, a, info=None)

        # 3. credits
        cf = pins.get("CREDIT_FACTORY_PROXY")
        for u in ("UETH", "UUSD", "UBNB"):
            cr = call_addr(rpc, cf, "creditOf(address)(address)", pins[u])
            if cr:
                put(f"c{u}", cr, info=None)
            else:
                problems.append(f"{cid}: creditOf({u}) zero")

        # 4. PT/YT cross-gen fallback
        rc4 = json.loads((ROOT / "contracts/abi/v1-rc4/manifest.json").read_text())
        for disp in ("PrincipalToken", "YieldToken"):
            if disp not in entries:
                a = rc4["chains"][cid]["contracts"][disp]["address"].lower()
                put(disp, a, info=None)
                print(f"[note] {cid}: {disp} cross-gen fallback {a}")

        # 5. etherscan creation info for every address; impl slots for every proxy
        all_addrs = {e["address"] for e in entries.values()}
        cinfo = creation_info(key, cid, all_addrs)
        impl_addrs = {}
        for disp, e in entries.items():
            info = cinfo.get(e["address"], {})
            # generator parses block as hex (parseInt(block, 16)); etherscan returns decimal
            if info.get("block") is not None:
                info["block"] = hex(int(info["block"]))
            e.update({k: v for k, v in info.items() if v})
            im = impl_of(rpc, e["address"])
            if im:
                e["implementation"] = im
                impl_addrs.setdefault(im, f"{disp} impl")
        extra = sorted(a for a in impl_addrs if a not in all_addrs)
        cinfo2 = creation_info(key, cid, extra) if extra else {}
        impl_rows = []
        for im, label in sorted(impl_addrs.items()):
            nm = impl_name_by_addr.get(im, label)
            ch = codehash(rpc, im)
            info = cinfo2.get(im, cinfo.get(im, {}))
            impl_rows.append({
                "name": f"{nm} (impl)", "address": im, "codehash": ch,
                **({"tx": info["tx"]} if info.get("tx") else {}),
                **({"block": info["block"]} if info.get("block") else {}),
            })

        # coverage gate
        have = set(entries)
        missing = [n for n in REQUIRED.get("*", []) + REQUIRED.get(cid, []) if n not in have]
        if missing:
            problems.append(f"{cid}: missing rows {missing}")

        rows = [{"name": d, **e} for d, e in sorted(entries.items())] + impl_rows
        out[cid] = rows
        print(f"[{cid}] rows={len(rows)} (entries={len(entries)} impls={len(impl_rows)})")

    if problems:
        print("\n".join(f"[problem] {p}" for p in problems), file=sys.stderr)
        sys.exit(1)

    Path(args.out).write_text(json.dumps(out, indent=1))
    print(f"[sweep] wrote {args.out}")


if __name__ == "__main__":
    main()
