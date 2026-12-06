import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** The `commandPath` setting's default: look for Bikeshed where it's installed. */
export const DEFAULT_COMMAND = 'bikeshed';

/** A message from Bikeshed's `--print=json`, as the Spec Generator sends them. */
export type BikeshedMessage = {
  lineNum: string | null;
  messageType: string;
  text: string;
};

/** A compile that Bikeshed refused, with what it said. */
export class BikeshedFailed extends Error {
  constructor(public readonly messages: BikeshedMessage[]) {
    super('Bikeshed did not generate the spec.');
  }
}

function pathFor(platform: NodeJS.Platform): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix;
}

function unique(items: string[]): string[] {
  return [...new Set(items)];
}

/**
 * The folders pipx and uv put the commands they install in, whether or not
 * they're on the PATH: VS Code started from the Dock or a desktop menu often
 * has a shorter PATH than a terminal.
 */
export function installFolders(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
): string[] {
  const p = pathFor(platform);
  const folders: string[] = [];
  // pipx: PIPX_BIN_DIR, or ~/.local/bin on every system.
  if (env.PIPX_BIN_DIR) {
    folders.push(env.PIPX_BIN_DIR);
  }
  // uv: UV_TOOL_BIN_DIR, then XDG_BIN_HOME, then $XDG_DATA_HOME/../bin, then ~/.local/bin.
  if (env.UV_TOOL_BIN_DIR) {
    folders.push(env.UV_TOOL_BIN_DIR);
  }
  if (env.XDG_BIN_HOME) {
    folders.push(env.XDG_BIN_HOME);
  }
  if (env.XDG_DATA_HOME) {
    folders.push(p.join(env.XDG_DATA_HOME, '..', 'bin'));
  }
  folders.push(p.join(home, '.local', 'bin'));
  return unique(folders);
}

/** The folders on the PATH, in order. */
export function pathFolders(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): string[] {
  const pathVariable = env.PATH ?? env.Path ?? '';
  return pathVariable
    .split(platform === 'win32' ? ';' : ':')
    .filter((folder) => folder !== '');
}

/** Where to look for Bikeshed, in order: the PATH, then pipx's and uv's folders. */
export function searchFolders(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  home: string
): string[] {
  return unique([
    ...pathFolders(platform, env),
    ...installFolders(platform, env, home),
  ]);
}

function isExecutable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) {
      return false;
    }
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The Bikeshed to compile with, or undefined when there's none.
 *
 * Left at its default, `commandPath` is looked for on the PATH, then in
 * pipx's and uv's folders. A name of the author's own is looked for on the
 * PATH alone, and a path is taken as it is.
 */
