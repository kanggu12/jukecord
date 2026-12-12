/**
 * The layout instrument, injected into the panel by tests/ui/walk.mjs: it measures what a person would notice and
 * returns each finding with where it is.
 *
 * - clipped: text cut off by its box (ellipsis or hidden overflow), unless marked data-clip="ok" with a title
 *   that carries the whole text;
 * - spills: a key whose icon and words run out of its own box (a width made for the icon alone, say);
 * - page-wide: the page scrolls sideways;
 * - overlap: two pieces of text drawn over each other;
 * - contrast: text below 4.5:1 against what is really behind it (translucent layers composited), 3:1 when large;
 * - align: the controls of one row (keys, fields, pickers, rows of choices, menus) at different heights, or with the
 *   labels and words standing in that row, at different centres; a sheet's close key off the centre of its first row;
 * - icon: an icon (or a lamp, a face, a swatch) off the centre of the line of words beside it;
 * - label: the words of a key, a pill, a badge or a face off the middle of their frame: upright their capitals (Korean,
 *   their syllables), across their icon and inked letters, when the frame centres them or is as wide as they are; a
 *   badge and a face as drawn, their edges and their words' baseline each rounded to the screen's pixels;
 * - cards: cards side by side that do not share their top and their bottom (the player's two columns too);
 * - column: things stacked in a frame (a card, a sheet, a dialog, a page) whose left edges, or the right edges of boxes
 *   that end together, almost meet: a few pixels apart, which reads as a mistake rather than an indent;
 * - baseline: words side by side on one line (a title and its count, a name and its version) on different baselines;
 * - spacing: a padding, a margin or a gap off the spacing scale (but the 1 px that lowers a badge's or a face's words);
 * All of these to half a pixel: a careful eye sees one.
 * - crossing: a floating layer (toast, sheet, chart tip) whose edge cuts across another box;
 * - covered: the middle of a sheet, a dialog or a toast is not that layer (something is drawn over it: a sheet over
 *   the bar's toast, a dialog's shade over the bar); of dialogs opened one over another, the newest; a sheet under a
 *   dialog aside;
 * - shade: the shade under a dialog or a sheet leaving the page's words under it readable (over 2.7:1);
 * - small-target: on a touch screen, a control smaller than 44 x 44;
 * - sticky: on a touch screen (no hover), a :hover rule in effect: the browser keeps :hover on what was tapped last,
 *   so a key stays boxed or a row lit after a tap;
 * - load-colour: the loading colour used for anything but a track getting ready (a rule, or the loading tone);
 * - lone-key: the playing card's keys wrapped so that the last row holds one key alone (it reads as a close key);
 * - lone-word: words that wrap with a word or two alone on their last line (a fifth of their longest line or less);
 * - broken: a title (h1, h2, h3) broken inside a word;
 * - unreachable: a box whose content scrolls that the keyboard cannot reach: not focusable itself, with nothing in it
 *   that is (the shortcuts' list in a short dialog), unless it is a listbox a combobox's field moves through;
 * - unmarked: a state told by a fill alone that is drawn the same as its absence: the choice in use of a row of
 *   choices or a key that is on like one that is not, the seek bar's played part, its knob, the switch's track, a
 *   chart's bar or the bar's line under the page in use in the canvas's own colour (a contrast theme paints every
 *   background in its canvas colour);
 * - see-through: in a contrast theme, a bar whose glass shows the page under it;
 * - unsafe: on a screen with a notch, rounded corners or a home bar (safe-area insets), a key, a field or a card
 *   under them (the bars' keys within the insets above and below, everything within those at the sides);
 * - cramped: a list that scrolls inside its card (the queue, the history) holding more rows than it shows, but with
 *   room for fewer than three whole rows (a short window left the queue one row beside the cards above it, or none);
 *   a dialog that scrolls while the window has room for more of it below;
 * - adrift: the listen bar off the foot of the window: the page ran past the window and its bars scrolled with it (the
 *   search's results once pushed the queue's column 170 px past a 900 px window, and nothing above said so);
 * - mains: more than one key in the main keys' blue to be pressed at once (the page's and the listening bar's, or a
 *   layer's over them): a main key says what there is to do next, and beside another it says nothing;
 * - under-bar: a box that scrolls whose foot or top stays under a bar however far the page scrolls;
 * - sizes: the font sizes in use (reported, not a finding);
 * - distinct: how many different font sizes, control heights, corner radii, paddings and gaps the page shows (reported,
 *   not a finding: the fewer, the more the page reads as one system).
 *
 * Colours are read through a canvas, so any CSS colour (oklch, color-mix) becomes plain sRGB.
 */
