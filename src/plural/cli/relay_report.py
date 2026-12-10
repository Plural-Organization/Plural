import json
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

import typer
from rich.console import Console
from rich.table import Table

from plural.relay.report import WEEKS_AFTER, Report, read, signed_in_hosts, summarize

console = Console()


def relay_report(
    journal: Annotated[
        Path,
        typer.Option(help="The journal a relay wrote.", envvar="PLURAL_RELAY_JOURNAL"),
    ],
    exclude: Annotated[
        list[str] | None,
        typer.Option(help="A host to leave out, as the report shows it. Your own, usually."),
    ] = None,
    as_json: Annotated[bool, typer.Option("--json", help="Print JSON.")] = False,
) -> None:
    """Who used a relay, who came back and who brought someone else."""
    if not journal.is_file():
        console.print(f"[red]No journal at {journal}.[/red]")
        raise typer.Exit(1)
    report = summarize(
        read(journal),
        datetime.now(UTC).date(),
        signed_in=signed_in_hosts(journal),
        exclude=exclude or (),
    )
    if as_json:
        typer.echo(json.dumps(asdict(report), default=str, indent=2))
        return
    _print(report)


def _print(report: Report) -> None:
    total = len(report.hosts)
    if not total:
        console.print("The journal has no hosts yet.")
        return
    console.print(
        f"{total} hosts. {report.came_back} came back on another day, "
        f"{report.shared_once} had a guest from another address, "
        f"{report.shared_again} of them on more than one day."
    )
    weeks = Table(title="By the week a host was first seen")
    for name in (
        "week of",
        "hosts",
        "had a guest",
        *(f"+{n} wk" for n in range(1, WEEKS_AFTER + 1)),
    ):
        weeks.add_column(name, justify="right")
    for cohort in report.cohorts:
        weeks.add_row(
            cohort.week.isoformat(),
            str(cohort.hosts),
            str(cohort.shared),
            *("" if count is None else str(count) for count in cohort.returned),
        )
    console.print(weeks)
    hosts = Table(title="Hosts")
    for name in ("host", "first", "last"):
        hosts.add_column(name, no_wrap=True)
    for name in ("days", "days with a guest", "guest addresses", "account"):
        hosts.add_column(name, justify="right")
    for row in report.hosts:
        hosts.add_row(
            row.host,
            row.first_day.isoformat(),
            row.last_day.isoformat(),
            str(row.active_days),
            str(row.shared_days),
            str(row.guest_addresses),
            "yes" if row.signed_in else "",
        )
    console.print(hosts)
