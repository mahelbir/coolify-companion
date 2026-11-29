import {toCookieNames} from '../../src/lib/session.js';
import {loadOrCreateKey} from '../../src/lib/storage.js';

export const cookieNames = toCookieNames(loadOrCreateKey('cookie.key'));
