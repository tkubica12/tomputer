# Microsoft Foundry with Entra ID

tomputer sends every model request to one Microsoft Foundry resource (an Azure AI services account), signed in with Microsoft Entra ID. There are no API keys, no other providers and no fallback. This page explains how that works, what leaves the computer, what we found in Foundry, and where later features plug in.

## In short

| | |
| --- | --- |
| Sign-in | Microsoft Entra ID through the Azure CLI (`az login`). Tokens for `https://cognitiveservices.azure.com/.default`. |
| Where tokens live | In memory in the main process, until 5 minutes before they expire. Never in a renderer, log, error, file, URL or child environment. |
| Address | The resource, like `https://<resource>.openai.azure.com`. Any of its hosts or a pasted project or API address is accepted and reduced to the resource. |
| API | OpenAI v1 Responses API at `/openai/v1/responses`, the same client and request format as upstream's OpenAI connection (`app/openai.js`). No `api-version`. |
| Models | Deployments `gpt-6.2-sol` (suggested), `gpt-6.3-astra` and `gpt-6-luna`. |
| Role needed | **Cognitive Services User** (or Foundry User) on the resource. Cognitive Services OpenAI User is enough for chat, but not for Speech or Decision later. |
| Settings | `foundry.endpoint` and `foundry.tenantId` in `%APPDATA%\Tomputer\preferences.json`. No secrets are saved. |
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
   - Setup's connect step then tries the other tenants the Azure CLI is signed in to (from `az account list`, at most 8), one model each, and keeps the first one the resource accepts. It saves that tenant with the address.
   - For a tenant, the broker picks a subscription in it and passes `--subscription`, so the CLI uses the account that's signed in there. With `--tenant` alone, the CLI uses its default account, which fails with AADSTS50020 when that account doesn't exist in the tenant.
3. **Signing requests.** `signedFetch` in [app/tomputer/foundry.js](../../app/tomputer/foundry.js) adds `Authorization: Bearer <token>` only to requests for the configured resource's origin, with redirects turned off. Any other address, such as upstream's local speech server, passes through untouched. A 401 forgets the cached tokens. A 401, a 403 or a tenant mismatch becomes a `SignInError` whose message is safe to show; only an `AADSTS` code is ever taken from the CLI's output.
4. **The chat client.** `Foundry` extends upstream's `OpenAI` client, so screenshots, the desktop tool, streaming, `store: false`, `reasoning.effort: "low"`, `parallel_tool_calls: false` and replay of encrypted reasoning work exactly as upstream. Only the address and the sign-in differ. `app/main.js` maps the `foundry` connection to it.
5. **Setup.** [app/tomputer/setup.js](../../app/tomputer/setup.js) replaces setup's "Choose your AI" step (`ai`) with one screen, "Connect Microsoft Foundry":
   - The address field is filled from the saved or environment address.
   - **Connect** signs in and checks each deployment with one synthetic picture, red on the left and blue on the right (512 × 256 pixels). The address and tenant are saved only if at least one deployment answered, so a typo never replaces a working resource.
   - The screen shows "Signed in as …" and the models. A model that can't see pictures, or isn't deployed, is shown but can't be chosen. The first one that can see is suggested.
   - **Continue** saves the model through upstream's `connect` handler, which keeps upstream's rules, such as asking again for every action after a provider change (AI-6).
   - The foot link keeps the current choice or decides later, as upstream.
6. **Settings.** [app/tomputer/settings.js](../../app/tomputer/settings.js) shows "Microsoft Foundry" as the only AI service, with the status "Signed in with Microsoft Entra ID", and opens the same setup screen to change it.

Upstream's other providers (ChatGPT, OpenAI and other API keys, local models, own server) stay in the code, unchanged and unreachable from the windows.

## What leaves the computer

| Destination | What | When |
| --- | --- | --- |
| The configured Foundry resource | Screenshots, the conversation and the desktop tool's results, with an Entra token | Each request to the model, as upstream sends to its providers |
| The configured Foundry resource | One synthetic picture and a fixed question per deployment | When you press Connect in setup |
| Microsoft Entra ID, through the Azure CLI | The CLI's own refresh tokens | When a token is needed or expires |

Voice still uses upstream's local Whisper on the computer. Nothing is sent to a cloud speech service yet.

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
| Astra | `gpt-6.3-astra` | 2026-12-11 | GlobalStandard | The most capable. Misread upstream's 64 × 32 test picture 2 times out of 3, so tomputer's check uses a 512 × 256 one. |
| Luna | `gpt-6-luna` | 2026-09-22 | GlobalStandard | Quickest and cheapest. Swapped left and right on tiny pictures. Can spend a small output budget on reasoning alone. |

No newer Luna, Sol or Astra exists in the 10 regions checked. All three were already deployed; nothing was created.

What works with all three, checked live:

- Responses API with function tools, `store: false`, `instructions`, streaming, input images as data URLs, and replay of the reasoning and function call items in the next turn.
- `reasoning.effort`: `low`, `medium`, `high`, `xhigh`, `max`. Sol and Astra reject `none`.
- `temperature` is rejected by the Responses API; leave it out. Use `max_output_tokens`, not `max_tokens`.
- Chat completions rejects function tools when reasoning is on, so tools need the Responses API.
- A `{"type":"computer"}` tool returns `computer_call` items with an `actions` array. `computer_use_preview` is rejected. Not used yet.

