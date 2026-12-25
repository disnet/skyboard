import { db } from "./db.js";
import { generateTID, COMMENT_COLLECTION } from "./tid.js";
import { getAuth } from "./auth.svelte.js";
import type { Comment, CommentRecord } from "./types.js";
import { deleteBoardRecord } from "./space-api.js";
import { notifyPendingWrite } from "./sync.js";

export async function createComment(
  authorDid: string,
  targetTaskUri: string,
  boardUri: string,
  text: string,
): Promise<void> {
  await db.comments.add({
    rkey: generateTID(),
    did: authorDid,
    targetTaskUri,
    boardUri,
    text,
    createdAt: new Date().toISOString(),
    syncStatus: "pending",
  });
  notifyPendingWrite();
}

export async function deleteComment(comment: Comment): Promise<void> {
  if (!comment.id) return;

  if (comment.syncStatus === "synced") {
    const auth = getAuth();
    if (auth.agent) {
      try {
        await deleteBoardRecord(
          auth.agent,
          comment.did,
          comment.boardUri,
          COMMENT_COLLECTION,
          comment.rkey,
        );
      } catch (err) {
        console.error("Failed to delete comment from PDS:", err);
      }
    }
  }

  await db.comments.delete(comment.id);
}

export async function updateComment(
  comment: Comment,
  newText: string,
): Promise<void> {
  if (!comment.id) return;
  await db.comments.update(comment.id, {
    text: newText,
    updatedAt: new Date().toISOString(),
    syncStatus: "pending",
  });
  notifyPendingWrite();
}

export function commentToRecord(comment: Comment): CommentRecord {
  const record: CommentRecord = {
    $type: "dev.skyboard.comment",
    targetTaskUri: comment.targetTaskUri,
    boardUri: comment.boardUri,
    text: comment.text,
    createdAt: comment.createdAt,
  };
  if (comment.updatedAt) {
    record.updatedAt = comment.updatedAt;
  }
  return record;
}
