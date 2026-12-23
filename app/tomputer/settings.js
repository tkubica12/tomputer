// tomputer: Settings offers Microsoft Foundry only. Loaded after settings.js.
// The upstream ways stay in settings.js, unused.
// test/tomputer/hooks.test.js checks that the names used here still exist.
{
  const main = pages.main;
  pages.main = () =>
    main().map((row) =>
      row?.dataset?.page === "voice"
        ? section("language", tr("Language"), languageName(prefs.language))
        : row,
    );
  titles.language = ["Language", "main"];
  pages.voice = () => [tip(tr("Voice is off. Type your request."))];
  aiStatus = () =>
    prefs.configured
      ? tr("Signed in with Microsoft Entra ID")
      : tr("Not set up yet");
  const ai = pages.ai;
  pages.ai = () => (prefs.configured ? ai() : pages.switch());
  pages.switch = () => [
    opens(
      "Microsoft Foundry",
      tr("Sign in with Microsoft Entra ID"),
      quietly(() => sky.invoke("openSetup", "ai")),
    ),
    tip(tr("Your current AI stays connected until the new one works.")),
  ];
}
