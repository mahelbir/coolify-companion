export const OutcomeStatus = Object.freeze({
  SUCCESS: 'success',
  INVALID: 'invalid',
  REFUSED: 'refused',
});

export function succeed(message = '', details = {}) {
  return {status: OutcomeStatus.SUCCESS, message, details};
}

export function refuse(message, details = {}) {
  return {status: OutcomeStatus.REFUSED, message, details};
}

export function refuseInput(message, details = {}) {
  return {status: OutcomeStatus.INVALID, message, details};
}

export function defineOperation({
  name,
  description,
  input,
  isReadOnly = false,
  run,
}) {
  return Object.freeze({
    name,
    description,
    input,
    isReadOnly,
    async execute(rawInput = {}) {
      const parsed = input.safeParse(rawInput);
      if (parsed.success) {
        return run(parsed.data);
      }
      const [{message, path}] = parsed.error.issues;
      return refuseInput(message, {field: path.join('.')});
    },
  });
}
