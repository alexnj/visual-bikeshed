import * as vscode from 'vscode';
import { window, ProgressLocation, CancellationToken } from 'vscode';

import { notify } from './notify';
import { inlineStylesheets } from './inline-stylesheets';
import type { VSCodeNotifyType } from './notify';
import axios from 'axios';
import { exec } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { parseStringPromise } from 'xml2js';

const PREVIEW_UPDATE_DEBOUNCE_TIME = 500;

type SpecGeneratorError = {
  lineNum: string | null;
  messageType: 'fatal' | 'warning' | 'linkerror' | 'message' | 'failure';
  text: string;
};

type BikeshedErrorOutput = {
  root: {
    warning?: string[];
    fatal?: string[];
    linkerror?: string[];
    message?: string[];
  };
};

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
      const compilerOption = config.get<string>('compilerOption', 'URL');
      const commandPath = config.get<string>('commandPath', 'bikeshed');
      const processorUrl = config.get<string>(
        'processorUrl',
        'https://www.w3.org/publications/spec-generator/'
      );
      let htmlContent = '';
      try {
        if (compilerOption === 'URL') {
          progress.report({ message: `with ${processorUrl}` });
          htmlContent = await getProcessedContent(
            token,
            progress,
            bsmd,
            processorUrl
          );
        } else {
          progress.report({ message: `with ${commandPath}` });
          htmlContent = await getProcessedContentWithShell(
            token,
            bsmd,
            commandPath
          );
        }
      } catch (error: any) {
        console.error('error occurred', error);
        notify(error, 'error');
      }
      if (htmlContent) {
        progress.report({ message: `Fetching stylesheets` });
        htmlContent = await inlineStylesheets(htmlContent, fetchStylesheet);
      }
      progress.report({ message: `Rendering output` });
      panel.webview.html = getWebviewContent(htmlContent);
    }
  );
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

// The stylesheets a spec links, as fetched once this session: they change
// rarely, and each save would otherwise fetch them all again.
const stylesheets = new Map<string, Promise<string>>();

function fetchStylesheet(url: string): Promise<string> {
  let css = stylesheets.get(url);
  if (!css) {
    css = axios
      .get<string>(url, { responseType: 'text', timeout: 10000 })
      .then((response) => {
        const type = String(response.headers['content-type'] ?? '');
        if (!type.includes('css')) {
          throw new Error(`${url} is ${type || 'of no type'}, not CSS`);
        }
        return response.data;
      });
    css.catch(() => stylesheets.delete(url));
    stylesheets.set(url, css);
  }
  return css;
}

async function parseErrors(xml: string): Promise<BikeshedErrorOutput> {
  try {
    const result = await parseStringPromise(xml);
    return result;
  } catch (error) {
    return { root: { fatal: [xml] } };
  }
}

function notifyUserOfJSONErrors(errors: SpecGeneratorError[]): void {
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

function notifyUserOfErrors(errors: BikeshedErrorOutput): void {
  const messages: [string, VSCodeNotifyType][] = [];
  if (errors.root.fatal) {
    messages.push(
      ...errors.root.fatal.map((msg): [string, VSCodeNotifyType] => [
        msg,
        'error',
      ])
    );
  }
  if (errors.root.warning) {
    messages.push(
      ...errors.root.warning.map((msg): [string, VSCodeNotifyType] => [
        msg,
        'warning',
      ])
    );
  }
  if (errors.root.linkerror) {
    messages.push(
      ...errors.root.linkerror.map((msg): [string, VSCodeNotifyType] => [
        msg,
        'error',
      ])
    );
  }
  if (errors.root.message) {
    messages.push(
      ...errors.root.message.map((msg): [string, VSCodeNotifyType] => [
        msg,
        'info',
      ])
    );
  }
  for (const [message, status] of messages) {
    notify(message, status);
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
      const apiErrors = error.response.data as SpecGeneratorError[];
      notifyUserOfJSONErrors(apiErrors);
      throw new Error('Compilation failed with errors.');
    }
    throw error;
  }
}

async function getProcessedContentWithShell(
  token: CancellationToken,
  content: string,
  commandPath: string
): Promise<string> {
  const tempFilePath = path.join(__dirname, 'temp.bs');
  const outputFilePath = path.join(__dirname, `output_${Date.now()}.html`);

  // Write the content to a temporary file
  fs.writeFileSync(tempFilePath, content);

  return new Promise((resolve, reject) => {
    const childProcess = exec(
      `${commandPath} --print=markup spec ${tempFilePath} ${outputFilePath}`,
      (error, stdout, stderr) => {
        if (error) {
          parseErrors(`<root>${stdout}</root>`).then((errors) => {
            notifyUserOfErrors(errors);
            reject(error.message);
          });
          return;
        }

        // Read the output HTML file
        fs.readFile(outputFilePath, 'utf8', (err, data) => {
          if (err) {
            console.error('Error reading output file:', err);
            reject(err.message);
            return;
          }

          // Clean up temporary files
          fs.unlinkSync(tempFilePath);
          fs.unlinkSync(outputFilePath);

          resolve(data);
        });
      }
    );

    token.onCancellationRequested((_) => childProcess.kill());
  });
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
