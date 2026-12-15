# ADR 0041: on Windows the apps reach the daemon through a door file

Status: proposed. Amends ADR 0022 (the desktop app uses the daemon). The Python and TypeScript sides are written and tested on macOS and Linux; no part of it has run on Windows outside CI.

## Context

ADR 0022 gives the daemon two listeners. The loopback port is for the web client, which proves itself with a signed ticket. The Unix socket in the data directory is for the apps of this computer, which prove nothing: the folder is the person's own and closed to everyone else, the socket is mode 0600, so a program that can connect is a program of this person. Everything the desktop app does goes over that socket (`engine/src/daemon-forward.ts`).

Windows has no listener both sides can use the same way:

- Python does not offer `AF_UNIX` on Windows (`socket.AF_UNIX` is missing there on 3.12), and Node does not connect to one: a path given to `net.connect` on Windows is a named pipe.
- A named pipe is the nearest thing, and Node speaks HTTP over one. The daemon's server (uvicorn) does not listen on pipes, so this would need a second server under the same app.

Without a local channel the app would have to use the web's port and its tickets, which need an account. ADR 0022 says the person at the computer needs neither.

## Decision

- **The same path, another thing at it.** On Windows the path that holds the socket elsewhere (`<data dir>/daemon.sock`, `--socket`, `PLURAL_DAEMON_SOCKET`) holds a door file: `{"port": <int>, "secret": "<text>"}`. Nothing that passes the path around changes.
- **The daemon listens on a loopback port of the system's choosing** (`127.0.0.1`, port 0) beside the web's port, and writes the door file once it listens. The file is written under another name and moved into place.
- **The secret is made when the daemon starts**, 32 random bytes (`secrets.token_urlsafe`). It is never written anywhere else and is not kept between starts. A daemon that starts again has another port and another secret.
- **Every request through that port carries the secret** in the `x-plural-door` header. A wrapper in front of the local channel (`daemon/channel.py`, `Guarded`) refuses a request without it, or with it twice, before the app sees the request: 401 for HTTP, close code 4401 for a WebSocket. The answer is the same for a route that exists and one that does not. The comparison takes the same time whatever part of the secret is right.
- **The folder is still the proof.** The door file lies in the data directory, which is the person's alone (`security/private.py`; Python makes a folder of mode 0700 with an owner-only ACL on Windows, and Plural sets one with `icacls` as well). Reading the file is what connecting to the socket is elsewhere.
- **The engine reads the door file for each call**, so it follows a daemon that started again without being told.

## Threat model

| Who | What they can do | What stops them |
|---|---|---|
| Another user of the computer | Connect to the port | No secret: 401, and nothing about the app |
| A web page in the person's browser | Send requests to `127.0.0.1:<port>` | It cannot read the file, so it has no secret. A header it cannot set without a CORS preflight, which the wrapper refuses like any other request |
| A program of the same user | Read the door file and act as the app | Nothing, by design. The same program can connect to the socket on a Mac. ADR 0022 draws the line at the user, not the program |
| An administrator, or the system account | Read the folder | Nothing. They are root's equal here |
| Someone who reads the secret from a process listing or a log | Act as the app until the daemon restarts | The secret is passed in a header and a file, never on a command line or in a log line |

Not as strong as the socket in one way: a socket cannot be reached at all by another user, while the port can be connected to and answers 401. What the listener parses before the check (the request line and headers) is exposed to every local user. The risk is a flaw in the HTTP parser, not in Plural's routes.

## Alternatives

- **A named pipe.** The right primitive: the system checks who connects, and there is no port. It needs a server for pipes under the daemon's app, which uvicorn is not, and a second code path in the engine. Worth doing if the exposure above matters in practice.
- **Tickets on the web's port.** Needs an account and the accounts service, which the local channel exists to avoid.
- **Run only under WSL.** No port work at all, and the Linux package starts there. The person's files live on the Windows side, where WSL is slow and tools differ.

## Consequences

- A request the page makes still goes through the main process (`forward`), which adds the secret. The page never holds it.
- `plural daemon` prints the door file's path where it printed the socket's.
- The tests of the socket's file modes do not apply on Windows; the door file has its own.
- The lock that keeps one daemon per data directory now works on Windows (`security/locks.py`), which the door file relies on: a file found at the path was left by a daemon that is gone.
