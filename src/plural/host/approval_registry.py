import asyncio

from plural.protocol.models import ApprovalDecision


class ApprovalRegistry:
    def __init__(self) -> None:
        self._waiting: dict[str, asyncio.Future[ApprovalDecision | None]] = {}

    def open(self, approval_id: str) -> asyncio.Future[ApprovalDecision | None]:
        loop = asyncio.get_running_loop()
        future: asyncio.Future[ApprovalDecision | None] = loop.create_future()
        self._waiting[approval_id] = future
        return future

    def resolve(self, approval_id: str, decision: ApprovalDecision | None) -> bool:
        """`decision` is None when nobody answered in time."""
        future = self._waiting.pop(approval_id, None)
        if future is None or future.done():
            return False
        future.set_result(decision)
        return True

    def discard(self, approval_id: str) -> None:
        self._waiting.pop(approval_id, None)
