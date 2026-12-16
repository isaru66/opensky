# Run Opensky locally

If you want to say “scroll down” or point to a button without a cloud account, start with **Ollama and Whisper**. If you already use [MonstarX Studio](https://github.com/saadkamal/monstarx-studio), load a vision model there and skip Ollama. For live questions about a changing screen, try **MiniCPM Live**.

Once the models are downloaded, all three routes can run with the internet disconnected. There’s no API key or per-minute charge. The local servers run separately from Opensky. Choose one route and follow its setup below.

## Ollama

1. Install [Ollama](https://ollama.com/download), disable its cloud features and start it. Keep the server on this computer.
2. Run `ollama pull qwen3-vl:2b-instruct`. This was the quickest model in my [pointing test](latency.md#local-models).
3. Open **Settings → Connection** in Opensky. Select **Ollama**, choose the installed model, and save. Try `point to the mute button` while the call controls are visible. This phrasing draws a label. It won’t click a guessed coordinate.

Opensky checks the model’s local metadata and vision support before sending an image. A text-only model, a cloud tag or an alias that points to a remote model won’t work. For speech, add Whisper below.

I’d try [Qwen3-VL 2B Instruct](https://ollama.com/library/qwen3-vl:2b-instruct) first. It placed the marker inside all seven controls in my [screenshot test](latency.md#pointing-at-controls). [4B Instruct](https://ollama.com/library/qwen3-vl:4b-instruct) matched that result and took longer. Gemma 3 4B found one of seven. Check the labels in your own apps before asking a model to click. These results cover seven images and say little about longer tasks.

## MonstarX Studio

1. Open [MonstarX Studio](https://github.com/saadkamal/monstarx-studio) on Mac or Windows. Load a model that accepts pictures. I tested **Qwen4 35B-A3B 4-bit** on Apple silicon. Leave network sharing off.
2. Keep the local API on port `8080`. In Opensky choose **MonstarX Studio** and refresh the list. Check that you see the model you loaded. If you change models in Studio, refresh here too.
3. Save and try `highlight the Save button`. For a first test, use a window with sample data.

For fast responses, keep Qwen4 in memory if it fits. In the latest Studio source the 10 GB Memory Saver preset can also read screenshots with compatible Qwen4 weights. It was much slower on my Mac. The 5 GB preset is for text. With Studio 0.6.0, switch Memory Saver off for images.

## Follow-up questions about the conversation

After an answer, try “What did I just ask?” or “No, I meant the second suggestion. Why is it faster?” In English, Opensky can answer explicit questions about the conversation and corrections using the recent dialogue without adding a new screenshot or control labels. It keeps up to four exchanges while the same client is open. A question like “Which button is selected?” still uses a fresh screen.

This applies to text in Ollama, MonstarX Studio, Vercel AI Gateway, OpenRouter API and compatible gateways, including speech transcribed locally by Whisper. It does not change live video or native audio connections. The selected provider still receives the question and conversation history.

## Add voice with Whisper

I added two optional servers to the [Studio source tree](https://github.com/saadkamal/monstarx-studio/blob/main/docs/opensky.md). You can run either from a terminal without installing the Studio desktop app. They’re separate from the Studio 0.6.0 downloads. For the setup scripts you’ll need Node.js 22.18+ or 24, CMake, a C++ toolchain, curl and tar. I tested the builds on Apple silicon. The Windows and Linux helper builds still need testing on those platforms.

```sh
git clone https://github.com/saadkamal/monstarx-studio.git
cd monstarx-studio
npm run setup:opensky -- whisper
npm run opensky -- whisper
```

Setup builds whisper.cpp and downloads the multilingual `base` model (148 MB). If you already have `base.en`, stop the server, update the Studio checkout and rerun setup. The English-only file stays on disk. The updated helper uses the multilingual model on the next start.

Start with `base` for faster transcription, especially on a CPU. If Whisper often mishears short commands, try `small` (488 MB). In the [12-command test](benchmarks/whisper.md), `small` matched 10 shortcuts and `base` matched 8. Your microphone, language and hardware can change the result.

To switch, stop the server, run `npm run setup:opensky -- whisper --small`, then restart it with `npm run opensky -- whisper`. Repeat without `--small` to switch back.

Leave the server running. In Opensky, choose **Settings → Connection** and select Ollama, MonstarX Studio, Vercel AI Gateway, DeepSeek API or OpenAI-compatible API. For ChatGPT, turn on **Use local Whisper for voice** in [Opensky 0.7.0 or later](../README.md#download). Click **Refresh** and look for **Whisper ready**. Set **Language** for short requests, or use **Automatic** for language detection. If Whisper has no language code for your choice, use text or a voice provider that understands it.

Allow microphone access and try “scroll down” in a test window. With Ollama and Studio, requests that need vision go to the local model. With Vercel AI Gateway, the transcript and screenshot go to Vercel and the selected provider. With DeepSeek, they go to DeepSeek. With an [OpenAI-compatible API](../SECURITY.md#custom-gateways), they go to your configured URL.

**If a spoken command feels slow**, try typing the same [built-in command](commands.md) first. A match like “scroll down” runs locally. If Whisper hears different words, Opensky may ask the vision model instead. With a cloud model, an action and a follow-up check of the updated screen can take two network round trips after transcription.

Whisper can mishear you. A spoken command can click or type as soon as it’s recognized. Stay at the keyboard and use **Stop** to end listening.

### Using Whisper with GitHub Copilot

In a [source build](../README.md#build-from-source), select **GitHub Copilot** in **Settings → Connection** after signing in with Copilot CLI. Click **Refresh** after starting Whisper. **Whisper ready** enables voice without a separate audio model. Exact local commands can skip Copilot; other requests send the transcript and screen, never the microphone audio. If Whisper stops, use text until you restart Whisper and refresh.

To check the connection with your account, use a desktop with only sample data visible. Ask “Place a label saying Demo over the center of the screen,” then ask what is visible on screen. Try a screen question by voice and press **Stop** during a request. Confirm listening stops and no further actions run. These requests count toward your Copilot allowance.

### Using Whisper with a ChatGPT subscription

Sign in through Codex and choose a vision model. With local Whisper enabled, it doesn’t need native audio support. You don’t need Ollama or a local vision model. Save your changes, start listening and try “scroll down”, “a little more” or “new tab”. These commands run locally without sending a screenshot. Try “what does this error mean?” and ChatGPT receives the transcript and screen image. Your usual plan limits apply.

Whisper can start transcribing a short command during the pause at the end. If you continue speaking before the pause ends, Opensky discards that attempt. Press Escape to stop. If Whisper goes offline, you can still type. Restart the server and click **Refresh** to use voice again. Changing the speech setting clears **Listen automatically on launch** until you choose it again.

[See my setup with Terra and rerun the scroll benchmark](fast-voice.md#run-the-test).

## MiniCPM Live

MiniCPM-o 4.5 takes both microphone audio and images. It works on its own, without Whisper, Ollama or a second language model. MiniCPM Live answers in text. Its replies can’t click or type. You can still type [built-in commands](../README.md#local-commands) yourself.

From the Studio checkout above, run these commands.

```sh
npm run setup:opensky -- minicpm
npm run opensky -- minicpm --memory-saver
```

The model files total about 6.8 GB. Allow extra space for the build. For repeated sessions you can omit `--memory-saver` to keep the model loaded between connections. In a current source build of Studio, **Settings → Advanced → Opensky** also has Load and Unload controls for both servers. Choose one way to start each server.

Choose **MiniCPM Live** in Opensky and start listening. Ask “What color is the button now?” as you switch windows. Opensky sends one second of audio and one JPEG at a time, including during silence. **Stop** closes the session. In Memory Saver this releases the model. Stop the terminal server with Ctrl+C when you’re finished.

## Local services and privacy

| Service | Default address | Port override in Opensky |
| --- | --- | --- |
| Ollama | `127.0.0.1:11434` | `OPENSKY_OLLAMA_PORT` |
| MonstarX Studio | `127.0.0.1:8080` | `OPENSKY_STUDIO_PORT` |
| Whisper | `127.0.0.1:8178` | `OPENSKY_WHISPER_PORT` |
| MiniCPM | `127.0.0.1:9060` | `OPENSKY_MINICPM_PORT` |

Overrides change the client port only. Use trusted local services. Loopback keeps traffic on this computer, but other programs on it could impersonate a service. Opensky rejects redirects and requires Studio’s restricted MiniCPM build. That server uses temporary media files. An interrupted process can leave files behind. [Read the privacy notes](../SECURITY.md) before sharing a sensitive window.

If the model list is empty, start the server and refresh the connection. If you see **Text only**, check Whisper. For MiniCPM, unload other large models and give the first connection time to load the weights. No local route automatically falls back to a cloud provider.
