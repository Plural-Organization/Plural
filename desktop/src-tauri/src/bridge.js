// window.plural for the page, the same doors the Electron app's preload opened: each call goes to a
// command of the app (src/lib.rs). Runs before the page's own scripts, in the app's own page only.
(() => {
  if (window.top !== window || window.plural) return;
  const internals = () => window.__TAURI_INTERNALS__;
  const call = async (command, args, options) => {
    try {
      return await internals().invoke(command, args, options);
    } catch (error) {
      // ipcRenderer.invoke rejected with an Error; the page reads `.message`.
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
  // Bytes go as the raw body, the rest in a header (ASCII only, so encoded).
  const bytes = (command, data, headers) => {
    const encoded = {};
    for (const [key, value] of Object.entries(headers)) encoded[key] = encodeURIComponent(String(value));
    return call(command, data instanceof Uint8Array ? data : new Uint8Array(data ?? []), { headers: encoded });
  };
  const listen = (event, handler) => {
    let stop = null;
    let stopped = false;
    window.__TAURI__.event.listen(event, (message) => handler(message.payload)).then((unlisten) => {
      if (stopped) unlisten();
      else stop = unlisten;
    });
    return () => {
      stopped = true;
      stop?.();
    };
  };
  const fire = (command, args) => void call(command, args).catch(() => {});

  window.plural = Object.freeze({
    daemon: (request) => call("daemon", { request }),
    agentConfigured: (provider, model) => fire("agent_configured", { provider, model }),
    whoami: () => call("whoami"),
    pickFolder: () => call("pick_folder"),
    mcpRegistry: (query, cursor) => call("mcp_registry", { query, cursor }),
    gitStatus: (room) => call("git_status", { room }),
    gitDiff: (room, path) => call("git_diff", { room, path }),
    gitDiscardFile: (room, path) => call("git_discard_file", { room, path }),
    gitDiscardHunk: (room, path, hunk) => call("git_discard_hunk", { room, path, hunk }),
    gitStage: (room, paths) => call("git_stage", { room, paths: Array.isArray(paths) ? paths.map(String) : [] }),
    gitUnstage: (room, paths) => call("git_unstage", { room, paths: Array.isArray(paths) ? paths.map(String) : [] }),
    gitCommit: (room, message, all) => call("git_commit", { room, message: String(message), all: all === true }),
    copy: (text) => call("copy", { text: String(text) }),
    paste: () => call("paste"),
    reveal: (folder) => call("reveal", { folder }),
    openUrl: (url) => call("open_url", { url: String(url) }),
    engine: () => call("engine"),
    teams: () => call("teams"),
    useTeam: (id) => call("team_use", { id: String(id) }),
    teamCreate: (name, member) => call("team_create", { name: String(name), member: String(member) }),
    teamJoin: (code, member, relay) => call("team_join", { code: String(code), member: String(member), relay: relay ? String(relay) : null }),
    teamInvite: () => call("team_invite"),
    teamMembers: () => call("team_members"),
    teamLeave: () => call("team_leave"),
    installEngine: () => call("install_engine"),
    login: () => call("login"),
    loginCancel: () => call("login_cancel"),
    logout: () => call("logout"),
    onLogin: (listener) => listen("plural:login-event", listener),
    voice: () => call("voice"),
    transcribe: (audio, lang) => bytes("transcribe", audio, { "x-plural-lang": lang }),
    saveImage: (name, data) => bytes("image_save", data, { "x-plural-name": name }),
    openImage: (name, data) => bytes("image_open", data, { "x-plural-name": name }),
    setTray: (payload) => fire("set_tray", { payload }),
    analytics: () => call("analytics_status"),
    setAnalytics: (on) => call("analytics_consent", { on }),
    analyticsHeard: (answer) => call("analytics_heard", { answer }),
    analyticsFirstRun: () => call("analytics_first_run"),
    // Checked in the app against the events it knows; anything else is dropped there.
    track: (name, properties) => fire("track", { name, properties: properties ?? {} }),
    onMenu: (listener) => listen("plural:menu", (event) => listener(event.action, event.detail ?? undefined)),
  });

  // A link to the web goes to the browser, never into the app's window, as in the Electron app.
  const openLink = (url) => {
    try {
      const parsed = new URL(url, location.href);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") void call("open_link", { url: parsed.href }).catch(() => {});
    } catch {
      // Not a link.
    }
  };
  window.open = (url) => {
    if (url) openLink(String(url));
    return null;
  };
  // After the page's own handlers (bubbling, on window), so a link the page handles itself is left alone.
  window.addEventListener(
    "click",
    (event) => {
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (link === null || event.defaultPrevented) return;
      if (/^https?:/i.test(link.href) && new URL(link.href).origin !== location.origin) {
        event.preventDefault();
        openLink(link.href);
      }
    },
    false,
  );

  // The title bar: WebKit does not know `-webkit-app-region`, so a press on a `.drag-region` that is
  // not on a control moves the window, and a double click zooms it, as the system's own title bar does.
  const NO_DRAG = "button, a, input, textarea, select, [role=button], [contenteditable], .no-drag";
  const onBar = (event) => event.button === 0 && event.target instanceof Element && event.target.closest(".drag-region") !== null && event.target.closest(NO_DRAG) === null;
  document.addEventListener("mousedown", (event) => {
    if (!onBar(event)) return;
    const current = window.__TAURI__?.window?.getCurrentWindow?.();
    if (event.detail === 2) void current?.toggleMaximize();
    else void current?.startDragging();
  });
})();
