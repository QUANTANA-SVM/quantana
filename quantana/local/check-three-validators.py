"""Exercise finalized Falcon transfers and block repair on the local cluster."""
import base64
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.error import URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
STATE = Path(os.environ.get("QTA_CLUSTER_DIR", ROOT / "quantana-state/three-validators"))
BIN = Path(os.environ.get("QTA_BIN_DIR", ROOT / "target/debug"))
CONTROL = ROOT / "quantana/local/three-validators.sh"
PORTS = (28899, 28901, 28903)
FINALIZED = {"commitment": "finalized"}


def rpc(node, method, *params):
    request = Request(
        f"http://127.0.0.1:{PORTS[node - 1]}",
        data=json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode(),
        headers={"content-type": "application/json"},
    )
    with urlopen(request, timeout=3) as response:
        payload = json.load(response)
    if "error" in payload:
        raise RuntimeError(f"node {node} {method}: {payload['error']}")
    return payload["result"]


def wait(description, condition, timeout=120):
    deadline = time.monotonic() + timeout
    last_error = None
    while time.monotonic() < deadline:
        try:
            result = condition()
            if result:
                return result
        except (URLError, TimeoutError, RuntimeError) as error:
            last_error = error
        time.sleep(0.5)
    raise RuntimeError(f"Timed out waiting for {description}. Last RPC error: {last_error}")


def finalized(node):
    return rpc(node, "getSlot", FINALIZED)


def transaction(node, signature):
    return rpc(node, "getTransaction", signature, {
        **FINALIZED, "encoding": "base64", "maxSupportedTransactionVersion": 1,
    })


def describe_transfer(node, result, signature):
    assert result["meta"]["err"] is None, result["meta"]
    assert result["version"] == 1, result["version"]
    encoded, encoding = result["transaction"]
    assert encoding == "base64", encoding
    wire = base64.b64decode(encoded, validate=True)
    assert wire[0:2] == bytes((129, 1))
    # One padded witness plus signature commitment are at the end of the wire.
    assert wire[-64 - 1568:-64 - 1564] == b"QF01"
    slot = result["slot"]
    block = rpc(node, "getBlock", slot, {
        **FINALIZED, "transactionDetails": "signatures",
        "maxSupportedTransactionVersion": 1, "rewards": False,
    })
    if not block:
        raise RuntimeError(f"node {node} has no finalized block for slot {slot} yet")
    assert signature in block["signatures"]
    return {
        "slot": slot,
        "blockhash": block["blockhash"],
        "transaction": encoded,
        "wire_bytes": len(wire),
    }


def send_transfer(node, receiver, amount):
    signature = subprocess.check_output(
        [BIN / "quantana", "--rpc", f"http://127.0.0.1:{PORTS[node - 1]}",
         "transfer", STATE / "payer.json", receiver, str(amount)],
        env={**os.environ, "NO_DNA": "1"}, text=True, timeout=90,
    ).strip()
    return signature


def confirm_everywhere(signature, nodes, expected=None):
    if expected is None:
        first = nodes[0]
        result = wait(f"{signature} finalized on node {first}", lambda: transaction(first, signature))
        expected = wait(f"the block on node {first}", lambda: describe_transfer(first, result, signature))
    for node in nodes:
        result = wait(f"{signature} finalized on node {node}", lambda: transaction(node, signature))
        observed = wait(f"the block on node {node}", lambda: describe_transfer(node, result, signature))
        assert observed == expected, f"node {node} disagrees for {signature}"
    return expected


def node_offline():
    try:
        rpc(3, "getIdentity")
    except (URLError, TimeoutError):
        return True
    return False


def launch_third():
    with (STATE / "node-3/console.log").open("ab") as log:
        process = subprocess.Popen([CONTROL, "run", "3"], stdout=log, stderr=log, start_new_session=True)
    return process.pid


