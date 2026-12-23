// tomputer: Microsoft Foundry in Opensky's list of services. Shared by the
// main process and the windows, like app/ai.js. Windows load it right after
// ai.js. The main process adds it through app/tomputer/register.js.
//
// Each model id is a deployment name in the Foundry resource. Deployments
// made for tomputer use the model's own name. The first one is suggested.
const foundryService = {
  name: "Microsoft Foundry",
  models: [
    {
      connection: "foundry",
      id: "gpt-6.2-sol",
      name: "GPT-6.2 Sol",
      detail: "For everyday tasks on your screen.",
    },
    {
      connection: "foundry",
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      detail: "For tasks that need more planning.",
    },
    {
      connection: "foundry",
      id: "gpt-6-luna",
      name: "GPT-6 Luna",
      detail: "For simple requests and short answers.",
    },
  ],
};

const voiceOptions = {
  foundryVoice: ["off", "mai", "realtime"],
  maiVoice: [
    "cs-CZ-Harper:MAI-Voice-2.1-Flash",
    "cs-CZ-Grant:MAI-Voice-2.1-Flash",
    "cs-CZ-Harper:MAI-Voice-2.1",
    "cs-CZ-Grant:MAI-Voice-2.1",
  ],
  realtimeVoice: ["marin", "cedar"],
};
const realtimeModel = "gpt-realtime-2.1";

// In a window, ai.js declared these names for every later script.
function addFoundry(list, names) {
  if (!list.includes(foundryService)) list.push(foundryService);
  for (const model of foundryService.models)
    if (names && !names.some((m) => m.id === model.id)) names.push(model);
}
if (typeof services !== "undefined" && typeof known !== "undefined")
  addFoundry(services, known);

if (typeof module !== "undefined")
  module.exports = { foundryService, addFoundry, voiceOptions, realtimeModel };
