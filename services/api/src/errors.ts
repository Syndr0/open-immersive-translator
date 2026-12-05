/**
 * An error the client caused and can fix (a bad file, an invalid value). Its message
 * is shown to the user with the given 4xx status. Anything else that reaches the
 * error handler is a server fault: logged in full, answered with a plain 500.
 */
export class ClientError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'ClientError';
  }
}
