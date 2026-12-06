/**
 * gemini.google.com DOM 셀렉터 격리 어댑터
 * Google 웹 UI가 변경되면 이 파일의 셀렉터만 업데이트하면 됩니다.
 */
window.GEMINI_COUNCIL_SELECTORS = {
  // 로그인 필요 상태 감지 (로그인 버튼/링크 또는 로그인 페이지 리다이렉트)
  signInIndicators: [
    'a[href*="accounts.google.com/ServiceLogin"]',
    'button[aria-label*="Sign in"]',
    'button[aria-label*="로그인"]'
  ],

  // 사용량/속도 제한 안내 감지 키워드
  rateLimitTextPatterns: [
    /usage limit/i,
    /too many requests/i,
    /try again later/i,
    /사용량 한도/,
    /요청이 너무 많/,
    /잠시 후 다시 시도/
  ],

  // Chat <-> Task 모드 토글 버튼 후보
  taskModeButtons: [
    'button[aria-label*="Task"]',
    'button[aria-label*="태스크"]',
    'button[aria-label*="작업"]',
    '[role="tab"][aria-label*="Task"]',
    '[role="tab"][aria-label*="태스크"]'
  ],

  // 모델 선택기 버튼 및 Neon 항목 후보
  modelPickerButtons: [
    'button[data-test-id="bard-mode-menu-button"]',
    'button[aria-label*="model"]',
    'button[aria-label*="모델"]',
    'button[aria-haspopup="menu"]'
  ],
  neonMenuItemPatterns: [/neon/i, /네온/],

  // 프롬프트 입력창 (rich text contenteditable 또는 textarea)
  promptInputs: [
    'rich-textarea div[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
    'textarea[aria-label*="Enter a prompt"]',
    'textarea[aria-label*="프롬프트"]',
    'textarea'
  ],

  // 전송 버튼
  submitButtons: [
    'button[aria-label="Send message"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="전송"]',
    'button[aria-label*="보내기"]',
    'button.send-button'
  ],

  // 응답 생성 중(스트리밍 중)임을 나타내는 중지 버튼 / 스피너
  streamingIndicators: [
    'button[aria-label*="Stop"]',
    'button[aria-label*="중지"]',
    'button[aria-label*="멈추기"]',
    '[data-test-id="stop-button"]',
    '.loading-indicator'
  ],

  // 모델 응답 본문 컨테이너 (가장 마지막 요소의 텍스트를 수집)
  responseContainers: [
    'model-response .markdown',
    'message-content .markdown',
    '.model-response-text',
    'model-response',
    '[data-message-author-role="model"]'
  ]
};
