"""Setting remote control up from the web page on this computer (ADR 0020).

These are loopback routes with the daemon's usual checks, never part of what a device may ask.
Whatever widens access is also confirmed in the system's own dialog."""

from collections.abc import Awaitable, Callable

from pydantic import BaseModel
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from plural.daemon.channel import is_local
from plural.daemon.confirm import Confirm, ConfirmUnavailable
from plural.daemon.folders import Folders
from plural.daemon.operations import Problem
from plural.daemon.remote.link import RemoteLink, computer_name
from plural.daemon.remote.store import RemoteStore, RemoteStoreError
from plural.protocol.remote import machine_id
from plural.security.tokens import TokenSigner

Handler = Callable[[Request], Awaitable[Response]]


class SetEnabled(BaseModel):
    enabled: bool


class ShareFolder(BaseModel):
    folder: str  # the id `/v1/folders/pick` gave


class RemoteRoutes:
    def __init__(
        self,
        *,
        store: RemoteStore,
        folders: Folders,
        confirm: Confirm,
        link: RemoteLink,
        signer: Callable[[], TokenSigner],
        relay: Callable[[], str],
        authorize: Callable[[Request], str],
    ) -> None:
        self._store = store
        self._folders = folders
        self._confirm = confirm
        self._link = link
        self._signer = signer
        self._relay = relay
        self._authorize = authorize

    def routes(self, guarded: Callable[[Handler], Handler]) -> list[Route]:
        return [
            Route("/v1/remote", guarded(self.status)),
            Route("/v1/remote", guarded(self.set_enabled), methods=["PUT"]),
            Route("/v1/remote/projects", guarded(self.share), methods=["POST"]),
            Route("/v1/remote/projects/{project}", guarded(self.unshare), methods=["DELETE"]),
            Route("/v1/remote/pair", guarded(self.pair), methods=["POST"]),
            Route("/v1/remote/devices/{device}", guarded(self.revoke), methods=["DELETE"]),
        ]

    async def status(self, request: Request) -> Response:
        self._authorize(request)
        local = is_local(request.scope)
        try:
            state = self._store.load()
        except RemoteStoreError as error:
            raise Problem(409, "remote_damaged", str(error)) from error
        return JSONResponse(
            {
                "enabled": state.enabled,
                "connected": self._link.connected,
                "computer": computer_name(),
                "devices": [
                    {
                        "key": d.key,
                        "name": d.name,
                        "added_at": d.added_at.isoformat(),
                        "expires_at": d.expires_at.isoformat() if d.expires_at else None,
                        "last_seen": d.last_seen.isoformat() if d.last_seen else None,
                    }
                    for d in state.devices
                ],
                # The whole path only for the apps on this computer; a page gets the name.
                "projects": [
                    {"id": p.id, "name": p.name, **({"path": p.path} if local else {})}
                    for p in state.projects
                ],
            }
        )

    async def set_enabled(self, request: Request) -> Response:
        email = self._authorize(request)
        asked = await _body(request, SetEnabled)
        if asked.enabled and not self._store.load().enabled:
            await self._confirmed(
                f"Let paired devices of {email} control Plural on this computer from anywhere?"
            )
        self._store.set_enabled(asked.enabled)
        return Response(status_code=204)

    async def share(self, request: Request) -> Response:
        self._authorize(request)
        asked = await _body(request, ShareFolder)
        folder = self._folders.get(asked.folder)
        if folder is None:
            raise Problem(400, "unknown_folder", "choose the folder again")
        await self._confirmed(
            f"Share the folder {folder} with your paired devices? "
            "They can run the agent there and approve what it does."
        )
        try:
            project = self._store.allow(folder)
        except RemoteStoreError as error:
            raise Problem(400, "bad_project", str(error)) from error
        return JSONResponse({"id": project.id, "name": project.name}, 201)

    async def unshare(self, request: Request) -> Response:
        self._authorize(request)
        if not self._store.forget(str(request.path_params["project"])):
            raise Problem(404, "no_project", "no such project")
        return Response(status_code=204)

    async def pair(self, request: Request) -> Response:
        """Opens a pairing. The page turns the answer into the code the other device scans."""
        self._authorize(request)
        if not self._store.load().enabled:
            raise Problem(409, "remote_off", "turn remote access on first")
        offer = self._store.open_offer("dialog")
        key = self._signer().verifier.public_b64()
        return JSONResponse(
            {
                "machine": machine_id(key),
                "key": key,
                "secret": offer.secret,
                "relay": self._relay(),
                "name": computer_name(),
                "expires_at": offer.expires_at.isoformat(),
            },
            201,
        )

    async def revoke(self, request: Request) -> Response:
        self._authorize(request)
        if self._store.revoke(str(request.path_params["device"])) is None:
            raise Problem(404, "no_device", "no such device")
        await self._link.drop_revoked()
        return Response(status_code=204)

    async def _confirmed(self, question: str) -> None:
        try:
            allowed = await self._confirm.ask(question)
        except ConfirmUnavailable as error:
            raise Problem(409, "no_confirm", str(error)) from error
        if not allowed:
            raise Problem(403, "denied", "this was not allowed on the computer")


async def _body[T: BaseModel](request: Request, model: type[T]) -> T:
    try:
        return model.model_validate_json(await request.body())
    except ValueError as error:
        raise Problem(400, "bad_request", "the request body is not valid") from error
