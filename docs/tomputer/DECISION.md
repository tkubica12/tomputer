# MAI Decision 1.1 versus the default chat model

**For one Czech question, Decision answered faster in 10 of 12 pairs but declined one answer.** Sol got all 12 right. The median time to a full answer fell from 2,150 to 937 ms (56.4%). This small test does not establish a price saving or reliability on real desktops.

The question was **“Je na obrazovce chybové hlášení?”** (“Is there an error message on screen?”). In **Settings → Your AI**, **MAI Decision 1.1 (experiment)** is off by default. Turn it on to try this check by typing or through **Czech with MAI**. For anything more than yes/no, leave it off and ask the chat model. [Routing, consent and failure handling](FOUNDRY.md#optional-error-message-check).

## Results

One run on 2026-12-23, Windows x64, Microsoft Foundry resource in Sweden Central, Entra ID. Each path saw the same 12 synthetic dialogs: six errors and six non-errors, half Czech and half English. Both paths were asked in Czech.

| Path | Correct | Wrong yes/no | Abstained | Median (range), ms | Input tokens | Output tokens | Price |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| Default `gpt-6.2-sol` | 12/12 | 0 | 0 | 2,150 (1,415–2,884) | 20,820 | 379 | Unknown |
| `Decision-1.1` | 11/12 | 0 | 1 | 937 (240–4,261) | 3,888 | 12 | Unknown |

Decision was slower for the sync timeout and failed import. It abstained on an empty **Error log** saying “No entries to show”, which is not an error message. That counts against its score. No model requested a tool. Sol can also explain a result; Decision only supplies a probability for a fixed question.

| Case | Expected | Sol ms | Sol output tokens | Decision ms | Decision answer |
| --- | --- | ---: | ---: | ---: | --- |
| `save` · disk full | Yes | 2884 | 35 | 973 | Yes |
| `saved` · saved successfully | No | 1415 | 21 | 252 | No |
| `help` · troubleshooting article | No | 2137 | 45 | 964 | No |
| `validation` · invalid email | Yes | 2004 | 35 | 241 | Yes |
| `timeout` · sync failed | Yes | 2202 | 33 | 2554 | Yes |
| `delete` · confirmation prompt | No | 1672 | 29 | 539 | No |
| `progress` · upload in progress | No | 2169 | 29 | 1327 | No |
| `date` · invalid date | Yes | 2626 | 38 | 247 | Yes |
| `import` · import failed | Yes | 2163 | 24 | 4261 | Yes |
| `clean` · no errors found | No | 2603 | 29 | 941 | No |
| `empty` · empty error log | No | 1845 | 32 | 933 | Unsure |
| `access` · access denied | Yes | 1477 | 29 | 240 | Yes |

Sol reported 1,735 input tokens per request and Decision reported 324 input and one output token each time. These are service-reported `usage.input_tokens` and `usage.output_tokens`, not billing records. The models, input formats, token accounting and rates can differ. Neither effective price is known; do not translate these counts into a currency or cost ratio.

## Method and reproduction

[check-decision.js](../../scripts/tomputer/check-decision.js) renders each labeled example once as an 840 × 480 PNG in memory. Only the title and message vary. Neither the expected label nor the case ID is sent. The order alternates between Sol first and Decision first. There is one sample per model per image, with no model warm-up, retries or discarded observations.

- **Same application path:** a fresh `Foundry.ask()` with no history or custom preferences, automatic language and a synthetic bound frame. Sol uses the normal streaming Responses instructions and desktop tool schema, not a specially shortened prompt. The experimental path sends only the image and fixed classifier request. No desktop driver is loaded; a tool request cannot run or score a hit.
- **Timing:** elapsed milliseconds from `ask()` to completion, including network, response processing and any cold connection. The Entra token is acquired before the run. Image generation, screen capture, speech, playback and parsing a copy of the response for accounting are excluded. This is not time to the first streamed word.
- **Scoring:** compare the first explicit `Ano`/`Ne` or `Yes`/`No` to the fixed label. Other wording, uncertainty or a tool request gets no credit. Decision requires a probability at least 0.8 for yes or at most 0.2 for no. The middle band is an abstention; the thresholds were fixed before the run. The test does not score explanations, cluttered screens or small text.

From a reviewed checkout with dependencies installed and access to both deployments, replace `<resource>` with the resource name. This makes **24 live requests** that may incur charges. They use only generated pictures and fixed text, without opening a microphone, speaker or display stream. The script prints verdicts and counts, not response bodies or credentials.

```powershell
az login --use-device-code
$env:TOMPUTER_FOUNDRY_TENANT_ID = az account show --subscription tokubica --query tenantId -o tsv
if (!$env:TOMPUTER_FOUNDRY_TENANT_ID) { throw 'Subscription not available' }
node scripts\tomputer\check-decision.js https://<resource>.openai.azure.com
```
