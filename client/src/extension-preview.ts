import * as vscode from 'vscode';
import { window, ProgressLocation, CancellationToken } from 'vscode';

import { notify } from './notify';
import type { VSCodeNotifyType } from './notify';
import axios from 'axios';
import {
  BikeshedFailed,
  compileLocally,
  dataState,
  findBikeshed,
  resolveImageSources,
  updateData,
} from './local-bikeshed';
import type { BikeshedMessage } from './local-bikeshed';

const PREVIEW_UPDATE_DEBOUNCE_TIME = 500;

const INSTALL_HINT_SHOWN = 'installHintShown';
const INSTALL_GUIDE = 'https://speced.github.io/bikeshed/#installing';

// Asked once a session, and not again once the author has answered.
let dataUpdateOffered = false;

type Compiler = { route: 'url' } | { route: 'local'; executable: string };

/**
 * How to compile, from `compilerOption`. `Auto` compiles on this machine
 * when it finds a Bikeshed that's ready to, and through the processor URL
 * when not.
 */
function chooseCompiler(
  context: vscode.ExtensionContext,
  config: vscode.WorkspaceConfiguration,
  recompile: () => void
): Compiler {
  const compilerOption = config.get<string>('compilerOption', 'Auto');
  if (compilerOption === 'URL') {
    return { route: 'url' };
  }
  const commandPath = config.get<string>('commandPath', 'bikeshed');
  const executable = findBikeshed(commandPath);
  if (compilerOption === 'Shell') {
    if (!executable) {
      throw new Error(
        `Bikeshed wasn't found as "${commandPath}". Install it with "pipx install bikeshed", or set visualBikeshed.commandPath to where it is.`
      );
    }
    if (dataState(executable) === 'missing') {
      offerDataUpdate(executable, recompile);
    }
    return { route: 'local', executable };
  }
  if (!executable) {
    showInstallHintOnce(context);
    return { route: 'url' };
  }
  if (dataState(executable) === 'missing') {
    offerDataUpdate(executable, recompile);
    return { route: 'url' };
  }
  return { route: 'local', executable };
}

function showInstallHintOnce(context: vscode.ExtensionContext) {
  if (context.globalState.get<boolean>(INSTALL_HINT_SHOWN)) {
    return;
  }
  context.globalState.update(INSTALL_HINT_SHOWN, true);
  window
    .showInformationMessage(
      'The preview compiles through the W3C Spec Generator, since Bikeshed isn\'t installed on this machine. With Bikeshed installed ("pipx install bikeshed"), it compiles here instead: faster, and with no network.',
      'How to install'
    )
    .then((choice) => {
      if (choice) {
        vscode.env.openExternal(vscode.Uri.parse(INSTALL_GUIDE));
      }
    });
}

function offerDataUpdate(executable: string, recompile: () => void) {
  if (dataUpdateOffered) {
    return;
  }
  dataUpdateOffered = true;
  window
    .showInformationMessage(
      'Bikeshed is installed, but it hasn\'t downloaded its data yet, which it needs to compile. Download it now? It takes a few seconds, once.',
      'Download',
      'Not now'
    )
    .then(async (choice) => {
      if (choice === 'Download' && (await runDataUpdate(executable))) {
        recompile();
      }
    });
}

/** Runs `bikeshed update`, with its progress shown. True once it's done. */
function runDataUpdate(executable: string): Thenable<boolean> {
  return window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: "Downloading Bikeshed's data",
      cancellable: true,
    },
    async (_progress, token) => {
      const abort = new AbortController();
      token.onCancellationRequested(() => abort.abort());
      try {
        await updateData(executable, abort.signal);
        return true;
      } catch (error: any) {
        if (!token.isCancellationRequested) {
          notify(`Bikeshed couldn't update its data: ${error.message}`, 'error');
        }
        return false;
      }
    }
  );
}

