/** What a client sent that the protocol refuses. `tag` is the command's, once the parser got that far. */
export class ImapSyntaxError extends Error {
  constructor(
    message: string,
    readonly tag: string | null = null,
  ) {
    super(message);
    this.name = 'ImapSyntaxError';
  }
}
