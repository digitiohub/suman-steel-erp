// Maker–checker: the person who approves a document is never the person who
// made it (blueprint V08, C11, B34–B35). The database repeats this check where
// it can (for example change_request's constraint); the server checks first
// so the message is friendly.

export class MakerCheckerError extends Error {
  readonly statusCode = 403;
  constructor() {
    super('You cannot approve your own work. Ask someone else to check it.');
  }
}

/** Throws unless `checkerId` is a different person from `makerId`. */
export function assertDifferentPerson(makerId: number, checkerId: number): void {
  if (makerId === checkerId) throw new MakerCheckerError();
}