async function updateWebview(
  context: vscode.ExtensionContext,
  document: vscode.TextDocument,
  panel: vscode.WebviewPanel
) {
  window.withProgress(
    {
      location: ProgressLocation.Notification,
      title: 'Compiling',
      cancellable: true,
    },
    async (progress, token) => {
      const config = vscode.workspace.getConfiguration('visualBikeshed');
      progress.report({ message: `Analyzing document` });
      const bsmd = document.getText();
      const processorUrl = config.get<string>(
        'processorUrl',
        'https://www.w3.org/publications/spec-generator/'
      );
      let htmlContent = '';
      try {
        const compiler = chooseCompiler(context, config, () =>
          updateWebview(context, document, panel)
        );
        if (compiler.route === 'url') {
          progress.report({ message: `with ${processorUrl}` });
          htmlContent = await getProcessedContent(
            token,
            progress,
            bsmd,
            processorUrl
          );
        } else {
          progress.report({ message: `with ${compiler.executable}` });
          htmlContent = await getProcessedContentLocally(
            token,
            document,
            compiler.executable
          );
        }
      } catch (error: any) {
        console.error('error occurred', error);
        notify(error, 'error');
      }
      progress.report({ message: `Rendering output` });
      panel.webview.html = getWebviewContent(
        showLocalImages(htmlContent, document, panel.webview)
      );
    }
  );
}

/** Points a spec's local images at its folder, which the webview may read. */
function showLocalImages(
  html: string,
  document: vscode.TextDocument,
  webview: vscode.Webview
): string {
  if (document.uri.scheme !== 'file') {
    return html;
  }
  const folder = vscode.Uri.joinPath(document.uri, '..');
  return resolveImageSources(html, (src) => {
    let file: string;
    try {
      file = decodeURIComponent(src.split(/[?#]/)[0]);
    } catch {
      return undefined;
    }
    return webview.asWebviewUri(vscode.Uri.joinPath(folder, file)).toString();
  });
}

export function activatePreview(context: vscode.ExtensionContext) {
  const disposable = vscode.commands.registerCommand(
    'extension.showBikeshedPreview',
    () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        notify('No active editor found.', 'error');
        return;
      }

      const document = editor.document;
      if (document.languageId !== 'bikeshed') {
        notify('The active document is not a Bikeshed file.', 'error');
        return;
      }

      const config = vscode.workspace.getConfiguration('visualBikeshed');
      let autoUpdate = config.get<boolean>('autoUpdate', true);
      const previewTitle = config.get<string>(
        'previewTitle',
        'Bikeshed Preview'
      );

      const panel = vscode.window.createWebviewPanel(
        'visualBikeshed',
        previewTitle,
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          enableFindWidget: true,
          localResourceRoots: [
            ...(document.uri.scheme === 'file'
              ? [vscode.Uri.joinPath(document.uri, '..')]
              : []),
            ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri),
          ],
        }
      );

      updateWebview(context, document, panel);

      if (autoUpdate) {
        const changeDocumentSubscription =
          vscode.workspace.onDidSaveTextDocument((savedDocument) => {
            if (savedDocument.uri.toString() === document.uri.toString()) {
              const throttledUpdate = throttle(
                updateWebview,
                PREVIEW_UPDATE_DEBOUNCE_TIME
              );
              throttledUpdate(context, document, panel);
            }
          });

        panel.onDidDispose(
          () => {
            changeDocumentSubscription.dispose();
          },
          null,
          context.subscriptions
        );
      }
    }
  );

  context.subscriptions.push(disposable);

  context.subscriptions.push(
    vscode.commands.registerCommand('extension.updateBikeshedData', () => {
      const commandPath = vscode.workspace
        .getConfiguration('visualBikeshed')
        .get<string>('commandPath', 'bikeshed');
      const executable = findBikeshed(commandPath);
      if (!executable) {
        notify(
          `Bikeshed wasn't found as "${commandPath}". Install it with "pipx install bikeshed".`,
          'error'
        );
        return;
      }
      runDataUpdate(executable);
    })
  );
}

function throttle<T extends (...args: any[]) => void>(
  func: T,
  wait: number
): T {
  let lastCallTime: number | null = null;
  let timeout: NodeJS.Timeout | null = null;

  return function (this: any, ...args: Parameters<T>) {
    const now = Date.now();

    if (lastCallTime === null || now - lastCallTime >= wait) {
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
      }
      lastCallTime = now;
      func.apply(this, args);
    } else if (!timeout) {
      timeout = setTimeout(() => {
        lastCallTime = Date.now();
        timeout = null;
        func.apply(this, args);
      }, wait - (now - lastCallTime));
    }
  } as T;
}

