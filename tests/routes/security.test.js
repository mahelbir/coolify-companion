import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {buildApp} from '../../src/build.js';
import {cookieNames} from '../setup/cookie-names.js';

const PASSWORD =
  'q8ZrT3vLm0XbN7kWp2YdH5sJc9GfR1aUe4VtB6nMx0QwE3zKy8PiO2lDg7hS5jCu';
const OTHER_PASSWORD =
  'Z1xC2vB3nM4aS5dF6gH7jK8lQ9wE0rTyUiOpLkJhGfDsAzXcVbNmQwErTyUiOp12';
const FORM = {'content-type': 'application/x-www-form-urlencoded'};

let app;
let loginApp;
let otherLoginApp;

beforeAll(async () => {
  app = buildApp({logger: false});
  loginApp = buildApp({logger: false}, {password: PASSWORD});
  otherLoginApp = buildApp({logger: false}, {password: OTHER_PASSWORD});
  await Promise.all([app.ready(), loginApp.ready(), otherLoginApp.ready()]);
});

afterAll(async () => {
  await Promise.all([app.close(), loginApp.close(), otherLoginApp.close()]);
});

function readCookie(response, name) {
  return response.cookies.find(item => item.name === name);
}

async function openLoginForm(target = loginApp, url = '/login') {
  const page = await target.inject({url});
  const token = /name="_csrf" value="([^"]+)"/.exec(page.body)[1];
  return {token, csrfCookie: readCookie(page, cookieNames.csrf).value};
}

async function logIn(password, {target = loginApp, next = ''} = {}) {
  const {token, csrfCookie} = await openLoginForm(target);
  return target.inject({
    method: 'POST',
    url: '/login',
    headers: FORM,
    payload: new URLSearchParams({_csrf: token, password, next}).toString(),
    cookies: {[cookieNames.csrf]: csrfCookie},
  });
}

async function signedInCookies(target = loginApp, password = PASSWORD) {
  const response = await logIn(password, {target});
  const name = cookieNames.session;
  return {[name]: readCookie(response, name).value};
}

describe('with a password', () => {
  it('sends a page request to the login page', async () => {
    const response = await loginApp.inject({url: '/settings?tab=1'});
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(
      `/login?next=${encodeURIComponent('/settings?tab=1')}`,
    );
  });

  it('sends an htmx request to the login page', async () => {
    const response = await loginApp.inject({
      url: '/updates',
      headers: {'hx-request': 'true'},
    });
    expect(response.statusCode).toBe(401);
    expect(response.headers['hx-redirect']).toBe('/login');
  });

  it('refuses a form post without a session', async () => {
    const response = await loginApp.inject({
      method: 'POST',
      url: '/settings/token',
      headers: FORM,
      payload: 'apiToken=secret',
    });
    expect(response.statusCode).toBe(401);
  });

  it.each(['/health', '/assets/favicon.svg', '/login'])(
    'keeps %s open',
    async url => {
      const response = await loginApp.inject({url});
      expect(response.statusCode).toBe(200);
    },
  );

  it('refuses a login without the CSRF token', async () => {
    const response = await loginApp.inject({
      method: 'POST',
      url: '/login',
      headers: FORM,
      payload: `password=${PASSWORD}`,
    });
    expect(response.statusCode).toBe(403);
  });

  it('refuses a wrong password', async () => {
    const response = await logIn('wrong');
    expect(response.statusCode).toBe(401);
    expect(response.body).toContain('Wrong password.');
    expect(readCookie(response, cookieNames.session)).toBeUndefined();
  });

  it('signs in and returns to the requested page', async () => {
    const response = await logIn(PASSWORD, {next: '/settings'});
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/settings');
    const session = readCookie(response, cookieNames.session);
    expect(session.httpOnly).toBe(true);
    expect(session.sameSite).toBe('Lax');

    const page = await loginApp.inject({
      url: '/settings',
      cookies: {[cookieNames.session]: session.value},
    });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('Log out');
    expect(page.body).not.toContain('Login is off');
  });

  it('returns to a page whose address has non-Latin letters', async () => {
    const response = await logIn(PASSWORD, {next: '/backups?q=şifre'});
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/backups?q=%C5%9Fifre');
  });

  it('never redirects to another site after login', async () => {
    const response = await logIn(PASSWORD, {next: '//evil.example'});
    expect(response.headers.location).toBe('/');
  });

  it('refuses a tampered session cookie', async () => {
    const value = (await signedInCookies())[cookieNames.session];
    const [payload, signature] = value.split(/\.(?=[^.]+$)/);
    const tampered = `${payload.replace(/^\d/, '9')}.${signature}`;
    const response = await loginApp.inject({
      url: '/settings',
      cookies: {[cookieNames.session]: tampered},
    });
    expect(response.statusCode).toBe(302);
  });

  it('refuses a session made with another password', async () => {
    const cookies = await signedInCookies(otherLoginApp, OTHER_PASSWORD);
    const response = await loginApp.inject({url: '/settings', cookies});
    expect(response.statusCode).toBe(302);
  });

  it('logs out', async () => {
    const cookies = await signedInCookies();
    const page = await loginApp.inject({url: '/settings', cookies});
    const token = /name="_csrf" value="([^"]+)"/.exec(page.body)[1];
    const response = await loginApp.inject({
      method: 'POST',
      url: '/logout',
      headers: FORM,
      payload: `_csrf=${token}`,
      cookies: {
        ...cookies,
        [cookieNames.csrf]: readCookie(page, cookieNames.csrf).value,
      },
    });
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/login');
    expect(readCookie(response, cookieNames.session).value).toBe('');
  });
});

describe('without a password', () => {
  it('serves pages without a login', async () => {
    const response = await app.inject({url: '/updates'});
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('Log out');
    expect(response.body).not.toContain('Login is off');
  });

  it('warns on the settings page', async () => {
    const response = await app.inject({url: '/settings'});
    expect(response.body).toContain('Login is off');
  });

  it('sends the login page home', async () => {
    const response = await app.inject({url: '/login'});
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/');
  });

  it('sends home to the settings page', async () => {
    const response = await app.inject({url: '/'});
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe('/settings');
  });

  it('answers an unknown path with a 404 page', async () => {
    const response = await app.inject({url: '/missing'});
    expect(response.statusCode).toBe(404);
    expect(response.body).toContain('Page not found');
  });
});

describe('csrf', () => {
  it('refuses a form post without a token', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/settings/token',
      payload: 'apiToken=secret',
      headers: FORM,
    });
    expect(response.statusCode).toBe(403);
  });

  it('accepts a form post with the token from the page', async () => {
    const page = await app.inject({url: '/settings'});
    const token = /"x-csrf-token": "([^"]+)"/.exec(page.body)[1];
    const response = await app.inject({
      method: 'POST',
      url: '/settings/token',
      payload: 'apiToken=secret',
      headers: {...FORM, 'x-csrf-token': token, 'hx-request': 'true'},
      cookies: {
        [cookieNames.csrf]: readCookie(page, cookieNames.csrf).value,
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['hx-trigger']).toContain('Token saved.');
  });
});
