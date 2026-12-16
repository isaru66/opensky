const { existsSync, mkdtempSync, rmSync } = require("node:fs");
const { homedir, tmpdir } = require("node:os");
const { delimiter, isAbsolute, join } = require("node:path");
const { tool, validate } = require("./commands");
const { instructions } = require("./realtime");
const { WhisperGateway } = require("./vercel");

const unavailable =
  "Select an available GitHub Copilot vision model in Settings.";
const failed =
  "GitHub Copilot request failed. Check your connection and plan limits.";
const update =
  "Could not start GitHub Copilot CLI. Update the CLI and try again.";

function executable() {
  const win = process.platform === "win32";
  const folders = [
    join(homedir(), ".local", "bin"),
    ...(win ? [] : ["/opt/homebrew/bin", "/usr/local/bin"]),
    ...(process.env.PATH || "").split(delimiter),
  ];
  const paths = process.env.COPILOT_CLI_PATH
    ? [process.env.COPILOT_CLI_PATH]
    : folders
        .filter(isAbsolute)
        .map((dir) => join(dir, win ? "copilot.exe" : "copilot"));
  const path = paths.find((file) => isAbsolute(file) && existsSync(file));
  if (!path) throw Error("Install GitHub Copilot CLI and refresh Settings.");
  return path;
}

function connect(directory) {
  const path = executable();
  const { CopilotClient } = require("@microsoft/copilot-sdk");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PATH|SYSTEMROOT|TEMP|TMP|TMPDIR|LANG|XDG_CONFIG_HOME|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|COPILOT_HOME|HTTPS?_PROXY|NO_PROXY)$/i.test(
        key,
      ),
    ),
  );
  // Empty mode disables the CLI keychain. Restrict the signed-in session explicitly.
  return new CopilotClient({
    mode: "coding-agent",
    runtime: { kind: "spawned-stdio", path, workingDirectory: directory, env },
    github: { useLoggedInUser: true },
  });
}

async function withClient(factory, signal, run) {
  const directory = mkdtempSync(join(tmpdir(), "opensky-copilot-"));
  let client;
  const stop = () =>
    client
      .forceStop()
      .catch(() => console.warn("Copilot CLI shutdown failed."));
  try {
    client = await factory(directory);
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    let auth;
    try {
      auth = await client.getAuthStatus();
    } catch {
      throw Error(update);
    }
    if (!auth.isAuthenticated)
      throw Error("Sign in with GitHub Copilot CLI and refresh Settings.");
    signal.throwIfAborted();
    const catalog = await client.listModels().catch(() => {
      throw Error(failed);
    });
    const models = catalog
      .filter(
        ({ provider, capabilities, policy, utility }) =>
          provider?.kind === "copilot" &&
          !utility &&
          policy?.state !== "disabled" &&
          capabilities?.supports?.vision &&
          capabilities.supports.toolCalls,
      )
      .map(({ id }) => ({ id }));
    if (!models.length) throw Error(unavailable);
    signal.throwIfAborted();
    return await run(client, models, directory);
  } finally {
    signal.removeEventListener("abort", stop);
    if (client) {
      try {
        const errors = await client.stop();
        if (errors.length) await stop();
      } catch {
        await stop();
      }
    }
    rmSync(directory, { recursive: true, force: true });
  }
}

function copilotModels(factory = connect) {
  return withClient(factory, AbortSignal.timeout(20000), (_, models) => models);
}

class Copilot extends WhisperGateway {
  static label = "GitHub Copilot";

  async screen(signal) {
    signal.throwIfAborted();
    this.status("Looking…");
    const frame = await this.frame();
    signal.throwIfAborted();
    const match =
      /^data:(image\/(?:jpeg|png|webp));base64,([a-zA-Z0-9+/]+=*)$/.exec(frame);
    if (!match) throw Error("Missing screen image.");
    const hint = await this.observe?.(frame);
    signal.throwIfAborted();
    return { hint, image: { mimeType: match[1], data: match[2] } };
  }

  async respond(text, _, turn) {
    const { signal } = turn;
    this.arm();
    this.status("Thinking…");
    const answer = await withClient(
      this.connect ?? connect,
      signal,
      async (client, models, directory) => {
        if (!models.some(({ id }) => id === this.model))
          throw Error(unavailable);
        const seen = new Set();
        let pending = false,
          active = false;
        const handler = async (args, { toolCallId, toolName }) => {
          signal.throwIfAborted();
          if (!active) throw Error("No active desktop request.");
          try {
            if (
              pending ||
              !toolCallId ||
              seen.has(toolCallId) ||
              toolName !== tool.name
            )
              throw Error("Paused · Duplicate or overlapping tool request.");
            if (seen.size >= 20) throw Error("Paused after 20 steps.");
            pending = true;
            seen.add(toolCallId);
            const result = await this.act(validate(args?.steps));
            signal.throwIfAborted();
            this.arm();
            const { hint, image } = await this.screen(signal);
            pending = false;
            this.status("Checking…");
            return {
              resultType: "success",
              textResultForLlm: [result || "Executed", hint]
                .filter(Boolean)
                .join("\n"),
              binaryResultsForLlm: [{ type: "image", ...image }],
            };
          } catch (error) {
            // Tool exceptions alone are recoverable by the SDK. Stop the whole turn.
            if (!signal.aborted) this.fail(error.message);
            throw error;
          }
        };
        const session = await client
          .createSession({
            model: this.model,
            workingDirectory: directory,
            configDirectory: directory,
            enableConfigDiscovery: false,
            instructions: { skipCustomInstructions: true },
            extensions: { enabled: false },
            agents: { includedBuiltinAgents: [], directories: [] },
            skills: { includedBuiltinSkills: [], directories: [] },
            mcp: { servers: {}, enableApps: false },
            state: {
              infiniteSessions: { enabled: false },
              memory: { enabled: false },
              enableCrossSessionStore: false,
              skipEmbeddingRetrieval: true,
            },
            systemMessage: {
              mode: "replace",
              content: [instructions, this.preferences]
                .filter(Boolean)
                .join("\n"),
            },
            permissions: { onRequest: () => ({ kind: "denied-by-rules" }) },
            tools: {
              availableTools: ["custom:desktop"],
              definitions: [
                {
                  name: tool.name,
                  description: tool.description,
                  parameters: tool.parameters,
                  skipPermission: true,
                  handler,
                },
              ],
            },
          })
          .catch(() => {
            throw Error(failed);
          });
        try {
          let tools, model;
          try {
            await session.rpc.tools.initializeAndValidate();
            tools = await session.rpc.tools.getCurrentMetadata();
            model = await session.rpc.model.getCurrent();
          } catch {
            throw Error(update);
          }
          if (model.modelId !== this.model) throw Error(unavailable);
          if (tools.tools?.length !== 1 || tools.tools[0].name !== tool.name)
            throw Error("GitHub Copilot could not isolate desktop actions.");
          const { hint, image } = await this.screen(signal);
          this.status("Thinking…");
          active = true;
          const response = await session
            .sendAndWait(
              {
                prompt: [hint, text].filter(Boolean).join("\n"),
                attachments: [{ type: "blob", ...image }],
              },
              120000,
            )
            .catch(() => {
              throw Error(failed);
            });
          if (pending || !response?.data?.content?.trim()) throw Error(failed);
          return response.data.content;
        } finally {
          active = false;
          if (!signal.aborted)
            await session.disconnect().catch(() => {
              throw Error(failed);
            });
        }
      },
    );
    if (!signal.aborted) this.done(answer);
  }
}

module.exports = { Copilot, copilotModels };
