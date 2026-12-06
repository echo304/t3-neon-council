import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'target',
  '.turbo',
  '.council',
  '__pycache__',
  '.venv'
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.pdf',
  '.zip', '.tar', '.gz', '.dmg', '.wasm', '.exe', '.dylib', '.so',
  '.mp4', '.mov', '.mp3', '.wav', '.woff', '.woff2', '.ttf'
]);

async function runGit(args, cwd) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      maxBuffer: 4 * 1024 * 1024
    });
    return stdout.trim();
  } catch {
    return '';
  }
}

async function expandPaths(workspaceRoot, rawPaths, maxFiles = 40) {
  const collected = [];

  async function walk(targetPath) {
    if (collected.length >= maxFiles) return;
    let stat;
    try {
      stat = await fs.stat(targetPath);
    } catch {
      return;
    }

    if (stat.isFile()) {
      const ext = path.extname(targetPath).toLowerCase();
      if (!BINARY_EXTS.has(ext)) {
        collected.push(targetPath);
      }
      return;
    }

    if (stat.isDirectory()) {
      const entries = await fs.readdir(targetPath, { withFileTypes: true });
      for (const entry of entries) {
        if (collected.length >= maxFiles) break;
        if (IGNORED_DIRS.has(entry.name)) continue;
        await walk(path.join(targetPath, entry.name));
      }
    }
  }

  for (const p of rawPaths) {
    const resolved = path.isAbsolute(p) ? p : path.resolve(workspaceRoot, p);
    await walk(resolved);
  }

  return collected;
}

export async function collectWorkspaceContext({
  workspaceRoot = process.cwd(),
  filePaths = [],
  includeGitDiff = true,
  maxBytes = 100_000
}) {
  const sections = [];
  let usedBytes = 0;

  const appendSection = (header, body) => {
    if (!body) return;
    const block = `### ${header}\n${body}\n`;
    const blockBytes = Buffer.byteLength(block, 'utf8');
    if (usedBytes + blockBytes <= maxBytes) {
      sections.push(block);
      usedBytes += blockBytes;
    } else {
      const remaining = Math.max(0, maxBytes - usedBytes - 120);
      if (remaining > 200) {
        const sliced = Buffer.from(body, 'utf8').subarray(0, remaining).toString('utf8');
        sections.push(`### ${header}\n${sliced}\n... [truncated due to context size limit]\n`);
        usedBytes = maxBytes;
      }
    }
  };

  appendSection('Workspace Root', workspaceRoot);

  if (includeGitDiff) {
    const status = await runGit(['status', '--short'], workspaceRoot);
    if (status) appendSection('Git Status', '```\n' + status + '\n```');

    const staged = await runGit(['diff', '--cached'], workspaceRoot);
    if (staged) appendSection('Git Diff (Staged)', '```diff\n' + staged + '\n```');

    const unstaged = await runGit(['diff'], workspaceRoot);
    if (unstaged) appendSection('Git Diff (Unstaged)', '```diff\n' + unstaged + '\n```');
  }

  if (Array.isArray(filePaths) && filePaths.length > 0) {
    const files = await expandPaths(workspaceRoot, filePaths);
    for (const filePath of files) {
      if (usedBytes >= maxBytes) break;
      try {
        const content = await fs.readFile(filePath, 'utf8');
        const rel = path.relative(workspaceRoot, filePath) || filePath;
        const ext = path.extname(filePath).replace(/^\./, '');
        appendSection(`File: ${rel}`, '```' + ext + '\n' + content + '\n```');
      } catch {
        // Ignore unreadable files
      }
    }
  }

  if (sections.length === 1) {
    appendSection('Note', '지정된 파일이나 Git 변경 사항이 없어 질문 내용만으로 검토를 진행합니다.');
  }

  return sections.join('\n');
}
