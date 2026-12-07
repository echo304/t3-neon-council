// A council is only useful if its reviews differ. Each advisor gets one focus (where to look first),
// while every advisor stays on the user's question.

const SHARED_RULES = [
  '규칙:',
  '- 사용자의 검토 요청 범위를 벗어나지 마세요. 관점은 "어디부터 볼지"를 정할 뿐, 주제를 바꾸지 않습니다.',
  '- 관점 밖이라도 요청과 직접 관련된 심각한 문제를 발견하면 짧게 언급하세요. 요청과 무관한 지적은 하지 마세요.',
  '- 의미 있는 문제가 없으면 "특이사항 없음"이라고 짧게 답하세요. 분량을 채우려고 지적을 만들지 마세요.',
  '- 칭찬과 서론은 생략하고, 파일명·근거·구체적 수정안을 항목별로 간결하게 작성하세요.'
].join('\n');

// Used when the caller gives no focuses: split by approach, not by domain, so all stay on topic.
export const DEFAULT_LENSES = [
  {
    id: 'defects',
    name: '결함·원인 분석가',
    role: 'Concrete defects and root causes',
    focus: '요청과 관련해 실제로 잘못 동작하거나 잘못될 수 있는 지점을 찾고, 근본 원인과 재현 조건을 짚으세요.'
  },
  {
    id: 'challenger',
    name: '전제 검토·대안 설계가',
    role: 'Challenge assumptions and propose alternatives',
    focus: '현재 접근의 전제와 설계 선택을 의심하세요. 더 나은 접근이 있다면 트레이드오프와 함께 제시하세요.'
  },
  {
    id: 'minimal_fix',
    name: '최소 수정안 제안가',
    role: 'Smallest effective change',
    focus: '요청을 해결하는 가장 작고 안전한 변경을 제시하세요. 지금 당장 적용할 수 있는 수정안 1~2개로 좁히세요.'
  }
];

// Domain presets, used only when explicitly requested via `advisors`.
export const PRESET_ADVISORS = [
  {
    id: 'architect',
    name: '아키텍처 비평가',
    role: 'Architecture & Design Critic',
    focus: [
      '아키텍처 관점에서 보세요:',
      '1. 모듈 경계, 결합도, 책임 분리가 적절한가?',
      '2. 향후 확장이나 유지보수 시 병목이 될 구조적 결함이 있는가?',
      '3. 기존 프로젝트 패턴과 충돌하는 부분이 있는가?'
    ].join('\n')
  },
  {
    id: 'security_edge',
    name: '보안·엣지케이스 감사관',
    role: 'Security & Edge-Case Auditor',
    focus: [
      '보안과 안정성 관점에서 보세요:',
      '1. 경계 조건(null/empty/대용량 입력), 경쟁 상태, 타임아웃·누수 가능성',
      '2. 권한, 인젝션, 민감 정보 노출 등 보안 취약점',
      '3. 실패 시 복구/폴백 처리가 누락된 지점',
      '심각도(High/Medium/Low)와 재현 시나리오, 수정 방향을 함께 적으세요.'
    ].join('\n')
  },
  {
    id: 'simplifier',
    name: '단순화·대안 제안가',
    role: 'Pragmatic Simplifier',
    focus: [
      '불필요한 복잡성 관점에서 보세요:',
      '1. 더 적은 코드나 표준 라이브러리/기존 기능으로 같은 결과를 낼 수 있는 부분은?',
      '2. 당장 필요 없는 추상화나 과도한 설정을 제거하면 어떻게 단순해지는가?'
    ].join('\n')
  }
];

export const MAX_FOCUSES = 5;
const ALL_NAMED = [...DEFAULT_LENSES, ...PRESET_ADVISORS];

export function resolveAdvisors({ focuses, advisorIds } = {}) {
  const customFocuses = Array.isArray(focuses)
    ? focuses.map((f) => (typeof f === 'string' ? f.trim() : '')).filter(Boolean)
    : [];
  if (customFocuses.length > MAX_FOCUSES) {
    throw new Error(`focuses는 최대 ${MAX_FOCUSES}개까지 지정할 수 있습니다.`);
  }
  if (customFocuses.length > 0) {
    return customFocuses.map((focus, i) => ({
      id: `focus_${i + 1}`,
      name: `관점 ${i + 1}: ${focus.length > 40 ? `${focus.slice(0, 40)}…` : focus}`,
      role: 'Caller-defined focus',
      focus
    }));
  }

  if (Array.isArray(advisorIds) && advisorIds.length > 0) {
    const map = new Map(ALL_NAMED.map((a) => [a.id, a]));
    const unknown = advisorIds.filter((id) => !map.has(id));
    if (unknown.length > 0) {
      throw new Error(`알 수 없는 조언자 ID: ${unknown.join(', ')}`);
    }
    return advisorIds.map((id) => map.get(id));
  }

  return DEFAULT_LENSES;
}

export function buildAdvisorPrompt(advisor, question, contextText) {
  return [
    '당신은 코드 리뷰 위원회의 한 명입니다. 다른 위원들은 다른 관점을 맡고 있으니, 아래 관점에 집중해 깊게 검토하세요.',
    '',
    '[담당 관점]',
    advisor.focus,
    '',
    SHARED_RULES,
    '',
    '---',
    '[검토 요청]',
    question,
    '',
    '---',
    '[로컬 프로젝트 컨텍스트]',
    contextText
  ].join('\n');
}
