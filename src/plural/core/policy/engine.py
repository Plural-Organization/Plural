import re
from collections.abc import Mapping
from typing import Final, Self

from plural.core.policy.destructive import destroys
from plural.core.policy.rules import DEFAULT_RULES, RuleSet
from plural.core.provenance import is_guest_originated
from plural.protocol.models import (
    Model,
    Origin,
    PermissionMode,
    PolicyAction,
    Provenance,
    Role,
    ToolRisk,
    Usage,
)

COMPOUND_SHELL: Final = re.compile(r"[;&|`$<>()\n]")
# The scheme and host of a page's address, as written: a plain host, so nothing in it is a wildcard.
SITE: Final = re.compile(r"(?i:https?)://[A-Za-z0-9.-]+(?::[0-9]+)?(?=[/?#]|$)")
PLAN_MODE: Final = (
    "plan mode is on, so nothing may change yet. Keep researching with read-only tools, then "
    "reply with a concrete plan and wait for the host to approve it"
)
READ_ONLY: Final = (
    "this run only reads: a colleague's question is being checked for an answer, so nothing may "
    "change and nothing may be sent anywhere. Study with read-only tools, then reply with the "
    "answer"
)
PROTECTED: Final = (
    "this changes a file that makes other programs run things (git hooks, CI, editor or agent "
    "settings): only a run the host started may change it, after the host approves"
)
GUEST_BUDGET: Final = "the token budget for a run started by a guest is used up"
UNLOCKED: Final[dict[PermissionMode, frozenset[ToolRisk]]] = {
    PermissionMode.ACCEPT_EDITS: frozenset({ToolRisk.WRITE}),
    PermissionMode.SANDBOX: frozenset({ToolRisk.WRITE}),
    PermissionMode.AUTO: frozenset({ToolRisk.WRITE, ToolRisk.EXEC}),
    PermissionMode.DANGER: frozenset({ToolRisk.WRITE, ToolRisk.EXEC}),
}


class ToolInvocation(Model):
    name: str
    risk: ToolRisk
    subject: str
    # It changes a file that makes other programs run things.
    protected: bool = False
    # It would run in the box: no network, no change outside the project.
    boxed: bool = False
    # It reads as harmless, but here it would run programs that the project names.
    runs_programs: bool = False


class Decision(Model):
    action: PolicyAction
    reason: str
    suggested_patterns: tuple[str, ...] = ()
    destructive: bool = False  # asked because of what the command does, whatever the mode


class Policy(Model):
    rules: RuleSet = DEFAULT_RULES
    session: RuleSet = RuleSet()
    guest_taint: frozenset[ToolRisk] = frozenset({ToolRisk.WRITE, ToolRisk.EXEC})
    default: PolicyAction = PolicyAction.ASK
    mode: PermissionMode = PermissionMode.DEFAULT
    guest_run_tokens: int | None = None
    # Participants the host trusts: their own runs go as in danger mode.
    trusted: frozenset[str] = frozenset()

    def with_session(self, session: RuleSet) -> Self:
        return self.model_copy(update={"session": session})

    def with_mode(self, mode: PermissionMode) -> Self:
        return self.model_copy(update={"mode": mode})

    def with_trusted(self, trusted: frozenset[str]) -> Self:
        return self.model_copy(update={"trusted": trusted})


def effective_mode(policy: Policy, provenance: Provenance) -> PermissionMode:
    """The room's mode, or danger mode for a run that only a trusted participant started. Plan mode
    holds for everyone; a colleague's inbox item and a run another guest joined are never
    trusted."""
    if (
        policy.mode is not PermissionMode.PLAN
        and provenance.initiator_id in policy.trusted
        and provenance.initiator_role is Role.PARTICIPANT
        and provenance.origin is not Origin.INBOX
        and not provenance.mixed
    ):
        return PermissionMode.DANGER
    return policy.mode


