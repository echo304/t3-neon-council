(() => {
  const S = window.GEMINI_COUNCIL_SELECTORS;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function findFirst(selectors, root = document) {
    for (const sel of selectors) {
      const el = root.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function isVisible(el) {
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function checkNeedsSignIn() {
    if (location.hostname.includes('accounts.google.com')) return true;
    const el = findFirst(S.signInIndicators);
    return Boolean(el && isVisible(el));
  }

  function checkRateLimited() {
    const bodyText = document.body?.innerText || '';
    return S.rateLimitTextPatterns.some((re) => re.test(bodyText));
  }

  async function trySelectTaskModeAndNeon() {
    // 1. Task Mode 토글이 보이면 활성화 시도
    const taskBtn = findFirst(S.taskModeButtons);
    if (taskBtn && isVisible(taskBtn)) {
      const isSelected =
        taskBtn.getAttribute('aria-selected') === 'true' ||
        taskBtn.getAttribute('aria-pressed') === 'true';
      if (!isSelected) {
        taskBtn.click();
        await sleep(600);
      }
    }

    // 2. 모델 선택기에서 Neon 선택 시도 (이미 Neon이면 패스)
    const picker = findFirst(S.modelPickerButtons);
    if (picker && isVisible(picker)) {
      const pickerText = picker.innerText || picker.getAttribute('aria-label') || '';
      const alreadyNeon = S.neonMenuItemPatterns.some((re) => re.test(pickerText));
      if (!alreadyNeon) {
        picker.click();
        await sleep(500);
        const menuItems = Array.from(document.querySelectorAll('[role="menuitem"], [role="option"], button'));
        const neonItem = menuItems.find((item) => {
          if (!isVisible(item)) return false;
          const text = item.innerText || item.getAttribute('aria-label') || '';
          return S.neonMenuItemPatterns.some((re) => re.test(text));
        });
        if (neonItem) {
          neonItem.click();
          await sleep(500);
        }
      }
    }
  }

  function getLatestResponseText() {
    for (const sel of S.responseContainers) {
      const nodes = document.querySelectorAll(sel);
      if (nodes.length > 0) {
        const last = nodes[nodes.length - 1];
        const text = (last.innerText || last.textContent || '').trim();
        if (text.length > 0) return text;
      }
    }
    return '';
  }

  function isStreaming() {
    const indicator = findFirst(S.streamingIndicators);
    return Boolean(indicator && isVisible(indicator));
  }

  async function injectAndSubmitPrompt(prompt) {
    const input = findFirst(S.promptInputs);
    if (!input || !isVisible(input)) {
      throw new Error('프롬프트 입력창을 찾을 수 없습니다. selectors.js를 확인하세요.');
    }

    input.focus();
    await sleep(250);

    if (input.tagName === 'TEXTAREA' || input.tagName === 'INPUT') {
      input.value = prompt;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      // contenteditable rich-textarea
      input.textContent = prompt;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
    }

    await sleep(450);

    const submitBtn = findFirst(S.submitButtons);
    if (submitBtn && isVisible(submitBtn) && !submitBtn.disabled) {
      submitBtn.click();
    } else {
      // Fallback: Enter key
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true })
      );
    }
  }

  function waitForCompletion(previousText, timeoutMs = 360_000) {
    return new Promise((resolve, reject) => {
      const startTime = Date.now();
      let lastObservedText = previousText;
      let lastChangeTime = Date.now();
      let sawNewContent = false;

      const check = () => {
        if (checkNeedsSignIn()) {
          cleanup();
          resolve({ status: 'NEEDS_USER', reason: 'Google 로그인이 필요합니다.' });
          return;
        }
        if (checkRateLimited()) {
          cleanup();
          resolve({ status: 'RATE_LIMITED', reason: 'Gemini 사용량/속도 제한 배너가 감지되었습니다.' });
          return;
        }

        const currentText = getLatestResponseText();
        const streaming = isStreaming();

        if (currentText && currentText !== previousText) {
          sawNewContent = true;
          if (currentText !== lastObservedText) {
            lastObservedText = currentText;
            lastChangeTime = Date.now();
          }
        }

        // 새 응답이 나타났고, 스트리밍이 끝난 상태에서 3.5초 동안 텍스트 변화가 없으면 완료로 간주
        const stableMs = Date.now() - lastChangeTime;
        if (sawNewContent && !streaming && stableMs >= 3500) {
          cleanup();
          resolve({ status: 'COMPLETED', text: lastObservedText });
          return;
        }

        if (Date.now() - startTime >= timeoutMs) {
          cleanup();
          if (sawNewContent && lastObservedText) {
            resolve({ status: 'COMPLETED', text: lastObservedText });
          } else {
            reject(new Error('응답 완료 대기 시간이 초과되었습니다.'));
          }
        }
      };

      const observer = new MutationObserver(() => check());
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      const interval = setInterval(check, 1000);

      function cleanup() {
        observer.disconnect();
        clearInterval(interval);
      }
    });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || msg.type !== 'EXECUTE_TASK') return false;

    (async () => {
      try {
        if (checkNeedsSignIn()) {
          sendResponse({ status: 'NEEDS_USER', reason: 'gemini.google.com 로그인이 필요합니다.' });
          return;
        }
        if (checkRateLimited()) {
          sendResponse({ status: 'RATE_LIMITED', reason: '사용량/속도 제한 상태입니다.' });
          return;
        }

        await trySelectTaskModeAndNeon();
        const beforeText = getLatestResponseText();
        await injectAndSubmitPrompt(msg.prompt);
        const outcome = await waitForCompletion(beforeText);
        sendResponse(outcome);
      } catch (err) {
        sendResponse({ status: 'FAILED', error: err?.message || String(err) });
      }
    })();

    return true; // keep message channel open for async response
  });
})();
