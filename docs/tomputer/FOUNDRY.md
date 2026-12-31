# Microsoft Foundry with Entra ID

tomputer sends every model request to one Microsoft Foundry resource (an Azure AI services account), signed in with Microsoft Entra ID. There are no API keys, no other providers and no fallback. This page explains how that works, what leaves the computer, what we found in Foundry, and where later features plug in.

## In short

| | |
| --- | --- |
| Sign-in | Microsoft Entra ID through the Azure CLI (`az login --use-device-code`). Tokens for `https://cognitiveservices.azure.com/.default`. |
| Where tokens live | In memory in the main process, until 5 minutes before they expire. Never in a renderer, log, error, file, URL or child environment. |
| Address | The resource, like `https://<resource>.openai.azure.com`. Any of its hosts or a pasted project or API address is accepted and reduced to the resource. |
| API | OpenAI v1 Responses API at `/openai/v1/responses`, the same client and request format as upstream's OpenAI connection (`app/openai.js`). No `api-version`. |
| Models | Deployments `gpt-6.2-sol` (suggested), `gpt-6.3-astra` and `gpt-6-luna`. |
| Role needed | **Cognitive Services User** (or Foundry User) on the resource. Cognitive Services OpenAI User is enough for chat, but not for Speech or Decision. |
| Settings | `foundry.endpoint`, `foundry.tenantId`, `foundry.deployments` (the successful chat checks), `models.foundry` (the selected deployment), voice choices and `maiDecision` in `%APPDATA%\Tomputer\preferences.json`. No secrets are saved. |
| Environment | `TOMPUTER_FOUNDRY_ENDPOINT` and `TOMPUTER_FOUNDRY_TENANT_ID` are used when nothing is saved. |

## How it works

```mermaid
flowchart LR
  subgraph Windows["Renderer windows (sandboxed)"]
    Setup["Setup: Foundry screen<br>app/tomputer/setup.js"]
    Bar["Bar and Settings<br>app/tomputer/settings.js"]
  end
  subgraph Main["Main process"]
    IPC["IPC 'foundry'<br>app/tomputer/main.js"]
    Connect["connect / status<br>app/tomputer/connect.js"]
    Client["Foundry client<br>(upstream OpenAI client)<br>app/tomputer/foundry.js"]
    Signed["signedFetch"]
    Tokens["Tokens<br>app/tomputer/entra.js"]
  end
  AZ["Azure CLI<br>az account get-access-token"]
  Foundry["Foundry resource<br>/openai/v1/responses"]
  Setup -- "endpoint, model id" --> IPC --> Connect --> Signed
  Client --> Signed
  Signed -- "Bearer token, only for the resource" --> Foundry
  Signed --> Tokens --> AZ
```

1. **Sign-in broker.** `Tokens` in [app/tomputer/entra.js](../../app/tomputer/entra.js) asks the Azure CLI for a token: `az account get-access-token --scope <scope> [--subscription <id> | --tenant <id>] --output json`. On Windows it runs `cmd.exe /d /c az …`, because the CLI is a `.cmd` script. Every argument is a fixed word or matched a strict pattern; nothing from a person, a model or a screen reaches the command line. The child process gets the environment minus every name that looks like a secret (`*_KEY`, `*SECRET`, `*TOKEN`, `*PASSWORD`). Requests for the same scope and tenant share one CLI call and one cached token.
2. **The right tenant.** The Azure CLI's default account can be in another tenant than the resource, and the default changes whenever someone runs `az account set`. Foundry answers a token from another tenant with **HTTP 400** `Token tenant … does not match resource tenant.` and names no tenant. So:
   - `signedFetch` turns that 400 into a sign-in error with reason `tenant`.
   - With no tenant specified, setup then tries the other tenants the Azure CLI is signed in to (from `az account list`, at most 8). Only a successful deployment check can be confirmed. The saved tenant comes from the explicitly requested tenant, discovery or the signed-in account's tenant claim.
   - For a tenant, the broker picks a subscription in it and passes `--subscription`, so the CLI uses the account that's signed in there. With `--tenant` alone, the CLI uses its default account, which fails with AADSTS50020 when that account doesn't exist in the tenant.
