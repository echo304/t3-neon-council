import readline from 'node:readline';
import { DEFAULT_LENSES, PRESET_ADVISORS, MAX_FOCUSES } from './personas.mjs';

const SERVER_INFO = {
  name: 't3-neon-council',
  version: '0.1.0'
};

const TOOLS = [
  {
    name: 'summon_council',
    description:
      '로컬 파일과 Git diff를 수집해 Chrome의 gemini.google.com(Gemini 4 Neon) 조언자 위원회에 순차적·자연스러운 지연 간격으로 검토를 요청합니다. 비동기로 즉시 job_id를 반환합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: '조언자 위원회에 검토를 요청할 핵심 질문이나 설계 주제'
        },
        workspace_root: {
          type: 'string',
          description: '로컬 프로젝트 루트 경로 (생략 시 현재 작업 디렉터리 사용)'
        },
        file_paths: {
          type: 'array',
          items: { type: 'string' },
          description: '위원회에 함께 전달할 파일 또는 디렉터리 경로 목록'
        },
        include_git_diff: {
          type: 'boolean',
          description: 'git status 및 staged/unstaged diff 포함 여부 (기본값: true)'
        },
        focuses: {
          type: 'array',
          items: { type: 'string' },
          maxItems: MAX_FOCUSES,
          description: [
            '조언자별 담당 관점 (권장, 2~3개). 조언자 1명당 관점 1개가 배정됩니다.',
            'question의 주제 안에서 서로 겹치지 않는 시각으로 나누세요. 주제를 벗어난 관점(예: 성능 질문에 보안 관점)은 넣지 마세요.',
            '예) "API가 느리다" → ["핫패스의 알고리즘·자료구조", "DB 쿼리·N+1·네트워크 왕복 등 I/O", "병렬화·캐싱으로 피할 수 있는 작업"]',
            '지정하면 advisors는 무시됩니다. 둘 다 생략하면 접근 방식별 기본 관점(defects, challenger, minimal_fix)을 씁니다.'
          ].join(' ')
        },
        advisors: {
          type: 'array',
          items: {
            type: 'string',
            enum: [...DEFAULT_LENSES, ...PRESET_ADVISORS].map((a) => a.id)
          },
          description:
            '미리 정의된 조언자 ID 목록. 기본 관점: defects, challenger, minimal_fix. 영역 프리셋: architect, security_edge, simplifier (요청이 그 영역일 때만 사용).'
        },
        min_delay_sec: {
          type: 'number',
          description: '조언자 요청 간 최소 지연(초, 기본값 8)'
        },
        max_delay_sec: {
          type: 'number',
          description: '조언자 요청 간 최대 지연(초, 기본값 22)'
        }
      },
      required: ['question']
    }
  },
  {
    name: 'get_council_status',
    description: 'Chrome 확장 연결 상태와 조언자 위원회 작업 진행 상황을 조회합니다.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: '조회할 특정 job_id (생략 시 최근 작업 목록 전체 반환)'
        }
      }
    }
  },
  {
    name: 'get_council_result',
    description: '완료된(또는 진행 중인) 조언자 위원회의 전체 Markdown 리포트를 가져옵니다.',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: {
          type: 'string',
          description: '결과를 가져올 job_id (생략 시 가장 최근 작업 반환)'
        }
      }
    }
  },
  {
    name: 'list_advisors',
    description: '기본 관점·영역 프리셋 조언자 목록과 현재 요청 간격(Pacing) 정책을 확인합니다.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'resume_council',
    description: 'Chrome 탭에서 로그인이나 사용자 확인을 마친 뒤 일시정지된 위원회 큐를 재개합니다.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  }
];

function writeJsonRpc(payload) {
  process.stdout.write(JSON.stringify(payload) + '\n');
}

export function startMcpStdioServer(dispatcher) {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    const { id, method, params } = req;

    // Notifications (no id) require no response
    if (id === undefined || id === null) {
      return;
    }

    try {
      if (method === 'initialize') {
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO
          }
        });
        return;
      }

      if (method === 'ping') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      if (method === 'tools/list') {
        writeJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }

      if (method === 'tools/call') {
        const toolName = params?.name;
        const args = params?.arguments || {};
        const output = await handleToolCall(toolName, args, dispatcher);
        writeJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output, null, 2) }]
          }
        });
        return;
      }

      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` }
      });
    } catch (err) {
      writeJsonRpc({
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal error' }
      });
    }
  });

  return rl;
}

async function handleToolCall(name, args, dispatcher) {
  switch (name) {
    case 'summon_council':
      if (!args.question) throw new Error('question 파라미터가 필요합니다.');
      return dispatcher.summon({
        question: args.question,
        workspaceRoot: args.workspace_root || process.cwd(),
        filePaths: args.file_paths || [],
        includeGitDiff: args.include_git_diff !== false,
        advisors: args.advisors,
        focuses: args.focuses,
        minDelaySec: args.min_delay_sec,
        maxDelaySec: args.max_delay_sec
      });

    case 'get_council_status': {
      const status = dispatcher.getStatus(args.job_id);
      if (!status) return { error: `작업을 찾을 수 없습니다: ${args.job_id}` };
      return status;
    }

    case 'get_council_result': {
      const res = dispatcher.getResult(args.job_id);
      if (!res) return { error: '조회할 위원회 결과가 아직 없습니다.' };
      return res.markdown;
    }

    case 'list_advisors':
      return {
        defaultLenses: DEFAULT_LENSES.map(({ id, name: advisorName, role }) => ({ id, name: advisorName, role })),
        presets: PRESET_ADVISORS.map(({ id, name: advisorName, role }) => ({ id, name: advisorName, role })),
        customFocuses: `summon_council의 focuses로 질문에 맞는 관점을 최대 ${MAX_FOCUSES}개 직접 지정할 수 있습니다.`,
        pacingPolicy: {
          minDelaySeconds: dispatcher.policy.minDelayMs / 1000,
          maxDelaySeconds: dispatcher.policy.maxDelayMs / 1000,
          throttleCooldownSeconds: dispatcher.policy.throttleCooldownMs / 1000
        }
      };

    case 'resume_council':
      return dispatcher.resumeFromUserPause();

    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
