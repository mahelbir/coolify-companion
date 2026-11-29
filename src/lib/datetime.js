import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime.js';
import utc from 'dayjs/plugin/utc.js';

dayjs.extend(relativeTime);
dayjs.extend(utc);

export function formatRelative(value) {
  return value ? dayjs(value).fromNow() : '';
}

export function formatDateTime(value) {
  return value ? dayjs(value).utc().format('YYYY-MM-DD HH:mm:ss [UTC]') : '';
}
