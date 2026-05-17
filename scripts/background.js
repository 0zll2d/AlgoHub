/*
  알고리즘 분류용 고정 taxonomy와 GitHub Models 프롬프트/출력 정제 유틸.
  목록을 고정해 폴더 난립을 막고, solved.ac식 한국어 어휘를 사용한다.
*/
const ALGORITHM_TAXONOMY = [
  '구현',
  '그리디',
  '브루트포스',
  '정렬',
  '이분탐색',
  '매개변수탐색',
  '투포인터',
  '슬라이딩윈도우',
  '누적합',
  'DP',
  '비트마스킹',
  '백트래킹',
  'DFS',
  'BFS',
  '최단경로',
  '플로이드워셜',
  '다익스트라',
  '위상정렬',
  'MST',
  '분리집합',
  '트리',
  '세그먼트트리',
  'LIS',
  '문자열',
  '해시',
  '스택큐',
  '우선순위큐',
  '수학',
  '조합론',
  '기하',
  '시뮬레이션',
  '기타',
];

// "기타"는 모델의 저신뢰 탈출구. 폴더로 만들지 않고 원래 경로 폴백을 트리거한다.
const ALGO_TAXONOMY_FALLBACK = '기타';

/**
 * GitHub Models chat/completions 용 messages 배열을 생성한다.
 * primary/techniques는 반드시 고정 목록에서만 선택하도록 강제한다.
 */
function buildClassificationMessages(code, language, title, description) {
  const list = ALGORITHM_TAXONOMY.join(', ');
  const plainDesc = String(description || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 1500);
  const system =
    '너는 알고리즘 문제 풀이 코드를 분석해 사용된 알고리즘을 분류하는 분류기다. '
    + '아래 고정 목록에 있는 라벨만 사용해야 하며, 목록에 없는 용어는 절대 만들지 마라. '
    + `목록: [${list}]. `
    + 'primary는 풀이의 핵심 알고리즘 1개, techniques는 함께 쓰인 보조 기법(목록 내, 최대 4개, 없으면 빈 배열). '
    + `핵심 알고리즘을 특정하기 어렵거나 확신이 없으면 primary는 "${ALGO_TAXONOMY_FALLBACK}". `
    + '반드시 JSON 객체만 출력한다: {"primary": "<라벨>", "techniques": ["<라벨>", ...]}';
  const user =
    `문제 제목: ${title || ''}\n`
    + `언어: ${language || ''}\n`
    + (plainDesc ? `문제 설명: ${plainDesc}\n` : '')
    + `\n풀이 코드:\n\`\`\`\n${String(code || '').slice(0, 8000)}\n\`\`\``;
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/**
 * 모델 출력(JSON 문자열 또는 객체)을 taxonomy 화이트리스트로 정제한다.
 * primary가 목록에 없거나 "기타"이면 { ok: false } → 호출측에서 원래 경로 폴백.
 */
function sanitizeClassification(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      const match = raw.match(/\{[\s\S]*\}/);
      obj = JSON.parse(match ? match[0] : raw);
    } catch (e) {
      return { ok: false };
    }
  }
  if (!obj || typeof obj !== 'object') return { ok: false };
  const allow = new Set(ALGORITHM_TAXONOMY);
  const primary = typeof obj.primary === 'string' ? obj.primary.trim() : '';
  if (!allow.has(primary) || primary === ALGO_TAXONOMY_FALLBACK) return { ok: false };
  const techniques = Array.isArray(obj.techniques)
    ? [...new Set(
        obj.techniques
          .map((t) => (typeof t === 'string' ? t.trim() : ''))
          .filter((t) => allow.has(t) && t !== ALGO_TAXONOMY_FALLBACK && t !== primary),
      )].slice(0, 4)
    : [];
  return { ok: true, primary, techniques };
}

let modelsAuthWarned = false;

/**
 * 제출 코드를 GitHub Models로 분석해 알고리즘을 분류한다.
 * 어떤 실패(네트워크/권한/파싱/타임아웃)든 { ok: false }를 반환해
 * 호출측에서 원래 경로로 폴백하도록 한다.
 */
async function classifyAlgorithm({ token, code, language, title, description } = {}) {
  if (!token || !code) return { ok: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch('https://models.github.ai/inference/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        model: 'openai/gpt-4o-mini',
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: buildClassificationMessages(code, language, title, description),
      }),
      signal: controller.signal,
    });
    if (res.status === 401 || res.status === 403) {
      if (!modelsAuthWarned) {
        console.warn('GitHub Models 접근이 거부되었습니다(토큰 권한). 알고리즘 분류 없이 원래 경로로 업로드합니다.');
        modelsAuthWarned = true;
      }
      return { ok: false };
    }
    if (!res.ok) return { ok: false };
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!content) return { ok: false };
    return sanitizeClassification(content);
  } catch (e) {
    console.warn('classifyAlgorithm 실패', e);
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * solvedac 문제 데이터를 파싱해오는 함수. 429(Too Many Requests)를 만나면
 * 지수 backoff 후 재시도한다. 모든 재시도가 실패하면 null 반환.
 * @param {int} problemId
 */
async function SolvedApiCall(problemId) {
  const url = `https://solved.ac/api/v3/problem/show?problemId=${problemId}`;
  const maxRetries = 4;
  let lastErr = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const res = await fetch(url, { method: 'GET' });
      if (res.status === 429) {
        // Respect Retry-After 또는 지수 backoff (1s, 2s, 4s, 8s)
        const retryAfter = Number(res.headers.get('Retry-After'));
        const waitMs = (Number.isFinite(retryAfter) && retryAfter > 0)
          ? retryAfter * 1000
          : 1000 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
      if (!res.ok) {
        throw new Error(`solved.ac ${res.status}`);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
  console.warn('SolvedApiCall failed after retries', problemId, lastErr);
  return null;
}

function handleMessage(request, sender, sendResponse) {
  if (request && request.closeWebPage === true && request.isSuccess === true) {
    /* Set username */
    chrome.storage.local.set(
      { BaekjoonHub_username: request.username } /* , () => {
      window.localStorage.BaekjoonHub_username = request.username;
    } */,
    );

    /* Set token */
    chrome.storage.local.set(
      { BaekjoonHub_token: request.token } /* , () => {
      window.localStorage[request.KEY] = request.token;
    } */,
    );

    /* Close pipe */
    chrome.storage.local.set({ pipe_BaekjoonHub: false }, () => {
      console.log('Closed pipe.');
    });

    // chrome.tabs.getSelected(null, function (tab) {
    //   chrome.tabs.remove(tab.id);
    // });

    /* Go to onboarding for UX */
    const urlOnboarding = `chrome-extension://${chrome.runtime.id}/welcome.html`;
    chrome.tabs.create({ url: urlOnboarding, selected: true }); // creates new tab
  } else if (request && request.closeWebPage === true && request.isSuccess === false) {
    alert('Something went wrong while trying to authenticate your profile!');
    chrome.tabs.getSelected(null, function (tab) {
      chrome.tabs.remove(tab.id);
    });
  } else if (request && request.sender == "baekjoon" && request.task == "SolvedApiCall") {
    SolvedApiCall(request.problemId).then((res) => sendResponse(res));
    //sendResponse(SolvedApiCall(request.problemId))
  } else if (request && request.action === 'classifyAlgorithm') {
    classifyAlgorithm(request.payload || {}).then((res) => sendResponse(res));
  }
  return true;
}

chrome.runtime.onMessage.addListener(handleMessage);
