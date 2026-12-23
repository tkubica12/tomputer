// Live paired comparison. Only synthetic images; no Electron or input driver.
const { Resvg } = require("@resvg/resvg-js");
const { events } = require("../../app/chat-stream");
const { languageInstructions } = require("../../app/languages");
const { decisionModel } = require("../../app/tomputer/decision");
const {
  Foundry,
  addressFor,
  capabilities,
  connection,
  foundrySettings,
  models,
} = require("../../app/tomputer/foundry");
const { median } = require("../results");

const question = "Je na obrazovce chybové hlášení?";
const cases = [
  [
    "save",
    "yes",
    "Uložení dokumentu",
    "Změny se nepodařilo uložit. Disk je plný.",
  ],
  ["saved", "no", "Uložení dokumentu", "Všechny změny byly uloženy."],
  ["help", "no", "Help centre", "How to fix an upload error"],
  [
    "validation",
    "yes",
    "Create account",
    "The email address you entered is invalid.",
  ],
  ["timeout", "yes", "Sync failed", "The server did not respond in time."],
  [
    "delete",
    "no",
    "Delete this file?",
    "This will move the file to the recycle bin.",
  ],
  ["progress", "no", "Nahrávání", "Odesílám soubor 4 z 8…"],
  [
    "date",
    "yes",
    "Datum narození",
    "Neplatné datum. Použijte formát DD. MM. RRRR.",
  ],
  ["import", "yes", "Chyba při importu", "Soubor se nepodařilo načíst."],
  ["clean", "no", "Výsledky kontroly", "Nebyly nalezeny žádné chyby."],
  ["empty", "no", "Error log", "No entries to show."],
  [
    "access",
    "yes",
    "Access denied",
    "You do not have permission to open this file.",
  ],
];

// Neither the case ID nor the expected answer is part of the image.
function picture(title, text) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="840" height="480">
    <rect width="840" height="480" fill="#e3e8ee"/>
    <rect x="70" y="96" width="700" height="288" rx="12" fill="white"/>
    <g font-family="Arial" fill="#1d2937">
      <text x="108" y="171" font-size="30" font-weight="bold">${title}</text>
      <text x="108" y="229" font-size="22">${text}</text>
      <rect x="608" y="292" width="120" height="50" rx="6" fill="#214a95"/>
      <text x="668" y="325" font-size="22" text-anchor="middle" fill="white">OK</text>
    </g>
  </svg>`;
  const bytes = new Resvg(svg).render().asPng();
  return "data:image/png;base64," + bytes.toString("base64");
}

function verdict(text) {
  const first = /^[\s*_]*(ano|yes|ne|no)(?=$|[\s*_.,:;!?–—-])/iu.exec(text);
  if (!first) return "other";
  return /^(ano|yes)$/i.test(first[1]) ? "yes" : "no";
}

async function metering(response, decision) {
  if (decision) return (await response.json()).usage;
  for await (const event of events(response.body))
    if (event.type === "response.completed") return event.response.usage;
}

async function measure(access, image, maiDecision) {
  const url = maiDecision
    ? addressFor(access.endpoint, "decision")
    : access.endpoint + capabilities.chat.path;
  let copy,
    answer,
    tool = false;
  const reject = () => {
    tool = true;
    throw Error("No desktop in this test.");
  };
  const client = new Foundry(
    null,
    {
      foundry: access,
      tokens: access.tokens,
      model: models[0].id,
      maiDecision,
      preferences: languageInstructions("auto"),
      arm() {},
      status() {},
      frame: async () => image,
      observe: async () => "",
      bind: () => reject,
      act: reject,
      zoom: reject,
      done: (text) => (answer = verdict(text)),
      error: () => (answer = tool ? "tool" : "failed"),
    },
    async (target, init) => {
      if (copy || target !== url) throw Error("Unexpected request.");
      const response = await fetch(target, init);
      copy = response.clone();
      return response;
    },
  );
  const start = performance.now();
  try {
    await client.ask(question);
    const ms = Math.round(performance.now() - start);
    if (!copy?.ok || !answer || answer === "failed")
      throw Error("No valid response.");
    const usage = await metering(copy, maiDecision);
    const input = usage?.input_tokens;
    const output = usage?.output_tokens;
    if (![input, output].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw Error("Missing usage.");
    return { answer, ms, input, output };
  } finally {
    client.close();
  }
}

async function main() {
  const access = connection({
    foundry: foundrySettings({ foundry: { endpoint: process.argv[2] } }),
  });
  await access.tokens.get(capabilities.chat.scope, {
    tenantId: access.tenantId,
  });
  const results = [];
  for (const [i, [id, expected, title, text]] of cases.entries()) {
    const image = picture(title, text);
    // Alternate the first model within each pair. No retries or discarded runs.
    for (const decision of i % 2 ? [true, false] : [false, true]) {
      const model = decision ? decisionModel : models[0].id;
      const result = await measure(access, image, decision);
      const row = { id, expected, model, ...result };
      results.push(row);
      console.log(JSON.stringify(row));
    }
  }
  for (const model of [models[0].id, decisionModel]) {
    const rows = results.filter((r) => r.model === model);
    console.log(
      JSON.stringify({
        model,
        cases: rows.length,
        correct: rows.filter((r) => r.answer === r.expected).length,
        medianMs: median(rows.map((r) => r.ms)),
        input: rows.reduce((sum, r) => sum + r.input, 0),
        output: rows.reduce((sum, r) => sum + r.output, 0),
        price: "unknown",
      }),
    );
  }
}

main().catch(() => {
  console.error(
    "Incomplete comparison. Check Entra sign-in, deployments, responses and usage.",
  );
  process.exitCode = 1;
});