3. **Signing requests.** `signedFetch` in [app/tomputer/foundry.js](../../app/tomputer/foundry.js) is bound to one capability. The default accepts only the exact resource URL plus `/openai/v1/responses`. Speech and Decision each use their own exact HTTPS paths on the same resource's `cognitiveservices.azure.com` host below. The signer rejects other hosts, paths and queries **before** token lookup, checks cancellation again after lookup, sets `Authorization: Bearer <token>` and rejects redirects. A 401 forgets cached tokens. A 401, a 403 or a tenant mismatch becomes a safe `SignInError`. Transport errors never forward raw headers.
4. **The chat client.** `Foundry` extends upstream's `OpenAI` client, so screenshots, the desktop tool, streaming, `store: false`, `reasoning.effort: "low"`, `parallel_tool_calls: false` and replay of encrypted reasoning work exactly as upstream. Only the address and the sign-in differ. `app/main.js` maps the `foundry` connection to it.
5. **Setup.** [app/tomputer/setup.js](../../app/tomputer/setup.js) replaces setup's "Choose your AI" step (`ai`) with one screen, "Connect Microsoft Foundry":
   - The address field is filled from the saved or environment address.
   - **Connect** signs in and checks each deployment with one synthetic picture: a red circle on the left and a blue circle on the right (640 × 320). The probe does not change the active connection.
   - The screen shows "Signed in as …" and the models. A model that can't see pictures, or isn't deployed, is shown but can't be chosen. The first one that can see is suggested.
   - **Continue** atomically saves the latest checked address, tenant, successful deployments and chosen model through upstream's `connect` handler. Holding Enter after **Connect** cannot press **Continue**. A change of resource or tenant turns off control-name sharing and changes **Required checks only** to **Only when it matters**. **Every click and keystroke** remains in force if selected.
   - The foot link keeps the current choice or decides later, as upstream.
6. **Settings.** [app/tomputer/settings.js](../../app/tomputer/settings.js) shows only Microsoft Foundry and chat models that passed the last saved check. Older profiles show just their saved model until checked again. Use **Your AI → Switch → Microsoft Foundry** to repeat the check. **Typing language** is under **Voice**.

The main process ignores inherited keys and legacy provider preferences, rejects legacy connection and voice IPC, and never chooses a fallback. An unconfigured profile cannot send model requests. The upstream CLI entry point is disabled because it selects providers independently. Built-in local commands remain local.

## Windows capture and local approvals

On Windows 11 26H2, Windows can refuse live display video even when it allows individual pictures. For this refusal only, Tomputer can request a fresh still of the selected display each time a picture is needed. It rechecks Windows policy and the computer, user and desktop-app settings before and after each still. Stop, releasing the share or switching displays invalidates pending pictures. A recording or **One window only** never switches to a full-display picture.

If capture fails, check **Settings → Privacy & security → Screen capture and screen recording** in Windows. A denial, unreadable setting or unrecognized value blocks stills. Leave managed restrictions in place. No setting is changed by Tomputer. A new session tries live video again.

In **Settings → Ask before**, **Required checks only** is the old `never` setting, not a waiver of consent. An identified consent action, including accepting cookies, still needs **Allow** or the supported local keyboard shortcut in the review window. A nearby “Reject all”, a model describing a harmless click or an activation key cannot waive the check. Control names can be misleading or missing; choose **Every click and keystroke** for sensitive tasks. Upgrades retain that choice and the current setup step.

Chat and Realtime validate completed replies before accepting desktop calls. A failure, incomplete result, cancellation or refusal mixed with a call cannot dispatch the call. A short answer stays in the bar. If a scroll cannot be confirmed, an answer can stay with a warning rather than prompting another scroll.

## Czech voice

