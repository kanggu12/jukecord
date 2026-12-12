/**
 * The database's move, in the settings page's sheet (views/settings-sheet.ts), in four steps: the kind of database
 * (a big choice for each), its address and its password, each a field with its name over it, tried before going on,
 * the copy with its progress (jukecord plays on meanwhile; it can be stopped and copied again), and the switch, which
 * restarts jukecord on the new database. Closing the sheet leaves a copy as it is: the tile's key goes on with it.
 */
import { api, type DatabaseTest, type HostSettingsView, type MoveState } from '../api.ts';
import { fill, h, held, icon } from '../dom.ts';
import { wholeEnd } from '../i18n.ts';
import type { IconName } from '../icons.ts';
import { composing } from '../ready.ts';
import { t } from '../state.ts';
import { foundText, messageOf, toast } from '../ui/layers.ts';
import { copyLine } from './settings-copy.ts';
import { type AreaSheet, addressField, footKey } from './settings-sheet.ts';

// The kinds of database a move can go to, each with the address it is written as (the password in a field of its own)
// and the word its description starts with (describeAddress: "SQLite (...)", "PostgreSQL (...)", "MariaDB (...)").
const KINDS = [
  { kind: 'sqlite', example: 'sqlite:jukecord-new.db', said: /^SQLite\b/ },
  { kind: 'postgres', example: 'postgres://jukecord@database:5432/jukecord', said: /^PostgreSQL\b/ },
  { kind: 'mysql', example: 'mysql://jukecord@database:3306/jukecord', said: /^(MySQL|MariaDB)\b/ },
] as const;
type Kind = (typeof KINDS)[number]['kind'];

/**
 * Waits for jukecord to answer again after a restart asked for at `asked` (a start after it): true once it has, false
 * after two minutes or once `still` says the page that waits is gone.
 */
export async function waitForRestart(asked: number, still: () => boolean): Promise<boolean> {
  for (let tries = 0; tries < 120 && still(); tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      // Up for less time than has passed since the restart was asked for: a new start.
      const status = await api.status();
      if (status.uptimeMs < Date.now() - asked) return true;
    } catch {
      // Not answering yet: it is stopping, or starting again.
    }
  }
  return false;
}

/** What the move needs of the page: the sheet's head, a way back to the details, and what to do once it ends. */
export interface MoveOptions {
  readonly icon: IconName;
  readonly title: string;
  /** Back from the first step to the details (null: the first step's left key cancels, out of the sheet). */
  readonly back: (() => void) | null;
  /** Runs when the sheet closes, the switch is done, or the move is dropped (the page reads the settings again). */
  readonly finished: () => void;
}

/**
 * The move in the sheet. `ca` gives the authorities the page has not saved yet, which the test of an address trusts
 * too (none from the page now: the database's own test step takes the address alone).
 */
