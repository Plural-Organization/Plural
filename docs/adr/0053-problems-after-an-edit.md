# ADR 0053: an edit is told what it broke

Status: accepted

## Context

The agent learned of a type error only when it ran the checks, often many edits later, and each run is a command the host may have to allow. Editors know at once, from a language server.

## Decision

- **The project's own checker answers after each edit**: `tsserver` from its `node_modules`, `basedpyright` or `pyright` from its `.venv`. Nothing is installed, and a project without one is left alone.
- **Only new errors, each once.** The file is checked as it was before its first edit; what was wrong already is not the edit's. Warnings are left out.
- **An edit waits four seconds at most.** A server that is still starting goes on, and the next edit has its answer.
- **Always in the sandbox** (ADR 0052). A checker is code of the project, and nobody is asked before it starts; so where there is no sandbox there are no diagnostics yet.
- **Code that edits is told too.** `run_code` adds the problems to its result even when the code does not print them.

## What this does not do

- Other languages. Each needs its server and a try in the sandbox: `rust-analyzer` and `gopls` build the project, with caches outside it.
- An edit that breaks another file is not told of that file.
