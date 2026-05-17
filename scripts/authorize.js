/* 
    (needs patch) 
    IMPLEMENTATION OF AUTHENTICATION ROUTE AFTER REDIRECT FROM GITHUB.
*/

const localAuth = {
  /**
   * Initialize
   */
  init() {
    this.KEY = 'BaekjoonHub_token';
    this.ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
    this.AUTHORIZATION_URL = 'https://github.com/login/oauth/authorize';
    this.CLIENT_ID = '975f8d5cf6686dd1faed';
    this.CLIENT_SECRET = '934b2bfc3bb3ad239bc67bdfa81a378b1616dd1e';
    this.REDIRECT_URL = 'https://github.com/'; // for example, https://github.com
    this.SCOPES = ['repo'];
  },

  /**
   * Parses Access Code
   *
   * @param url The url containing the access code.
   */
  parseAccessCode(url) {
    if (url.match(/\?error=(.+)/)) {
      chrome.tabs.getCurrent(function (tab) {
        chrome.tabs.remove(tab.id, function () {});
      });
    } else {
      // eslint-disable-next-line
      const accessCode = url.match(/\?code=([\w\/\-]+)/);
      if (accessCode) {
        this.requestToken(accessCode[1]);
      }
    }
  },

  /**
   * Request Token
   *
   * @param code The access code returned by provider.
   */
  requestToken(code) {
    const that = this;
    const data = new FormData();
    data.append('client_id', this.CLIENT_ID);
    data.append('client_secret', this.CLIENT_SECRET);
    data.append('code', code);

    const fail = (reason) => {
      console.error('[AlgoHub] GitHub 토큰 교환 실패:', reason);
      chrome.runtime.sendMessage({
        closeWebPage: true,
        isSuccess: false,
      });
    };

    const xhr = new XMLHttpRequest();
    xhr.addEventListener('readystatechange', function () {
      if (xhr.readyState !== 4) return;
      if (xhr.status !== 200) {
        fail(`HTTP ${xhr.status}: ${xhr.responseText}`);
        return;
      }
      // GitHub은 200이어도 에러 시 `error=...` 본문을 반환한다.
      // Accept: application/json 을 보냈으므로 우선 JSON으로 파싱한다.
      let token = null;
      const body = xhr.responseText || '';
      try {
        const json = JSON.parse(body);
        if (json && json.access_token) token = json.access_token;
        else if (json && json.error) {
          fail(`${json.error}: ${json.error_description || ''}`);
          return;
        }
      } catch (e) {
        // JSON이 아니면 폼인코딩 폴백 (access_token=... 또는 error=...)
        const m = body.match(/access_token=([^&]*)/);
        if (m) token = m[1];
        else {
          const em = body.match(/error=([^&]*)/);
          fail(em ? decodeURIComponent(em[1]) : `예상치 못한 응답: ${body.slice(0, 200)}`);
          return;
        }
      }
      if (!token) {
        fail(`토큰 없음: ${body.slice(0, 200)}`);
        return;
      }
      that.finish(token);
    });
    xhr.open('POST', this.ACCESS_TOKEN_URL, true);
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.send(data);
  },

  /**
   * Finish
   *
   * @param token The OAuth2 token given to the application from the provider.
   */
  finish(token) {
    /* Get username */
    // To validate user, load user object from GitHub.
    const AUTHENTICATION_URL = 'https://api.github.com/user';

    const xhr = new XMLHttpRequest();
    xhr.addEventListener('readystatechange', function () {
      if (xhr.readyState === 4) {
        if (xhr.status === 200) {
          const username = JSON.parse(xhr.responseText).login;
          chrome.runtime.sendMessage({
            closeWebPage: true,
            isSuccess: true,
            token,
            username,
            KEY: this.KEY,
          });
        }
      }
    });
    xhr.open('GET', AUTHENTICATION_URL, true);
    xhr.setRequestHeader('Authorization', `token ${token}`);
    xhr.send();
  },
};

localAuth.init(); // load params.
const link = window.location.href;

/* Check for open pipe */
if (window.location.host === 'github.com') {
  chrome.storage.local.get('pipe_baekjoonhub', (data) => {
    if (data && data.pipe_baekjoonhub) {
      localAuth.parseAccessCode(link);
    }
  });
}