export function moveFlow(box: AreaSheet, view: HostSettingsView, options: MoveOptions): void {
  const words = t();
  // What the pages share: the kind chosen, the address typed and its test, whether to empty a database with data, the
  // copy's state as last read, and whether the sheet is gone (its polling stops then).
  let move: MoveState | null = view.move.state;
  // A move come back to (Continue the move) brings its kind and whether it empties the target from jukecord's own
  // state: the address step it may lead to again is that kind's (its example, no password for a SQLite file). Its
  // address and password are not in it: they are asked for again.
  let kind: Kind | null = KINDS.find((option) => option.kind === move?.kind)?.kind ?? null;
  let address = '';
  let password = '';
  let tested: { url: string; password: string; result: DatabaseTest } | null = null;
  let replace = move?.replace ?? false;
  // A copy stopped from here: its page says so, with a key to copy again.
  let stoppedCopy = false;
  const shown = view.settings.find((setting) => setting.name === 'JUKECORD_DATABASE_URL')?.shown ?? '';
  const current = foundText(shown);
  // The kind of the database in use: SQLite's file is not moved into another (the data folder's is the only one a
  // move offers); a server of the same kind is another server, which can be.
  const inUse = KINDS.find((option) => option.said.test(shown))?.kind ?? null;
  // What starts jukecord again on the new database; nothing does where jukecord runs by hand (the restart's refusal),
  // which no sentence names ("none starts it again").
  const refused = view.restart.refusal;
  const who = words.supervisors[view.restart.supervisor] ?? '';
  // Typed and not used yet: an address (and its password) before the copy starts. A copy under way is no change
  // to lose: it goes on, and the tile's key comes back to it. Nothing of it is kept for a reload (settings-draft.ts):
  // the address may carry a password, and the password is one.
  box.changes = () => (move === null && (address.trim() !== '' || password !== '') ? 1 : 0);
  // The head and its four steps, the one shown marked.
  const head = (step: number) => box.head(options.icon, options.title, words.moveSteps, step - 1);
  // The key back a step (from the first: the details, or out of the sheet).
  const backKey = (to: (() => void) | null): HTMLButtonElement => {
    const key = footKey(to === null && options.back === null ? words.cancel : words.wizardBack);
    key.onclick = () => {
      if (to) to();
      else if (options.back) {
        // Back to the details asks first, as every change does, when an address is typed (it was dropped without a
        // word).
        const back = options.back;
        void (async () => {
          if (box.changes() > 0 && !(await box.confirm())) return;
          back();
        })();
      } else void box.leave();
    };
    return key;
  };

  // Where nothing would start jukecord again (it runs by hand, as in a terminal), the move cannot end here: the sheet
  // says so before anything is copied, with the way it is done by hand, and offers no kind to choose (every row was
  // copied before the last step said it could not switch). Its steps are the host's, so no step bar stands over them:
  // the whole command as it is typed here (the database in use filled in, the new one to write), then the address
  // jukecord starts on. ("jukecord db copy" alone failed as written: copy takes the database to copy from.) Running
  // by hand is a way of running jukecord like any other, so the page says it in the second ink as the other pages' notes
  // are (a red alert over it read as something gone wrong).
  const byHand = () => {
    box.head(options.icon, options.title, null, 0);
    // As the server says it; a server that does not say it gets the bare word and the database configured.
    const way = view.byHand ?? { command: 'jukecord', database: 'configured' };
    box.show(
      h('p', { class: 'set-note' }, h('span', null, words.moveByHandWhy)),
      h(
        'ol',
        { class: 'set-by-hand' },
        h(
          'li',
          null,
          words.moveByHandCopy,
          // The command on a line of its own, whole (it wraps where the sheet is narrow, never cut short), with its
          // Copy key beside it: it is pasted into a terminal as it is, the new address written over its place.
          copyLine(`${way.command} db copy ${way.database} ${words.moveByHandAddress}`, 'copy-command'),
        ),
        h('li', null, words.moveByHandSet),
      ),
    );
    // Its key leaves: Close where it was opened from the tile (nothing was begun here to cancel), Back where it was
    // opened from the details.
    const leave = options.back ? backKey(null) : footKey(words.close, false, 'close');
    if (!options.back) leave.onclick = () => void box.leave();
    box.keys(leave, null);
  };

  // Step 1: which kind of database, a big choice each, the kind in use said on its own.
  const chooseKind = () => {
    if (refused !== null) {
      byHand();
      return;
    }
    head(1);
    const list = h('div', { class: 'set-choices', role: 'radiogroup', 'aria-label': words.moveKind });
    const next = footKey(words.wizardNext, true, 'next');
    next.disabled = kind === null;
    next.onclick = () => enterAddress();
    for (const option of KINDS) {
      const [name, hint] =
        option.kind === 'sqlite'
          ? [words.moveSqlite, words.moveSqliteHint]
          : option.kind === 'postgres'
            ? [words.movePostgres, words.movePostgresHint]
            : [words.moveMysql, words.moveMysqlHint];
      const used = option.kind === inUse;
      const choice = h(
        'button',
        { class: 'set-choice', type: 'button', role: 'radio', 'aria-checked': String(kind === option.kind) },
        h(
          'span',
          { class: 'set-choice-text' },
          h('span', { class: 'set-choice-name' }, name),
          h('span', { class: 'set-choice-hint' }, hint),
        ),
        // The kind in use says so, as a lamp and its word.
        used
          ? h('span', { class: 'pill set-choice-state tone-play' }, h('span', { class: 'dot' }), words.moveInUse)
          : null,
        h('span', { class: 'set-choice-check', 'aria-hidden': 'true' }, icon('check', 'set-check-icon')),
      );
      // The data folder's SQLite file is the one in use: no other SQLite file to move to.
      if (used && option.kind === 'sqlite') {
        choice.disabled = true;
        choice.setAttribute('aria-disabled', 'true');
      }
      choice.onclick = () => {
        // Another kind: the address typed for the last one is not this one's.
        if (kind !== option.kind) {
          address = '';
          tested = null;
        }
        kind = option.kind;
        for (const other of list.children) other.setAttribute('aria-checked', String(other === choice));
        next.disabled = false;
      };
      list.append(choice);
    }
    box.show(
      h('h3', { class: 'set-question' }, words.moveKind),
      h('p', { class: 'set-note' }, words.moveFrom(current)),
      list,
    );
    box.keys(backKey(null), next);
    (
      list.querySelector<HTMLElement>('[aria-checked="true"]') ??
      list.querySelector<HTMLElement>('.set-choice:not(:disabled)')
    )?.focus({
      preventScroll: true,
    });
  };

  // Step 2: its address, and a server's password in a field of its own (never in the address that is shown), each
  // with its name over it, tried before going on.
  const enterAddress = () => {
    head(2);
    const example = KINDS.find((option) => option.kind === kind)?.example ?? '';
    // The address in a field whose words wrap: a server's is long, and is read whole at every width.
    const { box: addressBox, input } = addressField({ id: 'move-address', placeholder: example });
    input.value = address;
    const secret = h('input', {
      type: 'password',
      id: 'move-password',
      autocomplete: 'off',
      value: password,
    });
    const test = h('button', { class: 'key', type: 'button', dataset: { key: 'move-test' } }, words.setTest);
    const found = h('div', { class: 'set-move-found', 'aria-live': 'polite' });
    const next = footKey(words.wizardNext, true, 'next');
    // The address and password tried last are the ones in the fields.
    const same = () => tested !== null && tested.url === input.value.trim() && tested.password === secret.value;
    // On only for the address that was tried and found usable, a database with data only once emptying is chosen.
    const ready = () => {
      const usable = same() && Boolean(tested?.result.ok);
      next.disabled = !usable || ((tested?.result.rows ?? 0) > 0 && !replace);
    };
    const drawFound = () => {
      if (!tested || !same()) {
        // Its state (the screen says what is, not how to use it): Next waits for the test.
        fill(found, h('p', { class: 'set-note' }, words.moveTestFirst));
        return;
      }
      const result = tested.result;
      if (!result.ok) {
        fill(
          found,
          h(
            'p',
            { class: 'set-verdict tone-bad' },
            icon('circle-alert'),
            h('span', null, held(wholeEnd(foundText(result.problem ?? '')))),
          ),
        );
        return;
      }
      // What answered, and what it holds: nothing, a new file, or jukecord's rows (then whether to empty it).
      const facts = [result.server, result.roundTripMs === null ? null : `${result.roundTripMs} ms`].filter(Boolean);
      const holds = result.newFile
        ? words.moveNewFile
        : (result.rows ?? 0) > 0
          ? words.moveHolds(result.rows ?? 0)
          : words.moveEmpty;
      const toggle = h('button', {
        class: 'switch',
        type: 'button',
        role: 'switch',
        id: 'move-replace',
        'aria-checked': String(replace),
      });
      toggle.onclick = () => {
        replace = !replace;
        toggle.setAttribute('aria-checked', String(replace));
        ready();
      };
      fill(
        found,
        h(
          'p',
          { class: 'set-verdict tone-play' },
          icon('circle-check'),
          h(
            'span',
            null,
            held(wholeEnd(`${foundText(result.where)}${facts.length > 0 ? ` · ${facts.join(', ')}` : ''}`)),
          ),
        ),
        h('p', { class: 'set-note' }, holds),
        (result.rows ?? 0) > 0
          ? h(
              'div',
              { class: 'set-field' },
              h(
                'div',
                { class: 'set-field-line inline' },
                h('label', { class: 'set-field-name', for: 'move-replace' }, words.moveReplace),
                toggle,
              ),
              h('p', { class: 'set-field-help' }, words.moveReplaceHint),
            )
          : null,
      );
    };
    input.oninput = () => {
      address = input.value;
      drawFound();
      ready();
    };
    secret.oninput = () => {
      password = secret.value;
      drawFound();
      ready();
    };
    for (const field of [input, secret]) {
      field.onkeydown = (event) => {
        // Enter tries the address (the step's own Next stays a key to press once the test says so).
        if (event.key !== 'Enter' || composing(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (next.disabled) test.click();
        else next.click();
      };
    }
    test.onclick = async () => {
      const url = input.value.trim();
      if (!url) {
        input.focus();
        return;
      }
      test.disabled = true;
      fill(test, icon('loader-circle', 'spin'), words.setTesting);
      try {
        const given = secret.value;
        tested = {
          url,
          password: given,
          result: await api['settings-test-database'](url, undefined, given || undefined),
        };
        replace = false;
      } catch (error) {
        tested = null;
        fill(
          found,
          h(
            'p',
            { class: 'set-verdict tone-bad' },
            icon('circle-alert'),
            h('span', null, held(wholeEnd(messageOf(error)))),
          ),
        );
        return;
      } finally {
        test.disabled = false;
        fill(test, words.setTest);
      }
      drawFound();
      ready();
    };
    next.onclick = () => void startCopy();
    // Each field with its name over it, across the sheet (the address is long); a SQLite file has no password.
    box.show(
      h(
        'div',
        { class: 'set-fields' },
        h(
          'div',
          { class: 'set-field' },
          h('label', { class: 'set-field-name', for: 'move-address' }, words.moveAddressLabel),
          addressBox,
        ),
        kind === 'sqlite'
          ? null
          : h(
              'div',
              { class: 'set-field' },
              h('label', { class: 'set-field-name', for: 'move-password' }, words.movePassword),
              h('span', { class: 'field set-input' }, secret),
            ),
        h('div', { class: 'set-inline end' }, test),
      ),
      found,
    );
    box.keys(
      backKey(() => chooseKind()),
      next,
    );
    drawFound();
    ready();
    input.focus({ preventScroll: true });
  };

  // Step 3: the copy, started here or under way already.
  const startCopy = async () => {
    try {
      move = await api['database-move'](
        tested?.url ?? address.trim(),
        replace,
        (tested?.password ?? password) || undefined,
      );
    } catch (error) {
      // Said at the top of the page, as every problem of the sheet is (one at a time: a new one takes the last's place).
      box.page.querySelector('.set-sheet-error')?.remove();
      box.page.prepend(
        h(
          'div',
          { class: 'set-sheet-error', role: 'alert' },
          h('p', { class: 'set-problem' }, icon('circle-alert'), h('span', null, held(wholeEnd(messageOf(error))))),
        ),
      );
      return;
    }
    stoppedCopy = false;
    copying();
  };
  const copying = () => {
    head(3);
    const meter = h('div', {
      class: 'copy-meter',
      role: 'progressbar',
      'aria-label': words.moveCopy,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
    });
    const fillBar = h('div', { class: 'copy-meter-fill' });
    meter.append(fillBar);
    const line = h('p', { class: 'set-progress-line' });
    // The keys by the copy's state: Stop alone while it runs; Back with Next once it is done, with Copy again once it
    // failed or was stopped.
    const next = footKey(words.wizardNext, true, 'next');
    next.onclick = () => switching();
    const again = footKey(words.moveCopyAgain, true, 'copy-again');
    // Again with the address this sheet tried; a move come back to has none here (its password is jukecord's alone):
    // the address step first, its kind chosen, where the copy starts once the address is tried.
    again.onclick = () => (tested ? void startCopy() : enterAddress());
    const stop = h('button', { class: 'key', type: 'button' }, icon('circle-stop'), words.moveStop);
    const back = backKey(() => enterAddress());
    const stopCopy = async () => {
      stop.disabled = true;
      let stopped = true;
      try {
        // `stopped` false: no copy was under way any more (it ended meanwhile); absent before 0.5.0, a stop.
        stopped = (await api['database-move-cancel']()).stopped !== false;
      } catch (error) {
        stop.disabled = false;
        fill(line, icon('circle-alert'), h('span', null, held(wholeEnd(messageOf(error)))));
        return;
      }
      if (!stopped) {
        // The copy ended before the stop reached it: its own end is said (copied, or failed), not a stop.
        try {
          move = (await api['database-move-status']()).state;
        } catch {
          // Not read this once: the page's next reading of it says it.
        }
        stop.disabled = false;
        drawState();
        return;
      }
      // Said on the page itself, plainly, with the key to copy again.
      move = null;
      stoppedCopy = true;
      drawState();
    };
    stop.onclick = () => void stopCopy();
    // The keys put in place when the copy's state changes, not at every reading of it (a key drawn anew under the
    // pointer twice a second could not be pressed).
    let keysOf = '';
    const setKeys = (state: string, left: HTMLButtonElement | null, main: HTMLButtonElement | null) => {
      if (keysOf === state) return;
      keysOf = state;
      box.keys(left, main);
    };
    // A copy that failed, or that is done and not switched to: the key that drops the move, so a host who will not
    // switch has a way out (the tile said "Moving" until jukecord restarted). jukecord forgets the move, the database
    // it copied to keeps what it holds, and the sheet goes back to its first step.
    const drop = h(
      'button',
      { class: 'key quiet', type: 'button', dataset: { key: 'move-cancel' } },
      icon('circle-minus'),
      words.moveDrop,
    );
    const dropRow = h('div', { class: 'set-turn-row' }, drop);
    drop.onclick = async () => {
      drop.disabled = true;
      try {
        await api['database-move-cancel']();
      } catch (error) {
        drop.disabled = false;
        fill(line, icon('circle-alert'), h('span', null, held(wholeEnd(messageOf(error)))));
        return;
      }
      // Forgotten here too: the first step as a move never begun, nothing chosen or typed (the dropped move's kind
      // stayed chosen, as if it went on).
      move = null;
      kind = null;
      address = '';
      password = '';
      tested = null;
      replace = false;
      // The tiles behind the sheet read the settings again: the database's said the copy had failed until the sheet
      // was closed.
      options.finished();
      chooseKind();
    };
    const drawState = () => {
      const now = move;
      // The way out while there is a move to drop: failed or copied (a stop has dropped it already).
      dropRow.hidden = stoppedCopy || !(now?.phase === 'failed' || now?.phase === 'copied');
      const share = now && now.total > 0 ? Math.min(100, Math.round((now.rows / now.total) * 100)) : 0;
      meter.setAttribute('aria-valuenow', String(now?.phase === 'copied' ? 100 : share));
      fillBar.style.width = `${now?.phase === 'copied' ? 100 : share}%`;
      if (stoppedCopy) {
        fill(line, icon('circle-stop'), h('span', null, words.moveStopped));
        line.className = 'set-progress-line';
        setKeys('stopped', back, again);
        return;
      }
      if (!now) return;
      if (now.phase === 'failed') {
        fill(line, icon('circle-alert'), h('span', null, words.moveFailed(foundText(now.error ?? ''))));
        line.className = 'set-progress-line tone-bad';
        setKeys('failed', back, again);
      } else if (now.phase === 'copied') {
        fill(
          line,
          icon('circle-check'),
          h('span', null, words.moveCopied(now.rows, ((now.ms ?? 0) / 1000).toFixed(1))),
        );
        line.className = 'set-progress-line tone-play';
        setKeys('copied', back, next);
      } else {
        // What it copies now, in words (a table's name only where it has some).
        const table = now.table ? words.moveTables[now.table] : undefined;
        fill(
          line,
          icon('loader-circle', 'spin'),
          h(
            'span',
            null,
            `${words.moveCopying(now.rows, now.total)}${table ? ` · ${words.moveCopyingTable(table)}` : ''}`,
          ),
        );
        line.className = 'set-progress-line';
        setKeys('copying', null, stop);
      }
    };
    box.show(
      h('p', { class: 'set-note set-move-where' }, foundText(move?.where ?? tested?.result.where ?? '')),
      meter,
      line,
      dropRow,
    );
    drawState();
    // The copy's state read again every half second while it runs and the sheet is open.
    const poll = async () => {
      while (box.isOpen() && !stoppedCopy && move?.phase === 'copying' && meter.isConnected) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        try {
          const read = (await api['database-move-status']()).state;
          // Stopped from here meanwhile: what was read before the stop is no news.
          if (stoppedCopy) break;
          move = read;
        } catch {
          // Missed once: read again at the next turn.
        }
        if (meter.isConnected) drawState();
      }
    };
    void poll();
  };

  // Step 4: the switch, and the restart on the new database: from where to where, what the copy holds, what the
  // switch does (the music pauses meanwhile).
  const switching = () => {
    head(4);
    const go = footKey(words.moveSwitch, true, 'switch');
    fill(go, icon('rotate-ccw'), words.moveSwitch);
    go.disabled = refused !== null;
    const said = h('div', { class: 'set-move-found', 'aria-live': 'polite' });
    go.onclick = async () => {
      const asked = Date.now();
      go.disabled = true;
      fill(go, icon('loader-circle', 'spin'), words.moveSwitching);
      try {
        await api['database-move-switch']();
      } catch (error) {
        fill(
          said,
          h(
            'p',
            { class: 'set-verdict tone-bad' },
            icon('circle-alert'),
            h('span', null, held(wholeEnd(messageOf(error)))),
          ),
        );
        fill(go, icon('rotate-ccw'), words.moveSwitch);
        go.disabled = false;
        return;
      }
      // jukecord stops, copies the rest, and starts again on the new database: the sheet waits for it.
      fill(said, h('p', { class: 'set-verdict' }, icon('loader-circle', 'spin'), h('b', null, words.setRestarting)));
      const back = await waitForRestart(asked, () => box.isOpen());
      if (!box.isOpen()) return;
      box.close();
      if (back) toast(t().setRestarted);
      else toast(t().setStillDown, 'bad', 'circle-alert');
      options.finished();
    };
    const copied = move?.rows ?? 0;
    box.show(
      h(
        'div',
        { class: 'set-route' },
        h('b', { class: 'set-route-way' }, words.moveFromTo(current, foundText(move?.where ?? ''))),
        h('span', { class: 'faint' }, words.moveRowsCopied(copied)),
      ),
      // Who starts it again, where something does; where nothing does, why the page cannot switch.
      refused
        ? h('p', { class: 'set-verdict tone-bad' }, icon('circle-alert'), h('span', null, words.moveNoRestart))
        : h('p', { class: 'set-note' }, words.moveSwitchText(who)),
      said,
    );
    box.keys(
      backKey(() => copying()),
      go,
    );
  };

  // A move under way opens at its copy; else at the start.
  if (move && (move.phase === 'copying' || move.phase === 'copied' || move.phase === 'failed')) copying();
  else chooseKind();
}
