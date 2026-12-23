(function () {
  // Faz todo som da página sair pelo dispositivo escolhido nas configurações do Onda.
  // Roda antes dos scripts do site; sem dispositivo escolhido, não muda nada.
  if (window.__ONDA_AUDIO_OUTPUT__) return;
  const media = window.HTMLMediaElement && HTMLMediaElement.prototype;
  if (!media || !media.setSinkId || !navigator.mediaDevices) return;

  const known = new WeakSet();
  const players = new Set();
  let wanted = null;
  let sinkId = "";
  let request = 0;
  let lastReport = "";

  const report = (status, detail) => {
    const text = `${status}|${wanted}|${detail || ""}`;
    if (text === lastReport) return;
    lastReport = text;
    try {
      window.__TAURI_INTERNALS__.invoke("plugin:event|emit", {
        event: "provider-audio-output",
        payload: { status, device: wanted, detail: detail || null },
      });
    } catch {
      // Só serve para o log.
    }
  };

  const apply = (player) => {
    if (player.sinkId === sinkId) return;
    player.setSinkId(sinkId).catch((err) => report("failed", String(err).slice(0, 200)));
  };

  const track = (player) => {
    if (!known.has(player)) {
      known.add(player);
      players.add(new WeakRef(player));
    }
    apply(player);
  };

  const applyAll = () => {
    for (const ref of players) {
      const player = ref.deref();
      if (player) apply(player);
      else players.delete(ref);
    }
    document.querySelectorAll("video, audio").forEach(track);
  };

  // Muitos players nem chegam a colocar o elemento de áudio na página.
  const play = media.play;
  media.play = function () {
    track(this);
    return play.apply(this, arguments);
  };
  document.addEventListener("play", (event) => track(event.target), true);

  if (window.AudioContext && AudioContext.prototype.setSinkId) {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target) {
      if (target instanceof AudioDestinationNode && this.context instanceof AudioContext) {
        track(this.context);
      }
      return connect.apply(this, arguments);
    };
  }

  const findDevice = async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    // O navegador pode acrescentar o código USB ao nome: "Fone (Marca) (046d:0afe)".
    return devices.find(
      ({ kind, deviceId, label }) =>
        kind === "audiooutput" &&
        deviceId !== "default" &&
        deviceId !== "communications" &&
        (label === wanted || label.replace(/ \([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "") === wanted),
    );
  };

  const refresh = async () => {
    const current = ++request;
    let device = null;
    // A permissão para ver os dispositivos pode chegar logo depois da página.
    for (let attempt = 0; wanted && !device && attempt < 10; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, 500));
      device = await findDevice().catch(() => null);
      if (current !== request) return;
    }
    // Ausente: toca na saída padrão até o dispositivo voltar.
    sinkId = device ? device.deviceId : "";
    applyAll();
    report(!wanted ? "default" : device ? "selected" : "missing");
  };

  navigator.mediaDevices.addEventListener("devicechange", () => {
    if (wanted) void refresh();
  });

  window.__ONDA_AUDIO_OUTPUT__ = {
    set(name) {
      if (name === wanted) return;
      wanted = name;
      void refresh();
    },
  };
})();
