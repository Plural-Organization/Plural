# ADR 0065: pages open in tabs, and the agent can use them

Status: proposed. For a release after 0.4.15. Builds on the preview, the panel's tools, and ADR 0064.

## Context

The preview shows one page, to everyone. Whoever builds a web app wants more: a second page beside the first, a site to look something up, and an agent that tries what it built instead of saying it should work. The agent could start a server and show it, but not see it or press anything there.

## Decision

**In the desktop app, on the computer the session runs on, the preview is a browser with tabs, and the agent can use the pages of the work.** Everywhere else (a browser, a guest, a session on another computer) the preview stays as it was.

### Whose tabs they are

- **Tabs are the host's alone.** Nobody else in the session sees them or can ask for them. "Show to everyone" shares the page's address the way the preview always did. The shared page is one tab in the same row.
- **There are two kinds of sign-in, and a tab has one.** A site the person opens is their own: its sign-ins are kept between starts of the app, and the agent can neither see nor use that tab, nor hear that it is there. A page of this computer, and whatever the agent opened, is the session's work: it starts with no sign-ins, keeps what is entered there until the app closes, and both the person and the agent use it. Each tab says which it is. Going from one kind to the other in a tab makes the page anew, so no sign-in goes along.

### What the agent does

Three tools, found by `tool_search`:

- `browser_open` opens an address and reads it;
- `browser_look` reads the page again, takes a picture of it, or reads its console;
- `browser_act` clicks, types, presses keys, chooses, scrolls, goes back, changes the size and closes.

It reads the page as a screen reader does, with a number before each thing that can be used, and names that number to act. A picture is for how things look.

### Who is asked

- A page of this computer: nobody, for a run the host started, as with the preview.
- A site: once to read it and separately to act on it, for one time or for the session. The card names the site and, in words, what is done: `https://a.com click button "Buy"`.
- A run a guest started asks the host for all of it, since the pages are on the host's computer.
- The plan mode refuses to act.

The app checks again when it acts: if the tab is on another site by then, nothing is done, and a page that led to a site nobody allowed is not read.

### How it is built

- A page is Electron's `<webview>`: a process of its own, with no preload and no way to the app. Being drawn with the app, it lets menus and dialogs go over it, which a separate native view does not. All of them live in one layer of the app and are laid over the panel, because a page starts over when its element moves.
- The app offers its browser when it connects (`browser.offer`). The host sends `browser.asked` to that one connection and waits for `browser.answer`.
- The agent works also when the tab, the panel or the window is out of sight, and never takes the keyboard. The browser's own way of pressing a mouse button or a key moves the focus into the page, and what the person is typing in the chat goes with it. So a click is made in the page, on what is on top at that point, and keys go to the page alone. A site that insists on a real mouse (`isTrusted`) does not take such a click.
- While it acts, a page's `confirm` and the like are answered for it, "no" unless it said otherwise, and it is told what was asked. A window a page opens becomes a tab.

## Consequences

- What the agent reads of a page goes to the model and into the session, as with any tool. That is why the person's own tabs are out of its reach altogether, and not a matter of a question.
- A page can say anything to the agent. It can press nothing on another site without a yes, but on an allowed one it acts as it understands the page.
- The agent cannot use a site the person is signed in to. Whoever wants that signs in in the agent's tab.
- Frames of another site inside a page are not read or used: a card form or a captcha in one is for the person.
- With no desktop app connected, the tools say that there is no browser here.

## Not chosen

- **One jar for all tabs.** The agent would act with the person's bank and mail sign-ins after one yes.
- **Driving the person's own Chrome.** It has every sign-in they have, and needs an extension.
- **A headless browser of the engine's own.** Another 150 MB, and the person would not see what the agent does.
- **Showing the tabs to everyone.** A page would have to be sent as a video, with what the person types in it.
