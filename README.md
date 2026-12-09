# T3 Neon Council (Zero-Fork)

T3 Code 원본을 포크하거나 수정하지 않고, **T3 Code 데스크탑 앱**에서 로컬 전체 파일과 Git diff를 수집해 **Chrome의 `gemini.google.com` (Gemini 4 Neon) 조언자 위원회**를 순차적·자연스러운 지연 간격으로 호출하고 결과를 다시 T3 Code 앱으로 받아보는 2-컴포넌트 프로젝트입니다.

- **의존성 0개 (`npm install` 불필요)**: Node.js 18+ 내장 모듈만으로 동작하는 로컬 MCP 서버 + RFC 6455 WebSocket 브리지
- **추가 로그인 0회**: 평소 사용 중인 Chrome 로그인 세션을 그대로 활용 (`Council` 접힌 탭 그룹에서 백그라운드 실행)
- **Paced Sequential Queue**: 조언자 간 랜덤 지연(기본 8~22초), 속도 제한 감지 시 자동 쿨다운(120초), 로그인/확인 필요 시 일시정지 후 해당 탭 자동 포커스(HITL)

---

## 1. Chrome 확장프로그램 로드 (1회)

1. Chrome에서 `chrome://extensions` 열기
2. 우측 상단 **개발자 모드(Developer mode)** 켜기
3. **압축 해제된 확장 프로그램을 로드합니다** 클릭 → 이 프로젝트의 `chrome-extension/` 폴더 선택
4. 평소처럼 Chrome에서 `https://gemini.google.com`에 로그인되어 있는지 확인

---

## 2. T3 Code에서 사용하는 코딩 에이전트에 MCP 서버 등록

T3 Code 데스크탑 앱이 구동하는 에이전트(Claude Code, Codex 등)에 로컬 `mcp-server/src/index.mjs`를 stdio MCP 서버로 등록합니다.

### Claude Code 예시 (`~/.claude.json` 또는 프로젝트 `.mcp.json`)
```json
{
  "mcpServers": {
    "t3-neon-council": {
      "command": "node",
      "args": ["/절대/경로/t3-neon-council/mcp-server/src/index.mjs"],
      "env": {
        "COUNCIL_WS_PORT": "43773",
        "COUNCIL_MIN_DELAY_MS": "8000",
        "COUNCIL_MAX_DELAY_MS": "22000"
      }
    }
  }
}
```

> **참고**: 기본 지연 시간은 `env`의 `COUNCIL_MIN_DELAY_MS`, `COUNCIL_MAX_DELAY_MS`로 조정할 수 있습니다.
>
> **여러 세션 동시 사용**: 세션마다 MCP 서버가 하나씩 뜨며, 각 서버는 `COUNCIL_WS_PORT`(기본 43773)부터 `COUNCIL_WS_PORT_RANGE`(기본 10)개 범위에서 비어 있는 첫 포트를 사용합니다. 확장은 범위의 모든 포트에 연결하고, 여러 세션의 조언자 작업을 한 번에 하나씩(작업 간 최소 8초 간격) 실행합니다. 포트나 범위를 바꾸면 `chrome-extension/background.js` 상단의 `WS_BASE_PORT`, `WS_PORT_RANGE`도 함께 맞춰주세요.

---

## 3. T3 Code 데스크탑 앱에서 사용하는 법

T3 Code 데스크탑 앱에서 평소처럼 작업하다가 다음과 같이 말하면 됩니다.

- **위원회 소집**:
  > *"주문 목록 API가 느린데, 관련 diff랑 `src/orders/` 묶어서 `t3-neon-council` 위원회에 물어봐 줘."*
  - `summon_council` 도구가 1초 안에 `job_id`를 반환하고, Chrome 백그라운드의 `Council` 탭 그룹에서 조언자들이 순차적으로 실행됩니다.
- **조언자 관점 정하기**: 중복 없는 리뷰를 받기 위해 조언자마다 관점을 하나씩 맡깁니다. 모든 조언자는 질문 범위 안에서만 답하고, 문제가 없으면 "특이사항 없음"으로 짧게 답합니다.
  - `focuses` (권장): 호출하는 에이전트가 질문을 겹치지 않는 시각 2~3개로 나눠 넘깁니다. 예) 성능 질문 → 핫패스 알고리즘 / DB·네트워크 I/O / 병렬화·캐싱
  - 생략 시 기본값: 접근 방식별 3명 — 결함·원인 분석(`defects`), 전제 검토·대안 설계(`challenger`), 최소 수정안(`minimal_fix`)
  - 영역 프리셋: `advisors`로 `architect`, `security_edge`, `simplifier`를 명시적으로 지정할 수 있습니다.
- **완료 알림 & 결과 수신**:
  - 모든 조언자 검토가 끝나면 macOS 알림센터로 완료 알림이 뜨고, 프로젝트 루트의 `.council/latest.md`(및 `.council/<job_id>.md`)에 전체 리포트가 저장됩니다.
  - T3 Code 데스크탑 앱에서 *"위원회 결과 가져와서 반영할 부분 정리해 줘"*라고 하면 `get_council_result`로 바로 받아봅니다.

---

## 4. `gemini.google.com` UI 변경 시 유지보수

Google 웹 프론트엔드의 DOM 구조가 바뀌어 입력창이나 전송 버튼이 잡히지 않을 때는 **`chrome-extension/selectors.js` 파일 하나만 수정**한 뒤 `chrome://extensions`에서 새로고침 버튼을 누르면 됩니다.

## 5. 로컬 통합 테스트 실행

```bash
cd mcp-server
npm test
```
