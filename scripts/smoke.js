process.on("uncaughtException", (e) => {
  console.error(e);
  process.exitCode = 1;
});
setTimeout(() => {
  console.error("Smoke timeout");
  process.exit(1);
}, 35000).unref();
const {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  nativeImage,
  session,
} = require("electron");
const { setTimeout: wait } = require("node:timers/promises");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const dir = fs.mkdtempSync(
  require("node:path").join(require("node:os").tmpdir(), "opensky-test-"),
);
app.setPath("userData", dir);
// Keep a login entry out of the real desktop config while the smoke test runs.
const xdg = require("node:path").join(dir, "xdg");
process.env.XDG_CONFIG_HOME = xdg;
app.getPreferredSystemLanguages = () => ["en-US"];
delete process.env.OPENAI_API_KEY;
delete process.env.AI_GATEWAY_API_KEY;
delete process.env.DEEPSEEK_API_KEY;
process.env.OPENSKY_CUSTOM_API_KEY = "synthetic-gateway-key";
process.env.OPENSKY_CUSTOM_BASE_URL = "https://gateway.example.com/team/v1/";
delete process.env.OPENROUTER_API_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
// The screen is simulated here. Don’t ask GNOME to share the real one.
delete process.env.WAYLAND_DISPLAY;
delete process.env.OPENSKY_WAYLAND_LOCAL;
if (process.platform === "linux") {
  const probe = require("node:path").join(__dirname, "smoke-wayland.js");
  for (const scenario of ["stale-hyprland", "no-display", "niri"]) {
    const { status, stderr, stdout } = require("node:child_process").spawnSync(
      process.execPath,
      [probe, dir, scenario],
      { encoding: "utf8", timeout: 8000 },
    );
    assert.equal(status, scenario === "niri" ? 0 : 1, scenario + "\n" + stderr);
    if (scenario === "niri") assert.match(stdout, /Local commands only/);
    else assert.match(stderr, /OPENSKY_WAYLAND_LOCAL requires/);
  }
  console.log("Wayland local-only startup passed");
}
// Keep a reference to the same driver the command handler uses so tests
// can intercept all input, including the Linux factory's return value.
const driver =
  process.platform === "linux"
    ? require("../app/linux").linux()
    : require("../app/native");
