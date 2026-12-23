const HUD_ICON = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h3l2-6 4 12 3-8 2 2h4"/></svg>`;

function createPulsoMinimalScene() {
  let canvas = null;
  let ctx2d = null;
  let width = 800;
  let height = 600;
  let rafId = 0;
  let bass = 0;
  let mid = 0;
  let treble = 0;
  let beatPulse = 0;
  let bins = [];
  let trackTitle = 'Onda';
  let trackArtist = '';

  const render = () => {
    if (!ctx2d || !canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = width;
    const h = height;

    ctx2d.save();
    ctx2d.scale(dpr, dpr);

    // Subtle trail background
    ctx2d.fillStyle = 'rgba(8, 9, 15, 0.28)';
    ctx2d.fillRect(0, 0, w, h);

    const cx = w / 2;
    const cy = h / 2;
    const baseRadius = Math.min(w, h) * 0.16;
    const radius = baseRadius * (1 + bass * 0.42 + beatPulse * 0.25);

    // Outer glow
    const grad = ctx2d.createRadialGradient(cx, cy, radius * 0.2, cx, cy, radius * 2.1);
    grad.addColorStop(0, `rgba(255, 77, 148, ${0.32 + beatPulse * 0.35})`);
    grad.addColorStop(0.55, `rgba(124, 92, 255, ${0.18 + mid * 0.2})`);
    grad.addColorStop(1, 'rgba(8, 9, 15, 0)');
    ctx2d.fillStyle = grad;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, radius * 2.1, 0, Math.PI * 2);
    ctx2d.fill();

    // Spectrum ring
    const barCount = 48;
    ctx2d.lineWidth = 2.5;
    for (let i = 0; i < barCount; i++) {
      const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
      const binVal = bins.length > 0 ? bins[i % bins.length] : (bass * 0.6 + treble * 0.4);
      const len = 8 + Math.min(1, Math.max(0, binVal)) * 46;
      const x1 = cx + Math.cos(angle) * (radius + 6);
      const y1 = cy + Math.sin(angle) * (radius + 6);
      const x2 = cx + Math.cos(angle) * (radius + 6 + len);
      const y2 = cy + Math.sin(angle) * (radius + 6 + len);
      ctx2d.strokeStyle = i % 2 === 0 ? 'rgba(255, 143, 171, 0.85)' : 'rgba(138, 112, 255, 0.8)';
      ctx2d.beginPath();
      ctx2d.moveTo(x1, y1);
      ctx2d.lineTo(x2, y2);
      ctx2d.stroke();
    }

    // Core circle
    ctx2d.fillStyle = 'rgba(20, 18, 30, 0.9)';
    ctx2d.strokeStyle = `rgba(255, 179, 200, ${0.55 + beatPulse * 0.45})`;
    ctx2d.lineWidth = 2;
    ctx2d.beginPath();
    ctx2d.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx2d.fill();
    ctx2d.stroke();

    // Track label inside core
    ctx2d.fillStyle = '#f4f6fb';
    ctx2d.textAlign = 'center';
    ctx2d.font = '600 14px Inter, sans-serif';
    ctx2d.fillText(trackTitle.slice(0, 28), cx, cy - 2);
    if (trackArtist) {
      ctx2d.fillStyle = 'rgba(244, 246, 251, 0.65)';
      ctx2d.font = '400 11px Inter, sans-serif';
      ctx2d.fillText(trackArtist.slice(0, 32), cx, cy + 16);
    }

    ctx2d.restore();

    bass *= 0.9;
    mid *= 0.9;
    treble *= 0.9;
    beatPulse *= 0.86;
    rafId = window.requestAnimationFrame(render);
  };

  return {
    mount(container, initialState) {
      canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      container.appendChild(canvas);
      ctx2d = canvas.getContext('2d');
      trackTitle = initialState?.track?.title || 'Onda';
      trackArtist = initialState?.track?.artist || '';
      rafId = window.requestAnimationFrame(render);
    },
    onStateChange(state) {
      trackTitle = state?.track?.title || 'Onda';
      trackArtist = state?.track?.artist || '';
    },
    onAudioFrame(frame) {
      bass = Math.max(bass, frame.bass || 0);
      mid = Math.max(mid, frame.mid || 0);
      treble = Math.max(treble, frame.treble || 0);
      if (frame.isBeat) beatPulse = 1;
      if (Array.isArray(frame.bins)) bins = frame.bins;
    },
    onResize(w, h) {
      width = w;
      height = h;
      if (!canvas) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
    },
    destroy() {
      if (rafId) window.cancelAnimationFrame(rafId);
      canvas?.remove();
      canvas = null;
      ctx2d = null;
    },
  };
}

let unsubs = [];

/**
 * Builds the HUD (current track, bass/mids/treble, beat, play/pause and next).
 * Returns the element and a function that stops listening to playback and audio.
 */
