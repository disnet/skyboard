import { db } from "./db.js";
import { generateTID, taskUriOf } from "./tid.js";
import type { Op, OpFields, OpRecord, Task } from "./types.js";
import { notifyPendingWrite } from "./sync.js";

export async function createOp(
  authorDid: string,
  targetTask: Task,
  boardUri: string,
  fields: OpFields,
): Promise<void> {
  await db.ops.add({
    rkey: generateTID(),
    did: authorDid,
    targetTaskUri: taskUriOf(targetTask),
    boardUri,
    fields,
    createdAt: new Date().toISOString(),
    syncStatus: "pending",
  });
  notifyPendingWrite();
}

export function opToRecord(op: Op): OpRecord {
  return {
    $type: "dev.skyboard.op",
    targetTaskUri: op.targetTaskUri,
    boardUri: op.boardUri,
    fields: op.fields,
    createdAt: op.createdAt,
  };
}
