const test = require("node:test");
const assert = require("node:assert/strict");
const { Copilot, copilotModels } = require("../app/copilot");
const { availableKey, saveConfig } = require("../app/providers");

const model = {
  id: "vision",
  provider: { kind: "copilot" },
  capabilities: { supports: { vision: true, toolCalls: true } },
};
const invocation = { toolName: "desktop", toolCallId: "one" };
const scroll = { steps: [{ action: "scroll", dy: 120 }] };
const reply = { data: { content: "Done" } };

function fixture(overrides = {}, request = assert.fail) {
  const events = [];
  const session = {
    rpc: {
      model: { getCurrent: async () => ({ modelId: model.id }) },
      tools: {
        initializeAndValidate: async () => {},
        getCurrentMetadata: async () => ({ tools: [{ name: "desktop" }] }),
      },
    },
    sendAndWait: async () => reply,
    disconnect: async () => events.push("disconnect"),
  };
  const client = {
    getAuthStatus: async () => ({ isAuthenticated: true }),
    listModels: async () => [model],
    createSession: async (options) => {
      session.options = options;
      session.call = options.tools.definitions[0].handler;
      return session;
    },
    forceStop: async () => events.push("abort"),
    stop: async () => {
      events.push("stop");
      return [];
    },
  };
  const provider = new Copilot(
    null,
    {
      connect: () => client,
      model: model.id,
      language: "en",
      status() {},
      arm() {},
      cancel() {},
      frame: async () => "data:image/png;base64,AA==",
      act: assert.fail,
      done: (text) => events.push(text),
      error: (message) => events.push(message),
      ...overrides,
    },
    request,
  );
  return { provider, events, client, session };
}

test("Copilot is explicit, preserves Codex voice and resets action review", () => {
  assert.equal(
    availableKey({}, { COPILOT_CLI_PATH: "/bin/copilot" }),
    undefined,
  );
  const saved = saveConfig(
    { provider: "chatgpt", localVoice: true },
    {
      provider: "copilot",
      model: "vision",
      preferences: "",
      reviewMode: "never",
      localVoice: false,
    },
  );
  assert.equal(saved.provider, "copilot");
  assert.equal(saved.localVoice, true);
  assert.equal(saved.reviewMode, "all");
});

test("Copilot only lists eligible GitHub models and closes signed-out clients", async () => {
  const { client, events } = fixture();
  client.listModels = async () => [
    model,
    { ...model, provider: { kind: "loki" } },
    { ...model, provider: undefined },
    { ...model, policy: { state: "disabled" } },
    { ...model, capabilities: { supports: { vision: true } } },
    { ...model, capabilities: { supports: { toolCalls: true } } },
  ];
  assert.deepEqual(await copilotModels(() => client), [{ id: "vision" }]);
  client.getAuthStatus = async () => ({ isAuthenticated: false });
  await assert.rejects(
    copilotModels(() => client),
    /Sign in/,
  );
  assert.deepEqual(events, ["stop", "stop"]);
});

test("Copilot restricts tools and returns a fresh screen after validated actions", async () => {
  const frames = ["AA==", "AQ=="];
  const { provider, session, events } = fixture({
    frame: async () => "data:image/png;base64," + frames.shift(),
    observe: async () => "hint",
    act: async (steps) => {
      assert.deepEqual(steps, scroll.steps);
      return "Scrolled";
    },
  });
  session.sendAndWait = async (message) => {
    assert.equal(
      session.options.permissions.onRequest({ kind: "shell" }).kind,
      "denied-by-rules",
    );
    assert.deepEqual(session.options.tools.availableTools, ["custom:desktop"]);
    assert.equal(message.prompt, "hint\ninspect");
    assert.deepEqual(message.attachments, [
      { type: "blob", mimeType: "image/png", data: "AA==" },
    ]);
    const output = await session.call(scroll, invocation);
    assert.equal(output.textResultForLlm, "Scrolled\nhint");
    assert.deepEqual(output.binaryResultsForLlm, [
      { type: "image", mimeType: "image/png", data: "AQ==" },
    ]);
    return reply;
  };
  await provider.ask("inspect");
  assert.deepEqual(events, ["disconnect", "stop", "Done"]);
  await assert.rejects(session.call(scroll, invocation), /No active/);
});

test("Copilot refuses unexpected tools and stale models before screen capture", async () => {
  const { provider, session, events } = fixture({ frame: assert.fail });
  session.rpc.tools.getCurrentMetadata = async () => ({
    tools: [{ name: "desktop" }, { name: "shell" }],
  });
  await provider.ask("inspect");
  assert.match(events.at(-1), /isolate/);
  const stale = fixture({ model: "missing", frame: assert.fail });
  await stale.provider.ask("inspect");
  assert.match(stale.events.at(-1), /available GitHub Copilot/);
});

test("Stop rejects delayed desktop calls and ignores late answers", async () => {
  const { provider, session, events } = fixture();
  session.sendAndWait = async () => {
    provider.interrupt();
    await assert.rejects(session.call(scroll, invocation), {
      name: "AbortError",
    });

    test("Copilot stops on invalid steps instead of allowing the SDK to retry", async () => {
      const { provider, session, events } = fixture();
      session.sendAndWait = async () => {
        await assert.rejects(
          session.call({ steps: [{ action: "unknown" }] }, invocation),
          /Unsupported action/,
        );
        return reply;
      };
      await provider.ask("inspect");
      assert.deepEqual(events, ["abort", "Unsupported action", "stop"]);
    });
    return reply;
  };
  await provider.ask("inspect");
  assert.deepEqual(events, ["abort", "stop"]);
});

test("Copilot voice sends only the local transcript and image; Whisper failure stays local", async () => {
  const { provider, session, events } = fixture({}, async (url) => {
    assert.match(url, /127\.0\.0\.1.*\/inference$/);
    return Response.json({ text: "Describe this page" });
  });
  session.sendAndWait = async (message) => {
    assert.equal(message.prompt, "Describe this page");
    assert.doesNotMatch(JSON.stringify(message), /audio|AQID/);
    return reply;
  };
  await provider.ask(null, "data:audio/wav;base64,AQID");
  assert.equal(events.at(-1), "Done");
  const offline = fixture({ connect: assert.fail }, async () => {
    throw Error("fetch failed");
  });
  await offline.provider.ask(null, "data:audio/wav;base64,AQID");
  assert.match(offline.events[0], /Whisper/);
});
