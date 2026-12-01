/**
 * The settings page's answer as a new jukecord gives it (GET /api/v1/settings), made from jukecord's own table of
 * settings, for the tests of the panel's settings page without a server: its reasoning (settings-model.ts) and what it
 * keeps of a change through a reload (settings-draft.ts).
 */
import assert from 'node:assert/strict';
import type { HostSetting, HostSettingsView } from '../../panel/src/api.ts';
import { GROUPS, SETTINGS } from '../../src/settings/definitions.ts';

/**
 * Each setting as the API shows it on a new jukecord: its default, nothing saved, nothing set by the environment but
 * what only the environment sets.
 */
export function freshSettings(): HostSetting[] {
  return SETTINGS.filter((setting) => setting.panel !== false).map((setting) => ({
    name: setting.name,
    group: setting.group,
    part: setting.part ?? null,
    kind: setting.kind,
    label: setting.label,
    help: setting.help,
    default: setting.default,
    defaultNote: setting.defaultNote ?? null,
    min: setting.min ?? null,
    max: setting.max ?? null,
    choices: setting.choices ? [...setting.choices] : null,
    separator: setting.separator ?? null,
    off: setting.off ?? null,
    words: setting.words ? [...setting.words] : null,
    maxLength: setting.maxLength ?? null,
    applies: setting.applies,
    bootstrap: setting.layer === 'bootstrap',
    secret: setting.secret === true,
    roles: [...setting.roles],
    value: setting.secret ? null : setting.default,
    set: !setting.secret && setting.default !== null,
    // The database's address and the shared cache say where they are, never who.
    shown:
      setting.name === 'JUKECORD_DATABASE_URL'
        ? 'SQLite (/data/jukecord.db)'
        : setting.name === 'JUKECORD_CACHE_URL'
          ? 'memory'
          : null,
    source: 'default',
    variable: null,
    editable: setting.layer !== 'environment',
    locked: setting.layer === 'environment' ? 'start' : null,
    revision: 0,
    pending: false,
    running: null,
    refused: null,
  }));
}

/** The page's answer on a new jukecord: one process, browser only, SQLite in the data folder, login links alone. */
export function freshView(): HostSettingsView {
  return {
    groups: GROUPS.map((group) => ({
      id: group.id,
      label: group.label,
      ...(group.parts ? { parts: group.parts.map((part) => ({ id: part.id, label: part.label })) } : {}),
    })),
    settings: freshSettings(),
    restart: { pending: [], supervisor: 'docker', refusal: null },
    role: 'all',
    strays: [],
    move: { state: null, lastFailure: null },
    services: [],
    authorities: {
      file: null,
      source: 'default',
      variable: null,
      locked: null,
      kept: false,
      certificates: [],
      problem: null,
      pending: false,
      inUse: 0,
      revision: 0,
    },
  };
}

/** A setting of a view by its name (the tests name only settings that are there). */
export function setting(view: HostSettingsView, name: string): HostSetting {
  const found = view.settings.find((each) => each.name === name);
  assert.ok(found, `${name} is a setting`);
  return found;
}
