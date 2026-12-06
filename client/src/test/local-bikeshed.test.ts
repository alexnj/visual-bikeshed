import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BikeshedFailed,
  compileArgs,
  compileLocally,
  dataState,
  findBikeshed,
  installFolders,
  parseMessages,
  resolveImageSources,
  searchFolders,
} from '../local-bikeshed';

const EXE = process.platform === 'win32' ? 'bikeshed.exe' : 'bikeshed';

/** A folder of its own for each test, with a space in its name. */
function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'visual bikeshed '));
}

function executable(file: string, text = ''): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.chmodSync(file, 0o755);
  return file;
}

suite('Finding Bikeshed', () => {
  test('pipx and uv install commands in ~/.local/bin, unless told otherwise', () => {
    assert.deepStrictEqual(installFolders('darwin', {}, '/Users/a'), [
      '/Users/a/.local/bin',
    ]);
    assert.deepStrictEqual(
      installFolders(
        'linux',
        {
          PIPX_BIN_DIR: '/opt/pipx/bin',
          UV_TOOL_BIN_DIR: '/opt/uv/bin',
          XDG_BIN_HOME: '/home/a/bin',
          XDG_DATA_HOME: '/home/a/data',
        },
        '/home/a'
      ),
      // XDG_DATA_HOME's ../bin is XDG_BIN_HOME here: each folder comes once.
      ['/opt/pipx/bin', '/opt/uv/bin', '/home/a/bin', '/home/a/.local/bin']
    );
    assert.deepStrictEqual(installFolders('win32', {}, 'C:\\Users\\a'), [
      'C:\\Users\\a\\.local\\bin',
    ]);
  });

  test('the PATH comes first, then the install folders, each once', () => {
    assert.deepStrictEqual(
      searchFolders('linux', { PATH: '/usr/bin::/home/a/.local/bin' }, '/home/a'),
      ['/usr/bin', '/home/a/.local/bin']
    );
    assert.deepStrictEqual(
      searchFolders('win32', { Path: 'C:\\Python\\Scripts;C:\\Windows' }, 'C:\\Users\\a'),
      ['C:\\Python\\Scripts', 'C:\\Windows', 'C:\\Users\\a\\.local\\bin']
    );
  });

  test('left at its default, Bikeshed is found on the PATH before ~/.local/bin', () => {
    const home = scratch();
    const onPath = executable(path.join(home, 'on path', EXE));
    executable(path.join(home, '.local', 'bin', EXE));
    assert.strictEqual(
      findBikeshed('bikeshed', process.platform, { PATH: path.dirname(onPath) }, home),
      onPath
    );
  });

  test('left at its default, Bikeshed is found in ~/.local/bin when the PATH has none', () => {
    const home = scratch();
    const installed = executable(path.join(home, '.local', 'bin', EXE));
    assert.strictEqual(
      findBikeshed('bikeshed', process.platform, { PATH: path.join(home, 'empty') }, home),
      installed
    );
  });

  test('with no Bikeshed anywhere, none is found', () => {
    const home = scratch();
    assert.strictEqual(
      findBikeshed('bikeshed', process.platform, { PATH: home }, home),
      undefined
    );
  });

  test('a name of the author\'s own is looked for on the PATH alone', () => {
    const home = scratch();
    const name = process.platform === 'win32' ? 'bikeshed8.exe' : 'bikeshed8';
    executable(path.join(home, '.local', 'bin', name));
    assert.strictEqual(
      findBikeshed('bikeshed8', process.platform, { PATH: home }, home),
      undefined
    );
    const onPath = executable(path.join(home, 'bin', name));
    assert.strictEqual(
      findBikeshed('bikeshed8', process.platform, { PATH: path.dirname(onPath) }, home),
      onPath
    );
  });

  test('a path is taken as it is, spaces and all, when it\'s there', () => {
    const home = scratch();
    const file = executable(path.join(home, 'my tools', EXE));
    assert.strictEqual(findBikeshed(file, process.platform, {}, home), file);
    assert.strictEqual(
      findBikeshed(path.join(home, 'nowhere', EXE), process.platform, {}, home),
      undefined
    );
  });

  test('a path from the home folder may start with ~', () => {
    const home = scratch();
    const file = executable(path.join(home, 'my tools', EXE));
    assert.strictEqual(findBikeshed(`~/my tools/${EXE}`, process.platform, {}, home), file);
  });
});

suite('Bikeshed\'s data', () => {
  function venv(withManifest: boolean): string {
    const root = scratch();
    const data = path.join(root, 'venv', 'lib', 'python3.12', 'site-packages', 'bikeshed', 'spec-data');
    fs.mkdirSync(path.join(data, 'readonly'), { recursive: true });
    if (withManifest) {
      fs.writeFileSync(path.join(data, 'manifest.txt'), '');
    }
    return executable(path.join(root, 'venv', 'bin', 'bikeshed'));
  }

  test('a new install has none until `bikeshed update` has run', () => {
    assert.strictEqual(dataState(venv(false)), 'missing');
    assert.strictEqual(dataState(venv(true)), 'ready');
  });

  test('pipx\'s link in ~/.local/bin leads to its virtualenv', function () {
    if (process.platform === 'win32') {
      this.skip();
    }
    const link = path.join(scratch(), 'bikeshed');
    fs.symlinkSync(venv(false), link);
    assert.strictEqual(dataState(link), 'missing');
  });

  test('a Bikeshed not in a virtualenv of its own is unknown', () => {
    assert.strictEqual(dataState(executable(path.join(scratch(), 'bin', 'bikeshed'))), 'unknown');
  });
});