### For later phases

These are deployed or available, and were checked with an Entra token, but tomputer doesn't use them yet. `capabilities` in [app/tomputer/foundry.js](../../app/tomputer/foundry.js) records each one's host, path and token scope, and `addressFor(endpoint, name)` builds its address.

| Capability | What to use | Call shape |
| --- | --- | --- |
| `realtime` (speech to speech) | Deployment `gpt-realtime-2.1` (GA). Also `gpt-realtime-whisper` and `gpt-realtime-translate`. | `wss://<resource>.openai.azure.com/openai/v1/realtime?model=gpt-realtime-2.1` with an `Authorization: Bearer` header. Returns `session.created` in the GA realtime format. Upstream's `app/realtime.js` already speaks this protocol over `ws` in the main process. |
| `live` (full-duplex voice) | Deployment `gpt-live-1.2` (GA). `gpt-live-1.1` is Preview. | `wss://<resource>.openai.azure.com/openai/v1/live/sessions`, then send `{"type":"session.start","session":{"model":"gpt-live-1.2",…}}`. Returns `session.started`. Audio is 24 kHz PCM16 mono. |
| Voice Live | Any realtime deployment | `wss://<resource>.cognitiveservices.azure.com/voice-live/realtime?api-version=2025-10-01&model=…` |
| `transcribe` (MAI speech to text) | MAI-Transcribe-2.5 (65 languages, including Czech). An Azure Speech feature, not a deployment. | `POST https://<resource>.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15`, multipart with an `audio` part and a `definition` part such as `{"locales":["cs"],"enhancedMode":{"enabled":true,"model":"MAI-Transcribe-2.5"}}`. Plain `Bearer` token. A Czech round trip came back word for word in about 0.6 s. Streaming: deployment `MAI-Transcribe-2-Streaming` (Preview) through the Speech SDK, not tested. |
| `speech` (MAI text to speech) | MAI-Voice voices, all Preview. Czech: `cs-CZ-Harper` and `cs-CZ-Grant`, each `:MAI-Voice-2.1` or the faster `:MAI-Voice-2.1-Flash`. | `POST https://<resource>.cognitiveservices.azure.com/tts/cognitiveservices/v1` with `Content-Type: application/ssml+xml`, `X-Microsoft-OutputFormat: riff-24khz-16bit-mono-pcm` and an SSML body with `<voice name="cs-CZ-Harper:MAI-Voice-2.1-Flash">`. About 1 s for a 5 s Czech clip. The regional `*.tts.speech.microsoft.com` host needs `Bearer aad#<resource ID>#<token>` instead. |
| `decision` (MAI Decision 1.1) | Deployment `Decision-1.1`, model `Microsoft-Decision-1.1` (GA) | `POST https://<resource>.cognitiveservices.azure.com/providers/microsoft/v1/systemone` with `{"model":"Decision-1.1","state":"…","questions":{"<name>":{"type":"noul","instructions":"…"}},"assets":{"screen.png":{"type":"image","format":"png","data_base64":"…"}}}`. Question types are `noul` (yes or no), `choice` (with `criteria` per option) and `score` (with a list of levels). Refer to an image as `image:screen.png`. Returns probabilities, not text, in 0.6–2 s (12 s cold). |
| Decisions API | `gpt-6-luna` only | `POST https://<resource>.openai.azure.com/openai/v1/decisions` with a list of `predicate`, `choice` or `score` questions and Responses-style `input`. |

Notes for whoever builds these:

- Browser WebSockets can't send an `Authorization` header, so open every socket in the main process, as upstream's `app/realtime.js` does, and add the token there with `Tokens`.
- Speech and Decision need **Cognitive Services User** or Foundry User. Cognitive Services OpenAI User covers only the OpenAI APIs.
- MAI-Voice, `MAI-Transcribe-2-Streaming` and `gpt-live-1.1` are Preview.
- All chosen deployments are GlobalStandard. If EU data residency matters, DataZoneStandard deployments exist for the chat, realtime and live models.

## Check it live

```sh
az login
node scripts/tomputer/check-foundry.js https://<resource>.openai.azure.com
```

It takes the same path as setup: signs in, finds the resource's tenant, sends the synthetic picture to each deployment, then sends a two-turn tool call with the app's request shape, replaying the reasoning and the call. It prints who signed in and what each deployment did, never a token. Set `TOMPUTER_FOUNDRY_TENANT_ID` to skip the tenant search. It sends no screen, microphone or desktop input.

## Open ends

- The Azure CLI is the only sign-in broker. A broker that uses the Windows account manager (WAM) or a browser sign-in would need tomputer's own Entra app registration and a new dependency (such as `@azure/msal-node`). `Tokens` takes another `source` without changing its callers.
- Window text still says "Opensky" where upstream says it; only setup's Foundry screen and Settings say "Microsoft Foundry".
- Fork text is English only.