# The organization's pages and its channel's chat, read or suggested to through the hub as the
# host. A guest may not be in the organization at all (a room link reaches anyone), so a run a
# guest started asks the host before it reads or adds to them, as for a change.
TEAM_CONTENT: frozenset[str] = frozenset(
    {
        "context_search",
        "context_read",
        "context_propose",
        "channel_read",
        "task_list",
        "file_list",
        "file_read",
        "file_save",
    }
)
# A server on the host's computer answers a guest through the preview as if the host asked it,
# so a run a guest started asks the host before it shares one.
HOST_REACH: frozenset[str] = TEAM_CONTENT | {
    "preview",
    "browser_open",
    "browser_look",
    "browser_act",
}
# Reading the web, and working in its pages. A mode that lets commands run unasked answers for
# these too, as a command could open the same page.
WEB: frozenset[str] = frozenset({"web_search", "web_fetch", "browser_open", "browser_act"})
# What outlives the run: the host answers for each one, in every mode. A yes to what this run does
# is not a yes to what every later session of the project reads.
STANDING: Final[Mapping[str, str]] = {
    "remember": "every later session here will read it",
    "skill_install": "later sessions will follow it",
    "task_create": "the whole channel will read it as the host's own",
    "task_attach": "the whole channel will open it as the host's own",
    "task_hand_over": "the work leaves this computer, and the whole channel will read the note",
    "task_decline": "the colleague will be told that the host said no",
    "file_send": "the whole channel will open it as the host's own",
    "task_change": "the whole channel will see it as the host's own act",
    "file_note": "the whole channel will read it as the host's own",
    "channel_send": "the whole channel will read it as the host's own",
    "inbox_answer": "a colleague will read it as the host's own",
}
# The host's own inbox and screen, and what is done in their name by a word: a guest's words never
# reach these, not even with the host's yes, in any mode or with any trust.
HOST_OWN: frozenset[str] = frozenset(
    {
        "open_in_plural",
        "inbox_list",
        "inbox_answer",
        "task_change",
        "file_note",
        "channel_send",
    }
)
HOST_OWN_REFUSED: Final = (
    "only a run the host started may do this: it is the host's own inbox, screen or name in a "
    "channel. Say so, and the host can ask for it"
)
# An MCP server runs on the host's computer with the host's credentials, so only the host adds
# one: the agent may propose it in a run the host started, and the host answers each time.
HOST_ONLY: frozenset[str] = frozenset({"mcp_add"})
HOST_ONLY_REFUSED: Final = (
    "only a run the host started may connect an MCP server. Tell the host which server and "
    "why, and they can add it in the MCP panel"
)


def evaluate(policy: Policy, invocation: ToolInvocation, provenance: Provenance) -> Decision:
    # Before any rule, mode or approval: a run that may only read has no tool that changes or sends.
    if provenance.read_only and invocation.risk is not ToolRisk.READ:
        return Decision(action=PolicyAction.DENY, reason=READ_ONLY)
    base = policy.rules.resolve(invocation.name, invocation.subject)
    if base is PolicyAction.DENY:
        return Decision(action=PolicyAction.DENY, reason="denied by policy rule")
    session = policy.session.resolve(invocation.name, invocation.subject)
    action = session or base or policy.default
    reason = "session rule" if session else "policy rule" if base else "default"
    if invocation.runs_programs and session is None:
        # The rule that lets it pass is about the command's words, not about what it runs here.
        action, reason = policy.default, "runs programs the project names"
    if policy.mode is PermissionMode.PLAN and _changes_things(invocation, action):
        return Decision(action=PolicyAction.DENY, reason=PLAN_MODE)
    if invocation.protected:
        # No mode, rule or trust lets it pass unasked, and a guest's words never reach it.
        if is_guest_originated(provenance):
            return Decision(action=PolicyAction.DENY, reason=PROTECTED)
        if action is PolicyAction.DENY:
            return Decision(action=action, reason=reason)
        return Decision(action=PolicyAction.ASK, reason="protected file")
    if invocation.name in HOST_ONLY:
        # Like a protected file: no mode, rule or trust answers for the host.
        if is_guest_originated(provenance):
            return Decision(action=PolicyAction.DENY, reason=HOST_ONLY_REFUSED)
        if action is PolicyAction.DENY:
            return Decision(action=action, reason=reason)
        return Decision(action=PolicyAction.ASK, reason="connects a server to this computer")
    if invocation.name in HOST_OWN and is_guest_originated(provenance):
        return Decision(action=PolicyAction.DENY, reason=HOST_OWN_REFUSED)
    # Only bash runs its subject: a sub-agent's or a teammate's task is prose that may speak of it.
    if invocation.name == "bash" and (harm := destroys(invocation.subject)) is not None:
        # Like a protected file: no mode, rule or trust carries it past the host. No pattern is
        # offered, so "always" remembers nothing: the next one asks again.
        if action is PolicyAction.DENY:
            return Decision(action=action, reason=reason)
        return Decision(
            action=PolicyAction.ASK,
            reason=f"{harm} and cannot be undone",
            destructive=True,
        )
    if invocation.name in STANDING:
        if action is PolicyAction.DENY:
            return Decision(action=action, reason=reason)
        return Decision(action=PolicyAction.ASK, reason=STANDING[invocation.name], destructive=True)
    mode = effective_mode(policy, provenance)
    unlocked = invocation.risk in UNLOCKED.get(mode, frozenset())
    if policy.mode is PermissionMode.SANDBOX and invocation.name == "bash":
        # The box is why commands go unasked: out of it, a trusted participant's asks too.
        unlocked = invocation.boxed
    if invocation.name in WEB:
        unlocked = _web_unasked(policy, mode, provenance)
    if action is PolicyAction.ASK and unlocked:
        action, reason = (
            (PolicyAction.ALLOW, "trusted participant")
            if mode is not policy.mode
            else (PolicyAction.ALLOW, f"{mode} mode")
        )
    if action is PolicyAction.ALLOW:
        if (
            (invocation.risk in policy.guest_taint or invocation.name in HOST_REACH)
            and is_guest_originated(provenance)
            # Danger mode lets a guest's turn go unasked, never a colleague's inbox item (ADR 0026).
            and (mode is not PermissionMode.DANGER or provenance.origin is Origin.INBOX)
        ):
            action, reason = PolicyAction.ASK, "guest-originated turn"
        elif (
            invocation.risk is ToolRisk.EXEC
            and COMPOUND_SHELL.search(invocation.subject)
            and not unlocked
        ):
            action, reason = PolicyAction.ASK, "compound shell command"
    suggested = suggest_patterns(invocation) if action is PolicyAction.ASK else ()
    return Decision(action=action, reason=reason, suggested_patterns=suggested)


