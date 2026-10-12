// Maker–checker: the person who approves a document is never the person who
// made it (blueprint V08, C11, B34–B35) — except an Owner. The owner decided
// (12 Oct 2026) that any of the three Owners may approve, including their own
// action. The database repeats the check where it can (for example
// change_request's constraint); the server checks first so the message is
// friendly.

export class MakerCheckerError extends Error {
  readonly statusCode = 403;
  constructor() {
    super('You cannot approve your own work. Ask someone else to check it.');
  }
}

export interface Checker {
  id: number;
  isOwner: boolean;
}

/** Throws unless the checker is a different person from the maker, or an Owner. */
export function assertDifferentPerson(makerId: number, checker: Checker): void {
  if (checker.isOwner) return;
  if (makerId === checker.id) throw new MakerCheckerError();
}
