"""What the shared preview may show: a server on the host's computer, or a web page by its address.

A loopback address (`http://localhost:3000/docs`) is the host's own server, so it becomes the port
and the path, and guests reach it through the relay. Any other address is a site each viewer's
browser loads itself; the relay and the host never fetch it.
"""

import ipaddress
from dataclasses import dataclass
from typing import Final
from urllib.parse import quote, urlsplit, urlunsplit

PREVIEW_URL_CHARS: Final = 2048
PREVIEW_TITLE_CHARS: Final = 80
_SCHEMES: Final = frozenset({"http", "https"})
# Kept as written in a path and query; anything else is percent-encoded.
_PATH_SAFE: Final = "/?&=%:@!$'()*+,;~-._"


@dataclass(frozen=True, slots=True)
class LocalTarget:
    port: int
    path: str = "/"

    @property
    def address(self) -> str:
        return f"localhost:{self.port}{'' if self.path == '/' else self.path}"


@dataclass(frozen=True, slots=True)
class SiteTarget:
    url: str
    host: str


type PreviewTarget = LocalTarget | SiteTarget


class PreviewAddressError(ValueError):
    pass


def is_loopback(host: str) -> bool:
    host = host.lower().rstrip(".")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_unspecified


def preview_target(raw: str) -> PreviewTarget:
    """Checks an address for the preview: absolute http(s), no credentials, at most 2048 chars."""
    if len(raw) > PREVIEW_URL_CHARS:
        raise PreviewAddressError(f"the address is longer than {PREVIEW_URL_CHARS} characters")
    if not raw or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in raw):
        raise PreviewAddressError("the address has spaces or control characters")
    if "\\" in raw:
        raise PreviewAddressError("the address has a backslash")
    parts = urlsplit(raw)
    scheme = parts.scheme.lower()
    if scheme not in _SCHEMES:
        raise PreviewAddressError("only http and https addresses open in the preview")
    if "@" in parts.netloc:
        raise PreviewAddressError("an address with a user name or password is refused")
    host = parts.hostname
    if not host or not raw[len(parts.scheme) :].startswith("://"):
        raise PreviewAddressError("the address has no host")
    try:
        port = parts.port
    except ValueError:
        raise PreviewAddressError("the address has an invalid port") from None
    path = quote(parts.path or "/", safe=_PATH_SAFE)
    query = quote(parts.query, safe=_PATH_SAFE)
    if is_loopback(host):
        if scheme != "http":
            raise PreviewAddressError("a server on this computer opens over http")
        if port == 0:
            raise PreviewAddressError("the address has an invalid port")
        return LocalTarget(port=port or 80, path=path + (f"?{query}" if query else ""))
    try:
        # A look-alike name shows as its xn-- form, as browsers' address bars do.
        ascii_host = host.encode("idna").decode("ascii")
    except UnicodeError:
        raise PreviewAddressError("the address has an invalid host name") from None
    netloc = f"[{ascii_host}]" if ":" in ascii_host else ascii_host
    if port is not None:
        netloc += f":{port}"
    url = urlunsplit((scheme, netloc, path, query, quote(parts.fragment, safe=_PATH_SAFE + "#")))
    if len(url) > PREVIEW_URL_CHARS:
        raise PreviewAddressError(f"the address is longer than {PREVIEW_URL_CHARS} characters")
    return SiteTarget(url=url, host=ascii_host)
