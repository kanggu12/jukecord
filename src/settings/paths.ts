/**
 * A path written as a shell writes it: "~/music", "$HOME/music", "%USERPROFILE%\music". Nothing in between expands it
 * for jukecord (the .env file is read as it is, and so is a systemd unit's Environment= or a pod's env), so it was
 * taken as a folder named "~" or "$HOME" under the working folder, inside the release's folder say, and a newer release
 * unpacked beside it started on an empty database. Such a path is refused now, with the whole one to write instead
 * where it can be told (the home folder's).
 */
import os from 'node:os';
import path from 'node:path';

// A variable as a POSIX shell writes it ($NAME, ${NAME}), and as Windows' cmd.exe does (%NAME%).
const SHELL_VARIABLE = /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/;

/**
 * Why a path names what only a shell expands, with the whole path to write when it can be told, or null for a path to
 * take as it is. `home` is the user's home folder (tests give their own).
 */
export function shellPath(text: string, home: string = os.homedir()): string | null {
  const value = text.trim();
  // A home folder by the tilde: "~", "~/music", "~\music" (another user's, "~mina/music", is not told).
  const tilde = /^~(?=$|[/\\])/.exec(value);
  if (tilde) {
    return `${value} starts with ~, which only a shell expands; write the path whole (${path.join(home, value.slice(1))})`;
  }
  if (value.startsWith('~')) return `${value} starts with ~, which only a shell expands; write the path whole`;
  const variable = SHELL_VARIABLE.exec(value);
  if (!variable) return null;
  const name = variable[1] ?? variable[2] ?? '';
  // The home folder's own variables are told; any other, the person knows its value.
  const whole = name === 'HOME' || name === 'USERPROFILE' ? ` (${value.replace(variable[0], () => home)})` : '';
  return `${value} names ${variable[0]}, which only a shell expands; write the path whole${whole}`;
}
