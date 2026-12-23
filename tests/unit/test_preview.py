import asyncio

import pytest

from plural.core.policy.engine import Policy, ToolInvocation, evaluate
from plural.core.provenance import direct, from_proposal
from plural.host.preview import (
    BRIDGE_LOADER,
    MAX_CONCURRENT,
    MAX_RESPONSE_BYTES,
    PreviewError,
    PreviewProxy,
    resource_path,
)
from plural.protocol.models import PermissionMode, PolicyAction, Role, ToolRisk
from plural.protocol.preview import (
    LocalTarget,
    PreviewAddressError,
    PreviewTarget,
    SiteTarget,
    preview_target,
)


@pytest.mark.parametrize(
    "path",
    [
        "http://example.com",
        "//example.com/x",
        "/x%0d%0aHost:x",
        "/a\\b",
        "/.env",
        "/.env.local",
        "/%2e%2e/a",
        "/.git/config",
        "/.GIT/config",
        "/.npmrc",
        "/__open-in-editor?file=a",
        "/@fs/etc/passwd",
        "/app/@fs/etc/passwd",
        "/app/__open-in-editor?file=a",
        "/x#fragment",
        "/.vite/deps/react.js",
        "/node_modules/.vite/../.env",
        "/node_modules/.vite/deps/%2e%2e/%2e%2e/.env",
        "/node_modules/.cache/x.js",
        "/other/.vite/deps/react.js",
    ],
)
def test_preview_rejects_authorities_controls_and_private_paths(path: str) -> None:
    with pytest.raises(PreviewError):
        resource_path(path)


def test_preview_serves_the_libraries_vite_bundles_for_the_browser() -> None:
    path = "/node_modules/.vite/deps/react.js?v=ab12"
    assert resource_path(path) == path
    assert resource_path("/app/node_modules/.vite/deps/_metadata.json") == (
        "/app/node_modules/.vite/deps/_metadata.json"
    )


def test_preview_keeps_encoded_paths_and_queries() -> None:
    assert resource_path("/assets/a%20b.svg?v=2") == "/assets/a%20b.svg?v=2"


async def _serve_once(
    status: int, headers: bytes, body: bytes, requests: list[bytes]
) -> asyncio.Server:
    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        requests.append(await reader.readuntil(b"\r\n\r\n"))
        writer.write(
            f"HTTP/1.1 {status} Test\r\nContent-Length: {len(body)}\r\n".encode()
            + headers
            + b"Connection: close\r\n\r\n"
            + body
        )
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    return await asyncio.start_server(serve, "127.0.0.1", 0)


def _proxy(port: int, online: bool = True, viewer: bool = False) -> tuple[PreviewProxy, str]:
    proxy = PreviewProxy(
        "r_1", online=lambda _participant: online, only_watches=lambda _participant: viewer
    )
    proxy.share(port)
    return proxy, "/" + proxy.grant("p_1")


async def test_preview_passes_requests_as_from_the_app_and_keeps_answers_under_the_link() -> None:
    requests: list[bytes] = []
    page = b"<html><head><title>x</title></head><body>hi</body></html>"
    headers = b"Content-Type: text/html\r\nLocation: /next\r\n"
    async with await _serve_once(302, headers, page, requests) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1])
        reply = await proxy.handle(
            "POST",
            link + "form?a=1",
            [
                ("Origin", "https://relay.example"),
                ("Referer", f"https://relay.example{link}home"),
                ("Cookie", "sid=1"),
                ("X-Forwarded-For", "1.2.3.4"),
            ],
            b"name=x",
        )
    assert reply.status == 302
    assert dict(reply.headers)["location"] == link + "next"
    assert reply.body.index(BRIDGE_LOADER.encode()) > reply.body.index(b"<head>")
    sent = requests[0].decode().lower()
    assert sent.startswith("post /form?a=1 http/1.1\r\n")
    assert "host: localhost:" in sent
    assert "origin: http://localhost:" in sent
    assert "referer: http://localhost:" in sent
    assert sent.count("/home") == 1
    assert "relay.example" not in sent
    assert "x-forwarded-for" not in sent
    assert "cookie: sid=1" in sent


async def test_a_viewer_only_looks_at_the_preview() -> None:
    requests: list[bytes] = []
    async with await _serve_once(200, b"", b"hi", requests) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1], viewer=True)
        for method in ("POST", "PUT", "PATCH", "DELETE", "OPTIONS"):
            assert (await proxy.handle(method, link + "users/1", [], b"")).status == 403
        assert (await proxy.handle("GET", link, [], b"")).body == b"hi"
    assert [request.split()[0] for request in requests] == [b"GET"]


async def test_preview_scopes_cookies_and_drops_framing_headers() -> None:
    headers = b"Set-Cookie: sid=1; Path=/; Domain=localhost; HttpOnly\r\nX-Frame-Options: DENY\r\n"
    async with await _serve_once(200, headers, b"ok", []) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1])
        reply = await proxy.handle("GET", link, [], b"")
    kept = dict(reply.headers)
    assert "x-frame-options" not in kept
    cookie = kept["set-cookie"]
    assert cookie.startswith("sid=1")
    assert f"Path={link.rstrip('/')}/" in cookie
    assert "Domain" not in cookie
    assert "HttpOnly" in cookie