if (process.platform === "linux") require("../app/linux").linux = () => driver;
require("../app/codex").Server = class {
  async account() {
    return false;
  }
  close() {}
};
const start = performance.now();
// Keep local performance samples out of the public CI log.
const logTiming = (...args) => {
  if (!process.env.CI) console.log(...args);
};
// Deny display capture during the login-start check and count the requests.
// Wrapping here, before app/main registers its handler, keeps the real screen
// out of reach until a manual launch is expected to share it.
let denyDisplay = false;
let displayRequests = 0;
let displayWrapped = false;
app.whenReady().then(() => {
  const target = session.defaultSession;
  const register = target.setDisplayMediaRequestHandler.bind(target);
  target.setDisplayMediaRequestHandler = (handler) => {
    displayWrapped = true;
    return register((request, callback) => {
      if (!denyDisplay) return handler(request, callback);
      displayRequests++;
      callback({});
    });
  };
});
require("../app/main");
assert.equal(process.env.OPENSKY_CUSTOM_API_KEY, undefined);
let whisperReady = true;
ipcMain.removeHandler("gatewayModels");
ipcMain.handle("gatewayModels", (_, id) => ({
  models: [
    { id: "google/vision" },
    { id: "google/gemini-4-neon-fast" },
    { id: "openai/gpt-5.4-mini" },
  ],
  speech:
    id === "custom" || (["chatgpt", "copilot"].includes(id) && whisperReady),
}));
ipcMain.removeHandler("localModels");
ipcMain.removeHandler("localSetup");
let guideData = {
  ollama: "qwen3-vl:4b-instruct",
  studio: "Qwen Local+adapter",
  speech: false,
};
ipcMain.handle("localSetup", () => guideData);
ipcMain.handle("localModels", (_, id) => ({
  models:
    id === "studio"
      ? ["Qwen Local+adapter"]
      : ["qwen3-vl:4b-instruct", "qwen3-vl:8b-instruct"],
  speech: id === "studio",
  error: "",
}));
app
  .whenReady()
  .then(async () => {
    let bar;
    for (let i = 0; i < 200; i++) {
      bar = BrowserWindow.getAllWindows().find(
        (w) => w.webContents.getURL().endsWith("bar.html") && w.isVisible(),
      );
      if (bar) break;
      await wait(50);
    }
    assert(bar, "Command window did not appear");
    // A login launch or a request for a different mode must leave this
    // session hidden. An explicit second launch in the same mode reveals it.
    bar.hide();
    const secondLaunch = (args, waylandOnly) =>
      app.emit("second-instance", {}, ["opensky", ...args], dir, {
        waylandOnly,
      });
    secondLaunch(["--login"], false);
    assert(!bar.isVisible());
    secondLaunch([], true);
    assert(!bar.isVisible());
    secondLaunch([], false);
    assert(bar.isVisible());
    await require("./smoke-controls")(bar);
    const run = (code) => bar.webContents.executeJavaScript(code);
    const check = async (code) => {
      for (let i = 0; i < 160; i++) {
        if (await run(code)) return;
        await wait(25);
      }
      throw Error(
        "Timeout waiting for " +
          code +
          " " +
          (await run("document.body.innerText")),
      );
    };
    assert(bar.isVisible());
    logTiming(
      "Visible after initial wait",
      Math.round(performance.now() - start),
      bar.getBounds(),
    );
    await check('!$("settings").hidden && $("provider").value==="gemini"');
    await check(
      '$("language").value==="auto" && $("language").options.length>150',
    );
    // Exercise the native height limit with a Preferences page that must scroll.
    await run('$("tabOptions").click()');
    assert.equal(await run('$("reviewMode").value'), "all");
    assert(
      await run(`(() => {
        const select = $("reviewMode");
        const hint = document.getElementById(select.getAttribute("aria-describedby"));
        return select.offsetWidth > 0 && hint.offsetHeight > 0 &&
          select.closest("label").getBoundingClientRect().right <= innerWidth &&
          hint.textContent.includes("clipboard");
      })()`),
    );
    const { screen } = require("electron");
    const matchDisplay = screen.getDisplayMatching;
    const display = screen.getDisplayMatching(bar.getBounds());
    try {
      screen.getDisplayMatching = () => ({
        ...display,
        workArea: { ...display.workArea, height: 514 },
      });
      await run(
        'document.querySelector("#optionsPage details").open = true; resizeBar()',
      );
      await check("innerWidth === 480 && Math.abs(innerHeight - 514) <= 1");
      await run('$("settings").scrollTop = $("settings").scrollHeight');
      assert(
        await run(
          '$("settings").scrollTop > 0 && $("save").getBoundingClientRect().bottom <= innerHeight',
        ),
      );
    } finally {
      screen.getDisplayMatching = matchDisplay;
      await run(
        'document.querySelector("#optionsPage details").open = false; resizeBar()',
      );
    }
    // People using local commands can skip onboarding entirely. This
    // preference must work without a saved connection or an API key.
    assert.equal(await run('$("shareControls").checked'), false);
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.shareControls)'),
      false,
    );
    assert.equal(
      await run('$("pointerMode").value'),
      process.platform === "win32" ? "standard" : "sensitive",
    );
    await run(
      '$("pointerMode").value="controller"; $("pointerMode").onchange()',
    );
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.pointerMode)'),
      "controller",
    );
    assert.equal(
      JSON.parse(
        fs.readFileSync(
          require("node:path").join(dir, "preferences.json"),
          "utf8",
        ),
      ).pointerMode,
      "controller",
    );
    // The login entry is opt-in and must be removable again. Linux writes an
    // autostart file; other platforms use Electron login items and skip here.
    assert.equal(await run('$("startAtLogin").checked'), false);
    if (process.platform === "linux") {
      const entry = require("node:path").join(
        xdg,
        "autostart",
        "opensky.desktop",
      );
      assert.equal(await run('$("startAtLogin").disabled'), false);
      await run('$("startAtLogin").checked=true;$("startAtLogin").onchange()');
      await check('!$("startAtLogin").disabled');
      assert.equal(
        await run('sky.invoke("settings").then(p=>p.startAtLogin)'),
        true,
      );
      assert.match(fs.readFileSync(entry, "utf8"), / --login$/m);
      await run('$("startAtLogin").checked=false;$("startAtLogin").onchange()');
      await check('!$("startAtLogin").disabled');
      assert.equal(
        await run('sky.invoke("settings").then(p=>p.startAtLogin)'),
        false,
      );
      assert.equal(fs.existsSync(entry), false);
      // A path that is not a folder must not stop the rest of Settings loading.
      const blocking = require("node:path").join(xdg, "autostart");
      fs.rmSync(blocking, { recursive: true, force: true });
      fs.writeFileSync(blocking, "not a folder");
      const broken = await run('sky.invoke("settings")');
      assert.equal(broken.startAtLogin, false);
      assert.match(broken.startAtLoginError, /autostart/);
      await run("openSettings()");
      assert.equal(await run('$("startAtLogin").disabled'), true);
      assert.match(await run('$("loginError").textContent'), /autostart/);
      await run('$("back").click()');
      fs.rmSync(blocking);
      const healed = await run('sky.invoke("settings")');
      assert.equal(healed.startAtLoginError, "");
      await run("openSettings()");
      assert.equal(await run('$("startAtLogin").disabled'), false);
      console.log("Start at login entry written and removed");
      console.log("Unreadable start at login status keeps settings usable");
    } else {
      assert.equal(await run('$("startAtLogin").disabled'), true);
      console.log("Start at login needs an installed app on this platform");
    }
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.startedAtLogin)'),
      false,
    );
    await run('$("tabConnection").click()');
    console.log("Controller preference saved without a provider");
    for (let i = 0; i < 100 && bar.getBounds().height <= 300; i++)
      await wait(50);
    assert(bar.getBounds().height > 300);
    await check("window.innerWidth === 480");
    if (process.env.SKY_TEST_IMAGES)
      fs.writeFileSync(
        "/tmp/sky4-connect.png",
        (await bar.webContents.capturePage()).toPNG(),
      );
    await run('$("settings").requestSubmit()');
    await check(
      '$("setupError").textContent.includes("Google Gemini API key")',
    );
    assert.equal(await run("modelId()"), "gemini-4-live");
    // Review a suggestion without saving, enabling voice or moving a key.
    await run('$("key").value="unsaved";$("chooseSetup").click()');
    await check(
      'page==="Guide" && !$("guideChoices").hidden && $("settingsActions").hidden',
    );
    await run('$("settings").requestSubmit()');
    assert(await run('page==="Guide" && !voice && !stream'));
    await run('document.querySelector("[data-route=live]").click()');
    await check('$("guideModel").textContent==="gemini-4-live"');
    await run('$("useSetup").onclick()');
    assert(
      await run(
        'page==="Connection" && $("key").value==="unsaved" && !$("autoListen").checked',
      ),
    );
    await run('$("chooseSetup").click();suggest("live","routerlive")');
    await run('$("useSetup").onclick()');
    assert(
      await run(
        'selected()==="routerlive" && !$("key").value && modelId()==="google/gemini-3.8-live"',
      ),
    );
    await run('$("chooseSetup").click();suggest("local")');
    await check(
      '$("guideModel").textContent==="qwen3-vl:4b-instruct" && $("guideStatus").textContent.includes("Text only")',
    );
    await run('$("guideBack").click();$("guideBack").click()');
    assert(await run('selected()==="routerlive" && page==="Connection"'));
    guideData = { ollama: "", studio: "", speech: false };
    await run('$("chooseSetup").click();suggest("local")');
    await check('!$("guideInstall").hidden');
    await run('$("useSetup").onclick()');
    assert(
      await run('selected()==="ollama" && !modelId() && !$("model").hidden'),
    );
    await run('$("rescan").onclick()');
    assert.equal(await run("modelId()"), "qwen3-vl:4b-instruct");
    await run('$("chooseSetup").click();suggest("chat")');
    await check('$("guideStatus").textContent.includes("Sign in")');
    await run('$("guideBack").click();$("guideBack").click()');
    ipcMain.removeHandler("account");
    ipcMain.handle("account", () => [
      { id: "native", audio: true, tiers: [] },
      { id: "vision", audio: false, tiers: [{ id: "priority", name: "Fast" }] },
    ]);
    await run('$("provider").value="chatgpt";loadProvider()');
    await check(
      '!$("chatVoice").hidden && !$("localVoice").checked && canSpeak()',
    );
    await run(
      '$("modelList").value="vision";$("modelList").onchange();$("speed").value="priority"',
    );
    assert.equal(await run("canSpeak()"), false);
    await run('$("autoListen").checked=true;$("localVoice").click()');
    await check(
      'canSpeak() && !$("autoListen").checked && $("localState").textContent==="Whisper ready"',
    );
    whisperReady = false;
    await run('$("rescan").onclick()');
    assert(
      await run(
        '!canSpeak() && modelId()==="vision" && $("speed").value==="priority"',
      ),
    );
    await run('$("modelList").value="native";$("modelList").onchange()');
    assert.equal(await run("canSpeak()"), false);
    await run('$("localVoice").click()');
    await check('canSpeak() && $("localPanel").hidden');
    whisperReady = true;
    await run('$("chooseSetup").click();suggest("chat")');
    await check(
      '!$("useSetup").disabled && $("guideStatus").textContent.includes("Whisper ready")',
    );
    await run('$("useSetup").onclick()');
    await check(
      'chatWhisper() && canSpeak() && !$("autoListen").checked && !voice',
    );
    console.log("Setup recommendations, key isolation and consent passed");
    await run('$("provider").value="copilot";loadProvider()');
    await check(
      'canSpeak() && $("api").hidden && $("chatVoice").hidden && !$("autoListen").checked',
    );
    assert.equal(await run("modelId()"), "google/vision");
    whisperReady = false;
    await run("loadProvider(false, false, true)");
    await check(
      '!canSpeak() && !$("save").disabled && !$("localPanel").hidden',
    );
    whisperReady = true;
    await run('$("provider").value="vercel";loadProvider()');
    assert(await run('$("chatVoice").hidden'));
    assert.equal(await run("modelId()"), "google/gemini-4-neon-fast");
    await run(
      '$("modelList").value="openai/gpt-5.4-mini"; $("modelList").onchange()',
    );
    assert.equal(await run("modelId()"), "openai/gpt-5.4-mini");
    assert.equal(await run("canSpeak()"), false);
    assert.equal(await run('$("localPanel").hidden'), false);
    await run('$("settings").requestSubmit()');
    await check(
      '$("setupError").textContent.includes("Vercel AI Gateway API key")',
    );
    await run('$("provider").value="deepseek";loadProvider()');
    await check('modelId()==="deepseek-flash" && !$("save").disabled');
    assert.equal(await run('$("localPanel").hidden'), false);
    assert.equal(await run('$("getKey").hidden'), false);
    assert.equal(await run('$("setupError").textContent'), "");
    await run('$("settings").requestSubmit()');
    await check('$("setupError").textContent.includes("DeepSeek API key")');
    // Overlapping refreshes keep the model picked since the last save,
    // whether it's listed or a custom ID.
    for (const id of ["deepseek", "vercel"]) {
      await run(`$("provider").value="${id}";loadProvider()`);
      await check('$("modelList").value!==""');
      await run(
        '$("modelList").value="openai/gpt-5.4-mini";$("modelList").onchange();Promise.all([$("rescan").onclick(),$("rescan").onclick()])',
      );
      assert.equal(await run("modelId()"), "openai/gpt-5.4-mini", id);
      await run(
        '$("modelList").value="custom";$("modelList").onchange();$("model").value="vendor/next";Promise.all([$("rescan").onclick(),$("rescan").onclick()])',
      );
      assert.equal(await run("modelId()"), "vendor/next", id);
      assert.equal(await run('$("model").hidden'), false, id);
    }
    await run('$("provider").value="custom";loadProvider()');
    await check(
      '!$("customBase").hidden && $("modelList").hidden && !$("model").hidden && canSpeak()',
    );
    assert.equal(
      await run('$("baseUrl").value'),
      "https://gateway.example.com/team/v1",
    );
    assert(
      await run(
        '$("key").disabled && $("key").placeholder.includes("OPENSKY_CUSTOM_API_KEY")',
      ),
    );
    assert(
      !(await run('JSON.stringify(prefs).includes("synthetic-gateway-key")')),
    );
    await run(
      '$("baseUrl").value="http://remote.example.com/v1";$("baseUrl").oninput();$("settings").requestSubmit()',
    );
    await check(
      '!$("connectionPage").hidden && $("setupError").textContent.includes("HTTPS")',
    );
    for (const [provider, model, label] of [
      ["gemini", "gemini-4-live", "Google Gemini"],
      ["routerlive", "google/gemini-3.8-live", "OpenRouter"],
    ]) {
      await run(
        `$("autoListen").checked=true;$("provider").value="${provider}";loadProvider()`,
      );
      assert.equal(await run("modelId()"), model);
      assert.equal(await run('$("keyLabel").textContent'), label + " API key");
      assert(
        await run(
          '!$("autoListen").checked && $("notice").textContent.includes("silence")',
        ),
      );
      await run('$("settings").requestSubmit()');
      await check(`$("setupError").textContent.includes("${label} API key")`);
    }
    await run('$("provider").value="api";loadProvider()');
    await run('$("key").value="fake-test";$("settings").requestSubmit()');
    await check('!$("permissionPage").hidden');
    await wait(150);
    if (process.env.SKY_TEST_IMAGES)
      fs.writeFileSync(
        "/tmp/sky4-perms.png",
        (await bar.webContents.capturePage()).toPNG(),
      );
    await run('$("back").click()');
    await check('$("settings").hidden');
    const send = (value) =>
      run(
        'document.getElementById("prompt").value=' +
          JSON.stringify(value) +
          ';document.getElementById("command").requestSubmit()',
      );
    const t = performance.now();
    await send("label Hello");
    await check('document.getElementById("answer").textContent==="Done"');
    logTiming(
      "Label dispatch observed within",
      Math.round(performance.now() - t),
      "ms",
    );
    const overlay = BrowserWindow.getAllWindows().find((w) => w !== bar);
    // The bar and overlay receive separate IPC messages. The bar can display
    // Done before the overlay renderer has inserted the label.
    const waitForLabel = (text) =>
      overlay.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const expected = ${JSON.stringify(text)}
        const observer = new MutationObserver(check)
        const timer = setTimeout(() => {
          observer.disconnect()
          reject(Error("Missing overlay label " + expected))
        }, 4000)
        function check() {
          if (document.body.innerText !== expected) return
          observer.disconnect()
          clearTimeout(timer)
          resolve(true)
        }
        observer.observe(document.body, { childList: true, subtree: true })
        check()
      })`);
    await waitForLabel("Hello");
    // Two identically named controls, without reading the user's windows.
    const { Guard } = require("../app/controls/guard");
    const { controlMap } = require("../app/controls/map");
    const originalMap = Guard.prototype.map;
    try {
      Guard.prototype.map = async () =>
        controlMap(
          {
            window: "test",
            controls: [0, 960].map((x) => ({
              id: String(x),
              x,
              y: 0,
              width: 40,
              height: 12,
              role: "button",
              name: "Save",
            })),
          },
          { x: 0, y: 0, width: 1000, height: 800 },
        );
      await send("show numbers");
      await check('$("answer").textContent.includes("hide numbers")');
      await waitForLabel("1\n2");
      assert(
        await overlay.webContents.executeJavaScript(`
        [...document.querySelectorAll(".number")].every(el=>{
          const b=el.getBoundingClientRect()
          return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight
        })`),
      );
      await send("hide numbers");
      await check('$("answer").textContent==="Numbers hidden."');
      assert(!overlay.isVisible());
      await send("click two");
      await check('$("answer").textContent.includes("No matching number")');
    } finally {
      Guard.prototype.map = originalMap;
    }
    assert(
      await overlay.webContents.executeJavaScript(`
      [[500,400],[0,0],[1000,1000],[5,998],[995,1]].every(([x,y])=>{
        const el=document.createElement("div");
        el.className="label";
        el.style.left=x/10+"vw";
        el.style.top=y/10+"vh";
        document.body.append(el);
        placeLabel(el,{x,y,text:"Start timer"});
        const label=el.firstChild.getBoundingClientRect();
        const inside=label.left>=7 && label.right<=innerWidth-7 &&
          label.top>=7 && label.bottom<=innerHeight-7;
        const visible=label.bottom<y*innerHeight/1000 ||
          label.top>y*innerHeight/1000;
        el.remove();
        return inside && visible;
      })`),
    );
    // Level and upright lines are thinner than their stroke. Don't clip them.
    const line = { action: "line", x: 300, y: 300 };
    overlay.webContents.send("mark", { ...line, w: 400, h: 1 });
    overlay.webContents.send("mark", { ...line, w: 1, h: 400 });
    assert(
      await overlay.webContents.executeJavaScript(`new Promise((resolve) => {
        function check() {
          const lines = [...document.querySelectorAll(".line line")];
          if (lines.length < 2) return setTimeout(check, 25);
          resolve(lines.every((line) => {
            const b = line.ownerSVGElement.getBoundingClientRect();
            const x = b.left + b.width / 2, y = b.top + b.height / 2;
            const level = b.width > b.height;
            return [-2, 2].every((d) => line ===
              document.elementFromPoint(level ? x : x + d, level ? y + d : y));
          }));
        }
        check();
      })`),
    );
    overlay.webContents.send("clear");
    const times = [];
    for (let i = 0; i < 20; i++) {
      const begin = performance.now();
      await send("label Test" + i);
      await waitForLabel("Test" + i);
      times.push(performance.now() - begin);
    }
    if (process.env.OPENSKY_SAMPLE_TIMES)
      logTiming(
        JSON.stringify({ labelMs: times.map((t) => Number(t.toFixed(3))) }),
      );
    times.sort((a, b) => a - b);
    logTiming(
      "Warm submit to overlay DOM (20 samples), median",
      ((times[9] + times[10]) / 2).toFixed(1),
      "ms, p95",
      times[18].toFixed(1),
      "ms",
    );
    // Save and run through the real command bar before configuring a model.
    await send('save workflow badge ["label Ready"]');
    await check('$("answer").textContent==="Saved badge"');
    await send("run workflow badge");
    await check('$("answer").textContent==="Workflow complete"');
    await waitForLabel("Ready");
    await send("delete workflow badge");
    await check('$("answer").textContent==="Deleted badge"');
    console.log("Offline workflow save, replay and deletion passed");
    await send("What is this?");
    await check('!$("settings").hidden && $("prompt").value==="What is this?"');
    assert.equal(await run('$("pointerMode").value'), "controller");
    for (const id of ["studio", "minicpm", "ollama"]) {
      await run('$("provider").value="' + id + '";loadProvider()');
      await check(
        '!$("localPanel").hidden && $("api").hidden && !$("save").disabled',
      );
      assert.equal(await run("canSpeak()"), id !== "ollama");
      if (id === "ollama") {
        await run(
          '$("modelList").value="custom";$("modelList").onchange();$("model").value="local";const scan=$("rescan").onclick();$("model").value="local:vision";scan',
        );
        assert.equal(await run("modelId()"), "local:vision");
        assert.equal(await run('$("model").hidden'), false);
        await run(
          '$("modelList").value="qwen3-vl:8b-instruct";$("modelList").onchange();Promise.all([$("rescan").onclick(),$("rescan").onclick()])',
        );
        assert.equal(await run("modelId()"), "qwen3-vl:8b-instruct");
      }
      if (id === "studio") {
        assert.equal(await run("modelId()"), "Qwen Local+adapter");
        await run('$("language").value="ig";$("language").onchange()');
        await check(
          '!canSpeak() && !$("micRow").hidden && $("languageHint").textContent.includes("Text only")',
        );
        await run('$("language").value="ar";$("language").onchange()');
        await check(
          'canSpeak() && $("languageExamples").textContent.includes("مرر")',
        );
      }
      if (id === "minicpm")
        assert.equal(
          await run('$("capability").textContent'),
          "Live audio + video",
        );
    }
    await run('$("settings").requestSubmit();$("settings").requestSubmit()');
    await check('$("settings").hidden');
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.provider)'),
      "ollama",
    );
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.models.ollama)'),
      "qwen3-vl:8b-instruct",
    );
    await check('input.lang==="ar" && input.placeholder.includes("مرر")');
    assert.equal(await run('sky.invoke("settings").then(p=>p.language)'), "ar");
    assert.equal(
      await run('sky.invoke("settings").then(p=>p.pointerMode)'),
      "controller",
    );
    assert(!overlay.isVisible());
    // Exercise the real renderer and the frameless native window together.
    // An invisible 480px window could still intercept desktop clicks.
    await check("innerWidth === 360 && innerHeight <= 66");
    assert.equal(bar.getBounds().width, 360);
    await check('!$("identity").hidden && $("activeModel").clientWidth > 0');
    await run(
      'displayModel("ollama", "very-long-id-".repeat(30)); status("مرحبا ".repeat(200))',
    );
    await check("innerHeight > 200 && innerHeight < 310 && innerWidth === 360");
    await check(
      'panel.scrollWidth <= panel.clientWidth && $("answer").scrollHeight > $("answer").clientHeight && $("activeModel").title === $("activeModel").textContent',
    );
    // Streaming replies send the full text so far, then the final answer.
    const atEnd =
      '$("answer").scrollHeight - $("answer").clientHeight - $("answer").scrollTop <= 1';
    const appendReply =
      'status($("answer").textContent + "مرحبا ".repeat(100))';
    assert(await run(atEnd));
    const reading = await run(
      '$("answer").scrollTop = 40; $("answer").scrollTop',
    );
    await run(appendReply);
    assert.equal(await run('$("answer").scrollTop'), reading);
    await run('status($("answer").textContent)');
    assert.equal(await run('$("answer").scrollTop'), reading);
    await run('$("answer").scrollTop = $("answer").scrollHeight');
    await run(appendReply);
    assert(await run(atEnd));
    await run('$("answer").scrollTop = 40; status("New reply ".repeat(100))');
    assert(await run(atEnd));
    await run('$("dismiss").click()');
    await check('innerHeight <= 66 && $("response").hidden');
    await run('$("gear").click()');
    await check('innerWidth === 480 && !$("settings").hidden');
    await run('$("back").click()');
    await check(
      "innerWidth === 360 && innerHeight <= 66 && document.activeElement === input",
    );
    console.log(
      "Compact bar, long reply, model label and settings round trip passed",
    );
    await send("label مرحبًا");
    await check('$("answer").textContent==="تم"');
    await waitForLabel("مرحبًا");
    assert.equal(
      await overlay.webContents.executeJavaScript(
        "getComputedStyle(document.querySelector('.label span')).direction",
      ),
      "rtl",
    );
    console.log("Language selection and RTL labels passed");
    console.log("Settings, overlay and offline error passed");
    // Use real settings IPC in this isolated profile. No custom server is contacted.
    await run("openSettings()");
    await run('$("provider").value="custom";loadProvider()');
    await run(
      '$("model").value="@org/vision+local";$("autoListen").checked=true;save(false)',
    );
    await check(
      '$("settings").hidden && $("activeModel").textContent.includes("@org/vision+local")',
    );
    await run("openSettings()");
    await check('$("autoListen").checked && $("key").disabled');
    await run('$("baseUrl").value+="/";$("baseUrl").oninput()');
    assert(await run('$("autoListen").checked && $("key").disabled'));
    await run(
      '$("baseUrl").value="https://gateway.example.com/other/v1";$("baseUrl").oninput()',
    );
    assert(
      await run(
        '!$("autoListen").checked && $("autoListen").disabled && !$("key").disabled',
      ),
    );
    await run(
      '$("key").value="unsaved";$("baseUrl").value="http://127.0.0.1:8081/v1/";$("baseUrl").oninput()',
    );
    assert.equal(await run('$("key").value'), "");
    await run('$("rescan").click()');
    await check('canSpeak() && modelId()==="@org/vision+local"');
    await run("save(false)");
    await run("openSettings()");
    assert(
      await run(
        '!$("autoListen").checked && !$("autoListen").disabled && !$("key").disabled',
      ),
    );
    assert.equal(await run('$("baseUrl").value'), "http://127.0.0.1:8081/v1");
    await run('$("back").click()');
    console.log(
      "Custom gateway validation, credential isolation and keyless save passed",
    );
    // Exercise video, downsampling, cropping and recording without capturing the user's desktop.
    bar.hide();
    const proof = await run(`(async()=>{
    navigator.mediaDevices.getDisplayMedia=async()=>{
      const canvas=document.createElement('canvas')
      canvas.width=1920;canvas.height=1080
      const ctx=canvas.getContext('2d')
      const timer=setInterval(()=>ctx.fillRect(0,0,100,100),40)
      setTimeout(()=>clearInterval(timer),2000)
      return canvas.captureStream(24)
    }
    const frame=await media('frame')
    const crop=await media('crop',{x:0,y:0,w:500,h:500})
    const previousTrack=display.getVideoTracks()[0], voiceVersion=version
    const data=await media('record',1,true)
    const isolated = previousTrack.readyState==='ended' && !display && !opening && version===voiceVersion
    release()
    return [frame.slice(0,15),crop.slice(0,14),data.byteLength, isolated]
  })()`);
    bar.showInactive();
    assert.equal(proof[0], "data:image/jpeg");
    assert.equal(proof[1], "data:image/png");
    assert(proof[2] > 100);
    assert.equal(
      proof[3],
      true,
      "Recording must release both screens and leave voice running",
    );
    // Route a synthetic screenshot through the real command without replacing
    // the user's clipboard. Verify the PNG carried by Electron's ClipboardItem.
    // This test records a canvas. Keep actual pointer and keyboard activity
    // on the developer's desktop out of this isolated media check.
    const originalCursor = screen.getCursorScreenPoint;
    const originalTyping = driver.typing;
    const originalWrite = clipboard.write;
    let items;
    const intercept = async (entries) => {
      items = entries;
    };
    try {
      assert.equal(typeof originalWrite, "function");
      // Exercise the actual action guard with simulated controller drift.
      let offset = 12;
      let firstRead = true;
      screen.getCursorScreenPoint = () => {
        const x = firstRead ? 1 : 1 + offset;
        firstRead = false;
        return { x, y: 1 };
      };
      driver.typing = () => false;
      clipboard.write = intercept;
      assert.equal(clipboard.write, intercept);
      bar.hide();
      await send("screenshot");
      await check('$("answer").textContent==="Screenshot copied"');
      const png = await items[0].getType("image/png");
      const bytes = Buffer.from(await png.arrayBuffer());
      assert.deepEqual(nativeImage.createFromBuffer(bytes).getSize(), {
        width: 1920,
        height: 1080,
      });
      firstRead = true;
      offset = 17;
      items = null;
      await send("screenshot");
      await check('$("answer").textContent==="Paused · You took control"');
      assert.equal(items, null);
      console.log(
        "Controller drift accepted and deliberate takeover stopped input",
      );
      await require("./smoke-workflows")({ bar, driver, send, check });
    } finally {
      screen.getCursorScreenPoint = originalCursor;
      driver.typing = originalTyping;
      clipboard.write = originalWrite;
      bar.showInactive();
    }
    console.log("Screenshot clipboard item passed");
    // Test launch and teardown with a synthetic microphone and no external provider.
    ipcMain.removeHandler("voice");
    let rate = 24000;
    let voiceCalls = 0;
    ipcMain.handle("voice", async () => {
      voiceCalls++;
      await run(`(()=>{
        const source=new AudioContext()
        const dest=source.createMediaStreamDestination()
        navigator.mediaDevices.getUserMedia=async()=>dest.stream
      })()`);
      return { capture: false, rate };
    });
    // Persist the opt-in, then reload the actual renderer to test cold initialization.
    await run(
      'sky.invoke("save",{provider:"chatgpt",model:"test-model",preferences:"",language:"auto",autoListen:true})',
    );
    // A login launch must not start the microphone, screen sharing or Codex,
    // even when automatic listening is already saved from a manual launch.
    const saved = await run('sky.invoke("settings")');
    assert.equal(saved.autoListen, true);
    let settingsCalls = 0;
    ipcMain.removeHandler("settings");
    ipcMain.handle("settings", () => {
      settingsCalls++;
      return { ...saved, startedAtLogin: true };
    });
    // Count voice calls in the handler and deny display requests until the
    // manual launch. Both survive the reload, unlike renderer instrumentation.
    let warmCalls = 0;
    ipcMain.once("warm", () => warmCalls++);
    denyDisplay = true;
    displayRequests = 0;
    const voiceBefore = voiceCalls;
    let loaded = new Promise((resolve) =>
      bar.webContents.once("did-finish-load", resolve),
    );
    bar.reload();
    await loaded;
    await wait(1200);
    assert.equal(settingsCalls, 1);
    assert.equal(warmCalls, 0);
    assert.equal(voiceCalls, voiceBefore);
    // displayWrapped proves the deny handler is installed, so a zero count
    // below means the login launch never asked for the screen.
    assert.equal(displayWrapped, true);
    assert.equal(displayRequests, 0);
    assert.equal(await run("!voice && !stream && !context"), true);
    assert.equal(await run('$("state").textContent'), "");
    // Answering the shortcut after a quiet start still offers voice, and a
    // manual launch keeps honoring automatic listening.
    denyDisplay = false;
    ipcMain.removeHandler("settings");
    ipcMain.handle("settings", () => saved);
    console.log("Login launch stays quiet with automatic listening saved");
    loaded = new Promise((resolve) =>
      bar.webContents.once("did-finish-load", resolve),
    );
    bar.reload();
    await loaded;
    await check('voice && $("state").textContent==="Listening"');
    assert.ok(voiceCalls > voiceBefore, "manual launch should call voice");
    await run('$("stop").click()');
    await check("!voice && !stream && !context");
    console.log("Automatic listening with synthetic audio and Stop passed");
    // Simulate a worklet rejecting after Stop and a successful restart.
    await run(`{
      const original = AudioWorklet.prototype.addModule;
      AudioWorklet.prototype.addModule = function () {
        AudioWorklet.prototype.addModule = original;
        return new Promise((_,reject)=>{ window.abortOld = () => reject(Error("stale worklet")); });
      };
      window.oldStart = beginVoice(); void 0;
    }`);
    await check('typeof window.abortOld==="function"');
    await run('$("stop").click()');
    await check("!voice && !stream && !context");
    await run("beginVoice()");
    await run("window.abortOld(); window.oldStart");
    await run('sky.invoke("settings")');
    await check('voice && stream && context?.state==="running"');
    await run('$("stop").click()');
    await check("!voice && !stream && !context");
    // Exercise both Live sample rates through the actual renderer worklet.
    for (const [provider, sampleRate] of [
      ["gemini", 16000],
      ["routerlive", 24000],
    ]) {
      rate = sampleRate;
      const block = new Promise((resolve) =>
        ipcMain.once("audio", (_, data) => resolve(data.byteLength)),
      );
      await run(`prefs.provider="${provider}";beginVoice()`);
      await check('voice && $("state").textContent==="Sharing mic + screen"');
      await run('status("Listening…")');
      await check(
        'innerHeight <= 66 && !$("stop").hidden && $("response").hidden && $("state").clientWidth >= $("state").scrollWidth && $("activeModel").clientWidth > 0 && $("go").getBoundingClientRect().right <= innerWidth',
      );
      assert.equal(await block, (rate / 50) * 2);
      await run('$("stop").click()');
      await check("!voice && !stream && !context");
    }
    console.log("Gemini Live indicators, PCM rates and Stop passed");
    ipcMain.removeHandler("permissions");
    let mic = "allow";
    let prompts = 0;
    ipcMain.handle("permissions", (_, action) => {
      if (action === "mic") {
        prompts++;
        mic = "ready";
      }
      return { input: "ready", screen: "ready", mic, detail: "Test device" };
    });
    await run(
      'prefs.platform="darwin"; $("settings").hidden=false; tabs("Permissions")',
    );
    await check(
      '!$("micRow").hidden && $("micPerm").textContent.includes("Allow")',
    );
    await run('$("checkAll").click()');
    await check('$("micPerm").textContent.includes("Ready")');
    assert.equal(prompts, 1);
    mic = "settings";
    await run('window.dispatchEvent(new Event("focus"))');
    await check(
      '$("micPerm").textContent.includes("Settings") && !$("micPerm").disabled',
    );
    assert.equal(prompts, 1);
    console.log("Microphone permission request and revocation refresh passed");
    await run(
      'setUiLanguage("ko-KR"); applyLanguage(prefs); refreshVoice(); refreshPermissions()',
    );
    await check(
      'document.documentElement.lang==="ko" && $("micPerm").textContent==="설정 ↗"',
    );
    assert.equal(await run('$("micRow").hidden'), false);
    assert.equal(await run('$("prompt").placeholder'), "Opensky에 요청하세요…");
    assert.equal(
      await run(
        '$("provider").querySelector("option[value=custom]").textContent',
      ),
      "OpenAI 호환 API",
    );
    console.log("Korean settings and microphone recovery passed");
    console.log("Synthetic capture, crop and recording passed");
    await run("openSettings()");
    assert.equal(await run('$("quit").textContent'), "Opensky 종료");
    assert.equal(
      await run(`(() => {
        const header = $("settings").querySelector("header");
        const quit = $("quit").getBoundingClientRect();
        const back = $("back").getBoundingClientRect();
        return quit.width > 0 && quit.right <= back.left &&
          header.scrollWidth <= header.clientWidth;
      })()`),
      true,
    );
    const quitting = new Promise((resolve) =>
      app.once("before-quit", (event) => {
        event.preventDefault();
        resolve();
      }),
    );
    await run('$("quit").click()');
    await quitting;
    console.log("Settings Quit Opensky reaches app shutdown");
    app.exit(process.exitCode || 0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