def _web_unasked(policy: Policy, mode: PermissionMode, provenance: Provenance) -> bool:
    """Whether the mode lets a run read the web. What a guest asks for could carry what the agent
    has read here out in an address, so auto mode covers the host's own runs only."""
    if policy.mode is PermissionMode.SANDBOX:
        return False  # what runs unasked there has no network
    if mode is PermissionMode.DANGER:
        return provenance.origin is not Origin.INBOX
    return mode is PermissionMode.AUTO and not is_guest_originated(provenance)


def team_content_unasked(policy: Policy, provenance: Provenance) -> bool:
    """Whether a run reads the team's pages and chat without the host being asked.

    The same rule `evaluate` holds the `TEAM_CONTENT` tools to, for what reaches the model with
    no tool call at all: the pinned pages and the channel's chat in the system prompt. A guest
    who asks the agent to repeat its instructions would otherwise be told what the tools ask
    the host about first."""
    if not is_guest_originated(provenance):
        return True
    # Danger mode lets a guest's turn go unasked, never a colleague's inbox item (ADR 0026).
    return (
        effective_mode(policy, provenance) is PermissionMode.DANGER
        and provenance.origin is not Origin.INBOX
    )


def run_limit(policy: Policy, usage: Usage, provenance: Provenance) -> str | None:
    if policy.guest_run_tokens is None or not is_guest_originated(provenance):
        return None
    # Cache reads cost a fraction of fresh input, so they do not count against the budget.
    billed = usage.input_tokens + usage.cache_write_tokens + usage.output_tokens
    return GUEST_BUDGET if billed >= policy.guest_run_tokens else None


def _changes_things(invocation: ToolInvocation, action: PolicyAction) -> bool:
    if invocation.risk is ToolRisk.WRITE:
        return True
    if invocation.risk is ToolRisk.EXEC:
        return action is not PolicyAction.ALLOW or bool(COMPOUND_SHELL.search(invocation.subject))
    return False


def suggest_patterns(invocation: ToolInvocation) -> tuple[str, ...]:
    """What "for the session" remembers. The same page or search is seldom asked for twice, so it is
    the page's whole site, and every search."""
    if invocation.name == "web_search":
        return ("*",)
    if invocation.name == "browser_act":
        return (f"{invocation.subject.split(' ', 1)[0]} *",)
    if (
        invocation.name in ("web_fetch", "browser_open")
        and (site := SITE.match(invocation.subject)) is not None
    ):
        whole = f"{site[0]}/*"
        if invocation.subject.startswith(f"{site[0]}/"):
            return (whole,)
        return (invocation.subject, whole)
    if invocation.risk is not ToolRisk.EXEC:
        return (invocation.subject,)
    if COMPOUND_SHELL.search(invocation.subject):
        return (invocation.subject,)
    tokens = invocation.subject.split()
    return (f"{' '.join(tokens[:2])}*",) if tokens else ()
