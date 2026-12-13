/* Each drawing owns its SVG ids and keyframes, including repeated characters. */
(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const drawings = new Map();

  async function drawing(src) {
    const url = new URL(src);
    if (url.origin !== location.origin && !src.startsWith('data:image/svg+xml;base64,')) {
      throw new Error('Expected a bundled illustration');
    }
    const response = await fetch(src, { redirect: 'error' });
    if (!response.ok) throw new Error('Mascot unavailable');
    const svg = new DOMParser().parseFromString(await response.text(), 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') throw new Error('Invalid illustration');
    return svg;
  }

  async function mount(image) {
    const src = image.src;
    if (!drawings.has(src)) drawings.set(src, drawing(src));
    const art = (await drawings.get(src)).cloneNode(true);
    const slot = document.createElement('span');
    slot.className = image.className;
    slot.dataset.reaction = image.dataset.reaction;
    const root = slot.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      button { display:block; margin:0; padding:0; border:0; width:100%; height:100%;
        background:transparent; border-radius:24px; touch-action:manipulation; }
      button:enabled { cursor:pointer; }
      button:focus-visible { outline:3px dashed #111d46; box-shadow:0 0 0 4px white; }
      svg { display:block; width:100%; height:100%; overflow:visible; pointer-events:none; }
    `;
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', image.dataset.reaction);
    art.setAttribute('aria-hidden', 'true');
    button.append(art);
    root.append(style, button);

    function syncMotion() {
      button.disabled = reduced.matches;
      button.setAttribute('aria-hidden', String(reduced.matches));
      if (reduced.matches) art.classList.remove('playing');
    }

    function play() {
      if (button.disabled || art.classList.contains('playing')) return;
      art.classList.add('playing');
      const actions = art.getAnimations({ subtree: true });
      Promise.allSettled(actions.map(action => action.finished)).then(() => art.classList.remove('playing'));
    }

    reduced.addEventListener('change', syncMotion);
    syncMotion();
    button.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'touch') play();
    });
    button.addEventListener('click', play);
    image.replaceWith(slot);
  }

  for (const image of document.querySelectorAll('img[data-reaction]')) {
    mount(image).catch(() => { /* Keep the static artwork if enhancement is unavailable. */ });
  }
})();