suite('Compiling with a local Bikeshed', () => {
  test('its command line never updates, reads messages as JSON, and keeps each path whole', () => {
    assert.deepStrictEqual(compileArgs('/my specs/index.bs', '/tmp/out dir/output.html'), [
      '--no-update',
      '--print=json',
      'spec',
      '/my specs/index.bs',
      '/tmp/out dir/output.html',
    ]);
  });

  test('its messages are read as JSON, or as one message from a Bikeshed that predates it', () => {
    const json = '[\n  {"lineNum": "3:1", "messageType": "warning", "text": "No \'Abstract\'"}\n]\n';
    assert.deepStrictEqual(parseMessages(json), [
      { lineNum: '3:1', messageType: 'warning', text: 'No \'Abstract\'' },
    ]);
    assert.deepStrictEqual(parseMessages('WARNING: something\n ✔  Successfully generated\n'), [
      { lineNum: null, messageType: 'message', text: 'WARNING: something\n ✔  Successfully generated' },
    ]);
    assert.deepStrictEqual(parseMessages('  \n'), []);
  });

  test('local images point where the webview can read them; other addresses stay', () => {
    const html =
      '<img alt="a dot" src="images/dot.png" width="20"><img src=\'./b.svg\'>' +
      '<img src="https://w3.org/logo.png"><img src="data:image/png;base64,AA"><img src="/abs.png">';
    assert.strictEqual(
      resolveImageSources(html, (src) => `webview:${src}`),
      '<img alt="a dot" src="webview:images/dot.png" width="20"><img src=\'webview:./b.svg\'>' +
        '<img src="https://w3.org/logo.png"><img src="data:image/png;base64,AA"><img src="/abs.png">'
    );
  });
});

/**
 * The compile itself, with a stand-in for Bikeshed: a script that keeps the
 * arguments it was given and the folder it ran in, and copies the source to
 * the output. A shell script, so not on Windows.
 */
suite('Running Bikeshed', () => {
  let folder: string;
  let fake: string;
  let spec: string;

  suiteSetup(function () {
    if (process.platform === 'win32') {
      this.skip();
    }
  });

  setup(() => {
    folder = scratch();
    fake = executable(
      path.join(folder, 'fake bikeshed', 'bikeshed'),
      `#!/bin/sh
here="$(dirname "$0")"
printf '%s\\n' "$@" > "$here/args"
pwd > "$here/cwd"
ls -a > "$here/listing"
if grep -q FAIL "$4"; then
  echo '[{"lineNum": "1:1", "messageType": "fatal", "text": "It failed."}]'
  exit 2
fi
cp "$4" "$5"
echo '[{"lineNum": null, "messageType": "success", "text": "Successfully generated"}]'
`
    );
    spec = path.join(folder, 'my spec', 'index.bs');
    fs.mkdirSync(path.dirname(spec));
    fs.writeFileSync(spec, 'saved text');
  });

  function said(name: string): string {
    return fs.readFileSync(path.join(path.dirname(fake), name), 'utf8');
  }

  test('a saved spec is compiled from its own file, in its own folder', async () => {
    const html = await compileLocally(fake, 'saved text', spec, true);
    assert.strictEqual(html, 'saved text');
    const args = said('args').split('\n');
    assert.deepStrictEqual(args.slice(0, 4), ['--no-update', '--print=json', 'spec', spec]);
    assert.strictEqual(fs.realpathSync(said('cwd').trim()), fs.realpathSync(path.dirname(spec)));
    // The output went to a folder of its own, and is gone.
    assert.ok(!args[4].startsWith(path.dirname(spec)));
    assert.ok(!fs.existsSync(args[4]));
  });

  test('an unsaved spec is compiled from a copy beside it, which is then removed', async () => {
    const html = await compileLocally(fake, 'unsaved text', spec, false);
    assert.strictEqual(html, 'unsaved text');
    const source = said('args').split('\n')[3];
    assert.strictEqual(path.dirname(source), path.dirname(spec));
    assert.ok(path.basename(source).startsWith('.index.bs.preview-'));
    assert.ok(!fs.existsSync(source));
    assert.deepStrictEqual(fs.readdirSync(path.dirname(spec)), ['index.bs']);
  });

  test('a spec that was never saved is compiled from a scratch copy', async () => {
    assert.strictEqual(await compileLocally(fake, 'untitled', undefined, false), 'untitled');
  });

  test('a spec Bikeshed refuses comes back with its messages', async () => {
    await assert.rejects(compileLocally(fake, 'FAIL', spec, false), (error) => {
      assert.ok(error instanceof BikeshedFailed);
      assert.deepStrictEqual(error.messages, [
        { lineNum: '1:1', messageType: 'fatal', text: 'It failed.' },
      ]);
      return true;
    });
    assert.deepStrictEqual(fs.readdirSync(path.dirname(spec)), ['index.bs']);
  });

  test('a Bikeshed that isn\'t there is an error of its own, not Bikeshed\'s', async () => {
    await assert.rejects(
      compileLocally(path.join(folder, 'missing'), 'text', spec, true),
      (error) => !(error instanceof BikeshedFailed)
    );
  });
});