In **Settings → Voice** select a mode, then close Settings and press the microphone in the bar. Changing the selection stops the active session; enabling or switching modes turns off control-name sharing and resets **Required checks only** to **Only when it matters**. Changing the resource or tenant disables voice. The saved choices are `foundryVoice` (`off` by default, `mai` or `realtime`), `maiVoice` (the selected Czech voice ID below) and `realtimeVoice` (`marin` or `cedar`); the legacy `voice` flag alone never enables capture. **One window only** remains typing-only. No wake word, background listener, automatic start, hands-free Settings, local speech, voice trials or camera access. A lock or failure ends listening. Unlocking, reconnecting a device or retrying a request does not restart it.

- **Czech with MAI:** [speech.js](../../app/tomputer/speech.js) reuses upstream's voice activity detector without local transcription or speculative uploads. After a pause of 1.2 seconds it transcribes the final WAV in Czech. A request hitting the 30-second cap stops instead of acting on a fragment. A standalone “Stop”, “Zastav” or “Přestaň poslouchat” ends the session before capturing a picture. Exact built-in commands are checked before chat. Other requests go to Sol, Astra or Luna, selected in **Your AI**, through the same screen-bound tool loop as typing. Only final model replies accepted by the desktop guard go to MAI-Voice as escaped text; answers over 700 characters get a short spoken excerpt and a full text reply.
- **GPT Realtime 2.1:** [realtime.js](../../app/tomputer/realtime.js) obtains the token in main, opens only the exact WSS deployment below without redirects and waits for the Czech audio session settings to be accepted before starting the mic. The model takes audio directly; no MAI transcription or local spoken Stop is promised in this mode. Upstream `Live` samples frames during speech, submits selected views, and validates complete tool responses against the current turn and bound screen. Only audio belonging to the final accepted response is played. `gpt-live-1.2` uses a different protocol and is not a fallback.
- **Stop or Esc** ends capture, playback, the socket and pending work. The active bar's main frame alone can request the microphone. Both modes use 20 ms blocks of mono PCM16 at 24 kHz. The bar plays replies locally in that audio context; it withholds mic blocks during playback and briefly afterwards to avoid hearing its own reply. Speak again after playback. During action review no microphone blocks reach the AI. No speech, even with a number, can grant consent. Approval remains in its own window. Both voice modes wait for any final screen check before speaking.

## Optional error-message check

**Settings → Your AI → MAI Decision 1.1 (experiment)** appears after connecting. It saves a boolean `maiDecision`, off by default. Changing the setting stops the current session. Changing the resource or tenant turns it off. Setup tests chat deployments only; enabling this experiment requires the existing `Decision-1.1` deployment and access to it.

Type **“Je na obrazovce chybové hlášení?”** or **“Is there an error message on screen?”** as a standalone request, or say the Czech question in **Czech with MAI**. [decision.js](../../app/tomputer/decision.js) recognizes only these questions and a few exact wording variants. In the first round, after the normal screen or selected-window binding, it sends that image and one fixed yes/no question instead of making a chat request. It does not send control hints, conversation history, personal preferences, the original prompt or tools to Decision. Standard MAI transcription and spoken replies still apply. Other requests, including a question followed by an action, use the normal guarded path. GPT Realtime does not use Decision.

The main process validates `answers.error_visible.noul` from `microsoft-decision-1.1`. A probability of 0.8 or more means yes, 0.2 or less means no. In between, the bar says it cannot tell. Only fixed reply text can reach the bar and conversation history. No result permits input or approval. Stop cancels the request and a changed display invalidates the answer. Missing access, timeouts or malformed replies fail explicitly; there is no automatic retry on chat. For a detailed explanation, ask the chat model a follow-up.

See [the paired measurements and live check](DECISION.md) for latency, token counts, correctness and limits.

## What leaves the computer

| Destination | What | When |
| --- | --- | --- |
| The configured Foundry resource, chat | Screenshots, the conversation and the desktop tool's results, with an Entra token | Normal chat requests |
| Same resource, MAI Decision | One bound image and a fixed error-message question | Only a matching request with the experiment on, instead of chat |
| Same resource, Azure Speech | A completed voice clip for MAI-Transcribe; reply text for MAI-Voice | Only in the manually started MAI mode |
| Same resource, GPT Realtime | Live mic audio, preferences, selected screen images and tool results | Only while manually listening in Realtime mode |
| The candidate Foundry resource | One synthetic picture and a fixed question per deployment, with an Entra token | When you press Connect in setup, including tenant discovery |
| Microsoft Entra ID, through the Azure CLI | The CLI's own refresh tokens | When a token is needed or expires |