export function findBikeshed(
  commandPath: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): string | undefined {
  const p = pathFor(platform);
  let command = commandPath.trim() || DEFAULT_COMMAND;
  // A shell read `~` as the home folder, as the setting once went through one.
  if (command === '~' || command.startsWith('~/') || command.startsWith(`~${p.sep}`)) {
    command = p.join(home, command.slice(1));
  }
  if (command.includes('/') || command.includes(p.sep)) {
    return isExecutable(command) ? command : undefined;
  }
  const folders =
    command === DEFAULT_COMMAND
      ? searchFolders(platform, env, home)
      : pathFolders(platform, env);
  const names =
    platform === 'win32' && !command.toLowerCase().endsWith('.exe')
      ? [`${command}.exe`]
      : [command];
  for (const folder of folders) {
    for (const name of names) {
      const candidate = p.join(folder, name);
      if (isExecutable(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

/**
 * Whether Bikeshed has its data (the boilerplate and the terms other specs
 * define). A new install has none until `bikeshed update` has run once, and
 * with `--no-update` it can't compile any spec until then. Known only for an
 * install in a virtualenv of its own, as pipx and uv make; `unknown` for
 * any other.
 */
export function dataState(executable: string): 'ready' | 'missing' | 'unknown' {
  let real: string;
  try {
    real = fs.realpathSync(executable);
  } catch {
    return 'unknown';
  }
  // <venv>/bin/bikeshed, or <venv>\Scripts\bikeshed.exe on Windows.
  const venv = path.dirname(path.dirname(real));
  const sitePackages = [path.join(venv, 'Lib', 'site-packages')];
  try {
    for (const name of fs.readdirSync(path.join(venv, 'lib'))) {
      if (name.startsWith('python')) {
        sitePackages.push(path.join(venv, 'lib', name, 'site-packages'));
      }
    }
  } catch {
    // Not a virtualenv on Linux or macOS.
  }
  for (const folder of sitePackages) {
    const data = path.join(folder, 'bikeshed', 'spec-data');
    if (fs.existsSync(data)) {
      return fs.existsSync(path.join(data, 'manifest.txt'))
        ? 'ready'
        : 'missing';
    }
  }
  return 'unknown';
}

/**
 * Bikeshed's arguments to compile `source` into `output`.
 *
 * - `--no-update`: a compile never goes to the network. Without it, Bikeshed
 *   updates its data first when the data is a week old.
 * - `--print=json`: its messages, as the Spec Generator reports them.
 * - A file, not stdin: Bikeshed finds a spec's includes and local images
 *   relative to the source file, and from stdin it can't find either.
 */
export function compileArgs(source: string, output: string): string[] {
  return ['--no-update', '--print=json', 'spec', source, output];
}

/**
 * Bikeshed's messages, from what it printed. Bikeshed 4 prints plain text
 * whatever `--print` asks for: that comes back as one message.
 */
export function parseMessages(stdout: string): BikeshedMessage[] {
  const text = stdout.trim();
  if (text === '') {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // Not JSON: a Bikeshed that predates it.
  }
  return [{ lineNum: null, messageType: 'message', text }];
}

let sourceCount = 0;

/**
 * The file to compile `text` from: the spec itself when it's saved, or else
 * a hidden copy beside it, so its includes and images are found. A spec
 * that was never saved has no folder: its copy goes in `scratch`.
 */
async function sourceFile(
  text: string,
  specPath: string | undefined,
  saved: boolean,
  scratch: string
): Promise<{ file: string; temporary: boolean }> {
  if (specPath && saved) {
    return { file: specPath, temporary: false };
  }
  if (specPath) {
    const beside = path.join(
      path.dirname(specPath),
      `.${path.basename(specPath)}.preview-${process.pid}-${++sourceCount}.bs`
    );
    try {
      await fs.promises.writeFile(beside, text);
      return { file: beside, temporary: true };
    } catch {
      // A folder we can't write to: compile from scratch, without its includes.
    }
  }
  const file = path.join(scratch, 'source.bs');
  await fs.promises.writeFile(file, text);
  return { file, temporary: false };
}

/**
 * Compiles a spec with the Bikeshed at `executable`, on this machine, and
 * resolves to its HTML. `text` is the spec's source, and `specPath` its file,
 * if it has one. Rejects with BikeshedFailed when Bikeshed refuses the spec.
 */
export async function compileLocally(
  executable: string,
  text: string,
  specPath: string | undefined,
  saved: boolean,
  signal?: AbortSignal
): Promise<string> {
  const scratch = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'visual-bikeshed-')
  );
  const output = path.join(scratch, 'output.html');
  let source: { file: string; temporary: boolean } | undefined;
  try {
    source = await sourceFile(text, specPath, saved, scratch);
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        executable,
        compileArgs(source!.file, output),
        {
          cwd: path.dirname(source!.file),
          signal,
          maxBuffer: 64 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout) => {
          if (error && typeof error.code !== 'number') {
            // It didn't run, or was cancelled: not Bikeshed's answer.
            reject(error);
          } else if (error) {
            reject(new BikeshedFailed(parseMessages(stdout)));
          } else {
            resolve(stdout);
          }
        }
      );
    });
    try {
      return await fs.promises.readFile(output, 'utf8');
    } catch {
      throw new BikeshedFailed(parseMessages(stdout));
    }
  } finally {
    if (source?.temporary) {
      await fs.promises.rm(source.file, { force: true });
    }
    await fs.promises.rm(scratch, { recursive: true, force: true });
  }
}

/** Runs `bikeshed update`, which downloads Bikeshed's data. */
export function updateData(
  executable: string,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      ['update'],
      { signal, maxBuffer: 64 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (error) {
          const said = `${stdout}${stderr}`.trim();
          reject(new Error(said ? `${error.message}\n${said}` : error.message));
        } else {
          resolve();
        }
      }
    );
  });
}

/**
 * Points each `<img>` with a relative address at `resolve`'s answer for it,
 * or leaves it as it is when `resolve` gives none. A spec's local images are
 * relative to its folder, which the preview's webview can't read them from.
 */
export function resolveImageSources(
  html: string,
  resolve: (src: string) => string | undefined
): string {
  return html.replace(
    /(<img\b[^>]*?\ssrc=)(["'])([^"']*)\2/gi,
    (img, start: string, quote: string, src: string) => {
      if (src === '' || /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(src)) {
        return img;
      }
      const to = resolve(src);
      return to === undefined ? img : `${start}${quote}${to}${quote}`;
    }
  );
}
