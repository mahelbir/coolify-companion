import {pickBy} from 'es-toolkit';

const PAGE_SIZE_COOKIE = 'pageSize';
const PAGE_SIZE_COOKIE_MAX_AGE_S = 365 * 24 * 60 * 60;

export function readResourceListQuery({query, cookies}, reply, listInput) {
  function isAccepted(fieldValue, name) {
    return listInput.shape[name].safeParse(fieldValue).success;
  }
  const pageSize = Number(query?.size);
  if (isAccepted(pageSize, 'size')) {
    reply.setCookie(PAGE_SIZE_COOKIE, String(pageSize), {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      maxAge: PAGE_SIZE_COOKIE_MAX_AGE_S,
    });
  }
  return pickBy(
    {
      q: query?.q,
      filter: query?.filter,
      page: Number(query?.page),
      size: isAccepted(pageSize, 'size')
        ? pageSize
        : Number(cookies?.[PAGE_SIZE_COOKIE]),
    },
    isAccepted,
  );
}