Tomputer saves no audio. Screen sharing remains behind the bar's existing request and frame checks. Neither Whisper nor llama is started or bundled. Remote use can incur charges and is subject to the resource's data policies.

## Foundry inventory

Found in December 2026 in the subscription named **tokubica**. The development resource is an AIServices account in swedencentral with local (key) authentication turned off, so Entra ID is the only way in. Find it with `az cognitiveservices account list --subscription tokubica -o table`. It has three hosts, all with the same name:

| Host | Used for |
| --- | --- |
| `https://<resource>.openai.azure.com` | OpenAI v1 (chat completions, responses), realtime and live sockets |
| `https://<resource>.services.ai.azure.com` | Foundry APIs, OpenAI v1, projects at `/api/projects/<project>` |
| `https://<resource>.cognitiveservices.azure.com` | Speech (MAI-Voice, MAI-Transcribe), Voice Live, Decision, OpenAI v1 |

All three accept a token for `https://cognitiveservices.azure.com/.default` or `https://ai.azure.com/.default`. A Foundry **project** endpoint accepts only the `ai.azure.com` one.

### Chat and vision models

| Family | Deployment | Model version | SKU | Notes |
| --- | --- | --- | --- | --- |
| Sol | `gpt-6.2-sol` | 2026-11-17 | GlobalStandard | Read every test picture correctly, including very small ones. Suggested. |
| Astra | `gpt-6.3-astra` | 2026-12-11 | GlobalStandard | Misread some tiny test pictures. Passed the two-circle check. |
| Luna | `gpt-6-luna` | 2026-09-22 | GlobalStandard | Sometimes reported the same color twice with adjacent solid halves. Passed five consecutive two-circle probes. |

All three were already deployed; nothing was created. The resource also has `gpt-6.2-astra`, which is not in the three-model catalog. The synthetic check is not a guarantee of accuracy on real screens.

What works with all three, checked live:

- Responses API with function tools, `store: false`, `instructions`, streaming, input images as data URLs, and replay of the reasoning and function call items in the next turn.
- `reasoning.effort`: `low`, `medium`, `high`, `xhigh`, `max`. Sol and Astra reject `none`.
- `temperature` is rejected by the Responses API; leave it out. Use `max_output_tokens`, not `max_tokens`.
- Chat completions rejects function tools when reasoning is on, so tools need the Responses API.
- A `{"type":"computer"}` tool returns `computer_call` items with an `actions` array. `computer_use_preview` is rejected. Not used yet.

### Speech, Realtime and other capabilities

`capabilities` in [app/tomputer/foundry.js](../../app/tomputer/foundry.js) records each host, path and token scope. `addressFor(endpoint, name)` builds the address. `realtime`, `speech`, `transcribe` and `decision` are in use; the other voice protocols and the separate OpenAI Decisions API are inventory only.