function notifyUserOfJSONErrors(errors: BikeshedMessage[]): void {
  for (const err of errors) {
    let status: VSCodeNotifyType = 'info';
    if (err.messageType === 'fatal' || err.messageType === 'failure') {
      status = 'error';
    } else if (err.messageType === 'warning') {
      status = 'warning';
    }
    const msg = `${err.lineNum ? `[${err.lineNum}] ` : ''}${err.text}`;
    notify(msg, status);
  }
}

async function getProcessedContent(
  token: CancellationToken,
  progress: vscode.Progress<{
    message?: string;
    increment?: number;
  }>,
  content: string,
  processorUrl: string
): Promise<string> {
  const formData = new FormData();
  formData.append('file', new Blob([content]), 'file.bs');
  formData.append('type', 'bikeshed-spec');

  try {
    const response = await axios.post(processorUrl, formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
      onUploadProgress: (progressEvent) => {
        const percentCompleted = Math.round(
          progressEvent.total
            ? (progressEvent.loaded / progressEvent.total) * 50
            : 0
        );
        progress.report({
          increment: percentCompleted,
          message: `Uploading to ${processorUrl}`,
        });
      },
      onDownloadProgress: (progressEvent) => {
        const percentCompleted = Math.round(
          progressEvent.total
            ? (progressEvent.loaded / progressEvent.total) * 50
            : 0
        );
        progress.report({
          increment: 50 + percentCompleted,
          message: `Downloading compiled output from ${processorUrl}`,
        });
      },
    });
    return response.data;
  } catch (error) {
    if (axios.isAxiosError(error) && error.response?.status === 422) {
      const apiErrors = error.response.data as BikeshedMessage[];
      notifyUserOfJSONErrors(apiErrors);
      throw new Error('Compilation failed with errors.');
    }
    throw error;
  }
}

async function getProcessedContentLocally(
  token: CancellationToken,
  document: vscode.TextDocument,
  executable: string
): Promise<string> {
  const abort = new AbortController();
  token.onCancellationRequested(() => abort.abort());
  try {
    return await compileLocally(
      executable,
      document.getText(),
      document.uri.scheme === 'file' ? document.uri.fsPath : undefined,
      !document.isDirty,
      abort.signal
    );
  } catch (error) {
    if (error instanceof BikeshedFailed) {
      notifyUserOfJSONErrors(error.messages);
      throw new Error('Compilation failed with errors.');
    }
    throw error;
  }
}

/**
 * VS Code puts its own default styles into every webview, ahead of anything
 * the page brings. They're meant for pages written for the editor: `code`,
 * for one, gets the theme's preformatted-text colours, padding and rounded
 * corners, which in a dark theme draws a near-black box around every bit of
 * code and every definition in a spec (#3). A spec's stylesheet doesn't set
 * those properties, so VS Code's would stand. This puts each of them back to
 * the browser's own value. It comes after VS Code's styles and before the
 * spec's, with the same selectors, so it undoes VS Code's and nothing else:
 * wherever the spec's stylesheet sets one of these, the spec's still wins.
 */
export const RESET_VSCODE_DEFAULT_STYLES = `
body {
  background-color: revert; color: revert; font-family: revert;
  font-weight: revert; font-size: revert; margin: revert; padding: revert;
}
img, video { max-width: revert; max-height: revert; }
a, a code { color: revert; }
p > a { text-decoration: revert; }
a:hover { color: revert; }
a:focus, input:focus, select:focus, textarea:focus { outline: revert; outline-offset: revert; }
code {
  font-family: revert; color: revert; background-color: revert;
  padding: revert; border-radius: revert;
}
pre code { padding: revert; }
blockquote { background: revert; border-color: revert; }
kbd {
  background-color: revert; color: revert; border-style: revert;
  border-width: revert; border-radius: revert; border-color: revert;
  box-shadow: revert; padding: revert; vertical-align: revert;
}
`;

export function getWebviewContent(htmlContent: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Bikeshed Preview</title>
  <style>${RESET_VSCODE_DEFAULT_STYLES}</style>
</head>
<body>
  ${htmlContent}
</body>
</html>`;
}
