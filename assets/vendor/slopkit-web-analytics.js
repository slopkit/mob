// @slopkit/web-analytics 0.2.2, the IIFE build (dist/sdk.js) of
// slopkit/analytics packages/web-analytics at 99070ff.
// Vendored so the hub serves it from its own assets. Rebuild with
// `bun run build` in that package and copy dist/sdk.js here.
(() => {
  // packages/analytics/src/auth.ts
  function authorizationHeader(writeKey) {
    if (!writeKey)
      return {};
    return { authorization: `Basic ${btoa(`${writeKey}:`)}` };
  }

  // packages/analytics/src/chunk.ts
  var encoder = new TextEncoder;
  function jsonByteLength(value) {
    return encoder.encode(JSON.stringify(value)).length;
  }
  function packChunks(items, maxBytes, envelope) {
    const chunks = [];
    let current = [];
    for (const item of items) {
      const next = [...current, item];
      if (jsonByteLength(envelope(next)) <= maxBytes) {
        current = next;
        continue;
      }
      if (current.length > 0)
        chunks.push(current);
      current = [item];
    }
    if (current.length > 0)
      chunks.push(current);
    return chunks;
  }

  // packages/analytics/src/lifecycle.ts
  function bindPageLifecycle(flushQuiet) {
    if (typeof document === "undefined" || typeof window === "undefined") {
      return () => {};
    }
    const onHide = () => {
      if (document.visibilityState === "hidden")
        flushQuiet();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", flushQuiet);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", flushQuiet);
    };
  }

  // packages/analytics/src/types.ts
  var SINGLE_ITEM_MAX_BYTES = 32768;
  var EVENT_BATCH_MAX_BYTES = 4194304;
  var METRIC_BATCH_MAX_BYTES = 32768;
  // packages/analytics/src/index.ts
  function createAnalytics(opts) {
    const host = opts.host.replace(/\/+$/, "");
    const fetchImpl = opts.fetchImpl ?? fetch;
    const flushIntervalMs = opts.flushIntervalMs ?? 1000;
    const keepalive = typeof document !== "undefined";
    let queue = [];
    function enqueue(kind, body) {
      if (kind === "metric" && (typeof body.value !== "number" || !Number.isFinite(body.value))) {
        return;
      }
      if (kind === "event") {
        const hasIdentity = Boolean(body.userId) || Boolean(body.anonymousId);
        if (!hasIdentity)
          return;
        if (body.type === "track" && (typeof body.event !== "string" || body.event.trim() === "")) {
          return;
        }
      }
      const next = { ...body };
      if (!next.messageId)
        next.messageId = crypto.randomUUID();
      if (kind === "event" && !next.timestamp)
        next.timestamp = new Date().toISOString();
      if (kind === "metric" && !next.time)
        next.time = new Date().toISOString();
      if (jsonByteLength(next) > SINGLE_ITEM_MAX_BYTES)
        return;
      if (kind === "metric" && jsonByteLength({ metrics: [next] }) > METRIC_BATCH_MAX_BYTES)
        return;
      queue.push({ kind, body: next });
    }
    function eventMethod(type) {
      return (body) => enqueue("event", { ...body, type });
    }
    let flush;
    const flushQuiet = () => {
      flush().catch(() => {});
    };
    async function post(path, body) {
      const headers = {
        "content-type": "application/json",
        ...authorizationHeader(opts.writeKey)
      };
      return fetchImpl(`${host}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        keepalive
      });
    }
    function retriable(status) {
      return status === 429 || status >= 500;
    }
    async function postChunk(path, body, items, failed) {
      try {
        const res = await post(path, body);
        if (res.ok)
          return null;
        if (retriable(res.status))
          failed.push(...items);
        return new Error(`${path} ${res.status}`);
      } catch (err) {
        failed.push(...items);
        return err instanceof Error ? err : new Error(String(err));
      }
    }
    let tail = Promise.resolve();
    function runFlush() {
      const run = tail.then(() => flushOnce());
      tail = run.catch(() => {});
      return run;
    }
    flush = runFlush;
    let timer;
    if (flushIntervalMs > 0) {
      timer = setInterval(flushQuiet, flushIntervalMs);
      timer.unref?.();
    }
    const unbindPage = bindPageLifecycle(() => {
      flushOnce().catch(() => {});
    });
    function close() {
      if (timer)
        clearInterval(timer);
      unbindPage();
    }
    async function flushOnce() {
      if (queue.length === 0)
        return;
      const snapshot = queue;
      queue = [];
      const events = snapshot.filter((i) => i.kind === "event");
      const metrics = snapshot.filter((i) => i.kind === "metric");
      const eventChunks = packChunks(events, EVENT_BATCH_MAX_BYTES, (batch) => ({ batch: batch.map((i) => i.body) }));
      const metricChunks = packChunks(metrics, METRIC_BATCH_MAX_BYTES, (batch) => ({ metrics: batch.map((i) => i.body) }));
      const failed = [];
      const errors = await Promise.all([
        ...eventChunks.map((chunk) => postChunk("/v1/batch", { batch: chunk.map((i) => i.body) }, chunk, failed)),
        ...metricChunks.map((chunk) => postChunk("/v1/metrics", { metrics: chunk.map((i) => i.body) }, chunk, failed))
      ]);
      if (failed.length > 0)
        queue = [...failed, ...queue];
      const first = errors.find((e) => e);
      if (first)
        throw first;
    }
    return {
      events: {
        track: eventMethod("track"),
        identify: eventMethod("identify"),
        page: eventMethod("page"),
        screen: eventMethod("screen"),
        group: eventMethod("group"),
        alias: eventMethod("alias")
      },
      metrics: {
        record(name, value, recordOpts) {
          enqueue("metric", { name, value, ...recordOpts });
        },
        recordMany(points) {
          for (const point of points)
            enqueue("metric", { ...point });
        }
      },
      flush,
      close
    };
  }

  // packages/web-analytics/src/client.ts
  function decorate(client, identity) {
    const events = {};
    for (const name of Object.keys(client.events)) {
      const method = client.events[name];
      events[name] = (body) => {
        identity.touchSession();
        if (name === "identify" && body.userId) {
          identity.identify(body.userId);
        }
        method({
          ...body,
          anonymousId: body.anonymousId ?? identity.anonymousId,
          ...body.userId || identity.userId ? { userId: body.userId ?? identity.userId } : {},
          context: {
            ...identity.eventContext(),
            ...body.anonymousId && body.anonymousId !== identity.anonymousId ? { anonymousIdScope: undefined } : {},
            ...body.context
          }
        });
      };
    }
    const metrics = {
      record(name, value, opts) {
        identity.touchSession();
        const attributes = {
          ...identity.metricAttributes(),
          ...opts?.attributes,
          anonymousId: identity.anonymousId,
          ...identity.userId ? { userId: identity.userId } : {}
        };
        client.metrics.record(name, value, { ...opts, attributes });
      },
      recordMany(points) {
        identity.touchSession();
        client.metrics.recordMany(points.map((point) => ({
          ...point,
          attributes: {
            ...identity.metricAttributes(),
            ...point.attributes,
            anonymousId: identity.anonymousId,
            ...identity.userId ? { userId: identity.userId } : {}
          }
        })));
      }
    };
    return { ...client, events, metrics };
  }

  // packages/web-analytics/src/host.ts
  var scriptOrigin;
  function captureScriptOrigin(src) {
    if (!src)
      return;
    const base = typeof location === "undefined" ? undefined : location.href;
    scriptOrigin = new URL(src, base).origin;
  }
  function resolveHost(explicit) {
    if (explicit)
      return explicit.replace(/\/+$/, "");
    if (scriptOrigin)
      return scriptOrigin;
    throw new Error("host required");
  }
  // packages/web-analytics/package.json
  var package_default = {
    name: "@slopkit/web-analytics",
    version: "0.2.2",
    description: "Browser analytics that wraps @slopkit/analytics",
    type: "module",
    license: "EUPL-1.2",
    files: [
      "dist",
      "src"
    ],
    exports: {
      ".": {
        bun: "./src/index.ts",
        types: "./dist/index.d.ts",
        default: "./dist/index.js"
      }
    },
    scripts: {
      build: "bun build src/index.ts --outfile dist/index.js --conditions bun --target=browser --format=esm --quiet && bun run --cwd ../.. build:sdk && tsc -p tsconfig.build.json",
      prepack: "bun run build"
    },
    engines: {
      node: ">=18"
    },
    publishConfig: {
      access: "public",
      registry: "https://gitlab.techtailors.net/api/v4/projects/slopkit%2Fanalytics/packages/npm/"
    },
    dependencies: {
      "@slopkit/analytics": "workspace:*"
    }
  };

  // packages/web-analytics/src/browser.ts
  function browserSignals() {
    if (typeof navigator === "undefined")
      return {};
    const n = navigator;
    const out = {};
    try {
      const hints = n.userAgentData;
      const brands = (hints?.brands ?? []).filter((b) => b.brand !== "Chromium" && !/not.?a.?brand/i.test(b.brand)).map((b) => `${b.brand}/${b.version}`);
      if (brands.length > 0)
        out.brands = brands;
      if (hints?.mobile !== undefined)
        out.mobile = hints.mobile;
      if (hints?.platform)
        out.platform = hints.platform;
      if (n.brave)
        out.brave = true;
      if (n.maxTouchPoints)
        out.touch = n.maxTouchPoints;
      if (n.webdriver)
        out.webdriver = true;
      const media = typeof window === "undefined" ? undefined : window.matchMedia?.bind(window);
      if (n.standalone || media?.("(display-mode: standalone)").matches)
        out.standalone = true;
      if (media)
        out.dark = media("(prefers-color-scheme: dark)").matches;
    } catch {}
    return out;
  }

  // packages/web-analytics/src/cookies.ts
  function available() {
    return typeof document !== "undefined";
  }
  function readCookie(name) {
    if (!available())
      return;
    try {
      const prefix = `${encodeURIComponent(name)}=`;
      const part = document.cookie.split(";").map((cookie) => cookie.trim()).find((cookie) => cookie.startsWith(prefix));
      if (!part)
        return;
      return decodeURIComponent(part.slice(prefix.length));
    } catch {
      return;
    }
  }
  function writeCookie(name, value, options) {
    if (!available())
      return { ok: false };
    let cookie = `${encodeURIComponent(name)}=${encodeURIComponent(value)}; Path=/; SameSite=Lax; Max-Age=${options.maxAge}`;
    if (typeof location !== "undefined" && location.protocol === "https:") {
      cookie += "; Secure";
    }
    try {
      document.cookie = cookie;
      return { ok: readCookie(name) === value };
    } catch {
      return { ok: false };
    }
  }
  var cookieStore = { read: readCookie, write: writeCookie };
  function memoryStore() {
    const values = new Map;
    return {
      read: (name) => values.get(name),
      write(name, value) {
        values.set(name, value);
        return { ok: true };
      }
    };
  }

  // packages/web-analytics/src/identity.ts
  var ANONYMOUS_COOKIE = "sk_anonymous_id";
  var USER_COOKIE = "sk_user_id";
  var SESSION_COOKIE = "sk_session_started";
  var YEAR = 31536000;
  var SESSION_MAX_AGE = 1800;
  var SESSION_WINDOW = SESSION_MAX_AGE * 1000;
  function uuid() {
    if (typeof crypto !== "undefined" && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
      const random = Math.random() * 16;
      const value = char === "x" ? random : random & 3 | 8;
      return Math.floor(value).toString(16);
    });
  }
  function pageContext(signals) {
    if (typeof location === "undefined" || typeof document === "undefined") {
      return {};
    }
    const url = new URL(location.href);
    const campaign = {};
    for (const key of [
      "utm_source",
      "utm_medium",
      "utm_campaign",
      "utm_term",
      "utm_content"
    ]) {
      const value = url.searchParams.get(key);
      if (value)
        campaign[key] = value;
    }
    return {
      page: {
        path: url.pathname,
        url: url.href,
        search: url.search,
        title: document.title,
        referrer: document.referrer
      },
      ...Object.keys(campaign).length > 0 ? { campaign } : {},
      userAgent: typeof navigator === "undefined" ? undefined : navigator.userAgent,
      ...Object.keys(signals).length > 0 ? { browser: signals } : {},
      locale: typeof navigator === "undefined" ? undefined : navigator.language,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      screen: typeof window === "undefined" ? undefined : {
        width: window.screen.width,
        height: window.screen.height,
        density: window.devicePixelRatio
      },
      library: { name: "@slopkit/web-analytics", version: package_default.version }
    };
  }
  function createIdentity(opts = {}) {
    const useCookies = opts.cookies === true;
    let store = useCookies ? cookieStore : memoryStore();
    const storedAnonymousId = store.read(ANONYMOUS_COOKIE);
    const anonymousId = storedAnonymousId ?? uuid();
    const anonymousWrite = storedAnonymousId ? { ok: true } : store.write(ANONYMOUS_COOKIE, anonymousId, { maxAge: YEAR });
    const ephemeral = !useCookies || !anonymousWrite.ok;
    if (!anonymousWrite.ok)
      store = memoryStore();
    const signals = browserSignals();
    const now = Date.now();
    const storedSession = Number(store.read(SESSION_COOKIE));
    let sessionStarted = Number.isFinite(storedSession) && now - storedSession <= SESSION_WINDOW ? storedSession : now;
    store.write(SESSION_COOKIE, String(sessionStarted), { maxAge: SESSION_MAX_AGE });
    let userId = store.read(USER_COOKIE);
    const identity = {
      anonymousId,
      get userId() {
        return userId;
      },
      get sessionStarted() {
        return sessionStarted;
      },
      touchSession() {
        const now = Date.now();
        const rawStoredSession = store.read(SESSION_COOKIE);
        const storedSession = Number(rawStoredSession);
        if (!rawStoredSession || !Number.isFinite(storedSession) || now - storedSession > SESSION_WINDOW || now - sessionStarted > SESSION_WINDOW) {
          sessionStarted = now;
        } else {
          sessionStarted = storedSession;
        }
        store.write(SESSION_COOKIE, String(sessionStarted), { maxAge: SESSION_MAX_AGE });
      },
      identify(nextUserId) {
        identity.setUserId(nextUserId);
      },
      setUserId(nextUserId) {
        userId = nextUserId;
        store.write(USER_COOKIE, nextUserId, { maxAge: YEAR });
      },
      eventContext() {
        return {
          ...pageContext(signals),
          ...ephemeral ? { anonymousIdScope: "page" } : {},
          ...useCookies ? {} : { cookieless: true }
        };
      },
      metricAttributes() {
        const url = typeof location === "undefined" ? undefined : new URL(location.href);
        return {
          anonymousId,
          host: url?.host,
          path: url?.pathname,
          ...userId ? { userId } : {},
          ...ephemeral ? { anonymousIdScope: "page" } : {},
          ...useCookies ? {} : { cookieless: true }
        };
      }
    };
    return identity;
  }

  // packages/web-analytics/src/instrument/page.ts
  var TITLE_WAIT_MS = 5000;
  var TITLE_FIRST_WAIT_MS = 1000;
  var TITLE_POLL_MS = 50;
  var pageStartedAt = 0;
  function pageStartedAtMs() {
    return pageStartedAt;
  }
  function bindPage(client, eventContext, onPage) {
    if (typeof document === "undefined" || typeof window === "undefined" || typeof location === "undefined" || typeof history === "undefined") {
      return { settle() {}, unbind() {} };
    }
    let active = true;
    let lastHref;
    let titled;
    let settle = (_navigated = false) => {};
    const firePage = () => {
      if (!active)
        return;
      if (location.href === lastHref)
        return;
      settle(true);
      lastHref = location.href;
      const url = new URL(location.href);
      const startedAt = Date.now();
      const context = eventContext();
      const referrer = document.referrer;
      const send = (title) => {
        if (title !== undefined)
          titled = { path: url.pathname, title };
        const page = {
          path: url.pathname,
          title,
          url: url.href,
          referrer,
          search: url.search
        };
        client.events.page({
          timestamp: new Date(startedAt).toISOString(),
          properties: page,
          context: { campaign: undefined, ...context, page }
        });
      };
      pageStartedAt = startedAt;
      onPage();
      if (!titled) {
        send(document.title);
        return;
      }
      const oldTitle = document.title;
      const titleFirst = oldTitle !== titled.title;
      const samePath = url.pathname === titled.path;
      const wait = titleFirst ? TITLE_FIRST_WAIT_MS : TITLE_WAIT_MS;
      const isNew = (title) => title !== "" && title !== oldTitle;
      const finish = (title) => {
        clearInterval(timer);
        settle = () => {};
        send(title);
      };
      const timer = setInterval(() => {
        if (isNew(document.title) || Date.now() - startedAt >= wait)
          finish(document.title);
      }, TITLE_POLL_MS);
      settle = (navigated = false) => {
        const title = navigated ? oldTitle : document.title;
        const own = isNew(title) || titleFirst || samePath;
        finish(own && title !== "" ? title : undefined);
      };
    };
    const originalPushState = history.pushState;
    const originalReplaceState = history.replaceState;
    history.pushState = function(...args) {
      const result = Reflect.apply(originalPushState, history, args);
      firePage();
      return result;
    };
    history.replaceState = function(...args) {
      const result = Reflect.apply(originalReplaceState, history, args);
      firePage();
      return result;
    };
    window.addEventListener("popstate", firePage);
    window.addEventListener("hashchange", firePage);
    queueMicrotask(firePage);
    return {
      settle: () => settle(),
      unbind() {
        settle();
        active = false;
        history.pushState = originalPushState;
        history.replaceState = originalReplaceState;
        window.removeEventListener("popstate", firePage);
        window.removeEventListener("hashchange", firePage);
      }
    };
  }

  // packages/web-analytics/src/instrument/vitals.ts
  var vitalTypes = [
    "largest-contentful-paint",
    "event",
    "first-input",
    "layout-shift",
    "paint",
    "navigation"
  ];
  function wasHidden() {
    if (document.visibilityState === "hidden")
      return true;
    try {
      return performance.getEntriesByType("visibility-state").some((entry) => entry.name === "hidden");
    } catch {
      return false;
    }
  }
  var INP_MIN_MS = 40;
  var CLS_GAP_MS = 1000;
  var CLS_GROUP_MS = 5000;
  function layoutShifts() {
    let worst = 0;
    let sum = 0;
    let first = -Infinity;
    let last = -Infinity;
    return {
      add(shift) {
        if (shift.hadRecentInput)
          return;
        const at = shift.startTime;
        if (at - last >= CLS_GAP_MS || at - first >= CLS_GROUP_MS) {
          sum = 0;
          first = at;
        }
        last = at;
        sum += shift.value;
        worst = Math.max(worst, sum);
      },
      value: () => worst
    };
  }
  function interactions() {
    const longest = new Map;
    return {
      add(event) {
        if (!event.interactionId && event.entryType !== "first-input")
          return;
        const id = event.interactionId ?? 0;
        longest.set(id, Math.max(longest.get(id) ?? 0, event.duration));
      },
      value() {
        const count = performance.interactionCount ?? 0;
        const slowest = [...longest.values()].sort((a, b) => b - a);
        return slowest[Math.min(slowest.length - 1, Math.floor(count / 50))];
      }
    };
  }
  function bindVitals(client) {
    if (typeof PerformanceObserver === "undefined" || typeof document === "undefined" || typeof location === "undefined") {
      return { settle() {}, unbind() {} };
    }
    const seen = new Set;
    let active = true;
    let lcp;
    const cls = layoutShifts();
    const inp = interactions();
    let layoutDone = wasHidden();
    let inpDone = false;
    const loaded = { host: location.host, path: location.pathname };
    const handle = (entries) => {
      for (const entry of entries) {
        try {
          let name;
          let value;
          if (entry.entryType === "largest-contentful-paint") {
            lcp = entry.startTime;
          } else if (entry.entryType === "event" || entry.entryType === "first-input") {
            inp.add(entry);
          } else if (entry.entryType === "layout-shift") {
            cls.add(entry);
          } else if (entry.entryType === "paint" && entry.name === "first-contentful-paint") {
            name = "web.vital.fcp";
            value = entry.startTime;
          } else if (entry.entryType === "navigation") {
            name = "web.vital.ttfb";
            value = entry.responseStart;
          }
          if (name && value !== undefined && !seen.has(name)) {
            seen.add(name);
            client.metrics.record(name, value, { unit: "ms" });
          }
        } catch {}
      }
    };
    const observer = new PerformanceObserver((list) => {
      if (active)
        handle(list.getEntries());
    });
    for (const type of vitalTypes) {
      try {
        const options = { type, buffered: true, durationThreshold: INP_MIN_MS };
        observer.observe(options);
      } catch {}
    }
    return {
      settle() {
        if (!active)
          return;
        try {
          handle(observer.takeRecords());
          if (!layoutDone) {
            layoutDone = true;
            if (lcp !== undefined) {
              client.metrics.record("web.vital.lcp", lcp, { unit: "ms", attributes: loaded });
            }
            if (PerformanceObserver.supportedEntryTypes?.includes("layout-shift")) {
              client.metrics.record("web.vital.cls", cls.value(), { unit: "1", attributes: loaded });
            }
          }
          const slowest = inpDone ? undefined : inp.value();
          if (slowest !== undefined) {
            inpDone = true;
            client.metrics.record("web.vital.inp", slowest, { unit: "ms", attributes: loaded });
          }
        } catch {}
      },
      unbind() {
        active = false;
        try {
          observer.disconnect();
        } catch {}
      }
    };
  }

  // packages/web-analytics/src/instrument/navigation.ts
  function bindNavigation(client) {
    if (typeof window === "undefined")
      return () => {};
    let active = true;
    const onLoad = () => {
      try {
        if (!active)
          return;
        const entry = performance.getEntriesByType("navigation")[0];
        const value = entry?.duration ?? entry?.loadEventEnd;
        if (value !== undefined) {
          client.metrics.record("web.navigation.duration", value, { unit: "ms" });
        }
      } catch {}
    };
    window.addEventListener("load", onLoad);
    return () => {
      active = false;
      window.removeEventListener("load", onLoad);
    };
  }

  // packages/web-analytics/src/instrument/scroll.ts
  function bindScroll(client, onReset) {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return () => {};
    }
    let active = true;
    let steps = new Set;
    const reset = () => {
      steps = new Set;
    };
    onReset?.(reset);
    const onScroll = () => {
      try {
        if (!active)
          return;
        const height = document.documentElement.scrollHeight;
        if (height <= 0)
          return;
        const percent = Math.max(0, Math.min(100, Math.round((window.scrollY + window.innerHeight) / height * 100)));
        const step = Math.floor(percent / 5) * 5;
        if (step <= 0 || steps.has(step))
          return;
        steps.add(step);
        client.metrics.record("web.scroll.depth", performance.now(), {
          unit: "ms",
          attributes: { percent: step }
        });
      } catch {}
    };
    window.addEventListener("scroll", onScroll);
    return () => {
      active = false;
      window.removeEventListener("scroll", onScroll);
    };
  }

  // packages/web-analytics/src/instrument/engagement.ts
  function bindEngagement(client) {
    if (typeof document === "undefined" || typeof window === "undefined" || typeof location === "undefined") {
      return { settle() {}, page() {}, unbind() {} };
    }
    let active = true;
    let visibleAt;
    let shown = { href: "", host: "", path: "" };
    const begin = () => {
      shown = { href: location.href, host: location.host, path: location.pathname };
      visibleAt = document.visibilityState === "visible" ? Date.now() : undefined;
    };
    begin();
    const settle = () => {
      try {
        if (!active || visibleAt === undefined)
          return;
        const { host, path } = shown;
        client.metrics.record("web.engagement.ms", Math.max(0, Date.now() - visibleAt), {
          unit: "ms",
          attributes: { host, path }
        });
        visibleAt = undefined;
      } catch {}
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && visibleAt === undefined)
        visibleAt = Date.now();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return {
      settle,
      page() {
        if (location.href === shown.href)
          return;
        settle();
        begin();
      },
      unbind() {
        active = false;
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
  }

  // packages/web-analytics/src/instrument/forms.ts
  function bindForms(client) {
    if (typeof document === "undefined")
      return () => {};
    let active = true;
    const onSubmit = (event) => {
      try {
        if (!active)
          return;
        const target = event.target;
        if (typeof HTMLFormElement === "undefined" || !(target instanceof HTMLFormElement)) {
          return;
        }
        client.events.track({
          event: "Form Submitted",
          properties: {
            id: target.id,
            name: target.name,
            action: target.action,
            method: target.method
          }
        });
      } catch {}
    };
    document.addEventListener("submit", onSubmit, true);
    return () => {
      active = false;
      document.removeEventListener("submit", onSubmit, true);
    };
  }

  // packages/web-analytics/src/instrument/errors.ts
  function truncateStack(stack) {
    return typeof stack === "string" ? stack.slice(0, 1024) : undefined;
  }
  function bindErrors(client) {
    if (typeof window === "undefined")
      return () => {};
    let active = true;
    const onError = (event) => {
      try {
        if (!active)
          return;
        client.events.track({
          event: "JS Error",
          properties: {
            message: event.message,
            filename: event.filename,
            lineno: event.lineno,
            colno: event.colno,
            stack: truncateStack(event.error?.stack),
            kind: "error"
          }
        });
      } catch {}
    };
    const onUnhandledRejection = (event) => {
      try {
        if (!active)
          return;
        const reason = event.reason;
        client.events.track({
          event: "JS Error",
          properties: {
            message: String(reason),
            stack: truncateStack(reason && typeof reason === "object" ? reason.stack : undefined),
            kind: "unhandledrejection"
          }
        });
      } catch {}
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onUnhandledRejection);
    return () => {
      active = false;
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    };
  }

  // packages/web-analytics/src/instrument/dom-path.ts
  function childIndex(element) {
    const parent = element.parentElement;
    if (!parent)
      return 0;
    return Array.from(parent.children).indexOf(element);
  }
  function buildDomPath(element) {
    const path = [];
    let current = element;
    while (current && path.length < 32) {
      path.unshift({
        tag: current.tagName.toLowerCase(),
        id: current.id || null,
        class: Array.from(current.classList),
        index: childIndex(current)
      });
      current = current.parentElement;
    }
    return path;
  }
  var encoder2 = new TextEncoder;
  function jsonByteLength2(value) {
    return encoder2.encode(JSON.stringify(value)).length;
  }
  function capClassTokens(tokens) {
    return tokens.slice(0, 8).map((token) => Array.from(token).slice(0, 64).join(""));
  }
  function capClassName(className) {
    return capClassTokens(className.split(/\s+/).filter(Boolean)).join(" ");
  }
  function shortenField(body, field) {
    if (jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES)
      return;
    const characters = Array.from(body.properties[field]);
    let low = 0;
    let high = characters.length;
    while (low < high) {
      const length = Math.ceil((low + high) / 2);
      body.properties[field] = characters.slice(0, length).join("");
      if (jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES)
        low = length;
      else
        high = length - 1;
    }
    body.properties[field] = characters.slice(0, low).join("");
  }
  function fitClickEvent(body) {
    const properties = body.properties;
    properties.class = capClassName(properties.class);
    for (const step of properties.domPath) {
      step.class = capClassTokens(step.class);
    }
    if (jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES)
      return body;
    for (let index = 0;index < properties.domPath.length - 1; index += 1) {
      properties.domPath[index].class = [];
      if (jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES)
        return body;
    }
    while (properties.domPath.length > 1 && jsonByteLength2(body) > SINGLE_ITEM_MAX_BYTES) {
      properties.domPath.shift();
    }
    if (jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES)
      return body;
    shortenField(body, "text");
    shortenField(body, "href");
    return jsonByteLength2(body) <= SINGLE_ITEM_MAX_BYTES ? body : null;
  }

  // packages/web-analytics/src/instrument/clicks.ts
  function isElement(target) {
    return Boolean(target && typeof target.tagName === "string");
  }
  function textFor(element) {
    const tag = element.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select")
      return "";
    const innerText = element.innerText;
    if (typeof innerText === "string") {
      return Array.from(innerText).slice(0, 256).join("");
    }
    let text = "";
    const visit = (node) => {
      if (Array.from(text).length >= 256)
        return;
      if (node.nodeType === 3) {
        text += node.textContent ?? "";
        return;
      }
      if (node.nodeType !== 1)
        return;
      const child = node;
      const style = child.getAttribute("style") ?? "";
      const computed = typeof getComputedStyle === "undefined" ? undefined : getComputedStyle(child);
      if (child.hasAttribute("hidden") || child.getAttribute("aria-hidden") === "true" || computed?.display === "none" || computed?.visibility === "hidden" || /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:;|$)/i.test(style)) {
        return;
      }
      for (const nested of child.childNodes)
        visit(nested);
    };
    for (const child of element.childNodes)
      visit(child);
    return Array.from(text).slice(0, 256).join("");
  }
  function buildClickProperties(target, meta) {
    const anchor = target.closest?.("a[href]");
    const href = anchor?.getAttribute("href") ?? "";
    let outbound = false;
    if (href && typeof location !== "undefined") {
      outbound = new URL(href, location.href).host !== location.host;
    }
    const now = Date.now();
    return {
      tag: target.tagName.toLowerCase(),
      id: target.id || null,
      name: target.getAttribute("name"),
      class: target.className,
      text: textFor(target),
      href,
      path: typeof location === "undefined" ? "" : location.pathname,
      outbound,
      pageMs: now - meta.pageStartedAt,
      sessionMs: now - meta.sessionStarted,
      domPath: buildDomPath(target)
    };
  }
  function bindClicks(client, identity) {
    if (typeof document === "undefined")
      return () => {};
    let active = true;
    const onClick = (event) => {
      try {
        if (!active || !isElement(event.target))
          return;
        if (event.target.closest?.("input[type=password]"))
          return;
        identity.touchSession();
        const body = fitClickEvent({
          event: "Click",
          properties: buildClickProperties(event.target, {
            pageStartedAt: pageStartedAtMs(),
            sessionStarted: identity.sessionStarted
          }),
          anonymousId: identity.anonymousId,
          ...identity.userId ? { userId: identity.userId } : {},
          context: identity.eventContext(),
          messageId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          type: "track"
        });
        if (!body)
          return;
        client.events.track(body);
      } catch {}
    };
    document.addEventListener("click", onClick, true);
    return () => {
      active = false;
      document.removeEventListener("click", onClick, true);
    };
  }

  // packages/web-analytics/src/index.ts
  var FIRST_FLUSH_MS = 1000;
  var FLUSH_INTERVAL_MS = 5000;
  var KEEPALIVE_MAX_BYTES = 60000;
  var off = () => {};
  function bindHide(onHide) {
    if (typeof document === "undefined" || typeof window === "undefined")
      return off;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden")
        onHide();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onHide);
    };
  }
  var current;
  function init(writeKeyOrOpts) {
    if (current)
      return current;
    const opts = typeof writeKeyOrOpts === "string" ? { writeKey: writeKeyOrOpts } : writeKeyOrOpts;
    const host = resolveHost(opts.host);
    const identity = createIdentity({ cookies: opts.cookies });
    identity.touchSession();
    const fetchImpl = opts.fetchImpl ?? fetch;
    let page = { settle: off, unbind: off };
    let vitals = { settle: off, unbind: off };
    let engagement = { settle: off, page: off, unbind: off };
    const unbindHide = bindHide(() => {
      page.settle();
      vitals.settle();
      engagement.settle();
    });
    current = decorate(createAnalytics({
      host,
      writeKey: opts.writeKey,
      flushIntervalMs: opts.flushIntervalMs ?? 0,
      fetchImpl: (input, request) => fetchImpl(input, {
        ...request,
        keepalive: request?.keepalive && new TextEncoder().encode(String(request.body)).length <= KEEPALIVE_MAX_BYTES
      })
    }), identity);
    const on = (name) => opts.instruments?.[name] !== false;
    const client = current;
    let resetScroll = () => {};
    if (on("page")) {
      page = bindPage(client, identity.eventContext, () => {
        identity.touchSession();
        resetScroll();
        engagement.page();
      });
    }
    if (on("vitals"))
      vitals = bindVitals(client);
    const unbindNavigation = on("navigation") ? bindNavigation(client) : off;
    const unbindScroll = on("scroll") ? bindScroll(client, (reset) => {
      resetScroll = reset;
    }) : off;
    if (on("engagement"))
      engagement = bindEngagement(client);
    const unbindForms = on("forms") ? bindForms(client) : off;
    const unbindErrors = on("errors") ? bindErrors(client) : off;
    const unbindClicks = on("clicks") ? bindClicks(client, identity) : off;
    const innerFlush = current.flush;
    let flushTimer;
    const flushAfter = (ms) => {
      flushTimer = setTimeout(() => {
        innerFlush().catch(off);
        flushAfter(FLUSH_INTERVAL_MS);
      }, ms);
      flushTimer.unref?.();
    };
    if (opts.flushIntervalMs === undefined)
      flushAfter(FIRST_FLUSH_MS);
    current.flush = () => {
      page.settle();
      return innerFlush();
    };
    const innerClose = current.close;
    current.close = () => {
      if (current !== client)
        return;
      page.unbind();
      unbindHide();
      vitals.unbind();
      unbindNavigation();
      unbindScroll();
      engagement.unbind();
      unbindForms();
      unbindErrors();
      unbindClicks();
      clearTimeout(flushTimer);
      innerFlush().catch(off);
      innerClose();
      current = undefined;
    };
    return current;
  }

  // packages/web-analytics/src/iife.ts
  captureScriptOrigin(document.currentScript?.src);
  globalThis.slopkit = { init };
})();
