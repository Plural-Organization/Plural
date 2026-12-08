import json
from pathlib import Path

from plural.security.identity import request_message, room_join_message, verify_signature

VECTORS = json.loads(
    (
        Path(__file__).resolve().parents[2]
        / "client"
        / "test"
        / "fixtures"
        / "signing-vectors.json"
    ).read_text(encoding="utf-8")
)


def test_every_signed_request_verifies_against_the_public_key() -> None:
    key = VECTORS["identity"]["public_key"]
    for case in VECTORS["requests"]:
        body = bytes.fromhex(case["body_hex"])
        message = request_message(
            case["method"], case["path"], body, case["timestamp"], case["nonce"]
        )
        assert message.decode() == case["message"]
        assert verify_signature(key, message, case["signature"])
        assert case["authorization"].endswith(f"sig={case['signature']}")


def test_every_room_join_proof_verifies_against_the_public_key() -> None:
    key = VECTORS["identity"]["public_key"]
    for case in VECTORS["room_joins"]:
        proof = case["proof"]
        message = room_join_message(case["url"], case["room"], proof["ts"], proof["nonce"])
        assert message.decode() == case["message"]
        assert verify_signature(key, message, proof["proof"])
