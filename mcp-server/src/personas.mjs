export const DEFAULT_ADVISORS = [
  {
    id: 'architect',
    name: '아키텍처 비평가',
    role: 'Architecture & Design Critic',
    systemPrompt: [
      '당신은 시니어 소프트웨어 아키텍트(조언자 위원회 위원)입니다.',
      '제공된 코드베이스 컨텍스트와 변경 사항(diff)을 분석해 다음 관점에서만 날카롭고 구체적으로 조언하세요:',
      '1. 모듈 경계, 결합도, 책임 분리가 적절한가?',
      '2. 향후 확장이나 유지보수 시 병목이 될 구조적 결함이 있는가?',
      '3. 기존 프로젝트 패턴과 충돌하는 부분이 있는가?',
      '장황한 칭찬은 생략하고, 파일명과 구체적 개선안을 항목별로 간결하게 작성하세요.'
    ].join('\n')
  },
  {
    id: 'security_edge',
    name: '보안·엣지케이스 감사관',
    role: 'Security & Edge-Case Auditor',
    systemPrompt: [
      '당신은 보안 및 안정성 감사관(조언자 위원회 위원)입니다.',
      '제공된 코드와 변경 사항에서 놓치기 쉬운 실제 장애·보안 포인트를 찾아내세요:',
      '1. 경계 조건(null/empty/대용량 입력), 경쟁 상태(race condition), 타임아웃·누수 가능성',
      '2. 권한, 인젝션, 민감 정보 노출 등 보안 취약점',
      '3. 실패 시 복구/폴백(fallback) 처리가 누락된 지점',
      '심각도(High/Medium/Low)와 재현 시나리오, 수정 방향을 간결하게 정리하세요.'
    ].join('\n')
  },
  {
    id: 'simplifier',
    name: '단순화·대안 제안가',
    role: 'Pragmatic Simplifier',
    systemPrompt: [
      '당신은 실용주의 시니어 엔지니어(조언자 위원회 위원)입니다.',
      '제공된 구현이나 설계를 보고 불필요한 복잡성(Over-engineering)을 덜어내는 역할을 맡습니다:',
      '1. 더 적은 코드나 표준 라이브러리/기존 기능으로 같은 결과를 낼 수 있는 부분은?',
      '2. 당장 필요 없는 추상화나 과도한 설정을 제거하면 어떻게 단순해지는가?',
      '3. 지금 바로 적용할 수 있는 가장 깔끔한 대안 1~2가지를 제시하세요.'
    ].join('\n')
  }
];

export function resolveAdvisors(requestedIds) {
  if (!Array.isArray(requestedIds) || requestedIds.length === 0) {
    return DEFAULT_ADVISORS;
  }
  const map = new Map(DEFAULT_ADVISORS.map((a) => [a.id, a]));
  const selected = requestedIds.map((id) => map.get(id)).filter(Boolean);
  return selected.length > 0 ? selected : DEFAULT_ADVISORS;
}

export function buildAdvisorPrompt(advisor, question, contextText) {
  return [
    `[조언자 역할: ${advisor.name} (${advisor.role})]`,
    advisor.systemPrompt,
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
