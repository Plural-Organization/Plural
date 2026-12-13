"""Runs the fake hub on this computer, to try the apps without the real service.

    python -m plural.fake_hub --link a_dev=/tmp/plural-a --relay ws://relay.localtest.me:8787

It listens on loopback only and keeps everything in memory: a restart forgets the organizations.
CONTRIBUTING.md has the whole local setup.
"""

import argparse
import re
from pathlib import Path

import uvicorn

from plural.fake_hub.app import create_app
from plural.fake_hub.local import for_browser, link_computer

ACCOUNT = re.compile(r"a_[A-Za-z0-9]+")


def _linked(value: str) -> tuple[str, Path]:
    account, separator, data = value.partition("=")
    if not separator or not data or not ACCOUNT.fullmatch(account):
        raise argparse.ArgumentTypeError("say it as a_name=DATA_DIR")
    return account, Path(data)


def _page(value: str) -> tuple[str, str | None]:
    origin, separator, account = value.partition("=")
    if separator and not ACCOUNT.fullmatch(account):
        raise argparse.ArgumentTypeError("say it as URL or URL=a_name")
    return origin, account or None


def main() -> None:
    parser = argparse.ArgumentParser(prog="python -m plural.fake_hub", description=__doc__)
    parser.add_argument("--port", type=int, default=8790)
    parser.add_argument("--relay", action="append", default=[], help="a relay rooms may be on")
    parser.add_argument(
        "--origin",
        action="append",
        default=[],
        type=_page,
        metavar="URL[=a_name]",
        help="a browser page to serve, signed in as the first linked account or as a_name",
    )
    parser.add_argument(
        "--link",
        action="append",
        default=[],
        type=_linked,
        metavar="a_name=DATA_DIR",
        help="sign that data directory in to this hub",
    )
    parser.add_argument(
        "--private-connectors",
        action="store_true",
        help="let connectors be at local or private addresses, for an MCP server on this computer",
    )
    options = parser.parse_args()
    url = f"http://127.0.0.1:{options.port}"
    app = create_app(relays=tuple(options.relay), private_connectors=options.private_connectors)
    for account, data in options.link:
        try:
            link_computer(data, url, account, key=app.state.hub.key)
        except ValueError as error:
            parser.error(str(error))
        print(f"{data} is signed in as {account}")
    page = options.link[0][0] if options.link else "a_dev"
    origins = tuple(origin for origin, _ in options.origin)
    accounts = {origin: account for origin, account in options.origin if account}
    served = for_browser(app, origins, page, accounts) if origins else app
    print(f"Fake hub on {url}")
    uvicorn.run(served, host="127.0.0.1", port=options.port, log_level="warning")


if __name__ == "__main__":
    main()
