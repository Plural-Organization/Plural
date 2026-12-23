# ADR 0043: a terminal only the host has

Status: accepted

## Context

Whoever hosts a session often needs a shell in its folder: to start the dev server, to finish a rebase, to look at a log. They leave Plural for that. Everything else in a session is shared with the people in it, and a shell must not be: it can do whatever its owner can, and shows what they would not show.

## Decision

- **The terminals live in the desktop app's main process** (`desktop/electron/terminals.ts`, with node-pty), next to git, and not in the engine's daemon. The daemon answers more than the app: a page of plrl.host over loopback, a terminal, and devices that were paired with it (ADR 0022, 0039). A route there would let a hole in any of them open a shell on this computer.
- **Nothing about them is on the wire.** There is no event, no command and no field for a terminal in the room protocol, so there is nothing a guest or the relay could send or see. A browser has none, and neither has a session that was joined.
- **The page names a session, never a folder.** The main process asks the daemon where that session works, as it does for git. Only the app's own page may call, in the window's top frame.
- **The agent does not read them.** What is selected can be added to a message as a quote. The person sends it, and is told that everyone in the session sees it. Showing a local server in the preview is a click as well, and says the same.
- **They belong to the session, not to the window.** Hidden, reloaded or with the window closed, the programs go on. They end when the session is deleted, when it has been away from this computer for 20 seconds (stopped, or handed to another host), and with the app, which asks first if something runs. On Windows the system does not say which program is in front, so there the app does not ask, and a tab keeps the shell's name. The 20 seconds let a session that is moved into a channel or started again keep its dev server.
- **What they print is kept in memory only,** the last 400,000 characters of each and the screen modes set before them, for a page that comes back. It is written nowhere and counted nowhere.
- **A program waits for the page, not the page for the program.** Output goes out once a frame, and a program that writes faster than the page draws is paused. A terminal that is not on screen sends nothing at all and is not paused; shown again, the page asks for what it missed.

## Consequences

- node-pty is a native module and ships beside the app, outside its archive, because it starts programs of its own. macOS and Windows use its prebuilt binaries. Linux compiles it when the dependencies are installed, and a build without it stops.
- A script that ran in the app's own page could open a shell. It could already have started an agent that asks for nothing, and the page's content security policy lets no such script in.
- The folder can be moved or deleted under a terminal. The shell that is in it goes on, as in any terminal; a new one says that the folder is gone.
- A shell that ignores a hang-up is killed after two seconds. A program started with `nohup` outlives the terminal, as it is meant to.
- Paired devices get no terminal. That would need its own decision.
