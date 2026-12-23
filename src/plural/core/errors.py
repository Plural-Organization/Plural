from typing import ClassVar

from plural.protocol.envelope import ErrorCode, ErrorInfo
from plural.protocol.models import Participant


class DomainError(Exception):
    code: ClassVar[ErrorCode] = ErrorCode.INTERNAL

    def info(self) -> ErrorInfo:
        return ErrorInfo(code=self.code, message=str(self) or self.code.value)


class Unauthorized(DomainError):
    code = ErrorCode.UNAUTHORIZED


class TokenExpired(Unauthorized):
    """Genuine and past its time, of somebody who still belongs to the room. `person` is who they
    are, when the token is proof enough to ask the host about them."""

    def __init__(self, person: Participant | None) -> None:
        super().__init__("token expired")
        self.person = person

    def info(self) -> ErrorInfo:
        return ErrorInfo(code=self.code, message=str(self), expired=True)


class Forbidden(DomainError):
    code = ErrorCode.FORBIDDEN


class Invalid(DomainError):
    code = ErrorCode.INVALID


class Conflict(DomainError):
    code = ErrorCode.CONFLICT


class NotFound(DomainError):
    code = ErrorCode.NOT_FOUND


class TryLater(DomainError):
    """No room for now. A client says why and comes back by itself, after a while."""

    code = ErrorCode.RATE_LIMITED
