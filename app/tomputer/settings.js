// tomputer: Settings offers Microsoft Foundry only. Loaded after settings.js.
// The upstream ways stay in settings.js, unused.
// test/tomputer/hooks.test.js checks that the names used here still exist.
{
  const upstreamStatus = aiStatus;
  aiStatus = function () {
    return prefs.provider === "foundry"
      ? tr("Signed in with Microsoft Entra ID")
      : upstreamStatus();
  };
  pages.switch = () => [
    opens(
      "Microsoft Foundry",
      tr("Sign in with Microsoft Entra ID"),
      quietly(() => sky.invoke("openSetup", "ai")),
    ),
    tip(tr("Your current AI stays connected until the new one works.")),
  ];
}