| Capability | What to use | Call shape |
| --- | --- | --- |
| `realtime` (speech to speech) | Deployment `gpt-realtime-2.1` (GA). Also `gpt-realtime-whisper` and `gpt-realtime-translate`. | `wss://<resource>.openai.azure.com/openai/v1/realtime?model=gpt-realtime-2.1` with an `Authorization: Bearer` header. Returns `session.created` in the GA realtime format. Upstream's `app/realtime.js` already speaks this protocol over `ws` in the main process. |
| `live` (full-duplex voice) | Deployment `gpt-live-1.2` (GA). `gpt-live-1.1` is Preview. | `wss://<resource>.openai.azure.com/openai/v1/live/sessions`, then send `{"type":"session.start","session":{"model":"gpt-live-1.2",…}}`. Returns `session.started`. Audio is 24 kHz PCM16 mono. |
| Voice Live | Any realtime deployment | `wss://<resource>.cognitiveservices.azure.com/voice-live/realtime?api-version=2025-10-01&model=…` |
| `transcribe` (MAI speech to text) | MAI-Transcribe-2.5 (65 languages, including Czech). An Azure Speech feature, not a deployment. | `POST https://<resource>.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15`, multipart with an `audio` part and a `definition` part such as `{"locales":["cs"],"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}`. Plain `Bearer` token. A Czech round trip came back word for word in about 0.6 s. Streaming: deployment `MAI-Transcribe-2-Streaming` (Preview) through the Speech SDK, not tested. |
| `speech` (MAI text to speech) | MAI-Voice voices, all Preview. Czech: `cs-CZ-Harper` and `cs-CZ-Grant`, each `:MAI-Voice-2.1` or `:MAI-Voice-2.1-Flash`. | `POST https://<resource>.cognitiveservices.azure.com/tts/cognitiveservices/v1` with `Content-Type: application/ssml+xml`, `X-Microsoft-OutputFormat: raw-24khz-16bit-mono-pcm` and an SSML body with `<voice name="cs-CZ-Harper:MAI-Voice-2.1-Flash">`. |
| `decision` (MAI Decision 1.1) | Deployment `Decision-1.1`, model `Microsoft-Decision-1.1` version `1` (GA) | `POST https://<resource>.cognitiveservices.azure.com/providers/microsoft/v1/systemone` with `{"model":"Decision-1.1","state":"Current screen image:screen.png","questions":{"error_visible":{"type":"noul","instructions":"…"}},"assets":{"screen.png":{"type":"image","format":"png","data_base64":"…"}}}`. JPEG uses `screen.jpeg` and `jpeg`. Tomputer uses only `noul` (yes/no probability), not `choice` or `score`. |
| Decisions API | `gpt-6-luna` only | `POST https://<resource>.openai.azure.com/openai/v1/decisions` with a list of `predicate`, `choice` or `score` questions and Responses-style `input`. |

Access and deployment notes:

- Browser WebSockets can't send an `Authorization` header, so open every socket in the main process, as upstream's `app/realtime.js` does, and add the token there with `Tokens`.
- Speech and Decision need **Cognitive Services User** or Foundry User. Cognitive Services OpenAI User covers only the OpenAI APIs.
- MAI-Voice, `MAI-Transcribe-2-Streaming` and `gpt-live-1.1` are Preview.
- All chosen deployments are GlobalStandard. If EU data residency matters, DataZoneStandard deployments exist for the chat, realtime and live models.

## Check it live

```sh
az login --use-device-code
node scripts/tomputer/check-foundry.js https://<resource>.openai.azure.com
```

It takes the same path as setup: signs in, finds the resource's tenant, sends the synthetic picture to each deployment, then checks for one simulated scroll and replays the reasoning and tool call with a synthetic result. It prints the resource, outcomes and timings, not account details or raw responses. Set `TOMPUTER_FOUNDRY_TENANT_ID` to skip the tenant search. It sends no screen, microphone or desktop input.

For a synthetic end-to-end voice check, select the tenant explicitly in PowerShell:

```powershell
$env:TOMPUTER_FOUNDRY_TENANT_ID = az account show --subscription tokubica --query tenantId -o tsv
node scripts\tomputer\check-voice.js https://<resource>.openai.azure.com gpt-6.2-sol
```

This synthesizes a Czech arithmetic question in memory, uses that sound in both real clients and transcribes both audio replies to check the answer. Capture is replaced by a synthetic image; desktop actions fail the test. No speaker or microphone is opened. A short isolated word can be misheard; the check asks for a sentence. The elapsed times include input and are not a latency comparison.

## Open ends

- The Azure CLI is the only sign-in broker. A broker that uses the Windows account manager (WAM) or a browser sign-in would need tomputer's own Entra app registration and a new dependency (such as `@azure/msal-node`). `Tokens` takes another `source` without changing its callers.
- Window text still says "Opensky" where upstream says it; only setup's Foundry screen and Settings say "Microsoft Foundry".
- Fork text is English only.