def main():
    genesis = (STATE / "genesis.hash").read_text().strip()
    receiver = (STATE / "recipient.pubkey").read_text().strip()
    identities = [
        (STATE / f"node-{node}/identity.pubkey").read_text().strip()
        for node in (1, 2, 3)
    ]
    assert len(set(identities)) == 3
    for node, identity in enumerate(identities, 1):
        assert wait(f"node {node} RPC", lambda: rpc(node, "getIdentity"))["identity"] == identity
        assert rpc(node, "getGenesisHash") == genesis

    def find_votes():
        if min(finalized(node) for node in (1, 2, 3)) < 8:
            return False
        votes = {vote["nodePubkey"]: vote for vote in rpc(1, "getVoteAccounts")["current"]}
        return votes if all(votes.get(identity, {}).get("activatedStake", 0) > 0
                            and votes[identity]["lastVote"] > 0 for identity in identities) else False

    voters = wait("three active staked voters", find_votes)
    stake = [voters[identity]["activatedStake"] for identity in identities]
    assert 3 * sum(stake[:2]) > 2 * sum(stake)

    def balance(node):
        return rpc(node, "getBalance", receiver, FINALIZED)["value"]

    expected_balance = balance(1)
    assert all(balance(node) == expected_balance for node in (2, 3))
    records = []
    leaders = set()
    for attempt in range(1, 7):
        amount = 1_000_000 + attempt
        signature = send_transfer(1, receiver, amount)
        result = confirm_everywhere(signature, (1, 2, 3))
        leader = rpc(1, "getSlotLeaders", result["slot"], 1)[0]
        assert leader in identities
        leaders.add(leader)
        records.append({**result, "leader": leader, "signature": signature, "amount": amount})
        expected_balance += amount
        if len(leaders) > 1:
            break
    assert len(leaders) > 1, "need transfers produced by different leaders to exercise all followers"
    print(f"{len(records)} transfers finalized identically on all three nodes", flush=True)

    last_online_slot = finalized(3)
    subprocess.run([CONTROL, "stop", "3"], check=True, timeout=30, stdout=subprocess.DEVNULL)
    wait("node 3 RPC to shut down", node_offline, timeout=30)
    restarted_pid = None
    try:
        amount = 4_000_000
        signature = send_transfer(2, receiver, amount)
        missed = confirm_everywhere(signature, (1, 2))
        expected_balance += amount
        assert missed["slot"] > last_online_slot
        assert node_offline()
        wait("two validators to finalize another 40 slots", lambda:
             min(finalized(1), finalized(2)) >= last_online_slot + 40)
        offline_tip = min(finalized(1), finalized(2))
        print(f"node 3 offline at finalized slot {last_online_slot}; peers reached {offline_tip}", flush=True)

        started = time.monotonic()
        restarted_pid = launch_third()
        assert wait("restarted node RPC", lambda: rpc(3, "getIdentity"))["identity"] == identities[2]
        assert rpc(3, "getGenesisHash") == genesis
        confirm_everywhere(signature, (3,), missed)

        def caught_up():
            slots = [finalized(node) for node in (1, 2, 3)]
            if slots[2] < offline_tip or max(slots[:2]) - slots[2] > 4:
                return False
            votes = rpc(1, "getVoteAccounts")["current"]
            if not any(vote["nodePubkey"] == identities[2] and vote["lastVote"] >= offline_tip
                       for vote in votes):
                return False
            return slots

        final_slots = wait("node 3 catch-up and resumed voting", caught_up)
        catchup_seconds = round(time.monotonic() - started, 2)
        assert all(balance(node) == expected_balance for node in (1, 2, 3))
        report = {
            "genesis_hash": genesis, "rpc_ports": PORTS, "identities": identities,
            "active_stake_lamports": stake, "baseline_transactions": records,
            "offline_transaction": {**missed, "signature": signature, "amount": amount},
            "node_3_last_online_finalized_slot": last_online_slot,
            "peers_finalized_slot_before_restart": offline_tip,
            "finalized_slots_after_catchup": final_slots, "catchup_seconds": catchup_seconds,
            "recipient_balance_lamports": expected_balance,
        }
        for item in [*records, report["offline_transaction"]]:
            del item["transaction"]
        (STATE / "verification.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report, indent=2))
    finally:
        if restarted_pid is None:
            launch_third()


if __name__ == "__main__":
    main()
