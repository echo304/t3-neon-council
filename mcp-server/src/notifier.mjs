import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';

function escapeAppleScript(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function notifyMacOS(title, message) {
  if (process.platform !== 'darwin') return;
  const script = `display notification "${escapeAppleScript(message)}" with title "${escapeAppleScript(title)}"`;
  execFile('osascript', ['-e', script], () => {
    // Best-effort notification; ignore errors
  });
}

export function formatCouncilReport(job) {
  const lines = [
    `# 조언자 위원회 리포트 (${job.id})`,
    '',
    `- **상태**: ${job.status}`,
    `- **생성 시각**: ${job.createdAt}`,
    `- **완료 시각**: ${job.completedAt || '진행 중'}`,
    `- **워크스페이스**: \`${job.workspaceRoot}\``,
    '',
    '## 검토 요청',
    job.question,
    ''
  ];

  for (const task of job.tasks) {
    lines.push(`## ${task.advisorName} (\`${task.advisorId}\`)`);
    if (task.advisorFocus) {
      lines.push(`- **담당 관점**: ${task.advisorFocus.split('\n')[0]}`);
    }
    lines.push(`- **상태**: ${task.status}`);
    if (task.completedAt) {
      lines.push(`- **완료 시각**: ${task.completedAt}`);
    }
    if (task.error) {
      lines.push(`- **참고/오류**: ${task.error}`);
    }
    lines.push('');
    lines.push(task.result ? task.result : '_(응답 없음)_');
    lines.push('');
  }

  return lines.join('\n');
}

export async function persistCouncilReport(job) {
  const councilDir = path.join(job.workspaceRoot, '.council');
  await fs.mkdir(councilDir, { recursive: true });
  const markdown = formatCouncilReport(job);
  const reportPath = path.join(councilDir, `${job.id}.md`);
  const latestPath = path.join(councilDir, 'latest.md');
  await fs.writeFile(reportPath, markdown, 'utf8');
  await fs.writeFile(latestPath, markdown, 'utf8');
  return reportPath;
}
