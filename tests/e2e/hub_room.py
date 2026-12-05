"""A shared room for the TypeScript client's end-to-end test (client/test/hub-room.test.ts): the
fake hub with an owner and a member, and a real host on the relay named on the command line.

Prints one JSON line when ready and serves until stdin closes.
"""

import asyncio
import json
import sys
import tempfile
from contextlib import suppress
from pathlib import Path

from plural.host.account import AccountStore
from plural.host.bootstrap import build_host
from plural.host.config import HostSettings
from plural.host.hub import HubClient
from plural.protocol.hub import SharedRoomUpdate
from tests.integration.test_hub_host import OWNER, serving, sign_in


async def main(relay: str) -> None:
    with serving(relays=(relay,)) as hub, tempfile.TemporaryDirectory() as folder:
        data, workspace = Path(folder) / "data", Path(folder) / "ws"
        workspace.mkdir()
        sign_in(data, hub.url)
        invite = hub.direct.post(
            f"/v1/orgs/{hub.org}/invites", headers=OWNER, json={"max_uses": 1}
        ).json()["code"]
        hub.direct.post(
            f"/v1/invites/{invite}/accept",
            headers={"x-plural-fake-account": "a_mem"},
            json={"name": "Mem"},
        ).raise_for_status()
        host = await build_host(
            HostSettings(workspace=workspace, data_dir=data, channel=hub.channel, relay_url=relay)
        )
        assert host.shown is not None
        await host.shown.step()
        # A host never publishes a loopback address, so the test writes it, as that host. Its
        # heartbeat is not run here, which would take the address off again.
        url = f"{relay}/{host.room}"
        await HubClient(AccountStore(data)).request(
            "PATCH", f"/v1/channels/{hub.channel}/rooms/{host.room}", SharedRoomUpdate(url=url)
        )
        serve = asyncio.create_task(host.serve())
        print(json.dumps({"hub": hub.url, "channel": hub.channel, "room": host.room}), flush=True)
        await asyncio.to_thread(sys.stdin.read)
        serve.cancel()
        with suppress(asyncio.CancelledError):
            await serve
        await host.close()


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