@pytest.mark.parametrize(
    ("target", "status"),
    [
        ("/p/r_2/{secret}/", 404),
        ("/p/r_1/wrong/", 404),
        ("/p/r_1/{secret}/.env", 403),
        ("/p/r_1/{secret}/__nextjs_launch-editor", 403),
    ],
)
async def test_preview_refuses_other_links_and_private_paths(target: str, status: int) -> None:
    proxy, link = _proxy(1)
    secret = link.split("/")[3]
    reply = await proxy.handle("GET", target.format(secret=secret), [], b"")
    assert reply.status == status


async def test_a_link_ends_with_its_holder_and_with_the_share() -> None:
    offline, link = _proxy(1, online=False)
    assert (await offline.handle("GET", link, [], b"")).status == 404
    proxy, link = _proxy(1)
    assert proxy.grant("p_1") == link[1:]
    proxy.share(2)
    assert (await proxy.handle("GET", link, [], b"")).status == 404
    assert proxy.grant("p_1") != link[1:]


@pytest.mark.parametrize(
    ("headers", "body"),
    [
        (b"Content-Encoding: gzip\r\n", b"compressed"),
        (b"", b"x" * (MAX_RESPONSE_BYTES + 1)),
    ],
)
async def test_preview_answers_are_bounded(headers: bytes, body: bytes) -> None:
    async with await _serve_once(200, headers, body, []) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1])
        reply = await proxy.handle("GET", link, [], b"")
    assert reply.status == 502


@pytest.mark.parametrize(
    ("page", "after"),
    [
        (b"<!DOCTYPE html><html lang=en><body>x", b"<html lang=en>"),
        (b"<!doctype html><p>x", b"<!doctype html>"),
        (b"<p>x", b""),
    ],
)
async def test_the_bridge_loader_keeps_the_doctype_first(page: bytes, after: bytes) -> None:
    async with await _serve_once(200, b"Content-Type: text/html\r\n", page, []) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1])
        reply = await proxy.handle("GET", link, [], b"")
    at = page.index(after) + len(after)
    assert reply.body == page[:at] + BRIDGE_LOADER.encode() + page[at:]


async def test_a_burst_of_requests_waits_instead_of_failing() -> None:
    served = 0

    async def serve(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        nonlocal served
        await reader.readuntil(b"\r\n\r\n")
        await asyncio.sleep(0.05)
        served += 1
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
        await writer.drain()
        writer.close()

    async with await asyncio.start_server(serve, "127.0.0.1", 0) as server:
        proxy, link = _proxy(server.sockets[0].getsockname()[1])
        replies = await asyncio.gather(
            *(
                proxy.handle("GET", f"{link}m{index}.js", [], b"")
                for index in range(MAX_CONCURRENT * 3)
            )
        )
    assert [reply.status for reply in replies] == [200] * (MAX_CONCURRENT * 3)
    assert served == MAX_CONCURRENT * 3


@pytest.mark.parametrize(
    ("raw", "target"),
    [
        ("http://localhost:3000/docs?x=1#top", LocalTarget(3000, "/docs?x=1")),
        ("http://LOCALHOST:5173", LocalTarget(5173)),
        ("http://127.0.0.1:8080/a b".replace(" ", "%20"), LocalTarget(8080, "/a%20b")),
        ("http://[::1]:4000/", LocalTarget(4000)),
        ("http://app.localhost:4000/x", LocalTarget(4000, "/x")),
        ("http://0.0.0.0", LocalTarget(80)),
        ("https://Example.com", SiteTarget("https://example.com/", "example.com")),
        (
            "http://example.com:8080/p?q=1#f",
            SiteTarget("http://example.com:8080/p?q=1#f", "example.com"),
        ),
        ("https://еxample.com/", SiteTarget("https://xn--xample-2of.com/", "xn--xample-2of.com")),
    ],
)
def test_a_preview_address_is_the_hosts_server_or_a_site(raw: str, target: PreviewTarget) -> None:
    assert preview_target(raw) == target


@pytest.mark.parametrize(
    "raw",
    [
        "",
        "javascript:alert(1)",
        "JavaScript://example.com/%0aalert(1)",
        "data:text/html,hi",
        "file:///etc/passwd",
        "ftp://example.com",
        "//example.com",
        "example.com",
        "http:example.com",
        "https://user@example.com",
        "https://user:pw@example.com",
        "https://localhost:3000",
        "http://example.com:99999",
        "http://exa mple.com",
        "http://example.com/\n",
        "http://example.com\\@evil.com",
        "https://example.com/" + "a" * 2048,
    ],
)
def test_a_preview_address_is_refused(raw: str) -> None:
    with pytest.raises(PreviewAddressError):
        preview_target(raw)


GUEST = from_proposal("p_alia", Role.PARTICIPANT)


def _preview_action(
    _name: str, risk: ToolRisk, subject: str, *, guest: bool = False
) -> PolicyAction:
    provenance = GUEST if guest else direct("p_host", Role.HOST)
    return evaluate(
        Policy(), ToolInvocation(name="preview", risk=risk, subject=subject), provenance
    ).action


def test_a_guest_run_asks_before_it_shares_a_local_server() -> None:
    assert _preview_action("preview", ToolRisk.READ, "localhost:3000/") is PolicyAction.ALLOW
    assert (
        _preview_action("preview", ToolRisk.READ, "localhost:3000/", guest=True) is PolicyAction.ASK
    )
    accept = Policy(mode=PermissionMode.ACCEPT_EDITS)
    invocation = ToolInvocation(name="preview", risk=ToolRisk.READ, subject="localhost:3000/")
    assert evaluate(accept, invocation, GUEST).action is PolicyAction.ASK
