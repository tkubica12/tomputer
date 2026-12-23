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
      detail: "Sees your screen well, and answers quickly.",
    },
    {
      connection: "foundry",
      id: "gpt-6.3-astra",
      name: "GPT-6.3 Astra",
      detail: "The most capable. Slower, and costs the most.",
    },
    {
      connection: "foundry",
      id: "gpt-6-luna",
      name: "GPT-6 Luna",
      detail: "The quickest and cheapest. Can misplace small things.",
    },
  ],
};

// In a window, ai.js declared these names for every later script.
function addFoundry(list, names) {
  if (!list.includes(foundryService)) list.push(foundryService);
  for (const model of foundryService.models)
    if (names && !names.some((m) => m.id === model.id)) names.push(model);
}
if (typeof services !== "undefined" && typeof known !== "undefined")
  addFoundry(services, known);

if (typeof module !== "undefined")
  module.exports = { foundryService, addFoundry };
