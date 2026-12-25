# Benchmarks

## Speed

How fast the harness is with an instant fake model. No network and no cost; CI runs it.

    uv run python -m benchmarks.speed           # print the numbers
    uv run python -m benchmarks.speed --check   # fail on a slowdown
    uv run python -m benchmarks.speed --save    # make these numbers the baseline

Each case keeps the best of five rounds. `--check` scales `baseline.json` by a short calibration
run, so another machine compares fairly, and allows three times the baseline. A case over the limit
is measured once more before the check fails. Save a new baseline in the PR that makes something
slower on purpose.

`prompt_direct` is set by hand, not by `--save`: on 2026-12-24 CI measured the same code at 7.6 to 11.1 ms
at the baseline's calibration, so 4.2 puts its limit at 12.6 ms, 13% over the slowest run.

## Retrieval

How well a search over the team's context (ADR 0027) finds the page an agent needs. No model and
no cost; CI runs it.

    uv run python -m benchmarks.retrieval           # print the numbers
    uv run python -m benchmarks.retrieval --check   # fail when an exact query misses

Nineteen pages in English, Russian, Kazakh and Chinese and 52 questions of three kinds: the page's
own words, the same thing in other words, and asked in another language or script. The numbers come
by kind and by the language of the question, with how many questions about a long page got the
right section. The fake hub's search by words finds the first kind (apart from Chinese, which has
no spaces to split on) and few of the others; those numbers are what a search by meaning has to
raise. Four of the pages differ in little but a name (`PLRL-142`, `E4102`): a question that
names one is what a search by meaning alone gets wrong. To measure another search, pass `measure` a function from a question to the pages it found,
each as `key` or `key#Section heading`.

The Kazakh text was written without a native speaker and wants one's review.

What the context must never hand over is tested in
`tests/integration/test_context_search_leaks.py`: nothing to someone outside the organization or
removed from it, nothing from another organization or channel, nothing put away or only suggested.

## Whether the agent decides to search

The retrieval benchmark measures the search; `search_decision.py` measures the step before it.
Each of its 28 questions goes once to a room's agent with the real system prompt and tools, and
only the model's first move is read: did it call `context_search`. 18 questions want a search
(the answer is in Slack, Jira, GitHub, Confluence or the organization's pages), 10 do not (an
edit, a command, general knowledge). No tool runs.

    uv run python -m benchmarks.search_decision --preset anthropic --model <model>
    uv run python -m benchmarks.search_decision --variant pages   # the prompt before ADR 0036
    uv run python -m benchmarks.search_decision --variant rule    # the new rule, services unnamed
    uv run python -m benchmarks.search_decision --variant hidden  # as the hub gives tools now
    uv run python -m benchmarks.search_decision --check           # the cases, without a model

It prints how often the agent searched when it should, how often it stayed quiet when it should,
and how often it reached for a service's own tool instead of the search. Every run but `--check`
spends tokens, so CI runs only `--check`.

One run of each variant on `claude-haiku-4-5` (2026-12-11; 18 questions that want a search, so one
question is 6 points, and a single run is noisy):

| Prompt | Looked somewhere | Called `context_search` | Went to a service's own tool |
|---|---|---|---|
| `pages`: the rule before ADR 0036 | 100% | 50% | 9 |
| `rule`: the new rule | 100% | 61% | 7 |
| `services`: the new rule and the services named | 100% | 67% | 6 |
| `noted`: and a note on each service's own search tool | 100% | 83% | 3 |
| `hidden`: and those tools left out, as the hub now does | 100% | 94% | 1 |

It never searched when it should not (10 of 10 in every variant), and never answered a question
about the team's work from nothing. What is left is questions that name a service ("in Slack",
"PLAT-142", "which pull request"): the model goes to that service's own tool. For a ticket by its
key that is the right move; for the rest it searches one service where the search would have asked
all of them and the pages too. So the hub no longer gives an agent the tool a search already
asks (`hidden`); the one direct call left there is the ticket by its key.

## Evals

How well the harness solves real tasks on a real model. Every run spends tokens, so CI does not
run these.

    uv run python -m benchmarks.evals                       # the plural window's agent
    uv run python -m benchmarks.evals --preset codex_cli --model gpt-6.1-sol
    uv run python -m benchmarks.evals --task large_log --repeat 3
    uv run python -m benchmarks.evals --compare benchmarks/results/<earlier>.json
    uv run python -m benchmarks.evals --harness codex       # the same tasks through codex exec

Each task gets a fresh git repository and a full host in `auto` permission mode, so the agent's
commands run on this machine without approval, inside the temporary folder by convention only.
Run tasks you trust.

The results go to `benchmarks/results/`, per task and in total: pass or fail, time, model turns,
tool calls and failures, input, output and cache tokens, the context's peak, the model's window,
compactions and what filled the context at its peak. Tokens include sub-agents and
compaction. A run the runner could not drive (`error`: the host did not start, the connection
dropped) is left out of the pass rate; a run the harness ended with an error counts as failed, and
its reason is in the results, so a spent usage limit shows there and the run is worth repeating.

`--harness codex` runs each task through `codex exec` with the same model, medium effort and a
workspace-write sandbox, for comparison. Codex reports neither its model requests nor its context,
so those stay empty for it. Plural reaches Codex through its app server, which reads
`$CODEX_HOME/config.toml`: keep the effort there at medium for a fair comparison.

Runs use an empty home folder, because skills found there go into every prompt and would make
numbers differ per person. `--keep-home` measures your own setup instead. Codex finds its sign-in
through `CODEX_HOME`; a preset that signs in another way may need `--keep-home`.

### Adding a task

    benchmarks/evals/tasks/<id>/
      task.toml   prompt, and timeout_s if 600 is not enough
      repo/       the repository the agent starts in
      setup.py    optional: generates large files, run inside the repository
      check.py    exits 0 when solved; gets the path of the agent's last reply as its argument

`check.py` runs in the finished repository and is not copied into it, so the agent does not come
across it. Check
behaviour the prompt asks for with inputs the repository does not show, and confirm it fails on the
untouched repository.
