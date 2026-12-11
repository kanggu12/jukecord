/**
 * The player screen's voice card: the channel the bot is in, who listens there and in browsers, and the sound.
 */

import { SOUND_PRESETS } from '../../../src/core/sound.ts';
import { api } from '../api.ts';
import { fill, h, icon, refill, setOff } from '../dom.ts';
import { playerReady } from '../ready.ts';
import { mayControl, state, t, update, watch } from '../state.ts';
import { fadeEdges } from '../ui/fade.ts';
import { menuDialog } from '../ui/layers.ts';
import { inviteDialog, mayInvite } from './invite.ts';
import { act, guild, listenerFace, setShown } from './player.ts';

/** The voice channel: where the bot is, the channels it could join, and who listens in browsers. */
export function voiceCard(): HTMLElement {
  const pill = h('span', { class: 'pill tone-idle' });
  const where = h('div', { class: 'where' });
  const leave = h('button', { class: 'key sm', type: 'button' });
  // With no bot, the host's way to one: the settings page's bot setup, opened (its words the Discord tile's key's).
  const setUp = h(
    'a',
    { class: 'key sm', href: '/settings?change=discord', 'data-route': 'settings', 'data-act': 'bot-set-up' },
    icon('bot'),
    h('span', null),
  );
  const top = h('div', { class: 'voice-now' }, icon('radio'), where, leave, setUp);
  const channels = h('ul', { class: 'channels scroll' });
  // A server's many channels fade out at an edge with more beyond it, as every list that scrolls.
  fadeEdges(channels);
  const listening = h('div', { class: 'listeners' });
  // Beside the people listening: inviting more of them (a listening link, or for the host a friend's login link).
  const invite = h(
    'button',
    { class: 'key sm', type: 'button', 'data-act': 'invite', 'aria-haspopup': 'dialog' },
    icon('user-plus'),
    h('span', { class: 'label' }),
  );
  invite.onclick = () => inviteDialog();
  // The voice channel's sound on one row, so the card grows by no more than a row: its icon, as every row of the card
  // starts with one (its words in their column), its volume (with a bot only), and its preset, which browsers listening
  // apply too, on a key that opens the presets (named in short on the key, in whole in its title and for screen
  // readers).
  const volume = h('input', { type: 'range', min: '0', max: '200', step: '5' });
  const volumeLevel = h('span', { class: 'num level' });
  const volumePart = h('label', { class: 'volume-part' }, volume, volumeLevel);
  // Without the volume (browser-only has none; a login that may not change the music has no slider to move), the row
  // says what it is about instead.
  const soundWord = h('span', { class: 'sound-word' });
  const presetKey = h('button', { class: 'key sm', type: 'button', 'aria-haspopup': 'dialog', 'data-act': 'sound' });
  // For a login that may not change it, the preset in words where the key would be: what plays, not a key to press.
  const presetWords = h('span', { class: 'preset-words' });
  const soundBox = h('div', { class: 'sound' }, icon('volume-2'), volumePart, soundWord, presetKey, presetWords);
  const card = h(
    'section',
    { class: 'card', 'aria-labelledby': 'voice-h' },
    h('div', { class: 'card-head' }, h('h2', { id: 'voice-h' }), pill),
    top,
    channels,
    soundBox,
    listening,
  );
  // While the volume is held (dragged, or moved by the keyboard), the slider is not moved back by the live updates.
  let held = false;

  const draw = () => {
    const words = t();
    const voice = state.voice;
    const browserOnly = state.status?.mode === 'browser-only';
    // Named for what it holds: the voice channel where there is a bot; without one, where the music plays (browsers),
    // its sound and who listens ("Voice channel" stood over "No Discord bot here").
    (card.querySelector('#voice-h') as HTMLElement).textContent = browserOnly ? words.listeningTogether : words.voice;
    const current = voice?.current ?? null;
    pill.className = `pill ${current ? 'tone-play' : 'tone-idle'}`;
    top.classList.toggle('joined', Boolean(current) && !browserOnly);
    // The box under the title says where the bot is (or that it is in no channel): a pill saying it too was the
    // same words twice. Browser-only is said once, in the top bar; here the card explains it.
    pill.hidden = true;
    fill(pill, h('span', { class: 'dot' }), current ? words.inVoice : words.notInVoice);
    // Setting up a bot is the host's alone (jukecord's own settings).
    setUp.hidden = !browserOnly || state.me?.kind !== 'host';
    // Its token saved, what is left is the restart.
    (setUp.lastElementChild as HTMLElement).textContent = state.botWaits ? words.restartNow : words.keyBotSetUp;
    top.classList.toggle('waits', browserOnly && state.botWaits);
    if (browserOnly) {
      fill(where, h('span', { class: 'muted' }, state.botWaits ? words.botWaits : words.noBot));
      leave.hidden = true;
      channels.hidden = true;
    } else {
      const people = voice?.channels.find((channel) => channel.id === current?.channelId)?.people;
      fill(
        where,
        // An empty name: the bot is in a channel this person cannot see in Discord.
        current ? h('b', null, current.name || words.hiddenChannel) : h('span', { class: 'muted' }, words.notInVoice),
        current && people !== undefined ? h('span', { class: 'faint' }, ` · ${words.people(people)}`) : null,
      );
      refill(leave, words.leave, icon('log-out'), words.leave);
      const control = mayControl();
      // The channels' Join keys, as Leave, only for whoever may move the bot (a login that may only look had them dim).
      // The channel the bot is in is the box's, not the list's (it showed twice).
      const list = (voice?.channels ?? []).filter((channel) => channel.id !== current?.channelId);
      // Rebuilt only when a channel, its people, the bot's place or the rights change: a listener coming or going
      // must not take the Join key from under the pointer.
      const sign = JSON.stringify([list, current?.channelId ?? null, control, state.lang]);
      // In the only channel there is: nothing more to list.
      channels.hidden = list.length === 0 && current !== null;
      // The channel whose Join the keyboard is on, to give it back once the list is drawn again (people come and go).
      const joining = channels.contains(document.activeElement)
        ? document.activeElement?.closest<HTMLElement>('[data-id]')?.dataset.id
        : undefined;
      const byKeyboard = document.activeElement?.matches(':focus-visible') ?? false;
      if (list.length === 0) {
        refill(channels, sign, h('li', { class: 'empty' }, words.noChannels));
      } else {
        refill(
          channels,
          sign,
          ...list.map((channel) => {
            const here = channel.id === current?.channelId;
            const join = h('button', { class: 'key sm', type: 'button' }, words.join);
            // Off while there is no state or the connection is away (drawReady turns it on in place).
            join.disabled = !playerReady(state.player, state.live);
            join.onclick = () =>
              void act(join, async () => {
                const id = guild();
                const voice = await api.join(id, channel.id);
                // The answer for a server no longer shown is dropped.
                if (state.guild?.id === id) update({ voice });
              });
            return h(
              'li',
              { class: `channel ${here ? 'current' : ''}`.trim(), dataset: { id: channel.id } },
              icon('volume-2'),
              // One line, cut short when long, its whole name the title (style.css).
              h('span', { class: 'name', title: channel.name, 'data-clip': 'ok' }, channel.name),
              h('span', { class: 'faint num' }, words.people(channel.people)),
              here ? h('span', { class: 'badge tone-play' }, words.botHere) : control ? join : null,
            );
          }),
        );
      }
      // Leave is there while the bot is in a channel: gone once it left, the keyboard goes on to the channels' first
      // Join; and from a Join whose channel the bot is in now, to Leave. Only the keyboard: after a press of the mouse,
      // Space pauses the music from anywhere on the page, and with the focus handed on it made the bot leave again.
      const leaving = leave.matches(':focus-visible');
      setShown(
        leave,
        Boolean(current) && control,
        ...(leaving ? [channels.querySelector<HTMLElement>('.key'), invite] : []),
      );
      if (joining !== undefined && !channels.contains(document.activeElement)) {
        const again = channels.querySelector<HTMLElement>(`[data-id="${CSS.escape(joining)}"] .key`);
        const next = again ?? (byKeyboard ? (leave.hidden ? invite : leave) : null);
        next?.focus({ preventScroll: true });
      }
    }
    // The voice channel's sound. The volume is the voice channel's alone (browser-only has none), and its slider and
    // the presets' key are for whoever may change the music; anyone else reads the preset in words (the sound, which
    // they hear), with no slider or key to press (both were dim).
    const sound = state.sound;
    const control = mayControl();
    const sliding = control && !browserOnly;
    volumePart.hidden = !sliding;
    soundWord.hidden = sliding;
    soundWord.textContent = words.soundName;
    volume.setAttribute('aria-label', words.voiceVolume);
    volume.title = words.voiceVolume;
    if (!held) volume.value = String(sound.volume);
    volumeLevel.textContent = `${held ? volume.value : sound.volume}%`;
    refill(
      presetKey,
      `${sound.preset}|${state.lang}`,
      icon('audio-lines'),
      words.presetsShort[sound.preset] ?? sound.preset,
      icon('chevron-down'),
    );
    // The key's short word in whole, with what it is for: to a screen reader and on hover.
    const presetLabel = `${words.soundName}: ${words.presets[sound.preset] ?? sound.preset}`;
    presetKey.setAttribute('aria-label', presetLabel);
    presetKey.title = presetLabel;
    setShown(presetKey, control);
    presetWords.hidden = control;
    presetWords.textContent = words.presets[sound.preset] ?? sound.preset;
    drawListening();
    drawReady();
  };
  // Every key of the card acts on the player or asks jukecord: off until the player's state has come (the sound and
  // the volume it shows are not known before it), and while the connection is away. Turned on or off in place, never by
  // drawing the card again (its faces would load their pictures again at every player snapshot).
  const drawReady = () => {
    const ready = playerReady(state.player, state.live);
    // The bot's setup is a link: without its address it is no link, and its look says it is off (style.css).
    if (ready) {
      setUp.setAttribute('href', '/settings?change=discord');
      setUp.dataset.route = 'settings';
      setUp.removeAttribute('aria-disabled');
      delete setUp.dataset.held;
    } else if (setUp === document.activeElement || setUp.dataset.held !== undefined) {
      // With the keyboard on it, it stays a link, which keeps the focus, and does nothing meanwhile (dom.ts holdWhile).
      setUp.dataset.held = '';
      setUp.setAttribute('aria-disabled', 'true');
    } else {
      setUp.removeAttribute('href');
      delete setUp.dataset.route;
      setUp.setAttribute('aria-disabled', 'true');
    }
    setOff(presetKey, !ready);
    setOff(leave, !ready);
    setOff(invite, !ready);
    setOff(volume, !ready);
    for (const join of channels.querySelectorAll<HTMLButtonElement>('.key')) setOff(join, !ready);
  };
  // Who listens in browsers: the words, as many faces as the row holds with Invite at its end (six at most), and how
  // many listen, in words, as the channels above say theirs ("3 people": faces alone, with no count, said nothing of
  // how many, and "+2" counted only the ones beyond the faces). Five faces and "+1" beside the words sent Invite onto
  // a line of its own at 1440 px.
  let fittedWidth = -1;
  // The row's words as drawn last, and whether Invite stands on their line (its top above their foot: a wrapped
  // Invite starts under the line).
  let label = h('span', { class: 'grow' });
  const together = () => invite.getBoundingClientRect().top < label.getBoundingClientRect().bottom;
  const drawListening = () => {
    const words = t();
    const people = state.listeners.people;
    (invite.querySelector('.label') as HTMLElement).textContent = words.invite;
    invite.title = words.inviteToListen;
    const most = Math.min(6, people.length);
    // The faces made once, so fitting moves them rather than making them (and their pictures) again.
    const faces = people.slice(0, most).map((person) => listenerFace(person));
    // The row with as many faces, and its whole words or its short ones ("In browsers", the whole ones its title).
    const row = (shown: number, short = false) => {
      label = h(
        'span',
        { class: 'grow', title: short ? words.listeningHere : null },
        short ? words.listeningShort : words.listeningHere,
      );
      // Invite stays on the page while what is before it is drawn again: taken off and put back, it dropped the
      // keyboard's focus each time someone came or went.
      for (const part of [...listening.childNodes]) if (part !== invite || !mayInvite()) part.remove();
      if (mayInvite() && invite.parentNode !== listening) listening.append(invite);
      const before = [
        icon('headphones'),
        label,
        ...(shown > 0 ? [h('span', { class: 'faces' }, ...faces.slice(0, shown))] : []),
        // Faces say who; the count says how many, all of them (nobody, with no face).
        h(
          'span',
          { class: 'faint num' },
          state.listeners.count > 0 ? words.people(state.listeners.count) : words.nobody,
        ),
      ];
      listening.prepend(...before);
    };
    row(most);
    fittedWidth = listening.clientWidth;
    // Nothing to give up (no Invite), or not laid out (a hidden card): as drawn.
    if (!mayInvite() || fittedWidth === 0 || together()) return;
    // The most faces that stand beside Invite, each person's colour: with the whole words, else with the short ones
    // (in English the count's words left a 1024 px window's column no room for a face, and 1440 px two of five); a
    // face is given up only where the short words leave it no room either.
    for (let shown = most; shown >= 1; shown -= 1) {
      for (const short of shown === most ? [true] : [false, true]) {
        row(shown, short);
        if (together()) return;
      }
    }
    // No face beside it: the count alone, with the short words.
    row(0, true);
    if (together()) return;
    // Not even the count beside it (a narrow column): every face on the first line, and Invite under them as before.
    row(most);
  };
  // Fitted again in the next frame (never inside the observer's own call, whose sizes it would change) when the row
  // has another width (the window), or when Invite went under the words since the fit with faces to give up (a font
  // came in after it and widened them). A fit that holds changes nothing, so this does not go round.
  let refit = 0;
  const fitSoon = () => {
    if (refit) return;
    refit = window.requestAnimationFrame(() => {
      refit = 0;
      const wrapped = mayInvite() && listening.contains(invite) && !together();
      if (listening.clientWidth !== fittedWidth || (wrapped && listening.querySelectorAll('.faces > *').length > 0))
        drawListening();
    });
  };
  new ResizeObserver(fitSoon).observe(listening);
  // Any of the panel's fonts coming in (a weight or a part of the alphabet first used by the faces or the count) takes
  // another width than the row was fitted with: fitted again, with more faces too if they fit now.
  document.fonts.addEventListener('loadingdone', () => drawListening());
  leave.onclick = () =>
    void act(leave, async () => {
      const id = guild();
      const voice = await api.leave(id);
      if (state.guild?.id === id) update({ voice });
    });
  // The volume says its number as it moves, and is sent when it is let go (or at each step of the keyboard).
  volume.onpointerdown = () => {
    held = true;
  };
  volume.oninput = () => {
    held = true;
    volumeLevel.textContent = `${volume.value}%`;
  };
  volume.onchange = () => {
    const id = guild();
    void act(null, async () => {
      const sound = await api.volume(id, Number(volume.value));
      if (state.guild?.id === id) update({ sound });
    }).finally(() => {
      held = false;
      draw();
    });
  };
  // Let go without a change (a click on the value it had): the live value shows again.
  volume.onblur = () => {
    held = false;
    draw();
  };
  presetKey.onclick = () => soundDialog();
  watch(['voice', 'listeners', 'lang', 'status', 'guild', 'me', 'sound', 'botWaits'], draw);
  watch(['player', 'live'], drawReady);
  draw();
  return card;
}

// The voice channel's presets, each with what it does: choosing one applies it in voice and in the browsers listening.
function soundDialog(): void {
  const words = t();
  const box = h('div', { class: 'menu-list' });
  const dialog = menuDialog(
    words.soundName,
    h(
      'div',
      null,
      // Who hears it: with no bot there is no voice channel to speak of.
      h(
        'p',
        { class: 'faint dialog-note' },
        state.status?.mode === 'browser-only' ? words.soundHintBrowsers : words.soundHint,
      ),
      box,
    ),
  );
  fill(
    box,
    ...SOUND_PRESETS.map((preset) => {
      const button = h(
        'button',
        {
          class: 'choice',
          type: 'button',
          'aria-pressed': String(state.sound.preset === preset),
          dataset: { preset },
        },
        h(
          'span',
          { class: 'grow' },
          h('span', null, words.presets[preset] ?? preset),
          h('span', { class: 'faint hint' }, words.presetHints[preset] ?? ''),
        ),
        icon('check', 'check'),
      );
      button.onclick = () => {
        dialog.close();
        const id = guild();
        void act(null, async () => {
          const sound = await api.sound(id, preset);
          if (state.guild?.id === id) update({ sound });
        });
      };
      return button;
    }),
  );
}
