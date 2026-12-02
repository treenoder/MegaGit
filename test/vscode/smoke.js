// Smoke test that runs inside the real IDE (VS Code / Cursor):
//   <ide> --extensionDevelopmentPath=<repo> --extensionTestsPath=<repo>/test/vscode/smoke.js <workspace>
// Writes the result to the file named by MEGAGIT_SMOKE_OUT.
const vscode = require('vscode');
const fs = require('fs');

const sleep = ms => new Promise(r => setTimeout(r, ms));

exports.run = async function run() {
  const out = process.env.MEGAGIT_SMOKE_OUT || require('path').join(vscode.workspace.workspaceFolders[0].uri.fsPath, '..', '..', 'smoke.json');
  const report = { ok: false, steps: [] };
  const step = (name, data) => {
    report.steps.push({ name, data });
    fs.writeFileSync(out, JSON.stringify(report, null, 2));
  };
  step('started', process.pid);
  try {
    const ext = vscode.extensions.all.find(e => e.id.toLowerCase() === 'megagit.megagit');
    if (!ext) throw new Error('extension not found');
    await ext.activate();
    step('activated', { version: ext.packageJSON.version, ide: vscode.env.appName + ' ' + vscode.version });
    const commands = (await vscode.commands.getCommands(true)).filter(c => c.startsWith('megagit.'));
    step('commands', commands.length);
    const waitFor = async (what, check) => {
      for (let i = 0; i < 60; i++) {
        const st = await vscode.commands.executeCommand('megagit.debugState');
        if (check(st)) return st;
        await sleep(250);
      }
      throw new Error('timeout: ' + what + ' ' + JSON.stringify(await vscode.commands.executeCommand('megagit.debugState')));
    };
    let st = await waitFor('repositories', s => s.repos.length > 0 && s.repos.every(r => r.refs > 0));
    step('repos', st.repos);
    await vscode.commands.executeCommand('megagit.showCommit');
    st = await waitFor('commit view', s => s.served['commit.init'] > 0);
    await vscode.commands.executeCommand('megagit.showLog');
    st = await waitFor('log view', s => s.served['log.init'] > 0 && s.served['log.load'] > 0);
    await vscode.commands.executeCommand('megagit.guide', 'undo-commit');
    st = await waitFor('guide', s => s.served['guide.init'] > 0);
    step('views', st.served);
    step('status', [st.status, st.statusSync, st.statusChanges]);
    step('language', { setting: st.lang, sample: st.sample });
    // A diff document from history must be readable.
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath.split('\\').join('/');
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: 'megagit', path: '/README.md', query: JSON.stringify({ repo: root, ref: 'HEAD', path: 'README.md' }) }));
    step('content', doc.getText().slice(0, 40));
    if (!doc.getText()) throw new Error('empty history document');
    // Annotate the README.
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(root + '/README.md'));
    await vscode.commands.executeCommand('megagit.annotate');
    step('annotate', editor.document.lineCount);
    await vscode.commands.executeCommand('megagit.compareWithHead', vscode.Uri.file(root + '/README.md'));
    await sleep(500);
    step('diff tab', vscode.window.tabGroups.activeTabGroup.activeTab && vscode.window.tabGroups.activeTabGroup.activeTab.label);
    report.ok = true;
  } catch (e) {
    report.error = String((e && e.stack) || e);
  }
  if (out) fs.writeFileSync(out, JSON.stringify(report, null, 2));
  if (!report.ok) throw new Error(report.error);
};
