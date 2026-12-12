from plural.protocol.models import Origin, Provenance, Role


def direct(initiator_id: str, role: Role) -> Provenance:
    return Provenance(initiator_id=initiator_id, initiator_role=role, origin=Origin.DIRECT)


def from_proposal(author_id: str, role: Role) -> Provenance:
    return Provenance(initiator_id=author_id, initiator_role=role, origin=Origin.PROPOSAL)


def from_inbox(
    sender_id: str, role: Role, *, read_only: bool = False, handoff: bool = False
) -> Provenance:
    """A colleague's item put to work. The sender is its initiator, never the host who said go."""
    return Provenance(
        initiator_id=sender_id,
        initiator_role=role,
        origin=Origin.INBOX,
        read_only=read_only,
        handoff=handoff,
    )


GUEST_ORIGINS = frozenset({Origin.PROPOSAL, Origin.INBOX})


def is_guest_originated(provenance: Provenance) -> bool:
    return provenance.origin in GUEST_ORIGINS or provenance.initiator_role is not Role.HOST


def merge(current: Provenance, incoming: Provenance) -> Provenance:
    merged = _merge(current, incoming)
    # Once a run may only read, whatever joins it may only read too.
    if (current.read_only or incoming.read_only) and not merged.read_only:
        return merged.model_copy(update={"read_only": True})
    return merged


def _merge(current: Provenance, incoming: Provenance) -> Provenance:
    merged = _pick(current, incoming)
    # Trust is one person's: once someone else's prompt joins a guest's run, it no longer covers it.
    mixed = (
        current.mixed
        or incoming.mixed
        or (
            is_guest_originated(current)
            and is_guest_originated(incoming)
            and current.initiator_id != incoming.initiator_id
        )
    )
    return merged.model_copy(update={"mixed": True}) if mixed and not merged.mixed else merged


def _pick(current: Provenance, incoming: Provenance) -> Provenance:
    # An inbox item outranks other guests: danger mode may trust them, never it.
    if current.origin is not Origin.INBOX and incoming.origin is Origin.INBOX:
        return incoming
    if is_guest_originated(current) or not is_guest_originated(incoming):
        return current
    return incoming