window.__audit = () => {
  const findings = [];
  const add = (kind, element, detail) => {
    findings.push({ kind, where: describe(element), detail });
  };

  // A short, readable name for an element: its tag, id or first classes, and its text.
  function describe(element) {
    if (!element?.tagName) return String(element);
    const id = element.id ? `#${element.id}` : '';
    const classes = [...(element.classList ?? [])]
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join('');
    const text = (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return `${element.tagName.toLowerCase()}${id}${classes}${text ? ` "${text}"` : ''}`;
  }

  // Whether an element is drawn at all.
  function shown(element) {
    if (!(element instanceof Element)) return false;
    if (element.closest('[hidden], [aria-hidden="true"]')) return false;
    const box = element.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    for (let node = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) < 0.05) return false;
    }
    return true;
  }

  // Any CSS colour as [r, g, b, a] (0-255, a 0-1), through a 1x1 canvas.
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const colourCache = new Map();
  function rgba(colour) {
    if (colourCache.has(colour)) return colourCache.get(colour);
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000';
    paint.fillStyle = colour;
    paint.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
    const value = [r, g, b, a / 255];
    colourCache.set(colour, value);
    return value;
  }
  // Paints `top` over `bottom` (both [r,g,b,a]); the result is opaque when bottom is.
  function over(top, bottom) {
    const a = top[3];
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1];
  }
  function luminance([r, g, b]) {
    const channel = (value) => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }
  function ratio(a, b) {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  }
  // What is behind an element: the page's colour with every ancestor's background painted over it, in order.
  function backdrop(element) {
    const layers = [];
    for (let node = element; node; node = node.parentElement) {
      const colour = rgba(getComputedStyle(node).backgroundColor);
      if (colour[3] > 0) layers.push(colour);
    }
    let result = rgba(getComputedStyle(document.body).backgroundColor);
    result = [result[0], result[1], result[2], 1];
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  }

  // What of an element can be seen: its box, cut by every ancestor that clips its content (a scrolling list), by the
  // window, and (for the page's content) by the top bar and the listening bar, which are drawn over it.
  const topBar = document.querySelector('.bar');
  const bottomBar = document.querySelector('.listen');
  function visibleRect(element) {
    let box = element.getBoundingClientRect();
    let rect = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    const cut = (other) => {
      rect = {
        left: Math.max(rect.left, other.left),
        top: Math.max(rect.top, other.top),
        right: Math.min(rect.right, other.right),
        bottom: Math.min(rect.bottom, other.bottom),
      };
    };
    for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') cut(node.getBoundingClientRect());
    }
    cut({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
    const floating = element.closest('.bar, .listen, .sheet, .dialog, .scrim, .chart-tip, .toast');
    if (!floating) {
      if (topBar && shown(topBar))
        cut({ left: -1e6, top: topBar.getBoundingClientRect().bottom, right: 1e6, bottom: 1e6 });
      if (bottomBar && shown(bottomBar))
        cut({ left: -1e6, top: -1e6, right: 1e6, bottom: bottomBar.getBoundingClientRect().top });
    }
    box = rect;
    return box.right - box.left > 0.5 && box.bottom - box.top > 0.5 ? box : null;
  }

  // Elements that draw text themselves (a direct text node that is not only spaces).
  const texts = [...document.querySelectorAll('body *')].filter(
    (element) =>
      !['SCRIPT', 'STYLE', 'svg', 'path'].includes(element.tagName) &&
      [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim()) &&
      shown(element),
  );

  // Font sizes in use.
  const sizes = new Map();
  for (const element of texts) {
    const size = getComputedStyle(element).fontSize;
    sizes.set(size, (sizes.get(size) ?? 0) + 1);
  }

  // Clipped text.
  for (const element of texts) {
    const style = getComputedStyle(element);
    const clips = style.overflowX !== 'visible' || style.textOverflow === 'ellipsis';
    if (!clips || element.closest('.sr')) continue;
    if (element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 2) {
      // Allowed only where the whole text is also given (a title), and marked as such.
      const allowed = element.closest('[data-clip="ok"]')?.getAttribute('title');
      if (!allowed)
        add(
          'clipped',
          element,
          `${element.scrollWidth}x${element.scrollHeight} in ${element.clientWidth}x${element.clientHeight}`,
        );
    }
  }

  // Keys whose content runs out of their box: drawn over the key's edge, it is not clipped, so the check above misses
  // it.
  // Badges too: a word that breaks inside its small pill spills out over and under it.
  for (const key of document.querySelectorAll('button, a.key, .key, .badge, .pill')) {
    if (!visibleRect(key) || key.closest('.sr')) continue;
    if (key.scrollWidth > key.clientWidth + 2) add('spills', key, `${key.scrollWidth} wide in ${key.clientWidth}`);
    if (key.matches('.badge, .pill') && key.scrollHeight > key.clientHeight + 2)
      add('spills', key, `${key.scrollHeight} high in ${key.clientHeight}`);
  }

  // Sideways scrolling of the page. Against the screen's width, not innerWidth: a phone's browser (and its emulation)
  // grows the layout viewport with a page that is too wide, so innerWidth would agree with the page.
  const screenWidth = Math.min(
    window.innerWidth,
    window.screen?.width || window.innerWidth,
    document.documentElement.clientWidth,
  );
  if (document.documentElement.scrollWidth > screenWidth + 1) {
    add(
      'page-wide',
      document.documentElement,
      `${document.documentElement.scrollWidth} wide in a ${screenWidth} screen`,
    );
  }

  // Text drawn over other text (outside the floating layers, which are meant to be on top).
  const flat = texts.filter((element) => !element.closest('.sheet, .dialog, .chart-tip, .tip, .toast'));
  const boxes = flat.map((element) => ({ element, box: visibleRect(element) })).filter((entry) => entry.box !== null);
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.element.contains(b.element) || b.element.contains(a.element)) continue;
      // People's faces are stacked a little over each other on purpose, each ringed in the card's colour; their
      // initials sit in the middle and never touch.
      const stack = a.element.closest('.faces');
      if (stack && stack === b.element.closest('.faces')) continue;
      const x = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
      const y = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
      // More than a couple of pixels each way is a real overlap, not touching line boxes.
      if (x > 2 && y > 3) add('overlap', a.element, `with ${describe(b.element)}`);
    }
  }

  // Contrast of text against what is really behind it.
  for (const element of texts) {
    if (!visibleRect(element)) continue;
    const style = getComputedStyle(element);
    const colour = rgba(style.color);
    const behind = backdrop(element);
    const text = over(colour, behind);
    const value = ratio(text, behind);
    const size = Number.parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 600;
    const needed = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    // Disabled controls are exempt (WCAG 1.4.3 says so); they look disabled on purpose.
    if (element.closest(':disabled, [aria-disabled="true"]')) continue;
    if (value < needed) add('contrast', element, `${value.toFixed(2)}:1 (needs ${needed})`);
  }

  // (The rows of controls, icons, cards, columns, baselines and spacing are measured together further down.)

  // Floating layers must not cut across other boxes' edges.
  const solid = [...document.querySelectorAll('.card, .row, .channel, .bar, .listen, .tile')].filter(shown);
  const layers = [...document.querySelectorAll('.toast, .sheet, .chart-tip')].filter(shown);
  for (const layer of layers) {
    const a = layer.getBoundingClientRect();
    if (layer.matches('.toast')) {
      // Said in a dialog (its shade covers the bar): inside the dialog's own box.
      const dialog = layer.closest('.dialog')?.getBoundingClientRect();
      if (dialog) {
        const out =
          a.left < dialog.left - 0.5 ||
          a.right > dialog.right + 0.5 ||
          a.top < dialog.top - 0.5 ||
          a.bottom > dialog.bottom + 0.5;
        if (out) add('crossing', layer, 'outside its dialog');
        continue;
      }
      // A toast lives inside the top bar, or (on a narrow window, where the bar has no room) in a strip right above the
      // listening bar, as wide as the window: the strip is part of the bars, and content passes under it as under them.
      // A strip hanging under the top bar is not one of these: it lay across the first card's head and its keys (the
      // playing card's Lyrics and More), where nothing passes under the bar at the top of the page.
      const bar = document.querySelector('.bar').getBoundingClientRect();
      const strip = layer.closest('.toasts')?.getBoundingClientRect();
      const listen = document.querySelector('.listen')?.getBoundingClientRect();
      const above =
        strip &&
        listen &&
        Math.abs(strip.bottom - listen.top) <= 1.5 &&
        strip.left <= 0.5 &&
        strip.right >= document.documentElement.clientWidth - 0.5;
      if (above) {
        if (a.top < strip.top - 0.5 || a.bottom > strip.bottom + 0.5) add('crossing', layer, 'outside its strip');
        continue;
      }
      if (a.top < bar.top - 0.5 || a.bottom > bar.bottom + 0.5) add('crossing', layer, 'outside the top bar');
      continue;
    }
    let crossed = 0;
    const names = [];
    for (const box of solid) {
      if (box.contains(layer) || layer.contains(box)) continue;
      if (layer.matches('.chart-tip') && box.contains(layer.parentElement)) continue;
      const b = visibleRect(box);
      if (!b) continue;
      const x = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (x <= 0.5 || y <= 0.5) continue;
      const inside =
        b.left >= a.left - 0.5 && b.right <= a.right + 0.5 && b.top >= a.top - 0.5 && b.bottom <= a.bottom + 0.5;
      // The bar the sheet hangs from and boxes entirely under the layer do not count.
      if (inside || box.matches('.bar')) continue;
      crossed += 1;
      if (names.length < 3) names.push(describe(box));
    }
    if (crossed > 0) add('crossing', layer, `${crossed} boxes: ${names.join(', ')}`);
  }

  // The middle of a sheet, a dialog or a toast must be that layer (not a scrim or a sheet drawn over it). A dialog
  // opened over another one (a playlist's file kinds over the playlists, a rename) covers the one under it by design:
  // only the newest dialog, the last in the page, is held to it.
  const dialogs = [...document.querySelectorAll('.dialog')].filter(shown);
  for (const layer of [...document.querySelectorAll('.sheet, .dialog, .toast')].filter(shown)) {
    if (layer.matches('.dialog') && layer !== dialogs.at(-1)) continue;
    // A sheet under a dialog (a token made in the menu, shown once in its dialog) is under the dialog's shade, by
    // design.
    if (layer.matches('.sheet') && dialogs.length > 0) continue;
    const box = layer.getBoundingClientRect();
    const hit = document.elementsFromPoint(box.left + box.width / 2, box.top + Math.min(box.height / 2, 120))[0];
    if (!layer.contains(hit)) add('covered', layer, `the middle is ${describe(hit)}`);
  }

  // The shade under a dialog or a sheet hides what is under it: the page's words on its ground, under the shade, at
  // 2.7:1 at most, as the dark theme leaves them (the light theme's thinner shade left 3.8:1, and a phone's dialog edge
  // sliced "Voice channel" and "lay now", which still read). A contrast theme's shade is the system's: not held to it.
  if (!matchMedia('(forced-colors: active)').matches) {
    const shade = [...document.querySelectorAll('.scrim')].find(shown);
    if (shade) {
      const veil = rgba(getComputedStyle(shade).backgroundColor);
      const page = getComputedStyle(document.body);
      const ground = rgba(page.backgroundColor);
      const words = over(rgba(page.color), ground);
      const value = ratio(over(veil, words), over(veil, ground));
      if (value > 2.7) add('shade', shade, `the words under it read at ${value.toFixed(2)}:1 (2.7 at most)`);
    }
  }

  // The playing card's keys: wrapped onto more rows, the last row must not hold one key alone under several.
  for (const keys of document.querySelectorAll('.now .keys')) {
    if (!shown(keys)) continue;
    const rows = new Map();
    for (const key of [...keys.children].filter(shown)) {
      const top = Math.round(key.getBoundingClientRect().top / 8);
      rows.set(top, (rows.get(top) ?? 0) + 1);
    }
    const counts = [...rows.entries()].sort((a, b) => a[0] - b[0]).map((entry) => entry[1]);
    if (counts.length > 1 && counts.at(-1) === 1 && Math.max(...counts) > 1)
      add('lone-key', keys, `keys in rows of ${counts.join(' + ')}`);
  }

  // A box that scrolls must be within the keyboard's reach: itself, or something in it.
  const focusable =
    'a[href], button:not([disabled]), input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';
  for (const element of document.querySelectorAll('body *')) {
    const style = getComputedStyle(element);
    if (!/auto|scroll/.test(`${style.overflowX} ${style.overflowY}`)) continue;
    if (element.scrollHeight <= element.clientHeight + 2 && element.scrollWidth <= element.clientWidth + 2) continue;
    if (!shown(element) || element.matches(focusable) || element.querySelector(focusable)) continue;
    // A listbox that a combobox controls is reached from its field, whose arrow keys move through it (and scroll it).
    if (
      element.matches('[role="listbox"][id]') &&
      document.querySelector(`[role="combobox"][aria-controls="${element.id}"]`)
    )
      continue;
    add('unreachable', element, `${element.scrollHeight} high in ${element.clientHeight}, with nothing to stop on`);
  }

  // States told apart by a fill alone must still be told apart, and what a fill alone draws must not be the
  // canvas's colour (in a contrast theme every background is).
  const look = (element) => {
    const style = getComputedStyle(element);
    return [style.backgroundColor, style.backgroundImage, style.color, style.borderTopColor, style.outlineStyle].join();
  };
  for (const on of document.querySelectorAll('.seg [aria-pressed="true"], .key[aria-pressed="true"]')) {
    if (!shown(on)) continue;
    const off = [...on.parentElement.children].find(
      (other) =>
        other !== on && other.matches('button') && other.getAttribute('aria-pressed') !== 'true' && shown(other),
    );
    if (off && !off.matches('.primary, .quiet') && look(on) === look(off))
      add('unmarked', on, `drawn as ${describe(off)} is, which is not on`);
  }
  // The page's own colour (the canvas's, in a contrast theme).
  const ground = rgba(getComputedStyle(document.body).backgroundColor);
  const filled = [
    ['.track .fill', null, "the seek bar's played part"],
    ['.track .knob', null, "the seek bar's knob"],
    ['.switch', '::before', "the switch's track"],
    ['.bars .slot:not(.zero) .b', null, "a chart's bar"],
    ['.rank .meter i', null, "a rank's meter"],
    // The bar's line under the page in use (in the brand's blue, a contrast theme painted it as the canvas: a gap).
    ['.nav a[aria-current="page"]', '::after', "the page in use's line"],
  ];
  for (const [selector, pseudo, what] of filled) {
    const element = [...document.querySelectorAll(selector)].find(shown);
    if (!element) continue;
    const style = getComputedStyle(element, pseudo);
    if (style.backgroundImage !== 'none' || Number.parseFloat(style.borderTopWidth) > 0) continue;
    const colour = rgba(style.backgroundColor);
    const same =
      Math.abs(colour[0] - ground[0]) + Math.abs(colour[1] - ground[1]) + Math.abs(colour[2] - ground[2]) < 8;
    if (colour[3] < 0.05 || same) add('unmarked', element, `${what} is drawn in the canvas's colour`);
  }
  // A state's lamp (the connection in the bar, the player in its card): every one shown keeps a mark, a fill that is
  // not the canvas's or a line round it (a contrast theme dropped its fill and glow, and "Paused" stood beside a gap).
  for (const dot of document.querySelectorAll('.dot')) {
    if (!shown(dot)) continue;
    const style = getComputedStyle(dot);
    if (Number.parseFloat(style.borderTopWidth) > 0 && rgba(style.borderTopColor)[3] > 0.05) continue;
    const colour = rgba(style.backgroundColor);
    const same =
      Math.abs(colour[0] - ground[0]) + Math.abs(colour[1] - ground[1]) + Math.abs(colour[2] - ground[2]) < 8;
    if (colour[3] < 0.05 || same) add('unmarked', dot, "a state's lamp is drawn in the canvas's colour");
  }

  // In a contrast theme the bars are solid, with nothing blurred behind them: their glass became the canvas thinned,
  // and on a phone the page under the listening bar showed through as a haze behind the track's boxed title.
  if (matchMedia('(forced-colors: active)').matches) {
    for (const bar of document.querySelectorAll('.bar, .listen')) {
      if (!shown(bar)) continue;
      const look = getComputedStyle(bar);
      if (look.backdropFilter !== 'none' || rgba(look.backgroundColor)[3] < 0.99)
        add('see-through', bar, `${look.backgroundColor} over ${look.backdropFilter}`);
    }
  }

  // The safe area: what the screen's notch, corners and home bar leave (read from the browser itself, through a
  // probe of env(), so a page that ignores the insets is measured too).
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)';
  document.body.append(probe);
  const inset = getComputedStyle(probe);
  const safe = {
    top: Number.parseFloat(inset.paddingTop),
    right: Number.parseFloat(inset.paddingRight),
    bottom: Number.parseFloat(inset.paddingBottom),
    left: Number.parseFloat(inset.paddingLeft),
  };
  probe.remove();
  if (safe.top + safe.right + safe.bottom + safe.left > 0) {
    const things = document.querySelectorAll(
      '.bar button, .bar a, .bar .pill, .listen button, .listen input, .listen .what, .main .card, .sheet button',
    );
    for (const thing of things) {
      if (!shown(thing)) continue;
      const box = thing.getBoundingClientRect();
      // Cards scroll with the page under the bars: only the sides count for them.
      const fixed = thing.closest('.bar, .listen');
      const out =
        box.left < safe.left - 0.5 ||
        box.right > window.innerWidth - safe.right + 0.5 ||
        (fixed && (box.top < safe.top - 0.5 || box.bottom > window.innerHeight - safe.bottom + 0.5));
      if (out)
        add(
          'unsafe',
          thing,
          `${Math.round(box.left)},${Math.round(box.top)} to ${Math.round(box.right)},${Math.round(box.bottom)}`,
        );
    }
  }

  // Lists that scroll inside their card must show at least three whole rows when they hold more than they show.
  for (const list of document.querySelectorAll('.card .list.scroll')) {
    if (!shown(list) || list.scrollHeight <= list.clientHeight + 1) continue;
    const rows = [...list.children].filter((row) => row.matches('li.row') && shown(row));
    if (rows.length < 4) continue;
    const box = list.getBoundingClientRect();
    const whole = rows.filter((row) => {
      const r = row.getBoundingClientRect();
      return r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    }).length;
    if (whole < 3) add('cramped', list, `${whole} whole rows in ${Math.round(box.height)}px`);
  }

  // A dialog that scrolls while the window has room under it: its rows are cut at its foot for nothing (the Invite
  // dialog stopped at seven tenths of a 900 px window, its listening link cut in half, 108 px above the window's foot).
  for (const dialog of document.querySelectorAll('.dialog')) {
    if (!shown(dialog)) continue;
    const scrolls = [dialog, ...dialog.querySelectorAll('*')].some(
      (box) => box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY),
    );
    const room = window.innerHeight - dialog.getBoundingClientRect().bottom;
    if (scrolls && room > 32) add('cramped', dialog, `scrolls with ${Math.round(room)} px of the window free under it`);
  }

  // Touch targets on touch screens.
  if (matchMedia('(pointer: coarse)').matches) {
    // A field's input, for its height: its width is its field's (the add field's and a sheet's inputs were 42 px inside
    // fields of 44, and a span round a sheet's input takes no tap for it).
    const typed = 'input:not([type="range"], [type="file"], [type="hidden"], [type="checkbox"], [type="radio"])';
    // Every control a finger presses: keys, fields, the switch and the sliders (the seek bar too), and links that
    // are not words in a sentence (the logo, the page links, a sheet's link, a track's title standing alone in a row
    // of the player's lists or on the playing card).
    for (const control of document.querySelectorAll(
      `button, a.key, a.brand, .nav a, .field, input[type="range"], .switch, [role="slider"], ${typed}, a.set-link, :is(.queue-list, .history) .row .name a[href], .now .title a[href]`,
    )) {
      if (!shown(control) || !visibleRect(control)) continue;
      const box = control.getBoundingClientRect();
      // A slider is wider than tall by nature: its height alone must reach a finger's, as a field's input's must.
      const short = control.matches(`input[type="range"], [role="slider"], ${typed}`)
        ? box.height < 43.5
        : box.width < 43.5 || box.height < 43.5;
      if (short) add('small-target', control, `${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    // A sheet's head: the area's mark at its start and the close key at its end are boxes of one size (a 32 px mark
    // faced a 44 px key on a phone).
    for (const head of document.querySelectorAll('.sheet-head')) {
      const mark = head.querySelector('.set-sheet-mark');
      const close = head.querySelector('.sheet-close');
      // The mark is hidden from screen readers (aria-hidden), not from the eye: drawn is enough.
      if (!shown(head) || !mark?.getClientRects().length || !shown(close)) continue;
      const a = mark.getBoundingClientRect();
      const b = close.getBoundingClientRect();
      if (Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5)
        add(
          'align',
          mark,
          `${Math.round(a.width)}x${Math.round(a.height)} beside a close key of ${Math.round(b.width)}x${Math.round(b.height)}`,
        );
    }
  }

  // The choice in use in a list keeps the list's inset: its frame in the column of the keys and the headings round
  // it, never reaching out into the layer's margin (it stood 8 px from a phone's edge, out of the line of the key
  // under it).
  for (const choice of document.querySelectorAll(
    '.choice:is([aria-checked="true"], [aria-current="true"], [aria-current="page"], [aria-pressed="true"])',
  )) {
    if (!shown(choice) || !choice.parentElement) continue;
    const list = choice.parentElement;
    const box = list.getBoundingClientRect();
    const style = getComputedStyle(list);
    const left = box.left + Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft);
    const right = box.right - Number.parseFloat(style.borderRightWidth) - Number.parseFloat(style.paddingRight);
    const at = choice.getBoundingClientRect();
    const out = Math.max(left - at.left, at.right - right);
    if (out > 0.5) add('column', choice, `its frame reaches ${Math.round(out)} px out of its list's column`);
  }

  // A key that ends or takes back something (a login's End, End the rest, a token's or a listening link's Revoke) has a
  // key's face and line: bare words in the colour of what cannot be undone read as a label beside a faced Create.
  for (const key of document.querySelectorAll('[data-key="login-end"], [data-key="logins-end"], [data-key="revoke"]')) {
    if (!shown(key)) continue;
    const style = getComputedStyle(key);
    const face = rgba(style.backgroundColor)[3] > 0.02 || style.backgroundImage !== 'none';
    const line = Number.parseFloat(style.borderTopWidth) > 0 && rgba(style.borderTopColor)[3] > 0.05;
    if (!face || !line)
      add('unmarked', key, `drawn as bare words (${face ? 'a face' : 'no face'}, ${line ? 'a line' : 'no line'})`);
  }

  // On a screen without hover (a touch screen) no :hover rule may be in effect: the browser keeps :hover on what was
  // tapped last, and a key stayed boxed or a row lit after a tap (the sleep timer's choice left the queue row under it
  // lit and its title underlined). Read from the stylesheets: a rule is in effect when every @media round it holds
  // here (one inside a @container may hold on any card, so it counts).
  if (matchMedia('(hover: none)').matches) {
    const sticky = new Set();
    const visit = (rules, holds) => {
      for (const rule of rules) {
        if (rule instanceof CSSMediaRule) visit(rule.cssRules, holds && matchMedia(rule.conditionText).matches);
        else if (rule instanceof CSSGroupingRule) visit(rule.cssRules, holds);
        else if (holds && rule instanceof CSSStyleRule && /:hover\b/.test(rule.selectorText))
          sticky.add(rule.selectorText);
      }
    };
    for (const sheet of document.styleSheets) {
      try {
        visit(sheet.cssRules, true);
      } catch {
        // Another site's stylesheet cannot be read (the panel loads none).
      }
    }
    for (const selector of sticky)
      findings.push({ kind: 'sticky', where: selector, detail: 'a :hover outside @media (hover: hover)' });
  }

  // The loading colour means a track getting ready, and nothing else: the stylesheet paints with it only through the
  // loading tone (.tone-load: the playing card's lamp, a notice of waiting), and the tone is on nothing but those (the
  // "Next" and "New" badges, a done toast's tick and every key that was on wore it).
  const loadRules = new Set();
  const visitRules = (rules) => {
    for (const rule of rules) {
      if (rule instanceof CSSGroupingRule) visitRules(rule.cssRules);
      // The declarations as written (a shorthand with a var() keeps it there, its longhands read empty), but the
      // tone's own.
      else if (rule instanceof CSSStyleRule && rule.style.cssText.includes('var(--load)'))
        if (rule.selectorText !== '.tone-load') loadRules.add(rule.selectorText);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      visitRules(sheet.cssRules);
    } catch {
      // Another site's stylesheet cannot be read (the panel loads none).
    }
  }
  for (const selector of loadRules)
    findings.push({ kind: 'load-colour', where: selector, detail: 'paints with the loading colour' });
  for (const element of document.querySelectorAll('.tone-load')) {
    // A pill, a notice and a lamp (the playing card's head while a track gets ready) are states of loading themselves.
    if (shown(element) && !element.matches('.pill, .notice, .dot'))
      add('load-colour', element, 'in the loading tone, and not a state of loading');
  }

  // The listen bar stands at the foot of the window in every layout (the page scrolls under it on a phone).
  const listen = document.querySelector('.listen');
  if (listen && shown(listen)) {
    const foot = listen.getBoundingClientRect().bottom;
    if (Math.abs(foot - window.innerHeight) > 1)
      add('adrift', listen, `its foot at ${Math.round(foot)} in a window ${window.innerHeight}px tall`);
  }

  // ---- rows and columns ---------------------------------------------------------------------------------------------
  // What the eye lines up, held to half a pixel (a careful eye sees one): the controls of one row share one height and
  // one centre, an icon shares the centre of its words, cards side by side share their top and bottom, what is stacked
  // in a frame starts at one left edge, words side by side sit on one baseline, and every space comes from one scale.
  const HALF = 0.5;
  // What a person presses or fills in. One inside another (a field's clear key, the buttons of a row of choices) is
  // measured as part of the one around it, not as a control of the row.
  const CONTROL = [
    'button',
    'a.key',
    '.key',
    '.field',
    '.seg',
    'select',
    'textarea',
    'input:not([type="range"], [type="checkbox"], [type="radio"], [type="hidden"])',
    '.server',
    '.account',
    '.nav a',
    '.pick',
  ].join(', ');
  // What stands in a row at a height of its own, centred in it as the controls are: a label, a switch, a slider, the
  // bar's divider and its logo, a mark (an icon, a lamp, a face, a swatch).
  const LABEL =
    '.pill, .badge, .switch, input[type="range"], .divider, .brand, svg.icon, .dot, .avatar, .guild-icon, .swatch';
  // What is a row of its own, not one control among others: a choice in a list, a line of lyrics, a search's result
  // (and what floats over the page, which nothing else lines up with).
  const APART = '.choice, .lyric, .result, [role="option"], .chart-tip, .tip, .toasts, .sr';
  // The marks that sit beside words.
  const MARK = 'svg.icon, .dot, .avatar, .guild-icon, .swatch';

  // The page does not change while it is measured: what is worked out once for an element is kept (thousands of
  // elements are asked about several times each).
  const fadedMemo = new Map();
  const clipMemo = new Map();
  const seenMemo = new Map();
  // Whether an element or one around it is all but transparent.
  function faded(node) {
    if (!node || node === document.documentElement) return false;
    if (!fadedMemo.has(node))
      fadedMemo.set(node, Number(getComputedStyle(node).opacity) < 0.05 || faded(node.parentElement));
    return fadedMemo.get(node);
  }
  // The part of the window what is inside a node can be seen in: the window, cut by every box around it that clips.
  function clipOf(node) {
    if (!node || node === document.documentElement)
      return { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    if (!clipMemo.has(node)) {
      let rect = clipOf(node.parentElement);
      const style = getComputedStyle(node);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        const box = node.getBoundingClientRect();
        rect = {
          left: Math.max(rect.left, box.left),
          top: Math.max(rect.top, box.top),
          right: Math.min(rect.right, box.right),
          bottom: Math.min(rect.bottom, box.bottom),
        };
      }
      clipMemo.set(node, rect);
    }
    return clipMemo.get(node);
  }
  // The bars' edges: the page's content passes under them.
  const barFoot = topBar && shown(topBar) ? topBar.getBoundingClientRect().bottom : 0;
  const listenTop = bottomBar && shown(bottomBar) ? bottomBar.getBoundingClientRect().top : window.innerHeight;
  // A box that scrolls on the page ends clear of the bars as far as the page itself scrolls: its foot can be brought up
  // over the listening bar, its top down under the top bar (the log's card on a phone, on a page of the window's
  // height, ran 20 px under the listening bar for good, its newest record cut there with no fade). Not a layer's (a
  // sheet and a dialog stand between the bars).
  const further = {
    down: document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
    up: window.scrollY,
  };
  for (const box of document.querySelectorAll('.scroll, .found-list')) {
    if (!shown(box) || box.closest('.bar, .listen, .sheet, .dialog')) continue;
    const r = box.getBoundingClientRect();
    const low = r.bottom - listenTop - Math.max(0, further.down);
    const high = barFoot - r.top - Math.max(0, further.up);
    if (low > 0.5) add('under-bar', box, `its foot stays ${Math.round(low)} px under the listening bar`);
    if (high > 0.5) add('under-bar', box, `its top stays ${Math.round(high)} px under the top bar`);
  }
  // Whether an element is drawn where it can be seen: shown(), but a decoration hidden from screen readers counts (the
  // eye sees it), and only what is not scrolled away or under a bar.
  function seen(element) {
    if (seenMemo.has(element)) return seenMemo.get(element);
    let result = element instanceof Element && !element.closest('[hidden], .sr');
    if (result) {
      const style = getComputedStyle(element);
      result = style.display !== 'none' && style.visibility !== 'hidden' && !faded(element);
    }
    if (result) {
      const box = element.getBoundingClientRect();
      const clip = clipOf(element.parentElement);
      // What is not inside a bar or a layer is covered where the bars are.
      const floating = element.closest('.bar, .listen, .sheet, .dialog, .scrim, .chart-tip, .toast');
      const top = Math.max(box.top, clip.top, floating ? -1e6 : barFoot);
      const bottom = Math.min(box.bottom, clip.bottom, floating ? 1e6 : listenTop);
      const width = Math.min(box.right, clip.right) - Math.max(box.left, clip.left);
      result = box.width >= 1 && box.height >= 1 && width > 0.5 && bottom - top > 0.5;
    }
    seenMemo.set(element, result);
    return result;
  }
  // Whether an element draws a box of its own (a fill, a picture, a shadow or a ring, borders at its sides): its edges
  // are then what is seen of it. A line along its foot alone (a card's head) is a rule across it, not a box.
  function drawsBox(element) {
    const style = getComputedStyle(element);
    if (rgba(style.backgroundColor)[3] > 0.02 || style.backgroundImage !== 'none' || style.boxShadow !== 'none')
      return true;
    const side = (width, colour) => Number.parseFloat(width) > 0 && rgba(colour)[3] > 0.02;
    return side(style.borderLeftWidth, style.borderLeftColor) && side(style.borderRightWidth, style.borderRightColor);
  }
  // Whether an element lays out its children side by side: a flex row, or a grid of more than one column.
  function isRow(element) {
    const style = getComputedStyle(element);
    if (style.display.includes('flex')) return !style.flexDirection.startsWith('column');
    if (style.display.includes('grid')) return style.gridTemplateColumns.trim().split(/\s+/).length > 1;
    return false;
  }
  // The words' baseline as a share of their box: per typeface, read once from a probe (a box set on the baseline beside
  // a letter), so the panel's face and the code's monospace each give their own.
  const ascents = new Map();
  function ascent(family) {
    if (ascents.has(family)) return ascents.get(family);
    const probe = document.createElement('div');
    probe.style.cssText = `position:fixed;left:-10000px;top:0;visibility:hidden;font:100px/normal ${family}`;
    const letter = document.createTextNode('H');
    const foot = document.createElement('span');
    foot.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
    probe.append(letter, foot);
    // On the root, not the body: the stylesheet's rules on what the body holds (body:has(> .sheet)) stay as they are.
    document.documentElement.append(probe);
    const range = document.createRange();
    range.selectNodeContents(letter);
    const box = range.getBoundingClientRect();
    const share = (foot.getBoundingClientRect().bottom - box.top) / box.height;
    probe.remove();
    ascents.set(family, share);
    return share;
  }
  // Whether an element is drawn at all, wherever it is (scrolled away or not): its lines are its lines.
  const drawn = (element) => {
    if (element.closest('[hidden], .sr') || faded(element)) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length > 0;
  };
  // The lines of words an element draws, top to bottom: each one box (the content area of its letters, which the line
  // is centred on) and its baseline. Words inside a control or a label within it belong to that one, not to these.
  function linesOf(element, own = element) {
    const rects = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!node.textContent.trim() || !parent || !drawn(parent)) continue;
      // Inside a control or a framed label of its own, other than the element measured: not its words.
      const holder = parent.closest(`${CONTROL}, .pill, .badge, .avatar, .guild-icon`);
      if (holder && holder !== own && own.contains(holder)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const style = getComputedStyle(parent);
      const share = ascent(style.fontFamily);
      for (const rect of range.getClientRects()) {
        if (rect.width < 0.5 || rect.height < 0.5) continue;
        rects.push({
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
          base: rect.top + share * rect.height,
          size: rect.height,
        });
      }
    }
    rects.sort((a, b) => a.top - b.top);
    const lines = [];
    for (const rect of rects) {
      const last = lines.at(-1);
      const shared = last ? Math.min(last.bottom, rect.bottom) - Math.max(last.top, rect.top) : 0;
      // On the line before when it overlaps it by half the smaller height.
      if (last && shared > Math.min(last.bottom - last.top, rect.bottom - rect.top) / 2) {
        // The line's baseline is its largest letters'.
        if (rect.size > last.size) Object.assign(last, { base: rect.base, size: rect.size });
        Object.assign(last, {
          left: Math.min(last.left, rect.left),
          right: Math.max(last.right, rect.right),
          top: Math.min(last.top, rect.top),
          bottom: Math.max(last.bottom, rect.bottom),
        });
      } else lines.push({ ...rect });
    }
    return lines;
  }
  const middle = (box) => box.top + (box.bottom - box.top) / 2;
  const height = (box) => box.bottom - box.top;
  // How much two boxes share vertically, as a share of the shorter one.
  const sharedHeight = (a, b) =>
    (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)) / Math.min(height(a), height(b));
  // Groups items into the lines they stand on: items sharing half the shorter one's height are on one line.
  function bands(items, box = (item) => item.box) {
    const groups = [];
    for (const item of items) {
      const group = groups.find((members) => members.some((other) => sharedHeight(box(item), box(other)) >= 0.5));
      if (group) group.push(item);
      else groups.push([item]);
    }
    return groups;
  }
  const names = (items) =>
    items
      .slice(0, 4)
      .map((item) => describe(item.element))
      .join(', ');
  const px = (value) => `${Math.round(value * 10) / 10}`;

  // The controls of one row. What stands in a row: its controls and labels, the words of an item of one line (of its
  // first line, in a row that lines its items up at their tops), and what stands in a wrapper that is a row of its own
  // with no box (a card head's tools). Wrappers measured as part of their row are not measured again on their own.
  const inRow = new Set();
  function members(row, top) {
    const out = [];
    for (const item of row.children) {
      if (getComputedStyle(item).display === 'contents') {
        out.push(...members(item, top));
        continue;
      }
      if (!seen(item) || item.matches(APART)) continue;
      if (item.matches(CONTROL)) out.push({ element: item, box: item.getBoundingClientRect(), control: true });
      else if (item.matches(LABEL)) out.push({ element: item, box: item.getBoundingClientRect(), control: false });
      else if (isRow(item) && !drawsBox(item) && !/baseline/.test(getComputedStyle(item).alignItems)) {
        inRow.add(item);
        out.push(...members(item, top));
      } else if (isRow(item) && !item.querySelector(CONTROL)) {
        // Words set on one baseline (a title and its dates): one line of words in the row, whatever their sizes.
        const lines = linesOf(item);
        if (lines.length > 0) {
          const box = {
            left: Math.min(...lines.map((line) => line.left)),
            right: Math.max(...lines.map((line) => line.right)),
            top: Math.min(...lines.map((line) => line.top)),
            bottom: Math.max(...lines.map((line) => line.bottom)),
          };
          out.push({ element: item, box, control: false, words: box });
        }
      } else if (!item.querySelector(CONTROL)) {
        const lines = linesOf(item);
        if (lines.length === 1 || (top && lines.length > 1))
          out.push({ element: item, box: lines[0], control: false, words: lines[0] });
      }
    }
    return out;
  }
  for (const row of document.querySelectorAll('body *')) {
    if (inRow.has(row) || !isRow(row) || !seen(row) || row.closest(APART)) continue;
    // A row inside a control (a key's icon and words) is the icon check's.
    if (row.matches(CONTROL) || row.parentElement?.closest(CONTROL)) continue;
    const top = ['flex-start', 'start', 'self-start', 'baseline', 'first baseline'].includes(
      getComputedStyle(row).alignItems,
    );
    for (const line of bands(members(row, top))) {
      // A row of controls: at least one control and something beside it.
      const controls = line.filter((item) => item.control);
      if (controls.length === 0 || line.length < 2) continue;
      const heights = controls.map((item) => height(item.box));
      if (Math.max(...heights) - Math.min(...heights) > HALF)
        add('align', row, `controls of one row ${[...new Set(heights.map(px))].join('/')} px high: ${names(controls)}`);
      const centres = line.map((item) => middle(item.box));
      if (Math.max(...centres) - Math.min(...centres) > HALF) {
        const low = line[centres.indexOf(Math.min(...centres))];
        const high = line[centres.indexOf(Math.max(...centres))];
        add('align', row, `centres ${px(Math.max(...centres) - Math.min(...centres))} px apart: ${names([low, high])}`);
      }
    }
  }
  // A control inside another one (a field's clear key) stands in its middle.
  for (const inner of document.querySelectorAll(CONTROL)) {
    const outer = inner.parentElement?.closest(CONTROL);
    if (!outer || !seen(inner) || outer.matches('.seg') || inner.matches('input, select, textarea')) continue;
    const off = middle(inner.getBoundingClientRect()) - middle(outer.getBoundingClientRect());
    if (Math.abs(off) > HALF) add('align', inner, `${px(off)} px off the middle of ${describe(outer)}`);
  }
  // A sheet's close key, in its corner, stands on the centre of the sheet's first row: the menu's who, the lyrics'
  // head (fixed 12 px from the top, it stood 12 px above the menu's first row at 1440). Measured with the sheet at its
  // top, as it opens.
  for (const close of document.querySelectorAll('.sheet > .sheet-close')) {
    const body = close.parentElement.querySelector('.sheet-body');
    const head = body?.firstElementChild;
    if (!head || !seen(close) || body.scrollTop > 0) continue;
    // The head's first row: a line of words and controls, or the head itself (a card's head is one).
    const row = head.matches('.card-head') ? head : (head.querySelector('.line, .card-head') ?? head);
    const off = middle(close.getBoundingClientRect()) - middle(row.getBoundingClientRect());
    if (Math.abs(off) > HALF) add('align', close, `${px(off)} px off the centre of ${describe(row)}`);
  }

  // An icon and its words: the mark's centre on the centre of the line beside it (the first line, when the words take
  // more). A mark with no words beside it on its line (above them, or alone in a key) has nothing to line up with.
  for (const mark of document.querySelectorAll(MARK)) {
    if (!seen(mark) || mark.closest('.disc, .album, .faces, .chart-tip')) continue;
    // A mark inside a mark (a face's initials) is part of it.
    if (mark.parentElement?.closest(MARK)) continue;
    const holder = mark.parentElement;
    const box = mark.getBoundingClientRect();
    // The lines of the holder's own words beside the mark: on its line, starting or ending within 24 px of it.
    const beside = linesOf(holder, holder.closest(CONTROL) ?? holder).filter(
      (line) =>
        !(line.left >= box.left - 0.5 && line.right <= box.right + 0.5) &&
        Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top) > 0 &&
        (Math.abs(line.left - box.right) < 24 || Math.abs(box.left - line.right) < 24),
    );
    if (beside.length === 0) continue;
    // The first of them: an icon belongs on the first line of what it marks. A mark taller than that line (a face
    // beside a name and the line under it) cannot stand on one line: it is centred on the lines beside it.
    // A line's height is the distance from one line to the next (the boxes read are the letters', inside their lines).
    const block = { top: beside[0].top, bottom: beside.at(-1).bottom };
    const pitch = beside.length > 1 ? beside[1].top - beside[0].top : Number.POSITIVE_INFINITY;
    const target = height(box) > pitch + HALF ? block : beside[0];
    const off = middle(box) - middle(target);
    if (Math.abs(off) > HALF) add('icon', holder, `${describe(mark)} ${px(off)} px off its words' centre`);
  }

  // Words in a frame (a key, a pill, a badge, a face's initials) stand in the middle of it. Upright, the eye takes a
  // word's middle from its capitals (Korean, from its syllables), not from the room a typeface keeps for accents and
  // descenders; across, from the icon and the inked letters. Only frames that draw a box (a bare key shows no edges to
  // be centred in), hold one line of words and are about as tall as that line (a key, not a tile with words on top).
  const FRAMED = 'button, a.key, .key, .pill, .badge, .avatar, .guild-icon';
  const inkMemo = new Map();
  const inkPen = document.createElement('canvas').getContext('2d');
  // How far a string's letters reach above and below the baseline, in the face, weight and size an element draws them
  // with. Read from a canvas, which draws with the page's own fonts.
  function inkOf(style, text) {
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const key = `${font}|${text}`;
    if (!inkMemo.has(key)) {
      inkPen.font = font;
      const metrics = inkPen.measureText(text);
      inkMemo.set(key, { up: metrics.actualBoundingBoxAscent, down: metrics.actualBoundingBoxDescent });
    }
    return inkMemo.get(key);
  }
  // Where the baseline stands under the top of the letters' box, in pixels, for a typeface at a size: read from a probe
  // at that very size, as the browser rounds the face's ascent and descent to whole pixels at each size (11 px
  // Pretendard stands 10 px above its baseline, not the 10.5 its proportions give).
  const footMemo = new Map();
  function footOf(style) {
    const key = `${style.fontSize} ${style.fontFamily}`;
    if (!footMemo.has(key)) {
      const probe = document.createElement('div');
      probe.style.cssText = `position:fixed;left:-10000px;top:0;visibility:hidden;font:${style.fontSize}/normal ${style.fontFamily}`;
      const letter = document.createTextNode('H');
      const foot = document.createElement('span');
      foot.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      probe.append(letter, foot);
      document.documentElement.append(probe);
      const range = document.createRange();
      range.selectNodeContents(letter);
      footMemo.set(key, foot.getBoundingClientRect().bottom - range.getBoundingClientRect().top);
      probe.remove();
    }
    return footMemo.get(key);
  }
  const KOREAN = /[ᄀ-ᇿ㄰-㆏가-힯]/g;
  for (const frame of document.querySelectorAll(FRAMED)) {
    if (!seen(frame) || !drawsBox(frame)) continue;
    // Its own words: not those of a frame inside it (a key's badge), which is measured as a frame of its own.
    const pieces = [];
    const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || !drawn(parent) || parent.closest(FRAMED) !== frame) continue;
      // The letters drawn: a range from the first to the last that is not a space (spaces at the ends are not drawn).
      const from = node.textContent.search(/\S/);
      if (from < 0) continue;
      const to = node.textContent.trimEnd().length;
      const range = document.createRange();
      range.setStart(node, from);
      range.setEnd(node, to);
      const rects = [...range.getClientRects()].filter((rect) => rect.width >= 0.5 && rect.height >= 0.5);
      // A piece that wraps makes the frame a block of lines, not a key's label: none of it is measured.
      if (rects.length > 1) {
        pieces.length = 0;
        break;
      }
      if (rects.length === 1)
        pieces.push({ text: node.textContent.slice(from, to), style: getComputedStyle(parent), rect: rects[0] });
    }
    if (pieces.length === 0) continue;
    const lines = linesOf(frame, frame);
    if (lines.length !== 1) continue;
    const outer = frame.getBoundingClientRect();
    const style = getComputedStyle(frame);
    const inner = {
      left: outer.left + Number.parseFloat(style.borderLeftWidth),
      right: outer.right - Number.parseFloat(style.borderRightWidth),
      top: outer.top + Number.parseFloat(style.borderTopWidth),
      bottom: outer.bottom - Number.parseFloat(style.borderBottomWidth),
    };
    if (height(inner) > 3 * height(lines[0])) continue;
    // A badge and a face are measured as drawn: the screen puts the frame's edges and the words' baseline each on whole
    // pixels, rounded apart (half up), so in a frame of 18 or 24 px a half pixel of layout that rounds the other way
    // shows as a whole one (a queue row's "Next", laid out 0.45 px high in a pill at y 534.5, was drawn a pixel high:
    // the pill at 535, the baseline at 547). Their words' line stands on a whole pixel of the frame (style.css), so
    // both round alike wherever the frame is.
    const asDrawn = frame.matches('.badge, .avatar, .guild-icon');
    const ratioOf = window.devicePixelRatio || 1;
    const snap = (value) => (asDrawn ? Math.round(value * ratioOf) / ratioOf : value);
    inner.top = snap(inner.top);
    inner.bottom = snap(inner.bottom);
    // Upright: from the highest capital or syllable to the baseline, or to the syllables' foot when there are some.
    let top = Number.POSITIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (const piece of pieces) {
      const base = snap(piece.rect.top + footOf(piece.style));
      const korean = (piece.text.match(KOREAN) ?? []).join('');
      if (/[A-Za-z0-9]/.test(piece.text)) {
        top = Math.min(top, base - inkOf(piece.style, 'H').up);
        bottom = Math.max(bottom, base);
      }
      if (korean) {
        const ink = inkOf(piece.style, korean);
        top = Math.min(top, base - ink.up);
        bottom = Math.max(bottom, base + ink.down);
      }
    }
    if (Number.isFinite(top)) {
      const off = (top + bottom) / 2 - middle(inner);
      if (Math.abs(off) > HALF)
        add('label', frame, `its words ${px(Math.abs(off))} px ${off > 0 ? 'below' : 'above'} its middle`);
    }
    // Across: the icons and the words, as laid out, between the frame's sides, when the frame centres what it holds or
    // is as wide as what it holds (a key sized by its words, an icon with a margin of its own or a hidden one keeping
    // its room put them off its middle). A wide frame that starts its words at the left (a row of a menu) is not
    // centred, and not measured; nor is one padded more on one side, which means it (the account key: its face as near
    // its start as its top). The laid-out boxes, not the ink: a letter's own side bearings are the typeface's, and the
    // canvas cannot draw the page's tabular figures to measure them.
    if (Math.abs(Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight)) > HALF) continue;
    let left = pieces[0].rect.left;
    let right = pieces.at(-1).rect.right;
    // Everything else it holds beside its words, in view or scrolled away: an icon (the panel's or any drawing), an
    // image, a frame of its own (a count's badge), shapes with no words (the listen key's dancing bars). Not what is
    // laid over it (a dot in its corner), nor the parts of a drawing.
    for (const thing of frame.querySelectorAll('*')) {
      if (thing.parentElement?.closest(FRAMED) !== frame || thing.parentElement?.closest('svg') || !drawn(thing))
        continue;
      const shape = thing.matches(`svg, img, ${FRAMED}`) || (drawsBox(thing) && !thing.textContent.trim());
      if (!shape || /absolute|fixed/.test(getComputedStyle(thing).position)) continue;
      const box = thing.getBoundingClientRect();
      left = Math.min(left, box.left);
      right = Math.max(right, box.right);
    }
    const room =
      inner.right - Number.parseFloat(style.paddingRight) - (inner.left + Number.parseFloat(style.paddingLeft));
    const centres =
      /center/.test(style.justifyContent) || (!/flex|grid/.test(style.display) && style.textAlign === 'center');
    if (!centres && room - (right - left) > 1) continue;
    const across = (left + right) / 2 - (inner.left + inner.right) / 2;
    if (Math.abs(across) > HALF)
      add(
        'label',
        frame,
        `its icon and words ${px(Math.abs(across))} px ${across > 0 ? 'right' : 'left'} of its middle`,
      );
  }

  // Cards side by side: one top and one bottom (the room left over is inside a card, not under it).
  const cardsOf = (parent) => [...parent.children].filter((child) => child.matches('.card, .tile') && seen(child));
  const parents = new Set([...document.querySelectorAll('.card, .tile')].map((card) => card.parentElement));
  for (const parent of parents) {
    for (const line of bands(cardsOf(parent).map((element) => ({ element, box: element.getBoundingClientRect() })))) {
      if (line.length < 2) continue;
      const tops = line.map((item) => item.box.top);
      const bottoms = line.map((item) => item.box.bottom);
      if (Math.max(...tops) - Math.min(...tops) > HALF)
        add('cards', parent, `tops ${px(Math.max(...tops) - Math.min(...tops))} px apart: ${names(line)}`);
      if (Math.max(...bottoms) - Math.min(...bottoms) > HALF)
        add('cards', parent, `bottoms ${px(Math.max(...bottoms) - Math.min(...bottoms))} px apart: ${names(line)}`);
    }
  }
  // The player's two columns: their first cards share a top and their last cards a bottom.
  for (const main of document.querySelectorAll('.main')) {
    const columns = [...main.children]
      .filter((child) => child.matches('.col') && seen(child))
      .map((column) => cardsOf(column));
    if (columns.length !== 2 || columns.some((cards) => cards.length === 0)) continue;
    const [left, right] = columns.map((cards) => ({
      first: cards[0].getBoundingClientRect(),
      last: cards.at(-1).getBoundingClientRect(),
    }));
    // Side by side only (one column stacks them).
    if (left.first.right > right.first.left) continue;
    if (Math.abs(left.first.top - right.first.top) > HALF)
      add('cards', main, `the columns' first cards' tops ${px(Math.abs(left.first.top - right.first.top))} px apart`);
    if (Math.abs(left.last.bottom - right.last.bottom) > HALF)
      add(
        'cards',
        main,
        `the columns' last cards' bottoms ${px(Math.abs(left.last.bottom - right.last.bottom))} px apart`,
      );
  }

  // What is stacked in a column starts at one left edge, and the boxes that end its lines end at one right edge: the
  // children of one container laid out one under another (a card's head and its body, a card's rows, a sheet's
  // sections, the cards of a column) are meant to line up. Each child's left edge is what is seen first in it: words, a
  // picture, a mark, a box that draws itself (a key, a field); a card's is where its insides start, and a row's where
  // its words start (the pane behind a row under the pointer is not its edge). Its right edge is the box that ends it,
  // when one does (words end where they end). Two edges a few pixels apart (more than half a pixel, up to 6) almost
  // meet: no one indents by 3 px on purpose.
  // What is not part of a column: a layer, a tooltip, a chart's axis labels (each under its own bar), and what floats
  // over its box (positioned absolutely: a close key in a corner, a slider's knob).
  const OFF_COLUMN = '.sr, .chart-tip, .tip, .toasts, .scrim, .axis, .yaxis, .ambient';
  // Whether an element is laid out in its parent's flow.
  const inFlow = (element) => !['absolute', 'fixed'].includes(getComputedStyle(element).position);
  // Whether an element centres what it holds (an empty state, a key's insides): its left edge is wherever the middle
  // puts it, not a column.
  const centres = (style) =>
    ['center', 'right', 'end', '-webkit-center'].includes(style.textAlign) ||
    [style.justifyContent, style.justifyItems].some((value) => /center/.test(value));
  // What is seen inside an element: lines of words, pictures and marks, and boxes that draw themselves (not looked
  // into). A slider is one box (its knob moves). `own`: the element's own box counts when it draws one.
  function leavesOf(element, own) {
    const leaves = [];
    const walk = (node, centred) => {
      for (const child of node.children) {
        if (child.matches(OFF_COLUMN) || !inFlow(child)) continue;
        if (getComputedStyle(child).display === 'contents') {
          walk(child, centred);
          continue;
        }
        if (!seen(child)) continue;
        const box = child.getBoundingClientRect();
        const style = getComputedStyle(child);
        if (
          child.matches('img, svg, canvas, video, input, select, textarea, .disc, .album, .switch, [role="slider"]') ||
          drawsBox(child)
        ) {
          if (!centred) leaves.push({ element: child, box, drawn: true });
          continue;
        }
        const middling = centred || centres(style);
        for (const text of child.childNodes) {
          if (text.nodeType !== 3 || !text.textContent.trim() || middling) continue;
          const range = document.createRange();
          range.selectNodeContents(text);
          for (const rect of range.getClientRects())
            if (rect.width > 0.5) leaves.push({ element: child, box: rect, drawn: false });
        }
        walk(child, middling);
      }
    };
    if (own && drawsBox(element)) return [{ element, box: element.getBoundingClientRect(), drawn: true }];
    walk(element, centres(getComputedStyle(element)));
    return leaves;
  }
  // A row of a list: its edge is its words', whatever pane is behind it.
  const ROWISH = 'li, .row, .result, .choice, .channel, [role="option"]';
  for (const column of document.querySelectorAll('body *')) {
    if (!seen(column) || column.closest(APART) || column.matches(`${OFF_COLUMN}, svg, svg *`)) continue;
    if (column.parentElement?.closest(CONTROL) || column.matches(CONTROL)) continue;
    // Laid out side by side, it is a row (the rows check's); a column holds its children one under another.
    if (isRow(column) || centres(getComputedStyle(column))) continue;
    const children = [...column.children].filter(
      (child) =>
        !child.matches(OFF_COLUMN) && inFlow(child) && seen(child) && getComputedStyle(child).display !== 'contents',
    );
    if (children.length < 2) continue;
    const edges = children
      .map((child) => {
        // A card's edges are where its insides start and end; a row's where its words do; anything else's what is
        // seen first and last in it.
        const card = child.matches('.card, .tile, .sheet, .dialog');
        const leaves = leavesOf(child, !card && !child.matches(ROWISH));
        if (leaves.length === 0) return null;
        const left = Math.min(...leaves.map((leaf) => leaf.box.left));
        // The right edge: the box that ends its lines, when the last thing is a box set at the end of its row, and that
        // row at the end of what holds it, up to the child (a key pushed to the right of its row); a box that merely
        // comes last (a heart after a title) ends nowhere in particular.
        const last = leaves.reduce((end, leaf) => (leaf.box.right > end.box.right ? leaf : end));
        let flush = last.drawn;
        let node = last.element;
        let right = last.box.right;
        while (flush && node !== child && node.parentElement) {
          const parent = node.parentElement;
          const style = getComputedStyle(parent);
          const box = parent.getBoundingClientRect();
          const inner = box.right - Number.parseFloat(style.paddingRight) - Number.parseFloat(style.borderRightWidth);
          flush = Math.abs(right - inner) <= 1;
          node = parent;
          right = box.right;
        }
        return { element: child, box: child.getBoundingClientRect(), left, right: flush ? last.box.right : null };
      })
      .filter(Boolean);
    const said = new Set();
    for (const a of edges)
      for (const b of edges) {
        // One under the other only.
        if (a === b || !(b.box.top >= a.box.bottom - 2)) continue;
        for (const [edge, what] of [
          ['left', 'left edges'],
          ['right', 'right edges'],
        ]) {
          if (a[edge] === null || b[edge] === null) continue;
          const gap = Math.abs(a[edge] - b[edge]);
          const key = `${edge}|${px(Math.min(a[edge], b[edge]))}|${px(Math.max(a[edge], b[edge]))}`;
          if (gap <= HALF || gap > 6 || said.has(key)) continue;
          said.add(key);
          add('column', column, `${what} ${px(gap)} px apart: ${describe(a.element)}, ${describe(b.element)}`);
        }
      }
  }

  // A row that wraps onto more lines (a card's head with its tools under its title) starts each line at one left
  // edge, the first thing seen on each, as a column does: nothing indents a wrapped line on purpose, so any difference
  // counts (up to 24 px; a row that centres or right-aligns its lines is not held to it).
  for (const row of document.querySelectorAll('body *')) {
    if (!isRow(row) || !seen(row) || row.closest(APART) || row.matches(CONTROL) || row.parentElement?.closest(CONTROL))
      continue;
    const style = getComputedStyle(row);
    if (style.flexWrap !== 'wrap' || !/^(normal|flex-start|start|left)$/.test(style.justifyContent)) continue;
    const items = [...row.children]
      .filter((child) => inFlow(child) && seen(child) && !child.matches(OFF_COLUMN))
      .map((child) => ({ element: child, box: child.getBoundingClientRect() }));
    // The first item of each line: the leftmost of the items sharing a line.
    const firsts = bands(items).map((line) => line.reduce((a, b) => (b.box.left < a.box.left ? b : a)));
    if (firsts.length < 2) continue;
    const starts = firsts
      .map((first) => {
        const leaves = leavesOf(first.element, !first.element.matches(ROWISH));
        return leaves.length
          ? { element: first.element, left: Math.min(...leaves.map((leaf) => leaf.box.left)) }
          : null;
      })
      .filter(Boolean);
    const lefts = starts.map((start) => start.left);
    const spread = Math.max(...lefts) - Math.min(...lefts);
    if (spread > HALF && spread <= 24)
      add(
        'column',
        row,
        `its wrapped lines start ${px(spread)} px apart: ${starts
          .map((start) => describe(start.element))
          .slice(0, 3)
          .join(', ')}`,
      );
  }

  // Words side by side on one line share a baseline: a name and its version, a title and its count, a label and its
  // value. Words inside a control or a label are centred in its box, and are not held to it.
  for (const row of document.querySelectorAll('body *')) {
    if (!isRow(row) || !seen(row) || row.closest(APART) || row.matches(CONTROL) || row.parentElement?.closest(CONTROL))
      continue;
    const words = [];
    for (const item of row.children) {
      if (!seen(item) || item.matches(`${CONTROL}, ${LABEL}, ${APART}`) || item.querySelector(CONTROL)) continue;
      const lines = linesOf(item);
      if (lines.length > 0) words.push({ element: item, box: lines[0], base: lines[0].base });
    }
    for (const line of bands(words)) {
      if (line.length < 2) continue;
      const bases = line.map((item) => item.base);
      if (Math.max(...bases) - Math.min(...bases) > HALF)
        add('baseline', row, `baselines ${px(Math.max(...bases) - Math.min(...bases))} px apart: ${names(line)}`);
    }
  }

  // Words that wrap keep more than a word or two on their last line: a dialog's text, a hint, a toast ("voice",
  // "없음", "is none" alone under a full line read as a slip). A paragraph is the box its words are laid out in (the
  // first one round them that is not inline), and its lines are the lines of its own words (a box inside it with words
  // of its own is a paragraph of its own). Not held to it: words cut short (a title held to two lines shows no last
  // line), an address (no spaces to break at), and a narrow box (a chart's label).
  const paragraphs = new Map();
  const paragraphOf = (element) => {
    let box = element;
    while (box.parentElement && getComputedStyle(box).display === 'inline') box = box.parentElement;
    return box;
  };
  for (const element of texts) {
    if (element.closest('.secret, .sr, svg')) continue;
    const box = paragraphOf(element);
    if (!paragraphs.has(box)) paragraphs.set(box, []);
    for (const node of element.childNodes)
      if (node.nodeType === 3 && node.textContent.trim()) paragraphs.get(box).push(node);
  }
  for (const [box, nodes] of paragraphs) {
    if (!seen(box) || box.scrollHeight > box.clientHeight + 2) continue;
    const rects = [];
    for (const node of nodes) {
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) if (rect.width >= 0.5 && rect.height >= 0.5) rects.push(rect);
    }
    // Its lines, top to bottom: the rects sharing half their height are one line.
    const lines = bands(rects.map((rect) => ({ box: rect }))).map((line) => ({
      top: Math.min(...line.map((item) => item.box.top)),
      width: Math.max(...line.map((item) => item.box.right)) - Math.min(...line.map((item) => item.box.left)),
    }));
    if (lines.length < 2) continue;
    lines.sort((a, b) => a.top - b.top);
    const longest = Math.max(...lines.map((line) => line.width));
    const last = lines.at(-1).width;
    if (longest >= 120 && last <= longest / 5)
      add('lone-word', box, `its last line ${px(last)} px wide under lines of ${px(longest)}`);
  }

  // A title (a page's, a card's, a dialog's, a section's) never breaks inside a word: each word of it on one line (the
  // statistics' Korean title, squeezed beside its range on a phone, broke into "통" over "계").
  for (const title of document.querySelectorAll('h1, h2, h3')) {
    if (!seen(title)) continue;
    const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const word of node.textContent.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        // The lines its letters stand on: one top per line.
        const tops = new Set(
          [...range.getClientRects()].filter((rect) => rect.width >= 0.5).map((rect) => Math.round(rect.top)),
        );
        if (tops.size > 1) add('broken', title, `"${word[0]}" breaks over ${tops.size} lines`);
      }
    }
  }

  // No line ends with the bracket or quotation mark that opens the next one's words ("Slow Trains (" over "Extended
  // Mix)", as Safari breaks a title where Korean is kept whole).
  for (const element of texts) {
    if (element.closest('.secret, .sr, svg') || !seen(element)) continue;
    for (const node of element.childNodes) {
      if (node.nodeType !== 3) continue;
      for (const mark of node.textContent.matchAll(/[([{“‘「『《〈【](?=\S)/g)) {
        const range = document.createRange();
        const top = (at) => {
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          return range.getClientRects()[0]?.top;
        };
        const [here, next] = [top(mark.index), top(mark.index + 1)];
        if (here !== undefined && next !== undefined && next - here > 4)
          add('broken', element, `a line ends with the "${mark[0]}" that opens the next`);
      }
    }
  }

  // Words held together in a box (dom.ts, held) are part of a line. Straight inside a row or a grid, the box and the words
  // beside it were items of their own: one sentence stood in three columns.
  for (const box of document.querySelectorAll('.held'))
    if (seen(box) && /flex|grid/.test(getComputedStyle(box.parentElement).display))
      add('broken', box.parentElement, 'its sentence is cut into the items of a row');

  // The space between things comes from one scale. Read as the stylesheet resolved it (the typed object model gives
  // "auto" as a word, where the plain computed style gives the room it took).
  // A 4 px grid up to 24 (with 2 and 6 for the tightest), an 8 px one beyond.
  const SCALE = [2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48, 56, 64, 72, 80, 88, 96];
  const offScale = new Map();
  // Every value seen, for the counts below.
  const used = { paddings: new Set(), gaps: new Set(), radii: new Set(), controls: new Set() };
  const lengthOf = (map, property) => {
    const value = map.get(property);
    return value instanceof CSSUnitValue && value.unit === 'px' ? value.value : null;
  };
  for (const element of document.querySelectorAll('body *')) {
    // The field's light is a picture scaled over the window, not a layout.
    if (element.closest('svg, .ambient') || !seen(element)) continue;
    const map = element.computedStyleMap();
    const style = getComputedStyle(element);
    const spaces = [];
    // The room a screen's notch, corners or home bar take (its safe-area insets) is the device's, not the design's.
    const device = (value) => Object.values(safe).some((inset) => inset > 0 && Math.abs(value - inset) < 0.05);
    // The one nudge off the scale, and only this one: a badge's and a face's words a pixel lower (padding-top: 1px).
    // The 11 px face's capitals stand half a pixel above the middle of its line, and their frames (18 px a badge, 24
    // and 20 px a face) put the 15 px line on a half pixel: drawn, the words stood a pixel high (style.css .badge).
    const nudged = element.matches('.badge, .avatar, .guild-icon');
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const padding = lengthOf(map, `padding-${side}`);
      if (padding && !device(padding) && !(nudged && side === 'top' && padding === 1)) {
        spaces.push(['padding', padding]);
        used.paddings.add(px(padding));
      }
      const margin = lengthOf(map, `margin-${side}`);
      // A key that takes its own width back (the heart after a title, which leaves the title its whole line) is its
      // size, not a space.
      const itself = margin !== null && Math.abs(margin + element.getBoundingClientRect().width) < 0.05;
      if (margin && !itself && !device(Math.abs(margin))) {
        spaces.push(['margin', Math.abs(margin)]);
        used.gaps.add(px(Math.abs(margin)));
      }
    }
    // A gap counts where it stands between two things.
    if (/flex|grid/.test(style.display) && [...element.children].filter(seen).length > 1)
      for (const property of ['row-gap', 'column-gap']) {
        const gap = lengthOf(map, property);
        if (gap) {
          spaces.push(['gap', gap]);
          used.gaps.add(px(gap));
        }
      }
    for (const [what, value] of spaces) {
      if (SCALE.some((step) => Math.abs(value - step) < 0.05)) continue;
      const key = px(value);
      if (!offScale.has(key)) offScale.set(key, []);
      const places = offScale.get(key);
      const place = `${what} of ${describe(element).split(' ')[0]}`;
      if (!places.includes(place)) places.push(place);
    }
    // Corners of what draws a box: a corner as round as the box is "round", whatever its number.
    if (drawsBox(element)) {
      const box = element.getBoundingClientRect();
      const radius = Number.parseFloat(style.borderTopLeftRadius) || 0;
      used.radii.add(radius >= Math.min(box.width, box.height) / 2 - 0.5 ? 'round' : px(radius));
    }
  }
  for (const [value, places] of offScale)
    add(
      'spacing',
      document.body,
      `${value} px off the scale: ${places.slice(0, 4).join(', ')}${places.length > 4 ? ` and ${places.length - 4} more` : ''}`,
    );
  // ---- one main key -------------------------------------------------------------------------------------------------
  // Those a pointer reaches: what stands under a layer's shade is not to be pressed now.
  const mains = [
    ...document.querySelectorAll(
      '.key.primary, .listen .key[data-act="listen"]:not(.plain):not([aria-pressed="true"])',
    ),
  ].filter((key) => {
    if (!seen(key) || key.matches(':disabled')) return false;
    const box = key.getBoundingClientRect();
    const over = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return over !== null && key.contains(over);
  });
  if (mains.length > 1)
    add(
      'mains',
      mains[1],
      `also ${mains
        .filter((_, at) => at !== 1)
        .map(describe)
        .join(', ')}`,
    );

  // The heights of the controls a person sees (one inside another is part of it).
  // A field of many lines (a list to paste) is as tall as what it holds, not a control of a row's height.
  for (const control of document.querySelectorAll(CONTROL))
    if (seen(control) && !control.parentElement?.closest(CONTROL) && !control.matches(`${APART}, textarea`))
      used.controls.add(px(control.getBoundingClientRect().height));
  const sorted = (set) => [...set].sort((a, b) => (Number.parseFloat(a) || 0) - (Number.parseFloat(b) || 0));
  const distinct = {
    // The sizes of words a person sees (a heading kept for screen readers alone is a pixel wide).
    fonts: sorted(
      new Set(
        texts
          .filter((element) => !element.closest('.sr'))
          .map((element) => px(Number.parseFloat(getComputedStyle(element).fontSize))),
      ),
    ),
    controls: sorted(used.controls),
    radii: sorted(used.radii),
    paddings: sorted(used.paddings),
    gaps: sorted(used.gaps),
  };

  return { findings, sizes: Object.fromEntries([...sizes.entries()].sort((a, b) => b[1] - a[1])), distinct };
};
