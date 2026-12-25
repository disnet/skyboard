import { TID } from "@atproto/common-web";

export const BOARD_COLLECTION = "dev.skyboard.board";
export const TASK_COLLECTION = "dev.skyboard.task";
export const OP_COLLECTION = "dev.skyboard.op";
export const TRUST_COLLECTION = "dev.skyboard.trust";
export const COMMENT_COLLECTION = "dev.skyboard.comment";
export const APPROVAL_COLLECTION = "dev.skyboard.approval";
export const REACTION_COLLECTION = "dev.skyboard.reaction";

/** Every collection Skyboard reads, in the order Jetstream wants them. */
export const ALL_COLLECTIONS = [
  BOARD_COLLECTION,
  TASK_COLLECTION,
  OP_COLLECTION,
  TRUST_COLLECTION,
  COMMENT_COLLECTION,
  APPROVAL_COLLECTION,
  REACTION_COLLECTION,
] as const;

export function generateTID(): string {
  return TID.nextStr();
}

export function buildAtUri(
  did: string,
  collection: string,
  rkey: string,
): string {
  return `at://${did}/${collection}/${rkey}`;
}

/**
 * Space type of a private board. Each private board is one atproto space owned
 * by the board's creator, and the space key doubles as the board's record key.
 */
export const BOARD_SPACE_TYPE = "dev.skyboard.boardSpace";

/** `at:space/{owner}/dev.skyboard.boardSpace/{rkey}` */
export function buildSpaceUri(ownerDid: string, rkey: string): string {
  return `at:space/${ownerDid}/${BOARD_SPACE_TYPE}/${rkey}`;
}

/** The space part of a space record URI, or null for a public `at://` URI. */
export function spaceOf(uri: string): string | null {
  if (!uri.startsWith("at:space/")) return null;
  return uri.split("/").slice(0, 4).join("/");
}

/** A record's URI, in the same space (or public network) as its board. */
export function buildRecordUri(
  boardUri: string,
  did: string,
  collection: string,
  rkey: string,
): string {
  const space = spaceOf(boardUri);
  return space
    ? `${space}/${did}/${collection}/${rkey}`
    : buildAtUri(did, collection, rkey);
}

interface ChildRecord {
  did: string;
  rkey: string;
  boardUri: string;
}

export function taskUriOf(task: ChildRecord): string {
  return buildRecordUri(task.boardUri, task.did, TASK_COLLECTION, task.rkey);
}

export function commentUriOf(comment: ChildRecord): string {
  return buildRecordUri(
    comment.boardUri,
    comment.did,
    COMMENT_COLLECTION,
    comment.rkey,
  );
}

export function buildBoardUri(
  ownerDid: string,
  rkey: string,
  isPrivate: boolean,
): string {
  return isPrivate
    ? `${buildSpaceUri(ownerDid, rkey)}/${ownerDid}/${BOARD_COLLECTION}/${rkey}`
    : buildAtUri(ownerDid, BOARD_COLLECTION, rkey);
}

interface BoardIdentity {
  did: string;
  rkey: string;
  private?: boolean;
}

export function boardUriOf(board: BoardIdentity): string {
  return buildBoardUri(board.did, board.rkey, !!board.private);
}

/** In-app link to a board. */
export function boardPath(board: BoardIdentity): string {
  return `/${board.private ? "private" : "board"}/${board.did}/${board.rkey}`;
}

/** A board identified by its owner, record key, and AT URI. */
export interface BoardRef {
  ownerDid: string;
  rkey: string;
  uri: string;
}

/**
 * Parse `at://did/dev.skyboard.board/rkey`. Returns null for anything else,
 * including private boards, which must never reach the public read paths.
 */
export function parseBoardUri(uri: string): BoardRef | null {
  const match = uri.match(/^at:\/\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (!match) return null;
  const [, ownerDid, collection, rkey] = match;
  if (collection !== BOARD_COLLECTION) return null;
  return { ownerDid, rkey, uri };
}

/** Parse a private board's space URI, or the URI of any record inside it. */
export function parsePrivateBoardUri(uri: string): BoardRef | null {
  const space = spaceOf(uri);
  if (!space) return null;
  const [, ownerDid, spaceType, rkey] = space.split("/");
  if (!ownerDid?.startsWith("did:") || spaceType !== BOARD_SPACE_TYPE || !rkey)
    return null;
  return { ownerDid, rkey, uri: buildBoardUri(ownerDid, rkey, true) };
}
