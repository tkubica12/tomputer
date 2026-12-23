// tomputer: setup connects Microsoft Foundry and nothing else. Loaded after
// setup.js, this replaces its “Choose your AI” screen. The upstream ways
// (ChatGPT, on this PC, API key, own server) stay in setup.js, unused.
// test/tomputer/hooks.test.js checks that the names used here still exist.
{
  const welcome = screens.welcome;
  screens.welcome = () => {
    welcome();
    view
      .querySelector(".copy")
      .replaceWith(
        copy(
          tr("Type or speak to your PC"),
          tr(
            "Microsoft Foundry can see your screen to help. Turn on Czech voice in Settings when you’re ready.",
          ),
        ),
      );
  };
  const foundry = () => {
    const mine = token;
    const address = h("input.field", {
      "aria-label": tr("Foundry resource address"),
      placeholder: "https://name.openai.azure.com",
      autocomplete: "off",
      spellcheck: "false",
    });
    const tag = h("span.tag");
    const below = h("div");
    const next = primary(tr("Connect"), test, { disabled: true });
    const note = safe(
      tr("Only this Azure resource receives your requests and screen."),
    );
    const later = prefs.configured
      ? link(
          tr("Keep {service}", { service: tr(serviceName(prefs.provider)) }),
          after,
        )
      : link(tr("Decide later"), after);
    // Only the latest attempt counts, and only until the address changes.
    let attempt = 0;
    let chosen = null;
    const current = (run) => mine === token && run === attempt;
    function read() {
      attempt++;
      chosen = null;
      tag.replaceChildren();
      below.replaceChildren();
      next.textContent = tr("Connect");
      next.onclick = test;
      next.disabled = !/^https:\/\/\S+$/i.test(address.value.trim());
    }
    async function test() {
      const run = ++attempt;
      next.disabled = true;
      tag.replaceChildren(h("i.st.go"), tr("Signing in"));
      below.replaceChildren();
      try {
        const result = await sky.invoke("foundry", "connect", {
          endpoint: address.value.trim(),
        });
        if (!current(run) || !result) return;
        address.value = result.endpoint;
        offer(result);
      } catch (error) {
        if (current(run)) problem(error);
      }
    }
    function offer(result) {
      const usable = result.models.filter((m) => m.sees);
      const names = Object.fromEntries(
        foundryService.models.map((m) => [m.id, m]),
      );
      chosen =
        usable.find((m) => m.id === prefs.model)?.id || usable[0]?.id || null;
      tag.replaceChildren(h("i.st.ok"), tr("Signed in"));
      below.replaceChildren(
        result.account &&
          h(
            ".from",
            null,
            tr("Signed in as {account}", { account: result.account }),
          ),
        choices(
          tr("Model"),
          result.models.map((m) => ({
            value: m.id,
            title: names[m.id]?.name || m.id,
            detail: m.sees
              ? tr(names[m.id]?.detail || "Can see your screen.")
              : m.problem
                ? tr(m.problem)
                : tr("Can’t see pictures, so it can’t help on screen."),
            badge: m.id === usable[0]?.id && tr("Suggested"),
            disabled: !m.sees,
          })),
          chosen,
          (id) => {
            chosen = id;
          },
        ),
      );
      if (!chosen)
        return problem(
          Error(
            "None of the models answered. Check the deployments in this resource.",
          ),
          true,
        );
      next.textContent = tr("Continue");
      next.onclick = save;
      next.disabled = false;
    }
    async function save() {
      const run = ++attempt;
      next.disabled = true;
      try {
        const saved = await sky.invoke("connect", {
          connection: "foundry",
          model: chosen,
          endpoint: address.value,
        });
        if (!current(run)) return;
        if (!saved) return read();
        prefs = saved;
        after();
      } catch (error) {
        if (current(run)) problem(error);
      }
    }
    function problem(error, keep) {
      tag.replaceChildren(h("i.st.no"), tr("Not connected"));
      const text = h(".from", { role: "alert" }, tr(reason(error)));
      if (keep) below.append(text);
      else below.replaceChildren(text);
      next.textContent = tr("Try again");
      next.onclick = test;
      next.disabled = false;
    }
    address.oninput = read;
    address.onkeydown = (event) => {
      if (event.key === "Enter" && !next.disabled) next.click();
    };
    show(
      copy(
        tr("Connect Microsoft Foundry"),
        tr(
          "Sign in with “az login --use-device-code”, then enter your Foundry resource address.",
        ),
        true,
      ),
      h(".card.in.d2", null, h(".keyw", null, address, tag), note, below),
      foot(later, next),
    );
    read();
    sky.invoke("foundry", "status").then((saved) => {
      if (mine !== token || address.value || !saved?.endpoint) return;
      address.value = saved.endpoint;
      read();
    });
  };
  screens.ai = foundry;
}
