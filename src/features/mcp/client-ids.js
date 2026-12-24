import {createHmac} from 'node:crypto';
import {isSecretMatch} from '../../lib/secret-match.js';

export function createClientIds(key) {
  function sign(body) {
    return createHmac('sha256', key).update(body).digest('base64url');
  }

  return Object.freeze({
    seal(metadata) {
      const body = Buffer.from(JSON.stringify(metadata)).toString('base64url');
      return `${body}.${sign(body)}`;
    },

    open(clientId) {
      const [body, signature] = clientId.split('.');
      return isSecretMatch(signature, sign(body))
        ? {
            ...JSON.parse(Buffer.from(body, 'base64url').toString()),
            client_id: clientId,
          }
        : undefined;
    },
  });
}
