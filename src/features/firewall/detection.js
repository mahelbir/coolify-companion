import {toImageRepository} from '../../lib/image-reference.js';

export const UFW_MANAGER_URL = 'https://github.com/mahelbir/ufw-manager';

export function isUfwManagerImage(reference, imageName) {
  const repository = toImageRepository(reference);
  return repository !== '' && repository === toImageRepository(imageName);
}

export function findUfwManagerContainer(containers, imageName) {
  const found = containers.find(
    container =>
      container.State === 'running' &&
      isUfwManagerImage(container.Image, imageName),
  );
  if (!found) {
    return null;
  }
  return {
    id: found.Id,
    name: (found.Names?.[0] ?? '').replace(/^\//, ''),
    image: found.Image,
  };
}