function createHud(ctx) {
  const hud = document.createElement('div');
  hud.style.cssText = [
    'position: fixed',
    'inset: 0',
    'padding: 12px 14px',
    'background: rgb(18, 17, 26)',
    'color: #f4f6fb',
    'font-family: Inter, sans-serif',
    'font-size: 12px',
    'display: flex',
    'flex-direction: column',
    'justify-content: center',
    'gap: 10px',
  ].join(';');
  hud.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-right:56px;">
      <div style="min-width:0;">
        <div data-hud-title style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Audio HUD</div>
        <div data-hud-artist style="color:rgba(244,246,251,0.62);font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">—</div>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:5px;">
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="width:46px;font-size:10.5px;color:rgba(244,246,251,0.65);">Bass</span>
        <div style="flex:1;height:5px;border-radius:99px;background:rgba(255,255,255,0.1);overflow:hidden;">
          <div data-bar-bass style="height:100%;width:0%;background:#ff4d94;transition:width 60ms linear;"></div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="width:46px;font-size:10.5px;color:rgba(244,246,251,0.65);">Mids</span>
        <div style="flex:1;height:5px;border-radius:99px;background:rgba(255,255,255,0.1);overflow:hidden;">
          <div data-bar-mid style="height:100%;width:0%;background:#7c5cff;transition:width 60ms linear;"></div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        <span style="width:46px;font-size:10.5px;color:rgba(244,246,251,0.65);">Treble</span>
        <div style="flex:1;height:5px;border-radius:99px;background:rgba(255,255,255,0.1);overflow:hidden;">
          <div data-bar-treble style="height:100%;width:0%;background:#00e5ff;transition:width 60ms linear;"></div>
        </div>
      </div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;">
      <span data-hud-beat style="font-size:10.5px;font-weight:600;padding:2px 8px;border-radius:99px;background:rgba(255,255,255,0.08);color:rgba(244,246,251,0.65);">Beat</span>
      <div style="display:flex;gap:6px;">
        <button data-hud-toggle type="button" style="border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.08);color:#fff;padding:4px 10px;border-radius:7px;font-size:11px;cursor:pointer;">Play / Pause</button>
        <button data-hud-next type="button" style="border:1px solid rgba(255,255,255,0.14);background:rgba(255,255,255,0.08);color:#fff;padding:4px 10px;border-radius:7px;font-size:11px;cursor:pointer;">Next</button>
      </div>
    </div>
  `;

  const q = (sel) => hud.querySelector(sel);
  const titleEl = q('[data-hud-title]');
  const artistEl = q('[data-hud-artist]');
  const bassBar = q('[data-bar-bass]');
  const midBar = q('[data-bar-mid]');
  const trebleBar = q('[data-bar-treble]');
  const beatEl = q('[data-hud-beat]');
  q('[data-hud-toggle]')?.addEventListener('click', () => void ctx.playback.toggle());
  q('[data-hud-next]')?.addEventListener('click', () => void ctx.playback.next());

  const updateTrack = (snap) => {
    if (titleEl) titleEl.textContent = snap?.track?.title || 'No track';
    if (artistEl) artistEl.textContent = snap?.track?.artist || '—';
  };
  updateTrack(ctx.getSnapshot());

  const stops = [
    ctx.onSnapshot(updateTrack),
    ctx.onAudioFrame((frame) => {
      if (bassBar) bassBar.style.width = `${Math.min(100, Math.round((frame.bass || 0) * 100))}%`;
      if (midBar) midBar.style.width = `${Math.min(100, Math.round((frame.mid || 0) * 100))}%`;
      if (trebleBar) trebleBar.style.width = `${Math.min(100, Math.round((frame.treble || 0) * 100))}%`;
      if (beatEl) {
        beatEl.style.background = frame.isBeat ? 'rgba(255, 77, 148, 0.35)' : 'rgba(255, 255, 255, 0.08)';
        beatEl.style.color = frame.isBeat ? '#ffd6e0' : 'rgba(244, 246, 251, 0.65)';
      }
    }),
  ];
  return { element: hud, stop: () => stops.forEach((stop) => stop()) };
}

/**
 * Content of the HUD window. It is a window of its own, so it shows on top of every Onda
 * screen, including the source's player, and the user can place it anywhere.
 */
export function renderWindow(ctx) {
  // Onda adds the "always on top" and close buttons in the corner on hover.
  const { element, stop } = createHud(ctx);
  ctx.window.root.appendChild(element);
  return stop;
}

export function activate(ctx) {
  unsubs = [];

  // Shows up in the top bar's actions menu and in the command palette (Ctrl+K);
  // the user decides whether to pin it to the bar.
  ctx.ui.addAction({
    id: 'audio-hud-toggle',
    title: 'Audio HUD',
    iconSvg: HUD_ICON,
    keywords: 'hud audio bass mids treble window graves medios agudos janela',
    onClick: () =>
      ctx.ui.openWindow({ id: 'hud', title: 'Audio HUD', width: 300, height: 170, alwaysOnTop: true }),
  });

  ctx.scenes.register(
    {
      id: 'plugin-pulso-minimal',
      name: 'Minimal Pulse (Plugin)',
      description: '2D spectrum ring with a bass-reactive core.',
      requiresAudioFft: true,
      window: {
        mode: 'standard',
        decorations: false,
        transparent: false,
        alwaysOnTop: false,
      },
      paramsSchema: [],
    },
    createPulsoMinimalScene,
  );
}

export function deactivate() {
  for (const unsub of unsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  unsubs = [];
}
