// tomputer: Settings offers Microsoft Foundry only. Loaded after settings.js.
// The upstream ways stay in settings.js, unused.
// test/tomputer/hooks.test.js checks that the names used here still exist.
{
  Object.assign(askNames, {
    never: "Required checks only",
    neverDetail: "Still asks before accepting cookies or giving access.",
    stopTip: "Press Stop or Esc at any time.",
  });
  const typing = () =>
    section("language", tr("Typing language"), languageName(prefs.language));
  const pick = (name) => attempt((value) => set(name, value));
  pages.voice = () => {
    if (!prefs.configured)
      return [
        section(
          "ai",
          tr("Connect Microsoft Foundry"),
          tr("Set up voice and chat"),
        ),
        typing(),
      ];
    const mai = prefs.foundryVoice === "mai";
    const [speaker, style] = prefs.maiVoice.split(":");
    return [
      choices(
        tr("Voice mode"),
        [
          { value: "off", title: tr("Off"), detail: tr("Type your requests") },
          {
            value: "mai",
            title: tr("Czech with MAI"),
            detail: tr("Transcribes each phrase for {model}", {
              model: modelName(prefs.model),
            }),
          },
          {
            value: "realtime",
            title: "GPT Realtime 2.1",
            detail: tr("Streams live audio and replies in Czech"),
          },
        ],
        prefs.foundryVoice,
        pick("foundryVoice"),
      ),
      tip(
        tr(
          "Press the mic to share audio and screen images with Microsoft Foundry. Press Stop or Esc to end sharing.",
        ),
      ),
      prefs.oneWindow && tip(tr("Turn off One window only to use voice.")),
      mai &&
        row(
          tr("Czech voice"),
          "",
          segments(
            tr("Czech voice"),
            [
              ["cs-CZ-Harper", "Harper"],
              ["cs-CZ-Grant", "Grant"],
            ],
            speaker,
            attempt((name) => set("maiVoice", `${name}:${style}`)),
          ),
        ),
      mai &&
        row(
          "MAI-Voice",
          "",
          segments(
            "MAI-Voice",
            [
              ["MAI-Voice-2.1-Flash", "2.1 Flash"],
              ["MAI-Voice-2.1", "2.1"],
            ],
            style,
            attempt((id) => set("maiVoice", `${speaker}:${id}`)),
          ),
        ),
      prefs.foundryVoice === "realtime" &&
        row(
          tr("Voice"),
          "",
          segments(
            tr("Voice"),
            [
              ["marin", "Marin"],
              ["cedar", "Cedar"],
            ],
            prefs.realtimeVoice,
            pick("realtimeVoice"),
          ),
        ),
      typing(),
    ];
  };
  aiStatus = () =>
    prefs.configured
      ? tr("Signed in with Microsoft Entra ID")
      : tr("Not set up yet");
  const ai = pages.ai;
  pages.ai = () => {
    if (!prefs.configured) return pages.switch();
    return [
      ...ai(),
      toggles(
        tr("MAI Decision 1.1 (experiment)"),
        tr(
          "For “Is there an error message on screen?”, send one image to Decision instead of chat.",
        ),
        prefs.maiDecision,
        pick("maiDecision"),
      ),
    ];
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
